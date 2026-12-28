/*
 * THE FAMILY-FIRST VIEW.
 *
 * Five colourways of one earbud are five published products, and listing
 * them as five cards is accurate and useless — the first screen of
 * /products was four near-identical AeroFit 2 Pro tiles.
 *
 * Grouping them is the easy half. The hard half is everything this must
 * refuse to do: join products whose family is only guessed, state a price
 * range across two currencies, or quietly drop a variant from the group it
 * belongs to. Each of those makes the shop look tidier and tells a shopper
 * something untrue, so each has a test here rather than a comment.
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
const STAMP = '2026-11-26T11:31:41.000Z';

const row = (i, over = {}) =>
  product({
    id: `NW-${i}`,
    title: over.title ?? `Northwind Item ${i}`,
    brand: 'Northwind Trading',
    price: `${over.price ?? '19.99'} ${over.currency ?? 'USD'}`,
    salePrice: '',
    gtin: gtin12(String(10000000000 + i)),
    mpn: `NW-MPN-${i}`,
    lastUpdated: STAMP,
    productType: 'Home > Drinkware',
    imageLink: over.imageLink ?? 'https://cdn.shopify.com/s/files/northwind.png',
  });

/**
 * A published catalogue, plus the family/variant decisions the classifier
 * would have written. `spec` maps a one-based row index to its family and
 * variant; an index left out gets no family row at all, which is the
 * unresolved case and must stay ungrouped.
 */
async function world(rows, spec, { permitImages = true } = {}) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship, destination_url) VALUES (?, ?, 'test', 'approved', ?)",
    )
    .bind(MERCHANT, 'Northwind Trading', 'https://northwind.invalid/shop')
    .run();
  await db
    .prepare(
      `INSERT INTO catalog_source_permission (id, domain, verdict, images_permitted, reason, audited_on)
       VALUES (?, 'northwind.invalid', 'eligible', ?, 'synthetic fixture', '2026-11-20')`,
    )
    .bind(MERCHANT, permitImages ? 1 : 0)
    .run();

  const store = new D1OfferStore(db);
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), store, {
    merchantId: MERCHANT,
    sourceFeed: 'test:feed',
    now: new Date('2026-11-26T12:00:00.000Z'),
  });
  assert.equal(imported.applied, true, `import did not apply: ${JSON.stringify(imported.run)}`);

  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:05:00.000Z') });
  assert.equal(
    published.rejected,
    null,
    `publication refused: ${JSON.stringify(published.rejected)}`,
  );

  /* The classifier's decisions, written exactly as it writes them. */
  const live = await db.prepare('SELECT product_id, slug FROM catalog_published_product').all();
  const bySlugIndex = new Map(live.results.map((r) => [String(r.slug), String(r.product_id)]));
  const ids = [...bySlugIndex.values()].sort();
  for (const [index, decision] of Object.entries(spec)) {
    const productId = ids[Number(index) - 1];
    assert.ok(productId, `fixture asked for product ${index}, which does not exist`);
    for (const [subject, value] of [
      ['family', decision.family],
      ['variant', decision.variant],
    ]) {
      if (value === undefined) continue;
      await db
        .prepare(
          `INSERT INTO catalog_classification_override
             (id, subject, product_id, source_value, normalised_value, basis, evidence,
              rules_version, reason_code, review_state, decided_by, decided_at)
           VALUES (?, ?, ?, NULL, ?, 'rule', 'synthetic fixture', 'test-v1', 'fixture',
                   ?, 'automatic', '2026-11-26T12:06:00.000Z')`,
        )
        .bind(
          `${subject}-${productId}`,
          subject,
          productId,
          value,
          decision.reviewState ?? 'automatic',
        )
        .run();
    }
  }

  return { db, catalogue: new PublicCatalogue(db), ids };
}

/* The products are ordered by slug inside the fixture, and slugs come from
 * titles, so these titles are chosen to sort in the order written. */
const ALPHA_A = 'Alpha Buds Black';
const ALPHA_B = 'Alpha Buds Blue';
const ALPHA_C = 'Alpha Buds Cream';
const LONE = 'Zeta Lone Mug';

test('A FAMILY IS RETURNED ONCE, with every one of its variants', async () => {
  const { catalogue } = await world(
    [
      row(1, { title: ALPHA_A, price: '29.99' }),
      row(2, { title: ALPHA_B, price: '34.99' }),
      row(3, { title: ALPHA_C, price: '39.99' }),
    ],
    {
      1: { family: 'Alpha Buds', variant: 'Black' },
      2: { family: 'Alpha Buds', variant: 'Blue' },
      3: { family: 'Alpha Buds', variant: 'Cream' },
    },
  );

  const families = await catalogue.families();
  assert.equal(families.length, 1, 'three colourways are one family');
  assert.equal(families[0].family, 'Alpha Buds');
  assert.equal(families[0].variantCount, 3);
  assert.deepEqual(
    families[0].variants.map((v) => v.variant),
    ['Black', 'Blue', 'Cream'],
    'and every variant is reachable from the card',
  );
  for (const variant of families[0].variants) {
    assert.match(variant.slug, /alpha-buds/, 'each keeps its own product URL');
  }
});

test('THE RANGE IS THE REAL MINIMUM AND MAXIMUM, not the first and last row', async () => {
  const { catalogue } = await world(
    [
      row(1, { title: ALPHA_A, price: '39.99' }),
      row(2, { title: ALPHA_B, price: '19.99' }),
      row(3, { title: ALPHA_C, price: '29.99' }),
    ],
    {
      1: { family: 'Alpha Buds', variant: 'Black' },
      2: { family: 'Alpha Buds', variant: 'Blue' },
      3: { family: 'Alpha Buds', variant: 'Cream' },
    },
  );

  const [family] = await catalogue.families();
  assert.equal(family.fromItemPrice.amountMinor, 1999, 'the cheapest variant, not the first');
  assert.equal(family.toItemPrice.amountMinor, 3999);
  assert.equal(family.fromItemPrice.currency, 'USD');
  assert.equal(family.pricedVariantCount, 3);
});

test('A RANGE ACROSS TWO CURRENCIES IS NOT PUBLISHED AT ALL', async () => {
  /*
   * "From USD 19.99 to EUR 39.99" states a span that does not exist, and
   * the conversion that would make it exist is a rate this site does not
   * hold. The family reports no range and the caller shows per-variant
   * prices instead — which are each true on their own.
   */
  const { catalogue } = await world(
    [
      row(1, { title: ALPHA_A, price: '19.99', currency: 'USD' }),
      row(2, { title: ALPHA_B, price: '39.99', currency: 'EUR' }),
    ],
    {
      1: { family: 'Alpha Buds', variant: 'Black' },
      2: { family: 'Alpha Buds', variant: 'Blue' },
    },
  );

  const [family] = await catalogue.families();
  assert.equal(family.fromItemPrice, null, 'no range across currencies');
  assert.equal(family.toItemPrice, null);
  assert.equal(family.variantCount, 2, 'but the variants are still grouped');
  assert.deepEqual(
    family.variants.map((v) => v.itemPrice.currency),
    ['USD', 'EUR'],
    'and each keeps its own currency',
  );
});

test('AN UNRESOLVED PRODUCT IS NEVER GROUPED, and never invented into a family', async () => {
  const { catalogue } = await world(
    [row(1, { title: ALPHA_A }), row(2, { title: ALPHA_B }), row(3, { title: LONE })],
    {
      1: { family: 'Alpha Buds', variant: 'Black' },
      2: { family: 'Alpha Buds', variant: 'Blue' },
      /* 3 has no family decision at all. */
    },
  );

  const families = await catalogue.families();
  assert.equal(families.length, 1);
  const slugs = families.flatMap((f) => f.variants.map((v) => v.slug));
  assert.ok(
    !slugs.some((slug) => slug.includes('zeta')),
    'a product with no family decision must not appear inside any family',
  );
});

test('A FAMILY OF ONE IS A PRODUCT, not a family', async () => {
  /*
   * Drawing a lone product as a family card would offer a choice of
   * colours that does not exist. The caller lists it as an ordinary card.
   */
  const { catalogue } = await world([row(1, { title: ALPHA_A }), row(2, { title: LONE })], {
    1: { family: 'Alpha Buds', variant: 'Black' },
    2: { family: 'Zeta Lone', variant: 'Standard' },
  });
  assert.deepEqual(await catalogue.families(), [], 'neither family has a second variant');
});

test('A REJECTED FAMILY DECISION IS OBEYED — and the database enforces it first', async () => {
  /*
   * review_state 'rejected' is a reviewer saying these are NOT the same
   * product, and grouping them anyway would overrule a human with a rule.
   *
   * THIS TEST ASSERTS ITS OWN PRECONDITION, because the first version did
   * not and passed without trying. It wrote a rejected row and checked the
   * product was ungrouped — but the schema carries
   * CHECK (review_state <> 'rejected' OR normalised_value IS NULL), so a
   * rejected row has no value to group BY, and the query's
   * `normalised_value IS NOT NULL` filter excluded it before the
   * review_state clause was ever consulted. Deleting that clause from the
   * query left every test green.
   *
   * So the guarantee is checked where it actually lives: the constraint is
   * asserted to fire, and the grouping is asserted to respect the state it
   * produces. The `review_state <> 'rejected'` clause stays in the query as
   * belt and braces — it is what variantSiblings does, and a query that
   * depends on a CHECK in another file for its correctness is one migration
   * away from being wrong.
   */
  const { db, catalogue, ids } = await world(
    [row(1, { title: ALPHA_A }), row(2, { title: ALPHA_B }), row(3, { title: ALPHA_C })],
    {
      1: { family: 'Alpha Buds', variant: 'Black' },
      2: { family: 'Alpha Buds', variant: 'Blue' },
      3: { family: null, variant: null, reviewState: 'rejected' },
    },
  );

  await assert.rejects(
    db
      .prepare(
        `UPDATE catalog_classification_override SET normalised_value = 'Alpha Buds'
          WHERE subject = 'family' AND product_id = ?`,
      )
      .bind(ids[2])
      .run(),
    /constraint|SQL logic error/i,
    'the database must refuse to let a REJECTED decision carry a value',
  );

  const families = await catalogue.families();
  assert.equal(families.length, 1);
  assert.equal(families[0].variantCount, 2, 'the rejected product stays out');
});

test('THE CARD PHOTOGRAPH COMES FROM A VARIANT THAT HAS ONE', async () => {
  const { catalogue } = await world(
    [
      row(1, { title: ALPHA_A, imageLink: '' }),
      row(2, { title: ALPHA_B }),
      row(3, { title: ALPHA_C }),
    ],
    {
      1: { family: 'Alpha Buds', variant: 'Black' },
      2: { family: 'Alpha Buds', variant: 'Blue' },
      3: { family: 'Alpha Buds', variant: 'Cream' },
    },
  );

  const [family] = await catalogue.families();
  assert.ok(family.heroImage, 'the card must not be blank when a sibling has a photograph');
  const hero = family.variants.find((v) => v.slug === family.heroSlug);
  assert.ok(hero, 'the hero slug names a variant of this family');
  assert.equal(hero.imageUrl, family.heroImage, 'the photograph and the link are the same product');
});

test('AN UNPERMITTED MERCHANT LENDS NO PHOTOGRAPH TO A FAMILY CARD', async () => {
  const { catalogue } = await world(
    [row(1, { title: ALPHA_A }), row(2, { title: ALPHA_B })],
    {
      1: { family: 'Alpha Buds', variant: 'Black' },
      2: { family: 'Alpha Buds', variant: 'Blue' },
    },
    { permitImages: false },
  );

  const [family] = await catalogue.families();
  assert.equal(family.heroImage, null, 'image licensing is checked here too');
  assert.equal(family.variantCount, 2, 'but the grouping itself still works');
});

test('AN UNPUBLISHED CATALOGUE HAS NO FAMILIES, and does not throw', async () => {
  const db = createSqliteD1(SCHEMA);
  assert.deepEqual(await new PublicCatalogue(db).families(), []);
});
