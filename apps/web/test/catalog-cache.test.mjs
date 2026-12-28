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
    .prepare('SELECT live_generation FROM catalog_publication_pointer WHERE id = 1')
    .first();
  const generation = String(live.live_generation);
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
     */
    assert.ok(
      first.log.length <= 22,
      `${path} costs ${first.log.length} statements cold — the ceiling is 22 (see INC-0015)`,
    );
    assert.ok(
      second.log.length <= 5,
      `${path} costs ${second.log.length} statements warm — the ceiling is 5 (see INC-0015)`,
    );
    assert.ok(
      second.log.length < first.log.length,
      `${path} costs the same on a second view: ${second.log.length} vs ${first.log.length}`,
    );
  }
  /* Printed so the numbers are visible in CI output, not just asserted. */
  console.log('    statements per view (cold, warm):', JSON.stringify(costs));
});
