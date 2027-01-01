/**
 * WHAT THE WATCHLIST SAYS WHEN THE GOODS CHANGE UNDER THE PRICE.
 *
 * Neither of the two changes this file guards was wrong on its own. The
 * watchlist was written against a catalogue where every offer was new, and
 * the condition rule was written for the surfaces that existed when it was
 * written. Put together, one surface kept the old behaviour:
 *
 *   * a used unit's price printed under the unqualified words "lowest item
 *     price", while every other card on the site named the condition; and
 *
 *   * "Down $19.00 since you saved it" produced by setting a new unit's
 *     saved price beside today's cheaper used one — a saving that came from
 *     a change of goods and that this site never observed.
 *
 * The second is the one that matters. It is the same defect the condition
 * rule exists to prevent, on the one surface that rule did not reach.
 *
 * The browser functions are EXTRACTED AND RUN here, not matched as text. A
 * test that greps the script for a word passes when the word is present and
 * the logic around it is inverted.
 */
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { handleCatalogPage, handleCatalogApi } = await import(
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
const WHEN = '2026-11-26T09:00:00.000Z';
const GTIN = gtin12('10000000001');
const assets = () => ({ fetch: async () => new Response('x', { status: 404 }) });
const page = (path) => new Request(`https://honesttotal.com${path}`);

async function catalogueOf(condition, price) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
    .bind('northwind', 'Northwind Trading', 'test', 'approved')
    .run();
  const imported = await importFeedArchive(
    zipOf(
      buildFeed([
        product({
          id: 'NW-1',
          title: 'Northwind Travel Mug 500ml',
          price,
          salePrice: '',
          gtin: GTIN,
          mpn: 'NW-MPN-1',
          lastUpdated: WHEN,
          productType: 'Home > Drinkware',
          availability: 'in stock',
          condition,
          shippingPrice: '',
          shippingCountry: '',
        }),
      ]),
    ),
    new D1OfferStore(db),
    { merchantId: 'northwind', sourceFeed: 'test:shopping:northwind', now: new Date(WHEN) },
  );
  assert.equal(imported.applied, true, 'the precondition: the fixture imported');
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.rejected ?? null, null, JSON.stringify(published.rejected));
  return db;
}

/* ──────────────────── what the browser is handed ──────────────────── */

test('THE SAVE BUTTON RECORDS THE CONDITION, not only the figure', async () => {
  const db = await catalogueOf('used', '5.99 USD');
  const body = await (
    await handleCatalogPage(page('/products'), { CATALOG: db, ASSETS: assets() }, 'n')
  ).text();
  const button = (body.match(/<button type="button" class="ht-save"[^>]*>/g) ?? [])[0];
  assert.ok(button, 'the precondition: the control exists');
  assert.match(button, /data-minor="599"/, 'the precondition: it really is the used unit');
  assert.match(button, /data-cond="used"/, 'and the browser is told so');
});

test('a new unit records new, so the attribute is never simply absent', async () => {
  const db = await catalogueOf('new', '24.99 USD');
  const body = await (
    await handleCatalogPage(page('/products'), { CATALOG: db, ASSETS: assets() }, 'n')
  ).text();
  const button = (body.match(/<button type="button" class="ht-save"[^>]*>/g) ?? [])[0];
  assert.match(button, /data-cond="new"/);
});

test("THE LOOKUP ANSWERS WITH THE CONDITION of today's price", async () => {
  const db = await catalogueOf('used', '5.99 USD');
  const slug = (await db.prepare('SELECT slug FROM catalog_published_product LIMIT 1').all())
    .results[0].slug;
  const res = await handleCatalogApi(
    new Request('https://honesttotal.com/api/catalog/watched', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ slugs: [slug] }),
    }),
    { CATALOG: db, ASSETS: assets() },
  );
  assert.equal(res.status, 200);
  const { products } = await res.json();
  assert.equal(products.length, 1, 'the precondition: the product came back');
  assert.equal(products[0].itemPrice.amountMinor, 599, 'the precondition: the used figure');
  assert.equal(products[0].itemCondition, 'used');
});

/* ─────────────── the browser functions, run rather than read ─────────────── */

/**
 * Lifts `priced` and `moved` out of the page's own script and returns them
 * as callable functions. The extraction asserts it found something: a regex
 * that silently misses would otherwise make every test below vacuous.
 */
async function browserFunctions() {
  const db = await catalogueOf('new', '24.99 USD');
  const body = await (
    await handleCatalogPage(page('/watchlist'), { CATALOG: db, ASSETS: assets() }, 'n')
  ).text();
  const priced = (body.match(/function priced\(p\)\{[\s\S]*?Shipping not stated<\/span>';\}/) ??
    [])[0];
  const moved = (body.match(/function moved\(saved,now\)\{[\s\S]*?since you saved it\.<\/p>';\}/) ??
    [])[0];
  assert.ok(priced, 'the precondition: priced() was found in the page');
  assert.ok(moved, 'the precondition: moved() was found in the page');
  const esc = (v) => (v == null ? '' : String(v));
  const fig = (m, c) => `${esc(c)}\u00a0${(Number(m) / 100).toFixed(2)}`;
  return new Function('esc', 'fig', `${priced}\n${moved}\nreturn {priced: priced, moved: moved};`)(
    esc,
    fig,
  );
}

test('THE WATCHLIST CARD NAMES THE CONDITION, as every other card does', async () => {
  const { priced } = await browserFunctions();
  const used = priced({
    itemPrice: { amountMinor: 599, currency: 'USD' },
    itemCondition: 'used',
    offerCount: 2,
  });
  assert.match(used, /lowest item price, used/);
  const fresh = priced({
    itemPrice: { amountMinor: 2499, currency: 'USD' },
    itemCondition: 'new',
    offerCount: 2,
  });
  assert.match(
    fresh,
    /lowest item price<\/span>/,
    'new is the unmarked case, exactly as on a card',
  );
  assert.doesNotMatch(fresh, /, new/);
});

test('A CHANGE OF GOODS IS NEVER REPORTED AS A CHANGE OF PRICE', async () => {
  const { moved } = await browserFunctions();
  /*
   * Saved at 24.99 against a new unit; today the cheapest comparable offer
   * is a used one at 5.99. Before this guard the card announced a nineteen
   * dollar fall that nobody could have taken.
   */
  const out = moved(
    { priceMinor: 2499, currency: 'USD', condition: 'new' },
    { itemPrice: { amountMinor: 599, currency: 'USD' }, itemCondition: 'used' },
  );
  assert.doesNotMatch(out, /Down/, 'it must not claim a fall');
  assert.doesNotMatch(out, /19\.00/);
  assert.match(out, /different condition \(used\)/);
});

test('and a rise is refused across conditions too, not only a fall', async () => {
  const { moved } = await browserFunctions();
  const out = moved(
    { priceMinor: 599, currency: 'USD', condition: 'used' },
    { itemPrice: { amountMinor: 2499, currency: 'USD' }, itemCondition: 'new' },
  );
  assert.doesNotMatch(out, /Up/);
  assert.match(out, /different condition \(new\)/);
});

test('a genuine fall in the SAME condition is still reported', async () => {
  const { moved } = await browserFunctions();
  const out = moved(
    { priceMinor: 2499, currency: 'USD', condition: 'new' },
    { itemPrice: { amountMinor: 1999, currency: 'USD' }, itemCondition: 'new' },
  );
  assert.match(out, /Down/, 'the guard must not swallow real movement');
  assert.match(out, /5\.00/);
});

test('used against used is a comparison, because the goods match', async () => {
  const { moved } = await browserFunctions();
  const out = moved(
    { priceMinor: 799, currency: 'USD', condition: 'used' },
    { itemPrice: { amountMinor: 599, currency: 'USD' }, itemCondition: 'used' },
  );
  assert.match(out, /Down/);
  assert.match(out, /2\.00/);
});

test('AN ENTRY SAVED BEFORE CONDITIONS WERE RECORDED is compared only against new', async () => {
  /*
   * Every offer published up to this change was new -- 255 of 255, measured
   * against production on 1 January 2027 -- so an entry carrying no
   * condition was saved against a new one. That is an inference with
   * evidence behind it, and it is drawn no further than the evidence goes:
   * against anything other than new the comparison is refused rather than
   * guessed.
   */
  const { moved } = await browserFunctions();
  const againstNew = moved(
    { priceMinor: 2499, currency: 'USD' },
    { itemPrice: { amountMinor: 1999, currency: 'USD' }, itemCondition: 'new' },
  );
  assert.match(againstNew, /Down/, 'a legacy entry still works on a new-condition catalogue');

  const againstUsed = moved(
    { priceMinor: 2499, currency: 'USD' },
    { itemPrice: { amountMinor: 599, currency: 'USD' }, itemCondition: 'used' },
  );
  assert.doesNotMatch(againstUsed, /Down/);
  assert.match(againstUsed, /different condition \(used\)/);
});

test('a missing itemCondition from the API is read as new, never as a mismatch', async () => {
  /*
   * A deployment whose API predates the field must not turn every watchlist
   * into "nothing to compare". Absent means new, which is what it meant for
   * the whole life of the catalogue before the field existed.
   */
  const { moved } = await browserFunctions();
  const out = moved(
    { priceMinor: 2499, currency: 'USD', condition: 'new' },
    { itemPrice: { amountMinor: 1999, currency: 'USD' } },
  );
  assert.match(out, /Down/);
});
