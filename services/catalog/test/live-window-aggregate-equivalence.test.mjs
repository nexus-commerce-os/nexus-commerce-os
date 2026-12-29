/*
 * BOUNDING THE AGGREGATES TO THE LIVE GENERATION RETURNS THE SAME ROWS.
 *
 * ITEM_PRICE_JOIN, AVAILABILITY_JOIN and DROPPED_JOIN each aggregate offers
 * per product. Until this change each one aggregated offers for EVERY product
 * the catalogue has ever published and then discarded almost all of it
 * against a 218-row live window. Measured with `wrangler d1 insights` on
 * production 2026-12-29, the two facet statements carrying ITEM_PRICE_JOIN
 * read 7,302 and 3,448 rows per run — 291,688 rows a day over 60 runs.
 *
 * The restriction is only safe because every statement that uses these joins
 * LEFT JOINs them on product_id and filters the outer table by LIVE_WINDOW
 * unconditionally. This file does not take that on trust: it preserves the
 * OLD, UNBOUNDED join SQL verbatim and requires the shipped code to agree
 * with it, shape by shape.
 *
 * THE NEGATIVE CONTROL IS THE WHOLE POINT. If every product in the fixture
 * were inside the live window the restriction would be a no-op and this file
 * would pass for a rewrite that is wrong. So the fixture publishes TWICE and
 * then rolls the pointer back, which leaves real products with real active
 * offers from real approved merchants OUTSIDE the window — and the first test
 * asserts that the unbounded aggregate really does see more groups than the
 * bounded one. Without that assertion this suite proves nothing.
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

/*
 * The item-price aggregate EXACTLY as it shipped before this change — no
 * live-window restriction. Everything compared below is compared against
 * this, not against my expectations of it.
 */
const OLD_ITEM_PRICE_JOIN = `LEFT JOIN (
      SELECT po.product_id AS product_id,
             MIN(CASE
                   WHEN o.sale_price_minor IS NOT NULL
                    AND o.sale_price_minor < o.list_price_minor
                   THEN o.sale_price_minor
                   ELSE o.list_price_minor
                 END) AS item_minor,
             COUNT(DISTINCT o.currency) AS currencies,
             MIN(o.currency) AS currency
        FROM catalog_product_offer AS po
        JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
        JOIN catalog_merchant AS m ON m.id = o.merchant_id
       WHERE o.state = 'active' AND m.relationship = 'approved'
       GROUP BY po.product_id
    ) AS ip ON ip.product_id = catalog_published_product.product_id`;

const OLD_AVAILABILITY_JOIN = `LEFT JOIN (
      SELECT po.product_id AS product_id,
             SUM(CASE WHEN LOWER(o.availability) = 'in_stock' THEN 1 ELSE 0 END) AS in_stock,
             SUM(CASE WHEN LOWER(o.availability) = 'out_of_stock' THEN 1 ELSE 0 END) AS out_of_stock,
             SUM(CASE WHEN o.availability IS NOT NULL AND o.availability <> '' THEN 1 ELSE 0 END) AS stated
        FROM catalog_product_offer AS po
        JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
        JOIN catalog_merchant AS m ON m.id = o.merchant_id
       WHERE o.state = 'active' AND m.relationship = 'approved'
       GROUP BY po.product_id
    ) AS av ON av.product_id = catalog_published_product.product_id`;

/* The correction joins, unchanged by this work, needed to compose a statement. */
const CATEGORY_OV = `LEFT JOIN catalog_classification_override AS category_ov
     ON category_ov.product_id = catalog_published_product.product_id
    AND category_ov.subject = 'category'
    AND category_ov.review_state <> 'rejected'`;
const BRAND_OV = `LEFT JOIN catalog_classification_override AS brand_ov
     ON brand_ov.product_id = catalog_published_product.product_id
    AND brand_ov.subject = 'brand'
    AND brand_ov.review_state <> 'rejected'`;

const LIVE_WINDOW = 'first_generation <= ? AND (last_generation IS NULL OR last_generation >= ?)';

const item = (i, over = {}) =>
  product({
    id: `LW-${i}`,
    title: over.title ?? `Live Window Item ${i}`,
    brand: 'Northwind Trading',
    price: `${over.price} ${over.currency ?? 'USD'}`,
    salePrice: over.salePrice === undefined ? '' : `${over.salePrice} ${over.currency ?? 'USD'}`,
    gtin: gtin12(String(30000000000 + i)),
    mpn: `LW-MPN-${i}`,
    availability: over.availability ?? 'in stock',
    lastUpdated: over.lastUpdated,
    productType: 'Home > Audio',
  });

/*
 * THREE GENERATIONS, THEN A ROLLBACK TO THE MIDDLE ONE.
 *
 * Two generations were not enough, and finding that out is why the mutation
 * runs below exist. With the pointer at generation 1 every live product has
 * first_generation = 1 and last_generation NULL, so a restriction NARROWED to
 * `last_generation IS NULL AND first_generation = live` selects exactly the
 * same set — and the suite passed for a rewrite that would have emptied the
 * aggregate on production, where products span many generations.
 *
 * So the pointer lands on generation 2, and the window must do real work:
 *
 *   items 1-3, 6   first published in generation 1   → exercises `first <= live`
 *   item 6         dropped in generation 3           → exercises `last >= live`
 *   items 4, 5     first published in generation 3   → OUTSIDE the window,
 *                                                      offers still active
 *
 * Item 2 carries a TIE: two approved merchants quote the same minimum.
 * Item 3 is MULTI-CURRENCY: USD from one merchant, EUR from the other, so it
 * has no comparable price and must be excluded from every price range.
 * Item 1's offers are deactivated after publication, so a live product with
 * NO active approved offer exists and must stay NULL-extended.
 * Fabrikam is approved for nothing and quotes 1.00, which must never surface.
 */
const AT = ['2026-11-18T12:00:00.000Z', '2026-11-20T12:00:00.000Z', '2026-11-22T12:00:00.000Z'];

async function built() {
  const db = createSqliteD1(SCHEMA);
  for (const [id, name] of [
    ['northwind', 'Northwind Trading'],
    ['contoso', 'Contoso Supply'],
  ]) {
    await db
      .prepare(
        "INSERT INTO catalog_merchant (id, name, network, relationship, destination_url) VALUES (?, ?, 'test', 'approved', ?)",
      )
      .bind(id, name, `https://${id}.invalid/shop`)
      .run();
  }
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship, destination_url) VALUES ('fabrikam', 'Fabrikam', 'test', 'pending', 'https://fabrikam.invalid/shop')",
    )
    .run();

  const store = new D1OfferStore(db);

  /*
   * `currency3` stays per-merchant in every round. Re-importing item 3 as USD
   * for both would quietly re-denominate contoso's offer and destroy the
   * multi-currency case — which the negative control now catches rather than
   * letting the suite pass without ever meeting it.
   */
  const feedFor = (ids, at, currency3) =>
    ids.map((i) =>
      item(i, {
        price: { 1: '10.00', 2: '25.00', 3: '30.00', 4: '99.00', 5: '5.00', 6: '45.00' }[i],
        currency: i === 3 ? currency3 : 'USD',
        availability: i === 5 ? 'out of stock' : 'in stock',
        lastUpdated: at,
      }),
    );

  const rounds = [
    { ids: [1, 2, 3, 6], at: AT[0] },
    { ids: [1, 2, 3, 6], at: AT[1] },
    /* generation 3 drops item 6 and introduces items 4 and 5 */
    { ids: [1, 2, 3, 4, 5], at: AT[2] },
  ];

  const generations = [];
  for (const round of rounds) {
    for (const [merchant, currency3] of [
      ['northwind', 'USD'],
      ['contoso', 'EUR'],
    ]) {
      const applied = await importFeedArchive(
        zipOf(buildFeed(feedFor(round.ids, round.at, currency3))),
        store,
        { merchantId: merchant, sourceFeed: `test:${merchant}`, now: new Date(round.at) },
      );
      assert.equal(applied.applied, true, `${merchant} @ ${round.at}: ${JSON.stringify(applied)}`);
    }
    /* Fabrikam quotes item 2 far cheaper, and is approved for nothing. */
    await importFeedArchive(
      zipOf(buildFeed([item(2, { price: '1.00', lastUpdated: round.at })])),
      store,
      { merchantId: 'fabrikam', sourceFeed: 'test:fabrikam', now: new Date(round.at) },
    );
    const published = await publishCatalogue(db, {
      now: new Date(round.at.replace('12:00', '12:30')),
    });
    assert.equal(
      published.rejected,
      null,
      `publication at ${round.at} refused: ${JSON.stringify(published.rejected)}`,
    );
    generations.push(
      Number(
        (await db.prepare('SELECT live_generation AS g FROM catalog_publication_pointer').first())
          .g,
      ),
    );
  }

  /*
   * A live product with NO active approved offer. Deactivating item 1's
   * offers after publication is the honest way to reach the NULL branch of
   * the LEFT JOIN, and it is the state an offer that left the feed leaves
   * behind.
   */
  await db
    .prepare(
      `UPDATE catalog_merchant_offer SET state = 'inactive', inactive_since = '2026-11-22T13:00:00.000Z'
        WHERE id IN (SELECT po.offer_id FROM catalog_product_offer AS po
                       JOIN catalog_published_product AS p ON p.product_id = po.product_id
                      WHERE p.slug LIKE '%item-1%')`,
    )
    .run();

  /*
   * ITEM 6 IS STILL SOLD, THOUGH GENERATION 3 DROPPED IT.
   *
   * Without this the `last_generation >= live` bound is untestable, and a
   * mutation run proved it: changing `>=` to `>` passed every test, because
   * item 6 — the only live product with a CLOSED interval — contributed
   * nothing to the aggregate anyway. Generation 3's import had deactivated
   * its offers along with dropping it, so excluding it excluded nothing.
   *
   * A product can leave a generation for reasons that have nothing to do with
   * its offer: it became ineligible, it was quarantined for review, or its
   * merchant-supplied identity flipped and it was republished under another
   * one. In all three the merchant is still selling the item. That is the
   * condition this bound exists for, and a rolled-back pointer is exactly
   * when it is reached — so the fixture reaches it.
   */
  await db
    .prepare(
      `UPDATE catalog_merchant_offer SET state = 'active', inactive_since = NULL
        WHERE id IN (SELECT po.offer_id FROM catalog_product_offer AS po
                       JOIN catalog_published_product AS p ON p.product_id = po.product_id
                      WHERE p.slug LIKE '%item-6%')`,
    )
    .run();

  /* THE ROLLBACK, to the MIDDLE generation. */
  const live = generations[1];
  await db
    .prepare('UPDATE catalog_publication_pointer SET live_generation = ? WHERE id = 1')
    .bind(live)
    .run();

  return { db, live };
}

const catalogue = (db) => new PublicCatalogue(db, { pinGeneration: true });

test('THE FIXTURE PUTS REAL OFFERS OUTSIDE THE LIVE WINDOW — a negative control', async () => {
  const { db, live } = await built();

  const unbounded = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM (
         SELECT po.product_id FROM catalog_product_offer AS po
           JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
           JOIN catalog_merchant AS m ON m.id = o.merchant_id
          WHERE o.state = 'active' AND m.relationship = 'approved'
          GROUP BY po.product_id)`,
    )
    .first();
  const bounded = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM (
         SELECT po.product_id FROM catalog_product_offer AS po
           JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
           JOIN catalog_merchant AS m ON m.id = o.merchant_id
          WHERE o.state = 'active' AND m.relationship = 'approved'
            AND po.product_id IN (
              SELECT lw.product_id FROM catalog_published_product AS lw
               WHERE lw.first_generation <= ${live}
                 AND (lw.last_generation IS NULL OR lw.last_generation >= ${live}))
          GROUP BY po.product_id)`,
    )
    .first();

  assert.ok(
    Number(unbounded.n) > Number(bounded.n),
    `the unbounded aggregate groups ${unbounded.n} products and the bounded one ` +
      `${bounded.n}. They are equal, so this fixture never meets the case the ` +
      'restriction changes and every other test in this file would pass for a ' +
      'rewrite that is wrong.',
  );

  const withoutPrice = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM catalog_published_product
        WHERE ${LIVE_WINDOW}
          AND product_id NOT IN (
            SELECT po.product_id FROM catalog_product_offer AS po
              JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
              JOIN catalog_merchant AS m ON m.id = o.merchant_id
             WHERE o.state = 'active' AND m.relationship = 'approved')`,
    )
    .bind(live, live)
    .first();
  assert.ok(
    Number(withoutPrice.n) > 0,
    'no live product lacks an active approved offer, so the NULL branch of the ' +
      'LEFT JOIN is never taken and "missing offers" is untested',
  );

  /*
   * THE WINDOW MUST DO REAL WORK, both bounds of it. Without these two the
   * fixture can be satisfied by `last_generation IS NULL AND first_generation
   * = live`, which on production would drop almost every product out of the
   * aggregate — and an earlier version of this suite passed for exactly that
   * mutation. These assertions are what make the comparison mean something.
   */
  const spans = await db
    .prepare(
      `SELECT SUM(CASE WHEN first_generation < ? THEN 1 ELSE 0 END) AS older,
              SUM(CASE WHEN last_generation IS NOT NULL THEN 1 ELSE 0 END) AS closed
         FROM catalog_published_product WHERE ${LIVE_WINDOW}`,
    )
    .bind(live, live, live)
    .first();
  assert.ok(
    Number(spans.older) > 0,
    'no live product was first published in an EARLIER generation, so ' +
      '`first_generation <= live` is never tested as an inequality',
  );
  assert.ok(
    Number(spans.closed) > 0,
    'no live product has a closed generation interval, so ' +
      '`last_generation >= live` is never tested at all',
  );
  /*
   * AND IT MUST BE SELLABLE. A closed-interval product with no active offer
   * contributes nothing to the aggregate, so excluding it wrongly changes no
   * answer — which is how the `>=` to `>` mutation escaped an earlier version
   * of this suite while every test still passed.
   */
  const closedAndSold = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM catalog_published_product AS p
        WHERE ${LIVE_WINDOW} AND p.last_generation IS NOT NULL
          AND EXISTS (SELECT 1 FROM catalog_product_offer AS po
                        JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
                        JOIN catalog_merchant AS m ON m.id = o.merchant_id
                       WHERE po.product_id = p.product_id
                         AND o.state = 'active' AND m.relationship = 'approved')`,
    )
    .bind(live, live)
    .first();
  assert.ok(
    Number(closedAndSold.n) > 0,
    'the live product with a closed generation interval has no active approved ' +
      'offer, so dropping it from the aggregate changes nothing and the ' +
      '`last_generation >= live` bound is still untested',
  );

  const multi = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM (
         SELECT po.product_id FROM catalog_product_offer AS po
           JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
           JOIN catalog_merchant AS m ON m.id = o.merchant_id
          WHERE o.state = 'active' AND m.relationship = 'approved'
          GROUP BY po.product_id HAVING COUNT(DISTINCT o.currency) > 1)`,
    )
    .first();
  assert.ok(
    Number(multi.n) > 0,
    'no product spans two currencies, so the rule that such a product has no ' +
      'comparable price is untested',
  );
});

/*
 * The old count statement, composed per shape. Compared against the SHIPPED
 * list()/facets(), so a disagreement means the restriction changed an answer.
 */
const oldCount = async (db, live, { extra = '', bind = [], joins = [OLD_ITEM_PRICE_JOIN] }) => {
  const row = await db
    .prepare(
      `SELECT COUNT(*) AS n FROM catalog_published_product
         ${CATEGORY_OV}
         ${BRAND_OV}
         ${joins.join('\n         ')}
        WHERE ${LIVE_WINDOW}${extra}`,
    )
    .bind(live, live, ...bind)
    .first();
  return Number(row.n);
};

test('A PRICE FILTER COUNTS WHAT IT ALWAYS COUNTED, boundaries included', async () => {
  const { db, live } = await built();

  /*
   * Boundary cases deliberately land ON a product's price. 2500 is item 2's
   * exact minimum and 3000 is item 3's — and item 3 must be excluded anyway
   * for spanning two currencies, which is the pair of rules most easily
   * broken together.
   */
  const shapes = [
    { name: 'min at an exact price', min: 2500, max: null },
    { name: 'max at an exact price', min: null, max: 2500 },
    { name: 'a band closed on both exact prices', min: 2500, max: 3000 },
    { name: 'a band below everything', min: 1, max: 99 },
    { name: 'a band above everything', min: 1000000, max: 2000000 },
    { name: 'the unapproved price, which must match nothing', min: 100, max: 100 },
  ];

  for (const shape of shapes) {
    const extraParts = ['ip.currencies = 1 AND ip.currency = ?'];
    const bind = ['USD'];
    if (shape.min !== null) {
      extraParts.push('ip.item_minor >= ?');
      bind.push(shape.min);
    }
    if (shape.max !== null) {
      extraParts.push('ip.item_minor <= ?');
      bind.push(shape.max);
    }
    const before = await oldCount(db, live, {
      extra: ` AND ${extraParts.join(' AND ')}`,
      bind,
    });

    const after = await catalogue(db).list({
      priceCurrency: 'USD',
      minItemPriceMinor: shape.min,
      maxItemPriceMinor: shape.max,
      limit: 100,
    });

    assert.equal(
      after.total,
      before,
      `${shape.name}: the bounded aggregate counts ${after.total} where the ` +
        `unbounded original counted ${before}`,
    );
  }
});

test('THE SAME PRODUCTS, NOT JUST THE SAME NUMBER OF THEM', async () => {
  const { db, live } = await built();

  const before = await db
    .prepare(
      `SELECT catalog_published_product.slug AS slug FROM catalog_published_product
         ${CATEGORY_OV}
         ${BRAND_OV}
         ${OLD_ITEM_PRICE_JOIN}
        WHERE ${LIVE_WINDOW}
          AND ip.currencies = 1 AND ip.currency = ? AND ip.item_minor >= ?
        ORDER BY slug`,
    )
    .bind(live, live, 'USD', 1)
    .all();

  const after = await catalogue(db).list({
    priceCurrency: 'USD',
    minItemPriceMinor: 1,
    limit: 100,
    sort: 'title',
  });

  assert.deepEqual(
    after.items.map((i) => i.slug).sort(),
    before.results.map((r) => String(r.slug)).sort(),
    'the bounded aggregate returns a different set of products',
  );
  assert.ok(before.results.length > 0, 'the old query matched nothing, so nothing was compared');
});

test('THE PRICE WINDOWS AND AVAILABILITY COUNTS ARE UNCHANGED', async () => {
  const { db, live } = await built();

  const before = await db
    .prepare(
      `SELECT ip.currency AS currency, MIN(ip.item_minor) AS lo,
              MAX(ip.item_minor) AS hi, COUNT(*) AS n
         FROM catalog_published_product
         ${CATEGORY_OV}
         ${BRAND_OV}
         ${OLD_ITEM_PRICE_JOIN}
        WHERE ${LIVE_WINDOW}
          AND ip.currencies = 1 AND ip.item_minor IS NOT NULL
        GROUP BY ip.currency ORDER BY n DESC, currency`,
    )
    .bind(live, live)
    .all();

  const facets = await catalogue(db).facets({});

  assert.deepEqual(
    facets.price.map((w) => ({
      currency: w.currency,
      lo: w.minMinor,
      hi: w.maxMinor,
      n: w.count,
    })),
    before.results.map((r) => ({
      currency: String(r.currency),
      lo: Number(r.lo),
      hi: Number(r.hi),
      n: Number(r.n),
    })),
    'the bounded aggregate reports a different price window',
  );

  const beforeStock = await oldCount(db, live, {
    joins: [OLD_AVAILABILITY_JOIN],
    /* spelled exactly as AVAILABILITY_WHERE.in_stock, not approximately */
    extra: ' AND COALESCE(av.in_stock, 0) > 0',
  });
  const inStock = facets.availability.find((a) => a.state === 'in_stock');
  assert.equal(
    inStock === undefined ? 0 : inStock.count,
    beforeStock,
    'the bounded availability aggregate counts a different number in stock',
  );
});

/** Captures every statement the catalogue prepares. */
function capturing(db) {
  const seen = [];
  return {
    seen: () => seen,
    db: {
      raw: db.raw,
      prepare(sql) {
        seen.push(sql);
        return db.prepare(sql);
      },
      batch: (...args) => db.batch(...args),
      exec: (...args) => db.exec(...args),
    },
  };
}

test('THE SAVING IS STILL THERE — every per-product aggregate names the window', async () => {
  /*
   * WHY A STRUCTURAL TEST AND NOT ONLY A BEHAVIOURAL ONE.
   *
   * The four tests above compare answers, and a restriction that is WIDENED —
   * or removed entirely — gives the same answers by construction. Mutation
   * runs confirmed that: narrowing the window wrongly failed three of them,
   * while replacing the subquery with "every product ever published" passed
   * all four. That mutation is not a wrong answer, it is the 291,688 rows a
   * day coming back, and no comparison of results can see it.
   *
   * So this asserts the shape instead: any statement that opens a
   * per-product aggregate over catalog_merchant_offer must bound it by the
   * live window. It is deliberately not a match on the exact SQL text — it
   * asks whether the restriction is present in each aggregate, not how it is
   * spelled.
   */
  const { db, live } = await built();
  const cap = capturing(db);
  const cat = new PublicCatalogue(cap.db, { pinGeneration: true });

  await cat.list({ priceCurrency: 'USD', minItemPriceMinor: 1, limit: 10 });
  await cat.facets({});

  const aggregates = cap
    .seen()
    .filter(
      (sql) => sql.includes('FROM catalog_product_offer') && sql.includes('GROUP BY po.product_id'),
    );

  assert.ok(
    aggregates.length > 0,
    'no statement opened a per-product offer aggregate, so this test looked at nothing',
  );

  /*
   * TWO WAYS TO BE BOUNDED, and the first version of this test knew only one.
   * It flagged `lowestItemPrices()`, which aggregates offers for THE PRODUCTS
   * ON THIS PAGE and binds their ids explicitly — bounded by the page rather
   * than by the generation, which is correct and is why that method exists.
   * The invariant is not "names the window", it is "is bounded at all".
   */
  const windowed = [];
  for (const sql of aggregates) {
    const byWindow = sql.includes('catalog_published_product AS lw');
    const byIdList = /po\.product_id IN \(\s*\?/.test(sql);
    assert.ok(
      byWindow || byIdList,
      'a per-product offer aggregate is bounded by nothing, so it reads offers ' +
        'for every product the catalogue has ever published:\n' +
        sql.slice(0, 400),
    );
    if (byWindow) windowed.push(sql);
  }

  assert.ok(
    windowed.length > 0,
    'no aggregate was bounded by the live window, so the restriction this ' +
      'change adds is not reaching the database at all',
  );

  /*
   * And the window it names is the one this instance is serving, not some
   * other generation. A literal is only safe while it is the RIGHT literal.
   */
  for (const sql of windowed) {
    assert.ok(
      sql.includes(`lw.first_generation <= ${live}`),
      `an aggregate bounds itself by a generation other than the live one (${live})`,
    );
  }
});
