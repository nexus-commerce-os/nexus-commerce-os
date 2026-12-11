/*
 * THE WATCHDOG.
 *
 * The pipeline records what every cycle did, which answers "did it run, and
 * what did it do?" for anyone who looks. Nobody looks at 02:17.
 *
 * And no record can answer the failure that matters most: A CYCLE THAT NEVER
 * HAPPENED. A scheduler that stops firing writes nothing, and a missing row
 * is indistinguishable from a quiet day — the record of a Worker that died
 * three weeks ago looks exactly like one that ran and found nothing to do.
 *
 * Which is why the decision is a pure function and these tests exist: "is
 * fourteen hours without a cycle a fault?" has to be answerable now, not by
 * waiting a day to see what happens.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  MISSED_CYCLE_AFTER_HOURS,
  SHRINK_AT_LEAST,
  SHRINK_SHARE,
  SOURCE_FAILING_AFTER,
  assess,
  plan,
  runWatchdog,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';

const NOW = new Date('2026-12-11T16:00:00.000Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const healthy = {
  lastScheduledCycleAt: hoursAgo(2),
  lastScheduledOutcome: 'ran',
  sources: [{ id: 'cj:soundcore:shopping', consecutiveFailures: 0, lastFailureReason: null }],
};

/* ──────────────────────────── the judgement ──────────────────────────── */

test('a pipeline that ran two hours ago raises nothing', () => {
  assert.deepEqual(assess(healthy, NOW), []);
});

test('A CYCLE THAT NEVER HAPPENED IS THE FAULT NOTHING ELSE CAN SEE', () => {
  const conditions = assess({ ...healthy, lastScheduledCycleAt: hoursAgo(15) }, NOW);
  assert.equal(conditions.length, 1);
  assert.equal(conditions[0].kind, 'missed_cron');
  assert.equal(conditions[0].severity, 'critical');
  assert.match(conditions[0].detail, /15\.0 hours ago/);
});

test('and the threshold has grace in it rather than crying wolf', () => {
  /*
   * The schedule is twelve hours apart. Workers' cron is not a real-time
   * guarantee, so twelve hours and a few minutes is normal drift and must not
   * alert; fourteen is late enough to mean a window was genuinely missed.
   */
  assert.equal(MISSED_CYCLE_AFTER_HOURS, 14);
  assert.deepEqual(
    assess({ ...healthy, lastScheduledCycleAt: hoursAgo(12.5) }, NOW),
    [],
    'twelve and a half hours is drift, not a fault',
  );
  assert.equal(
    assess({ ...healthy, lastScheduledCycleAt: hoursAgo(14.1) }, NOW).length,
    1,
    'past fourteen it is a fault',
  );
});

test('never having run at all is reported as its own thing', () => {
  const conditions = assess({ ...healthy, lastScheduledCycleAt: null }, NOW);
  assert.equal(conditions.length, 1);
  assert.match(conditions[0].detail, /has ever been recorded/);
});

test('AN UNREADABLE TIMESTAMP IS A FAULT, not something to pass over', () => {
  /*
   * A watchdog that silently accepts data it cannot read is worse than none,
   * because it is also reassuring.
   */
  const conditions = assess({ ...healthy, lastScheduledCycleAt: 'not a date' }, NOW);
  assert.equal(conditions.length, 1);
  assert.equal(conditions[0].kind, 'missed_cron');
  assert.match(conditions[0].detail, /unreadable timestamp/);
});

test('a cycle that ran and failed is reported even though it ran on time', () => {
  const conditions = assess({ ...healthy, lastScheduledOutcome: 'failed' }, NOW);
  assert.equal(conditions.length, 1);
  assert.equal(conditions[0].kind, 'cycle_failed');
});

test('one failed source is routine; three in a row is a pattern', () => {
  assert.equal(SOURCE_FAILING_AFTER, 3);
  const withFailures = (n) =>
    assess(
      {
        ...healthy,
        sources: [
          { id: 'cj:soundcore:shopping', consecutiveFailures: n, lastFailureReason: '403' },
        ],
      },
      NOW,
    );
  assert.deepEqual(withFailures(2), [], 'the pipeline already retries; two is not news');

  const three = withFailures(3);
  assert.equal(three.length, 1);
  assert.equal(three[0].kind, 'source_failing');
  assert.equal(three[0].severity, 'warning');
  assert.match(three[0].detail, /403/);

  assert.equal(withFailures(6)[0].severity, 'critical', 'six in a row is no longer a warning');
});

test('the key names the source, so a second failing feed is not buried', () => {
  const conditions = assess(
    {
      ...healthy,
      sources: [
        { id: 'cj:a:shopping', consecutiveFailures: 4, lastFailureReason: null },
        { id: 'cj:b:shopping', consecutiveFailures: 5, lastFailureReason: null },
      ],
    },
    NOW,
  );
  assert.deepEqual(conditions.map((c) => c.key).sort(), [
    'source-failing:cj:a:shopping',
    'source-failing:cj:b:shopping',
  ]);
});

/* ───────── the shrink that every other signal reports as success ───────── */

test('NO IMPORT FIELD AT ALL MUST NOT CRASH', () => {
  /*
   * The type says `lastImport: … | null`, and a JavaScript caller that omits
   * the field hands over undefined. `undefined !== null` is true, so a null
   * check alone would have dereferenced it one line later. The type system
   * reaches neither this file nor the Worker's compiled JS.
   */
  assert.deepEqual(assess(healthy, NOW), []);
  assert.deepEqual(assess({ ...healthy, lastImport: null }, NOW), []);
});

test('A CATALOGUE THAT SHRANK WHILE EVERYTHING ELSE SAID SUCCESS', () => {
  /*
   * The cycle fired, the feed arrived, the import applied, no source failed —
   * and a quarter of the products stopped existing. This is the only
   * condition that judges what the pipeline DID rather than whether it ran.
   */
  const conditions = assess(
    { ...healthy, lastImport: { at: hoursAgo(1), offersRemoved: 60, offersActiveBefore: 218 } },
    NOW,
  );

  assert.equal(conditions.length, 1, JSON.stringify(conditions));
  assert.equal(conditions[0].kind, 'catalogue_shrank');
  assert.equal(conditions[0].severity, 'warning');
  assert.match(conditions[0].detail, /60 of 218/);
  assert.match(conditions[0].detail, /27\.5%/);
  assert.match(
    conditions[0].detail,
    /every other signal reports as a successful cycle/,
    'the detail must say why nothing else caught it',
  );
});

test('ORDINARY CHURN IS SILENT — the eight real imports of 4-10 Dec 2026', () => {
  /*
   * These are the actual removal counts from production, against an active
   * catalogue near 218. Every one must stay quiet, or the alert is worthless
   * inside a week and people stop reading it.
   */
  for (const removed of [0, 1, 2, 5, 2, 5, 3, 1, 16]) {
    assert.deepEqual(
      assess(
        {
          ...healthy,
          lastImport: { at: hoursAgo(1), offersRemoved: removed, offersActiveBefore: 218 },
        },
        NOW,
      ),
      [],
      `removing ${removed} of 218 is ordinary churn and must not alert`,
    );
  }
});

test('BOTH THE SHARE AND THE COUNT HAVE TO BE MET', () => {
  assert.equal(SHRINK_SHARE, 0.2);
  assert.equal(SHRINK_AT_LEAST, 10);

  /* Two of ten is twenty percent and means nothing. */
  assert.deepEqual(
    assess(
      { ...healthy, lastImport: { at: hoursAgo(1), offersRemoved: 4, offersActiveBefore: 10 } },
      NOW,
    ),
    [],
    'without an absolute floor this fires on every new merchant',
  );

  /* And ten of a thousand is not a shrink either. */
  assert.deepEqual(
    assess(
      { ...healthy, lastImport: { at: hoursAgo(1), offersRemoved: 10, offersActiveBefore: 1000 } },
      NOW,
    ),
    [],
    'the floor alone is not a test',
  );
});

test('half the catalogue going is no longer a warning', () => {
  const [condition] = assess(
    { ...healthy, lastImport: { at: hoursAgo(1), offersRemoved: 120, offersActiveBefore: 218 } },
    NOW,
  );
  assert.equal(condition.severity, 'critical');
});

test('a first import, with nothing before it, cannot shrink', () => {
  assert.deepEqual(
    assess(
      { ...healthy, lastImport: { at: hoursAgo(1), offersRemoved: 0, offersActiveBefore: 0 } },
      NOW,
    ),
    [],
    'dividing by an empty catalogue produces a number, not a fault',
  );
});

/* ─────────────────────────── not shouting twice ─────────────────────────── */

test('AN OPEN ALERT IS REFRESHED, NOT RAISED AGAIN', () => {
  const condition = { key: 'missed-cron', kind: 'missed_cron', severity: 'critical', detail: 'x' };
  const decided = plan([condition], [{ key: 'missed-cron', resolvedAt: null, seenCount: 4 }]);
  assert.deepEqual(decided.raise, []);
  assert.equal(decided.refresh.length, 1);
  assert.deepEqual(decided.resolve, []);
});

test('but a fault that comes BACK is news again', () => {
  /*
   * Treating a recurrence as a continuation would hide a flapping pipeline
   * behind one very old row whose first_seen_at says it started last month.
   */
  const condition = { key: 'missed-cron', kind: 'missed_cron', severity: 'critical', detail: 'x' };
  const decided = plan(
    [condition],
    [{ key: 'missed-cron', resolvedAt: '2026-12-01T00:00:00.000Z', seenCount: 9 }],
  );
  assert.equal(decided.raise.length, 1);
  assert.deepEqual(decided.refresh, []);
});

test('and a condition that stopped being true is resolved', () => {
  const decided = plan([], [{ key: 'missed-cron', resolvedAt: null, seenCount: 3 }]);
  assert.deepEqual(decided.resolve, ['missed-cron']);
  assert.deepEqual(decided.raise, []);
});

/* ──────────────────────── and through the database ──────────────────────── */

async function dbWithCycle(startedAt, outcome = 'ran') {
  const db = createSqliteD1(await d1Schema());
  if (startedAt !== null) {
    await db
      .prepare(
        `INSERT INTO catalog_sync_cycle (id, started_at, trigger, outcome)
         VALUES (?,?, 'scheduled', ?)`,
      )
      .bind(`cycle-${startedAt}`, startedAt, outcome)
      .run();
  }
  return db;
}

test('A MISSED CYCLE IS RECORDED, AND RECOVERY RESOLVES IT', async () => {
  const db = await dbWithCycle(hoursAgo(20));

  const first = await runWatchdog(db, NOW);
  assert.equal(first.raised.length, 1, JSON.stringify(first));
  assert.equal(first.open, 1);

  /* An hour later, still broken: the same row, not a second one. */
  const later = new Date(NOW.getTime() + 3_600_000);
  const second = await runWatchdog(db, later);
  assert.deepEqual(second.raised, [], 'the same fault must not be raised twice');
  assert.equal(second.refreshed, 1);
  assert.equal(second.open, 1);

  const row = await db
    .prepare('SELECT seen_count, detail, resolved_at FROM catalog_alert WHERE key = ?')
    .bind('missed-cron')
    .first();
  assert.equal(Number(row.seen_count), 2);
  assert.equal(row.resolved_at, null);
  assert.match(
    String(row.detail),
    /21\.0 hours ago/,
    'the detail is refreshed too — a stale number in an open alert reads as a dead watchdog',
  );

  /* The runner comes back. */
  await db
    .prepare(
      `INSERT INTO catalog_sync_cycle (id, started_at, trigger, outcome)
       VALUES ('cycle-recovered', ?, 'scheduled', 'ran')`,
    )
    .bind(new Date(later.getTime() - 600_000).toISOString())
    .run();

  const third = await runWatchdog(db, later);
  assert.deepEqual(third.resolved, ['missed-cron']);
  assert.equal(third.open, 0);

  const resolved = await db
    .prepare('SELECT first_seen_at, resolved_at FROM catalog_alert WHERE key = ?')
    .bind('missed-cron')
    .first();
  assert.ok(resolved.resolved_at, 'recovery is recorded');
  assert.ok(
    resolved.first_seen_at,
    'and the row is KEPT — how long a fault lasted is the next question asked',
  );
});

test('a disabled or paused source is never alerted on', async () => {
  /*
   * Disabled is configuration and paused is a deliberate operator action with
   * a recorded reason. Alerting on either is alerting on a decision somebody
   * already made.
   */
  const db = await dbWithCycle(hoursAgo(2));
  await db
    .prepare(
      `INSERT INTO catalog_merchant (id, name, network, relationship)
       VALUES ('m','M','cj','approved')`,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO catalog_feed_source
         (id, merchant_id, transport, url, format, every_minutes, enabled, paused, paused_reason,
          consecutive_failures)
       VALUES
         ('off','m','api','u','tsv',720,0,0,NULL,99),
         ('held','m','api','u','tsv',720,1,1,'waiting on the merchant',99)`,
    )
    .run();

  const result = await runWatchdog(db, NOW);
  assert.deepEqual(result.raised, []);
  assert.equal(result.open, 0);
});

test('a healthy pipeline writes no alert at all', async () => {
  const db = await dbWithCycle(hoursAgo(3));
  const result = await runWatchdog(db, NOW);
  assert.deepEqual(result.raised, []);
  assert.equal(result.open, 0);
  const count = await db.prepare('SELECT COUNT(*) AS n FROM catalog_alert').first();
  assert.equal(Number(count.n), 0);
});

test('A SKIPPED IMPORT IS NOT CONSULTED, because it did not look', async () => {
  /*
   * When the content hash is unchanged the run applies nothing and records
   * zeroes. Reading the newest run regardless would answer "did the catalogue
   * shrink?" with the result of a run that never examined it — and in
   * production the newest run IS one of those: 10 Dec 21:06, all zeroes.
   */
  const db = await dbWithCycle(hoursAgo(2));
  await db
    .prepare(
      `INSERT INTO catalog_merchant (id, name, network, relationship)
       VALUES ('m','M','cj','approved')`,
    )
    .run();
  await db
    .prepare(
      `INSERT INTO catalog_import_run
         (id, merchant_id, source_feed, content_sha256, started_at, status,
          offers_added, offers_removed, offers_updated, offers_unchanged, rows_quarantined)
       VALUES
         ('real','m','f','sha-a', ?, 'applied', 0, 60, 0, 158, 0),
         ('noop','m','f','sha-b', ?, 'applied', 0,  0, 0,   0, 0)`,
    )
    .bind(hoursAgo(3), hoursAgo(1))
    .run();

  const result = await runWatchdog(db, NOW);
  assert.deepEqual(
    result.raised.map((c) => c.key),
    ['catalogue-shrank'],
    'the no-op run must be passed over in favour of the one that imported',
  );
  assert.match(result.raised[0].detail, /60 of 218/);
});
