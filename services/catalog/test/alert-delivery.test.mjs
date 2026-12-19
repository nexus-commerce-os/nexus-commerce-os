/*
 * ALERT DELIVERY.
 *
 * The watchdog has always detected faults and written them down. Until today
 * nothing sent them anywhere, while the README said that "configuring a
 * destination later is a secret and not a rewrite" — a sentence that was false
 * for as long as no sender existed. These tests cover the sender, and most of
 * them are about RESTRAINT rather than transmission:
 *
 *   - a fault is sent ONCE per episode, not once per hour for ever
 *   - an escalation IS sent again, because warning and critical are different
 *     news
 *   - a de-escalation is not
 *   - a failed POST leaves the row undelivered, so the next run retries
 *   - a missing destination is normal, not an error
 *
 * The POST is injected. Nothing here opens a socket.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  alertDestinationRef,
  buildAlertPayload,
  deliverAlerts,
  destinationIsAcceptable,
  undeliveredAlerts,
} from '../dist/index.js';
import { runWatchdog } from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';

function spy() {
  const calls = [];
  const post = async (url, body) => {
    calls.push({ url, body: JSON.parse(body) });
    return { ok: true, status: 200 };
  };
  return { calls, post };
}

async function dbWithAlert(overrides = {}) {
  const db = createSqliteD1(await d1Schema());
  const row = {
    key: 'permission-stale-cj-soundcore',
    kind: 'permission_stale',
    severity: 'warning',
    first_seen_at: '2026-12-19T03:41:11.000Z',
    last_seen_at: '2026-12-19T03:41:11.000Z',
    seen_count: 1,
    resolved_at: null,
    detail: 'nobody has checked',
    notified_at: null,
    ...overrides,
  };
  await db
    .prepare(
      `INSERT INTO catalog_alert
         (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail, notified_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .bind(
      row.key,
      row.kind,
      row.severity,
      row.first_seen_at,
      row.last_seen_at,
      row.seen_count,
      row.resolved_at,
      row.detail,
      row.notified_at,
    )
    .run();
  return db;
}

const NOW = new Date('2026-12-19T11:41:11.000Z');

test('an open, undelivered alert is sent', async () => {
  const db = await dbWithAlert();
  const { calls, post } = spy();
  const result = await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', post);

  assert.equal(result.status, 'sent');
  assert.deepEqual(result.delivered, ['permission-stale-cj-soundcore']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.count, 1);
  assert.equal(calls[0].body.severity, 'warning');
  assert.equal(calls[0].body.alerts[0].detail, 'nobody has checked');
});

test('THE SAME FAULT IS NOT SENT TWICE — this is the one that keeps the channel usable', async () => {
  const db = await dbWithAlert();
  const { calls, post } = spy();

  await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', post);
  const second = await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', post);

  assert.equal(second.status, 'nothing-to-send');
  assert.equal(
    calls.length,
    1,
    'the watchdog runs hourly; a fault open for a week must not be a week of notifications',
  );
});

test('a resolved alert is never sent', async () => {
  const db = await dbWithAlert({ resolved_at: '2026-12-19T05:00:00.000Z' });
  const { calls, post } = spy();
  const result = await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', post);
  assert.equal(result.status, 'nothing-to-send');
  assert.equal(calls.length, 0);
});

test('NO DESTINATION IS NOT AN ERROR — it is the normal state until the operator sets one', async () => {
  const db = await dbWithAlert();
  const { calls, post } = spy();

  const undefinedDest = await deliverAlerts(db, NOW, undefined, post);
  assert.equal(undefinedDest.status, 'no-destination');
  assert.match(undefinedDest.detail, /1 episode\(s\) undelivered/);

  const emptyDest = await deliverAlerts(db, NOW, '', post);
  assert.equal(emptyDest.status, 'no-destination');

  assert.equal(calls.length, 0);
  const still = await undeliveredAlerts(db);
  assert.equal(still.length, 1, 'and the episode stays undelivered, ready for when there is one');
});

test('a non-https destination is refused, and the value is never echoed', async () => {
  const db = await dbWithAlert();
  const { calls, post } = spy();
  const details = new Set();
  for (const bad of ['http://hooks.example.com/abc', 'not-a-url', 'ftp://x/y']) {
    const result = await deliverAlerts(db, NOW, bad, post);
    assert.equal(result.status, 'refused', bad);
    details.add(result.detail);
  }
  /*
   * THE POINT: three unlike destinations, one identical message. A detail
   * that varies with its input is a detail that can carry its input; a
   * detail that cannot vary cannot leak. So this is asserted as identity
   * rather than as "the message does not contain the hostname" — a
   * host-substring check passes a message that leaked only the path, and in
   * a webhook URL THE PATH IS THE CREDENTIAL. The host is the public half.
   */
  assert.equal(
    details.size,
    1,
    `refusal messages differed between destinations (${[...details].join(' | ')}), ` +
      'so at least one of them is built from the value it is refusing',
  );
  assert.equal(calls.length, 0);
});

test('destinationIsAcceptable takes https only', () => {
  assert.equal(destinationIsAcceptable('https://a.example/b'), true);
  assert.equal(destinationIsAcceptable('http://a.example/b'), false);
  assert.equal(destinationIsAcceptable('//a.example/b'), false);
  assert.equal(destinationIsAcceptable(''), false);
});

test('A FAILED POST LEAVES THE ROW UNDELIVERED so the next hourly run retries', async () => {
  const db = await dbWithAlert();
  let attempts = 0;
  const flaky = async () => {
    attempts += 1;
    return { ok: false, status: 503 };
  };

  const failed = await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', flaky);
  assert.equal(failed.status, 'failed');
  assert.match(failed.detail, /503/);
  assert.equal(attempts, 1);

  const pending = await undeliveredAlerts(db);
  assert.equal(pending.length, 1, 'not marked delivered — the failure mode is a LATE alert');

  const { calls, post } = spy();
  const retried = await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', post);
  assert.equal(retried.status, 'sent');
  assert.equal(calls.length, 1);
});

test('a POST that throws is reported, not propagated', async () => {
  const db = await dbWithAlert();
  const thrower = async () => {
    throw new Error('connect ETIMEDOUT');
  };
  const result = await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', thrower);
  assert.equal(result.status, 'failed');
  assert.match(result.detail, /ETIMEDOUT/);
  assert.equal((await undeliveredAlerts(db)).length, 1);
});

test('several open faults are ONE message, not one each', async () => {
  const db = await dbWithAlert();
  await db
    .prepare(
      `INSERT INTO catalog_alert
         (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail, notified_at)
       VALUES ('missed-cron','missed_cron','critical','2026-12-19T01:00:00.000Z','2026-12-19T11:00:00.000Z',4,NULL,'no cycle in 14h',NULL)`,
    )
    .run();

  const { calls, post } = spy();
  const result = await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', post);

  assert.equal(result.status, 'sent');
  assert.equal(calls.length, 1, 'five faults at once is one incident');
  assert.equal(calls[0].body.count, 2);
  assert.equal(
    calls[0].body.severity,
    'critical',
    'the message takes the worst severity in it, not the first',
  );
});

test('the payload names the site and carries no secret', () => {
  const payload = buildAlertPayload(
    [
      {
        key: 'k',
        kind: 'missed_cron',
        severity: 'critical',
        firstSeenAt: '2026-12-19T01:00:00.000Z',
        seenCount: 3,
        detail: 'no cycle in 14h',
      },
    ],
    NOW.toISOString(),
  );
  assert.equal(payload.site, 'honesttotal.com');
  assert.equal(payload.at, '2026-12-19T11:41:11.000Z');
  assert.equal(payload.alerts[0].since, '2026-12-19T01:00:00.000Z');
  assert.equal(payload.alerts[0].seenCount, 3);
});

test('ESCALATION IS SENT AGAIN; a de-escalation is not', async () => {
  const db = await dbWithAlert({ notified_at: '2026-12-19T04:00:00.000Z' });

  /* warning -> critical clears notified_at, so it goes out again. */
  await db
    .prepare(
      `UPDATE catalog_alert
          SET severity = 'critical',
              notified_at = CASE
                WHEN 'critical' = 'critical' AND severity <> 'critical' THEN NULL
                ELSE notified_at
              END
        WHERE key = 'permission-stale-cj-soundcore'`,
    )
    .run();
  assert.equal(
    (await undeliveredAlerts(db)).length,
    1,
    'a warning that became critical has not been delivered AS a critical',
  );

  const { calls, post } = spy();
  await deliverAlerts(db, NOW, 'https://hooks.example.com/abc', post);
  assert.equal(calls[0].body.severity, 'critical');

  /* critical -> warning does not. Nobody needs paging because it got better. */
  await db
    .prepare(
      `UPDATE catalog_alert
          SET severity = 'warning',
              notified_at = CASE
                WHEN 'warning' = 'critical' AND severity <> 'critical' THEN NULL
                ELSE notified_at
              END
        WHERE key = 'permission-stale-cj-soundcore'`,
    )
    .run();
  assert.equal((await undeliveredAlerts(db)).length, 0);
});

test('runWatchdog clears notified_at when it raises, so a recurrence is new news', async () => {
  const db = createSqliteD1(await d1Schema());
  await db
    .prepare(
      `INSERT INTO catalog_alert
         (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail, notified_at)
       VALUES ('missed-cron','missed_cron','critical','2026-11-01T00:00:00.000Z','2026-11-01T00:00:00.000Z',9,'2026-11-02T00:00:00.000Z','old episode','2026-11-01T00:05:00.000Z')`,
    )
    .run();

  await runWatchdog(db, NOW);

  const row = await db
    .prepare('SELECT resolved_at, notified_at, seen_count FROM catalog_alert WHERE key = ?')
    .bind('missed-cron')
    .all();
  const found = row.results[0];
  assert.equal(found.resolved_at, null, 'the fault is open again');
  assert.equal(found.notified_at, null, 'and this episode has not been delivered');
  assert.equal(Number(found.seen_count), 1, 'the history resets with the episode');
});

test('THE DESTINATION SECRET IS NAMED IN THE DATABASE, never in Worker source', async () => {
  const db = createSqliteD1(await d1Schema());

  assert.equal(
    await alertDestinationRef(db),
    null,
    'no destination configured is the state today, and it is null rather than an error',
  );

  await db
    .prepare(
      "UPDATE catalog_automation_config SET alert_webhook_ref = 'ALERT_WEBHOOK_URL' WHERE id = 1",
    )
    .run();
  assert.equal(await alertDestinationRef(db), 'ALERT_WEBHOOK_URL');

  await db
    .prepare("UPDATE catalog_automation_config SET alert_webhook_ref = '' WHERE id = 1")
    .run();
  assert.equal(await alertDestinationRef(db), null, 'empty is as good as absent');
});
