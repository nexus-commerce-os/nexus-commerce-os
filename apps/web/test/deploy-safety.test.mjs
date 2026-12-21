/*
 * INC-0004, REPRODUCED — AND THE RACE THAT HAS NOT HAPPENED HERE YET.
 *
 * INC-0004 was a deploy from a commit that was clean, pushed, on a shipping
 * branch and green in CI, and three commits behind the branch head. Every gate
 * passed. Two merged commits came off production and the JSON API served a
 * weaker CSP for twenty-three minutes.
 *
 * The lesson in one line, from the incident's own write-up: a gate that checks
 * a commit's properties is not a gate that checks it is the right commit.
 *
 * Neither this nor a concurrent deploy can be reproduced against GitHub or
 * Cloudflare — you cannot ask a remote to be three commits ahead, and you
 * cannot schedule two racing uploads. So both decisions were made things that
 * can be asked directly: a pure function, and one SQL statement whose
 * atomicity IS the mechanism.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DatabaseSync } from 'node:sqlite';

import { headIsTipProblems, localDeployProblems } from '../scripts/lib/deploy-decision.mjs';
import {
  acquireLockSql,
  checked,
  expiryFrom,
  lockHolderSql,
  newDeployerId,
  recordDeploymentSql,
  releaseLockSql,
} from '../scripts/lib/deploy-ledger.mjs';

const TIP = 'a'.repeat(40);
const STALE = 'b'.repeat(40);
const BRANCH = 'release/product-catalog';

test('the tip of the shipping branch may ship', () => {
  assert.deepEqual(headIsTipProblems({ fetchOk: true, head: TIP, tip: TIP, branch: BRANCH }), []);
});

test('INC-0004: A COMMIT BEHIND THE BRANCH HEAD IS REFUSED, BY NAME', () => {
  const problems = headIsTipProblems({
    fetchOk: true,
    head: STALE,
    tip: TIP,
    branch: BRANCH,
    behind: 3,
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /INC-0004/);
  assert.match(problems[0], /3 commits behind/);
  assert.match(problems[0], /take whatever has been merged since off production/);
});

test('one commit behind says "commit", not "commits"', () => {
  // A plural that should be singular is the kind of detail that makes a reader
  // trust the rest of the message less.
  const [problem] = headIsTipProblems({
    fetchOk: true,
    head: STALE,
    tip: TIP,
    branch: BRANCH,
    behind: 1,
  });
  assert.match(problem, /\(1 commit behind\)/);
});

test('A FAILED FETCH IS A REFUSAL, not a shrug', () => {
  const problems = headIsTipProblems({ fetchOk: false, head: TIP, tip: null, branch: BRANCH });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /fails closed/);
});

test('an unreadable branch tip is a refusal too', () => {
  const problems = headIsTipProblems({ fetchOk: true, head: TIP, tip: null, branch: BRANCH });
  assert.match(problems[0], /no readable tip/);
});

test('being AHEAD of the tip is refused as well', () => {
  // An unmerged local commit is not what the branch says is shipping, which is
  // the same fault wearing a different hat.
  const problems = headIsTipProblems({ fetchOk: true, head: TIP, tip: STALE, branch: BRANCH });
  assert.equal(problems.length, 1);
});

/* ────────────────────────────── the lock ────────────────────────────── */

const LOCK_SCHEMA = `
  CREATE TABLE catalog_deployment_lock (
    worker TEXT PRIMARY KEY, holder TEXT NOT NULL,
    acquired_at TEXT NOT NULL, expires_at TEXT NOT NULL);
  CREATE TABLE catalog_deployment (
    id INTEGER PRIMARY KEY AUTOINCREMENT, worker TEXT NOT NULL, git_sha TEXT NOT NULL,
    shipping_branch TEXT NOT NULL, artifact_digest TEXT NOT NULL, worker_version TEXT,
    rollback_target TEXT, holder TEXT NOT NULL, recorded_at TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('started','activated','failed')), detail TEXT);`;

/*
 * The schema is restated here rather than read from migrations, because the
 * migrations that define these two tables live on the OTHER lineage — see the
 * note at the top of scripts/lib/deploy-ledger.mjs. The SQL under test is the
 * real SQL either way: these tests execute the exact strings the deploy runs.
 */
const db = () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(LOCK_SCHEMA);
  return sqlite;
};

const AT = '2026-12-12T04:00:00.000Z';

test('TWO DEPLOYERS RACING, AND ONLY ONE WINS', () => {
  const sqlite = db();
  const a = newDeployerId();
  const b = newDeployerId();
  const first = sqlite
    .prepare(acquireLockSql({ worker: 'web', holder: a, now: AT, expires: expiryFrom(AT) }))
    .run();
  const second = sqlite
    .prepare(
      acquireLockSql({
        worker: 'web',
        holder: b,
        now: '2026-12-12T04:00:01.000Z',
        expires: expiryFrom('2026-12-12T04:00:01.000Z'),
      }),
    )
    .run();
  assert.equal(Number(first.changes), 1, 'the first deployer takes the lock');
  assert.equal(Number(second.changes), 0, 'the second is refused');
  assert.equal(
    sqlite.prepare(lockHolderSql('web')).get().holder,
    a,
    'and the lock still belongs to the first',
  );
});

test('an expired lease can be taken over, so a crash does not wedge deploys', () => {
  const sqlite = db();
  sqlite
    .prepare(
      acquireLockSql({ worker: 'web', holder: newDeployerId(), now: AT, expires: expiryFrom(AT) }),
    )
    .run();
  const later = '2026-12-12T04:21:00.000Z';
  const taken = sqlite
    .prepare(
      acquireLockSql({
        worker: 'web',
        holder: newDeployerId(),
        now: later,
        expires: expiryFrom(later),
      }),
    )
    .run();
  assert.equal(Number(taken.changes), 1);
});

test('a release only frees the holder own lock', () => {
  const sqlite = db();
  const mine = newDeployerId();
  sqlite
    .prepare(acquireLockSql({ worker: 'web', holder: mine, now: AT, expires: expiryFrom(AT) }))
    .run();
  assert.equal(
    Number(
      sqlite.prepare(releaseLockSql({ worker: 'web', holder: newDeployerId() })).run().changes,
    ),
    0,
    "somebody else's release must do nothing",
  );
  assert.equal(
    Number(sqlite.prepare(releaseLockSql({ worker: 'web', holder: mine })).run().changes),
    1,
  );
});

test('the ledger keeps the FULL sha and the rollback target', () => {
  const sqlite = db();
  sqlite
    .prepare(
      recordDeploymentSql({
        worker: 'web',
        gitSha: TIP,
        branch: BRANCH,
        artifactDigest: '0'.repeat(64),
        workerVersion: '80c07642-2455-41e1-b80c-8cfefe41ff74',
        rollbackTarget: '61d7bcde-0000-0000-0000-000000000000',
        holder: newDeployerId(),
        recordedAt: AT,
        outcome: 'activated',
        detail: 'wrangler-exit-0',
      }),
    )
    .run();
  const row = sqlite.prepare('SELECT * FROM catalog_deployment').get();
  assert.equal(row.git_sha, TIP, 'the full sha — INC-0004 could not establish what was live');
  assert.equal(row.worker_version, '80c07642-2455-41e1-b80c-8cfefe41ff74');
  assert.equal(row.outcome, 'activated');
});

test('a value that could reshape the SQL is refused rather than escaped', () => {
  assert.throws(() => checked('sha', "x' OR 1=1 --"));
  assert.throws(() => checked('worker', 'web; DROP TABLE catalog_deployment'));
  assert.throws(() => checked('holder', 'DESKTOP-PC\\someone'));
  assert.match(newDeployerId(), /^deploy-[0-9a-f]{10}$/);
});

/*
 * INC-0010, the web half.
 *
 * The pipeline lineage learned on 20 December that a single-attempt D1 call
 * makes every ledger row a coin toss. This lineage learned it the same
 * morning and twice over: a deploy of this Worker was refused outright
 * because the lock could not be taken, and the one that then succeeded could
 * not release its lock afterwards. Both were `fetch failed`.
 *
 * The recurring defect across INC-0008, INC-0009 and INC-0010 is not any one
 * of those bugs. It is that A FIX LANDS IN ONE LINEAGE AND NOT THE OTHER, and
 * the two share no files, so nothing compares them. A test cannot reach
 * across the branches either — so each side asserts its own copy, and this is
 * the web side's.
 */
test('deploy-cf.mjs retries D1 rather than failing a deploy on one bad packet', async () => {
  const { readFileSync } = await import('node:fs');
  const { fileURLToPath } = await import('node:url');
  const source = readFileSync(
    fileURLToPath(new URL('../scripts/deploy-cf.mjs', import.meta.url)),
    'utf8',
  );

  assert.match(
    source,
    /function d1\(sql, attempts = \d+\)/,
    'deploy-cf.mjs calls production D1 exactly once per statement. `fetch ' +
      'failed` from this link is routine — it refused one deploy and lost one ' +
      'lock release on 20 December alone — so a single attempt makes the lock, ' +
      'the ledger and the deploy itself depend on one lucky packet.',
  );

  assert.match(
    source,
    /D1 unreachable after \$\{attempts\} attempts/,
    'the exhausted-retries message no longer says how many attempts were made. ' +
      'An operator reading "D1 unreachable" needs to know whether that was one ' +
      'unlucky packet or a database that is genuinely down.',
  );
});

/*
 * THE LEDGER MUST ACCEPT EVERY WORD ITS CALLER CAN PRODUCE.
 *
 * On 20 December a deploy died inside the ledger with
 *
 *   Error: refusing unsafe outcome value: "unknown"
 *
 * — a safety check refusing the exact word that deploy-cf.mjs computes when
 * Cloudflare's tag read fails, that the production D1 CHECK has accepted
 * since migration 0012, and that the script's own comment explains at
 * length. Nothing shipped, which was the right outcome for the wrong reason.
 *
 * So the assertion is not "unknown is allowed". It is that the set the
 * validator accepts and the set the script can emit are THE SAME SET, in
 * both directions.
 */
import { readFileSync as readFile } from 'node:fs';
import { fileURLToPath as toPath } from 'node:url';

function scriptSource(name) {
  return readFile(toPath(new URL(`../scripts/${name}`, import.meta.url)), 'utf8');
}

test('every outcome deploy-cf.mjs can write is an outcome the ledger accepts', () => {
  const script = scriptSource('deploy-cf.mjs');
  const block = script.slice(script.indexOf('const provenance'), script.indexOf('const tagShown'));
  const emitted = [...block.matchAll(/'(activated|failed|unknown|started)'/g)].map((m) => m[1]);
  assert.ok(emitted.length >= 3, 'the provenance branch should name its outcomes literally');
  for (const outcome of new Set([...emitted, 'started'])) {
    assert.doesNotThrow(
      () => checked('outcome', outcome),
      `deploy-cf.mjs can write "${outcome}" and the ledger would refuse it, ` +
        `which is how a deploy died in the ledger on 20 December`,
    );
  }
});

test('and the ledger accepts NOTHING MORE than that — a typo is still refused', () => {
  for (const bad of ['activate', 'ACTIVATED', 'unknown ', 'done', '']) {
    assert.throws(
      () => checked('outcome', bad),
      /refusing unsafe outcome/,
      `"${bad}" must not pass: widening the vocabulary is not the same as ` + `removing the guard`,
    );
  }
});

/*
 * INC-0004's local half: the checks that need no network.
 *
 * These exist because the network-dependent tip check ran FIRST and
 * swallowed them. Every case below is reachable with the machine offline,
 * which is the whole point.
 */
const OTHER = 'b'.repeat(40);

test('a HEAD that is the tip of a shippable branch passes both preconditions', () => {
  assert.deepEqual(
    localDeployProblems({ head: TIP, localTips: [{ branch: BRANCH, sha: TIP }] }),
    [],
  );
});

test('20-DEC: A WORKING BRANCH IS REFUSED WITHOUT ASKING THE NETWORK', () => {
  /*
   * The exact shape of the 20-Dec-2026 incident: a retry loop kept running
   * while branches were switched under it, so HEAD was a feature commit
   * that is on no shippable branch. The fetch was failing that evening too,
   * so the operator was told about DNS forty times instead.
   */
  const problems = localDeployProblems({
    head: OTHER,
    localTips: [{ branch: BRANCH, sha: TIP }],
  });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /not the tip of any local shippable branch/);
  assert.match(problems[0], /needs no network to know/, 'and it must say so');
});

test('A PIN REFUSES A TREE THAT MOVED, EVEN TO ANOTHER VALID TIP', () => {
  /*
   * The dangerous case is not "HEAD is junk" — it is HEAD being a perfectly
   * shippable commit that is NOT the one this run was asked to ship. The
   * branch check alone would wave that through.
   */
  const problems = localDeployProblems({
    head: TIP,
    pinned: OTHER.slice(0, 8),
    localTips: [{ branch: BRANCH, sha: TIP }],
  });
  assert.equal(problems.length, 1, 'the branch check is satisfied; only the pin objects');
  assert.match(problems[0], /the working tree moved after this deploy was asked for/);
});

test('a pin that matches HEAD is silent, and an unset pin checks nothing', () => {
  assert.deepEqual(
    localDeployProblems({
      head: TIP,
      pinned: TIP.slice(0, 10),
      localTips: [{ branch: BRANCH, sha: TIP }],
    }),
    [],
  );
  assert.deepEqual(
    localDeployProblems({ head: TIP, localTips: [{ branch: BRANCH, sha: TIP }] }),
    [],
  );
});

test('a malformed pin is refused rather than ignored', () => {
  const problems = localDeployProblems({ head: TIP, pinned: 'HEAD~1', localTips: [] });
  assert.equal(problems.length, 1);
  assert.match(problems[0], /DEPLOY_SHA is not a commit sha/);
});

test('A WORKTREE THAT HOLDS NO SHIPPABLE BRANCH IS NOT FAULTED FOR IT', () => {
  /*
   * Deploys are run from several worktrees here, and not all of them hold
   * both branches. An empty list means "this check cannot speak", which is
   * not the same as "this is wrong" — and the remote tip check, which CAN
   * speak to it, still runs afterwards.
   */
  assert.deepEqual(localDeployProblems({ head: OTHER, localTips: [] }), []);
});
