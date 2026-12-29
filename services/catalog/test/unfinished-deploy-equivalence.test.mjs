/*
 * THE REWRITTEN UNFINISHED-DEPLOY QUERY RETURNS WHAT THE OLD ONE DID.
 *
 * The watchdog's "a deploy opened a ledger row and never closed it" check
 * was a correlated NOT EXISTS. Measured on production 2026-12-29 with
 * `wrangler d1 insights`: 8,921 rows read per call against a 244-row table,
 * 151,657 rows in a rolling day, to return zero rows. It is now a LEFT JOIN
 * onto the highest terminal id per (worker, git_sha) — 910 rows, measured
 * the same way.
 *
 * watchdog.test.mjs already covers this behaviour through `observe()`, with
 * expectations written by hand. Those are worth having and they are not a
 * proof of equivalence: they assert what I believed the rule to be, so a
 * rewrite that breaks the rule in a case nobody thought of passes them.
 * This runs the ACTUAL OLD SQL, preserved verbatim, beside the new one on
 * the same database, and demands they agree.
 *
 * The fixture is built from the cases the ledger actually contains — the
 * same commit deployed twice, a terminal row that is OLDER than the start
 * it does not close, two workers sharing a sha, and a row inside the grace
 * period — because those are where a join and a correlated subquery part
 * company.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';

const OLD_SQL = `SELECT s.id AS id, s.worker AS worker, s.git_sha AS sha, s.recorded_at AS at
   FROM catalog_deployment AS s
  WHERE s.outcome = 'started'
    AND s.recorded_at < ?
    AND NOT EXISTS (
          SELECT 1 FROM catalog_deployment AS t
           WHERE t.worker = s.worker
             AND t.git_sha = s.git_sha
             AND t.outcome <> 'started'
             AND t.id > s.id)
  ORDER BY s.id`;

const NEW_SQL = `SELECT s.id AS id, s.worker AS worker, s.git_sha AS sha, s.recorded_at AS at
   FROM catalog_deployment AS s
   LEFT JOIN (
         SELECT worker, git_sha, MAX(id) AS closed_id
           FROM catalog_deployment
          WHERE outcome <> 'started'
          GROUP BY worker, git_sha
        ) AS c ON c.worker = s.worker AND c.git_sha = s.git_sha
  WHERE s.outcome = 'started'
    AND s.recorded_at < ?
    AND (c.closed_id IS NULL OR c.closed_id < s.id)
  ORDER BY s.id`;

const SHA_A = 'aaaaaaaaaaaa';
const SHA_B = 'bbbbbbbbbbbb';
const CUTOFF = '2026-12-29T12:00:00.000Z';

async function ledger() {
  const db = createSqliteD1(await d1Schema());
  const write = (id, worker, sha, outcome, at) =>
    db
      .prepare(
        `INSERT INTO catalog_deployment
           (id, worker, git_sha, shipping_branch, artifact_digest, holder, recorded_at, outcome)
         VALUES (?,?,?, 'main', 'digest', 'equivalence-test', ?, ?)`,
      )
      .bind(id, worker, sha, at, outcome)
      .run();

  /* 1. Opened and never closed. Must be reported. */
  await write(1, 'web', SHA_A, 'started', '2026-12-28T01:00:00.000Z');
  /* 2. Opened and closed by its own later terminal row. Must not be. */
  await write(2, 'web', SHA_B, 'started', '2026-12-28T02:00:00.000Z');
  await write(3, 'web', SHA_B, 'activated', '2026-12-28T02:05:00.000Z');
  /* 4. THE SAME COMMIT DEPLOYED AGAIN, and left open. Must be reported:
   *    id 3 closed id 2, but it is older than id 4 and closes nothing. */
  await write(4, 'web', SHA_B, 'started', '2026-12-28T03:00:00.000Z');
  /* 5. A DIFFERENT WORKER on a sha the web worker already closed. The
   *    match is on (worker, git_sha), so this is still open. */
  await write(5, 'catalog-runner', SHA_B, 'started', '2026-12-28T04:00:00.000Z');
  /* 6. Closed by a FAILED outcome, not only by success. */
  await write(6, 'catalog-watchdog', SHA_A, 'started', '2026-12-28T05:00:00.000Z');
  await write(7, 'catalog-watchdog', SHA_A, 'failed', '2026-12-28T05:01:00.000Z');
  /* 8. Inside the grace period: recorded AFTER the cutoff, so excluded by
   *    `recorded_at < ?` and not by the join at all. */
  await write(8, 'web', 'cccccccccccc', 'started', '2026-12-29T12:30:00.000Z');
  return db;
}

test('THE FIXTURE ACTUALLY CONTAINS OPEN DEPLOYS', async () => {
  const db = await ledger();
  const rows = await db.prepare(OLD_SQL).bind(CUTOFF).all();
  assert.ok(
    rows.results.length >= 3,
    `the old query found ${rows.results.length} open deploys; with fewer than three ` +
      'this suite would agree with anything, including a query that returns nothing',
  );
});

test('THE REWRITE AGREES WITH THE CORRELATED SUBQUERY IT REPLACED', async () => {
  const db = await ledger();
  const before = await db.prepare(OLD_SQL).bind(CUTOFF).all();
  const after = await db.prepare(NEW_SQL).bind(CUTOFF).all();
  assert.deepEqual(
    after.results.map((r) => [r.id, r.worker, r.sha]),
    before.results.map((r) => [r.id, r.worker, r.sha]),
    'the LEFT JOIN rewrite disagrees with the NOT EXISTS original',
  );
});

test('AN OLDER TERMINAL ROW DOES NOT CLOSE A NEWER START', async () => {
  /*
   * The case a MIN/EXISTS mix-up gets wrong, and the one that matters most:
   * the same commit is deployed more than once, so a sha having ANY
   * terminal row is not the question. The question is whether it has one
   * AFTER this start.
   */
  const db = await ledger();
  const open = (await db.prepare(NEW_SQL).bind(CUTOFF).all()).results.map((r) => Number(r.id));
  assert.ok(
    open.includes(4),
    'the redeploy of an already-closed sha was wrongly treated as closed',
  );
  assert.ok(!open.includes(2), 'a start with a later terminal row is still reported as open');
  assert.ok(
    open.includes(5),
    'the match ignored the worker and closed another worker\u2019s deploy',
  );
  assert.ok(!open.includes(6), 'a failed outcome did not close the deploy it ended');
  assert.ok(!open.includes(8), 'a deploy inside the grace period was reported as abandoned');
});
