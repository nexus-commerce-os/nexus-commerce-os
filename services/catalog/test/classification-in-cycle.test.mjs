/*
 * THE CORRECTION LAYER RUNS AS PART OF THE CYCLE, NOT AS A CHORE.
 *
 * The founder's standing rule is that there are no routine manual SQL
 * operations and that new products must appear without a rebuild. A
 * correction that only exists when somebody remembers to run a script
 * satisfies neither: it is not a correction, it is a chore with a backlog.
 *
 * So what is tested here is not the rules — classification.test.mjs does
 * that — but the WIRING: that an ordinary publication cycle leaves decisions
 * behind, that it leaves the source rows alone, and that a classifier which
 * fails does not take the catalogue down with it.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { D1OfferStore, importFeedArchive } from '../dist/index.js';
import { publishCatalogue } from '../dist/automation/publish-catalogue.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';
import { buildFeed, gtin12, product, zipOf } from './fixtures/synthetic-feed.mjs';

const SCHEMA = await d1Schema();
const MERCHANT = 'northwind';
const SOURCE = 'test:shopping:0000';
const STAMP = '2026-11-26T11:31:41.000Z';
const IMPORTED_AT = new Date('2026-11-26T12:00:00.000Z');
const PUBLISHED_AT = new Date('2026-11-26T12:05:00.000Z');

/*
 * Titles that matter. The feed calls every one of them "Soundcore", because
 * that column names the affiliate programme — which is exactly the live
 * production defect in miniature.
 */
const TITLES = [
  'Anker SOLIX C1000 Portable Power Station',
  'AnkerWork Mini Tripod for Webcam',
  'Video Doorbell E340 (Battery Powered) Black',
  'soundcore Work Adjustable Wearable Bracelet for soundcore Work',
];

async function publishedWorld() {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      `INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?, ?, 'test', 'approved')`,
    )
    .bind(MERCHANT, 'Northwind Trading')
    .run();

  const store = new D1OfferStore(db);
  const rows = TITLES.map((title, i) =>
    product({
      id: `NW-${i + 1}`,
      title,
      brand: 'Soundcore',
      price: '19.99 USD',
      salePrice: '',
      gtin: gtin12(String(10000000000 + i)),
      mpn: `NW-MPN-${i + 1}`,
      lastUpdated: STAMP,
      productType: 'Home > Drinkware',
    }),
  );
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), store, {
    merchantId: MERCHANT,
    sourceFeed: SOURCE,
    now: IMPORTED_AT,
  });
  assert.equal(imported.applied, true, `import did not apply: ${JSON.stringify(imported.run)}`);
  return db;
}

async function decisions(db, subject) {
  const rows = await db
    .prepare(
      `SELECT p.title, o.source_value, o.normalised_value, o.basis, o.rules_version, o.evidence
         FROM catalog_classification_override o
         JOIN catalog_product p ON p.id = o.product_id
        WHERE o.subject = ?`,
    )
    .bind(subject)
    .all();
  return new Map(rows.results.map((row) => [row.title, row]));
}

test('AN ORDINARY CYCLE LEAVES CLASSIFICATION DECISIONS BEHIND', async () => {
  const db = await publishedWorld();
  const result = await publishCatalogue(db, { now: PUBLISHED_AT });

  assert.equal(result.ran, true);
  assert.equal(result.classificationError, null, 'the classifier must not have thrown');
  assert.notEqual(result.classification, null, 'and it must have reported what it did');

  /*
   * FOUR IDENTITIES, NAMED. Counting rows alone would let a subject vanish
   * unnoticed as long as another one doubled, so the subjects themselves
   * are asserted — and a NEW subject added later must come here and say so.
   */
  assert.deepEqual(
    [...new Set(result.classification.map((report) => report.subject))].sort(),
    ['brand', 'category', 'family', 'variant'],
    'the cycle decides every identity the rules know',
  );
  const written = result.classification.reduce((sum, report) => sum + report.written, 0);
  assert.equal(
    written,
    TITLES.length * 4,
    'one brand, category, family and variant decision per product',
  );

  const brands = await decisions(db, 'brand');
  assert.equal(brands.get(TITLES[0]).normalised_value, 'Anker');
  assert.equal(brands.get(TITLES[1]).normalised_value, 'AnkerWork', 'AnkerWork before Anker');
  assert.equal(
    brands.get(TITLES[2]).normalised_value,
    null,
    'a title naming no known brand publishes nothing — not the advertiser',
  );
  for (const row of brands.values()) {
    assert.equal(row.source_value, 'Soundcore', 'and each records the value it replaced');
    assert.ok(row.evidence.length > 0);
  }

  /*
   * FAMILY AND VARIANT, on the one title of the four that states a colour.
   * The other three state none, and the rule must say so rather than invent
   * one: a guessed family is a wrong sibling link on a live product page.
   */
  const families = await decisions(db, 'family');
  const variants = await decisions(db, 'variant');
  assert.equal(families.get(TITLES[2]).normalised_value, 'Video Doorbell E340 (Battery Powered)');
  assert.equal(variants.get(TITLES[2]).normalised_value, 'Black');
  for (const title of [TITLES[0], TITLES[1], TITLES[3]]) {
    assert.equal(families.get(title).normalised_value, null, `${title} states no colourway`);
    assert.equal(variants.get(title).normalised_value, null, `${title} states no colourway`);
    assert.equal(families.get(title).basis, 'unresolved', 'and the row says so in the open');
  }
  for (const row of [...families.values(), ...variants.values()]) {
    assert.equal(row.source_value, row.title, 'the title is the only source a split can have');
    assert.equal(row.rules_version, 'variant-v1', 'recorded against the rules that decided it');
  }
});

test('THE FEED ROWS ARE BYTE-IDENTICAL AFTER THE CYCLE', async () => {
  /*
   * The property every other guarantee rests on. A pipeline whose output
   * cannot be replayed from its input is not a pipeline, and a correction
   * that destroys what it corrected cannot be reviewed or reversed.
   */
  const db = await publishedWorld();

  const snapshot = async () =>
    JSON.stringify(
      (await db.prepare(`SELECT brand, title FROM catalog_merchant_offer ORDER BY id`).all())
        .results,
    );

  const before = await snapshot();
  await publishCatalogue(db, { now: PUBLISHED_AT });
  assert.equal(await snapshot(), before, 'the merchant offer rows must be untouched');

  const products = await db.prepare(`SELECT brand FROM catalog_product ORDER BY id`).all();
  for (const row of products.results) {
    assert.equal(row.brand, 'Soundcore', 'catalog_product still says what the feed said');
  }
});

test('A FAILING CLASSIFIER DOES NOT TAKE THE CATALOGUE DOWN', async () => {
  /*
   * The public reader falls back to applying the same rule live wherever no
   * decision is recorded, so a classification that did not run costs
   * auditability for the new rows — not correctness for the visitor.
   * Blocking publication on it would trade a working shop for a tidier
   * table, which is the wrong trade in every direction.
   */
  const db = await publishedWorld();
  await db.prepare(`DROP TABLE catalog_classification_override`).bind().run();

  const result = await publishCatalogue(db, { now: PUBLISHED_AT });

  assert.equal(result.ran, true, 'publication still ran');
  assert.equal(result.generation, 1, 'and still opened a generation');
  assert.equal(result.counts.products, TITLES.length, 'and still published every product');
  assert.equal(result.classification, null);
  assert.notEqual(
    result.classificationError,
    null,
    'but the failure is REPORTED — a silent skip is indistinguishable from a no-op',
  );
});
