/*
 * READING THE LIVE GENERATION ONCE, AND WHO IS ALLOWED TO.
 *
 * Rendering /products asked the publication pointer which generation is live
 * EIGHT times — once for the summary, the count, the page, the categories,
 * the brands, each facet tally and the families — and paid a D1 round trip
 * for the same single row each time. On 2026-12-28 this account read
 * 8,859,244 rows in a day against a 5,000,000 free-tier limit and D1 began
 * refusing reads, so eight-for-one mattered.
 *
 * The memo that fixes it is NOT safe for every caller, and the first version
 * of it was not opt-in: it broke two existing tests outright, both of them
 * right. The watchdog and the runner hold one PublicCatalogue for their
 * whole lifetime and exist to notice the generation moving; a rollback the
 * read path cannot see is not a rollback.
 *
 * So both halves are pinned here: unpinned still re-reads, pinned does not,
 * and the cost of pinning is written down rather than discovered later.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  D1OfferStore,
  PublicCatalogue,
  importFeedArchive,
  publishCatalogue,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';
import { buildFeed, gtin12, product, zipOf } from './fixtures/synthetic-feed.mjs';

const SCHEMA = await d1Schema();
const AT = '2026-11-26T08:00:00.000Z';

/** Counts how often the publication pointer is read. */
function countingPointer(db) {
  let reads = 0;
  return {
    reads: () => reads,
    db: {
      raw: db.raw,
      prepare(sql) {
        if (sql.includes('live_generation FROM catalog_publication_pointer')) reads += 1;
        return db.prepare(sql);
      },
      batch: (...args) => db.batch(...args),
      exec: (...args) => db.exec(...args),
    },
  };
}

async function published() {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('nw','Northwind','test','approved')",
    )
    .run();
  const imported = await importFeedArchive(
    zipOf(
      buildFeed([
        product({
          id: 'NW-1',
          title: 'Northwind Kettle',
          price: '41.00 USD',
          salePrice: '',
          gtin: gtin12('10000000001'),
          mpn: 'NW-MPN-1',
          lastUpdated: AT,
          productType: 'Home > Kitchen',
        }),
      ]),
    ),
    new D1OfferStore(db),
    { merchantId: 'nw', sourceFeed: 'test:shopping:0000', now: new Date(AT) },
  );
  assert.equal(imported.applied, true, 'the fixture feed did not import');
  const result = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(result.counts.eligible, 1, 'the fixture published nothing');
  return db;
}

test('PINNED, THE POINTER IS READ ONCE however many callers ask', async () => {
  const db = await published();
  const counted = countingPointer(db);
  const catalogue = new PublicCatalogue(counted.db, { pinGeneration: true });

  await Promise.all([
    catalogue.liveGeneration(),
    catalogue.liveGeneration(),
    catalogue.summary({ withWatchdog: false }),
    catalogue.list({ limit: 4 }),
    catalogue.categories(),
    catalogue.brands(),
  ]);

  assert.equal(
    counted.reads(),
    1,
    `six callers must share one pointer read, not ${counted.reads()}`,
  );
});

test('THE PROMISE IS MEMOISED, NOT THE VALUE — concurrent callers do not all miss', async () => {
  /*
   * Memoising only after the read resolves would leave every caller that
   * started together to miss an empty cache and issue the very queries this
   * exists to prevent — and the test above would still pass if they were
   * awaited one at a time. They are started together on purpose.
   */
  const db = await published();
  const counted = countingPointer(db);
  const catalogue = new PublicCatalogue(counted.db, { pinGeneration: true });
  const answers = await Promise.all(Array.from({ length: 8 }, () => catalogue.liveGeneration()));
  assert.equal(counted.reads(), 1, `eight simultaneous callers read it ${counted.reads()} times`);
  assert.equal(new Set(answers).size, 1, 'and they must all have been told the same thing');
});

test('UNPINNED IS THE DEFAULT, and it still re-reads every time', async () => {
  const db = await published();
  const counted = countingPointer(db);
  const catalogue = new PublicCatalogue(counted.db);
  await catalogue.liveGeneration();
  await catalogue.liveGeneration();
  assert.equal(counted.reads(), 2, 'the default must not cache: a rollback has to be visible');
});

test('AND AN UNPINNED INSTANCE SEES A ROLLBACK, while a pinned one does not', async () => {
  /*
   * This is the cost of pinning, stated rather than discovered. It is only
   * acceptable because a pinned instance lives for one request, and a page
   * counted against one generation and paged against another is already
   * wrong.
   */
  const db = await published();
  const live = new PublicCatalogue(db);
  const pinned = new PublicCatalogue(db, { pinGeneration: true });

  const before = await live.liveGeneration();
  assert.equal(await pinned.liveGeneration(), before, 'precondition: both start in step');

  /*
   * NULL, not `before + 1`: live_generation is a foreign key onto
   * catalog_publication_generation, so inventing a generation number that
   * was never published fails the constraint. Withdrawing the pointer is a
   * real operation and moves it just as well.
   */
  await db
    .prepare('UPDATE catalog_publication_pointer SET live_generation = NULL WHERE id = 1')
    .run();

  assert.equal(await live.liveGeneration(), null, 'the default read path must see the move');
  assert.equal(await pinned.liveGeneration(), before, 'a pinned instance keeps its one answer');
});

test('THE EPOCH IS ONE STATEMENT, and it primes the generation memo', async () => {
  /*
   * A cache key needs the generation AND the import-run count, because the
   * generation alone cannot see a price change. Asking for them separately
   * would be two round trips for one cache key, so they come from one SELECT
   * and the generation memo is filled in on the way past.
   *
   * This caught nothing when it did not exist: unpinning the epoch added a
   * read per request and every cost ceiling still passed, because one extra
   * statement is under every ceiling. The number has to be asserted exactly.
   */
  const db = await published();
  const counted = countingPointer(db);
  const catalogue = new PublicCatalogue(counted.db, { pinGeneration: true });

  const epoch = await catalogue.cacheEpoch();
  assert.match(epoch, /^\d+\.\d+$/, `the epoch must be <generation>.<imports>, got ${epoch}`);

  /* The render path asks for both. Together they must still cost one read. */
  await catalogue.liveGeneration();
  await catalogue.cacheEpoch();
  await catalogue.summary({ withWatchdog: false });

  assert.equal(
    counted.reads(),
    1,
    `the epoch and the generation must share one statement, not ${counted.reads()}`,
  );
});

test('THE EPOCH MOVES WHEN AN IMPORT RUNS, not only when the catalogue is republished', async () => {
  const db = await published();
  const before = await new PublicCatalogue(db).cacheEpoch();

  await db
    .prepare(
      `INSERT INTO catalog_import_run
         (id, merchant_id, source_feed, content_sha256, started_at, finished_at, status)
       VALUES ('run-later', 'nw', 'test:shopping:0000', 'sha-later', ?, ?, 'applied')`,
    )
    .bind('2026-11-27T02:17:00.000Z', '2026-11-27T02:17:30.000Z')
    .run();

  const after = await new PublicCatalogue(db).cacheEpoch();
  assert.notEqual(after, before, 'an import must change the epoch, or prices cache stale');
});

test('NOTHING LIVE MEANS NO EPOCH', async () => {
  const db = await published();
  await db
    .prepare('UPDATE catalog_publication_pointer SET live_generation = NULL WHERE id = 1')
    .run();
  assert.equal(
    await new PublicCatalogue(db).cacheEpoch(),
    null,
    'an epoch was minted with nothing live',
  );
});
