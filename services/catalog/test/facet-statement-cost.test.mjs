/*
 * THE FACET PANEL'S COST, PINNED AS A NUMBER.
 *
 * facets() answers eight questions about one filtered set, and it used to ask
 * the database ten times to do it: a total, two groupings, a drops count, a
 * price range, and THREE separate COUNT(*) statements for the three
 * availability states. The comment above that loop said "three cheap counts
 * over an already-joined table, not three scans of the catalogue" — but three
 * statements are three scans, each dragging the whole join stack behind it:
 * two LEFT JOINs onto the 1,024-row override table, the item-price subquery
 * over the offers, and the availability subquery.
 *
 * Measured on production with wrangler d1 insights on 2026-12-31: the facet
 * COUNT(*) family read about 524,000 rows in a rolling day, at 3,454 to 3,461
 * rows per run against a 236-row published table.
 *
 * A cost claim nobody checks goes stale the first time someone adds a facet,
 * so this file COUNTS THE STATEMENTS rather than describing them, and
 * separately proves the collapsed statement returns what the three returned.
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
const AT = '2026-11-20T12:00:00.000Z';

/*
 * Twelve products across the three availability states the panel reports:
 * said in stock, said out of stock, and said nothing — which is UNKNOWN, and
 * unknown is never in stock.
 */
const STATES = ['in stock', 'out of stock'];

async function built() {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      'INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)' +
        " VALUES ('northwind', 'Northwind', 'test', 'approved', 'https://northwind.invalid/shop')",
    )
    .run();
  const rows = Array.from({ length: 12 }, (_unused, n) =>
    product({
      id: `SKU-${n}`,
      title: `Fixture Thing ${n}`,
      brand: n % 2 === 0 ? 'Northwind' : 'Contoso',
      price: `${10 + n}.00 USD`,
      salePrice: '',
      gtin: gtin12(String(50000000000 + n)),
      mpn: `MPN-${n}`,
      availability: STATES[n % STATES.length],
      lastUpdated: AT,
      productType: `Home > ${n % 2 === 0 ? 'Audio' : 'Charging'}`,
    }),
  );
  await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:northwind',
    now: new Date(AT),
  });
  const published = await publishCatalogue(db, { now: new Date('2026-11-20T12:30:00.000Z') });
  assert.equal(
    published.rejected,
    null,
    `publication refused: ${JSON.stringify(published.rejected)}`,
  );

  /*
   * UNKNOWN IS MADE THE WAY PRODUCTION MAKES IT: after publication.
   *
   * An offer with no availability is not eligible, so a feed cannot publish
   * an unknown product — the first version of this fixture tried, and four of
   * its twelve products simply never appeared. The state arises when a
   * published row OUTLIVES what its offer said, which is the same reason the
   * published table is read live rather than trusted as a snapshot.
   */
  const cleared = await db
    .prepare(
      `UPDATE catalog_merchant_offer SET availability = NULL
        WHERE id IN (SELECT id FROM catalog_merchant_offer ORDER BY id LIMIT 4)`,
    )
    .run();
  assert.equal(Number(cleared.meta.changes), 4, 'no offer lost its availability');
  return db;
}

/** Records every statement facets() prepares, without changing any of them. */
function spied(db) {
  const statements = [];
  const real = db.prepare.bind(db);
  return {
    statements,
    db: { ...db, prepare: (sql) => (statements.push(sql), real(sql)) },
  };
}

const QUERY = { limit: 48, offset: 0 };

test('the fixture really does hold all three availability states', async () => {
  /*
   * THE PRECONDITION. With products in only one state, a collapse from three
   * statements to one would return the right answer for the wrong reason and
   * every assertion below would pass without trying.
   */
  const facets = await new PublicCatalogue(await built()).facets(QUERY);
  assert.deepEqual(
    facets.availability.map((row) => row.state).sort(),
    ['in_stock', 'out_of_stock', 'unknown'],
    `the fixture produced ${JSON.stringify(facets.availability)}`,
  );
  for (const row of facets.availability) assert.ok(row.count > 0, `${row.state} counted 0`);
});

test('the whole panel costs one statement per question, and availability is one', async () => {
  const { db, statements } = spied(await built());
  await new PublicCatalogue(db).facets(QUERY);

  /*
   * The availability statement is the one carrying the state predicates.
   * Counting by shape rather than by position means reordering the panel
   * cannot make this pass by accident.
   */
  const availability = statements.filter((sql) => sql.includes('av.in_stock'));
  assert.equal(
    availability.length,
    1,
    `availability asked the database ${availability.length} times:\n${availability
      .map((sql) => sql.replace(/\s+/g, ' ').slice(0, 120))
      .join('\n')}`,
  );

  /*
   * And the total, which is the number that regresses when somebody adds a
   * facet without thinking about the fan-out. One live-generation lookup plus
   * eight questions: total, brands, categories, drops, availability, price.
   */
  assert.equal(
    statements.length,
    7,
    `facets() issued ${statements.length} statements:\n${statements
      .map((sql) => sql.replace(/\s+/g, ' ').slice(0, 90))
      .join('\n')}`,
  );
});

test('the collapsed statement counts exactly what three statements counted', async () => {
  /*
   * The OLD approach, run verbatim against the same database: one COUNT(*)
   * per state over the same joins and the same WHERE clause. If the
   * conditional SUMs ever disagree with it, this fails rather than the panel
   * quietly reporting a different catalogue.
   */
  const db = await built();
  const facets = await new PublicCatalogue(db).facets(QUERY);

  const JOINS = `LEFT JOIN (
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
  const WHERE = {
    in_stock: 'COALESCE(av.in_stock, 0) > 0',
    out_of_stock: 'COALESCE(av.in_stock, 0) = 0 AND COALESCE(av.out_of_stock, 0) > 0',
    unknown: 'COALESCE(av.stated, 0) = 0',
  };
  const live = Number(
    (await db.prepare('SELECT live_generation AS g FROM catalog_publication_pointer').first()).g,
  );
  for (const [state, predicate] of Object.entries(WHERE)) {
    const row = await db
      .prepare(
        `SELECT COUNT(*) AS n FROM catalog_published_product ${JOINS}
          WHERE first_generation <= ${live}
            AND (last_generation IS NULL OR last_generation >= ${live})
            AND (${predicate})`,
      )
      .first();
    const reported = facets.availability.find((entry) => entry.state === state);
    assert.equal(
      reported === undefined ? 0 : reported.count,
      Number(row.n),
      `${state}: the panel says ${reported?.count ?? 0}, three separate counts say ${row.n}`,
    );
  }
});

test('picking one availability state still counts the others', async () => {
  /*
   * A FACET MUST NOT BE COUNTED UNDER ITS OWN FILTER. With "In stock"
   * applied, counting the availability states against that same filter would
   * report "Out of stock (0)" and "Unknown (0)" — and a filter offering only
   * the state you already picked is a dead end dressed as a control.
   *
   * filterClause(query, live, 'availability') is what prevents that, and
   * nothing tested it: a mutation removing the 'availability' argument passed
   * all 502 tests. This is that mutation's test.
   */
  const catalogue = new PublicCatalogue(await built());
  const unfiltered = await catalogue.facets(QUERY);
  const filtered = await catalogue.facets({ ...QUERY, availability: 'in_stock' });

  assert.deepEqual(
    filtered.availability,
    unfiltered.availability,
    'the availability counts changed when an availability filter was applied',
  );
  /*
   * And the precondition that makes it mean something: the filter DOES
   * narrow the catalogue, so the counts above held still for the right
   * reason rather than because nothing was filtered.
   */
  assert.ok(
    filtered.total < unfiltered.total,
    `the in_stock filter did not narrow anything: ${filtered.total} of ${unfiltered.total}`,
  );
  assert.ok(
    filtered.availability.some((row) => row.state !== 'in_stock' && row.count > 0),
    'no other state survived the in_stock filter, so the panel is a dead end',
  );
});

test('a state nobody is in is absent, not present with a zero', async () => {
  /*
   * The zero-suppression the loop used to provide. SUM() over no matching
   * rows is NULL, not 0, so a careless collapse reports every state always —
   * and a panel offering "Out of stock (0)" as a filter is a control that
   * does nothing, which this project does not ship.
   */
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      'INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)' +
        " VALUES ('northwind', 'Northwind', 'test', 'approved', 'https://northwind.invalid/shop')",
    )
    .run();
  await importFeedArchive(
    zipOf(
      buildFeed(
        Array.from({ length: 3 }, (_unused, n) =>
          product({
            id: `ONLY-${n}`,
            title: `Only In Stock ${n}`,
            brand: 'Northwind',
            price: `${10 + n}.00 USD`,
            salePrice: '',
            gtin: gtin12(String(60000000000 + n)),
            mpn: `ONLY-MPN-${n}`,
            availability: 'in stock',
            lastUpdated: AT,
            productType: 'Home > Audio',
          }),
        ),
      ),
    ),
    new D1OfferStore(db),
    { merchantId: 'northwind', sourceFeed: 'test:northwind', now: new Date(AT) },
  );
  await publishCatalogue(db, { now: new Date('2026-11-20T12:30:00.000Z') });

  const facets = await new PublicCatalogue(db).facets(QUERY);
  assert.deepEqual(
    facets.availability,
    [{ state: 'in_stock', count: 3 }],
    'a state with no products was reported anyway',
  );
});

/*
 * THE FOURTH BUCKET, WHICH THE PANEL HAS NEVER SHOWN AND NEVER SHOULD.
 *
 * AVAILABILITY_WHERE holds three predicates, and they do NOT partition the
 * catalogue:
 *
 *   in_stock      av.in_stock > 0
 *   out_of_stock  av.in_stock = 0 AND av.out_of_stock > 0
 *   unknown       av.stated = 0
 *
 * `Availability` has four values. A product whose offers all say `preorder`
 * or `backorder` has stated > 0, so it is not unknown, and both counters at
 * zero, so it is neither of the other two. It satisfies NONE of the three and
 * has never been counted by any facet.
 *
 * That is the right behaviour — the panel offers the states it can filter by,
 * and there is no preorder filter — but it is behaviour nobody had written
 * down, so the facet counts quietly sum to LESS than the catalogue. The
 * collapse from three COUNT(*)s to one conditional SUM preserves it exactly,
 * and this test is here so that a later "tidy-up" adding an ELSE catch-all,
 * or an assumption that the buckets add up, fails instead of shipping.
 *
 * PR #284 found this first, reaching it from a GROUP BY CASE where the fourth
 * bucket appears as a null key. The conditional SUM reaches it by omission
 * instead; either way the number has to be pinned.
 */
async function withPreorder() {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      'INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)' +
        " VALUES ('northwind', 'Northwind', 'test', 'approved', 'https://northwind.invalid/shop')",
    )
    .run();
  const states = ['in stock', 'in stock', 'out of stock', 'out of stock', 'preorder', 'backorder'];
  const rows = states.map((availability, n) =>
    product({
      id: `SKU-${n}`,
      title: `Fixture Thing ${n}`,
      brand: 'Northwind',
      price: `${10 + n}.00 USD`,
      salePrice: '',
      gtin: gtin12(String(60000000000 + n)),
      mpn: `MPN-${n}`,
      availability,
      lastUpdated: AT,
      productType: 'Home > Audio',
    }),
  );
  await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:northwind',
    now: new Date(AT),
  });
  const published = await publishCatalogue(db, { now: new Date('2026-11-20T12:30:00.000Z') });
  assert.equal(
    published.rejected,
    null,
    `publication refused: ${JSON.stringify(published.rejected)}`,
  );
  return db;
}

test('a preorder product is published, and falls into none of the three facets', async () => {
  const catalogue = new PublicCatalogue(await withPreorder());

  /*
   * THE PRECONDITION, ASSERTED. If preorder and backorder never published,
   * the catalogue would hold four products and the facets would sum to four,
   * and the real assertion below would pass while proving nothing at all.
   */
  const page = await catalogue.list(QUERY);
  assert.equal(page.total, 6, 'the fourth-state products did not publish');

  const facets = await catalogue.facets(QUERY);
  assert.equal(facets.total, 6, 'the facet panel and the listing disagree on the catalogue');
  const counted = facets.availability.reduce((total, row) => total + row.count, 0);

  assert.deepEqual(
    facets.availability.map((row) => row.state).sort(),
    ['in_stock', 'out_of_stock'],
    `the panel offered ${JSON.stringify(facets.availability)}`,
  );
  assert.equal(counted, 4, 'the three facets counted something other than the four they can name');
  assert.equal(
    page.total - counted,
    2,
    'the preorder and backorder products stopped being uncounted',
  );
});

test('picking a state the panel offers returns exactly the number it offered', async () => {
  /*
   * The companion to the test above: the uncounted two must also be
   * unreachable, or the panel would offer a count that does not match what
   * clicking it returns.
   */
  const catalogue = new PublicCatalogue(await withPreorder());
  const facets = await catalogue.facets(QUERY);
  for (const row of facets.availability) {
    const picked = await catalogue.list({ ...QUERY, availability: row.state });
    assert.equal(
      picked.total,
      row.count,
      `${row.state} offered ${row.count} and returned ${picked.total}`,
    );
  }
});
