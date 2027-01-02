/*
 * THE GENERATION CACHE, EXERCISED.
 *
 * This exists because of a measured outage: 8,859,244 D1 rows read in a day
 * against a 5,000,000 free-tier limit, after one /products render was found
 * to issue 27 statements — eight of them five-table joins — for data that
 * only changes twice a day when the cron republishes.
 *
 * The node test runtime has no Cache API, so without these tests the cached
 * path would never run anywhere before production. A stub stands in for
 * `caches.default`, which is the one piece of Workers runtime this needs.
 */
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { afterEach, test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { handleCatalogPage } = await import(
  pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'catalog.js')).href
);
const catalogDist = pathToFileURL(resolve(packageRoot, '../../services/catalog/dist/index.js'));
const {
  D1OfferStore,
  PublicCatalogue,
  READ_MODELS,
  READ_MODEL_MAX_AGE_MS,
  importFeedArchive,
  publishCatalogue,
  resetReadModelAvailability,
} = await import(catalogDist.href);
const { buildFeed, gtin12, product, zipOf } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/fixtures/synthetic-feed.mjs'))
    .href
);
const { createSqliteD1, d1Schema } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/helpers/sqlite-d1.mjs')).href
);

const SCHEMA = await d1Schema();
const AT = '2026-11-26T08:00:00.000Z';
const assets = () => ({ fetch: async () => new Response('x', { status: 404 }) });

/** A Cache API that behaves like the real one for what this code uses. */
function stubCache() {
  const store = new Map();
  const stats = {
    get hits() {
      return hits;
    },
    get puts() {
      return store.size;
    },
  };
  let hits = 0;
  return {
    api: {
      default: {
        async match(request) {
          const hit = store.get(request.url);
          if (hit === undefined) return undefined;
          hits += 1;
          return new Response(hit.body, { headers: hit.headers });
        },
        async put(request, response) {
          store.set(request.url, {
            body: await response.text(),
            headers: Object.fromEntries(response.headers),
          });
        },
      },
    },
    stats,
    keys: () => [...store.keys()],
    /* So a test can assert what is IN an entry, not merely that one exists. */
    body: (key) => store.get(key)?.body ?? '',
  };
}

async function catalogueWith(n = 6) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('nw','Northwind','test','approved')",
    )
    .run();
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    rows.push(
      product({
        id: `NW-${i + 1}`,
        title: `Northwind Item ${i + 1}`,
        price: `${(19 + i).toFixed(2)} USD`,
        salePrice: '',
        gtin: gtin12(String(10000000000 + i)),
        mpn: `NW-MPN-${i + 1}`,
        lastUpdated: AT,
        productType: i % 2 === 0 ? 'Home > Drinkware' : 'Home > Lighting',
      }),
    );
  }
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'nw',
    sourceFeed: 'test:shopping:0000',
    now: new Date(AT),
  });
  assert.equal(imported.applied, true, 'the fixture feed did not import');
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.counts.eligible, n, 'the fixture published the wrong number');
  return db;
}

/** Counts every statement a render issues. */
function counting(db) {
  const log = [];
  const wrap = (sql, stmt) => ({
    bind: (...v) => wrap(sql, stmt.bind(...v)),
    all: async () => (log.push(sql), stmt.all()),
    first: async (...a) => (log.push(sql), stmt.first(...a)),
    run: async () => (log.push(sql), stmt.run()),
  });
  return {
    db: {
      raw: db.raw,
      prepare: (sql) => wrap(sql, db.prepare(sql)),
      exec: (...a) => db.exec(...a),
      batch: (...a) => db.batch(...a),
    },
    log,
  };
}

const render = async (env, path = '/products') => {
  const response = await handleCatalogPage(new Request(`https://honesttotal.com${path}`), env, 'n');
  assert.notEqual(response, null, `${path} fell through to the static export`);
  assert.equal(response.status, 200, `${path} did not render`);
  return response.text();
};

afterEach(() => {
  delete globalThis.caches;
  /*
   * The precomputed-read-model tier remembers, per isolate, that migration
   * 0027's tables are absent -- which in a test process means per RUN, so
   * whichever test rendered first would pay the one probe and every later test
   * would pay nothing. A suite that asserts statement counts cannot depend on
   * its own ordering, so the flag is cleared between tests and every test
   * measures the same thing.
   */
  resetReadModelAvailability();
});

test('A SECOND VIEW COSTS A FRACTION OF THE FIRST', async () => {
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;

  const first = counting(db);
  await render({ CATALOG: first.db, ASSETS: assets() });
  const second = counting(db);
  await render({ CATALOG: second.db, ASSETS: assets() });

  assert.ok(first.log.length > 10, `the first view should be expensive, was ${first.log.length}`);
  assert.ok(
    second.log.length * 3 < first.log.length,
    `a cached view must cost far less: ${second.log.length} vs ${first.log.length}`,
  );
  assert.ok(cache.stats.hits > 0, 'nothing was served from the cache');
});

test('THE CACHE CHANGES NOTHING A VISITOR SEES', async () => {
  /*
   * The whole risk of caching DATA rather than markup is that JSON is not
   * JavaScript: a Map becomes {}, undefined vanishes, a Date becomes a
   * string. The cached render must be byte-identical to the uncached one.
   */
  const db = await catalogueWith();
  /*
   * EVERY ROUTE, not just /products. Several of these reads answer with a
   * Map, and JSON.stringify(new Map()) is "{}" — so a Map put through the
   * plain cache comes back EMPTY with nothing failing: no brand overrides,
   * no licensed images, no families, and a page that still renders. Only a
   * comparison against the uncached render catches that.
   */
  for (const path of ['/', '/products', '/families', '/categories', '/price-drops']) {
    const uncached = await render({ CATALOG: db, ASSETS: assets() }, path);

    const cache = stubCache();
    globalThis.caches = cache.api;
    await render({ CATALOG: db, ASSETS: assets() }, path);
    const cached = await render({ CATALOG: db, ASSETS: assets() }, path);
    delete globalThis.caches;

    assert.equal(cached, uncached, `${path} differs when served from the cache`);
  }
});

test('THE KEY CARRIES THE GENERATION, so a republish is not a stale read', async () => {
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;
  await render({ CATALOG: db, ASSETS: assets() });

  /*
   * THE EPOCH IS ASKED FOR, NOT REBUILT HERE.
   *
   * This test used to re-issue the epoch's SQL and re-assemble the string, so
   * it held a second copy of a definition that lives in
   * services/catalog/src/public/read.ts — and a second copy of a rule is the
   * defect this repository keeps paying for. What it is actually for is that
   * the KEY carries the epoch; what the epoch CONTAINS, and that each of its
   * four parts moves when it should, is asserted against the database in
   * services/catalog/test/pinned-generation.test.mjs.
   */
  const generation = await new PublicCatalogue(db).cacheEpoch();
  assert.ok(generation !== null, 'precondition: the fixture must have a live epoch');
  assert.ok(cache.keys().length > 0, 'nothing was cached at all');
  for (const key of cache.keys()) {
    assert.match(key, /^https:\/\/catalog\.internal\/v1\//, `not a synthetic key: ${key}`);
    assert.ok(
      key.includes(`/v1/${generation}/`),
      `a key without the live generation cannot go stale safely: ${key}`,
    );
  }
});

test('A DIFFERENT FILTER IS A DIFFERENT ENTRY, and paging is not shared', async () => {
  /*
   * A key too coarse would serve page 1 to page 4 and the unfiltered
   * catalogue to a filtered request — wrong in a way that looks like it
   * works.
   */
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;
  const plain = await render({ CATALOG: db, ASSETS: assets() }, '/products');
  const paged = await render({ CATALOG: db, ASSETS: assets() }, '/products?offset=2');
  /*
   * `item_price_desc`, not `price_asc`. The first version of this used a
   * sort key that does not exist, which normalises to the default — so the
   * two pages matched, and the test failed while reporting a cache bug that
   * was not there. The precondition is asserted below so an invalid key
   * cannot make this pass or fail for the wrong reason again.
   */
  const sorted = await render({ CATALOG: db, ASSETS: assets() }, '/products?sort=item_price_desc');
  const titles = (html) => [...html.matchAll(/Northwind Item (\d+)/g)].map((m) => m[1]).join(',');
  assert.notEqual(
    titles(plain),
    titles(sorted),
    'precondition: this sort must actually reorder the fixture',
  );
  assert.notEqual(plain, paged, 'page two was served page one');
  assert.notEqual(plain, sorted, 'a different sort was served the default order');
});

test('A TRACKING PARAMETER IS NOT A DIFFERENT PAGE', async () => {
  /*
   * The other failure: keying on the raw URL stores one entry per inbound
   * campaign link and never hits.
   */
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;
  await render({ CATALOG: db, ASSETS: assets() }, '/products');
  const before = cache.keys().length;
  const counted = counting(db);
  await render({ CATALOG: counted.db, ASSETS: assets() }, '/products?utm_source=facebook');
  assert.equal(cache.keys().length, before, 'a utm tag created a second set of cache entries');
  assert.ok(counted.log.length < 8, `a utm tag cost a full recompute: ${counted.log.length}`);
});

test('A BROKEN CACHE IS NOT AN OUTAGE', async () => {
  /*
   * This is an optimisation and must never become a dependency.
   */
  const db = await catalogueWith();
  globalThis.caches = {
    default: {
      async match() {
        throw new Error('cache unavailable');
      },
      async put() {
        throw new Error('cache unavailable');
      },
    },
  };
  const html = await render({ CATALOG: db, ASSETS: assets() });
  assert.match(html, />6 results?</, 'the page must render from D1 when the cache is broken');
});

test('A CORRUPT ENTRY IS NOT TRUSTED INTO THE PAGE', async () => {
  const db = await catalogueWith();
  globalThis.caches = {
    default: {
      async match() {
        return new Response('this is not json', {
          headers: { 'content-type': 'application/json' },
        });
      },
      async put() {},
    },
  };
  const html = await render({ CATALOG: db, ASSETS: assets() });
  assert.match(html, />6 results?</, 'a corrupt entry must fall through to the real read');
});

test('NOTHING LIVE MEANS NOTHING CACHED', async () => {
  /*
   * A null generation is the catalogue mid-publish. Caching under that key
   * would pin the answer across the one moment it is changing.
   */
  const db = await catalogueWith();
  await db
    .prepare('UPDATE catalog_publication_pointer SET live_generation = NULL WHERE id = 1')
    .run();
  const cache = stubCache();
  globalThis.caches = cache.api;
  await handleCatalogPage(
    new Request('https://honesttotal.com/products'),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  assert.equal(cache.keys().length, 0, 'an entry was written with no live generation');
});

test('EVERY PAGE THAT WENT 503 IN THE OUTAGE IS CACHED', async () => {
  /*
   * /families, /price-drops and /categories are the three routes that
   * answered 503 outright on 2026-12-28 while /products fell back to a
   * two-product static export. The home page is the most-requested page on
   * the site. All four are listed here by name so that adding a route and
   * forgetting the cache shows up as a failing test rather than as a bill.
   */
  const db = await catalogueWith();
  const costs = {};
  for (const path of ['/', '/products', '/families', '/categories', '/price-drops']) {
    const cache = stubCache();
    globalThis.caches = cache.api;
    const first = counting(db);
    await render({ CATALOG: first.db, ASSETS: assets() }, path);
    const second = counting(db);
    await render({ CATALOG: second.db, ASSETS: assets() }, path);
    costs[path] = [first.log.length, second.log.length];
    /*
     * AN ABSOLUTE CEILING, not just "less than before".
     *
     * A relative assertion would have passed happily through the release
     * that took /products from 13 statements to 27, because 27 was still
     * less than 27. The incident that followed (INC-0015) was a correctness
     * suite with no cost axis, so this is the cost axis: a change that makes
     * a cold render cost more than this has to come and edit the number, in
     * a diff someone reads.
     *
     * THESE ARE THE MEASURED MAXIMA, WITH NO SLACK LEFT IN THEM. They were
     * 22 and 5 against a measured 20 and 3 — two spare statements on each.
     * Then the availability facet went from three serial COUNT(*)s to one
     * conditional SUM and the drops filter stopped scanning five times, and
     * /products fell to 18 cold and 2 warm. Two spare statements is exactly
     * enough room for that whole saving to come back later unnoticed, which
     * is the failure this test exists to prevent. A ceiling with slack in it
     * is not a ceiling.
     *
     * Measured 2026-12-31: / is 11 cold and 3 warm, /products 18 and 2,
     * /families and /categories 3 and 1, /price-drops 2 and 1. The numbers
     * below are the maxima of those. Raising either is allowed; it just has
     * to be deliberate and visible.
     *
     * Re-measured 2027-01-02, after the three drops cache keys became one:
     * / is 10 cold, one statement cheaper, because the home page no longer
     * asks priceDrops() a second time for its strip. The CEILINGS are
     * unchanged -- they are /products' numbers, and /products did not move --
     * so this is recorded rather than banked. Lowering the ceiling to 10
     * would be lowering it to a figure this route does not set.
     *
     * The tightening is PR #284's, which made the same cost argument about
     * the same facet before this branch existed.
     */
    assert.ok(
      first.log.length <= 18,
      `${path} costs ${first.log.length} statements cold — the ceiling is 18 (see INC-0015)`,
    );
    /*
     * ONE, because one is what a warm render actually needs: the cacheEpoch
     * read that mints the key. It was 3 for `/` and 2 for `/products` until
     * 2026-12-31, and the difference was priceDrops() — 7,344 rows a call,
     * measured on production — running UNCACHED on the two busiest pages
     * while /price-drops, which almost nobody opens, was the only route that
     * cached it. The home page paid it TWICE per render, once for the badges
     * and once for the strip.
     *
     * A ceiling of 1 means a new uncached read on any of these routes fails
     * here rather than on the bill.
     */
    assert.ok(
      second.log.length <= 1,
      `${path} costs ${second.log.length} statements warm — the ceiling is 1 (see INC-0015)`,
    );
    assert.ok(
      second.log.length < first.log.length,
      `${path} costs the same on a second view: ${second.log.length} vs ${first.log.length}`,
    );
  }
  /* Printed so the numbers are visible in CI output, not just asserted. */
  console.log('    statements per view (cold, warm):', JSON.stringify(costs));
});

test('A PRICE CHANGE IS VISIBLE IMMEDIATELY, republish or no republish', async () => {
  /*
   * THIS TEST EXISTS BECAUSE THE FIRST VERSION OF IT FAILED, and it was the
   * code that was wrong, not the test.
   *
   * The cache was keyed on the live generation, on the assumption that a
   * price update arrives with a republish. It does not.
   * `catalog_published_product` records which products are published, not
   * what they cost; prices live in `catalog_merchant_offer` and are read at
   * render time. Measured: an offer went from 19.00 to 9,999.00, the
   * catalogue was republished, and the live generation was still 1.
   *
   * So a generation-keyed cache served a stale PRICE — on a site whose whole
   * proposition is that the price is the merchant's real one. The key now
   * carries the import-run count as well, which every price change bumps.
   *
   * Note this does NOT republish: it changes a price the way an import does
   * and requires the page to follow, with the cache warm.
   */
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;

  const before = await render({ CATALOG: db, ASSETS: assets() });
  assert.match(before, /19\.00/, 'precondition: the fixture price is on the page');
  assert.ok(cache.keys().length > 0, 'precondition: something was cached');

  /* What an import does: change the price, and record that an import ran. */
  await db.prepare('UPDATE catalog_merchant_offer SET list_price_minor = 999900').run();
  await db
    .prepare(
      `INSERT INTO catalog_import_run
         (id, merchant_id, source_feed, content_sha256, started_at, finished_at, status)
       VALUES ('run-2', 'nw', 'test:shopping:0000', 'sha-2', ?, ?, 'applied')`,
    )
    .bind('2026-11-27T02:17:00.000Z', '2026-11-27T02:17:30.000Z')
    .run();

  const after = await render({ CATALOG: db, ASSETS: assets() });
  assert.match(after, /9,?999\.00/, 'a changed price must reach the page at once');
  assert.doesNotMatch(after, /19\.00/, 'and the old price must be gone');
});

test('A WITHDRAWN OFFER DOES NOT LINGER IN A CACHED PAGE', async () => {
  /*
   * The same mechanism, for the other thing the founder named. An offer
   * going inactive is not a republish either.
   */
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;

  const before = await render({ CATALOG: db, ASSETS: assets() });
  assert.match(before, /19\.00/, 'precondition: the offer is priced on the page');

  /*
   * `inactive_since` is set too, because the table requires it:
   * CHECK ((state = 'inactive') = (inactive_since IS NOT NULL)). Writing the
   * state alone is rejected, which is the schema refusing a half-withdrawn
   * offer — exactly what it should do.
   */
  await db
    .prepare("UPDATE catalog_merchant_offer SET state = 'inactive', inactive_since = ?")
    .bind('2026-11-27T02:17:00.000Z')
    .run();
  await db
    .prepare(
      `INSERT INTO catalog_import_run
         (id, merchant_id, source_feed, content_sha256, started_at, finished_at, status)
       VALUES ('run-3', 'nw', 'test:shopping:0000', 'sha-3', ?, ?, 'applied')`,
    )
    .bind('2026-11-27T02:17:00.000Z', '2026-11-27T02:17:30.000Z')
    .run();

  const after = await render({ CATALOG: db, ASSETS: assets() });
  assert.doesNotMatch(after, /19\.00/, 'a withdrawn offer was still priced from the cache');
});

test('THE STALENESS WINDOW IS WHAT THE CODE CLAIMS IT IS', async () => {
  /*
   * WHAT THIS TTL STILL COVERS is now ONE case: a `decided_at` backdated by
   * hand, which `MAX(decided_at)` cannot see because it only moves forward.
   * Everything else the epoch asks for outright — the generation, the last
   * import, the newest decision, the image licences and the merchant table —
   * so for those the window is zero rather than this number.
   *
   * That is why this is an hour and not five minutes, and why the number
   * moving is worth a test rather than a commit message: a number in a
   * comment is not a guarantee, so this reads it off the entry that was
   * actually written. If the epoch ever stops asking for one of those tables,
   * THIS test keeps passing and the exposure comes back silently — the tests
   * that guard against that are in
   * services/catalog/test/pinned-generation.test.mjs.
   */
  const db = await catalogueWith();
  const stored = [];
  globalThis.caches = {
    default: {
      async match() {
        return undefined;
      },
      async put(request, response) {
        stored.push(response.headers.get('cache-control'));
      },
    },
  };
  await render({ CATALOG: db, ASSETS: assets() });
  assert.ok(stored.length > 0, 'nothing was written to the cache');
  for (const header of stored) {
    assert.match(
      header ?? '',
      /max-age=3600\b/,
      `an entry may outlive the stated window: ${header}`,
    );
  }
});

test('TWO SIMULTANEOUS RENDERS DO NOT CORRUPT EACH OTHER', async () => {
  /*
   * Both arrive on a cold cache, so both compute and both write the same
   * keys. The requirement is not that one of them wins a race — it is that
   * each gets a correct page and the entries left behind are usable.
   */
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;

  const [a, b] = await Promise.all([
    render({ CATALOG: db, ASSETS: assets() }),
    render({ CATALOG: db, ASSETS: assets() }),
  ]);
  assert.equal(a, b, 'two concurrent renders disagreed');

  const third = await render({ CATALOG: db, ASSETS: assets() });
  assert.equal(third, a, 'what the race left in the cache is not what the page renders');
});

/*
 * A CATALOGUE PUBLISHED JUST NOW, so the precomputed read models it writes are
 * inside their freshness bound.
 *
 * `catalogueWith` publishes at a FIXED PAST DATE, which is right for every test
 * that does not care: a fixed clock keeps slugs, prices and fingerprints
 * reproducible. It also means the read models it writes are weeks old and the
 * reader refuses them, so those tests measure the fallback path and are
 * unaffected by any of this -- which is deliberate, and is why the statement
 * ceilings elsewhere in this file did not move.
 *
 * These tests are about the tier itself, so they need a recent publication.
 */
async function freshCatalogue(n = 12) {
  const now = new Date();
  const at = now.toISOString();
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('nw','Northwind','test','approved')",
    )
    .run();
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    rows.push(
      product({
        id: `NW-${i + 1}`,
        title: `Northwind Item ${i + 1}`,
        price: `${(19 + i).toFixed(2)} USD`,
        salePrice: '',
        gtin: gtin12(String(10000000000 + i)),
        mpn: `NW-MPN-${i + 1}`,
        lastUpdated: at,
        productType: i % 2 === 0 ? 'Home > Drinkware' : 'Home > Lighting',
      }),
    );
  }
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'nw',
    sourceFeed: 'test:shopping:0000',
    now,
  });
  assert.equal(imported.applied, true, 'the fixture feed did not import');
  const published = await publishCatalogue(db, { now });
  assert.equal(published.counts.eligible, n, 'the fixture published the wrong number');
  return { db, published, now };
}

/** Every precomputed row for an epoch, as the reader would find them. */
async function readModelRows(db) {
  const rows = await db
    .prepare('SELECT epoch, name, payload, computed_at FROM catalog_generation_read_model')
    .all();
  return rows.results ?? [];
}

test('PUBLICATION WRITES THE EXPENSIVE ANSWERS, and seals them in one batch', async () => {
  /*
   * The writer's whole contract in one test: every registered name is written,
   * the seal counts them, and the seal's count matches what is actually there.
   * The count is the completeness assertion -- a payload lost after sealing is
   * meant to be DETECTED rather than assumed away.
   */
  const { db, published } = await freshCatalogue();
  assert.equal(published.readModels?.skipped, null, 'the writer reported a failure');
  assert.equal(
    published.readModels?.written,
    READ_MODELS.length,
    'not every registered read model was written',
  );

  const rows = await readModelRows(db);
  assert.deepEqual(
    rows.map((r) => r.name).sort(),
    READ_MODELS.map((m) => m.name).sort(),
    'the rows in the table are not the registered names',
  );
  const seal = await db
    .prepare('SELECT epoch, count FROM catalog_generation_read_model_seal')
    .all();
  assert.equal(seal.results.length, 1, 'there is not exactly one seal');
  assert.equal(seal.results[0].count, rows.length, 'the seal count disagrees with the payloads');
  assert.ok(
    rows.every((r) => r.epoch === seal.results[0].epoch),
    'a payload is keyed to an epoch the seal does not cover',
  );
});

test('NO PRECOMPUTED PAYLOAD CONTAINS RENDERED HTML', async () => {
  /*
   * The same rule the Cache API tier is built around, asserted of the second
   * tier too rather than assumed to inherit it. Every page carries a
   * per-response CSP nonce, so a stored page would serve one nonce to everyone
   * for as long as the ROW lived -- and a row has no TTL at all, which makes
   * this worse here than it would have been there.
   */
  const { db } = await freshCatalogue();
  const rows = await readModelRows(db);
  assert.ok(rows.length > 0, 'precondition: nothing was precomputed');
  for (const row of rows) {
    assert.doesNotMatch(
      String(row.payload),
      /<!DOCTYPE|<html|<script|nonce=/i,
      `the ${row.name} payload contains rendered markup`,
    );
  }
});

test('A PRECOMPUTED PAGE IS THE SAME PAGE, byte for byte', async () => {
  /*
   * THE ASSERTION THAT MATTERS MOST. Everything else here is about cost; this
   * is about whether the cheap answer is the SAME answer.
   *
   * Two renders of the same catalogue, one served from the precomputed rows and
   * one with those rows deleted so every read computes live, compared byte for
   * byte. If any builder in READ_MODELS produced a different shape than the
   * call site it is named for -- a different limit, a different query, a Map
   * where an array was expected, raw category names where labelled ones were --
   * the pages differ and this fails. Two of them DID differ while this was
   * being written, which is why the registry is shorter than it first was.
   */
  for (const path of ['/', '/products', '/price-drops']) {
    const { db } = await freshCatalogue();

    globalThis.caches = stubCache().api;
    resetReadModelAvailability();
    const fromStore = await render({ CATALOG: db, ASSETS: assets() }, path);

    await db.prepare('DELETE FROM catalog_generation_read_model').run();
    await db.prepare('DELETE FROM catalog_generation_read_model_seal').run();
    globalThis.caches = stubCache().api;
    resetReadModelAvailability();
    const computed = await render({ CATALOG: db, ASSETS: assets() }, path);

    assert.equal(
      fromStore,
      computed,
      `${path} renders differently from precomputed rows than from a live read`,
    );
  }
});

test('A PRECOMPUTED RENDER READS FEWER STATEMENTS, measured not assumed', async () => {
  /*
   * The point of the whole tier, as a number. A cold render is what the Cache
   * API cannot help with -- it is per-colo with a one-hour TTL, so every key is
   * refilled once an hour per colo whether anybody visits or not, and measured
   * on production that is where the row budget went.
   */
  const counts = {};
  for (const path of ['/', '/products', '/price-drops']) {
    const { db } = await freshCatalogue();

    globalThis.caches = stubCache().api;
    resetReadModelAvailability();
    const withStore = counting(db);
    await render({ CATALOG: withStore.db, ASSETS: assets() }, path);

    await db.prepare('DELETE FROM catalog_generation_read_model').run();
    await db.prepare('DELETE FROM catalog_generation_read_model_seal').run();
    globalThis.caches = stubCache().api;
    resetReadModelAvailability();
    const without = counting(db);
    await render({ CATALOG: without.db, ASSETS: assets() }, path);

    counts[path] = [without.log.length, withStore.log.length];

    /*
     * STATEMENTS ARE A PROXY, AND ON ONE PATH THE PROXY SAYS NOTHING.
     *
     * /price-drops costs three statements either way -- epoch, then either the
     * history CTE or a seal plus a payload. The statement COUNT is identical
     * and the rows read are 7,345 against about two, which is the entire point
     * and is invisible to this harness. Asserting "fewer statements" on every
     * path would have been a true-looking assertion that fails on the path the
     * work matters most on.
     *
     * So: the count must not INCREASE anywhere, and the expensive statements
     * must not RUN anywhere. The second is the real assertion -- it names the
     * SQL rather than counting it -- and it is the one a regression trips.
     */
    assert.ok(
      withStore.log.length <= without.log.length,
      `${path} costs more precomputed: ${withStore.log.length} vs ${without.log.length}`,
    );
    const expensive = withStore.log.filter(
      (sql) =>
        /WITH eff AS/.test(sql) ||
        /SUM\(CASE WHEN COALESCE\(av\.in_stock/.test(sql) ||
        /brand_ov\.normalised_value AS k/.test(sql),
    );
    assert.deepEqual(
      expensive.map((sql) => sql.replace(/\s+/g, ' ').slice(0, 40)),
      [],
      `${path} still ran an aggregate that was precomputed for it`,
    );

    /* And the control must prove those statements were there to be removed. */
    const expensiveBefore = without.log.filter(
      (sql) =>
        /WITH eff AS/.test(sql) ||
        /SUM\(CASE WHEN COALESCE\(av\.in_stock/.test(sql) ||
        /brand_ov\.normalised_value AS k/.test(sql),
    );
    assert.ok(
      expensiveBefore.length > 0,
      `precondition: ${path} ran no expensive aggregate even without the tier`,
    );
  }
  console.log('    cold statements (computed, precomputed):', JSON.stringify(counts));
});

test('AN UNSEALED SET IS NOT READ, and costs one statement to find out', async () => {
  /*
   * A publication can be interrupted, and a reader that trusted payloads
   * without a seal could assemble one page from two different pictures of the
   * catalogue. The seal is written in the same batch as the payloads, so this
   * state cannot arise by accident -- it is forced here, because "cannot arise"
   * is a claim worth testing.
   *
   * The statement count is the second half: one probe answers for every name,
   * not one probe per name. That cost seven extra reads per render before it
   * was moved to the seal, which is an optimisation that charges money.
   */
  const { db } = await freshCatalogue();
  await db.prepare('DELETE FROM catalog_generation_read_model_seal').run();

  globalThis.caches = stubCache().api;
  resetReadModelAvailability();
  const unsealed = counting(db);
  const page = await render({ CATALOG: unsealed.db, ASSETS: assets() }, '/products');

  await db.prepare('DELETE FROM catalog_generation_read_model').run();
  globalThis.caches = stubCache().api;
  resetReadModelAvailability();
  const none = counting(db);
  const control = await render({ CATALOG: none.db, ASSETS: assets() }, '/products');

  assert.equal(page, control, 'an unsealed set changed the page');
  assert.equal(
    unsealed.log.length,
    none.log.length,
    `unsealed payloads were read: ${unsealed.log.length} statements against ${none.log.length}`,
  );
});

test('A SET OLDER THAN ITS BOUND IS NOT READ, even though the epoch still matches', async () => {
  /*
   * The epoch is meant to be sufficient on its own: it digests the generation,
   * the newest import, the newest classification, every licence and every
   * merchant. This is the bound on "meant to be". The tier this sits behind
   * capped the same risk at an hour; a table has no TTL, so removing that cap
   * silently would trade a measured cost for an unmeasured exposure.
   *
   * The epoch is deliberately NOT changed here -- only the clock -- so the row
   * is refused for its age and nothing else.
   */
  const { db } = await freshCatalogue();
  const old = new Date(Date.now() - (READ_MODEL_MAX_AGE_MS + 60_000)).toISOString();
  await db.prepare('UPDATE catalog_generation_read_model_seal SET sealed_at = ?').bind(old).run();

  globalThis.caches = stubCache().api;
  resetReadModelAvailability();
  const stale = await render({ CATALOG: db, ASSETS: assets() }, '/products');

  await db.prepare('DELETE FROM catalog_generation_read_model').run();
  await db.prepare('DELETE FROM catalog_generation_read_model_seal').run();
  globalThis.caches = stubCache().api;
  resetReadModelAvailability();
  const computed = await render({ CATALOG: db, ASSETS: assets() }, '/products');

  assert.equal(stale, computed, 'a set past its age bound was served');
});

test('A PUBLICATION STILL SUCCEEDS WHEN THE READ-MODEL TABLES ARE NOT THERE', async () => {
  /*
   * Applying migration 0027 is a separate act from deploying the code that
   * uses it -- that was INC-0002 -- so there is a real window, and production
   * is in it now, where this code is live and the tables are not.
   *
   * A live, correct catalogue with no precomputed answers is a working site. A
   * publication rolled back because an optimisation could not be stored is not.
   */
  const withoutTables = SCHEMA.split('CREATE TABLE IF NOT EXISTS catalog_generation_read_model')[0];
  const db = createSqliteD1(withoutTables);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('nw','Northwind','test','approved')",
    )
    .run();
  const now = new Date();
  const rows = [];
  for (let i = 0; i < 6; i += 1) {
    rows.push(
      product({
        id: `NW-${i + 1}`,
        title: `Northwind Item ${i + 1}`,
        price: `${(19 + i).toFixed(2)} USD`,
        salePrice: '',
        gtin: gtin12(String(10000000000 + i)),
        mpn: `NW-MPN-${i + 1}`,
        lastUpdated: now.toISOString(),
        productType: 'Home > Drinkware',
      }),
    );
  }
  await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'nw',
    sourceFeed: 'test:shopping:0000',
    now,
  });

  const published = await publishCatalogue(db, { now });
  assert.equal(published.counts.eligible, 6, 'the publication did not publish');
  assert.equal(published.generation, 1, 'the pointer did not move');
  assert.ok(
    (published.readModels?.skipped ?? '').length > 0,
    'a missing table was not reported as a skip',
  );
  assert.equal(published.readModels?.written, 0, 'something was written with no table to write to');

  /* And the site still renders, from live reads. */
  globalThis.caches = stubCache().api;
  resetReadModelAvailability();
  const html = await render({ CATALOG: db, ASSETS: assets() }, '/products');
  assert.match(html, /Northwind Item/, 'the catalogue did not render without the tables');
});

test('A BURST ONTO A COLD CACHE COMPUTES ONCE, not once per request', async () => {
  /*
   * WHAT THIS IS ABOUT, and why a cache alone did not cover it.
   *
   * An entry expires at an instant, not gradually, so everything in flight at
   * that instant misses together -- and before this, each of those misses ran
   * the full read on its own and then all of them stored the same answer. The
   * dearest read on this site costs about 7,345 rows, measured, so a burst of
   * crawler requests arriving in one second after an expiry paid for the whole
   * burst.
   *
   * The assertion is deliberately NOT "exactly one computation". It is that
   * six concurrent cold renders cost materially less than six serial ones,
   * with the floor being the one statement each render must make on its own
   * account: `cacheEpoch()` mints the key and therefore can never come from
   * behind it. Six renders can never cost fewer than six.
   *
   * AND IT ONLY HOLDS INSIDE ONE ISOLATE. Two isolates or two colocations
   * still compute separately and nothing here pretends otherwise; a Durable
   * Object would coordinate them and this project is on the free tier on
   * purpose. So: a real reduction with a named ceiling.
   */
  const base = await catalogueWith(12);
  await withADrop(base, { offerIndex: 1 });

  /* What ONE cold render costs, measured rather than assumed. */
  globalThis.caches = stubCache().api;
  const alone = counting(base);
  await render({ CATALOG: alone.db, ASSETS: assets() }, '/');
  const one = alone.log.length;

  /* Six at once, onto a cache that starts empty. */
  globalThis.caches = stubCache().api;
  const burst = counting(base);
  await Promise.all(
    Array.from({ length: 6 }, () => render({ CATALOG: burst.db, ASSETS: assets() }, '/')),
  );
  const six = burst.log.length;

  console.log(`    cold render: 1 request = ${one} statements, 6 at once = ${six}`);
  assert.ok(six >= 6, `precondition: six renders must each read the epoch, got ${six}`);
  assert.ok(
    six < one * 2,
    `a burst still pays per request: ${six} statements for six renders, ${one} for one`,
  );
});

test('A SEARCH PHRASE IS FOLDED ONTO ONE KEY, and a huge one is capped', async () => {
  /*
   * Every distinct `?q=` is a guaranteed miss at full price, so the spellings
   * that mean the same thing must not each mint an entry.
   */
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;

  await render({ CATALOG: db, ASSETS: assets() }, '/products?q=northwind%20item');
  const afterFirst = cache.keys().length;
  await render({ CATALOG: db, ASSETS: assets() }, '/products?q=%20%20northwind%20%20%20item%20%20');
  assert.equal(
    cache.keys().length,
    afterFirst,
    'whitespace variants of one phrase created separate cache entries',
  );

  const huge = 'a'.repeat(5000);
  const counted = counting(db);
  await render({ CATALOG: counted.db, ASSETS: assets() }, `/products?q=${huge}`);
  const long = cache.keys().filter((k) => k.length > 400);
  assert.equal(long.length, 0, `a 5,000-character phrase became a cache key: ${long[0] ?? ''}`);
});

test('AN ABSURD OFFSET IS NOT A FREE CACHE KEY', async () => {
  const db = await catalogueWith();
  const cache = stubCache();
  globalThis.caches = cache.api;
  await render({ CATALOG: db, ASSETS: assets() }, '/products?offset=99999999');
  await render({ CATALOG: db, ASSETS: assets() }, '/products?offset=88888888');
  for (const key of cache.keys()) {
    assert.ok(
      !/offset=9999|offset=8888/.test(decodeURIComponent(key)),
      `an unclamped offset reached the cache key: ${key}`,
    );
  }
});

/*
 * ────────────────────────────────────────────────────────────────────────
 * THE DROPS CACHE, added 2026-12-31 after priceDrops() — 7,344 rows a call
 * measured on production, 63% of everything this database read — was found
 * running UNCACHED on the home and listing pages while /price-drops, the
 * route almost nobody opens, was the only one that cached it.
 *
 * The tests above already cover generation invalidation, price freshness,
 * withdrawn offers, a broken cache, a corrupt entry and concurrent renders.
 * These cover what the FIX itself newly risks, which is a different list.
 * ────────────────────────────────────────────────────────────────────────
 */

/*
 * Give one offer a falling price, so there is a real drop to find.
 *
 * TWO IMPORT RUNS, not one. The schema enforces one history row per offer
 * per run — the first version of this helper wrote both observations under a
 * single run id and the database refused it, which is the constraint doing
 * exactly its job: a price history with two prices from one import is not a
 * history, it is a contradiction.
 */
async function withADrop(
  db,
  { offerIndex = 1, offerId: given = null, tag = '', from = 9900, to = 4900 } = {},
) {
  const offers = await db.prepare('SELECT id FROM catalog_merchant_offer ORDER BY id').all();
  const offerId = given ?? offers.results[offerIndex].id;
  const label = given === null ? String(offerIndex) : `${tag}`;
  let n = 0;
  for (const [at, minor] of [
    ['2026-11-20T00:00:00.000Z', from],
    ['2026-11-27T00:00:00.000Z', to],
  ]) {
    const runId = `run-drop-${label}-${n}`;
    await db
      .prepare(
        `INSERT INTO catalog_import_run
           (id, merchant_id, source_feed, content_sha256, started_at, finished_at, status)
         VALUES (?, 'nw', 'test:shopping:0000', ?, ?, ?, 'applied')`,
      )
      .bind(runId, `sha-${runId}`, at, at)
      .run();
    await db
      .prepare(
        `INSERT INTO catalog_offer_price_history
           (id, offer_id, import_run_id, observed_at, list_price_minor, sale_price_minor, currency, availability)
         VALUES (?, ?, ?, ?, ?, NULL, 'USD', 'in_stock')`,
      )
      .bind(`h-${label}-${n}`, offerId, runId, at, minor)
      .run();
    n += 1;
  }
  await db
    .prepare('UPDATE catalog_merchant_offer SET list_price_minor = ? WHERE id = ?')
    .bind(to, offerId)
    .run();
  return offerId;
}

test('ONE QUERY IS ONE ENTRY, and the strip is a slice of it rather than a second ask', async () => {
  /*
   * THIS TEST REPLACES ITS OWN OPPOSITE, and the reason is measured.
   *
   * It used to read "TWO LIMITS OF ONE QUERY ARE TWO ENTRIES" and it was
   * right at the time: the home page asked priceDrops() twice, at 250 for the
   * badge map and 8 for the strip, and caching both under one key would have
   * capped the badges at 8 or handed the strip 250. That was a real bug and
   * the test stopped it.
   *
   * What changed is what the cache costs. The Cache API is per-colocation and
   * an entry lives an hour, so each distinct KEY is refilled once an hour per
   * colo whether or not anyone visits. Measured on production 2027-01-02:
   * thirty consecutive requests added ZERO calls to this query (insights count
   * 140 before, 140 after) while the count still climbed about six an hour on
   * its own — three keys over one query, refilling. The keys were the cost.
   *
   * So there is ONE key now, asked at 250, and the strip is `.slice(0, 8)` of
   * it. The old hazard has not gone away; it has moved, so the assertions move
   * with it. A single key is only correct while the badges are NOT capped at
   * the strip's length, and that is what the second half of this test pins.
   */
  const db = await catalogueWith(12);
  /* Ten dropped products, which is more than the strip's eight. */
  for (let i = 1; i <= 10; i += 1) {
    await withADrop(db, { offerIndex: i, from: 8800 + i * 100, to: 2200 });
  }
  const cache = stubCache();
  globalThis.caches = cache.api;

  const html = await render({ CATALOG: db, ASSETS: assets() }, '/');
  /* Decoded, because the key is a URL and the colon arrives as %3A. */
  const keys = cache.keys().map((k) => decodeURIComponent(k));
  const pool = keys.filter((k) => k.endsWith('/priceDrops:pool'));
  assert.equal(pool.length, 1, `the one drops entry is missing: ${keys.join(' ')}`);
  assert.deepEqual(
    keys.filter((k) => k.endsWith('/verifiedDrops') || k.endsWith('/home:drops8')),
    [],
    'a second entry for the same query came back',
  );

  /*
   * THE DISCRIMINATING HALF. One key is only safe because the one ask is the
   * BIG one. Asking at 8 and sharing that would pass every assertion above
   * and silently cap the badges — so count them: ten products dropped, ten
   * cards must say so.
   */
  const badges = html.match(/class="ht-drop"/g) ?? [];
  /*
   * AT LEAST ten, not exactly ten: the home page also badges its lead card,
   * so a dropped product in that slot is marked twice and the honest count is
   * 10 cards plus 1 hero. The bound is still discriminating — a pool asked at
   * 8 can badge at most 8 distinct products, so at most 9 with the hero
   * repeat, and this fails. Pinning an exact 11 would instead fail the next
   * time the hero moves, which is not what this test is for.
   */
  assert.ok(
    badges.length >= 10,
    `the badge map was capped by the strip: ${badges.length} badges for 10 dropped products`,
  );
});

test('A CACHED DROP IS STILL A NUMBER WHEN IT COMES BACK', async () => {
  /*
   * A price that comes back from JSON as the STRING "9900" formats as
   * something else entirely, and the warm render is the only one that reads
   * the entry back — so the warm render is what is checked.
   *
   * The layer moved and the risk did not. verifiedDrops() used to be a Map
   * stored as entries by generationScopedMap; it is now built in memory from
   * the cached POOL, so it is the pool's rows that make the round trip. That
   * is a plain array of plain objects, which is less to go wrong, but "less"
   * is not "none" and this still asserts the figures on the warm page.
   */
  const db = await catalogueWith(12);
  await withADrop(db, { offerIndex: 1 });
  const cache = stubCache();
  globalThis.caches = cache.api;

  const cold = await render({ CATALOG: db, ASSETS: assets() }, '/');
  const warm = await render({ CATALOG: db, ASSETS: assets() }, '/');
  assert.ok(
    cache.keys().some((k) => decodeURIComponent(k).endsWith('/priceDrops:pool')),
    'precondition: it was cached',
  );
  /* The discriminating assertion: the warm page says what the cold page said. */
  assert.match(cold, /99\.00/, 'precondition: the old price is shown as a struck-through figure');
  assert.match(warm, /99\.00/, 'a cached drop lost its previous price on the way back');
  assert.match(warm, /49\.00/, 'a cached drop lost its current price on the way back');
});

test('NO RENDERED HTML IS EVER PUT IN THE CACHE', async () => {
  /*
   * The rule the whole cache was designed around: every page carries a
   * per-response CSP nonce, so caching HTML would serve one nonce to
   * everybody for an hour — exactly the reuse a nonce exists to prevent.
   * Data is cached; HTML is rendered fresh. This asserts it of every entry
   * rather than trusting the comment that says so.
   */
  const db = await catalogueWith(12);
  await withADrop(db, { offerIndex: 1 });
  const cache = stubCache();
  globalThis.caches = cache.api;
  await render({ CATALOG: db, ASSETS: assets() }, '/');
  await render({ CATALOG: db, ASSETS: assets() }, '/products');

  const bodies = cache.keys().map((k) => cache.body(k));
  assert.ok(bodies.length > 0, 'precondition: nothing was cached at all');
  for (const [i, body] of bodies.entries()) {
    assert.doesNotMatch(
      body,
      /<!DOCTYPE|<html|<script/i,
      `cache entry ${i} contains rendered markup`,
    );
  }
});

test('THE NONCE IS STILL PER-RESPONSE WHEN THE DROPS COME FROM CACHE', async () => {
  /*
   * The same rule from the other side. Two warm renders, two different
   * nonces: if a cached entry had carried the page, the second would echo
   * the first one's nonce.
   */
  const db = await catalogueWith(12);
  await withADrop(db, { offerIndex: 1 });
  const cache = stubCache();
  globalThis.caches = cache.api;
  const env = { CATALOG: db, ASSETS: assets() };

  await handleCatalogPage(new Request('https://honesttotal.com/'), env, 'nonce-alpha');
  const second = await handleCatalogPage(
    new Request('https://honesttotal.com/'),
    env,
    'nonce-bravo',
  );
  const html = await second.text();
  assert.match(html, /nonce-bravo/, 'the second response did not carry its own nonce');
  assert.doesNotMatch(html, /nonce-alpha/, 'a cached page served the first response nonce');
});

/** Record a resolved family for a product, the way the classifier does. */
async function sameFamily(db, productIds, family) {
  let n = 0;
  for (const productId of productIds) {
    await db
      .prepare(
        `INSERT INTO catalog_classification_override
           (id, subject, product_id, source_value, normalised_value, basis, evidence,
            rules_version, reason_code, review_state, decided_by, decided_at)
         VALUES (?, 'family', ?, ?, ?, 'rule', '{}', 'v1', 'variant_family', 'accepted',
                 'test', '2026-11-27T00:00:00.000Z')`,
      )
      .bind(`cls-${family}-${n++}`, productId, family, family)
      .run();
  }
}

test('COLOURS OF ONE PRODUCT ARE ONE CARD ON THE DROPS PAGE', async () => {
  /*
   * MEASURED ON THE LIVE SITE, 2027-01-01: /price-drops showed 24 cards
   * carrying about 12 products. The P30i took five of them and — because the
   * page is ordered by how far each price fell — those five landed at
   * positions 1, 2, 3, 22 and 23, so the same earbuds opened AND closed the
   * page. Half the page was one product said again.
   *
   * The rule was already written and already used by the home page. The
   * drops page simply never called it.
   */
  const db = await catalogueWith(12);
  const ids = await db
    .prepare('SELECT product_id FROM catalog_published_product ORDER BY product_id')
    .all();
  const three = ids.results.slice(0, 3).map((r) => r.product_id);
  for (const [i, id] of three.entries()) {
    const offer = await db
      .prepare('SELECT offer_id FROM catalog_product_offer WHERE product_id = ?')
      .bind(id)
      .first();
    await withADrop(db, {
      offerIndex: null,
      offerId: offer.offer_id,
      tag: `f${i}`,
      from: 9900 - i * 100,
      to: 3900,
    });
  }
  const cache = stubCache();
  globalThis.caches = cache.api;

  /* WITHOUT a resolved family each product is its own family: three cards. */
  const before = await render({ CATALOG: db, ASSETS: assets() }, '/price-drops');
  const cardsBefore = (before.match(/class="ht-card/g) ?? []).length;
  assert.equal(
    cardsBefore,
    3,
    `precondition: three unrelated drops are three cards, got ${cardsBefore}`,
  );

  /* WITH one resolved family, the same three collapse to one. */
  await sameFamily(db, three, 'p30i');
  const cache2 = stubCache();
  globalThis.caches = cache2.api;
  const after = await render({ CATALOG: db, ASSETS: assets() }, '/price-drops');
  const cardsAfter = (after.match(/class="ht-card/g) ?? []).length;
  assert.equal(cardsAfter, 1, `three colours of one product must be one card, got ${cardsAfter}`);
});

/**
 * A db where one statement shape fails and every other one does not.
 *
 * Keyed on the SELECT list rather than the table, deliberately:
 * catalog_classification_override is also read by cacheEpoch() and by the
 * listing's own brand and category joins. Breaking the table breaks the
 * page for a reason that has nothing to do with the folding, and the test
 * would then pass while proving nothing.
 */
function breaking(db, marker) {
  const wrap = (sql, stmt) => {
    const boom = () => {
      throw new Error('D1_ERROR: no such table: catalog_classification_override');
    };
    const hits = sql.includes(marker);
    return {
      bind: (...v) => wrap(sql, stmt.bind(...v)),
      all: async () => (hits ? boom() : stmt.all()),
      first: async (...a) => (hits ? boom() : stmt.first(...a)),
      run: async () => (hits ? boom() : stmt.run()),
    };
  };
  return {
    raw: db.raw,
    prepare: (sql) => wrap(sql, db.prepare(sql)),
    exec: (...a) => db.exec(...a),
    batch: (...a) => db.batch(...a),
  };
}

test('A BROKEN CLASSIFIER COSTS THE GROUPING, NOT THE PAGE', async () => {
  /*
   * The folding added above reads catalog_classification_override. That read
   * was unguarded, so a failure threw, the throw reached the outer handler,
   * and /price-drops answered 503: a page of real verified price falls
   * withheld because the nicety of grouping two colours could not be
   * computed.
   *
   * This is the rule the image read on the same page already follows — a
   * failure there costs the photographs and not the page.
   */
  const db = await catalogueWith(12);
  const ids = await db
    .prepare('SELECT product_id FROM catalog_published_product ORDER BY product_id')
    .all();
  const three = ids.results.slice(0, 3).map((r) => r.product_id);
  for (const [i, id] of three.entries()) {
    const offer = await db
      .prepare('SELECT offer_id FROM catalog_product_offer WHERE product_id = ?')
      .bind(id)
      .first();
    await withADrop(db, {
      offerIndex: null,
      offerId: offer.offer_id,
      tag: `b${i}`,
      from: 9900 - i * 100,
      to: 3900,
    });
  }
  /* The three ARE one family, so a working classifier would fold them to one. */
  await sameFamily(db, three, 'p30i');

  const working = stubCache();
  globalThis.caches = working.api;
  const folded = await render({ CATALOG: db, ASSETS: assets() }, '/price-drops');
  assert.equal(
    (folded.match(/class="ht-card/g) ?? []).length,
    1,
    'precondition: with the classifier working these three fold to one card',
  );

  const cache = stubCache();
  globalThis.caches = cache.api;
  /* render() itself asserts 200, so a 503 fails here rather than later. */
  const html = await render(
    { CATALOG: breaking(db, 'SELECT product_id, normalised_value'), ASSETS: assets() },
    '/price-drops',
  );
  const cards = (html.match(/class="ht-card/g) ?? []).length;
  assert.equal(
    cards,
    3,
    `a classifier that cannot be read must leave the drops unfolded and true, got ${cards} cards`,
  );
});
