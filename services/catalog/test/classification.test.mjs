/*
 * THE CLASSIFICATION LAYER, AGAINST A REAL SQL ENGINE AND THE REAL MIGRATIONS.
 *
 * What is being protected is not the rules — those are small and obvious —
 * but the PROPERTIES that make a correction layer trustworthy:
 *
 *   1. the source row is never edited;
 *   2. "publish nothing" survives as a decision, distinct from "undecided";
 *   3. a human's decision outranks a rule, permanently;
 *   4. running it twice changes nothing;
 *   5. every row can say why it exists.
 *
 * Each of those has a failure mode this project has already paid for once.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';
import { applyClassifications } from '../dist/classification/apply.js';
import {
  CLASSIFY_RULES_VERSION,
  classifyBrand,
  classifyCategory,
} from '../dist/public/classify.js';

const SCHEMA = await d1Schema();
const NOW = new Date('2026-12-20T15:00:00.000Z');

/* Verbatim titles from the live catalogue, with what the feed said about each. */
const LIVE = [
  ['p1', 'Anker SOLIX C1000 Portable Power Station', 'Soundcore', 'accessories'],
  ['p2', 'eufy Wearable Breast Pump S1 Pro eufy Breast Pump S1 Pro', 'Soundcore', 'accessories'],
  ['p3', 'AnkerWork Mini Tripod for Webcam', 'Soundcore', 'accessories'],
  ['p4', 'soundcore 2 | Portable Speaker with 24H Playtime Black / 1', 'Soundcore', 'speaker'],
  ['p5', 'Video Doorbell E340 (Battery Powered) Black', 'Soundcore', 'video-doorbell'],
  ['p6', 'Life Q30 Bluetooth Headphone Midnight Blue', 'Soundcore', 'headphone'],
  [
    'p7',
    'soundcore Work Adjustable Wearable Bracelet for soundcore Work',
    'Soundcore',
    'home-theater-projectors',
  ],
];

async function seeded() {
  const db = createSqliteD1(SCHEMA);
  for (const [id, title, brand, category] of LIVE) {
    await db
      .prepare(
        `INSERT INTO catalog_product
           (id, slug, title, brand, brand_normalised, category_slug, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?)`,
      )
      .bind(
        id,
        id,
        title,
        brand,
        brand.toLowerCase(),
        category,
        NOW.toISOString(),
        NOW.toISOString(),
      )
      .run();
  }
  return db;
}

async function overrides(db, subject) {
  const rows = await db
    .prepare(
      `SELECT product_id, source_value, normalised_value, basis, evidence,
              rules_version, reason_code, review_state, decided_by, decided_at
         FROM catalog_classification_override WHERE subject = ? ORDER BY product_id`,
    )
    .bind(subject)
    .all();
  return new Map(rows.results.map((row) => [row.product_id, row]));
}

test('THE SOURCE ROW IS NEVER EDITED', async () => {
  /*
   * The whole reason this is a separate table. An import that cannot be
   * replayed to the same result is not an import, and a correction that
   * destroys its input cannot be reviewed or reversed.
   */
  const db = await seeded();
  await applyClassifications(db, { now: NOW });

  const products = await db.prepare(`SELECT id, brand, category_slug FROM catalog_product`).all();
  for (const row of products.results) {
    const original = LIVE.find((entry) => entry[0] === row.id);
    assert.equal(row.brand, original[2], `${row.id}: the feed's brand must be untouched`);
    assert.equal(
      row.category_slug,
      original[3],
      `${row.id}: the feed's category must be untouched`,
    );
  }
});

test('THE ADVERTISER IS REPLACED BY WHAT THE TITLE ACTUALLY SAYS', async () => {
  const db = await seeded();
  await applyClassifications(db, { now: NOW, subject: 'brand' });
  const rows = await overrides(db, 'brand');

  assert.equal(rows.get('p1').normalised_value, 'Anker');
  assert.equal(rows.get('p2').normalised_value, 'eufy');
  assert.equal(rows.get('p3').normalised_value, 'AnkerWork', 'AnkerWork before Anker');
  assert.equal(rows.get('p4').normalised_value, 'soundcore');

  /* Every one of them kept the value it replaced. */
  for (const row of rows.values()) {
    assert.equal(row.source_value, 'Soundcore', 'the replaced value is recorded, not discarded');
    assert.equal(row.rules_version, CLASSIFY_RULES_VERSION);
    assert.ok(row.evidence.length > 0, 'a decision with no evidence is not reviewable');
  }
});

test('"PUBLISH NOTHING" IS A DECISION, AND IT IS NOT "UNDECIDED"', async () => {
  /*
   * p5 is a eufy video doorbell the feed calls Soundcore, and its title names
   * no brand. Falling back to the source would be wrong exactly where falling
   * back feels safest, so the row must exist, say null, and say why.
   */
  const db = await seeded();
  await applyClassifications(db, { now: NOW, subject: 'brand' });
  const row = (await overrides(db, 'brand')).get('p5');

  assert.ok(row, 'a decision must be RECORDED, not left absent');
  assert.equal(row.normalised_value, null, 'and the decision is to publish nothing');
  assert.equal(row.basis, 'unresolved');
  assert.equal(row.source_value, 'Soundcore', 'while still recording what it refused');
  assert.match(row.evidence, /advertiser/i, 'and saying why it refused it');
});

test('A HUMAN OUTRANKS A RULE, AND RE-RUNNING DOES NOT REVERT THEM', async () => {
  /*
   * Without this, review is theatre: a reviewer rules on Tuesday and the next
   * scheduled run quietly puts the machine's answer back.
   */
  const db = await seeded();
  await applyClassifications(db, { now: NOW, subject: 'brand' });

  await db
    .prepare(
      `UPDATE catalog_classification_override
          SET normalised_value = 'eufy', basis = 'review', review_state = 'accepted',
              decided_by = 'founder', evidence = 'eufy sells the E340 doorbell under its own name'
        WHERE subject = 'brand' AND product_id = 'p5'`,
    )
    .bind()
    .run();

  const report = (await applyClassifications(db, { now: NOW, subject: 'brand' }))[0];
  const row = (await overrides(db, 'brand')).get('p5');

  assert.equal(row.normalised_value, 'eufy', "the reviewer's answer stands");
  assert.equal(row.decided_by, 'founder');
  assert.equal(report.skippedReviewed, 1, 'and the run reports that it stood aside');
});

test('RUNNING IT TWICE CHANGES NOTHING', async () => {
  const db = await seeded();
  const first = (await applyClassifications(db, { now: NOW, subject: 'brand' }))[0];
  const second = (await applyClassifications(db, { now: NOW, subject: 'brand' }))[0];

  assert.equal(first.written, LIVE.length, 'the first run decides every product');
  assert.equal(second.written, 0, 'the second writes nothing');
  assert.equal(second.unchanged, LIVE.length);
});

test('A MISFILED ACCESSORY IS CORRECTED — and only where a rule contradicts the feed', async () => {
  /*
   * The reported defect: a wearable bracelet filed under
   * "home-theater-projectors". The rule fires on the title naming an
   * accessory, and only moves it to a category the catalogue already has.
   */
  const db = await seeded();
  await applyClassifications(db, { now: NOW, subject: 'category' });
  const rows = await overrides(db, 'category');

  const bracelet = rows.get('p7');
  assert.equal(bracelet.normalised_value, 'accessories');
  assert.equal(bracelet.source_value, 'home-theater-projectors');
  assert.match(bracelet.evidence, /bracelet/i, 'the evidence quotes what the title said');

  /* Everything the rules have no opinion about keeps the merchant's label. */
  assert.equal(rows.get('p4').normalised_value, 'speaker');
  assert.equal(rows.get('p4').reason_code, 'category_source_kept');
});

test('A CORRECTION CANNOT CONJURE A CATEGORY THE CATALOGUE DOES NOT HAVE', () => {
  /*
   * Otherwise a rule change silently creates an empty hub page, and an empty
   * landing page is the thin page in its purest form.
   */
  const withoutAccessories = classifyCategory(
    'soundcore Work Adjustable Wearable Bracelet',
    'home-theater-projectors',
    ['speaker', 'headphone'],
  );
  assert.equal(
    withoutAccessories.value,
    'home-theater-projectors',
    'with no accessories category to move it to, the feed value stands',
  );
});

test('THE BRAND LIST IS CLOSED — the first word of a title is not a brand', () => {
  for (const title of [
    'Life Q30 Bluetooth Headphone Midnight Blue',
    'Replacement Earpads for soundcore Q11i Over-Ear Headphones',
    'Q20i | Hybrid Active Noise Cancelling Headphones White',
  ]) {
    assert.equal(classifyBrand(title, 'Soundcore').value, null, `"${title}" names no known brand`);
  }
  assert.equal(classifyBrand('Ankerman Travel Case', null).value, null, 'a boundary is required');
  assert.equal(classifyBrand('Anker-Branded Cable', null).value, 'Anker', 'a hyphen is one');
});

test('FAMILY AND VARIANT ARE PERSISTED TOO, each with its OWN rules version', async () => {
  /*
   * rules_version exists so a stored decision can be re-judged when the
   * rule behind it changes. A variant row stamped 'classify-v1' would
   * claim lineage from a rule set that never saw it, and bumping the brand
   * rules would then silently invalidate every variant row along with it.
   */
  const db = await seeded();
  const reports = await applyClassifications(db, { now: NOW });
  assert.deepEqual(
    reports.map((report) => report.rulesVersion),
    [CLASSIFY_RULES_VERSION, CLASSIFY_RULES_VERSION, 'variant-v1', 'variant-v1'],
    'brand and category from the classify rules, family and variant from the variant rules',
  );

  const rows = await db
    .prepare(
      `SELECT subject, rules_version, decided_by, COUNT(*) AS n
         FROM catalog_classification_override
        GROUP BY subject, rules_version, decided_by ORDER BY subject`,
    )
    .all();
  assert.deepEqual(
    rows.results.map((row) => [row.subject, row.rules_version, row.decided_by]),
    [
      ['brand', CLASSIFY_RULES_VERSION, `rule:${CLASSIFY_RULES_VERSION}`],
      ['category', CLASSIFY_RULES_VERSION, `rule:${CLASSIFY_RULES_VERSION}`],
      ['family', 'variant-v1', 'rule:variant-v1'],
      ['variant', 'variant-v1', 'rule:variant-v1'],
    ],
  );
});

test('a family decision keeps the TITLE it was read from as its source value', async () => {
  /*
   * The merchant sends no family key and not one of the 212 live offers
   * carries an MPN, so the title is the only thing the split was derived
   * from. Recording null would leave a correction with nothing to be read
   * back against.
   */
  const db = await seeded();
  await applyClassifications(db, { now: NOW, subject: 'family' });
  const row = await db
    .prepare(
      `SELECT source_value, normalised_value, basis, evidence
         FROM catalog_classification_override WHERE subject='family' AND product_id='p5'`,
    )
    .first();
  assert.equal(row.source_value, 'Video Doorbell E340 (Battery Powered) Black');
  assert.equal(row.normalised_value, 'Video Doorbell E340 (Battery Powered)');
  assert.equal(row.basis, 'rule');
  assert.match(row.evidence, /ends in "Black"/);
});

test('A TITLE THE RULE WOULD NOT SPLIT IS RECORDED AS UNRESOLVED, NOT GUESSED', async () => {
  /*
   * p1 is "Anker SOLIX C1000 Portable Power Station" — no colour at the
   * end, so there is no variant to state. An unresolved row still carries
   * its evidence, so the next reader knows the rule looked and declined
   * rather than never having run.
   */
  const db = await seeded();
  await applyClassifications(db, { now: NOW, subject: 'variant' });
  const row = await db
    .prepare(
      `SELECT basis, normalised_value, evidence, reason_code
         FROM catalog_classification_override WHERE subject='variant' AND product_id='p1'`,
    )
    .first();
  assert.equal(row.basis, 'unresolved');
  assert.equal(row.normalised_value, null, 'an unresolved decision may not carry a value');
  assert.equal(row.reason_code, 'variant_none_stated');
  assert.ok(row.evidence.length > 0);
});

test("A REVIEWER'S FAMILY DECISION SURVIVES A RULE RE-RUN", async () => {
  const db = await seeded();
  await applyClassifications(db, { now: NOW, subject: 'family' });
  await db
    .prepare(
      `UPDATE catalog_classification_override
          SET normalised_value='Video Doorbell E340', review_state='accepted', decided_by='founder'
        WHERE subject='family' AND product_id='p5'`,
    )
    .bind()
    .run();

  const report = (await applyClassifications(db, { now: NOW, subject: 'family' }))[0];
  assert.equal(report.skippedReviewed, 1);
  const row = await db
    .prepare(
      `SELECT normalised_value, decided_by FROM catalog_classification_override
        WHERE subject='family' AND product_id='p5'`,
    )
    .first();
  assert.equal(row.normalised_value, 'Video Doorbell E340', 'the human ruling stands');
  assert.equal(row.decided_by, 'founder');
});
