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
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

import {
  D1OfferStore,
  PublicCatalogue,
  importFeedArchive,
  publishCatalogue,
} from '../dist/index.js';
import { applyClassifications } from '../dist/classification/apply.js';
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
   * A cache key needs FIVE things, and every one of them is something a
   * republish cannot be relied on to move: the generation, the import-run
   * count (prices), the newest classification decision, the image-licence
   * table and the merchant table. Asking for them separately would be five
   * round trips for one cache key, so they come from one SELECT and the
   * generation memo is filled in on the way past.
   *
   * This caught nothing when it did not exist: unpinning the epoch added a
   * read per request and every cost ceiling still passed, because one extra
   * statement is under every ceiling. The number has to be asserted exactly,
   * and it is asserted here rather than in a cost ceiling for that reason.
   */
  const db = await published();
  const counted = countingPointer(db);
  const catalogue = new PublicCatalogue(counted.db, { pinGeneration: true });

  const epoch = await catalogue.cacheEpoch();
  assert.match(
    epoch,
    /^\d+\.\d+\.[0-9A-Za-z]+\.[0-9a-f]{16}\.[0-9a-f]{16}$/,
    `the epoch must be <generation>.<imports>.<decided>.<licences>.<merchants>, got ${epoch}`,
  );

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

test('THE EPOCH MOVES WHEN A CLASSIFICATION IS EDITED, though the row keeps its rowid', async () => {
  /*
   * THE WHOLE POINT, AND WHY THE IMPORT COUNTER COULD NOT DO IT.
   *
   * `apply.ts` writes with ON CONFLICT (subject, product_id) DO UPDATE. An
   * edited decision is therefore the SAME ROW: same rowid, same key, same
   * position in every index the table had before migration 0023. The epoch's
   * import segment is unmoved too, because no import ran. If `decided_at` is
   * not in the epoch, nothing here changes and a visitor is shown the old
   * brand for up to the cache TTL.
   *
   * The rewrite is driven through the REAL write path rather than by hand:
   * the product's title is changed, so the brand rule genuinely decides
   * something else and `applyClassifications` genuinely rewrites the row.
   */
  const db = await published();

  /*
   * EVERY SUBJECT, so the table holds FOUR decisions and not one.
   *
   * With a single row, `MIN(decided_at)` and `MAX(decided_at)` are the same
   * number and this test passed against either — a mutation run found that,
   * and it matters: production holds 1,016 of these rows, so an edit to any
   * row but the oldest moves the maximum and leaves the minimum exactly
   * where it was. The precondition below pins the shape rather than trusting
   * it to stay this way.
   */
  const first = await applyClassifications(db, { now: new Date(AT) });
  assert.ok(
    first.every((report) => report.written > 0),
    'precondition: the first run must record a decision for every subject',
  );
  const spread = await db
    .prepare(
      `SELECT COUNT(*) AS n, MIN(decided_at) AS lo, MAX(decided_at) AS hi
         FROM catalog_classification_override`,
    )
    .first();
  assert.ok(spread.n > 1, `precondition: more than one decision, got ${spread.n}`);
  assert.equal(spread.lo, spread.hi, 'precondition: they all start at the same instant');

  const before = await new PublicCatalogue(db).cacheEpoch();
  const rowidBefore = await db
    .prepare('SELECT MAX(rowid) AS top, COUNT(*) AS n FROM catalog_classification_override')
    .first();
  const importsBefore = await db
    .prepare('SELECT MAX(rowid) AS top FROM catalog_import_run')
    .first();

  /*
   * A title the brand rule reads differently, and ONLY the brand decision is
   * re-run — which is what a correction looks like. The other three rows keep
   * their original timestamp, so the oldest decision does not move and the
   * newest one does.
   */
  await db.prepare("UPDATE catalog_product SET title = 'Anker Northwind Kettle'").run();
  const second = (
    await applyClassifications(db, {
      now: new Date('2026-11-28T09:30:00.000Z'),
      subject: 'brand',
    })
  )[0];
  assert.ok(second.written > 0, 'precondition: the second run must actually rewrite the decision');
  const moved = await db
    .prepare(
      `SELECT MIN(decided_at) AS lo, MAX(decided_at) AS hi
         FROM catalog_classification_override`,
    )
    .first();
  assert.equal(moved.lo, spread.lo, 'precondition: the OLDEST decision must be unmoved');
  assert.notEqual(moved.hi, spread.hi, 'precondition: the newest decision must have moved');

  const rowidAfter = await db
    .prepare('SELECT MAX(rowid) AS top, COUNT(*) AS n FROM catalog_classification_override')
    .first();
  assert.deepEqual(
    [rowidAfter.top, rowidAfter.n],
    [rowidBefore.top, rowidBefore.n],
    'precondition: an edit must NOT add a row — if it did, this test proves nothing',
  );
  const importsAfter = await db.prepare('SELECT MAX(rowid) AS top FROM catalog_import_run').first();
  assert.equal(
    importsAfter.top,
    importsBefore.top,
    'precondition: no import ran, so the import segment cannot be what moves',
  );

  const after = await new PublicCatalogue(db).cacheEpoch();
  assert.notEqual(
    after,
    before,
    'an edited classification must change the epoch, or a corrected brand caches stale',
  );
});

test('THE EPOCH MOVES WHEN AN IMAGE LICENCE CHANGES, and that is the only write there is', async () => {
  /*
   * `catalog_source_permission` has no write path in the code: a revocation
   * is manual SQL. So this test performs the operation the way it is actually
   * performed, and requires the epoch to follow.
   *
   * Three distinct changes, because the gate reads three things and a digest
   * over the wrong columns would catch some and not others:
   *   · images_permitted 1 -> 0, the revocation itself;
   *   · verdict eligible -> quarantined, which withdraws the whole source;
   *   · a second merchant appearing at all.
   */
  const db = await published();
  await db
    .prepare(
      `INSERT INTO catalog_source_permission
         (id, domain, verdict, reason, audited_on, images_permitted)
       VALUES ('nw', 'northwind.example', 'eligible', 'audited', '2026-11-26', 1)`,
    )
    .run();

  const licensed = await new PublicCatalogue(db).cacheEpoch();

  await db
    .prepare("UPDATE catalog_source_permission SET images_permitted = 0 WHERE id = 'nw'")
    .run();
  const revoked = await new PublicCatalogue(db).cacheEpoch();
  assert.notEqual(revoked, licensed, 'a revoked image licence must change the epoch');

  await db
    .prepare("UPDATE catalog_source_permission SET verdict = 'quarantined' WHERE id = 'nw'")
    .run();
  const quarantined = await new PublicCatalogue(db).cacheEpoch();
  assert.notEqual(quarantined, revoked, 'a quarantined source must change the epoch');

  await db
    .prepare(
      `INSERT INTO catalog_source_permission
         (id, domain, verdict, reason, audited_on, images_permitted)
       VALUES ('other', 'other.example', 'eligible', 'audited', '2026-11-26', 1)`,
    )
    .run();
  const two = await new PublicCatalogue(db).cacheEpoch();
  assert.notEqual(two, quarantined, 'a second licensed source must change the epoch');
});

test('AND AN UNCHANGED TABLE MINTS THE SAME EPOCH TWICE', async () => {
  /*
   * The other half of the requirement, and the one a careless digest fails:
   * an epoch that moved on every read would be a cache that never hits. This
   * is also the assertion that would fail if EITHER digest depended on the
   * order `group_concat` happened to return — so there is more than one row
   * in both tables by the time it is asked.
   */
  const db = await published();
  for (const id of ['a', 'b', 'c']) {
    await db
      .prepare(
        `INSERT INTO catalog_source_permission
           (id, domain, verdict, reason, audited_on, images_permitted)
         VALUES (?, ?, 'eligible', 'audited', '2026-11-26', 1)`,
      )
      .bind(id, `${id}.example`)
      .run();
  }
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, relationship) VALUES ('second','Second','pending')",
    )
    .run();
  await applyClassifications(db, { now: new Date(AT), subject: 'brand' });

  const once = await new PublicCatalogue(db).cacheEpoch();
  const twice = await new PublicCatalogue(db).cacheEpoch();
  assert.equal(once, twice, 'the epoch moved with nothing changed: the cache would never hit');
});

test('THE DECIDED_AT LOOKUP IS A SEEK, NOT A 1,016-ROW SCAN', async () => {
  /*
   * MIGRATION 0023 IS THE REASON THIS QUESTION IS AFFORDABLE, so the link
   * between the migration and the query is asserted rather than assumed.
   * Delete the index and this fails with "SCAN", which is what a thousand
   * rows per page render looks like in a query plan — on a free tier whose
   * daily row budget was exhausted on 2026-12-28 (INC-0015).
   *
   * The plan is read from the real engine over the real migrations, which is
   * the only place the index's existence and the query's shape meet.
   */
  const db = await published();
  const plan = db.raw
    .prepare(`EXPLAIN QUERY PLAN SELECT MAX(decided_at) FROM catalog_classification_override`)
    .all()
    .map((row) => String(row.detail))
    .join(' | ');

  assert.match(
    plan,
    /SEARCH .*USING (COVERING )?INDEX catalog_classification_override_decided_at/,
    `MAX(decided_at) must use 0023's index, not walk the table. Plan: ${plan}`,
  );
  assert.doesNotMatch(
    plan,
    /SCAN catalog_classification_override\b/,
    `MAX(decided_at) is scanning the table: ${plan}`,
  );
});

test('THE LICENCE ROWS COME BACK IN KEY ORDER, which is why the digest also sorts', async () => {
  /*
   * AN ASSUMPTION PINNED, AND A MUTANT DECLARED.
   *
   * `group_concat` promises nothing about row order, so the digest sorts the
   * rows before hashing — otherwise a table whose contents had not changed
   * could mint a new epoch and throw the whole cache away. That sort is NOT
   * covered by a mutation test, and the reason is written here rather than
   * left for someone to discover: removing it changes no observable
   * behaviour, because `catalog_source_permission` has a TEXT PRIMARY KEY and
   * SQLite answers this query from that index, in `id` order, no matter what
   * order the rows were inserted in. Deleting every row and re-entering them
   * backwards — which is what a re-audit by hand looks like — comes back
   * identically ordered.
   *
   * So this test holds the assumption instead of the sort. If the engine ever
   * stops answering in key order, this fails and the sort is what will be
   * keeping the epoch stable. D1 is not this SQLite build, which is the other
   * reason the sort stays.
   */
  const db = await published();
  for (const [id, domain] of [
    ['zz-last', 'zeta.example'],
    ['aa-first', 'alpha.example'],
    ['mm-middle', 'mu.example'],
  ]) {
    await db
      .prepare(
        `INSERT INTO catalog_source_permission
           (id, domain, verdict, reason, audited_on, images_permitted)
         VALUES (?, ?, 'eligible', 'audited', '2026-11-26', 1)`,
      )
      .bind(id, domain)
      .run();
  }

  const row = await db
    .prepare('SELECT group_concat(id, char(31)) AS ids FROM catalog_source_permission')
    .first();
  const ids = String(row.ids).split('\u001f');
  assert.deepEqual(
    ids,
    [...ids].sort(),
    `inserted last-first-middle and read back ${ids.join(',')}: the digest's sort is now load-bearing`,
  );
});

test('THE EPOCH MOVES WHEN A MERCHANT CHANGES, which closes the other half of the image gate', async () => {
  /*
   * `catalog_merchant` has no write path in the code either — grep it: the
   * service only ever JOINs that table. Suspending a programme, correcting a
   * display name or pasting in a tracking url are all manual SQL, so this
   * test performs them the way they are actually performed.
   *
   * WHY THE GATE HALF MATTERS. Images are shown when
   * `m.relationship = 'approved' AND sp.verdict = 'eligible' AND
   * sp.images_permitted = 1`. The licence digest closed the second and third
   * clauses; until the merchant digest existed, suspending a programme left
   * its photographs on the page for a whole TTL. An AND gate is not half
   * closed by watching half of it.
   *
   * Each change is made and asserted ON ITS OWN, because a digest over the
   * wrong columns catches some of these and not others, and a test that
   * changed four things at once would pass on any one of them.
   */
  const db = await published();

  /*
   * THE PRECONDITION THAT MAKES THE NEXT STEP MEAN SOMETHING. Both url
   * columns start NULL. That is the case `COALESCE(…, '')` exists for: without
   * it this row's whole concatenation is NULL, `group_concat` SKIPS it, and
   * the only merchant on the site is not watched at all — the epoch would sit
   * still through every change below. Asserting the NULLs is what stops this
   * test from quietly becoming a test of a row that had urls all along.
   */
  const seeded = await db
    .prepare(
      "SELECT destination_url AS d, affiliate_url AS a FROM catalog_merchant WHERE id = 'nw'",
    )
    .first();
  assert.equal(
    seeded.d,
    null,
    'the fixture merchant was expected to start with no destination url',
  );
  assert.equal(seeded.a, null, 'the fixture merchant was expected to start with no affiliate url');

  const steps = [
    [
      'a destination url appearing on a merchant that had none',
      "UPDATE catalog_merchant SET destination_url = 'https://northwind.example/' WHERE id = 'nw'",
    ],
    [
      'a tracking url being pasted in',
      "UPDATE catalog_merchant SET affiliate_url = 'https://track.example/nw' WHERE id = 'nw'",
    ],
    [
      'a tracking url being retracted',
      "UPDATE catalog_merchant SET affiliate_url = NULL WHERE id = 'nw'",
    ],
    /*
     * The retraction comes BEFORE the suspension on purpose. The table's own
     * CHECK (affiliate_url IS NULL OR relationship = 'approved') refuses to
     * hold a tracking url for a merchant that is not approved, so suspending
     * first would be rejected by the schema — which is the schema being right.
     */
    [
      'the merchant being suspended',
      "UPDATE catalog_merchant SET relationship = 'suspended' WHERE id = 'nw'",
    ],
    [
      'the merchant being renamed',
      "UPDATE catalog_merchant SET name = 'Northwind Trading' WHERE id = 'nw'",
    ],
    [
      'a second merchant appearing at all',
      "INSERT INTO catalog_merchant (id, name, relationship) VALUES ('other','Other','pending')",
    ],
  ];

  let previous = await new PublicCatalogue(db).cacheEpoch();
  for (const [what, sql] of steps) {
    await db.prepare(sql).run();
    const next = await new PublicCatalogue(db).cacheEpoch();
    assert.notEqual(next, previous, `the epoch did not move for ${what}`);
    previous = next;
  }
});

test('BOOKKEEPING COLUMNS DO NOT MOVE THE EPOCH, because a free miss is still a miss', async () => {
  /*
   * The digest names the columns the pages render and stops there. `network`,
   * `advertiser_id` and `verified_at` change nothing a visitor can see, so a
   * digest that covered them would throw the whole cache away to re-render an
   * identical page — correct, and wasteful, and the sort of waste nobody
   * notices because the result is right.
   *
   * This is the test that fails if somebody "fixes" the digest by reaching for
   * `SELECT *`. It is deliberately the inverse of the drift test below: that
   * one requires every RENDERED column to be watched, this one requires the
   * unrendered ones not to be.
   */
  const db = await published();
  const before = await new PublicCatalogue(db).cacheEpoch();

  await db
    .prepare(
      `UPDATE catalog_merchant
          SET network = 'cj', advertiser_id = '7210525', verified_at = '2026-12-29T00:00:00.000Z'
        WHERE id = 'nw'`,
    )
    .run();

  const after = await new PublicCatalogue(db).cacheEpoch();
  assert.equal(after, before, 'bookkeeping columns threw the cache away for an identical page');
});

test('EVERY MERCHANT COLUMN THE PUBLIC QUERIES READ IS IN THE DIGEST', async () => {
  /*
   * THE DRIFT THIS CATCHES IS A FUTURE ONE, and it is the price of naming
   * columns instead of taking all of them. Today the digest covers exactly
   * what the pages render. The failure mode is somebody adding `m.network` to
   * a rendered query in a year's time: the page would then depend on a column
   * the cache key cannot see, nothing would be wrong in review, and the
   * staleness would come back with no test failing.
   *
   * So this reads the source rather than the behaviour. Across the whole
   * public read surface the aliases `m` and `hm` bind ONLY to
   * `catalog_merchant` — that is checked here too, because the moment one of
   * them is reused for another table this test starts measuring the wrong
   * thing and would say so by passing.
   *
   * A column named only in a COMMENT counts as rendered. That is the
   * conservative direction: the comments here quote the real gate, and a
   * false failure costs a reader one line of thought, while a false pass
   * costs a stale page nobody can explain.
   */
  const files = ['../src/public/read.ts', '../src/public/sort.ts'];
  const sources = await Promise.all(
    files.map(async (file) => readFile(new URL(file, import.meta.url), 'utf8')),
  );
  const source = sources.join('\n');

  const aliased = [...source.matchAll(/([A-Za-z_]+) AS (m|hm)\b/g)].map((hit) => hit[1]);
  assert.ok(aliased.length > 0, 'no `AS m` / `AS hm` join was found — the regex has gone stale');
  for (const table of aliased) {
    assert.equal(
      table,
      'catalog_merchant',
      `the alias m/hm is bound to ${table}, so this test is no longer reading merchant columns`,
    );
  }

  const marker = 'FROM catalog_merchant) AS merchants';
  const end = source.indexOf(marker);
  assert.ok(end > 0, 'the merchant subquery was not found in read.ts');
  const subquery = source.slice(Math.max(0, end - 500), end);

  const read = new Set([...source.matchAll(/\b(?:m|hm)\.([a-z_]+)/g)].map((hit) => hit[1]));
  assert.ok(
    read.has('relationship'),
    'the column regex found no `relationship` — it has gone stale',
  );
  for (const column of [...read].sort()) {
    assert.match(
      subquery,
      new RegExp(`\\b${column}\\b`),
      `the public queries read catalog_merchant.${column} but the cache epoch does not digest it, ` +
        `so a change to it would be invisible until the TTL expired`,
    );
  }
});
