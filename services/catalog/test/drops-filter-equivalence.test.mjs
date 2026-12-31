/*
 * THE DROPS FILTER NOW ASKS THE SAME QUESTION THE DROPS PAGE ASKS.
 *
 * DROPPED_JOIN is documented as "the SAME rule priceDrops() uses — reusing it
 * rather than writing a second 'is this a drop' test is the point". It was not
 * the same rule. priceDrops() was rewritten with window functions on
 * 2026-12-29 and this filter kept its correlated subquery, so the two differed
 * in cost and, on one input, in answer.
 *
 * COST, measured on production with wrangler d1 insights on 2026-12-31: the
 * filter read 873,316 rows in a rolling day over 119 calls — 7,339 per call
 * against an 875-row price history, a 256-row offer table and a 236-row
 * published table. Five passes over everything it touches, to answer one
 * yes-or-no question per product, and 49.6% of every row the database read.
 *
 * ANSWER: the old HAVING clause ended `ORDER BY x.seen DESC LIMIT 1`, which
 * picks ONE row when a product's two most recent observations share an
 * instant — arbitrarily, since nothing orders the tie. The page keeps both
 * and lists the product if the peak beats EITHER. So a product the page
 * showed as dropped could be missing from the filter.
 *
 * This file does not test the new SQL against hand-written expectations,
 * which would encode a belief about what it ought to return. It runs the old
 * SQL, preserved verbatim, and priceDrops() itself, and compares all three.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  D1OfferStore,
  PublicCatalogue,
  importFeedArchive,
  publishCatalogue,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';
import { buildFeed, gtin12, product, zipOf } from './fixtures/synthetic-feed.mjs';

const SCHEMA = await d1Schema();

/** The exact filter SQL that shipped before this change, fragments expanded. */
const OLD_SQL = (live) => `WITH eff AS (
   SELECT po.product_id AS pid,
          h.observed_at AS seen,
          COALESCE(h.sale_price_minor, h.list_price_minor) AS minor
     FROM catalog_offer_price_history AS h
     JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
     JOIN catalog_merchant_offer AS ho ON ho.id = h.offer_id
     JOIN catalog_merchant AS hm ON hm.id = ho.merchant_id
    WHERE COALESCE(h.sale_price_minor, h.list_price_minor) IS NOT NULL
      AND hm.relationship = 'approved'
      AND po.product_id IN (
        SELECT lw.product_id FROM catalog_published_product AS lw
         WHERE lw.first_generation <= ${live}
           AND (lw.last_generation IS NULL OR lw.last_generation >= ${live})
      )
 )
 SELECT e.pid AS product_id
   FROM eff AS e
  GROUP BY e.pid
 HAVING MAX(e.minor) > (
   SELECT x.minor FROM eff AS x
    WHERE x.pid = e.pid
    ORDER BY x.seen DESC LIMIT 1
 )
 ORDER BY e.pid`;

const item = (n, { price, lastUpdated }) =>
  product({
    id: `SKU-${n}`,
    title: `Fixture Thing ${n}`,
    brand: 'Northwind Trading',
    /*
     * The currency is part of the field. Without it the price does not parse,
     * the offer is not eligible, and publication is refused with
     * "empty_catalogue" — which reads like a fixture that imported nothing
     * rather than one that imported unusable prices.
     */
    price: `${price} USD`,
    salePrice: '',
    gtin: gtin12(String(30000000000 + n)),
    mpn: `MPN-${n}`,
    availability: 'in stock',
    /* A feed more than 48 hours older than `now` is refused as stale. */
    lastUpdated,
    productType: 'Home > Things',
  });

/**
 * Builds a catalogue from per-merchant price rounds.
 *
 * `rounds` is a list of { at, prices } where `prices` maps a merchant id to
 * the price EACH product carries in that merchant's feed at that instant.
 * Two merchants at the same `at` with different prices is the tie this whole
 * file exists for; the existing price-drop-equivalence fixture cannot produce
 * it, because there both merchants import the identical price list.
 */
async function build(rounds, merchants = { northwind: 'approved', contoso: 'approved' }) {
  const db = createSqliteD1(SCHEMA);
  for (const [id, relationship] of Object.entries(merchants)) {
    await db
      .prepare(
        'INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)' +
          " VALUES (?, ?, 'test', ?, ?)",
      )
      .bind(id, id, relationship, `https://${id}.invalid/shop`)
      .run();
  }
  const store = new D1OfferStore(db);
  for (const round of rounds) {
    for (const [merchant, prices] of Object.entries(round.prices)) {
      const applied = await importFeedArchive(
        zipOf(buildFeed(prices.map((price, i) => item(i + 1, { price, lastUpdated: round.at })))),
        store,
        { merchantId: merchant, sourceFeed: `test:${merchant}`, now: new Date(round.at) },
      );
      assert.equal(applied.applied, true, `import ${merchant} @ ${round.at}: not applied`);
    }
  }
  /*
   * Published half an hour after the last import, not a week later: a product
   * whose data is stale is not eligible, so a late `now` here produces
   * "empty_catalogue" and every assertion below becomes an assertion about
   * nothing. The last round's instant decides it.
   */
  const last = new Date(rounds[rounds.length - 1].at);
  const published = await publishCatalogue(db, { now: new Date(last.getTime() + 30 * 60 * 1000) });
  assert.equal(
    published.rejected,
    null,
    `publication refused: ${JSON.stringify(published.rejected)}`,
  );
  const pointer = await db
    .prepare('SELECT live_generation AS g FROM catalog_publication_pointer')
    .first();
  return { db, live: Number(pointer.g), catalogue: new PublicCatalogue(db) };
}

const ids = (rows) => rows.map((row) => String(row.product_id)).sort();

async function oldFilter(db, live) {
  const rows = await db.prepare(OLD_SQL(live)).all();
  return ids(rows.results);
}

async function newFilter(catalogue) {
  const page = await catalogue.list({ onlyDrops: true, limit: 100, offset: 0 });
  /* The filter answers in slugs; the old SQL answers in product ids. */
  return page.items.map((row) => row.slug).sort();
}

async function pageDrops(catalogue) {
  const rows = await catalogue.priceDrops(100);
  return rows.map((row) => row.slug).sort();
}

async function slugsFor(db, productIds) {
  const out = [];
  for (const id of productIds) {
    const row = await db
      .prepare('SELECT slug FROM catalog_published_product WHERE product_id = ?')
      .bind(id)
      .first();
    if (row !== null) out.push(String(row.slug));
  }
  return out.sort();
}

/* ─────────────────────────────── the tie fixture ────────────────────────── */

/*
 * Product 1 falls at one merchant and rises at the other, both recorded at
 * the SAME instant. Product 2 never moves. Product 3 only rises.
 */
const TIE = [
  {
    at: '2026-11-20T12:00:00.000Z',
    prices: { northwind: ['90.00', '80.00', '20.00'], contoso: ['90.00', '80.00', '20.00'] },
  },
  {
    at: '2026-11-23T12:00:00.000Z',
    prices: { northwind: ['40.00', '80.00', '35.00'], contoso: ['95.00', '80.00', '35.00'] },
  },
];

test('the fixture really does contain two prices observed at one instant', async () => {
  /*
   * THE PRECONDITION. Without it every assertion below would be an assertion
   * about a fixture that never met the case, and would pass for that reason.
   */
  const { db } = await build(TIE);
  const tied = await db
    .prepare(
      `SELECT po.product_id AS pid, h.observed_at AS seen,
              COUNT(*) AS rows_at_instant,
              COUNT(DISTINCT COALESCE(h.sale_price_minor, h.list_price_minor)) AS distinct_prices
         FROM catalog_offer_price_history AS h
         JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
        GROUP BY po.product_id, h.observed_at
       HAVING rows_at_instant > 1 AND distinct_prices > 1`,
    )
    .all();
  assert.ok(
    tied.results.length > 0,
    'no product has two DIFFERENT prices at one instant — the fixture cannot discriminate',
  );
});

test('the filter and the drops page now give the same answer', async () => {
  /*
   * The contract DROPPED_JOIN claims in its own comment. This is the
   * assertion the whole rewrite exists to make true.
   */
  const { catalogue } = await build(TIE);
  assert.deepEqual(await newFilter(catalogue), await pageDrops(catalogue));
});

test('the old filter did NOT agree with the page here', async () => {
  /*
   * The historical record, and the proof that the fixture discriminates: if
   * this ever starts passing, the old query's answer was never fixed — it was
   * arbitrary, decided by whichever tied row SQLite's scan reached first, and
   * a future SQLite is free to reach the other one. Either way the message is
   * the same, which is why the assertion names it.
   */
  const { db, live, catalogue } = await build(TIE);
  const before = await slugsFor(db, await oldFilter(db, live));
  const page = await pageDrops(catalogue);
  assert.notDeepEqual(
    before,
    page,
    'the old correlated query happened to agree here; its answer on a tie was ' +
      'always arbitrary, so this fixture no longer proves the fix',
  );
});

/* ───────────────────────────── the tie-free fixture ─────────────────────── */

/*
 * One merchant, so no two observations share an instant. Here the rewrite
 * must be an EXACT equivalence, not an improvement: same products, same
 * answer, every time.
 */
const NO_TIE = [
  { at: '2026-11-20T12:00:00.000Z', prices: { northwind: ['50.00', '80.00', '20.00'] } },
  { at: '2026-11-21T12:00:00.000Z', prices: { northwind: ['90.00', '80.00', '20.00'] } },
  { at: '2026-11-22T12:00:00.000Z', prices: { northwind: ['90.00', '80.00', '20.00'] } },
  { at: '2026-11-23T12:00:00.000Z', prices: { northwind: ['40.00', '80.00', '35.00'] } },
];

test('with no ties the rewrite returns exactly what the old query returned', async () => {
  const { db, live, catalogue } = await build(NO_TIE, { northwind: 'approved' });
  const before = await slugsFor(db, await oldFilter(db, live));
  assert.ok(before.length > 0, 'the old query found no drops — nothing is being compared');
  assert.deepEqual(await newFilter(catalogue), before);
});

test('a price that only rose is still not a drop', async () => {
  /*
   * Product 3 goes 20.00 -> 35.00 and never falls. The counter-case: an
   * optimisation that returned everything would pass every test above.
   */
  const { catalogue } = await build(NO_TIE, { northwind: 'approved' });
  const dropped = await newFilter(catalogue);
  const rose = await catalogue.list({ q: 'Fixture Thing 3', limit: 10, offset: 0 });
  assert.equal(rose.items.length, 1, 'the fixture lost product 3');
  assert.ok(
    !dropped.includes(rose.items[0].slug),
    `a product whose price only rose is in the drops filter: ${dropped.join(', ')}`,
  );
});

test('an unapproved merchant cannot put a product in the filter', async () => {
  /*
   * The history join filters on relationship = 'approved'. A rewrite that
   * dropped that would reinstate a price nobody is allowed to quote, and the
   * drop would look real because the numbers are real.
   */
  /*
   * An approved merchant has to carry the catalogue — with ONLY an
   * unapproved one there are no eligible products at all and publication is
   * refused, so the test would pass without ever reaching the filter. The
   * approved prices are flat; only the unapproved merchant's fall.
   */
  const { catalogue, db } = await build(
    [
      {
        at: '2026-11-20T12:00:00.000Z',
        prices: { northwind: ['80.00', '80.00', '80.00'], fabrikam: ['90.00', '90.00', '90.00'] },
      },
      {
        at: '2026-11-23T12:00:00.000Z',
        prices: { northwind: ['80.00', '80.00', '80.00'], fabrikam: ['40.00', '40.00', '40.00'] },
      },
    ],
    { northwind: 'approved', fabrikam: 'pending' },
  );
  const unapproved = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM catalog_offer_price_history AS h
         JOIN catalog_merchant_offer AS o ON o.id = h.offer_id
        WHERE o.merchant_id = 'fabrikam'`,
    )
    .first();
  assert.ok(
    Number(unapproved.n) > 0,
    'the unapproved merchant recorded no price history — nothing is being excluded',
  );
  assert.deepEqual(await newFilter(catalogue), [], 'an unapproved price produced a drop');
});
