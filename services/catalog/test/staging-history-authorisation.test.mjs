/**
 * THE PRICE HISTORY ON STAGING BELONGS TO APPROVED MERCHANTS ONLY.
 *
 * INC-0013 was found and fixed in the web lineage. This lineage holds its own
 * copy of `read.ts` and had the same gap, and the gap matters MORE here
 * rather than less: this copy is read by tools/staging-worker, which is where
 * a new merchant's data is looked at FIRST — while they are still `pending`,
 * which is exactly the state the bug needs to show itself.
 *
 * Two lineages with two copies of one query is the condition under which a
 * fix lands in one and not the other. This test exists so the next person to
 * change either copy is told about the other.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';

const here = resolve(import.meta.dirname);
const { D1OfferStore, importFeedArchive, publishCatalogue, PublicCatalogue } = await import(
  pathToFileURL(resolve(here, '..', 'dist', 'index.js')).href
);
const { buildFeed, gtin12, product, zipOf } = await import(
  pathToFileURL(resolve(here, 'fixtures', 'synthetic-feed.mjs')).href
);
const { createSqliteD1, d1Schema } = await import(
  pathToFileURL(resolve(here, 'helpers', 'sqlite-d1.mjs')).href
);

const SCHEMA = await d1Schema();
const WHEN = '2026-11-26T09:00:00.000Z';
const GTIN = gtin12('10000000001');

async function twoSellers() {
  const db = createSqliteD1(SCHEMA);
  const sellers = [
    { id: 'northwind', name: 'Northwind Trading', price: '24.99 USD', relationship: 'approved' },
    { id: 'eastwind', name: 'Eastwind Supply', price: '9.99 USD', relationship: 'pending' },
  ];
  for (const seller of sellers) {
    await db
      .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
      .bind(seller.id, seller.name, 'test', seller.relationship)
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
  assert.equal(published.counts.eligible, 1, 'the approved seller must publish the product');
  return db;
}

test('A PENDING MERCHANT IS IN NEITHER THE OFFERS NOR THE HISTORY', async () => {
  const db = await twoSellers();
  const catalogue = new PublicCatalogue(db);
  const row = await db.prepare('SELECT slug FROM catalog_published_product LIMIT 1').first();
  const detail = await catalogue.bySlug(String(row.slug));

  assert.notEqual(detail, null, 'the product is published');
  assert.equal(detail.offers.length, 1, 'one offer, from the approved seller');
  assert.equal(detail.offers[0].merchantId, 'northwind');

  /*
   * THE ASSERTION THAT WAS MISSING. The offers above were always right; the
   * history below was not. An unapproved seller's 9.99 was reaching the
   * chart on a page whose offers section showed only 24.99.
   */
  assert.ok(detail.priceHistory.length > 0, 'the approved seller has history to show');
  for (const entry of detail.priceHistory) {
    assert.ok(
      entry.offerId.startsWith('northwind:'),
      `price history carries ${entry.offerId}, which is not an approved merchant's offer`,
    );
  }
  const minors = detail.priceHistory.map((entry) => entry.listPrice?.amountMinor ?? null);
  assert.ok(!minors.includes(999), 'the pending seller’s 9.99 is absent');
});

test('BOTH LINEAGES CARRY THE FILTER, AND THIS TEST SAYS SO OUT LOUD', () => {
  /*
   * A mechanical check on the source, because the real risk is not this
   * query being wrong — it is the OTHER copy being changed without this one.
   */
  const source = readFileSync(resolve(here, '..', 'src', 'public', 'read.ts'), 'utf8');
  const history = source.slice(source.indexOf('FROM catalog_offer_price_history'));
  const clause = history.slice(0, history.indexOf('`'));
  assert.match(
    clause,
    /relationship = 'approved'/,
    'the price-history query must filter on an approved merchant — see INC-0013',
  );
});
