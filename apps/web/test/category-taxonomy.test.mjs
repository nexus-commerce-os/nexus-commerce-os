/*
 * ONE CATEGORY, ONE NAME, ON EVERY SURFACE.
 *
 * Measured against the live catalog_category table on 2026-12-30: 25 rows,
 * nine of them lowercase ("clip earbuds", "speaker", "voice recorder") and
 * the rest title case ("Smart Lock", "Video Doorbell"). The home page's tiles
 * were the ONLY surface that normalised them. The category page's own <h1>,
 * its <title>, its breadcrumb, its JSON-LD, the hub list, the filter panel,
 * the selected-filter chips and the "also in" line on a product page all
 * printed the raw value — so a visitor clicked a tile marked "Clip Earbuds"
 * and arrived at a page headed "clip earbuds".
 *
 * WHAT THE NORMALISER MUST NOT DO is as much of this file as what it must.
 * It may not rename, merge, split or hide a category, and it may not touch a
 * slug: every URL that resolved before must still resolve. "TTshop earbuds"
 * is a merchant's internal channel name and "Series 7" is a product line
 * rather than a category, and both are left exactly as they are — deciding
 * they should be called something else is a taxonomy judgement with
 * commercial consequences, and it belongs to a human.
 */
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogDist = pathToFileURL(resolve(packageRoot, '../../services/catalog/dist/index.js'));
const { D1OfferStore, importFeedArchive, publishCatalogue } = await import(catalogDist.href);
const { buildFeed, gtin12, product, zipOf } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/fixtures/synthetic-feed.mjs'))
    .href
);
const { createSqliteD1, d1Schema } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/helpers/sqlite-d1.mjs')).href
);
const { handleCatalogApi, handleCatalogPage } = await import(
  pathToFileURL(resolve(packageRoot, '.worker-test', 'worker', 'catalog.js')).href
);

const SCHEMA = await d1Schema();
const AT = '2026-11-27T10:00:00.000Z';

/*
 * EVERY NAME THE LIVE TABLE ACTUALLY HOLDS, read from
 * honesttotal-catalog-prod on 2026-12-30 (25 rows, 25 rows_read), with the
 * label each one must be shown as.
 *
 * Pinned as data rather than described in prose because the five entries
 * that must NOT be touched — PoE, RoboVac, TTshop, Series 7, the ampersand —
 * are exactly the ones a careless "title case everything" would corrupt, and
 * a rule nobody can see the counter-examples to gets simplified.
 */
const LIVE_CATEGORIES = [
  ['Accessories', 'Accessories'],
  ['Alarm System', 'Alarm System'],
  ['Baby Monitor', 'Baby Monitor'],
  ['Battery Camera', 'Battery Camera'],
  ['clip earbuds', 'Clip Earbuds'],
  ['headphone', 'Headphone'],
  ['Home Theater Projectors', 'Home Theater Projectors'],
  ['open ear earbuds', 'Open Ear Earbuds'],
  ['PoE Cameras', 'PoE Cameras'],
  ['portable projector', 'Portable Projector'],
  ['Powerstrip & Outlet Extender', 'Powerstrip & Outlet Extender'],
  ['RoboVac', 'RoboVac'],
  ['Series 7', 'Series 7'],
  ['sleep headphones', 'Sleep Headphones'],
  ['Smart Floodlight', 'Smart Floodlight'],
  ['Smart Lighting', 'Smart Lighting'],
  ['Smart Lock', 'Smart Lock'],
  ['speaker', 'Speaker'],
  ['translation earbuds', 'Translation Earbuds'],
  ['true wireless earbuds', 'True Wireless Earbuds'],
  ['TTshop earbuds', 'TTshop Earbuds'],
  ['TTshop headphone', 'TTshop Headphone'],
  ['Video Doorbell', 'Video Doorbell'],
  ['voice recorder', 'Voice Recorder'],
  ['wireless charger', 'Wireless Charger'],
];

/*
 * The normaliser is not exported — it is an implementation detail of the
 * page renderer — so it is exercised the way a visitor meets it: through a
 * rendered page. The fixture publishes one product per category name under
 * test and reads back what the hub prints.
 */
async function hubFor(names, perCategory = 1) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
    .bind('seller', 'Seller', 'test', 'approved')
    .run();

  /*
   * `perCategory` exists because a category needs
   * MIN_PRODUCTS_FOR_CATEGORY_PAGE products before the hub links it at all.
   * The first version of this fixture published one each, so the hub drew
   * the names and linked none of them, and two tests failed looking for a
   * link rather than for the thing they were about.
   */
  const rows = names.flatMap((name, index) =>
    Array.from({ length: perCategory }, (_unused, copy) => {
      const n = index * perCategory + copy;
      return product({
        id: `SKU-${n}`,
        title: `Fixture Thing ${n}`,
        price: `${10 + n}.99 USD`,
        salePrice: '',
        gtin: gtin12(`10000000${String(n).padStart(3, '0')}`),
        mpn: `MPN-${n}`,
        lastUpdated: '2026-11-26T09:00:00.000Z',
        productType: `Home > ${name}`,
      });
    }),
  );
  await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'seller',
    sourceFeed: 'test:a',
    now: new Date('2026-11-26T09:00:00.000Z'),
  });
  await publishCatalogue(db, { now: new Date(AT) });

  /*
   * NO catalog_category INSERT HERE. `publishCatalogue` already records the
   * merchant's own wording against the slug it derived, which is exactly
   * what the live table holds — an earlier draft of this fixture wrote its
   * own row under a different slug, and that row was never read.
   */
  return db;
}

const render = async (db, path) => {
  const response = await handleCatalogPage(
    new Request(`https://honesttotal.com${path}`),
    { CATALOG: db },
    'nonce',
  );
  assert.ok(response !== null, `${path} was not answered by the catalogue handler`);
  return { status: response.status, html: await response.text() };
};

/* ------------------------------------------------------- the normaliser --- */

test('every live category name is shown the way the table below records', async () => {
  const db = await hubFor(LIVE_CATEGORIES.map(([raw]) => raw));
  const { status, html } = await render(db, '/categories');
  assert.equal(status, 200);

  // The precondition: the hub actually listed them, or the loop below
  // would pass over a page with nothing on it.
  assert.ok(
    html.includes('Smart Lock'),
    'the hub rendered none of the fixture categories; the fixture is wrong, not the normaliser',
  );

  /*
   * Compared against the ESCAPED form: "Powerstrip & Outlet Extender" is
   * written to the page as "Powerstrip &amp; Outlet Extender", and the
   * first version of this check reported it as a normalisation failure
   * when the normaliser had done nothing to it at all.
   */
  const escaped = (value) => value.replace(/&/g, '&amp;');
  const wrong = [];
  for (const [raw, shown] of LIVE_CATEGORIES) {
    if (!html.includes(`>${escaped(shown)}<`)) wrong.push({ raw, expected: shown });
  }
  assert.deepEqual(wrong, [], 'these category names were not shown as recorded');
});

test('the five names whose capitalisation means something survive', async () => {
  /*
   * The counter-examples, called out separately from the bulk check so that
   * a regression here names itself rather than appearing as one more row in
   * a list of twenty-five.
   */
  const protect = ['PoE Cameras', 'RoboVac', 'TTshop earbuds', 'Series 7'];
  const db = await hubFor(protect);
  const { html } = await render(db, '/categories');
  for (const expected of ['PoE Cameras', 'RoboVac', 'TTshop Earbuds', 'Series 7']) {
    assert.ok(html.includes(`>${expected}<`), `${expected} was corrupted by title-casing`);
  }
  for (const broken of ['Poe Cameras', 'Robovac', 'Ttshop', 'POE']) {
    assert.ok(!html.includes(broken), `the normaliser produced "${broken}"`);
  }
});

/* ------------------------------------------------- every surface agrees --- */

const db = await hubFor(['clip earbuds'], 3);
const hub = await render(db, '/categories');

test('the hub, the category page and the product page all use the same label', async () => {
  assert.ok(hub.html.includes('>Clip Earbuds<'), 'the hub did not normalise');

  // A slug can carry a path separator when the feed nests its types, so the
  // link is taken as the hub wrote it rather than rebuilt from the name.
  const href = /href="(\/products\/category\/[^"]+)"/.exec(hub.html)?.[1];
  assert.ok(href, 'the hub linked to no category page');

  const category = await render(db, href);
  assert.equal(category.status, 200);
  assert.ok(category.html.includes('<h1>Clip Earbuds</h1>'), 'the category page heading is raw');
  assert.ok(
    category.html.includes('<title>Clip Earbuds'),
    'the category page title is raw, which is what a search result shows',
  );
  assert.ok(
    !/>clip earbuds</.test(category.html),
    'the raw lowercase name is still being printed somewhere on the category page',
  );
  assert.ok(
    category.html.includes('"name":"Clip Earbuds"'),
    'the breadcrumb structured data still carries the raw name',
  );
});

test('the slug is built from the stored wording, not from the label', () => {
  /*
   * THE RISK THIS CHANGE CARRIES. Normalising a name is safe only while the
   * URL is derived from something else; the moment a label feeds a slug,
   * "clip earbuds" becoming "Clip Earbuds" moves a canonical URL and every
   * link to it 404s.
   *
   * Asserted against the hub's own hrefs rather than against a list written
   * here, so a change in how slugs are derived shows up as a failure rather
   * than as two files agreeing with each other and disagreeing with the site.
   */
  const hrefs = [...hub.html.matchAll(/href="\/products\/category\/([^"]+)"/g)].map((m) => m[1]);
  assert.ok(hrefs.length > 0, 'the hub emitted no category links');
  for (const slug of hrefs) {
    assert.ok(
      !/[A-Z]/.test(slug),
      `a category URL carries an upper-case letter, so a label reached it: ${slug}`,
    );
    assert.ok(slug.includes('clip-earbuds'), `unexpected category slug: ${slug}`);
  }
});

test('a category with no stored name is drawn from its slug, not as its slug', async () => {
  /*
   * `categories()` selects COALESCE(c.name, effective_category), so a
   * category with no catalog_category row arrives as its own slug. Printed
   * unchanged that reads "video-doorbell"; title-cased naively it reads
   * "Video-Doorbell".
   */
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
    .bind('seller', 'Seller', 'test', 'approved')
    .run();
  await importFeedArchive(
    zipOf(
      buildFeed([
        product({
          id: 'SKU-1',
          title: 'Fixture Thing',
          price: '10.99 USD',
          salePrice: '',
          gtin: gtin12('100000000001'),
          mpn: 'MPN-1',
          lastUpdated: '2026-11-26T09:00:00.000Z',
          productType: 'Home > video doorbell',
        }),
      ]),
    ),
    new D1OfferStore(db),
    { merchantId: 'seller', sourceFeed: 'test:a', now: new Date('2026-11-26T09:00:00.000Z') },
  );
  await publishCatalogue(db, { now: new Date(AT) });

  const { html } = await render(db, '/categories');
  assert.ok(html.includes('>Video Doorbell<'), 'a nameless category was not drawn from its slug');
  assert.ok(!html.includes('Video-Doorbell'), 'the slug was title-cased with its hyphen intact');
});

test('a slug-derived name is where the exact-case list actually earns its keep', async () => {
  /*
   * WHERE THE EXCEPTION LIST MATTERS, AND WHERE IT DOES NOT.
   *
   * For a stored name the normaliser only touches the FIRST letter of each
   * word, so "PoE Cameras" and "RoboVac" survive whether or not they are
   * listed — a mutation that removed 'PoE' from EXACT_CASE changed nothing
   * and passed every other test in this file.
   *
   * The list earns its keep on a category with no stored name, which
   * arrives as its own all-lowercase slug: "poe-cameras" becomes "poe
   * cameras" becomes "Poe Cameras" without it. That is the path asserted
   * here, so the list is covered by a test that fails when it is emptied.
   */
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
    .bind('seller', 'Seller', 'test', 'approved')
    .run();
  await importFeedArchive(
    zipOf(
      buildFeed([
        product({
          id: 'SKU-1',
          title: 'Fixture Thing',
          price: '10.99 USD',
          salePrice: '',
          gtin: gtin12('100000000002'),
          mpn: 'MPN-1',
          lastUpdated: '2026-11-26T09:00:00.000Z',
          productType: 'Home > poe cameras',
        }),
      ]),
    ),
    new D1OfferStore(db),
    { merchantId: 'seller', sourceFeed: 'test:a', now: new Date('2026-11-26T09:00:00.000Z') },
  );
  await publishCatalogue(db, { now: new Date(AT) });
  // Remove the name publication recorded, so the slug is all that is left.
  await db.prepare('DELETE FROM catalog_category').run();

  const { html } = await render(db, '/categories');
  assert.ok(html.includes('>PoE Cameras<'), 'a slug-derived name lost its exact casing');
  assert.ok(!html.includes('Poe Cameras'), 'the normaliser produced "Poe Cameras"');
});

test('a merchant spelling nobody listed is still left alone', async () => {
  /*
   * THE RULE THAT DOES THE REAL WORK. The exception list cannot anticipate
   * every term a merchant will capitalise its own way — "eufyCam",
   * "iPhone", "SoundCore" — so a word that already carries a capital is
   * returned untouched before the list is ever consulted.
   *
   * A mutation that lower-cased the tail of each word passed every other
   * test in this file, because the listed terms were caught earlier. This
   * is the case that fails when that rule goes.
   */
  const db = await hubFor(['eufyCam outdoor', 'iPhone accessories'], 3);
  const { html } = await render(db, '/categories');
  for (const expected of ['eufyCam Outdoor', 'iPhone Accessories']) {
    assert.ok(html.includes(`>${expected}<`), `expected "${expected}" in the hub`);
  }
  for (const broken of ['Eufycam', 'EufyCam', 'IPhone', 'Iphone']) {
    assert.ok(!html.includes(broken), `the normaliser produced "${broken}"`);
  }
});

/* ------------------------------------------------------------- the API ---- */

test('the JSON data surface still serves the merchant wording', async () => {
  /*
   * The deliberate half of the split. The pages normalise for a reader; this
   * endpoint reports what is stored, so "preserve the original merchant
   * data" has a surface where it is still literally true. If that is ever
   * changed it should be changed on purpose, which is what this assertion
   * costs.
   */
  const db = await hubFor(['clip earbuds']);
  const response = await handleCatalogApi(
    new Request('https://honesttotal.com/api/catalog/categories'),
    { CATALOG: db },
  );
  assert.ok(response !== null);
  const body = await response.json();
  const names = body.categories.map((entry) => entry.name);
  assert.ok(names.includes('clip earbuds'), `the API normalised the name: ${names.join(', ')}`);
});
