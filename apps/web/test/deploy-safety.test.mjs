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

import { headIsTipProblems } from '../scripts/lib/deploy-decision.mjs';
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
