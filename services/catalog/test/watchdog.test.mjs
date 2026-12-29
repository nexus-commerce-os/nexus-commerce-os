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
  readPriorRun,
  MISSED_CYCLE_AFTER_HOURS,
  SHRINK_AT_LEAST,
  SHRINK_SHARE,
  SOURCE_FAILING_AFTER,
  assess,
  observe,
  plan,
  recordHeartbeat,
  recordRunStarted,
  recordRunFailed,
  runWatchdog,
  analyseIdentityPairs,
  identityConditions,
  identityPairKey,
  readIdentityPairs,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';

const NOW = new Date('2026-12-11T16:00:00.000Z');
const hoursAgo = (h) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

const healthy = {
  lastScheduledCycleAt: hoursAgo(2),
  lastScheduledOutcome: 'ran',
  sources: [{ id: 'cj:soundcore:shopping', consecutiveFailures: 0, lastFailureReason: null }],
  // Approved and confirmed an hour ago. Every other fixture spreads this one,
  // so a merchant absent from a test is a merchant whose permission is fine —
  // which keeps each test about the one thing it is testing.
  merchants: [
    { id: 'cj-soundcore', relationship: 'approved', verifiedAt: hoursAgo(1), activeOffers: 215 },
  ],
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
      // verified_at set, so these tests stay about feed sources and imports
      // rather than tripping the permission condition as a side effect.
      `INSERT INTO catalog_merchant (id, name, network, relationship, verified_at)
       VALUES ('m','M','cj','approved','2026-12-11T15:00:00.000Z')`,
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
      // verified_at set, so these tests stay about feed sources and imports
      // rather than tripping the permission condition as a side effect.
      `INSERT INTO catalog_merchant (id, name, network, relationship, verified_at)
       VALUES ('m','M','cj','approved','2026-12-11T15:00:00.000Z')`,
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

/*
 * ITS OWN PULSE.
 *
 * A healthy watchdog writes no alert, so an empty alert table means either
 * "checked, all well" or "this Worker has not run since November" — the very
 * ambiguity the watchdog was built to remove, turned on itself. Measured on
 * 11 Dec 2026: the table was legitimately empty and there was no way to tell
 * from the data whether the 16:41 check had happened at all.
 */
test('A HEALTHY CHECK STILL LEAVES A PULSE', async () => {
  const db = await dbWithCycle(hoursAgo(2));

  const result = await runWatchdog(db, NOW);
  assert.deepEqual(result.raised, [], 'nothing should be wrong in this fixture');

  const beat = await db.prepare('SELECT * FROM catalog_watchdog_run').first();
  assert.ok(beat, 'a run that raises nothing must still say that it ran');
  assert.equal(beat.last_checked_at, NOW.toISOString());
  assert.equal(Number(beat.conditions_open), 0);
  assert.equal(beat.outcome, 'checked');
});

test('THE PULSE IS ONE ROW, NOT A HISTORY', async () => {
  /*
   * An hourly cron would put nine thousand rows a year into a table nobody
   * queries for trends. How often it ran is not the question; whether it ran
   * RECENTLY is.
   */
  const db = await dbWithCycle(hoursAgo(2));
  await runWatchdog(db, NOW);
  const later = new Date(NOW.getTime() + 3_600_000);
  await runWatchdog(db, later);

  const rows = await db.prepare('SELECT * FROM catalog_watchdog_run').all();
  assert.equal(rows.results.length, 1, 'one row, overwritten');
  assert.equal(rows.results[0].last_checked_at, later.toISOString());
});

test('THE PULSE CARRIES WHAT WAS FOUND, so one read answers both questions', async () => {
  const db = await dbWithCycle(hoursAgo(20)); // long enough to be a missed cycle

  const result = await runWatchdog(db, NOW);
  assert.ok(result.open > 0, 'this fixture must raise something');

  const beat = await db.prepare('SELECT * FROM catalog_watchdog_run').first();
  assert.equal(
    Number(beat.conditions_open),
    result.open,
    'the heartbeat must agree with the alert table it was written beside',
  );
});

test('A PULSE IS NOT STAMPED WHEN THE ALERT WRITES FAIL', async () => {
  /*
   * THE WHOLE POINT. If the watchdog cannot record what it found, it must not
   * report itself healthy — a fresh heartbeat over failed writes is a lie in
   * the reassuring direction, which is the kind this project keeps finding.
   *
   * So the heartbeat is written last. Here the alert table is removed to make
   * the writes fail; the call throws, and no pulse is left behind.
   */
  const db = await dbWithCycle(hoursAgo(20)); // will try to raise a missed cycle
  await db.prepare('DROP TABLE catalog_alert').run();

  await assert.rejects(() => runWatchdog(db, NOW));

  const beat = await db.prepare('SELECT * FROM catalog_watchdog_run').first();
  assert.equal(beat, null, 'a watchdog that could not record its findings is not healthy');
});

test('A REFUSAL IS A PULSE TOO', async () => {
  /*
   * Refusing a non-production database is correct behaviour, not death. The
   * Worker records it in whichever database it is actually bound to, so a
   * mis-bound production database shows a STALE pulse — which is the signal.
   */
  const db = await dbWithCycle(hoursAgo(2));

  await recordHeartbeat(db, NOW, 0, 'refused');

  const beat = await db.prepare('SELECT * FROM catalog_watchdog_run').first();
  assert.equal(beat.outcome, 'refused');
  assert.equal(beat.last_checked_at, NOW.toISOString());
});

test('THE PULSE REJECTS AN OUTCOME IT DOES NOT UNDERSTAND', async () => {
  const db = await dbWithCycle(hoursAgo(2));
  await assert.rejects(
    () => recordHeartbeat(db, NOW, 0, 'probably fine'),
    /CHECK|constraint/i,
    'the column is constrained in the migration, not only in TypeScript',
  );
});

/*
 * SELLING UNDER RIGHTS NOBODY CONFIRMED.
 *
 * `verifyAdvertiserRelationship` existed from November and nothing called it,
 * so Soundcore read `approved` with a 27 November timestamp for twenty-two
 * days and not one of the four conditions could mention it. These are the
 * fifth condition, and the split that matters is between "unconfirmed" and
 * "withdrawn" — the first is a warning about our own ignorance, the second is
 * a critical fact about what the catalogue is doing right now.
 */
test('an approval nobody has ever confirmed is reported as never, not as fine', () => {
  const conditions = assess(
    {
      ...healthy,
      merchants: [
        { id: 'cj-soundcore', relationship: 'approved', verifiedAt: null, activeOffers: 215 },
      ],
    },
    NOW,
  );
  assert.equal(conditions.length, 1);
  assert.equal(conditions[0].kind, 'permission_stale');
  assert.equal(conditions[0].severity, 'warning');
  assert.match(conditions[0].detail, /never been confirmed/);
});

test('a stale approval is a WARNING — unconfirmed is not withdrawn', () => {
  const conditions = assess(
    {
      ...healthy,
      merchants: [
        {
          id: 'cj-soundcore',
          relationship: 'approved',
          verifiedAt: hoursAgo(73),
          activeOffers: 215,
        },
      ],
    },
    NOW,
  );
  assert.equal(conditions.length, 1);
  assert.equal(conditions[0].severity, 'warning');
  assert.match(conditions[0].detail, /nobody has checked/);
  // And the grace is real: one hour inside the threshold says nothing.
  assert.deepEqual(
    assess(
      {
        ...healthy,
        merchants: [
          {
            id: 'cj-soundcore',
            relationship: 'approved',
            verifiedAt: hoursAgo(71),
            activeOffers: 215,
          },
        ],
      },
      NOW,
    ),
    [],
  );
});

test('A WITHDRAWN RELATIONSHIP THAT IS STILL SELLING IS CRITICAL', () => {
  const conditions = assess(
    {
      ...healthy,
      merchants: [
        { id: 'cj-soundcore', relationship: 'revoked', verifiedAt: hoursAgo(1), activeOffers: 215 },
      ],
    },
    NOW,
  );
  assert.equal(conditions.length, 1);
  assert.equal(conditions[0].kind, 'permission_stale');
  assert.equal(conditions[0].severity, 'critical');
  assert.match(conditions[0].detail, /selling under rights we know are gone/);
});

test('a withdrawn relationship with nothing left to sell is not an alert', () => {
  assert.deepEqual(
    assess(
      {
        ...healthy,
        merchants: [
          { id: 'gone', relationship: 'revoked', verifiedAt: hoursAgo(1), activeOffers: 0 },
        ],
      },
      NOW,
    ),
    [],
    'publication already removed them; shouting now would be shouting at history',
  );
});

test('a stale approval and a healthy one are judged separately', () => {
  const conditions = assess(
    {
      ...healthy,
      merchants: [
        { id: 'fresh', relationship: 'approved', verifiedAt: hoursAgo(2), activeOffers: 10 },
        { id: 'stale', relationship: 'approved', verifiedAt: hoursAgo(200), activeOffers: 10 },
      ],
    },
    NOW,
  );
  assert.deepEqual(
    conditions.map((c) => c.key),
    ['permission-stale-stale'],
  );
});

test('an unreadable verified_at is never silently treated as recent', () => {
  const conditions = assess(
    {
      ...healthy,
      merchants: [
        { id: 'cj-soundcore', relationship: 'approved', verifiedAt: 'soon', activeOffers: 215 },
      ],
    },
    NOW,
  );
  assert.equal(conditions.length, 1);
  assert.match(conditions[0].detail, /unreadable/);
});

/* ───────────────── the same product under a new identity ───────────────── */

/*
 * MEASURED IN PRODUCTION on 26 December 2026. A soundcore P20i was published
 * as gtin:00194644035815 through generation 44, appeared in generation 45 as
 * gtin:00194644296049 with the identical title, and returned to the first id
 * in generation 46. For twelve hours the first URL answered 404 while the
 * same earbuds sold at the second.
 *
 * Product identity keys on GTIN; the merchant changed the GTIN on a listing
 * it otherwise left alone. The publisher behaved correctly throughout. What
 * was missing was anyone noticing, which is what these tests are for.
 */

/*
 * WHAT CHANGED HERE, AND WHY IT IS NOT A TEST BENT TO FIT THE CODE.
 *
 * Three tests in this block asserted the OLD detector, and one of them —
 * "THE SWAP BACK IS ITS OWN ALERT, not a resolution of the first" — asserted
 * exactly the behaviour that has now been deliberately inverted. Deleting a
 * test because the code stopped satisfying it is how a regression ships, so
 * the reasoning is written down rather than assumed.
 *
 * That test was right about the danger and wrong about the unit. Its comment
 * said: keyed on the product alone, "a merchant flipping an identifier twice
 * a day would raise one alert in December and nothing ever again." The fear
 * was that a pair key would HIDE repetition. The directional key avoided that
 * by raising a fresh alert each way — and production then showed the cost: on
 * 2026-12-29 three directional alerts resolved and two mirror-image ones were
 * raised in the SAME scheduled cycle, and nothing in the list said the pair
 * had been reversing for days.
 *
 * So the pair key is only safe BECAUSE the replacement counts the reversals
 * and says so. The danger the old test named is now covered by
 * `identity-evidence.test.mjs`, which requires the count to rise with the
 * history and a flapping pair to be told from a settled one. The assertion
 * below replaces the old one: the pair key must be stable, and the alert must
 * carry the repetition the key no longer encodes.
 *
 * The judgement itself moved to `identity-evidence.ts`, so `assess()` no
 * longer has an identity branch to test.
 */

const LIGHT_BLUE_OLD = 'gtin:00194644035815';
const LIGHT_BLUE_NEW = 'gtin:00194644296049';
const P20I_TITLE = 'soundcore P20i True Wireless Earbuds, 10mm Drivers with Big Bass Light Blue';

test('ASSESS NO LONGER JUDGES IDENTITY, and raises nothing for it', () => {
  /*
   * The field is gone from the observation, so a caller that still sets it
   * must not quietly get an alert from somewhere. Both spellings, as before:
   * a watchdog that throws on an unexpected field reports nothing at all,
   * which looks exactly like health.
   */
  assert.deepEqual(assess({ ...healthy, identitySwaps: [] }, NOW), []);
  assert.deepEqual(assess(healthy, NOW), []);
  assert.deepEqual(
    assess({ ...healthy, identitySwaps: [{ gone: 'a', arrived: 'b', title: 't' }] }, NOW),
    [],
    'identity is judged by identity-evidence.ts now; a stale field must not ' +
      'raise a second, unmerged alert from here',
  );
});

test('THE PAIR KEY IS STABLE, and the alert carries what it no longer encodes', () => {
  const pair = {
    a: LIGHT_BLUE_OLD,
    b: LIGHT_BLUE_NEW,
    sharedSkus: [{ merchant: 'soundcore', sku: 'A3949062' }],
    titleA: P20I_TITLE,
    titleB: P20I_TITLE,
  };
  const history = [
    { generation: 46, productId: LIGHT_BLUE_NEW },
    { generation: 47, productId: LIGHT_BLUE_OLD },
    { generation: 48, productId: LIGHT_BLUE_NEW },
  ];

  const [finding] = analyseIdentityPairs([pair], history);
  const [condition] = identityConditions({
    findings: [finding],
    omitted: 0,
    generationsExamined: 3,
  });

  assert.equal(condition.kind, 'identity_swapped');
  assert.equal(condition.severity, 'warning');
  assert.equal(
    condition.key,
    identityPairKey(LIGHT_BLUE_NEW, LIGHT_BLUE_OLD),
    'the same two identities must key the same whichever way the feed moved',
  );
  assert.ok(condition.detail.includes(LIGHT_BLUE_OLD), 'one identity');
  assert.ok(condition.detail.includes(LIGHT_BLUE_NEW), 'the other');
  assert.match(
    condition.detail,
    /changed 2 times and has changed BACK/,
    'the repetition the directional key used to carry must now be IN the alert, ' +
      'or collapsing the two directions really would hide it',
  );
  assert.match(condition.detail, /retires a URL/, 'and what it costs a customer');
});

/*
 * The candidate table references a generation and a product, and the sqlite
 * harness enforces those keys exactly as D1 does. Writing the parents is not
 * ceremony: a fixture that could not exist in production would prove nothing
 * about a query that runs there.
 */
async function candidateWriter(db) {
  const seenGenerations = new Set();
  const seenProducts = new Set();
  return async function candidate(generation, productId, title) {
    if (!seenGenerations.has(generation)) {
      seenGenerations.add(generation);
      await db
        .prepare(
          /*
           * `completed_at` is not decoration: the table CHECKs that exactly
           * the building generations lack one. A 'live' row without it is a
           * row production could never hold.
           */
          `INSERT INTO catalog_publication_generation
             (generation, status, started_at, completed_at)
           VALUES (?, 'live', ?, ?)`,
        )
        .bind(generation, hoursAgo(4), hoursAgo(4))
        .run();
    }
    if (!seenProducts.has(productId)) {
      seenProducts.add(productId);
      await db
        .prepare(
          `INSERT INTO catalog_product (id, slug, title, created_at, updated_at)
           VALUES (?,?,?,?,?)`,
        )
        /* The slug index is unique, so each product needs its own. */
        .bind(productId, `slug-${productId}`, title, hoursAgo(4), hoursAgo(4))
        .run();
    }
    await db
      .prepare(
        `INSERT INTO catalog_publication_candidate
           (generation, product_id, slug, title, data_verified_at, search_text,
            offer_count, eligible, reason_code)
         VALUES (?,?,?,?,?,?,1,1,'eligible')`,
      )
      .bind(generation, productId, `slug-${productId}`, title, hoursAgo(3), title.toLowerCase())
      .run();
  };
}

/*
 * Sells a product under a merchant's own SKU.
 *
 * `merchant_offer_id` is the field that decides whether two product
 * identities are one item, so a fixture that omits it cannot exercise the
 * check at all — which is why the identity tests below write offers and not
 * only candidates. One approved merchant is enough: the question is whether
 * two identities share ITS SKU, not how many merchants carry them.
 */
async function offerWriter(db) {
  let n = 0;
  let merchantReady = false;
  let runReady = false;
  /*
   * ONE OFFER PER SKU, REUSED — because the schema enforces exactly that:
   * `catalog_merchant_offer` is UNIQUE on (merchant_id, merchant_offer_id).
   *
   * This is the shape of the real thing, and discovering it here changed what
   * the identity work is. Two product identities do not get two offers; they
   * get TWO ROWS IN `catalog_product_offer` pointing at the SAME offer. The
   * merchant's offer is already the stable record and the product identity is
   * the unstable layer sitting on top of it, which is why the pair can be
   * detected at all. A fixture that gave each identity its own offer would
   * have tested a database that cannot exist.
   */
  const offerBySku = new Map();
  return async function sell(productId, sku, merchantId = 'northwind') {
    if (!merchantReady) {
      merchantReady = true;
      await db
        .prepare(
          `INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)
           VALUES (?, 'Northwind Trading', 'test', 'approved', 'https://northwind.invalid/shop')`,
        )
        .bind(merchantId)
        .run();
    }
    if (!runReady) {
      runReady = true;
      await db
        .prepare(
          `INSERT INTO catalog_import_run (id, merchant_id, source_feed, content_sha256,
             started_at, finished_at, status)
           VALUES ('run-identity', ?, 'test:identity', 'sha-identity', ?, ?, 'applied')`,
        )
        .bind(merchantId, hoursAgo(4), hoursAgo(4))
        .run();
    }
    const skuKey = `${merchantId}/${sku}`;
    let offerId = offerBySku.get(skuKey);
    if (offerId === undefined) {
      n += 1;
      offerId = `offer-${n}`;
      offerBySku.set(skuKey, offerId);
      await db
        .prepare(
          `INSERT INTO catalog_merchant_offer
             (id, merchant_id, merchant_offer_id, title, list_price_minor, currency,
              state, snapshot_at, source_feed, first_seen_run, last_seen_run, last_seen_at)
           VALUES (?,?,?,'offer title',1999,'USD','active',?, 'test:identity',
                   'run-identity','run-identity',?)`,
        )
        .bind(offerId, merchantId, sku, hoursAgo(3), hoursAgo(3))
        .run();
    }
    await db
      .prepare(
        /*
         * `match_basis` is 'gtin' because that is how the pipeline really
         * links these, and it is the fact the identity work turns on: the
         * link was made on the identifier the merchant keeps rewriting.
         */
        `INSERT INTO catalog_product_offer (product_id, offer_id, match_basis, confidence, matched_at)
         VALUES (?,?,'gtin','high',?)`,
      )
      .bind(productId, offerId, hoursAgo(3))
      .run();
  };
}

test('A FLAP IS FOUND THROUGH THE DATABASE, and a quiet generation is not', async () => {
  /*
   * The SQL, not the judgement — the half no unit test can reach. The old
   * version of this test checked a join on exact title across two
   * generations. The replacement checks the thing that actually decides a
   * pair: whether the merchant lists both identities under its own SKU.
   */
  const db = createSqliteD1(await d1Schema());
  const candidate = await candidateWriter(db);
  const sell = await offerWriter(db);

  /* A quiet pair of generations: the same identity in both. */
  await candidate(44, LIGHT_BLUE_OLD, P20I_TITLE);
  await candidate(45, LIGHT_BLUE_OLD, P20I_TITLE);
  await sell(LIGHT_BLUE_OLD, 'A3949062');
  const quiet = await readIdentityPairs(db);
  assert.deepEqual(quiet.findings, [], 'one identity, one SKU: nothing to report');

  /* Generation 46 publishes a DIFFERENT identity under the SAME merchant SKU. */
  await candidate(46, LIGHT_BLUE_NEW, P20I_TITLE);
  await sell(LIGHT_BLUE_NEW, 'A3949062');
  const moved = await readIdentityPairs(db);
  assert.equal(moved.findings.length, 1, JSON.stringify(moved.findings));
  const [found] = moved.findings;
  assert.equal(found.a, LIGHT_BLUE_OLD);
  assert.equal(found.b, LIGHT_BLUE_NEW);
  assert.equal(found.confidence, 'confirmed', 'the shared SKU is what confirms it');
  assert.equal(found.swaps, 1, 'it has moved once so far');
  assert.equal(found.oscillating, false, 'and has not yet moved back');

  /* And back again in 47 — now it is a flap, and the count must say so. */
  await candidate(47, LIGHT_BLUE_OLD, P20I_TITLE);
  const flapped = await readIdentityPairs(db);
  assert.equal(flapped.findings.length, 1, 'still ONE alert, not a third one');
  assert.equal(flapped.findings[0].key, found.key, 'and the same key as before');
  assert.equal(flapped.findings[0].swaps, 2);
  assert.equal(flapped.findings[0].oscillating, true, 'changed and changed back');
});

test('TWO DIFFERENT PRODUCTS ARE NOT PAIRED, however alike their generations', async () => {
  /*
   * PRESERVED FROM THE OLD SUITE, because it is the control that matters
   * most: a product that genuinely left and an unrelated one that genuinely
   * arrived must not be reported as one item. Pairing them would withdraw
   * attention from the real ones and, if ever acted on, would merge two
   * products and lose a price history belonging to a customer.
   *
   * Now stricter than before. The old check relied on their titles differing.
   * This one gives them DIFFERENT SKUs as well, so neither kind of evidence
   * links them, and then — in the second half — gives them identical titles
   * while keeping the SKUs apart, which is the case the old detector got
   * wrong by construction.
   */
  const db = createSqliteD1(await d1Schema());
  const candidate = await candidateWriter(db);
  const sell = await offerWriter(db);

  await candidate(45, 'gtin:00000000000001', 'soundcore P20i True Wireless Earbuds, Pink');
  await candidate(46, 'gtin:00000000000002', 'soundcore P20i True Wireless Earbuds, Navy Blue');
  await sell('gtin:00000000000001', 'SKU-PINK');
  await sell('gtin:00000000000002', 'SKU-NAVY');

  assert.deepEqual(
    (await readIdentityPairs(db)).findings,
    [],
    'different titles and different SKUs are different products',
  );

  /*
   * THE HARDER HALF. Two products with BYTE-IDENTICAL titles, published in
   * the same generation, with different merchant SKUs — two real colourways
   * sold under one marketing name. The old detector had only the title, so it
   * could not tell this from a genuine identity change.
   */
  await candidate(47, 'gtin:00000000000003', 'Northwind Cable, 1m');
  await candidate(47, 'gtin:00000000000004', 'Northwind Cable, 1m');
  await sell('gtin:00000000000003', 'SKU-CABLE-A');
  await sell('gtin:00000000000004', 'SKU-CABLE-B');

  const alike = (await readIdentityPairs(db)).findings;
  const cable = alike.find((f) => f.a === 'gtin:00000000000003');
  assert.ok(cable, 'an identical-title pair is still worth REPORTING for review');
  assert.equal(
    cable.confidence,
    'ambiguous',
    'but it must never be called confirmed on a title alone — that is the ' +
      'claim this whole module exists to stop making',
  );
  assert.ok(
    cable.evidence.some((e) => e.includes('no merchant SKU is shared')),
    'and it must say which evidence it lacked',
  );
});

/* ───────────────── a deploy that never said how it ended ───────────────── */

/*
 * The ledger writes `started` before activation and a terminal row after it.
 * A `started` with no terminal partner means the script died between the two,
 * or the database was unreachable when it tried to say so — and from the row
 * alone, an aborted deploy and an activated one that failed to record itself
 * are indistinguishable.
 *
 * Three such rows have been closed by hand (INC-0008, INC-0009, INC-0010),
 * and INC-0010 named a watchdog condition as the obvious next step while
 * deliberately not taking it in the same change. This is that step.
 *
 * Measured against production on 27 Dec 2026: exactly one row, id 49, `web`
 * at 2026-12-20T02:51, unreconciled for a week.
 */

const openDeploy = { id: 49, worker: 'web', sha: '83aa6e4fbb57c0de', at: '2026-12-20T02:51:00Z' };

test('AN UNFINISHED DEPLOY IS CRITICAL, and says not to assume either way', () => {
  const conditions = assess({ ...healthy, unfinishedDeploys: [openDeploy] }, NOW);
  assert.equal(conditions.length, 1, JSON.stringify(conditions));
  const [only] = conditions;
  assert.equal(only.kind, 'deploy_unfinished');
  assert.equal(only.severity, 'critical', 'not knowing what is live is critical');
  assert.ok(only.detail.includes('49'), 'the row to look at');
  assert.ok(only.detail.includes('web'), 'the worker');
  assert.ok(
    /aborted .* activated|activated .* aborted/s.test(only.detail),
    'and that the row cannot tell the two apart',
  );
});

test('A CLOSED LEDGER RAISES NOTHING, and an omitted field is not a fault', () => {
  assert.deepEqual(assess({ ...healthy, unfinishedDeploys: [] }, NOW), []);
  assert.deepEqual(assess(healthy, NOW), []);
});

test('A DEPLOY IN PROGRESS IS NOT ABANDONED, through the database', async () => {
  /*
   * The grace period, which is the whole difficulty: every deploy is
   * `started` for a while. Thirty minutes is longer than the deploy lock's
   * own twenty, so a running deploy can never be reported as abandoned.
   */
  const db = createSqliteD1(await d1Schema());
  const write = async (id, worker, sha, outcome, at) => {
    await db
      .prepare(
        `INSERT INTO catalog_deployment
           (id, worker, git_sha, shipping_branch, artifact_digest, holder, recorded_at, outcome)
         VALUES (?,?,?, 'main', 'digest', 'deploy-test', ?, ?)`,
      )
      .bind(id, worker, sha, at, outcome)
      .run();
  };

  /* Started four minutes ago: a deploy that is simply still running. */
  await write(1, 'web', 'aaaaaaaaaaaa', 'started', hoursAgo(0.07));
  const running = await observe(db, NOW);
  assert.deepEqual(running.unfinishedDeploys, [], 'a deploy in progress is not a fault');

  /* Started two hours ago and never closed. */
  await write(2, 'web', 'bbbbbbbbbbbb', 'started', hoursAgo(2));
  const stale = await observe(db, NOW);
  assert.equal(stale.unfinishedDeploys.length, 1, JSON.stringify(stale.unfinishedDeploys));
  assert.equal(stale.unfinishedDeploys[0].id, 2);

  /* Closed by its own terminal row, and it stops being reported. */
  await write(3, 'web', 'bbbbbbbbbbbb', 'activated', hoursAgo(1.9));
  const closed = await observe(db, NOW);
  assert.deepEqual(closed.unfinishedDeploys, [], 'a terminal row closes it');
});

test('A LATER DEPLOY OF A DIFFERENT COMMIT DOES NOT CLOSE AN EARLIER ONE', async () => {
  /*
   * The negative control for the matching rule. Matched on worker alone,
   * tonight's four deploys would have closed the week-old orphan and the
   * fault would have vanished without anyone looking at it.
   */
  const db = createSqliteD1(await d1Schema());
  const write = async (id, worker, sha, outcome, at) => {
    await db
      .prepare(
        `INSERT INTO catalog_deployment
           (id, worker, git_sha, shipping_branch, artifact_digest, holder, recorded_at, outcome)
         VALUES (?,?,?, 'main', 'digest', 'deploy-test', ?, ?)`,
      )
      .bind(id, worker, sha, at, outcome)
      .run();
  };

  await write(1, 'web', 'oldoldoldold', 'started', hoursAgo(5));
  await write(2, 'web', 'newnewnewnew', 'started', hoursAgo(3));
  await write(3, 'web', 'newnewnewnew', 'activated', hoursAgo(2.9));

  const seen = await observe(db, NOW);
  assert.equal(seen.unfinishedDeploys.length, 1, JSON.stringify(seen.unfinishedDeploys));
  assert.equal(seen.unfinishedDeploys[0].sha, 'oldoldoldold', 'the orphan, not the closed one');
});

/* ──────────── start, completion, failure and freshness, separately ──────────── */

/*
 * THE FAULT THIS ANSWERS. On 26-27 December 2026 two consecutive runs threw
 * inside runWatchdog — before the heartbeat — and the database kept saying
 * 22:41:11 while the cron fired at 23:41 and 00:41 exactly as scheduled.
 *
 * From one timestamp, a Worker killed on arrival and a cron that stopped
 * firing are the same picture, and they need opposite responses. The first
 * hour of that outage went on the wrong question.
 */

const RUN_AT = new Date('2026-12-27T01:41:11Z');

const runRow = async (db) =>
  (
    await db
      .prepare(
        `SELECT started_at, last_checked_at, finished_at, outcome, failure_detail
           FROM catalog_watchdog_run WHERE id = 1`,
      )
      .all()
  ).results[0];

test('A STARTING RUN PROVES THE CRON FIRED, and claims nothing else', async () => {
  const db = createSqliteD1(await d1Schema());
  await recordRunStarted(db, RUN_AT);

  const row = await runRow(db);
  assert.equal(row.started_at, RUN_AT.toISOString());
  assert.equal(row.outcome, 'started');
  assert.equal(row.finished_at, null, 'nothing has finished yet');
});

test('A FAILED RUN IS A ROW, NOT A LOG LINE — and freshness stays stale', async () => {
  const db = createSqliteD1(await d1Schema());

  /* A run that completed an hour ago. */
  const earlier = new Date('2026-12-27T00:41:11Z');
  await recordHeartbeat(db, earlier, 0, 'checked');
  const healthyRow = await runRow(db);
  assert.equal(healthyRow.last_checked_at, earlier.toISOString());

  /* Now one that starts and dies the way the real one did. */
  await recordRunStarted(db, RUN_AT);
  await recordRunFailed(db, RUN_AT, 'D1_ERROR: CHECK constraint failed: kind IN (...)');

  const row = await runRow(db);
  assert.equal(row.outcome, 'failed');
  assert.equal(row.started_at, RUN_AT.toISOString(), 'the schedule fired, and it says so');
  assert.equal(row.finished_at, RUN_AT.toISOString(), 'and it stopped');
  assert.match(row.failure_detail, /CHECK constraint/, 'and why');
  assert.equal(
    row.last_checked_at,
    earlier.toISOString(),
    'freshness must NOT advance: going stale is the signal, and writing it here erases it',
  );
});

test('THE TWO OUTAGES ARE TOLD APART, which one timestamp could not do', async () => {
  const db = createSqliteD1(await d1Schema());
  const completed = new Date('2026-12-27T00:41:11Z');
  await recordHeartbeat(db, completed, 0, 'checked');

  /* Shape 1: running and failing. started_at fresh, freshness stale. */
  await recordRunStarted(db, RUN_AT);
  await recordRunFailed(db, RUN_AT, 'boom');
  const failing = await runRow(db);
  assert.ok(
    failing.started_at > failing.last_checked_at,
    'started after it last completed → it IS running, and failing',
  );

  /* Shape 2: not running at all. Nothing new arrives, so both stand still. */
  const untouched = await runRow(db);
  assert.deepEqual(untouched, failing, 'a cron that never fires writes nothing');

  /* Shape 3: recovered. A completion moves both, and clears the failure. */
  const recovered = new Date('2026-12-27T02:41:11Z');
  await recordRunStarted(db, recovered);
  await recordHeartbeat(db, recovered, 0, 'checked');
  const ok = await runRow(db);
  assert.equal(ok.outcome, 'checked');
  assert.equal(ok.last_checked_at, recovered.toISOString(), 'freshness advances on completion');
  assert.equal(ok.finished_at, recovered.toISOString());
  assert.equal(ok.failure_detail, null, 'a stale failure must not outlive its fix');
});

test('STARTING A RUN CLEARS THE PREVIOUS FAILURE but not the stale freshness', async () => {
  const db = createSqliteD1(await d1Schema());
  const completed = new Date('2026-12-27T00:41:11Z');
  await recordHeartbeat(db, completed, 0, 'checked');
  await recordRunStarted(db, RUN_AT);
  await recordRunFailed(db, RUN_AT, 'first failure');

  const next = new Date('2026-12-27T02:41:11Z');
  await recordRunStarted(db, next);
  const row = await runRow(db);
  assert.equal(row.outcome, 'started');
  assert.equal(row.failure_detail, null, 'last run’s reason must not be read as this one’s');
  assert.equal(row.finished_at, null);
  assert.equal(
    row.last_checked_at,
    completed.toISOString(),
    'still nothing has completed since 00:41',
  );
});

test('THE DATABASE NOW ACCEPTS THE KIND THAT KILLED IT', async () => {
  /*
   * The regression test for the outage itself. Before migration 0021 this
   * insert threw CHECK constraint failed, inside runWatchdog, before the
   * heartbeat — which is how two runs vanished without a trace.
   */
  const db = createSqliteD1(await d1Schema());
  for (const kind of ['identity_swapped', 'deploy_unfinished']) {
    await db
      .prepare(
        `INSERT INTO catalog_alert (key, kind, severity, first_seen_at, last_seen_at)
         VALUES (?, ?, 'warning', ?, ?)`,
      )
      .bind(`k:${kind}`, kind, RUN_AT.toISOString(), RUN_AT.toISOString())
      .run();
  }
  const kinds = (
    await db.prepare('SELECT kind FROM catalog_alert ORDER BY kind').all()
  ).results.map((r) => r.kind);
  assert.deepEqual(kinds, ['deploy_unfinished', 'identity_swapped']);
});

test('THE STATEMENT THE DEPLOYED WORKER SENDS STILL WORKS', async () => {
  /*
   * THE DEPLOY WINDOW, which INC-0013 proves is not hypothetical.
   *
   * A migration must be applied BEFORE the code that uses it, so between the
   * two there is always a period where the LIVE Worker sends the OLD
   * statement. This is that statement, verbatim — it names no `started_at`.
   *
   * Declared NOT NULL, it fails with
   *   NOT NULL constraint failed: catalog_watchdog_run.started_at
   * inside the same runWatchdog call INC-0013 died in. Measured, not assumed:
   * the first draft of 0022 did declare it NOT NULL, and this check is why it
   * does not.
   */
  const db = createSqliteD1(await d1Schema());
  await recordHeartbeat(db, new Date('2026-12-27T01:41:11Z'), 0, 'checked');

  await db
    .prepare(
      `INSERT INTO catalog_watchdog_run
         (id, last_checked_at, conditions_open, outcome,
          audit_outcome, audit_pages, audit_contradictions)
       VALUES (1, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         last_checked_at = excluded.last_checked_at,
         conditions_open = excluded.conditions_open,
         outcome = excluded.outcome,
         audit_outcome = excluded.audit_outcome,
         audit_pages = excluded.audit_pages,
         audit_contradictions = excluded.audit_contradictions`,
    )
    .bind('2026-12-27T02:41:11Z', 0, 'checked', 'audited', 5, 0)
    .run();

  const row = await runRow(db);
  assert.equal(row.last_checked_at, '2026-12-27T02:41:11Z', 'the old write lands');
  assert.equal(row.outcome, 'checked');
});

/* ──────────────── the watchdog's own silence, after INC-0013 ──────────────── */

test('THE WATCHDOG NOTICES THAT IT ITSELF WENT QUIET', () => {
  /*
   * INC-0013 in full. The cron fired every hour; each run threw before the
   * heartbeat, so the row never moved and nothing was ever raised. The gap
   * was two hours and five minutes, and the threshold is set below that on
   * purpose — chosen so the outage that prompted it would be caught.
   */
  const conditions = assess(
    {
      ...healthy,
      priorRun: {
        completedAt: hoursAgo(2.5),
        startedAt: null,
        outcome: 'checked',
        failureDetail: null,
      },
    },
    NOW,
  );

  const silent = conditions.find((c) => c.key === 'watchdog-silent');
  assert.ok(silent, 'a two-and-a-half hour gap in an hourly schedule is a fault');
  assert.equal(silent.kind, 'missed_cron');
  assert.equal(silent.severity, 'critical');
  assert.match(silent.detail, /two consecutive runs/);
});

test('ONE SKIPPED RUN IS WEATHER, NOT A FAULT', () => {
  /*
   * Cloudflare states scheduled invocation is best-effort. A watchdog that
   * alerts on a single skew is one the founder learns to ignore, and an alert
   * nobody reads is worse than no alert.
   */
  assert.deepEqual(
    assess(
      {
        ...healthy,
        priorRun: {
          completedAt: hoursAgo(1.9),
          startedAt: null,
          outcome: 'checked',
          failureDetail: null,
        },
      },
      NOW,
    ),
    [],
  );
});

test('A RUN THAT STARTED AND NEVER FINISHED IS REPORTED', () => {
  /*
   * The shape a killed Worker leaves: the start mark is the last thing
   * written, because the code never reached its own failure handler.
   */
  const conditions = assess(
    {
      ...healthy,
      priorRun: {
        completedAt: hoursAgo(1),
        startedAt: hoursAgo(1),
        outcome: 'started',
        failureDetail: null,
      },
    },
    NOW,
  );

  const died = conditions.find((c) => c.key === 'watchdog-run-died');
  assert.ok(died, 'a run still marked started never recorded an ending');
  assert.equal(died.severity, 'critical');
  assert.match(died.detail, /never finished/);
});

test('A RECORDED FAILURE IS RAISED, because a failure nobody read did not happen', () => {
  const conditions = assess(
    {
      ...healthy,
      priorRun: {
        completedAt: hoursAgo(1),
        startedAt: hoursAgo(1),
        outcome: 'failed',
        failureDetail: 'D1_ERROR: CHECK constraint failed: kind IN (...)',
      },
    },
    NOW,
  );

  const died = conditions.find((c) => c.key === 'watchdog-run-died');
  assert.ok(died, 'a failed run must reach a human, not just a column');
  assert.match(died.detail, /CHECK constraint failed/);
});

test('A HEALTHY PREVIOUS RUN RAISES NOTHING', () => {
  assert.deepEqual(
    assess(
      {
        ...healthy,
        priorRun: {
          completedAt: hoursAgo(1),
          startedAt: hoursAgo(1),
          outcome: 'checked',
          failureDetail: null,
        },
      },
      NOW,
    ),
    [],
  );
});

test('AN UNREAD PRIOR RUN DECLINES TO CHECK rather than reassuring', () => {
  /*
   * Null means the read failed or the column is not there yet — NOT that the
   * previous run was fine. Silently skipping the check is acceptable;
   * silently reporting a healthy watchdog is what INC-0013 did.
   */
  assert.deepEqual(assess({ ...healthy, priorRun: null }, NOW), []);
});

test('THE PREVIOUS RUN IS READ BEFORE THIS ONE OVERWRITES IT', async () => {
  /*
   * Order is the whole mechanism. `recordRunStarted` sets outcome to
   * 'started' for THIS run; read afterwards, every run would look like it
   * died, and the real evidence would be gone.
   */
  const db = createSqliteD1(await d1Schema());
  await db
    .prepare(
      `INSERT INTO catalog_watchdog_run
         (id, started_at, last_checked_at, finished_at, conditions_open, outcome, failure_detail)
       VALUES (1, ?1, ?1, ?1, 0, 'failed', 'the previous run blew up')`,
    )
    .bind(hoursAgo(3))
    .run();

  const before = await readPriorRun(db);
  assert.equal(before.outcome, 'failed');
  assert.equal(before.failureDetail, 'the previous run blew up');

  await recordRunStarted(db, NOW);

  const after = await readPriorRun(db);
  assert.equal(after.outcome, 'started', 'the row now describes THIS run');
  assert.equal(after.failureDetail, null, 'and the old failure is gone — so read first');
});

test('THE DEPLOY WINDOW SURVIVES EVEN WITH THE ROW ALREADY THERE', async () => {
  /*
   * The stronger form of the NOT NULL check, under production's exact
   * precondition. Production had a row, so the upsert takes the
   * ON CONFLICT DO UPDATE path — which looks like it would never evaluate a
   * NOT NULL on a column the statement does not name.
   *
   * It does. SQLite checks the constraint during the insert ATTEMPT, before
   * the conflict redirects. Measured on 27 December 2026 against the rejected
   * draft with the row present:
   *
   *     NOT NULL constraint failed: catalog_watchdog_run.started_at
   *
   * So the draft would have broken the live Worker in the same runWatchdog
   * call INC-0013 died in, in the same hourly loop, while fixing it. The
   * weaker fresh-table test could have passed while this one failed, which is
   * why both are here.
   */
  const db = createSqliteD1(await d1Schema());
  await db
    .prepare(
      `INSERT INTO catalog_watchdog_run
         (id, started_at, last_checked_at, finished_at, conditions_open, outcome)
       VALUES (1, ?1, ?1, ?1, 1, 'checked')`,
    )
    .bind('2026-12-27T02:41:11.000Z')
    .run();

  /* verbatim the statement the pre-0022 Worker sends: it names no started_at */
  await db
    .prepare(
      `INSERT INTO catalog_watchdog_run
         (id, last_checked_at, conditions_open, outcome, audit_outcome, audit_pages, audit_contradictions)
       VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (id) DO UPDATE SET
         last_checked_at = excluded.last_checked_at,
         conditions_open = excluded.conditions_open,
         outcome = excluded.outcome`,
    )
    .bind('2026-12-27T03:41:11.000Z', 1, 'checked', 'audited', 4, 0)
    .run();

  const row = await db
    .prepare('SELECT started_at, last_checked_at FROM catalog_watchdog_run WHERE id = 1')
    .first();

  /* What production actually showed at 03:43 UTC: freshness moved, the rest did not. */
  assert.equal(
    row.last_checked_at,
    '2026-12-27T03:41:11.000Z',
    'the old code still records freshness',
  );
  assert.equal(
    row.started_at,
    '2026-12-27T02:41:11.000Z',
    'and leaves the columns it does not know about',
  );
});
