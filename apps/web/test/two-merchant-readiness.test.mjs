/**
 * IS THIS PLATFORM ACTUALLY READY FOR A SECOND MERCHANT?
 *
 * HonestTotal has one approved merchant today, so every "price comparison"
 * on it compares one price with nothing. The second merchant is a business
 * decision — an affiliate application somebody has to approve — and until it
 * lands, the engineering claim that "we are ready" is untested wherever it
 * matters most.
 *
 * These tests make that claim falsifiable. Two approved merchants, two
 * independent feeds, one GTIN, through the real importer and the real
 * publisher onto the real page. If any of it is wrong, it is wrong NOW,
 * months before a merchant is waiting on it, rather than on the morning the
 * approval email arrives.
 *
 * WHAT IS BEING ASSERTED IS NOT "IT RENDERS". It is the four things that
 * make a comparison honest, each of which this codebase already has a rule
 * for and none of which has ever run with two real sellers behind it:
 *
 *   1. two sellers of one GTIN are ONE product, not two listings;
 *   2. the lowest ITEM price is not assumed to be the lowest DELIVERED one;
 *   3. a merchant that is not approved is not in the comparison at all;
 *   4. commission plays no part in the order.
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
const WHEN = '2026-11-26T09:00:00.000Z';
const GTIN = gtin12('10000000001');
const assets = () => ({ fetch: async () => new Response('x', { status: 404 }) });

/**
 * Two merchants, each with their own feed, selling the SAME GTIN.
 *
 * Separate `importFeedArchive` calls with different `merchantId` and
 * `sourceFeed` — which is what two real networks look like. Nothing here
 * tells the publisher they are the same product; it has to work that out
 * from the identity in the feeds, which is the thing being tested.
 */
async function twoMerchants(sellers) {
  const db = createSqliteD1(SCHEMA);
  for (const seller of sellers) {
    await db
      .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
      .bind(seller.id, seller.name, 'test', seller.relationship ?? 'approved')
      .run();
  }
  const store = new D1OfferStore(db);
  for (const seller of sellers) {
    const row = product({
      id: `${seller.id}-SKU`,
      title: 'Northwind Travel Mug 500ml',
      price: seller.price,
      salePrice: '',
      gtin: GTIN,
      mpn: 'NW-MPN-1',
      lastUpdated: WHEN,
      productType: 'Home > Drinkware',
    });
    const imported = await importFeedArchive(zipOf(buildFeed([row])), store, {
      merchantId: seller.id,
      sourceFeed: `test:shopping:${seller.id}`,
      now: new Date(WHEN),
    });
    assert.equal(imported.applied, true, `${seller.id} did not import`);
  }
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  return { db, published };
}

async function detailPage(db) {
  const row = await db.prepare('SELECT slug FROM catalog_published_product LIMIT 1').first();
  assert.notEqual(row, null, 'nothing was published');
  const response = await handleCatalogPage(
    new Request(`https://honesttotal.com/products/${row.slug}`),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  assert.equal(response.status, 200);
  return response.text();
}

test('TWO SELLERS OF ONE GTIN ARE ONE PRODUCT, NOT TWO LISTINGS', async () => {
  /*
   * The failure this guards against is the ordinary one: a catalogue that
   * lists the same mug twice, once per merchant, and calls itself a
   * comparison site. The GTIN is the identity; the SKUs differ on purpose.
   */
  const { db, published } = await twoMerchants([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD' },
  ]);

  const products = await db.prepare('SELECT COUNT(*) AS n FROM catalog_published_product').first();
  assert.equal(Number(products.n), 1, 'one product');
  assert.equal(published.counts.eligible, 1);

  const offers = await db.prepare('SELECT COUNT(*) AS n FROM catalog_product_offer').first();
  assert.equal(Number(offers.n), 2, 'carrying both merchants’ offers');

  const body = await detailPage(db);
  assert.match(body, /Northwind Trading/, 'and the page names the first seller');
  assert.match(body, /Eastwind Supply/, 'and the second');
});

test('THE LISTING SAYS "2 offers", WHICH IT HAS NEVER BEEN ABLE TO SAY', async () => {
  const { db } = await twoMerchants([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD' },
  ]);
  const response = await handleCatalogPage(
    new Request('https://honesttotal.com/products'),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  const body = await response.text();
  assert.match(body, /2 offers/, 'the card states the real count');
  assert.match(body, /lowest item price/, 'and labels the figure as the lowest of them');
  /* `&nbsp;` between the code and the figure, so the pair never wraps. */
  assert.match(body, /USD(&nbsp;|\s)19\.99/, 'which is the cheaper seller’s');
});

test('A CHEAPER ITEM IS NOT CALLED A CHEAPER PURCHASE', async () => {
  /*
   * THE CLAIM THIS SITE EXISTS NOT TO MAKE. Neither merchant states
   * shipping, so neither delivered total is known — and "lowest price" with
   * unknown shipping is the lie the whole project is built against. The page
   * must say the item price is an item price, and must not present it as a
   * checkout total.
   */
  const { db } = await twoMerchants([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD' },
  ]);
  const body = await detailPage(db);

  assert.match(body, /Shipping not stated/, 'the gap is named');
  assert.match(
    body,
    /an item price is not\s+a checkout total|an item price is not a checkout total/,
    'and the distinction is spelled out',
  );
  assert.doesNotMatch(body, /lowest delivered|cheapest overall|best price/i);
  assert.doesNotMatch(body, /free shipping/i, 'unknown shipping is never free shipping');
});

test('AN UNAPPROVED SELLER IS NOT IN THE COMPARISON AT ALL', async () => {
  /*
   * Not shown and greyed out — ABSENT. An offer we are not authorised to
   * refer anybody to is not a price we may quote, and a comparison that
   * silently included it would be comparing against something no visitor can
   * act on.
   */
  const { db } = await twoMerchants([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '9.99 USD', relationship: 'pending' },
  ]);
  const body = await detailPage(db);

  assert.match(body, /Northwind Trading/);
  assert.doesNotMatch(body, /Eastwind Supply/, 'the unapproved seller is absent');
  assert.doesNotMatch(body, /9\.99/, 'and so is their price, which was the lowest');
  assert.match(body, /24\.99/, 'the published figure is the approved seller’s');
});

test('EVERY MERCHANT LINK IS sponsored nofollow, FOR BOTH SELLERS', async () => {
  const { db } = await twoMerchants([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD' },
  ]);
  const body = await detailPage(db);
  const links = body.match(/<a class="ht-offer-cta"[^>]*>/g) ?? [];
  assert.equal(links.length, 2, 'one call to action per seller');
  for (const link of links) {
    assert.match(link, /rel="sponsored nofollow noopener"/, 'disclosed to crawlers');
    assert.match(link, /target="_blank"/);
  }
});

test('THE ORDER IS NOT COMMISSION, AND NOTHING IN THE PAGE KNOWS WHAT IT WOULD BE', async () => {
  /*
   * The ranking has no commission input and must not acquire one. This reads
   * the rendered page rather than the ranking function, because the question
   * is whether a commission figure can reach a visitor — and the answer has
   * to stay no even if a future change starts passing one into the renderer.
   */
  const { db } = await twoMerchants([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD' },
  ]);
  const body = await detailPage(db);
  /*
   * NOT THE WORD — THE NUMBER. "may earn HonestTotal a commission, at no
   * extra cost to you" is the affiliate disclosure and it is REQUIRED to be
   * there. What must never appear is a rate or an amount, because a visitor
   * who can see what we earn per seller can see what our ordering is worth
   * to us, and a reader who finds one will reasonably assume it drove the
   * order whether it did or not.
   */
  /* Whitespace-tolerant: the disclosure is a template literal and the
   sentence is wrapped across source lines. */
  assert.match(body, /may\s+earn\s+HonestTotal\s+a\s+commission/, 'the disclosure is present');
  assert.doesNotMatch(body, /commission[^.]{0,40}\d+\s*%/i, 'but never a rate');
  assert.doesNotMatch(body, /\d+\s*%\s*commission/i, 'in either word order');
  /* The cheaper seller is listed; the order is by merchant id, which is
   * arbitrary with respect to what we earn and that is the point. */
  assert.ok(
    body.indexOf('Eastwind Supply') < body.indexOf('Northwind Trading'),
    'and the order is stable and derived from the data, not from earnings',
  );
});

/* ──────────── the leak this file was written to find ──────────── */

test('AN UNAPPROVED MERCHANT’S PRICE IS NOT IN THE PRICE HISTORY', async () => {
  /*
   * THE BUG THIS TEST FOUND. The offers list filtered on
   * `relationship = 'approved'` and always had. The three readers of PRICE
   * HISTORY did not — so a seller held at `pending` while their application
   * was decided was correctly absent from the offers and simultaneously
   * present in the chart as "Lowest recorded USD 9.99".
   *
   * Nothing leaked in production, because there is exactly one merchant and
   * it is approved. The failure was waiting for the second one, which is
   * precisely what this file exists to find early.
   */
  const { db } = await twoMerchants([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '9.99 USD', relationship: 'pending' },
  ]);
  const body = await detailPage(db);

  assert.doesNotMatch(
    body,
    /USD(&nbsp;|\s)9\.99/,
    'the unapproved seller’s figure must not appear anywhere, chart included',
  );
  assert.match(body, /24\.99/, 'the approved seller’s price is still shown');
});

test('AN UNAPPROVED MERCHANT CANNOT MANUFACTURE A DROP WE CLAIM AS OURS', async () => {
  /*
   * The worst shape of the same bug. `observedHighs` and `priceDrops` read
   * the same unfiltered history, so an unapproved seller's higher price
   * became the peak — and the page would have said "we recorded USD 99.99",
   * in OUR voice, about a merchant we may not send anybody to.
   */
  const { db } = await twoMerchants([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '99.99 USD', relationship: 'pending' },
  ]);
  const body = await detailPage(db);

  assert.doesNotMatch(body, /we recorded(&nbsp;|\s)*USD(&nbsp;|\s)99\.99/, 'not our observation');
  assert.doesNotMatch(body, /99\.99/, 'their figure is absent entirely');

  const listing = await handleCatalogPage(
    new Request('https://honesttotal.com/products'),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  const cards = await listing.text();
  assert.doesNotMatch(
    cards,
    /<span class="ht-drop"/,
    'and no verified-drop badge is earned from a price we may not quote',
  );
});
