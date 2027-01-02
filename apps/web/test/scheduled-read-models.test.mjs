/*
 * THE CRON THAT KEEPS THE PRECOMPUTED ANSWERS CURRENT.
 *
 * WHY THE READER WRITES THEM. The publisher is
 * `honesttotal-catalog-runner`, built from the MAIN lineage, and main's
 * `PublicCatalogue` has no `cacheEpoch`, no `priceDrops`, no `facets`, no
 * `families` and no `deliveredTotals` -- its read layer is about 2,479 lines
 * behind this one's, because main owns publication and this lineage owns
 * reading. The builders cannot compile there. So the Worker that reads these
 * answers writes them, on its own schedule, out of the request path.
 *
 * WHAT THIS FILE REFUSES TO LET HAPPEN:
 *   · a cron handler that throws, which at the runtime is an error event and
 *     an alert for something nobody needs waking for;
 *   · a cron handler that runs without the binding and fails loudly instead of
 *     doing nothing;
 *   · a schedule that starts in the same minute as the publisher's;
 *   · a schedule too sparse for the 26-hour freshness bound.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const entry = await import(
  pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'index.js')).href
);

/** Collects what `waitUntil` was handed, so the test can await it. */
function context() {
  const promises = [];
  return { promises, ctx: { waitUntil: (p) => promises.push(p), passThroughOnException() {} } };
}

test('THE HANDLER EXISTS, because a cron trigger without one is a deploy that does nothing', () => {
  assert.equal(typeof entry.default.scheduled, 'function');
});

test('NO BINDING, NO WORK, and certainly no throw', async () => {
  const { ctx, promises } = context();
  await entry.default.scheduled({ cron: '20 1,7,13,19 * * *', scheduledTime: Date.now() }, {}, ctx);
  assert.equal(promises.length, 0, 'work was scheduled with no database to do it against');
});

test('A DATABASE THAT THROWS ON EVERY STATEMENT DOES NOT FAIL THE CRON', async () => {
  const exploding = {
    prepare() {
      throw new Error('D1 is having a day');
    },
    async batch() {
      throw new Error('D1 is having a day');
    },
    async exec() {
      throw new Error('D1 is having a day');
    },
  };
  const { ctx, promises } = context();
  await entry.default.scheduled(
    { cron: '20 1,7,13,19 * * *', scheduledTime: Date.now() },
    { CATALOG: exploding },
    ctx,
  );
  assert.equal(promises.length, 1, 'nothing was scheduled');
  /*
   * The assertion is that awaiting it RESOLVES. `doesNotReject` with an
   * explicit message, because a rejected promise handed to `waitUntil` is the
   * failure this handler's try/catch exists for, and a test that merely awaited
   * it would report the same thing as an unhandled rejection somewhere else.
   */
  await assert.doesNotReject(async () => await promises[0], 'the cron handler rejected');
});

test('THE SCHEDULE IS DECLARED, often enough and not on the publisher minute', () => {
  const toml = readFileSync(join(packageRoot, 'wrangler.toml'), 'utf8');
  const crons = [...toml.matchAll(/crons\s*=\s*\[([^\]]*)\]/g)].flatMap((match) =>
    [...match[1].matchAll(/"([^"]+)"/g)].map((cron) => cron[1]),
  );
  assert.equal(crons.length, 1, `expected one cron, found ${crons.length}: ${crons.join(' | ')}`);

  const [minute, hours] = crons[0].split(' ');
  /*
   * THE PUBLISHER RUNS AT MINUTE 17 (`17 2,14 * * *`, on the runner). Sharing
   * the minute would have two Workers computing the same epoch's answers at
   * once -- not incorrect, because the writes are idempotent and atomic, but
   * paid for twice for no reason.
   */
  assert.notEqual(minute, '17', 'this shares the publisher is minute');

  /*
   * The freshness bound is 26 hours, so a schedule must fire often enough that
   * ONE missed run still leaves a sealed set inside it. Four a day is six
   * hours between runs: two consecutive misses are still inside the bound.
   */
  const runsPerDay = hours === '*' ? 24 : hours.split(',').length;
  assert.ok(runsPerDay >= 3, `${runsPerDay} runs a day is too sparse for a 26-hour bound`);
});
