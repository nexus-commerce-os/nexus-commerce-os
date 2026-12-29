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
const { D1OfferStore, importFeedArchive, publishCatalogue } = await import(catalogDist.href);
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

  const live = await db
    .prepare(
      `SELECT (SELECT live_generation FROM catalog_publication_pointer WHERE id = 1) AS gen,
              (SELECT COALESCE(MAX(rowid), 0) FROM catalog_import_run) AS imports`,
    )
    .first();
  /*
   * The epoch is `<generation>.<import runs>`, not a bare generation. The
   * generation alone could not see a price change — see the price test.
   */
  const generation = `${live.gen}.${live.imports}`;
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
     * THE NUMBERS ARE THE MEASURED MAXIMA, WITH NO SLACK. They were 22 and 5
     * against a measured 20 and 3 — two statements of room on each. Then the
     * availability facet went from three serial COUNT(*)s to one grouped
     * CASE and /products fell to 18, and two spare statements turned out to
     * be exactly enough room for that whole saving to come back unnoticed. A
     * ceiling with slack in it is not a ceiling, so these are now the
     * numbers the routes actually cost: cold, /products 18 and / 11; warm,
     * / 3 and /products 2. Raising either is allowed and has to be deliberate.
     */
    assert.ok(
      first.log.length <= 18,
      `${path} costs ${first.log.length} statements cold — the ceiling is 18 (see INC-0015)`,
    );
    assert.ok(
      second.log.length <= 3,
      `${path} costs ${second.log.length} statements warm — the ceiling is 3 (see INC-0015)`,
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
   * An image licence and a classification override are the two things a
   * republish does NOT cover, so for those the window is this TTL rather
   * than zero. A number in a comment is not a guarantee; this reads it off
   * the entry that was actually written.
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
      /max-age=300\b/,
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
