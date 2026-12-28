/*
 * FILTERING THE CATALOGUE.
 *
 * A filter is a claim about what is NOT in the result, so most of these
 * tests are about what a narrowed listing must refuse to say: that a price
 * bound means something without a currency, that a product nobody described
 * is in stock, that a count beside page 1 may describe a different set than
 * page 5 does, or that the brand on the published row is the maker's.
 *
 * That last one is the reason this exists. On the live catalogue the
 * published `brand` column reads "Soundcore" for all 217 rows because the
 * feed's brand field carries the advertiser, so the old `?brand=` filter
 * returned the entire catalogue — doorbells and projectors included.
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
const MERCHANT = 'northwind';
const OTHER = 'contoso';

const row = (i, over = {}) =>
  product({
    id: `NW-${i}`,
    title: over.title ?? `Northwind Item ${i}`,
    brand: over.brand ?? 'Northwind Trading',
    price: `${over.price ?? '19.99'} ${over.currency ?? 'USD'}`,
    salePrice: over.salePrice === undefined ? '' : `${over.salePrice} ${over.currency ?? 'USD'}`,
    gtin: gtin12(String(10000000000 + i)),
    mpn: `NW-MPN-${i}`,
    availability: over.availability ?? 'in stock',
    lastUpdated: over.lastUpdated ?? '2026-11-26T11:31:41.000Z',
    productType: over.productType ?? 'Home > Drinkware',
  });

/**
 * A published catalogue plus the classification decisions.
 *
 * `decide` maps a one-based index (by slug order) to { brand, category }.
 * An index left out gets no decision, which is the undecided case and must
 * stay out of every brand facet rather than being attributed to anybody.
 */
async function world(rows, decide = {}, { second = null, alsoFrom = null } = {}) {
  const db = createSqliteD1(SCHEMA);
  for (const [id, name] of [
    [MERCHANT, 'Northwind Trading'],
    [OTHER, 'Contoso Supply'],
  ]) {
    await db
      .prepare(
        "INSERT INTO catalog_merchant (id, name, network, relationship, destination_url) VALUES (?, ?, 'test', 'approved', ?)",
      )
      .bind(id, name, `https://${id}.invalid/shop`)
      .run();
  }

  const store = new D1OfferStore(db);
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), store, {
    merchantId: MERCHANT,
    sourceFeed: 'test:feed',
    now: new Date('2026-11-26T12:00:00.000Z'),
  });
  assert.equal(imported.applied, true, `import did not apply: ${JSON.stringify(imported.run)}`);

  /* A SECOND APPROVED MERCHANT selling the same GTIN, so one product ends
   * up with two offers — the only way a product's own offers can disagree
   * about currency, and the case ip.currencies = 1 exists to exclude. */
  if (alsoFrom !== null) {
    const other = await importFeedArchive(zipOf(buildFeed(alsoFrom)), store, {
      merchantId: OTHER,
      sourceFeed: 'test:other',
      now: new Date('2026-11-26T12:01:00.000Z'),
    });
    assert.equal(other.applied, true, "the other merchant's import did not apply");
  }

  /* A second import at different prices, so price HISTORY exists and a drop
   * can be observed the way production observes one. */
  if (second !== null) {
    const again = await importFeedArchive(zipOf(buildFeed(second)), store, {
      merchantId: MERCHANT,
      sourceFeed: 'test:feed',
      now: new Date('2026-11-27T12:00:00.000Z'),
    });
    assert.equal(again.applied, true, 'the second import did not apply');
  }

  const published = await publishCatalogue(db, { now: new Date('2026-11-27T12:05:00.000Z') });
  assert.equal(
    published.rejected,
    null,
    `publication refused: ${JSON.stringify(published.rejected)}`,
  );

  const live = await db
    .prepare('SELECT product_id FROM catalog_published_product ORDER BY product_id')
    .all();
  const ids = live.results.map((r) => String(r.product_id));
  for (const [index, decision] of Object.entries(decide)) {
    const productId = ids[Number(index) - 1];
    assert.ok(productId, `fixture asked for product ${index}, which does not exist`);
    for (const [subject, value] of [
      ['brand', decision.brand],
      ['category', decision.category],
    ]) {
      if (value === undefined) continue;
      await db
        .prepare(
          `INSERT INTO catalog_classification_override
             (id, subject, product_id, source_value, normalised_value, basis, evidence,
              rules_version, reason_code, review_state, decided_by, decided_at)
           VALUES (?, ?, ?, NULL, ?, 'rule', 'synthetic fixture', 'test-v1', 'fixture',
                   'automatic', 'automatic', '2026-11-27T12:06:00.000Z')`,
        )
        .bind(`${subject}-${productId}`, subject, productId, value)
        .run();
    }
  }
  return { db, catalogue: new PublicCatalogue(db), ids };
}

/* ───────────────────────── brand ───────────────────────── */

test('THE BRAND FILTER USES THE RESOLVED BRAND, not the advertiser on the row', async () => {
  /*
   * Every fixture row carries brand "Northwind Trading" in the feed, exactly
   * as every live row carries "Soundcore". The decisions say otherwise.
   */
  const { catalogue } = await world([row(1), row(2), row(3)], {
    1: { brand: 'Contoso' },
    2: { brand: 'Fabrikam' },
    3: { brand: 'Contoso' },
  });

  const all = await catalogue.list();
  assert.equal(all.total, 3);

  const contoso = await catalogue.list({ brand: 'Contoso' });
  assert.equal(contoso.total, 2, 'the decision, not the feed field');

  const advertiser = await catalogue.list({ brand: 'Northwind Trading' });
  assert.equal(
    advertiser.total,
    0,
    'the advertiser name must match NOTHING — it is on every row and filters nothing',
  );
});

test('the brand filter is case-insensitive, so existing links keep working', async () => {
  const { catalogue } = await world([row(1)], { 1: { brand: 'Contoso' } });
  assert.equal((await catalogue.list({ brand: 'contoso' })).total, 1);
  assert.equal((await catalogue.list({ brand: 'CONTOSO' })).total, 1);
});

test('A PRODUCT WITH NO BRAND DECISION MATCHES NO BRAND, and is not invented into one', async () => {
  const { catalogue } = await world([row(1), row(2)], { 1: { brand: 'Contoso' } });
  assert.equal((await catalogue.list({ brand: 'Contoso' })).total, 1);
  assert.equal((await catalogue.list()).total, 2, 'but it is still in the catalogue');

  const facets = await catalogue.facets();
  assert.equal(facets.brandUndecided, 1, 'and it is counted as undecided, not hidden');
  assert.deepEqual(
    facets.brands.map((b) => b.brand),
    ['Contoso'],
    'no facet claims the undecided product',
  );
});

/* ───────────────────────── price ───────────────────────── */

test('A PRICE BOUND WITHOUT A CURRENCY IS NOT APPLIED AT ALL', async () => {
  /*
   * Not clamped, not defaulted to the commonest unit — ignored. "Under 50"
   * means nothing until it says under 50 of what, and a filter that silently
   * picks a currency has answered a question the visitor did not ask.
   */
  const { catalogue } = await world([row(1, { price: '10.00' }), row(2, { price: '90.00' })]);
  const unbounded = await catalogue.list({ maxItemPriceMinor: 5000 });
  assert.equal(unbounded.total, 2, 'no currency, so no filter');

  const bounded = await catalogue.list({ maxItemPriceMinor: 5000, priceCurrency: 'USD' });
  assert.equal(bounded.total, 1, 'with a currency it filters');
});

test('the price window is inclusive at both ends and uses the SALE price when lower', async () => {
  const { catalogue } = await world([
    row(1, { price: '10.00' }),
    row(2, { price: '50.00' }),
    row(3, { price: '90.00' }),
    row(4, { price: '99.00', salePrice: '20.00' }),
  ]);
  const inRange = await catalogue.list({
    minItemPriceMinor: 1000,
    maxItemPriceMinor: 5000,
    priceCurrency: 'USD',
  });
  assert.equal(inRange.total, 3, '10.00, 50.00 and the 20.00 sale price — both ends included');
});

test('A PRODUCT PRICED IN ANOTHER CURRENCY IS NOT IN A USD RANGE', async () => {
  const { catalogue } = await world([
    row(1, { price: '10.00', currency: 'USD' }),
    row(2, { price: '10.00', currency: 'EUR' }),
  ]);
  const usd = await catalogue.list({
    minItemPriceMinor: 0,
    maxItemPriceMinor: 100000,
    priceCurrency: 'USD',
  });
  assert.equal(usd.total, 1, 'EUR 10.00 is not USD 10.00, and no rate exists here to say');
});

test('THE ADVERTISER NAME MATCHES NOTHING — even where no decision was recorded', async () => {
  /*
   * CAUGHT BY MUTATION, not by thought. The first brand tests gave every
   * fixture product a decision, so replacing the filter with
   * COALESCE(decision, published.brand) changed no result and every test
   * stayed green — while on the live catalogue that fallback would file all
   * 28 undecided products under "Soundcore".
   *
   * The undecided product is the one that proves it: with a fallback it
   * answers to the advertiser's name, and it must not.
   */
  const { catalogue } = await world([row(1), row(2)], { 1: { brand: 'Contoso' } });
  const byAdvertiser = await catalogue.list({ brand: 'Northwind Trading' });
  assert.equal(
    byAdvertiser.total,
    0,
    'a product with no brand decision must not be attributed to the advertiser',
  );
  assert.equal((await catalogue.list({ brand: 'Contoso' })).total, 1);
  assert.equal((await catalogue.list()).total, 2, 'and both are still published');
});

test('A PRODUCT WHOSE OWN OFFERS DISAGREE ABOUT CURRENCY IS IN NO RANGE', async () => {
  /*
   * ALSO CAUGHT BY MUTATION. Dropping `ip.currencies = 1` changed nothing
   * while every fixture product had a single offer — the guard is about one
   * product with two, where MIN() would compare USD against EUR and return
   * whichever number is smaller as though it were a price.
   *
   * Two approved merchants, one GTIN, two currencies — and the SECOND
   * currency sorts AFTER the queried one on purpose. `ip.currency` is
   * MIN(currency) across the product's offers, so with USD and EUR the
   * minimum is EUR and `ip.currency = 'USD'` excludes the row by accident,
   * with or without the guard. The mutation survived on exactly that
   * coincidence. ZAR sorts after USD, so the minimum IS USD and only
   * `ip.currencies = 1` keeps the product out.
   */
  const shared = row(1, { price: '10.00', currency: 'USD' });
  const { catalogue } = await world(
    [shared, row(2, { price: '30.00', currency: 'USD' })],
    {},
    { alsoFrom: [{ ...shared, id: 'CT-1', price: '95.00 ZAR' }] },
  );

  const detail = await catalogue.list();
  assert.equal(detail.total, 2, 'the shared GTIN is ONE product, not two');

  const ranged = await catalogue.list({
    minItemPriceMinor: 0,
    maxItemPriceMinor: 100000,
    priceCurrency: 'USD',
  });
  assert.equal(
    ranged.total,
    1,
    'the two-currency product has no comparable price, so no range contains it',
  );
  assert.equal(ranged.items[0].title, 'Northwind Item 2');

  const facets = await catalogue.facets();
  assert.ok(
    facets.price.every((window) => window.count === 1),
    'and it is counted in no currency window either',
  );
});

/* ───────────────────────── availability ───────────────────────── */

test('UNKNOWN AVAILABILITY IS NOT IN STOCK', async () => {
  /*
   * THE FIRST VERSION OF THIS TEST NEVER MADE AN UNKNOWN PRODUCT.
   *
   * It imported one in-stock and one out-of-stock row, asserted 1 and 1, and
   * passed — while testing nothing about the word in its own title. A feed
   * row with a blank availability cannot produce the state: the importer
   * QUARANTINES it, measured, so it never becomes an offer at all.
   *
   * Unknown arises the other way round — a product stays published while its
   * last offer goes inactive, or its merchant's approval lapses, between one
   * generation and the next. That is the state built here, because it is the
   * state that actually happens, and the point is that such a product must
   * not be swept into "in stock" by a filter that only knows two answers.
   */
  const { db, catalogue, ids } = await world([
    row(1, { availability: 'in stock' }),
    row(2, { availability: 'out of stock' }),
    row(3, { availability: 'in stock' }),
  ]);

  const offer = await db
    .prepare(
      `SELECT o.id AS id FROM catalog_merchant_offer AS o
         JOIN catalog_product_offer AS po ON po.offer_id = o.id
        WHERE po.product_id = ?`,
    )
    .bind(ids[2])
    .first();
  assert.ok(offer, 'the fixture must have an offer to deactivate');
  await db
    .prepare(
      `UPDATE catalog_merchant_offer
          SET state = 'inactive', inactive_since = '2026-11-27T12:10:00.000Z'
        WHERE id = ?`,
    )
    .bind(String(offer.id))
    .run();

  const inStock = await catalogue.list({ availability: 'in_stock' });
  const outOfStock = await catalogue.list({ availability: 'out_of_stock' });
  const unknown = await catalogue.list({ availability: 'unknown' });

  assert.equal(inStock.total, 1, 'the deactivated product is NOT in stock');
  assert.equal(outOfStock.total, 1);
  assert.equal(unknown.total, 1, 'it is unknown, which is a different answer');
  assert.equal(
    inStock.total + outOfStock.total + unknown.total,
    3,
    'the three states partition the catalogue — no product is in two, none in none',
  );

  const facets = await catalogue.facets();
  assert.equal(
    facets.availability.reduce((sum, a) => sum + a.count, 0),
    3,
    'and the sidebar counts add up to the catalogue, not to more than it',
  );
});

test('THE AVAILABILITY FACET COVERS THREE STATES AND THE CATALOGUE HAS FOUR', async () => {
  /*
   * THE BUCKET NOBODY COUNTS, PINNED DOWN BEFORE IT MOVES.
   *
   * The three availability predicates are mutually exclusive but they are
   * NOT exhaustive. `in_stock` wants in_stock > 0, `out_of_stock` wants
   * in_stock = 0 AND out_of_stock > 0, and `unknown` wants stated = 0 — so a
   * product whose offers all say `preorder` (a value the importer accepts;
   * see AVAILABILITY in catalog-guard) has stated = 1 with both counters at
   * zero and satisfies none of the three.
   *
   * That row has never been counted in any availability facet. This test
   * does not argue it should be: it fixes the behaviour in place, because
   * the facet was rewritten from three serial COUNT(*)s into one grouped
   * CASE, and a CASE without an ELSE whose group is dropped would quietly
   * have changed which bucket this row lands in. The number to watch is the
   * one at the bottom: the states sum to LESS than the catalogue, on
   * purpose, and the sum must never exceed it.
   */
  const { db, catalogue } = await world([
    row(1, { availability: 'in stock' }),
    row(2, { availability: 'out of stock' }),
    row(3, { availability: 'in stock' }),
    row(4, { availability: 'in stock' }),
    row(5, { availability: 'preorder' }),
  ]);

  /* Two UNKNOWNs, so that ordering by state and ordering by count differ and
   * the order assertion below is actually testing something. Unknown is made
   * the way production makes it — a published product whose last offer goes
   * inactive — and by TITLE, not by position in the id list. */
  for (const title of ['Northwind Item 3', 'Northwind Item 4']) {
    const deactivated = await db
      .prepare(
        `UPDATE catalog_merchant_offer
            SET state = 'inactive', inactive_since = '2026-11-27T12:10:00.000Z'
          WHERE title = ?`,
      )
      .bind(title)
      .run();
    assert.equal(deactivated.meta.changes, 1, `${title} must have had exactly one offer`);
  }

  /*
   * THE PRECONDITION, ASSERTED. If the importer had quarantined the
   * preorder row, or normalised it to something the three states do cover,
   * every assertion below would pass while testing nothing at all.
   */
  const fourth = await db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN LOWER(o.availability) = 'in_stock' THEN 1 ELSE 0 END), 0) AS in_stock,
              COALESCE(SUM(CASE WHEN LOWER(o.availability) = 'out_of_stock' THEN 1 ELSE 0 END), 0) AS out_of_stock,
              COALESCE(SUM(CASE WHEN o.availability IS NOT NULL AND o.availability <> '' THEN 1 ELSE 0 END), 0) AS stated
         FROM catalog_merchant_offer AS o
        WHERE o.title = 'Northwind Item 5' AND o.state = 'active'`,
    )
    .first();
  assert.deepEqual(
    {
      in_stock: Number(fourth.in_stock),
      out_of_stock: Number(fourth.out_of_stock),
      stated: Number(fourth.stated),
    },
    { in_stock: 0, out_of_stock: 0, stated: 1 },
    'the preorder row must really be in the uncovered state, or this test proves nothing',
  );

  const facets = await catalogue.facets();

  assert.equal(facets.total, 5, 'all five products are published');
  assert.deepEqual(
    facets.availability,
    [
      { state: 'in_stock', count: 1 },
      { state: 'out_of_stock', count: 1 },
      { state: 'unknown', count: 2 },
    ],
    'three states, in STATE order — not reordered by size the way brands are',
  );
  assert.equal(
    facets.availability.reduce((sum, a) => sum + a.count, 0),
    4,
    'the preorder product is in NO state: the facet sums to 4 over a catalogue of 5',
  );

  /* And the filter agrees with the facet, state by state — a tally that
   * disagreed with the listing it describes is the bug this facet exists to
   * avoid. The preorder row is reachable from no availability filter. */
  for (const [state, expected] of [
    ['in_stock', 1],
    ['out_of_stock', 1],
    ['unknown', 2],
  ]) {
    const listed = await catalogue.list({ availability: state });
    assert.equal(listed.total, expected, `the ${state} listing must match the ${state} facet`);
  }
});

test('AN AVAILABILITY WE DO NOT MODEL MATCHES NOTHING, rather than everything', async () => {
  const { catalogue } = await world([row(1), row(2)]);
  const nonsense = await catalogue.list({ availability: 'maybe' });
  assert.equal(nonsense.total, 0, 'an unanswerable question is not answered with the catalogue');
});

/* ───────────────────────── combination and counting ───────────────────────── */

test('FILTERS COMBINE, and the total describes the FILTERED set, not the catalogue', async () => {
  const { catalogue } = await world(
    [
      row(1, { price: '10.00' }),
      row(2, { price: '10.00' }),
      row(3, { price: '90.00' }),
      row(4, { price: '90.00' }),
    ],
    {
      1: { brand: 'Contoso' },
      2: { brand: 'Fabrikam' },
      3: { brand: 'Contoso' },
      4: { brand: 'Contoso' },
    },
  );
  const both = await catalogue.list({
    brand: 'Contoso',
    maxItemPriceMinor: 5000,
    priceCurrency: 'USD',
  });
  assert.equal(both.total, 1, 'Contoso AND under 50.00 — the predicates are ANDed');
  assert.equal(both.items.length, 1);
});

test('THE COUNT AND THE PAGE DESCRIBE THE SAME SET — checked past the page edge', async () => {
  /*
   * The count and the rows are two statements. If their joins or predicates
   * ever drift, the pager says "5 results" and page 2 is empty — a bug a
   * visitor finds only after clicking.
   */
  const rows = Array.from({ length: 7 }, (_, i) => row(i + 1, { price: '10.00' }));
  const decide = Object.fromEntries(
    Array.from({ length: 7 }, (_, i) => [i + 1, { brand: i < 5 ? 'Contoso' : 'Fabrikam' }]),
  );
  const { catalogue } = await world(rows, decide);

  const query = { brand: 'Contoso', maxItemPriceMinor: 5000, priceCurrency: 'USD' };
  const first = await catalogue.list({ ...query, limit: 2, offset: 0 });
  assert.equal(first.total, 5);
  assert.equal(first.items.length, 2);

  let seen = 0;
  for (let offset = 0; offset < first.total; offset += 2) {
    const page = await catalogue.list({ ...query, limit: 2, offset });
    seen += page.items.length;
  }
  assert.equal(seen, first.total, 'walking the pages yields exactly what the count promised');
});

test('a search that normalises to nothing filters everything out, facets included', async () => {
  const { catalogue } = await world([row(1), row(2)]);
  const page = await catalogue.list({ q: '%' });
  assert.equal(page.total, 0, 'a query with no searchable content matches nothing');
  const facets = await catalogue.facets({ q: '%' });
  assert.equal(facets.total, 0, 'and the sidebar beside it must not report an unfiltered count');
});

/* ───────────────────────── facets ───────────────────────── */

test('A FACET TALLY IGNORES ITS OWN FILTER, so the other options are not dead ends', async () => {
  const { catalogue } = await world([row(1), row(2), row(3)], {
    1: { brand: 'Contoso' },
    2: { brand: 'Fabrikam' },
    3: { brand: 'Fabrikam' },
  });
  const facets = await catalogue.facets({ brand: 'Contoso' });
  const byBrand = Object.fromEntries(facets.brands.map((b) => [b.brand, b.count]));
  assert.equal(byBrand.Contoso, 1);
  assert.equal(byBrand.Fabrikam, 2, 'still offered, with its real count, while Contoso is active');
  assert.equal(facets.total, 1, 'but the TOTAL obeys every filter, because it describes the page');
});

test('a facet tally DOES obey the other filters', async () => {
  const { catalogue } = await world(
    [row(1, { price: '10.00' }), row(2, { price: '90.00' }), row(3, { price: '90.00' })],
    { 1: { brand: 'Contoso' }, 2: { brand: 'Fabrikam' }, 3: { brand: 'Fabrikam' } },
  );
  const facets = await catalogue.facets({ maxItemPriceMinor: 5000, priceCurrency: 'USD' });
  assert.deepEqual(
    facets.brands.map((b) => `${b.brand}:${b.count}`),
    ['Contoso:1'],
    'Fabrikam has nothing under 50.00, so it is not offered as if it had',
  );
});

test('THE PRICE WINDOW IS REPORTED PER CURRENCY, never as one range across them', async () => {
  const { catalogue } = await world([
    row(1, { price: '10.00', currency: 'USD' }),
    row(2, { price: '90.00', currency: 'USD' }),
    row(3, { price: '55.00', currency: 'EUR' }),
  ]);
  const facets = await catalogue.facets();
  const byCurrency = Object.fromEntries(facets.price.map((p) => [p.currency, p]));
  assert.equal(facets.price.length, 2, 'two currencies, two windows');
  assert.equal(byCurrency.USD.minMinor, 1000);
  assert.equal(byCurrency.USD.maxMinor, 9000);
  assert.equal(byCurrency.EUR.minMinor, 5500);
  assert.equal(byCurrency.EUR.maxMinor, 5500);
});

test('AN UNPUBLISHED CATALOGUE HAS EMPTY FACETS, and does not throw', async () => {
  const db = createSqliteD1(SCHEMA);
  const facets = await new PublicCatalogue(db).facets();
  assert.equal(facets.total, 0);
  assert.deepEqual(facets.brands, []);
  assert.deepEqual(facets.price, []);
});

/* ───────────────────────── price drops ───────────────────────── */

test('THE DROP FILTER AGREES WITH THE DROP PAGE — one rule, not two', async () => {
  const { catalogue } = await world(
    [row(1, { price: '90.00' }), row(2, { price: '50.00' })],
    {},
    { second: [row(1, { price: '40.00' }), row(2, { price: '50.00' })] },
  );

  const drops = await catalogue.priceDrops();
  assert.equal(drops.length, 1, 'one price was watched falling');

  const filtered = await catalogue.list({ onlyDrops: true });
  assert.equal(filtered.total, 1, 'and the filter finds exactly that one');
  assert.equal(
    filtered.items[0].slug,
    drops[0].slug,
    'the same product, because it is the same rule',
  );

  const facets = await catalogue.facets();
  assert.equal(facets.drops, 1, 'and the sidebar count agrees with both');
});

test('A PRODUCT WITH TWO OFFERS IS COUNTED ONCE IN EVERY FACET TALLY', async () => {
  /*
   * Production has 253 offers for 226 products, so some products carry more
   * than one. Several facet tallies are `COUNT(*)` rather than
   * `COUNT(DISTINCT product_id)`, which is only correct because every join
   * in FILTER_JOINS yields at most one row per product: the override joins
   * are unique on (subject, product_id), and `ip`, `av` and `dr` are derived
   * tables grouped by product_id.
   *
   * That invariant holds today and is invisible. The moment somebody adds a
   * direct join to `catalog_product_offer` to reach a column, every facet
   * count silently starts double-counting multi-offer products — the sidebar
   * would claim more products in a brand than the catalogue holds, and the
   * total beside it would disagree with the page.
   *
   * Both merchants price in the SAME currency here. The existing
   * shared-GTIN test uses two currencies on purpose, which excludes the
   * product via `ip.currencies = 1` — that would make this pass without
   * testing anything.
   */
  const shared = row(1, { price: '10.00', currency: 'USD' });
  const { catalogue } = await world(
    [shared, row(2, { price: '30.00', currency: 'USD' })],
    {},
    { alsoFrom: [{ ...shared, id: 'CT-1', price: '12.00 USD' }] },
  );

  const listed = await catalogue.list();
  assert.equal(listed.total, 2, 'precondition: the shared GTIN is one product');

  const facets = await catalogue.facets();
  assert.equal(facets.total, 2, `a two-offer product was counted twice: total ${facets.total}`);

  const brandTotal = facets.brands.reduce((sum, b) => sum + b.count, 0) + facets.brandUndecided;
  assert.equal(
    brandTotal,
    2,
    `the brand tallies sum to ${brandTotal}, not the 2 products there are`,
  );

  const categoryTotal =
    facets.categories.reduce((sum, c) => sum + c.count, 0) + facets.categoryless;
  assert.equal(
    categoryTotal,
    2,
    `the category tallies sum to ${categoryTotal}, not the 2 products there are`,
  );

  /*
   * And the priced window must see one product per currency, not one per
   * offer, or the "N products" note beside the price filter overstates.
   */
  const usd = facets.price.find((window) => window.currency === 'USD');
  assert.notEqual(usd, undefined, 'precondition: there is a USD price window');
  assert.equal(usd.count, 2, `the USD window counts ${usd.count} products, not 2`);
});
