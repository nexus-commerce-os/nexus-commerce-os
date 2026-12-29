/*
 * THE REWRITE RETURNS THE SAME ROWS, PROVED AGAINST THE OLD SQL ITSELF.
 *
 * `priceDrops()` used two CORRELATED subqueries over the `eff` CTE. Measured
 * on production with `wrangler d1 insights` on 2026-12-29, that statement
 * read 1,242,396 rows in a rolling day over 90 calls — 13,804 per call
 * against an 870-row table, and 52.6% of everything the database read.
 * It is now two window functions over a single pass.
 *
 * A performance rewrite that quietly changes an answer is not a performance
 * rewrite, so this does not test the new query against hand-written
 * expectations — those would encode my belief about what it should return.
 * It runs the ACTUAL OLD SQL, preserved verbatim below, against the same
 * database and demands the two agree row for row.
 *
 * The fixture is built to contain the case the obvious rewrite gets wrong:
 * TWO offers observed at the SAME instant. `ROW_NUMBER() OVER (...) = 1`
 * would keep one and drop the other; the correlated `MAX` kept both, and so
 * does `MAX(...) OVER (PARTITION BY ...)`. The last test asserts the tie is
 * actually present, so this cannot pass by never meeting the case.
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

/* The exact SQL that shipped before this change, fragments expanded. */
const OLD_SQL = `WITH eff AS (
   SELECT po.product_id AS pid,
          h.observed_at AS seen,
          COALESCE(h.sale_price_minor, h.list_price_minor) AS minor,
          h.currency AS cur
     FROM catalog_offer_price_history AS h
     JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
     JOIN catalog_merchant_offer AS ho ON ho.id = h.offer_id
     JOIN catalog_merchant AS hm ON hm.id = ho.merchant_id
    WHERE COALESCE(h.sale_price_minor, h.list_price_minor) IS NOT NULL
      AND hm.relationship = 'approved'
 ),
 latest AS (
   SELECT pid, minor, cur, seen FROM eff AS e
    WHERE e.seen = (SELECT MAX(seen) FROM eff AS x WHERE x.pid = e.pid)
 ),
 peak AS (
   SELECT e.pid, e.minor, MAX(e.seen) AS seen
     FROM eff AS e
    WHERE e.minor = (SELECT MAX(x.minor) FROM eff AS x WHERE x.pid = e.pid)
    GROUP BY e.pid, e.minor
 )
 SELECT p.slug, p.title, p.brand, p.category_slug,
        latest.cur AS currency,
        peak.minor AS previous_minor,
        latest.minor AS current_minor,
        peak.seen AS peak_observed_at,
        latest.seen AS last_observed_at
   FROM catalog_published_product AS p
   JOIN latest ON latest.pid = p.product_id
   JOIN peak ON peak.pid = p.product_id
  WHERE first_generation <= ? AND (last_generation IS NULL OR last_generation >= ?)
    AND peak.minor > latest.minor
  ORDER BY (peak.minor - latest.minor) * 1.0 / peak.minor DESC, p.title
  LIMIT ?`;

const item = (i, over = {}) =>
  product({
    id: `EQ-${i}`,
    title: over.title ?? `Equivalence Item ${i}`,
    brand: 'Northwind Trading',
    price: `${over.price} ${over.currency ?? 'USD'}`,
    salePrice: over.salePrice === undefined ? '' : `${over.salePrice} ${over.currency ?? 'USD'}`,
    gtin: gtin12(String(20000000000 + i)),
    mpn: `EQ-MPN-${i}`,
    availability: 'in stock',
    /*
     * The feed's own export stamp, which `feedExportedAt` derives from the
     * rows. A feed more than 48 hours older than `now` is refused as stale,
     * so each round must carry its own date or nothing imports at all.
     */
    lastUpdated: over.lastUpdated,
    productType: 'Home > Audio',
  });

/*
 * Three observations per product, so a peak, a plateau at the peak and a
 * later fall all exist — plus a SECOND approved merchant carrying the same
 * GTINs, which is what puts two offers under one product.
 */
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
  /*
   * An UNAPPROVED merchant too. The history join filters on
   * relationship = 'approved' and the rewrite must keep doing so, or a
   * price nobody is allowed to quote reappears on the drops page.
   */
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship, destination_url) VALUES ('fabrikam', 'Fabrikam', 'test', 'pending', 'https://fabrikam.invalid/shop')",
    )
    .run();

  const store = new D1OfferStore(db);
  const rounds = [
    { prices: ['50.00', '80.00', '20.00'], at: '2026-11-20T12:00:00.000Z' },
    /* The peak, held across two observations — the plateau. */
    { prices: ['90.00', '80.00', '20.00'], at: '2026-11-21T12:00:00.000Z' },
    { prices: ['90.00', '80.00', '20.00'], at: '2026-11-22T12:00:00.000Z' },
    /* The fall. Product 2 never moves; product 3 rises instead. */
    { prices: ['40.00', '80.00', '35.00'], at: '2026-11-23T12:00:00.000Z' },
  ];
  for (const round of rounds) {
    for (const merchant of ['northwind', 'contoso', 'fabrikam']) {
      const applied = await importFeedArchive(
        zipOf(
          buildFeed(round.prices.map((p, i) => item(i + 1, { price: p, lastUpdated: round.at }))),
        ),
        store,
        { merchantId: merchant, sourceFeed: `test:${merchant}`, now: new Date(round.at) },
      );
      assert.equal(
        applied.applied,
        true,
        `import ${merchant} @ ${round.at} did not apply: ${JSON.stringify(applied)}`,
      );
    }
  }
  const published = await publishCatalogue(db, { now: new Date('2026-11-23T12:30:00.000Z') });
  assert.equal(
    published.rejected,
    null,
    `publication refused: ${JSON.stringify(published.rejected)}`,
  );
  const live = await db
    .prepare('SELECT live_generation AS g FROM catalog_publication_pointer')
    .first();
  return { db, live: Number(live.g) };
}

test('THE FIXTURE CONTAINS THE TIE THE REWRITE MUST SURVIVE', async () => {
  const { db } = await built();
  const ties = await db
    .prepare(
      `SELECT po.product_id AS pid, h.observed_at AS seen, COUNT(*) AS n
         FROM catalog_offer_price_history AS h
         JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
         JOIN catalog_merchant_offer AS ho ON ho.id = h.offer_id
         JOIN catalog_merchant AS hm ON hm.id = ho.merchant_id
        WHERE hm.relationship = 'approved'
        GROUP BY po.product_id, h.observed_at HAVING COUNT(*) > 1`,
    )
    .all();
  assert.ok(
    ties.results.length > 0,
    'no product has two approved observations at the same instant, so this suite ' +
      'never meets the case that separates MAX OVER from ROW_NUMBER — it would ' +
      'pass for a rewrite that is wrong',
  );
});

test('THE REWRITTEN PRICE-DROP QUERY RETURNS EXACTLY WHAT THE OLD ONE DID', async () => {
  const { db, live } = await built();

  const before = await db.prepare(OLD_SQL).bind(live, live, 24).all();
  const after = await new PublicCatalogue(db).priceDrops(24);

  assert.ok(
    before.results.length > 0,
    'the old query found no drops, so there is nothing to compare',
  );

  const normalise = (r) => ({
    slug: String(r.slug),
    currency: String(r.currency),
    previousMinor: Number(r.previous_minor),
    currentMinor: Number(r.current_minor),
    peakObservedAt: String(r.peak_observed_at),
    lastObservedAt: String(r.last_observed_at),
  });
  const shape = (r) => ({
    slug: r.slug,
    currency: r.currency,
    previousMinor: r.previousMinor,
    currentMinor: r.currentMinor,
    peakObservedAt: r.peakObservedAt,
    lastObservedAt: r.lastObservedAt,
  });

  assert.deepEqual(
    after.map(shape),
    before.results.map(normalise),
    'the window-function rewrite disagrees with the correlated-subquery original',
  );
});

test('A PRICE THAT ONLY ROSE IS STILL NOT A DROP', async () => {
  /*
   * Product 3 went 20.00 -> 35.00 and never fell. If the rewrite confused
   * the peak with the latest it would appear here, which is the single most
   * damaging thing a price-comparison site can get wrong.
   */
  const { db } = await built();
  const drops = await new PublicCatalogue(db).priceDrops(24);
  for (const drop of drops) {
    assert.ok(
      drop.previousMinor > drop.currentMinor,
      `${drop.slug} is listed as a drop from ${drop.previousMinor} to ${drop.currentMinor}`,
    );
  }
  assert.ok(
    !drops.some((d) => d.slug.includes('item-3')),
    'the product whose price only rose is being advertised as a fall',
  );
});
