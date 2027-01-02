/*
 * STAGE 2 OF THE IDENTITY REGISTRY, AGAINST A REAL CATALOGUE.
 *
 * Not against a hand-written products table. The fixture imports a real
 * Shopping-format feed through the real guard, matches it through the real
 * matcher and publishes it through the real generation publisher -- twice,
 * with the GTIN changed the second time, which is precisely the event this
 * whole exercise exists to survive. That produces what production has: one
 * SKU, two products, the older one no longer published.
 *
 * The tests are written as refusals wherever a refusal is the safe answer,
 * because every guard in stage2.ts would still pass a suite that only fed it
 * well-formed input. Each refusal test is paired with the positive case it
 * would otherwise pass for the wrong reason.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  D1OfferStore,
  applyIdentityStage2,
  importFeedArchive,
  planIdentityStage2,
  productSlug,
  publishCatalogue,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';
import { buildFeed, gtin12, product, zipOf } from './fixtures/synthetic-feed.mjs';

const SCHEMA = await d1Schema();
const MERCHANT = 'northwind';
const SKU = 'NW-2291';
const FIRST_GTIN = gtin12('01234567890');
const SECOND_GTIN = gtin12('09876543210');

/** Reviewer details, as a dossier supplies them. Never derived in the code. */
const REVIEW = {
  reviewedBy: 'founder@identity-dossiers-2026-12-30',
  reviewedAt: '2026-12-30T00:00:00.000Z',
  evidence:
    'one offer row northwind:NW-2291 carried both GTINs across two imports; ' +
    'dossier identity-dossiers-2026-12-30 §Class B',
};

const NOW = '2027-01-01T09:00:00.000Z';

async function approve(db, merchantId) {
  await db
    .prepare(
      `INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)
       VALUES (?, ?, 'test', 'approved', ?)
       ON CONFLICT (id) DO UPDATE SET relationship = 'approved'`,
    )
    .bind(merchantId, merchantId, `https://${merchantId}.invalid/shop`)
    .run();
}

async function importRows(db, rows, at) {
  /* The feed's own export stamp, not the clock. The 48-hour freshness guard
   * refuses a stale export, so a fixture that left the default stamp in place
   * would be testing the guard rather than the registry. */
  const stamped = rows.map((row) => ({ ...row, lastUpdated: at }));
  const imported = await importFeedArchive(zipOf(buildFeed(stamped)), new D1OfferStore(db), {
    merchantId: MERCHANT,
    sourceFeed: `${MERCHANT}-feed`,
    now: new Date(at),
  });
  assert.equal(imported.applied, true, JSON.stringify(imported.run));
}

/**
 * The production situation, built from real imports: one SKU whose GTIN
 * changed between two feed deliveries, published both times.
 *
 * Returns the two product ids -- `gone`, whose slug is now a 404, and `live`,
 * whose slug a visitor can load.
 */
async function movedGtin({ extra = [] } = {}) {
  const db = createSqliteD1(SCHEMA);
  await approve(db, MERCHANT);

  const base = { id: SKU, title: 'Northwind Trading AeroFit Earbuds', mpn: 'NW-AF-1' };
  await importRows(db, [product({ ...base, gtin: FIRST_GTIN }), ...extra], '2026-12-01T00:00:00Z');
  const first = await publishCatalogue(db, { now: new Date('2026-12-01T01:00:00Z') });
  assert.equal(first.rejected ?? null, null, JSON.stringify(first.rejected));

  await importRows(db, [product({ ...base, gtin: SECOND_GTIN }), ...extra], '2026-12-15T00:00:00Z');
  const second = await publishCatalogue(db, { now: new Date('2026-12-15T01:00:00Z') });
  assert.equal(second.rejected ?? null, null, JSON.stringify(second.rejected));

  const live = await db
    .prepare(
      `SELECT product_id FROM catalog_published_product
        WHERE last_generation IS NULL AND product_id LIKE 'gtin:%'
        ORDER BY product_id`,
    )
    .bind()
    .all();
  const all = await db.prepare(`SELECT id FROM catalog_product ORDER BY id`).bind().all();

  const liveIds = new Set(live.results.map((r) => r.product_id));
  const gone = all.results.map((r) => r.id).filter((id) => !liveIds.has(id));

  /* THE PRECONDITION. Without it a passing test could mean the fixture never
   * produced two products at all, and every assertion below would hold
   * vacuously. */
  assert.equal(all.results.length, 2 + extra.length, 'the GTIN change produced a second product');
  assert.equal(gone.length, 1, 'exactly one of the two is no longer published');

  return { db, gone: gone[0], live: [...liveIds].find((id) => id !== gone[0]) };
}

function mergeOf({ survivor, retiring }) {
  return { sku: SKU, survivor, retiring, ...REVIEW };
}

test('THE BACKFILL MOVES NO URL AT ALL', async () => {
  const { db } = await movedGtin();
  const before = await db.prepare('SELECT id, slug FROM catalog_product ORDER BY id').bind().all();

  const plan = await planIdentityStage2(db, { now: NOW, merges: [] });
  assert.deepEqual(plan.slugChanges, [], 'no slug moves');
  assert.equal(plan.mint.length, 2, 'both products get an identity');
  for (const row of plan.mint) {
    assert.equal(row.identityId, row.productId, 'seeded from the product key, not minted fresh');
  }

  await applyIdentityStage2(db, plan);
  const after = await db.prepare('SELECT id, slug FROM catalog_product ORDER BY id').bind().all();
  assert.deepEqual(after.results, before.results, 'every slug is byte-identical afterwards');
});

test('A FRESHLY MINTED IDENTITY WOULD MOVE EVERY URL, and is refused', async () => {
  /*
   * The mutation this design exists to prevent, run as a test rather than
   * argued in a comment. If `identity_id` were a new opaque value, the slug
   * suffix would change for every product -- so the guard is handed exactly
   * that plan and must refuse the batch whole.
   */
  const { db } = await movedGtin();
  const plan = await planIdentityStage2(db, { now: NOW, merges: [] });
  const products = await db.prepare('SELECT id, title, slug FROM catalog_product').bind().all();

  const fresh = {
    ...plan,
    slugChanges: products.results.map((row) => ({
      productId: row.id,
      from: row.slug,
      to: productSlug(row.title, 'identity-00000000-0000'),
    })),
  };
  await assert.rejects(
    () => applyIdentityStage2(db, fresh),
    /slug\(s\) would move/,
    'the batch is refused, not partially applied',
  );
  const identities = await db
    .prepare('SELECT COUNT(*) AS n FROM catalog_product_identity')
    .bind()
    .all();
  assert.equal(identities.results[0].n, 0, 'and nothing was written before the refusal');
});

test('PLANNING WRITES NOTHING', async () => {
  const { db } = await movedGtin();
  const counts = async () => {
    const rows = await db
      .prepare(
        `SELECT (SELECT COUNT(*) FROM catalog_product_identity) AS i,
                (SELECT COUNT(*) FROM catalog_identity_alias) AS a,
                (SELECT COUNT(*) FROM catalog_product WHERE identity_id IS NOT NULL) AS p`,
      )
      .bind()
      .all();
    /* Spread into a plain object: node:sqlite hands back null-prototype rows
     * and assert/strict compares prototypes, so a literal would never match. */
    return { ...rows.results[0] };
  };
  const before = await counts();
  await planIdentityStage2(db, { now: NOW, merges: [mergeOf({ survivor: 'x', retiring: 'y' })] });
  assert.deepEqual(await counts(), before, 'a plan is a read, including one with refusals in it');
  assert.deepEqual(before, { i: 0, a: 0, p: 0 }, 'the precondition: stage 1 seeded nothing');
});

test('THE BACKFILL RECORDS THE SKU AGAINST ITS MERCHANT, not globally', async () => {
  const { db, live } = await movedGtin();
  const plan = await planIdentityStage2(db, { now: NOW, merges: [] });
  await applyIdentityStage2(db, plan);

  const sku = await db
    .prepare(
      `SELECT scope, value, review_state, evidence FROM catalog_identity_alias
        WHERE kind = 'merchant_sku' AND identity_id = ?`,
    )
    .bind(live)
    .all();
  assert.equal(sku.results.length, 1);
  assert.equal(sku.results[0].value, SKU);
  assert.equal(
    sku.results[0].scope,
    MERCHANT,
    'the merchant, because a SKU means nothing without it',
  );
  assert.equal(sku.results[0].review_state, 'ambiguous');
  assert.match(sku.results[0].evidence, /northwind:NW-2291/, 'the evidence names the offer row');
});

test('NOTHING THE MACHINE WRITES IS CONFIRMED', async () => {
  /*
   * The schema makes an unreviewed `confirmed` impossible. This asserts the
   * code does not reach for one anyway by supplying itself a reviewer: with
   * no approved merge in the input, every row the backfill writes is
   * quarantined.
   */
  const { db } = await movedGtin();
  const plan = await planIdentityStage2(db, { now: NOW, merges: [] });
  assert.ok(plan.aliases.length > 0, 'the precondition: there are aliases to check');
  for (const alias of plan.aliases) {
    assert.equal(alias.reviewState, 'ambiguous', `${alias.kind} ${alias.value} is quarantined`);
    assert.equal(alias.reviewedBy, null);
    assert.equal(alias.reviewedAt, null);
  }
  await applyIdentityStage2(db, plan);
  const confirmed = await db
    .prepare(`SELECT COUNT(*) AS n FROM catalog_identity_alias WHERE review_state <> 'ambiguous'`)
    .bind()
    .all();
  assert.equal(confirmed.results[0].n, 0);
});

test('AN APPROVED MERGE RETIRES THE DEAD URL AND KEEPS THE LIVE ONE', async () => {
  const { db, gone, live } = await movedGtin();
  const backfill = await planIdentityStage2(db, { now: NOW, merges: [] });
  await applyIdentityStage2(db, backfill);

  const plan = await planIdentityStage2(db, {
    now: NOW,
    merges: [mergeOf({ survivor: live, retiring: gone })],
  });
  assert.deepEqual(plan.refusals, [], JSON.stringify(plan.refusals));
  assert.equal(plan.merges.length, 1);
  await applyIdentityStage2(db, plan);

  const rows = await db
    .prepare(
      'SELECT identity_id, retired_at, merged_into, note FROM catalog_product_identity ORDER BY identity_id',
    )
    .bind()
    .all();
  const retired = rows.results.find((r) => r.identity_id === gone);
  const survivor = rows.results.find((r) => r.identity_id === live);
  assert.equal(retired.merged_into, live, 'the dead identity forwards to the live one');
  assert.equal(retired.retired_at, NOW);
  assert.match(retired.note, /founder@identity-dossiers-2026-12-30/, 'who approved it is recorded');
  assert.equal(survivor.retired_at, null, 'the survivor is untouched');
  assert.equal(survivor.merged_into, null);

  const confirmed = await db
    .prepare(
      `SELECT kind, value, reviewed_by FROM catalog_identity_alias
        WHERE identity_id = ? AND review_state = 'confirmed' ORDER BY kind, value`,
    )
    .bind(live)
    .all();
  assert.equal(confirmed.results.length, 2, 'the retired GTIN and the retired slug');
  assert.ok(
    confirmed.results.some((r) => r.kind === 'gtin' && r.value === FIRST_GTIN),
    'the old barcode now means this product, on the record',
  );
  for (const row of confirmed.results) {
    assert.equal(row.reviewed_by, REVIEW.reviewedBy, 'supplied, never invented');
  }
});

test('THE MERGE DIRECTION IS DECIDED BY WHAT IS PUBLISHED, and the wrong way round is refused', async () => {
  const { db, gone, live } = await movedGtin();
  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));

  const backwards = await planIdentityStage2(db, {
    now: NOW,
    merges: [mergeOf({ survivor: gone, retiring: live })],
  });
  assert.equal(backwards.merges.length, 0, 'nothing is merged');
  assert.equal(backwards.refusals.length, 1);
  assert.equal(backwards.refusals[0].reason, 'survivor-not-published');
  assert.match(backwards.refusals[0].detail, /live generation/);
});

test('TWO LIVE IDENTITIES ARE NEVER MERGED, because one working URL would break', async () => {
  const db = createSqliteD1(SCHEMA);
  await approve(db, MERCHANT);
  await importRows(
    db,
    [
      product({ id: 'NW-A', title: 'Northwind Trading Mug A', gtin: FIRST_GTIN, mpn: 'NW-A' }),
      product({ id: 'NW-B', title: 'Northwind Trading Mug B', gtin: SECOND_GTIN, mpn: 'NW-B' }),
    ],
    '2026-12-01T00:00:00Z',
  );
  const published = await publishCatalogue(db, { now: new Date('2026-12-01T01:00:00Z') });
  assert.equal(published.rejected ?? null, null, JSON.stringify(published.rejected));

  const ids = (await db.prepare('SELECT id FROM catalog_product ORDER BY id').bind().all()).results;
  assert.equal(ids.length, 2);
  const liveCount = await db
    .prepare('SELECT COUNT(*) AS n FROM catalog_published_product WHERE last_generation IS NULL')
    .bind()
    .all();
  assert.equal(liveCount.results[0].n, 2, 'the precondition: BOTH are published right now');

  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));
  const plan = await planIdentityStage2(db, {
    now: NOW,
    merges: [mergeOf({ survivor: ids[0].id, retiring: ids[1].id })],
  });
  assert.equal(plan.merges.length, 0);
  assert.equal(plan.refusals[0].reason, 'retiring-still-published');
});

test('A CHAIN IS REFUSED BEFORE IT IS ATTEMPTED', async () => {
  /*
   * a -> b and b -> c in one run would produce a redirect to a URL that
   * itself redirects. The schema's trigger would abort the second statement;
   * the plan refuses it first, because a batch that dies halfway leaves the
   * registry populated and the operator guessing.
   */
  const { db, gone, live } = await movedGtin();
  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));

  const plan = await planIdentityStage2(db, {
    now: NOW,
    merges: [
      mergeOf({ survivor: live, retiring: gone }),
      mergeOf({ survivor: gone, retiring: live }),
    ],
  });
  assert.equal(plan.merges.length, 1, 'the first is fine');
  assert.equal(plan.refusals.length, 1);
  assert.equal(plan.refusals[0].reason, 'survivor-already-retired');
});

test('A LOOP, A SELF-MERGE AND AN UNKNOWN IDENTITY ARE EACH NAMED SEPARATELY', async () => {
  const { db, live } = await movedGtin();
  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));

  const plan = await planIdentityStage2(db, {
    now: NOW,
    merges: [
      mergeOf({ survivor: live, retiring: live }),
      mergeOf({ survivor: live, retiring: 'gtin:00000000000000' }),
      mergeOf({ survivor: 'gtin:00000000000001', retiring: live }),
    ],
  });
  assert.equal(plan.merges.length, 0);
  assert.deepEqual(
    plan.refusals.map((r) => r.reason),
    ['merge-into-self', 'unknown-identity', 'unknown-identity'],
  );
});

test('THE SAME PAIR TWICE IS REFUSED THE SECOND TIME', async () => {
  const { db, gone, live } = await movedGtin();
  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));
  const twice = mergeOf({ survivor: live, retiring: gone });
  const plan = await planIdentityStage2(db, { now: NOW, merges: [twice, twice] });
  assert.equal(plan.merges.length, 1);
  assert.deepEqual(
    plan.refusals.map((r) => r.reason),
    ['duplicate-decision'],
  );
});

test('RE-RUNNING CHANGES NOTHING', async () => {
  const { db, gone, live } = await movedGtin();
  const input = { now: NOW, merges: [mergeOf({ survivor: live, retiring: gone })] };
  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));
  await applyIdentityStage2(db, await planIdentityStage2(db, input));

  const snapshot = async () =>
    JSON.stringify([
      (await db.prepare('SELECT * FROM catalog_product_identity ORDER BY identity_id').bind().all())
        .results,
      (
        await db
          .prepare(
            `SELECT identity_id, kind, value, scope, evidence, review_state, first_observed_at,
                    reviewed_at, reviewed_by
               FROM catalog_identity_alias ORDER BY identity_id, kind, value`,
          )
          .bind()
          .all()
      ).results,
      (
        await db
          .prepare('SELECT id, slug, identity_id FROM catalog_product ORDER BY id')
          .bind()
          .all()
      ).results,
    ]);

  const first = await snapshot();
  const second = await planIdentityStage2(db, input);
  assert.deepEqual(
    second.refusals.map((r) => r.reason),
    ['already-merged'],
    'the merge is recognised as done rather than re-attempted',
  );
  assert.equal(second.mint.length, 0, 'and no identity is minted twice');
  await applyIdentityStage2(db, second);
  assert.equal(await snapshot(), first, 'byte-identical after a second run');
});

test('A CONFIRMED VALUE CLAIMED BY ANOTHER IDENTITY STOPS THE MERGE', async () => {
  const { db, gone, live } = await movedGtin();
  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));

  /* A reviewer has already bound the old GTIN to the WRONG identity. The
   * unique index would refuse the second row at write time; the plan refuses
   * it while it is still a plan, and says which identity holds it. */
  const promoted = await db
    .prepare(
      `UPDATE catalog_identity_alias
          SET review_state = 'confirmed', reviewed_at = ?, reviewed_by = ?,
              evidence = 'a prior reviewer decision'
        WHERE identity_id = ? AND kind = 'gtin' AND value = ?`,
    )
    .bind(REVIEW.reviewedAt, REVIEW.reviewedBy, gone, FIRST_GTIN)
    .run();
  assert.ok(
    (promoted.meta?.changes ?? promoted.changes ?? 1) >= 1,
    'the precondition: the backfill really did record that GTIN against the retiring identity',
  );

  const plan = await planIdentityStage2(db, {
    now: NOW,
    merges: [mergeOf({ survivor: live, retiring: gone })],
  });
  assert.equal(plan.merges.length, 0);
  assert.equal(plan.refusals[0].reason, 'alias-collision');
  assert.match(plan.refusals[0].detail, new RegExp(gone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('A MERGE TOUCHES NO OFFER, NO PRICE AND NO PRICE-HISTORY ROW', async () => {
  const { db, gone, live } = await movedGtin();
  const commerce = async () =>
    JSON.stringify([
      (await db.prepare('SELECT * FROM catalog_merchant_offer ORDER BY id').bind().all()).results,
      (
        await db
          .prepare('SELECT * FROM catalog_product_offer ORDER BY product_id, offer_id')
          .bind()
          .all()
      ).results,
      (await db.prepare('SELECT * FROM catalog_offer_price_history ORDER BY rowid').bind().all())
        .results,
      (
        await db
          .prepare('SELECT * FROM catalog_published_product ORDER BY product_id, first_generation')
          .bind()
          .all()
      ).results,
    ]);

  const before = await commerce();
  const history = JSON.parse(before)[2];
  assert.ok(history.length > 0, 'the precondition: there is price history to preserve');

  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));
  await applyIdentityStage2(
    db,
    await planIdentityStage2(db, {
      now: NOW,
      merges: [mergeOf({ survivor: live, retiring: gone })],
    }),
  );
  assert.equal(await commerce(), before, 'identical: a merge is a statement about names');
});

test('THE PUBLIC CATALOGUE IS UNCHANGED BY ALL OF IT', async () => {
  const { db, gone, live } = await movedGtin();
  const { PublicCatalogue } = await import('../dist/index.js');
  const listing = async () => JSON.stringify((await new PublicCatalogue(db).list()).items);

  const before = await listing();
  assert.notEqual(before, '[]', 'the precondition: something is published');
  await applyIdentityStage2(db, await planIdentityStage2(db, { now: NOW, merges: [] }));
  await applyIdentityStage2(
    db,
    await planIdentityStage2(db, {
      now: NOW,
      merges: [mergeOf({ survivor: live, retiring: gone })],
    }),
  );
  assert.equal(await listing(), before, 'stage 2 is invisible to a visitor, which is the point');
});
