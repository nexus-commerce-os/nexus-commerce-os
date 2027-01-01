/**
 * COMPARING TWO SELLERS OF ONE PRODUCT, WHEN THEY DISAGREE.
 *
 * `two-merchant-readiness.test.mjs` already proves the easy half: two feeds
 * carrying one GTIN become one product, the unapproved seller is absent, and
 * commission plays no part in the order. It does it with two sellers who
 * differ in nothing but price.
 *
 * Real merchants differ in more than price, and every one of those
 * differences is a way for a comparison to be quietly dishonest:
 *
 *   · a price in another CURRENCY, which has no lowest without a rate this
 *     project is not authorised to hold;
 *   · an offer that is not in STOCK, which is not a purchase at any price;
 *   · a used or refurbished unit, which is not the same thing being sold
 *     even when it is the same GTIN;
 *   · SHIPPING stated by one seller and not the other, which is the whole
 *     reason this site refuses to add up a delivered total it cannot verify.
 *
 * None of these can be exercised against production: there is one approved
 * merchant. They are exercised here, on isolated fixtures, through the real
 * importer, the real publisher and the real page.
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
const { D1OfferStore, importFeedArchive, publishCatalogue, PublicCatalogue } = await import(
  catalogDist.href
);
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
 * Two sellers, two feeds, one GTIN, and whatever they disagree about.
 *
 * Each seller is imported on its own `merchantId` and `sourceFeed`, which is
 * what two affiliate networks actually look like. Nothing tells the publisher
 * these are the same product; it has to decide that from the identity in the
 * feeds.
 */
async function sellers(list) {
  const db = createSqliteD1(SCHEMA);
  for (const seller of list) {
    await db
      .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
      .bind(seller.id, seller.name, 'test', seller.relationship ?? 'approved')
      .run();
  }
  const store = new D1OfferStore(db);
  for (const seller of list) {
    const row = product({
      id: `${seller.id}-SKU`,
      title: 'Northwind Travel Mug 500ml',
      price: seller.price,
      salePrice: '',
      gtin: GTIN,
      mpn: 'NW-MPN-1',
      lastUpdated: WHEN,
      productType: 'Home > Drinkware',
      availability: seller.availability ?? 'in stock',
      condition: seller.condition ?? 'new',
      shippingPrice: seller.shippingPrice ?? '',
      shippingCountry: seller.shippingCountry ?? '',
    });
    const imported = await importFeedArchive(zipOf(buildFeed([row])), store, {
      merchantId: seller.id,
      sourceFeed: `test:shopping:${seller.id}`,
      now: new Date(WHEN),
    });
    assert.equal(imported.applied, true, `${seller.id} did not import`);
  }
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.rejected ?? null, null, JSON.stringify(published.rejected));
  return { db, published };
}

async function slugOf(db) {
  const row = await db.prepare('SELECT slug FROM catalog_published_product LIMIT 1').first();
  assert.notEqual(row, null, 'nothing was published');
  return String(row.slug);
}

async function detailPage(db) {
  const response = await handleCatalogPage(
    new Request(`https://honesttotal.com/products/${await slugOf(db)}`),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  assert.equal(response.status, 200);
  return response.text();
}

async function listingPage(db) {
  const response = await handleCatalogPage(
    new Request('https://honesttotal.com/products'),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  assert.equal(response.status, 200);
  return response.text();
}

const TWO_IN_USD = [
  { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
  { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD' },
];

/* ───────────────────────────── currency ───────────────────────────── */

test('TWO CURRENCIES HAVE NO LOWEST, and none is invented', async () => {
  /*
   * There is no authorised exchange rate in this system. A figure spanning
   * two currencies would be a number this site made up, on the one page
   * whose entire claim is that it does not.
   */
  const { db } = await sellers([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 EUR' },
  ]);

  const catalogue = new PublicCatalogue(db);
  const [listed] = (await catalogue.list()).items;
  assert.equal(listed.offerCount, 2, 'the precondition: two sellers, one product');
  assert.equal(listed.fromItemPrice, null, 'no lowest across two currencies');
  assert.equal(listed.fromPrice, null, 'and certainly no delivered one');

  const body = await detailPage(db);
  assert.match(body, /24\.99/, 'each price is still shown');
  assert.match(body, /19\.99/);
  assert.match(body, /USD/);
  assert.match(body, /EUR/, 'each under its own currency');

  const card = await listingPage(db);
  assert.match(card, /No price published/, 'the card declines rather than picking one');
});

/* ──────────────────────────── availability ──────────────────────────── */

test('AN OUT-OF-STOCK OFFER IS LISTED, SAID TO BE OUT OF STOCK, AND NOT RANKED', async () => {
  /*
   * Cheaper and unbuyable is not cheaper. It stays on the page -- hiding it
   * would misrepresent who sells this -- with the merchant's own word for its
   * availability, and it must not be the figure the product leads with.
   */
  const { db } = await sellers([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '9.99 USD', availability: 'out of stock' },
  ]);

  const body = await detailPage(db);
  assert.match(body, /Northwind Trading/);
  assert.match(body, /Eastwind Supply/, 'the out-of-stock seller is still listed');
  assert.match(body, /ht-badge-out/, 'and is marked as not in stock');
  assert.match(body, /9\.99/, 'with its own price, which is true of it');

  const catalogue = new PublicCatalogue(db);
  const [listed] = (await catalogue.list()).items;
  assert.equal(
    listed.fromPrice,
    null,
    'an unpurchasable offer cannot be the lowest delivered cost',
  );
});

/* ───────────────────────────── condition ───────────────────────────── */

test('A USED UNIT IS NOT COMPARED WITH A NEW ONE AS IF THEY WERE THE SAME', async () => {
  /*
   * ONE GTIN IS NOT ONE THING ON OFFER. A used mug and a new mug carry the
   * same barcode and are not the same purchase, so a page that prints
   * "USD 24.99" and "USD 5.99" side by side with nothing between them is
   * comparing two different products and calling it a saving.
   *
   * What must hold: the reader can see which is which, and the figure the
   * product LEADS with is not the used one.
   */
  const { db } = await sellers([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '5.99 USD', condition: 'used' },
  ]);

  const body = await detailPage(db);
  assert.match(body, /ht-badge-cond">Used</, 'the used offer is marked used, on its own row');
  assert.equal(
    (body.match(/ht-badge-cond">/g) ?? []).length,
    1,
    'and the new one is not marked anything, because new is the silent default',
  );
  assert.match(body, /5\.99/, 'the used offer is still listed with its own price');

  const catalogue = new PublicCatalogue(db);
  const [listed] = (await catalogue.list()).items;
  assert.notEqual(listed.fromItemPrice, null, 'there is a price to show');
  assert.equal(
    listed.fromItemPrice.amountMinor,
    2499,
    'the headline figure is the new unit, not the used one',
  );
  assert.equal(listed.fromItemCondition, 'new');

  const card = await listingPage(db);
  assert.match(card, /USD&nbsp;24\.99/, 'and the card leads with it');
  assert.doesNotMatch(card, /USD&nbsp;5\.99/, 'never with the used price under the product name');
});

test('A CATALOGUE OF REFURBISHED UNITS STILL HAS A PRICE, and it is named as such', async () => {
  /*
   * The opposite mistake to the one above, and easy to make while fixing it:
   * a rule that only ever prefers `new` would leave a product with no new
   * offer showing no price at all. The figure is valid, it just describes
   * something other than a new unit -- so it is shown, with the word.
   */
  const { db } = await sellers([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD', condition: 'refurbished' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD', condition: 'refurbished' },
  ]);

  const catalogue = new PublicCatalogue(db);
  const [listed] = (await catalogue.list()).items;
  assert.equal(listed.fromItemPrice.amountMinor, 1999, 'the cheaper of two comparable units');
  assert.equal(listed.fromItemCondition, 'refurbished');

  const card = await listingPage(db);
  assert.match(card, /lowest item price, refurbished/, 'the card says what it is the price of');
});

test('A USED OFFER CANNOT SET THE DELIVERED TOTAL EITHER', async () => {
  /*
   * The same rule on the other figure. A used unit with verified shipping
   * and fees is perfectly rankable on its own terms and must not become the
   * "from" price of a product that is also sold new -- which is the one
   * figure on a card that reads as a checkout total.
   */
  const { db } = await sellers([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '5.99 USD', condition: 'used' },
  ]);
  await db
    .prepare(
      `UPDATE catalog_merchant_offer
          SET shipping_verified = 1, shipping_cost_minor = 0, shipping_destination = 'US',
              fees_verified = 1, fees_total_minor = 0`,
    )
    .bind()
    .run();
  const republished = await publishCatalogue(db, { now: new Date('2026-11-26T13:00:00.000Z') });
  assert.equal(republished.rejected ?? null, null, JSON.stringify(republished.rejected));

  const catalogue = new PublicCatalogue(db);
  const [listed] = (await catalogue.list()).items;
  assert.notEqual(
    listed.fromPrice,
    null,
    'the precondition: both offers really are fully verified, so a total exists',
  );
  assert.equal(
    listed.fromPrice.amountMinor,
    2499,
    'and it is the new unit, even though the used one is cheaper delivered',
  );
});

/* ───────────────────────────── shipping ───────────────────────────── */

test('SHIPPING ALONE IS NOT ENOUGH FOR A DELIVERED TOTAL, and the page says why', async () => {
  /*
   * A SURPRISE WORTH RECORDING. Both sellers state shipping here, and there
   * is still no delivered total -- because a delivered total on this site
   * means shipping AND mandatory fees, and no shopping feed has a column for
   * fees. So `fees_verified` is 0 on every offer this pipeline has ever
   * imported, and `fromDelivered` has been null for every product since the
   * catalogue existed.
   *
   * That is the published rule working, not a defect: the detail page says a
   * delivered total appears only where the merchant states shipping AND
   * fees. This test pins the pair together so the rule cannot be relaxed on
   * one side -- half a total is the number this project exists not to print.
   */
  const { db } = await sellers([
    {
      id: 'northwind',
      name: 'Northwind Trading',
      price: '24.99 USD',
      shippingPrice: '0.00 USD',
      shippingCountry: 'US',
    },
    {
      id: 'eastwind',
      name: 'Eastwind Supply',
      price: '19.99 USD',
      shippingPrice: '9.99 USD',
      shippingCountry: 'US',
    },
  ]);

  const catalogue = new PublicCatalogue(db);
  const [listed] = (await catalogue.list()).items;
  assert.equal(listed.offerCount, 2, 'the precondition: both sellers published');
  assert.equal(
    listed.fromPrice,
    null,
    'shipping without fees is not a delivered cost, however tempting the arithmetic',
  );
  assert.equal(listed.fromItemPrice.amountMinor, 1999, 'the item price is still published');

  const body = await detailPage(db);
  assert.match(
    body,
    /stated shipping\s+<em>and<\/em>\s+fees/i,
    'the page states the rule it is following, both halves of it',
  );
});

test('WITH SHIPPING AND FEES BOTH VERIFIED, THE CHEAPER ITEM IS THE DEARER PURCHASE', async () => {
  /*
   * The comparison this site was built to make, and the one it has never
   * been able to show: no live merchant states fees, so the delivered path
   * has never run against real data.
   *
   * It is constructed at the STORE rather than in a feed, because no feed
   * format in this project carries mandatory fees -- writing the columns
   * directly is the only way to exercise the rule at all, and the rule is
   * what is under test, not the import.
   *
   * 24.99 + 0.00 + 0.00 = 24.99 against 19.99 + 9.99 + 2.00 = 31.98. The
   * cheaper ITEM price is Eastwind and the cheaper PURCHASE is Northwind,
   * which is the entire reason this site refuses to lead with an item price.
   */
  const { db } = await sellers([
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD' },
  ]);

  const costs = {
    northwind: { ship: 0, fees: 0 },
    eastwind: { ship: 999, fees: 200 },
  };
  for (const [merchant, cost] of Object.entries(costs)) {
    await db
      .prepare(
        `UPDATE catalog_merchant_offer
            SET shipping_verified = 1, shipping_cost_minor = ?, shipping_destination = 'US',
                fees_verified = 1, fees_total_minor = ?
          WHERE merchant_id = ?`,
      )
      .bind(cost.ship, cost.fees, merchant)
      .run();
  }
  const republished = await publishCatalogue(db, { now: new Date('2026-11-26T13:00:00.000Z') });
  assert.equal(republished.rejected ?? null, null, JSON.stringify(republished.rejected));

  const catalogue = new PublicCatalogue(db);
  const [listed] = (await catalogue.list()).items;
  assert.notEqual(listed.fromPrice, null, 'a verified delivered total exists at last');
  assert.equal(listed.fromPrice.amountMinor, 2499, 'and it is Northwind, delivered, at 24.99');
  assert.equal(
    listed.fromItemPrice.amountMinor,
    1999,
    'while the lowest ITEM price is still Eastwind at 19.99 -- the trap this avoids',
  );

  const card = await listingPage(db);
  assert.match(card, /delivered total/, 'the card names what the figure is');
  assert.doesNotMatch(card, /Shipping not stated/, 'because here it was stated');
});

test('ONE VERIFIED AND ONE NOT: the gap is named rather than averaged away', async () => {
  const { db } = await sellers([
    {
      id: 'northwind',
      name: 'Northwind Trading',
      price: '24.99 USD',
      shippingPrice: '0.00 USD',
      shippingCountry: 'US',
    },
    { id: 'eastwind', name: 'Eastwind Supply', price: '19.99 USD' },
  ]);

  const body = await detailPage(db);
  assert.match(body, /Shipping not stated/, 'the seller who said nothing is marked as such');
  assert.doesNotMatch(body, /free shipping/i, 'silence is never free delivery');
  assert.doesNotMatch(body, /cheapest overall|best price|lowest delivered/i);
});

test('NEITHER VERIFIED: no delivered total is published at all', async () => {
  const { db } = await sellers(TWO_IN_USD);
  const catalogue = new PublicCatalogue(db);
  const [listed] = (await catalogue.list()).items;
  assert.equal(listed.fromPrice, null, 'no shipping, no delivered total');
  assert.equal(listed.fromItemPrice.amountMinor, 1999, 'the item price is still published');
});
