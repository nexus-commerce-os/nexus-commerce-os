/**
 * THE SITEMAP, AND THE ONE THING IT MUST NEVER SAY BY ACCIDENT.
 *
 * An empty sitemap is not a neutral document. It tells a crawler the pages
 * are gone, and a crawler believes it. So the assertions that matter most
 * here are about failure: a database that cannot be read, a shard that does
 * not exist, a binding that is absent — none of those may produce a
 * well-formed sitemap with no URLs in it.
 *
 * The rest is arithmetic and escaping, both of which are easy to get subtly
 * wrong and impossible to notice from a browser.
 */

import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { handleSitemap, URLS_PER_SHARD } = await import(
  pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'sitemap.js')).href
);

const catalogDist = pathToFileURL(resolve(packageRoot, '../../services/catalog/dist/index.js'));
const { D1OfferStore, importFeedArchive, publishCatalogue } = await import(catalogDist.href);
const fixtures = pathToFileURL(
  resolve(packageRoot, '../../services/catalog/test/fixtures/synthetic-feed.mjs'),
);
const { buildFeed, gtin12, product, zipOf } = await import(fixtures.href);
const helper = pathToFileURL(
  resolve(packageRoot, '../../services/catalog/test/helpers/sqlite-d1.mjs'),
);
const { createSqliteD1, d1Schema } = await import(helper.href);

const SCHEMA = await d1Schema();
const STAMP = '2026-11-26T11:31:41.000Z';

const feedRow = (i) =>
  product({
    id: `NW-${i}`,
    title: `Northwind Item ${i}`,
    price: '19.99 USD',
    salePrice: '',
    gtin: gtin12(String(10000000000 + i)),
    mpn: `NW-MPN-${i}`,
    lastUpdated: STAMP,
    productType: 'Home > Drinkware',
  });

/** A database with `count` live products, published for real. */
async function publishedD1(count) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('northwind','Northwind','test','approved')",
    )
    .run();
  const rows = Array.from({ length: count }, (_, i) => feedRow(i + 1));
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date(STAMP),
  });
  assert.equal(imported.applied, true, JSON.stringify(imported.run));
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.ran, true, JSON.stringify(published));
  return db;
}

function brokenD1() {
  const reject = async () => {
    throw new Error('D1_ERROR: no such table: catalog_publication_pointer');
  };
  const statement = { bind: () => statement, all: reject, first: reject, run: reject };
  return { prepare: () => statement };
}

const staticAssets = (
  body = '<?xml version="1.0"?><urlset><url><loc>https://honesttotal.com/</loc></url></urlset>',
) => ({
  fetch: async () =>
    new Response(body, { status: 200, headers: { 'content-type': 'application/xml' } }),
});

const get = (path) => new Request(`https://honesttotal.com${path}`);
const urls = (xml) => [...xml.matchAll(/<loc>([^<]*)<\/loc>/g)].map((m) => m[1]);

/* ───────────────────────────── the index ───────────────────────────── */

test('the index names the static sitemap and one shard per 5000 products', async () => {
  const response = await handleSitemap(get('/sitemap.xml'), {
    CATALOG: await publishedD1(3),
    ASSETS: staticAssets(),
  });

  assert.equal(response.status, 200);
  assert.match(response.headers.get('content-type'), /application\/xml/);
  const body = await response.text();
  assert.match(body, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
  assert.match(body, /<sitemapindex /);
  /*
   * Three products in one category is enough for that category to have a
   * page, so the index names the category sitemap as well. A catalogue with
   * no eligible category does not — asserted separately below.
   */
  assert.deepEqual(urls(body), [
    'https://honesttotal.com/sitemap-static.xml',
    'https://honesttotal.com/sitemap-products-1.xml',
    'https://honesttotal.com/sitemap-categories.xml',
  ]);
});

test('AN EMPTY CATALOGUE NAMES NO PRODUCT SHARD', async () => {
  // An index pointing at a shard with nothing in it is a 404 waiting to be
  // fetched, and tells a crawler less than saying nothing.
  const db = createSqliteD1(SCHEMA);
  const response = await handleSitemap(get('/sitemap.xml'), {
    CATALOG: db,
    ASSETS: staticAssets(),
  });
  assert.equal(response.status, 200);
  assert.deepEqual(urls(await response.text()), ['https://honesttotal.com/sitemap-static.xml']);
});

/* ──────────────────────────── the products ──────────────────────────── */

test('every live product is in a shard, as an absolute URL', async () => {
  const response = await handleSitemap(get('/sitemap-products-1.xml'), {
    CATALOG: await publishedD1(4),
    ASSETS: staticAssets(),
  });

  assert.equal(response.status, 200);
  const found = urls(await response.text());
  assert.equal(found.length, 4);
  for (const url of found) {
    assert.match(url, /^https:\/\/honesttotal\.com\/products\/[a-z0-9-]+$/, url);
  }
  assert.deepEqual([...found].sort(), found, 'ordered by slug, so shards are stable');
});

test('lastmod is the generation that changed the product, not the last feed read', async () => {
  const response = await handleSitemap(get('/sitemap-products-1.xml'), {
    CATALOG: await publishedD1(2),
    ASSETS: staticAssets(),
  });
  const body = await response.text();

  const stamps = [...body.matchAll(/<lastmod>([^<]*)<\/lastmod>/g)].map((m) => m[1]);
  assert.equal(stamps.length, 2, 'every url carries one');
  for (const stamp of stamps) {
    assert.ok(!Number.isNaN(new Date(stamp).getTime()), `${stamp} should parse`);
    // The publication ran at 12:00; the feed was read at 11:31. The date must
    // be the publication's, because that is when the page changed.
    assert.match(stamp, /^2026-11-26T12:00/, 'the generation, not the feed timestamp');
  }
});

test('A WITHDRAWN PRODUCT LEAVES THE SITEMAP WITH THE PUBLICATION', async () => {
  /*
   * The same interval filter the pages use, through the same PublicCatalogue
   * — so removal is not a second rule that can drift. Twenty products so the
   * cliff guard does not refuse a retirement of a third of the catalogue.
   */
  const db = await publishedD1(20);
  const before = urls(
    await (
      await handleSitemap(get('/sitemap-products-1.xml'), { CATALOG: db, ASSETS: staticAssets() })
    ).text(),
  );
  assert.equal(before.length, 20);

  const remaining = Array.from({ length: 19 }, (_, i) => feedRow(i + 1));
  const second = await importFeedArchive(zipOf(buildFeed(remaining)), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date('2026-11-26T13:00:00.000Z'),
  });
  assert.equal(second.applied, true);
  const again = await publishCatalogue(db, { now: new Date('2026-11-26T14:00:00.000Z') });
  assert.equal(again.counts.eligible, 19);

  const after = urls(
    await (
      await handleSitemap(get('/sitemap-products-1.xml'), { CATALOG: db, ASSETS: staticAssets() })
    ).text(),
  );
  assert.equal(after.length, 19, 'the retired product is gone from the sitemap too');
  const dropped = before.filter((url) => !after.includes(url));
  assert.equal(dropped.length, 1);
});

/* ───────────────────────── failure, which is the point ───────────────────────── */

test('A BROKEN DATABASE IS A 503, NEVER AN EMPTY SITEMAP', async () => {
  for (const path of ['/sitemap.xml', '/sitemap-products-1.xml']) {
    const response = await handleSitemap(get(path), {
      CATALOG: brokenD1(),
      ASSETS: staticAssets(),
    });
    assert.equal(response.status, 503, path);
    assert.equal(response.headers.get('cache-control'), 'no-store', path);
    const body = await response.text();
    assert.doesNotMatch(body, /<urlset/, `${path} must not look like a sitemap`);
    assert.doesNotMatch(body, /<sitemapindex/, path);
  }
});

test('and so is a missing binding', async () => {
  const response = await handleSitemap(get('/sitemap.xml'), { ASSETS: staticAssets() });
  assert.equal(response.status, 503);
  assert.doesNotMatch(await response.text(), /<sitemapindex/);
});

test('a shard that does not exist is 404, not an empty urlset', async () => {
  const db = await publishedD1(3);
  for (const path of ['/sitemap-products-2.xml', '/sitemap-products-0.xml']) {
    const response = await handleSitemap(get(path), { CATALOG: db, ASSETS: staticAssets() });
    assert.equal(response.status, 404, path);
    assert.doesNotMatch(await response.text(), /<urlset/, path);
  }
});

/* ───────────────────────────── the boundaries ───────────────────────────── */

test('the static sitemap is the build output, served under its own name', async () => {
  const body =
    '<?xml version="1.0"?><urlset><url><loc>https://honesttotal.com/faq</loc></url></urlset>';
  const response = await handleSitemap(get('/sitemap-static.xml'), {
    CATALOG: await publishedD1(1),
    ASSETS: staticAssets(body),
  });
  assert.equal(response.status, 200);
  assert.equal(await response.text(), body, 'the same bytes the build produced');
});

test('nothing else is claimed, and no admin or fixture url can appear', async () => {
  const db = await publishedD1(2);
  const env = { CATALOG: db, ASSETS: staticAssets() };
  for (const path of ['/', '/products', '/sitemap', '/sitemap.xml.gz', '/admin']) {
    assert.equal(await handleSitemap(get(path), env), null, `${path} is not ours`);
  }

  const body = await (await handleSitemap(get('/sitemap-products-1.xml'), env)).text();
  for (const forbidden of ['/admin', '/api/', 'workers.dev', 'fixture', 'staging']) {
    assert.ok(!body.includes(forbidden), `a sitemap must not contain ${forbidden}`);
  }
});

test('a POST is refused', async () => {
  const response = await handleSitemap(
    new Request('https://honesttotal.com/sitemap.xml', { method: 'POST' }),
    { CATALOG: await publishedD1(1), ASSETS: staticAssets() },
  );
  assert.equal(response.status, 405);
});

test('the shard size is big enough to be useful and small enough to fetch', () => {
  assert.ok(URLS_PER_SHARD >= 1000 && URLS_PER_SHARD <= 50_000, String(URLS_PER_SHARD));
});

test('NO ELIGIBLE CATEGORY MEANS NO CATEGORY SITEMAP', async () => {
  // Two products cannot make a category page, so the index must not name one.
  const response = await handleSitemap(get('/sitemap.xml'), {
    CATALOG: await publishedD1(2),
    ASSETS: staticAssets(),
  });
  const listed = urls(await response.text());
  assert.ok(!listed.some((url) => url.includes('sitemap-categories')), listed.join(' '));

  const categories = await handleSitemap(get('/sitemap-categories.xml'), {
    CATALOG: await publishedD1(2),
    ASSETS: staticAssets(),
  });
  assert.equal(categories.status, 404, 'and fetching it is a 404, not an empty urlset');
  assert.doesNotMatch(await categories.text(), /<urlset/);
});

test("THE DIRECTIVE BINDS DOWNSTREAM CACHES, NOT CLOUDFLARE'S EDGE", async () => {
  /*
   * Measured on production, 11 Dec 2026: repeated requests to
   * /sitemap-products-1.xml carry no `cf-cache-status` and no `age`, while
   * /robots.txt — a static asset — answers HIT. Cloudflare does not put a
   * Worker's own responses in its edge cache.
   *
   * So this header governs browsers and anything downstream of us, and the
   * sitemap a crawler is served is always built from the current generation.
   * A test cannot assert Cloudflare's behaviour, which is exactly why this
   * one asserts the part that IS ours: no directive here may imply a cache
   * we do not control is holding the document for us.
   */
  const db = await publishedD1(3);
  const response = await handleSitemap(get('/sitemap-products-1.xml'), {
    CATALOG: db,
    ASSETS: staticAssets(),
  });
  const policy = response.headers.get('cache-control') ?? '';

  assert.match(policy, /max-age=0/, 'a browser must revalidate');
  assert.doesNotMatch(policy, /immutable/, 'a sitemap is the opposite of immutable');
  assert.doesNotMatch(policy, /no-store/, 'and it is not uncacheable either');
});

test('THE STALE WINDOW IS BOUNDED, so a withdrawal cannot linger for a day', async () => {
  /*
   * A sitemap that still lists a product the site has already withdrawn is
   * the sitemap contradicting the site. `stale-while-revalidate=86400` let
   * that last twenty-five hours; the publication runs twice a day, so the
   * disagreement is now bounded at two.
   */
  /*
   * Read from a real response, not from a literal declared here. The earlier
   * version parsed a string it had just written, so it bounded a constant of
   * its own and would have gone on passing while the Worker served anything
   * at all.
   */
  const db = await publishedD1(3);
  const response = await handleSitemap(get('/sitemap-products-1.xml'), {
    CATALOG: db,
    ASSETS: staticAssets(),
  });
  const header = response.headers.get('cache-control') ?? '';
  const fresh = Number(/s-maxage=(\d+)/.exec(header)[1]);
  const stale = Number(/stale-while-revalidate=(\d+)/.exec(header)[1]);
  assert.ok(fresh + stale <= 7200, `${fresh + stale}s of possible staleness is too long`);
  assert.ok(fresh >= 600, 'but not so short that every crawl hits the database');
});

test('and every sitemap response carries that exact policy', async () => {
  const db = await publishedD1(3);
  for (const path of ['/sitemap.xml', '/sitemap-products-1.xml', '/sitemap-static.xml']) {
    const response = await handleSitemap(get(path), { CATALOG: db, ASSETS: staticAssets() });
    assert.equal(response.status, 200, path);
    assert.equal(
      response.headers.get('cache-control'),
      'public, max-age=0, s-maxage=3600, stale-while-revalidate=3600',
      path,
    );
  }
});
