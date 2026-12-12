/*
 * WHAT EACH SORT PROMISES, AND THE FOUR WAYS A PRICE SORT CAN LIE.
 *
 * The listing used to offer "Cheapest delivered". Every product on the live
 * site has an unknown delivered total, so that option named the one figure the
 * catalogue almost never has — it looked like a price sort and did nothing.
 * Replacing it with named options is only an improvement if each option does
 * exactly what its name says, so these tests are written as the four lies:
 *
 *   an unknown price treated as zero   → the unknowns lead the list
 *   unknown shipping treated as free   → an item price ranked as a total
 *   two currencies compared            → a minimum across units
 *   somebody else's cheaper price      → called a price "drop"
 *
 * The last one is the one that would be a fabricated saving, so it has the
 * most explicit test in the file.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  D1OfferStore,
  PRODUCT_SORTS,
  PublicCatalogue,
  importFeedArchive,
  normaliseSort,
  orderByFor,
  publishCatalogue,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';
import { buildFeed, gtin12, product, zipOf } from './fixtures/synthetic-feed.mjs';

const SCHEMA = await d1Schema();
const A = 'northwind';
const B = 'contoso';

/** Distinct prices, so an ordering mistake cannot hide behind a tie. */
const PRICES = ['49.99', '9.99', '29.99', '19.99', '39.99'];

const row = (i, over = {}) =>
  product({
    id: over.id ?? `NW-${i}`,
    title: over.title ?? `Item ${String(i).padStart(2, '0')}`,
    brand: 'Northwind Trading',
    price: `${over.price ?? PRICES[i - 1]} ${over.currency ?? 'USD'}`,
    salePrice: over.salePrice ?? '',
    gtin: gtin12(String(10000000000 + i)),
    mpn: `NW-MPN-${i}`,
    lastUpdated: '2026-11-26T11:31:41.000Z',
    productType: 'Home > Drinkware',
  });

async function merchant(db, id, name, relationship = 'approved') {
  await db
    .prepare(
      `INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)
       VALUES (?, ?, 'test', ?, ?)`,
    )
    .bind(id, name, relationship, `https://${id}.invalid/shop`)
    .run();
}

async function importAs(db, merchantId, rows, at) {
  const result = await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId,
    sourceFeed: `test:${merchantId}`,
    now: new Date(at),
  });
  assert.equal(result.applied, true, `import did not apply: ${JSON.stringify(result.run)}`);
}

async function publish(db, at) {
  const out = await publishCatalogue(db, { now: new Date(at) });
  assert.equal(out.rejected, null, `publication refused: ${JSON.stringify(out.rejected)}`);
}

/** Five products, five prices, published. */
async function world() {
  const db = createSqliteD1(SCHEMA);
  await merchant(db, A, 'Northwind Trading');
  await importAs(
    db,
    A,
    PRICES.map((_, i) => row(i + 1)),
    '2026-11-26T12:00:00.000Z',
  );
  await publish(db, '2026-11-26T12:05:00.000Z');
  return { db, catalogue: new PublicCatalogue(db) };
}

const minors = (page) => page.items.map((p) => p.fromItemPrice?.amountMinor ?? null);

/* ───────────────────────────── the orders ───────────────────────────── */

test('lowest item price really is ascending, and the same across two pages', async () => {
  const { catalogue } = await world();
  const whole = await catalogue.list({ sort: 'item_price_asc' });
  assert.deepEqual(minors(whole), [999, 1999, 2999, 3999, 4999]);

  // PAGINATION IS WHERE ORDERING BUGS LIVE. A sort applied after the LIMIT
  // orders one page at a time, which looks right on page 1 and repeats or
  // skips rows afterwards.
  const first = await catalogue.list({ sort: 'item_price_asc', limit: 2, offset: 0 });
  const second = await catalogue.list({ sort: 'item_price_asc', limit: 2, offset: 2 });
  const third = await catalogue.list({ sort: 'item_price_asc', limit: 2, offset: 4 });
  assert.deepEqual(
    [...minors(first), ...minors(second), ...minors(third)],
    [999, 1999, 2999, 3999, 4999],
    'the pages joined must equal the whole, in order',
  );
  const slugs = [first, second, third].flatMap((p) => p.items.map((i) => i.slug));
  assert.equal(new Set(slugs).size, slugs.length, 'no product may appear on two pages');
});

test('highest item price is descending', async () => {
  const { catalogue } = await world();
  assert.deepEqual(
    minors(await catalogue.list({ sort: 'item_price_desc' })),
    [4999, 3999, 2999, 1999, 999],
  );
});

test('AN UNKNOWN PRICE IS NOT ZERO — it goes last, in both directions', async () => {
  const { db, catalogue } = await world();
  // An offer with no price at all: the product stays published (it is a real
  // product of an approved merchant) but has no figure to rank.
  await db
    .prepare(
      `UPDATE catalog_merchant_offer SET list_price_minor = NULL, sale_price_minor = NULL
        WHERE id IN (SELECT offer_id FROM catalog_product_offer
                      WHERE product_id = (SELECT product_id FROM catalog_published_product
                                           WHERE title = 'Item 01'))`,
    )
    .run();

  const up = await catalogue.list({ sort: 'item_price_asc' });
  const down = await catalogue.list({ sort: 'item_price_desc' });
  assert.equal(minors(up).at(-1), null, 'ascending: the unknown must be LAST, not first');
  assert.equal(minors(down).at(-1), null, 'descending: the unknown must be LAST here too');
  assert.deepEqual(minors(up).slice(0, 4), [999, 1999, 2999, 3999]);
});

test('UNKNOWN SHIPPING IS NOT FREE — only stated delivered totals are ranked', async () => {
  const { db, catalogue } = await world();
  // Publication only writes `from_price_minor` when a merchant stated every
  // mandatory cost. Today nothing does, so one is set directly to prove the
  // ordering puts the KNOWN totals first rather than mixing the unknowns in
  // as if their shipping were zero.
  await db
    .prepare(
      `UPDATE catalog_published_product SET from_price_minor = 5500, from_currency = 'USD'
        WHERE title = 'Item 01'`,
    )
    .run();

  const page = await catalogue.list({ sort: 'delivered_total_asc' });
  assert.equal(page.items[0].title, 'Item 01', 'the only stated total leads');
  assert.equal(page.items[0].fromPrice.amountMinor, 5500);
  assert.ok(
    page.items.slice(1).every((p) => p.fromPrice === null),
    'and every row after it has no stated total',
  );
  // 55.00 delivered is more than every item price here, so an item price
  // ranked as a total would have put these products FIRST.
  assert.ok(page.items.slice(1).every((p) => p.fromItemPrice.amountMinor < 5500));
});

test('TWO CURRENCIES ARE NOT COMPARED — the product has no lowest price', async () => {
  const { db, catalogue } = await world();
  await merchant(db, B, 'Contoso Supply');
  // The same GTIN at a lower number in another currency. €5 is not less than
  // $9.99; there is no authorised rate, so the answer is "no lowest".
  await importAs(
    db,
    B,
    [row(1, { id: 'CS-1', price: '5.00', currency: 'EUR' })],
    '2026-11-26T13:00:00.000Z',
  );
  await publish(db, '2026-11-26T13:05:00.000Z');

  const page = await catalogue.list({ sort: 'item_price_asc' });
  const mixed = page.items.find((p) => p.offerCount > 1);
  assert.ok(mixed, 'the fixture must have produced a product with two offers');
  assert.equal(mixed.fromItemPrice, null, 'a mixed-currency product has no lowest item price');
  assert.equal(page.items.at(-1).slug, mixed.slug, 'and therefore ranks last, not first');
});

/* ────────────────────────────── price drop ────────────────────────────── */

test('a price drop is measured against THIS offer own observed history', async () => {
  const { db, catalogue } = await world();
  // Item 01 was 49.99 and is now 24.99: a real fall, observed twice.
  await importAs(
    db,
    A,
    PRICES.map((_, i) => row(i + 1, i === 0 ? { price: '24.99' } : {})),
    '2026-11-27T12:00:00.000Z',
  );
  await publish(db, '2026-11-27T12:05:00.000Z');

  const page = await catalogue.list({ sort: 'price_drop' });
  assert.equal(page.items[0].title, 'Item 01', 'the product that actually fell leads');
  assert.equal(page.items[0].fromItemPrice.amountMinor, 2499);
  assert.equal(page.total, 5, 'and nothing is filtered out of the listing');
});

test('A CHEAPER RIVAL IS NOT A PRICE DROP', async () => {
  const { db, catalogue } = await world();
  await merchant(db, B, 'Contoso Supply');
  // Same product, same currency, much cheaper — but nothing fell. Northwind
  // still charges 49.99 and always has; Contoso simply arrived at 9.99. A sort
  // that called this a 80% drop would be inventing a saving that never
  // happened to anyone.
  await importAs(db, B, [row(1, { id: 'CS-1', price: '9.99' })], '2026-11-27T12:00:00.000Z');
  await publish(db, '2026-11-27T12:05:00.000Z');

  const page = await catalogue.list({ sort: 'price_drop' });
  const shared = page.items.find((p) => p.offerCount > 1);
  assert.ok(shared, 'the fixture must have produced a shared product');
  // No product in this world has a genuine fall, so the ranked block is empty
  // and the order is the deterministic tie-break — NOT the rival-priced row.
  assert.deepEqual(
    page.items.map((p) => p.slug),
    [...page.items].map((p) => p.slug).sort(),
    'with no genuine drops the order falls back to the slug',
  );
});

/* ──────────────────────────── the rest of them ──────────────────────────── */

test('newest is first published, not last touched', async () => {
  const { db, catalogue } = await world();
  // THE WHOLE FEED, not just the new row: a feed carrying one product would
  // withdraw the other five, and the cliff guard would refuse the generation.
  await importAs(
    db,
    A,
    [...PRICES.map((_, i) => row(i + 1)), row(6, { price: '14.99' })],
    '2026-11-27T12:00:00.000Z',
  );
  await publish(db, '2026-11-27T12:05:00.000Z');

  const page = await catalogue.list({ sort: 'newest' });
  assert.equal(page.items[0].title, 'Item 06', 'the product published in the later generation');
  // Re-publishing the other five did not make them new again.
  assert.deepEqual(
    page.items.slice(1).map((p) => p.title),
    ['Item 01', 'Item 02', 'Item 03', 'Item 04', 'Item 05'],
    'the rest share a generation, so the slug decides — stably',
  );
});

test('relevance puts a contiguous phrase match first', async () => {
  const { db, catalogue } = await world();
  await importAs(
    db,
    A,
    [
      ...PRICES.map((_, i) => row(i + 1)),
      // Both match BOTH terms, so both are in the result; only one contains
      // the typed phrase as a phrase.
      row(7, { id: 'NW-7', title: 'Travel Insulated Steel Mug', price: '11.99' }),
      row(8, { id: 'NW-8', title: 'Blue Travel Mug', price: '12.99' }),
    ],
    '2026-11-27T12:00:00.000Z',
  );
  await publish(db, '2026-11-27T12:05:00.000Z');

  const page = await catalogue.list({ q: 'travel mug', sort: 'relevance' });
  assert.ok(page.items.length >= 2, 'both mugs must match');
  assert.equal(
    page.items[0].title,
    'Blue Travel Mug',
    'the row whose text contains the phrase contiguously leads',
  );
  assert.ok(
    page.items.some((p) => p.title === 'Travel Insulated Steel Mug'),
    'and the row that matches both terms separately is still a result, just lower',
  );
});

test('relevance with nothing typed is not offered, and falls back', () => {
  assert.equal(normaliseSort('relevance', false), 'title');
  assert.equal(normaliseSort('relevance', true), 'relevance');
});

test('?sort=cheapest still means what it meant', () => {
  // The name was ambiguous; the behaviour was not. URLs in the wild keep
  // working rather than silently becoming A-Z.
  assert.equal(normaliseSort('cheapest', false), 'delivered_total_asc');
  assert.equal(normaliseSort('nonsense', false), 'title');
  assert.equal(normaliseSort(null, true), 'relevance');
});

test('EVERY ORDER IS TOTAL — each one ends with the unique slug', () => {
  for (const { key } of PRODUCT_SORTS) {
    const { sql } = orderByFor(key, { phrase: 'mug' });
    assert.ok(
      sql.trimEnd().endsWith('slug ASC'),
      `${key} does not end with slug ASC, so its pagination is not stable: ${sql}`,
    );
  }
});

test('COMMISSION IS NOT A SORT KEY', () => {
  // Not a style rule: ranking by payout is the thing this site exists not to
  // do, and the ORDER BY is where it would have to appear.
  const forbidden = /commission|payout|epc|network_rate|revenue|earning/i;
  for (const { key } of PRODUCT_SORTS) {
    const { sql } = orderByFor(key, { phrase: 'mug' });
    assert.ok(!forbidden.test(sql), `${key} orders by something commercial: ${sql}`);
  }
});
