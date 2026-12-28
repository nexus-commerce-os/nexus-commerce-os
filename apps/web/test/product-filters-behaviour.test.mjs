/*
 * THE FILTERS, ACTUALLY RUN.
 *
 * product-filters-ui.test.mjs reads the source, which is fine for asserting
 * that a rule is WRITTEN and useless for asserting that it RUNS: a mutation
 * that put an early `return` in front of the filter-carrying code left every
 * one of those assertions passing, because the code it looked for was still
 * there — just unreachable. These tests render real pages from a real
 * database and read the hrefs and the counts that come out.
 */
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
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
const assets = () => ({ fetch: async () => new Response('x', { status: 404 }) });
const AT = '2026-11-26T08:00:00.000Z';

/**
 * A catalogue of products across two categories and two brands.
 *
 * The brand has to be an OVERRIDE, not the feed's brand column: on the live
 * catalogue that column holds the advertiser's name on all 217 rows, which
 * is the whole reason the brand filter reads a resolved decision instead.
 */
async function catalogue(rows) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('nw','Northwind','test','approved')",
    )
    .run();
  const store = new D1OfferStore(db);
  const feed = rows.map((row, i) =>
    product({
      id: `NW-${i + 1}`,
      title: row.title,
      price: row.price,
      salePrice: '',
      gtin: gtin12(`1000000000${i + 1}`),
      mpn: `NW-MPN-${i + 1}`,
      lastUpdated: AT,
      productType: row.type,
    }),
  );
  const imported = await importFeedArchive(zipOf(buildFeed(feed)), store, {
    merchantId: 'nw',
    sourceFeed: 'test:shopping:0000',
    now: new Date(AT),
  });
  assert.equal(imported.applied, true, 'the fixture feed did not import');
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(
    published.counts.eligible,
    rows.length,
    `the fixture published ${published.counts.eligible} of ${rows.length}`,
  );
  for (const [i, row] of rows.entries()) {
    if (row.brand === undefined) continue;
    const found = await db
      .prepare('SELECT product_id FROM catalog_published_product WHERE title = ?')
      .bind(rows[i].title)
      .first();
    assert.notEqual(found, null, `no published row for ${row.title}`);
    await db
      .prepare(
        `INSERT INTO catalog_classification_override
           (id, subject, product_id, source_value, normalised_value, basis, evidence,
            rules_version, reason_code, review_state, decided_by, decided_at)
         VALUES (?, 'brand', ?, ?, ?, 'rule', 'fixture', 'test', 'fixture', 'accepted',
                 'fixture', ?)`,
      )
      .bind(`ov-${found.product_id}`, found.product_id, row.brand, row.brand, AT)
      .run();
  }
  return db;
}

const page = async (db, path) => {
  const response = await handleCatalogPage(
    new Request(`https://honesttotal.com${path}`),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  assert.notEqual(response, null, 'the database must own the page');
  assert.equal(response.status, 200, `${path} did not render`);
  return response.text();
};

/** Every href in the category chip band, decoded. */
const chipHrefs = (html) => {
  const band = html.slice(html.indexOf('<ul class="ht-chips">'));
  return [...band.slice(0, band.indexOf('</ul>')).matchAll(/href="([^"]*)"/g)].map((m) =>
    m[1].replaceAll('&amp;', '&'),
  );
};

const resultCount = (html) => {
  const m = html.match(/>(\d+) results?(?: of (\d+))?</);
  assert.notEqual(m, null, 'the page states no result count');
  return { shown: Number(m[1]), of: m[2] === undefined ? null : Number(m[2]) };
};

/*
 * THE FOURTH PRODUCT HAS NO BRAND DECISION, and that is the point of it.
 *
 * Without it this fixture could not tell a correct brand filter from one
 * that falls back to the feed's own brand column: every product had an
 * override, so the fallback never ran. On the live catalogue 28 products
 * have no decision and that column reads the advertiser's name on all 217,
 * so the fallback is exactly the bug that would file those 28 under a brand
 * nobody chose.
 */
const FIXTURE = [
  { title: 'Alpha Mug', price: '19.99 USD', type: 'Home > Drinkware', brand: 'Alpha' },
  { title: 'Alpha Flask', price: '39.99 USD', type: 'Home > Drinkware', brand: 'Alpha' },
  { title: 'Beta Lamp', price: '59.99 USD', type: 'Home > Lighting', brand: 'Beta' },
  { title: 'Undecided Tray', price: '24.99 USD', type: 'Home > Drinkware' },
];

test('A CATEGORY CHIP KEEPS A BRAND THAT IS ALREADY APPLIED', async () => {
  /*
   * The regression this exists for: a chip that rebuilt its href from
   * scratch threw the brand away, so combining two filters was impossible
   * and the source-level test could not tell, because the code that kept
   * the brand was still present and simply never reached.
   */
  const db = await catalogue(FIXTURE);
  const html = await page(db, '/products?brand=Alpha');
  assert.equal(resultCount(html).shown, 2, 'the brand filter itself must work first');
  const carried = chipHrefs(html).filter((href) => href.includes('category='));
  assert.ok(carried.length > 0, 'the band must offer categories');
  for (const href of carried) {
    assert.ok(href.includes('brand=Alpha'), `a chip dropped the active brand: ${href}`);
  }
});

test('FOLLOWING THAT CHIP REALLY NARROWS BY BOTH', async () => {
  const db = await catalogue(FIXTURE);
  const html = await page(db, '/products?brand=Alpha');
  const href = chipHrefs(html).find((h) => h.includes('drinkware'));
  assert.notEqual(href, undefined, 'no drinkware chip to follow');
  const both = await page(db, href);
  assert.equal(resultCount(both).shown, 2, 'brand Alpha AND drinkware');
  const other = await page(db, '/products?brand=Beta');
  assert.equal(resultCount(other).shown, 1, 'and the other brand is a different set');
});

test('THE ALL CHIP REMOVES ONLY THE CATEGORY', async () => {
  const db = await catalogue(FIXTURE);
  const html = await page(db, '/products?brand=Alpha&category=drinkware');
  const all = chipHrefs(html)[0];
  assert.ok(all.includes('brand=Alpha'), `All dropped the brand: ${all}`);
  assert.ok(!all.includes('category='), `All kept the category: ${all}`);
  assert.equal(resultCount(await page(db, all)).shown, 2);
});

test('WITH NOTHING APPLIED THE BAND IS UNTOUCHED — no filter URLs smuggled in', async () => {
  /*
   * This page is the indexable one. Its chips must stay the plain links
   * they were, so the hub pages keep being crawled.
   */
  const db = await catalogue(FIXTURE);
  const hrefs = chipHrefs(await page(db, '/products'));
  for (const href of hrefs) {
    assert.ok(!href.includes('&'), `an unfiltered chip carried a second parameter: ${href}`);
    assert.ok(!href.includes('brand='), `an unfiltered chip carried a brand: ${href}`);
  }
  assert.equal(hrefs[0], '/products', 'and All is the bare listing');
});

test('A FILTER CHANGE GOES BACK TO PAGE ONE', async () => {
  const db = await catalogue(FIXTURE);
  const html = await page(db, '/products?brand=Alpha&offset=48');
  for (const href of chipHrefs(html)) {
    assert.ok(!href.includes('offset='), `a chip carried the old page: ${href}`);
  }
});

test('THE BRAND FILTER DOES NOT ANSWER TO THE ADVERTISER NAME', async () => {
  /*
   * On the live catalogue every product's `brand` column reads "Soundcore"
   * — the advertiser — so a filter that fell back to it would return the
   * whole catalogue for one brand and file 28 undecided products under a
   * name nobody decided. The fixture's feed brand is the synthetic one;
   * only the override may match.
   */
  const db = await catalogue(FIXTURE);
  const feedBrand = await db
    .prepare("SELECT brand FROM catalog_published_product WHERE title = 'Undecided Tray'")
    .first();
  assert.notEqual(feedBrand, null, 'the undecided product must be published');
  assert.notEqual(feedBrand.brand, null, 'and must carry a feed brand to be tempted by');
  assert.equal(
    resultCount(await page(db, `/products?brand=${encodeURIComponent(feedBrand.brand)}`)).shown,
    0,
    `the feed's own brand "${feedBrand.brand}" must match nothing — a product with no ` +
      'recorded decision answers to no brand filter',
  );
  assert.equal(resultCount(await page(db, '/products?brand=Alpha')).shown, 2);
});

test('AN UNDECIDED PRODUCT IS COUNTED AND EXPLAINED, not quietly dropped', async () => {
  const db = await catalogue(FIXTURE);
  const html = await page(db, '/products');
  assert.equal(resultCount(html).shown, 4, 'it is still in the catalogue');
  assert.match(
    html,
    /1 product has no brand recorded and is found without this filter/,
    'and the panel says so, with the real number',
  );
});

test('A PRICE RANGE WITHOUT A CURRENCY IS NOT APPLIED', async () => {
  const db = await catalogue(FIXTURE);
  assert.equal(resultCount(await page(db, '/products?min=30&max=45')).shown, 4, 'no currency');
  assert.equal(
    resultCount(await page(db, '/products?min=30&max=45&currency=USD')).shown,
    1,
    'with one, only the 39.99 product',
  );
});

test('THE PRICE BOUNDS INCLUDE THE PRODUCT SITTING ON THEM', async () => {
  const db = await catalogue(FIXTURE);
  assert.equal(
    resultCount(await page(db, '/products?min=19.99&max=19.99&currency=USD')).shown,
    1,
    'an exact bound must not round the product out of its own range',
  );
});

test('A COMBINATION THAT MATCHES NOTHING SAYS SO, and offers a way back', async () => {
  const db = await catalogue(FIXTURE);
  const html = await page(db, '/products?brand=Alpha&min=900&max=999&currency=USD');
  assert.equal(resultCount(html).shown, 0);
  assert.match(html, /No product matches all of those filters/);
  assert.match(html, /Clear the filters/);
});

test('A FAILED FACET READ RENDERS THE CATALOGUE WITHOUT A SIDEBAR, not a 503', async () => {
  /*
   * The behavioural half of the ornament rule. A source-level assertion on
   * the call text passed happily while the read was being rewrapped; this
   * one breaks the facet queries for real and requires the page anyway.
   */
  const db = await catalogue(FIXTURE);
  const flaky = {
    prepare(sql) {
      /* The facet tallies are the ones that end in a grouped count. */
      if (/AS k, COUNT\(\*\) AS n/.test(sql)) throw new Error('the facet read failed');
      return db.prepare(sql);
    },
    batch: (...args) => db.batch(...args),
    exec: (...args) => db.exec(...args),
  };
  const response = await handleCatalogPage(
    new Request('https://honesttotal.com/products'),
    { CATALOG: flaky, ASSETS: assets() },
    'n',
  );
  assert.notEqual(response, null, 'the database must still own the page');
  assert.equal(response.status, 200, 'a missing sidebar is not an outage');
  const html = await response.text();
  assert.equal(resultCount(html).shown, 4, 'and the products are all still listed');
});
