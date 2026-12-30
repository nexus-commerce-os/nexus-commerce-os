/*
 * PAGE TWO, AND THE THREE WAYS IT WAS WRONG.
 *
 * Measured against production 2026-12-30 (PREMIUM-4.5-AUDIT.md §4 and §5):
 *
 *   1. `?page=2` — the commonest pagination parameter on the web — served
 *      page ONE, with no redirect and no error. Silently wrong is the worst
 *      of the three available answers.
 *   2. `?offset=48` emitted an ItemList naming products 49 onward, under a
 *      canonical that says the page is the one showing products 1 to 48. The
 *      page's machine-readable description contradicted its own canonical.
 *   3. `?offset=9999` answered 200 with no products, no noindex, and that
 *      same canonical — which a crawler is entitled to read as a soft 404
 *      against the whole listing.
 *
 * The canonical itself is NOT changed here. Pointing every listing page at
 * /products is deliberate — the crawl budget goes to one page, and all 218
 * products are in the sitemap by their own URLs, so nothing loses its route.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
const { handleCatalogPage } = await import(
  pathToFileURL(resolve(packageRoot, '.worker-test', 'worker', 'catalog.js')).href
);

const SCHEMA = await d1Schema();

/* Sixty products: more than one page of 48, fewer than two. */
const db = createSqliteD1(SCHEMA);
await db
  .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
  .bind('seller', 'Seller', 'test', 'approved')
  .run();
await importFeedArchive(
  zipOf(
    buildFeed(
      Array.from({ length: 60 }, (_unused, n) =>
        product({
          id: `SKU-${n}`,
          title: `Fixture Thing ${n}`,
          price: `${10 + n}.99 USD`,
          salePrice: '',
          gtin: gtin12(`1000000${String(n).padStart(4, '0')}`),
          mpn: `MPN-${n}`,
          lastUpdated: '2026-11-26T09:00:00.000Z',
          productType: 'Home > Things',
        }),
      ),
    ),
  ),
  new D1OfferStore(db),
  { merchantId: 'seller', sourceFeed: 'test:a', now: new Date('2026-11-26T09:00:00.000Z') },
);
await publishCatalogue(db, { now: new Date('2026-11-27T10:00:00.000Z') });

async function view(path) {
  const response = await handleCatalogPage(
    new Request(`https://honesttotal.com${path}`),
    { CATALOG: db },
    'nonce',
  );
  assert.ok(response !== null, `${path} was not answered by the catalogue handler`);
  const html = await response.text();
  return {
    status: response.status,
    html,
    cards: (html.match(/class="ht-card/g) ?? []).length,
    noindex: /content="noindex/.test(html),
    jsonLd: (html.match(/application\/ld\+json/g) ?? []).length,
    canonical: /<link rel="canonical" href="([^"]*)"/.exec(html)?.[1],
    titles: [...html.matchAll(/Fixture Thing (\d+)/g)].map((m) => Number(m[1])),
  };
}

const first = await view('/products');
const byOffset = await view('/products?offset=48');
const byPage = await view('/products?page=2');

test('the fixture really does span two pages', () => {
  // The precondition. With fewer than 49 products every assertion about
  // page two would be an assertion about an empty page.
  assert.equal(first.cards, 48, `page one shows ${first.cards} cards`);
  assert.equal(byOffset.cards, 12, `page two shows ${byOffset.cards} cards`);
});

test('?page=2 serves page two, not page one', () => {
  assert.deepEqual(
    byPage.titles,
    byOffset.titles,
    '?page=2 and ?offset=48 disagree about what page two holds',
  );
  assert.notDeepEqual(byPage.titles, first.titles, '?page=2 is still serving page one');
});

test('?page=1 is page one, and a nonsense page is page one', async () => {
  for (const path of ['/products?page=1', '/products?page=abc', '/products?page=0']) {
    const seen = await view(path);
    assert.deepEqual(seen.titles, first.titles, `${path} did not serve page one`);
  }
});

test('an explicit offset wins over a guessed page number', async () => {
  /*
   * `?offset=` is the form this site's own links use. A page number in the
   * same URL is an inbound guess, and a guess should not override the link
   * the visitor actually clicked.
   */
  const second = await view('/products?offset=48&page=1');
  assert.deepEqual(second.titles, byOffset.titles, 'the page number overrode the offset');

  /*
   * THE CASE THAT ACTUALLY DISCRIMINATES. `page=1` alone cannot: it
   * translates to nothing, so swapping the two reads for each other leaves
   * it serving page two either way, and a mutation doing exactly that
   * passed. `offset=0&page=2` is the pair where the two readings differ —
   * explicit zero means page one, the guess means page two.
   */
  const explicitFirst = await view('/products?offset=0&page=2');
  assert.deepEqual(
    explicitFirst.titles,
    first.titles,
    'an explicit offset=0 was overridden by ?page=2',
  );
});

test('?page respects an explicit limit, so page two is the second 10', async () => {
  const ten = await view('/products?page=2&limit=10');
  assert.equal(ten.cards, 10);
  const firstTen = await view('/products?limit=10');
  assert.notDeepEqual(ten.titles, firstTen.titles);
});

/* ------------------------------------------------- structured data -------- */

test('only the first page carries an ItemList', () => {
  assert.ok(first.jsonLd >= 2, `page one carries ${first.jsonLd} blocks of structured data`);
  assert.equal(byOffset.jsonLd, 0, 'page two still describes itself as a catalogue section');
  assert.equal(byPage.jsonLd, 0, '?page=2 still describes itself as a catalogue section');
});

test('every listing page still canonicalises to the one address', () => {
  /*
   * Unchanged by this work, and asserted so a later change to the ItemList
   * rule cannot quietly take the canonical with it.
   */
  for (const seen of [first, byOffset, byPage]) {
    assert.equal(seen.canonical, 'https://honesttotal.com/products');
  }
});

/* ------------------------------------------------- the empty listing ------ */

test('a listing past the end is noindex and claims nothing', async () => {
  for (const path of ['/products?offset=9999', '/products?page=99']) {
    const seen = await view(path);
    assert.equal(seen.cards, 0, `${path} unexpectedly showed products`);
    assert.ok(seen.noindex, `${path} is an empty page that invites indexing`);
    assert.equal(seen.jsonLd, 0, `${path} published structured data about nothing`);
  }
});

test('a full first page is still indexable', () => {
  // The counter-case: the empty-page rule must not take the real page with
  // it, which is the way a noindex rule usually goes wrong.
  assert.ok(!first.noindex, 'the unfiltered first page became noindex');
});

/* ------------------------------------------------- the mirrored limit ----- */

test('the worker and the catalogue service agree on the page size', () => {
  /*
   * LIST_PAGE_SIZE is a copy of DEFAULT_LIMIT, which is private to
   * services/catalog's reader. A copy is the risk, so the copy is checked:
   * if the service ever changes its page size, `?page=2` would start
   * pointing at the wrong offset and nothing else would notice.
   */
  const worker = readFileSync(resolve(packageRoot, 'worker/catalog.ts'), 'utf8');
  const service = readFileSync(
    resolve(packageRoot, '../../services/catalog/src/public/read.ts'),
    'utf8',
  );
  const read = (source, name) => {
    const match = new RegExp(`${name}\\s*=\\s*(\\d+)`).exec(source);
    assert.ok(match, `${name} not found`);
    return Number(match[1]);
  };
  assert.equal(read(worker, 'LIST_PAGE_SIZE'), read(service, 'DEFAULT_LIMIT'));
  assert.equal(read(worker, 'LIST_MAX_PAGE_SIZE'), read(service, 'MAX_LIMIT'));
});

/* ------------------------------------------------- the home page --------- */

test('the home page describes itself, and claims only what is true', async () => {
  /*
   * It carried no structured data at all — the one page every link on the
   * internet points at (PREMIUM-4.5-AUDIT.md §5).
   *
   * No ranking improvement is claimed for this; structured data is how a
   * page states what it is in a form a machine can read, and whether any
   * engine acts on it is not something this repository can measure.
   */
  const home = await view('/');
  const blocks = [
    ...home.html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs),
  ].map((match) => JSON.parse(match[1]));
  const types = blocks.map((block) => block['@type']);
  assert.ok(types.includes('WebSite'), `home page types: ${types.join(', ')}`);
  assert.ok(types.includes('Organization'));

  const site = blocks.find((block) => block['@type'] === 'WebSite');
  assert.equal(site.name, 'HonestTotal');
  assert.match(site.potentialAction.target.urlTemplate, /\/products\?q=\{search_term_string\}/);

  /*
   * THE CLAIMS THIS MAY NOT MAKE. Every one of these is a fact a search
   * engine will print beside the name, and we have none of them to give
   * that would be true.
   */
  const serialised = JSON.stringify(blocks);
  for (const forbidden of [
    'aggregateRating',
    'ratingValue',
    'reviewCount',
    'priceRange',
    'numberOfEmployees',
    'foundingDate',
    'sameAs',
    'address',
    'telephone',
  ]) {
    assert.ok(!serialised.includes(forbidden), `home page structured data claims ${forbidden}`);
  }
});

test('the search action it advertises is a search that works', async () => {
  /*
   * A SearchAction pointing at a parameter the catalogue ignores is a
   * promise to a crawler that the site does not keep. `q` is what
   * queryFrom() reads, and this proves it rather than restating it.
   */
  const results = await view('/products?q=Fixture+Thing+7');
  assert.ok(results.cards > 0, 'the advertised search returned nothing');
  assert.ok(results.titles.includes(7), `search did not find the product: ${results.titles}`);
});
