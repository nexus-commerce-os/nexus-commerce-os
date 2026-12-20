/*
 * THE TWO DEPLOYS THAT WENT WRONG, REPRODUCED.
 *
 * INC-0003 — deployed from a tree behind the branch tip. The deploy was a
 * success by every signal wrangler produces; the code was stale.
 * INC-0004 — two deployers wrote the same Worker's configuration at the same
 * time, and the last call won.
 *
 * Neither is reproducible against Cloudflare: you cannot ask the API to be
 * four commits behind, and you cannot reliably schedule two racing deploys. So
 * the two decisions were pulled out into things that CAN be asked directly —
 * a pure function over the facts, and one SQL statement whose atomicity is the
 * whole mechanism. These tests ask them.
 *
 * WHY THESE LIVE IN services/catalog/test: the D1 harness and the migrations
 * are here, and the lock is a table in this schema. The code under test is in
 * tools/scripts/lib, imported by path — deliberately, so the SQL these tests
 * execute is character-for-character the SQL a deploy runs.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { decideProvenance } from '../../../tools/scripts/lib/deploy-provenance.mjs';
import {
  acquireLockSql,
  checked,
  expiryFrom,
  newDeployerId,
  lastDeploymentsSql,
  lockHolderSql,
  recordDeploymentSql,
  releaseLockSql,
} from '../../../tools/scripts/lib/deploy-ledger.mjs';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';

const TIP = 'a'.repeat(40);
const BEHIND = 'b'.repeat(40);
const DIGEST = 'c'.repeat(64);

/** Everything in order: clean, signed, green, at the tip. */
const good = () => ({
  fetchOk: true,
  localHead: TIP,
  remoteHead: TIP,
  dirtyPaths: [],
  signatureVerified: true,
  signatureReason: null,
  ciGate: 'success',
  failedChecks: [],
  branch: 'main',
});

test('a commit at the branch tip, signed, clean and green, is deployable', () => {
  const verdict = decideProvenance(good());
  assert.equal(verdict.ok, true, verdict.refusals.join('; '));
  assert.deepEqual(verdict.refusals, []);
});

test('INC-0003: A TREE BEHIND THE BRANCH TIP IS REFUSED', () => {
  const verdict = decideProvenance({ ...good(), localHead: BEHIND });
  assert.equal(verdict.ok, false);
  assert.ok(
    verdict.refusals.some((r) => r.includes('INC-0003')),
    `expected the stale-head refusal, got: ${verdict.refusals.join('; ')}`,
  );
});

test('being AHEAD of the branch tip is refused too — not just behind', () => {
  // The incident was a stale tree, but a local commit that nobody has reviewed
  // is the same failure wearing a different hat: it is not what the branch says
  // is shipping.
  const verdict = decideProvenance({ ...good(), remoteHead: BEHIND });
  assert.equal(verdict.ok, false);
});

test('every unknown fails closed, one refusal each', () => {
  const unknowns = [
    ['fetchOk', false, 'could not fetch'],
    ['dirtyPaths', null, 'working tree state unknown'],
    ['signatureVerified', null, 'signature could not be verified'],
    ['ciGate', null, 'CI status for this sha could not be read'],
    ['failedChecks', null, 'check list for this sha could not be read'],
  ];
  for (const [key, value, fragment] of unknowns) {
    const verdict = decideProvenance({ ...good(), [key]: value });
    assert.equal(verdict.ok, false, `${key} = ${value} should refuse`);
    assert.ok(
      verdict.refusals.some((r) => r.includes(fragment)),
      `${key}: expected "${fragment}", got: ${verdict.refusals.join('; ')}`,
    );
  }
});

test('a dirty tree, an unsigned commit and a red gate are each refused', () => {
  assert.equal(decideProvenance({ ...good(), dirtyPaths: ['M src/x.ts'] }).ok, false);
  assert.equal(decideProvenance({ ...good(), signatureVerified: false }).ok, false);
  assert.equal(decideProvenance({ ...good(), ciGate: 'failure' }).ok, false);
  assert.equal(decideProvenance({ ...good(), ciGate: 'missing' }).ok, false);
});

test('a check outside ci-gate that failed still stops the deploy', () => {
  // Code scanning posts its own check and has blocked a merge in this repo
  // before. ci-gate being green does not mean nothing failed.
  const verdict = decideProvenance({ ...good(), failedChecks: ['CodeQL'] });
  assert.equal(verdict.ok, false);
  assert.ok(verdict.refusals.some((r) => r.includes('CodeQL')));
});

/* ----------------------------------------------------------------- lock -- */

async function freshDb() {
  return createSqliteD1(await d1Schema());
}

const AT = '2026-12-12T00:00:00.000Z';

test('INC-0004: TWO DEPLOYERS RACING, AND ONLY ONE WINS', async () => {
  const db = await freshDb();
  const sql = (holder, now) =>
    acquireLockSql({ worker: 'catalog-runner', holder, now, expires: expiryFrom(now) });

  const first = await db.prepare(sql('deploy-00000000aa', AT)).run();
  const second = await db.prepare(sql('deploy-00000000bb', '2026-12-12T00:00:01.000Z')).run();

  assert.equal(first.meta.changes, 1, 'the first deployer must get the lock');
  assert.equal(second.meta.changes, 0, 'the second deployer must NOT get the lock');

  const held = await db.prepare(lockHolderSql('catalog-runner')).first();
  assert.equal(held.holder, 'deploy-00000000aa', 'and the lock must still name the first one');
});

test('a different Worker is not blocked by the lock on this one', async () => {
  const db = await freshDb();
  const a = await db
    .prepare(
      acquireLockSql({
        worker: 'catalog-runner',
        holder: 'deploy-00000000aa',
        now: AT,
        expires: expiryFrom(AT),
      }),
    )
    .run();
  const b = await db
    .prepare(
      acquireLockSql({
        worker: 'catalog-watchdog',
        holder: 'deploy-00000000cc',
        now: AT,
        expires: expiryFrom(AT),
      }),
    )
    .run();
  assert.equal(a.meta.changes, 1);
  assert.equal(b.meta.changes, 1);
});

test('a dead deployer does not wedge deployment for ever', async () => {
  const db = await freshDb();
  await db
    .prepare(
      acquireLockSql({
        worker: 'catalog-runner',
        holder: 'deploy-00000000dd',
        now: AT,
        expires: expiryFrom(AT),
      }),
    )
    .run();
  const later = '2026-12-12T00:21:00.000Z'; // past the 20-minute lease
  const taken = await db
    .prepare(
      acquireLockSql({
        worker: 'catalog-runner',
        holder: 'deploy-00000000ee',
        now: later,
        expires: expiryFrom(later),
      }),
    )
    .run();
  assert.equal(taken.meta.changes, 1, 'an expired lease must be takeable');
  const held = await db.prepare(lockHolderSql('catalog-runner')).first();
  assert.equal(held.holder, 'deploy-00000000ee');
});

test("a late finisher cannot release somebody else's lock", async () => {
  const db = await freshDb();
  await db
    .prepare(
      acquireLockSql({
        worker: 'catalog-runner',
        holder: 'deploy-00000000ff',
        now: AT,
        expires: expiryFrom(AT),
      }),
    )
    .run();
  const wrong = await db
    .prepare(releaseLockSql({ worker: 'catalog-runner', holder: 'deploy-0000000011' }))
    .run();
  assert.equal(wrong.meta.changes, 0);
  const right = await db
    .prepare(releaseLockSql({ worker: 'catalog-runner', holder: 'deploy-00000000ff' }))
    .run();
  assert.equal(right.meta.changes, 1);
});

/* --------------------------------------------------------------- ledger -- */

test('the ledger records the full sha, the digest, the version and the rollback target', async () => {
  const db = await freshDb();
  await db
    .prepare(
      recordDeploymentSql({
        worker: 'catalog-runner',
        gitSha: TIP,
        branch: 'main',
        artifactDigest: DIGEST,
        workerVersion: '8a9c7413-0000-0000-0000-000000000000',
        rollbackTarget: '521e378f-0000-0000-0000-000000000000',
        holder: 'deploy-00000000aa',
        recordedAt: AT,
        outcome: 'activated',
        detail: 'digest-matched wrangler-exit-0',
      }),
    )
    .run();
  const row = await db.prepare(lastDeploymentsSql('catalog-runner', 1)).first();
  assert.equal(row.git_sha, TIP, 'the FULL sha, not an abbreviation');
  assert.equal(row.outcome, 'activated');
  assert.equal(row.rollback_target, '521e378f-0000-0000-0000-000000000000');
});

test('an outcome the schema does not know is rejected TWICE — by the builder and by the database', async () => {
  const db = await freshDb();
  // The builder refuses it before any SQL exists.
  assert.throws(() =>
    recordDeploymentSql({
      worker: 'catalog-runner',
      gitSha: TIP,
      branch: 'main',
      artifactDigest: DIGEST,
      workerVersion: null,
      rollbackTarget: null,
      holder: 'deploy-00000000aa',
      recordedAt: AT,
      outcome: 'probably-fine',
    }),
  );
  // And if something ever writes this table without going through the builder,
  // the schema still refuses it. Defence in depth, because the ledger is the
  // only record of what was deployed and a junk row in it is worse than none.
  await assert.rejects(() =>
    db
      .prepare(
        `INSERT INTO catalog_deployment (worker, git_sha, shipping_branch, artifact_digest, ` +
          `holder, recorded_at, outcome) VALUES ('catalog-runner', '${TIP}', 'main', '${DIGEST}', ` +
          `'deploy-00000000aa', '${AT}', 'probably-fine')`,
      )
      .run(),
  );
});

test('a value that could change the shape of the SQL is refused, not escaped', () => {
  assert.throws(() => checked('sha', "x' OR 1=1 --"));
  assert.throws(() => checked('worker', 'catalog-runner; DROP TABLE catalog_deployment'));
  assert.throws(() => checked('timestamp', 'now'));
  // The holder is the one value that comes from the environment, so it is
  // reduced rather than refused — but it cannot carry a quote out.
  // The holder is the one value that used to come from the environment. It
  // does not any more: it is random, so it cannot carry a quote and cannot
  // carry a user name into a shared production table either.
  assert.throws(() => checked('holder', "rob'; DROP TABLE x; --"));
  assert.throws(() => checked('holder', 'DESKTOP-PC\\rob'));
  assert.match(newDeployerId(), /^deploy-[0-9a-f]{10}$/);
  assert.notEqual(newDeployerId(), newDeployerId(), 'two deployers must not collide');
});

/*
 * THE SET OF OUTCOMES MUST BE THE SAME IN THREE PLACES.
 *
 * `unknown` was added to the catalog_deployment CHECK and to
 * deploy-worker.mjs, and not to the validator in deploy-ledger.mjs. The
 * result was worse than the bug it replaced: instead of mislabelling an
 * unreadable tag as `failed` and finishing, the deploy threw AFTER the upload
 * had already succeeded, leaving two live Workers with no terminal row.
 *
 * This test exists so that the next value cannot be added in two places out
 * of three. It reads all three and compares them.
 */
test('every outcome the deploy scripts can write is accepted by the validator AND the schema', async () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));

  const ledger = readFileSync(join(root, 'tools/scripts/lib/deploy-ledger.mjs'), 'utf8');
  const pattern = /outcome:\s*\/\^\(\?:([a-z|]+)\)\$\//.exec(ledger);
  assert.ok(pattern, 'could not find the outcome pattern in deploy-ledger.mjs');
  const validated = new Set(pattern[1].split('|'));

  /* What the scripts actually put in that field. */
  const script = readFileSync(join(root, 'tools/scripts/deploy-worker.mjs'), 'utf8');
  const produced = new Set([...script.matchAll(/outcome:\s*'([a-z]+)'/g)].map((m) => m[1]));
  for (const value of [...script.matchAll(/'(activated|failed|unknown)'/g)].map((m) => m[1])) {
    produced.add(value);
  }

  for (const value of produced) {
    assert.ok(
      validated.has(value),
      `deploy-worker.mjs can write outcome="${value}" but deploy-ledger.mjs rejects it, ` +
        'so the deploy would throw AFTER the Worker is already live — which is exactly ' +
        'what happened on 19 December 2026',
    );
  }

  /* And the database has to accept each one too. */
  const db = createSqliteD1(await d1Schema());
  for (const value of validated) {
    if (value === 'started') continue;
    await db
      .prepare(
        `INSERT INTO catalog_deployment
           (worker, git_sha, shipping_branch, artifact_digest, holder, recorded_at, outcome)
         VALUES ('catalog-runner', ?, 'main', ?, 'deploy-0123456789', ?, ?)`,
      )
      .bind(TIP, DIGEST, '2026-12-19T12:00:00.000Z', value)
      .run();
  }
});

/*
 * INC-0010. The terminal ledger row is written AFTER activation. A bare
 * `d1(recordDeploymentSql(...))` therefore turns one unreachable database
 * into the sentence "DEPLOY ABORTED" about a Worker serving 100% of
 * production traffic — which on 19 December is exactly what happened to
 * catalog-watchdog version 39051cb0.
 *
 * This is checked by reading the source rather than by running a deploy,
 * because running one means deploying. That is a weaker test than a
 * behavioural one and is written down as such — but the specific regression
 * it guards is a shape in the source, and a shape in the source is something
 * a reader can check.
 */
test('a failed terminal ledger write is never reported as a failed deploy', () => {
  const root = fileURLToPath(new URL('../../../', import.meta.url));
  const source = readFileSync(join(root, 'tools/scripts/deploy-worker.mjs'), 'utf8');

  /*
   * There are two ledger rows and they need opposite treatment. The
   * 'started' row is written BEFORE anything is uploaded, so if it cannot be
   * written the deploy should indeed abort — nothing is live yet and the
   * ledger is the thing that makes the deploy recoverable. The terminal row
   * is written AFTER activation, where aborting is a lie.
   *
   * So the check is not "no bare d1(recordDeploymentSql(...))" — it is that
   * the only bare one is the row written before the upload.
   */
  const bare = [...source.matchAll(/d1\(\s*recordDeploymentSql\(\{([^]*?)\}\),?\s*\)/g)];
  assert.equal(
    bare.length,
    1,
    `expected exactly one ledger row to be written as a bare d1() call (the pre-upload ` +
      `'started' row); found ${bare.length}`,
  );
  assert.match(
    bare[0][1],
    /outcome: 'started'/,
    "the bare d1(recordDeploymentSql(...)) call is not the pre-upload 'started' row. " +
      'The terminal row is written after the Worker is live, so when it throws, ' +
      'main()\'s catch prints "DEPLOY ABORTED" about a version that is already ' +
      'serving production. Wrap it and report LEDGER INCOMPLETE instead (INC-0010).',
  );

  assert.ok(
    source.includes('LEDGER INCOMPLETE'),
    'the message that distinguishes "the deploy failed" from "the deploy worked and ' +
      'I could not write it down" is gone. Those two need different words, because ' +
      'they need different actions: one invites a redeploy and the other forbids it.',
  );

  assert.ok(
    /function d1\(sql, attempts = \d+\)/.test(source),
    'd1() no longer retries. `fetch failed` from this link is routine — it happened ' +
      'repeatedly on 19 December — and a single attempt makes every ledger row a ' +
      'coin toss, including the one written after the Worker is already live.',
  );
});
