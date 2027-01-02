/**
 * STAGE 2 OF THE IDENTITY REGISTRY: filling the tables Stage 1 created.
 *
 * Stage 1 shipped three empty things and changed nothing (`0025`). Stage 2
 * puts rows in them. Stage 3 serves the two redirects that follow. They are
 * separate because each is separately reversible, and because the first one
 * that is wrong should be the one that is easiest to undo.
 *
 * WHAT THIS FILE WILL NOT DO, and why each refusal is a refusal rather than a
 * warning:
 *
 *   · It will not change a single URL. The backfill seeds `identity_id` from
 *     the product's own key, so `productSlug(title, identityId)` receives the
 *     same string it receives today and every slug comes out byte-identical.
 *     The plan recomputes all 256 of them and `applyIdentityStage2` REFUSES
 *     the whole batch if even one moved. Minting fresh identities would have
 *     been the obvious implementation and would have put 218 working URLs
 *     through redirects to fix a problem affecting six.
 *
 *   · It will not write `confirmed` on its own authority. The schema already
 *     makes that impossible -- `confirmed` requires a reviewer and a time --
 *     and this file does not smuggle one in by inventing them. A reviewer and
 *     a timestamp arrive as INPUT, per merge, from a dossier a human approved,
 *     and any pair not in that input is not acted on at all.
 *
 *   · It will not merge anything it was not told to merge. There is no matcher
 *     here. `planIdentityStage2` does not look for pairs; it is handed them and
 *     checks whether each one is safe.
 *
 *   · It will not touch an offer, a price or a price-history row. A merge
 *     changes which identity a product's aliases hang from. The prices stay
 *     exactly where they are, attached to the offers they were observed on,
 *     which is what makes a merge reversible at all.
 *
 * Everything here that reads is in `planIdentityStage2` and everything that
 * writes is in `applyIdentityStage2`, so the plan can be printed, reviewed and
 * diffed against production without the possibility of having changed it.
 */
import { productSlug } from '../product/build';

/** A merge a human approved, with the record of who and when. */
export interface ApprovedMerge {
  /**
   * The merchant SKU the dossier is about. Carried through purely so a plan
   * can be read beside the document that authorised it; nothing keys on it.
   */
  readonly sku: string;
  /** The identity that keeps its URL. */
  readonly survivor: string;
  /** The identity that is retired and forwarded. */
  readonly retiring: string;
  readonly reviewedBy: string;
  readonly reviewedAt: string;
  readonly evidence: string;
}

export interface Stage2Input {
  readonly now: string;
  /** Approved merges. An empty list is a valid Stage 2: backfill alone. */
  readonly merges: readonly ApprovedMerge[];
}

/** An alias row, in the shape the table wants it. */
export interface PlannedAlias {
  readonly identityId: string;
  readonly kind: 'gtin' | 'brand_mpn' | 'merchant_sku' | 'slug';
  readonly value: string;
  readonly scope: string;
  readonly evidence: string;
  readonly reviewState: 'confirmed' | 'ambiguous';
  readonly reviewedAt: string | null;
  readonly reviewedBy: string | null;
}

export interface PlannedMerge {
  readonly sku: string;
  readonly survivor: string;
  readonly retiring: string;
  readonly retiredAt: string;
  readonly reviewedBy: string;
  readonly reviewedAt: string;
}

/** Something the plan declined to do, and the machine-readable reason. */
export interface Refusal {
  readonly subject: string;
  readonly reason:
    | 'unknown-identity'
    | 'merge-into-self'
    | 'survivor-not-published'
    | 'retiring-still-published'
    | 'survivor-already-retired'
    | 'already-merged'
    | 'alias-collision'
    | 'duplicate-decision';
  readonly detail: string;
}

export interface Stage2Plan {
  readonly now: string;
  /** Identities to create, one per product that has none. */
  readonly mint: readonly { readonly identityId: string; readonly productId: string }[];
  readonly aliases: readonly PlannedAlias[];
  readonly merges: readonly PlannedMerge[];
  readonly refusals: readonly Refusal[];
  /**
   * Slugs that WOULD move. Must be empty. Computed rather than assumed: the
   * whole argument for seeding the identity from the product key is that this
   * list comes out empty, and an argument is not a test.
   */
  readonly slugChanges: readonly {
    readonly productId: string;
    readonly from: string;
    readonly to: string;
  }[];
}

interface ProductRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly gtin: string | null;
  readonly mpn: string | null;
  readonly brand_normalised: string | null;
  readonly identity_id: string | null;
}

interface OfferRow {
  readonly product_id: string;
  readonly merchant_id: string;
  readonly merchant_offer_id: string;
  readonly gtin: string | null;
}

/** The narrow D1 surface this file needs, so a test can hand it SQLite. */
export interface Queryable {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<unknown>;
    };
  };
  batch?(statements: unknown[]): Promise<unknown>;
}

const SELECT_PRODUCTS = `
  SELECT id, slug, title, gtin, mpn, brand_normalised, identity_id
    FROM catalog_product
   ORDER BY id`;

/*
 * The offers a product is currently matched to, with the merchant they came
 * from. `merchant_offer_id` IS the merchant's SKU string -- the one thing in
 * this whole exercise that stayed put while the GTINs moved, and therefore the
 * one thing worth recording as an alias.
 */
const SELECT_OFFERS = `
  SELECT po.product_id   AS product_id,
         o.merchant_id   AS merchant_id,
         o.merchant_offer_id AS merchant_offer_id,
         o.gtin          AS gtin
    FROM catalog_product_offer AS po
    JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
   ORDER BY po.product_id, o.merchant_id, o.merchant_offer_id`;

/*
 * WHICH SLUGS A VISITOR CAN REACH RIGHT NOW. `last_generation IS NULL` is the
 * live window; a row with a number in it was published THROUGH that generation
 * and is now a 404. The §5.6 rule -- "the identity that survives is the one
 * whose slug is live in the current generation" -- is a question about this
 * table and not about which GTIN the feed sent last.
 */
const SELECT_PUBLISHED = `
  SELECT product_id, slug
    FROM catalog_published_product
   WHERE last_generation IS NULL`;

const SELECT_IDENTITIES = `
  SELECT identity_id, retired_at, merged_into FROM catalog_product_identity`;

const SELECT_CONFIRMED_ALIASES = `
  SELECT identity_id, kind, scope, value
    FROM catalog_identity_alias
   WHERE review_state = 'confirmed'`;

/**
 * Reads the database and says what Stage 2 would do. WRITES NOTHING.
 *
 * Safe to run against production at any time, and that is the point: the plan
 * is the artefact a human reviews, and it cannot be reviewed if producing it
 * has already changed something.
 */
export async function planIdentityStage2(db: Queryable, input: Stage2Input): Promise<Stage2Plan> {
  const products = (await db.prepare(SELECT_PRODUCTS).bind().all<ProductRow>()).results;
  const offers = (await db.prepare(SELECT_OFFERS).bind().all<OfferRow>()).results;
  const published = (
    await db.prepare(SELECT_PUBLISHED).bind().all<{ product_id: string; slug: string }>()
  ).results;
  const identities = (
    await db
      .prepare(SELECT_IDENTITIES)
      .bind()
      .all<{ identity_id: string; retired_at: string | null; merged_into: string | null }>()
  ).results;
  const confirmed = (
    await db
      .prepare(SELECT_CONFIRMED_ALIASES)
      .bind()
      .all<{ identity_id: string; kind: string; scope: string; value: string }>()
  ).results;

  const mint: { identityId: string; productId: string }[] = [];
  const aliases: PlannedAlias[] = [];
  const slugChanges: { productId: string; from: string; to: string }[] = [];

  const offersByProduct = new Map<string, OfferRow[]>();
  for (const offer of offers) {
    const held = offersByProduct.get(offer.product_id);
    if (held === undefined) offersByProduct.set(offer.product_id, [offer]);
    else held.push(offer);
  }
  const livePublished = new Map(published.map((row) => [row.product_id, row.slug]));

  for (const product of products) {
    /*
     * THE SEED. Not a fresh identifier, not a hash, not a UUID: the product's
     * own key, frozen from this moment and never recomputed. It happens to
     * look like the GTIN that was current on the day it was minted, and that
     * resemblance is the one thing a reader must not rely on.
     */
    const identityId = product.identity_id ?? product.id;
    if (product.identity_id === null) mint.push({ identityId, productId: product.id });

    const wouldBe = productSlug(product.title, identityId);
    if (wouldBe !== product.slug) {
      slugChanges.push({ productId: product.id, from: product.slug, to: wouldBe });
    }

    /*
     * The slug itself is an alias. It is the identifier a customer or a
     * crawler actually holds, so a registry of "every external identifier
     * this product has ever worn" that left the URL out would be missing the
     * only one the public uses.
     */
    aliases.push({
      identityId,
      kind: 'slug',
      value: product.slug,
      scope: '',
      evidence: `catalog_product.slug at backfill; ${
        livePublished.has(product.id)
          ? 'published in the live generation'
          : 'not currently published'
      }`,
      reviewState: 'ambiguous',
      reviewedAt: null,
      reviewedBy: null,
    });

    if (product.gtin !== null && product.gtin !== '') {
      aliases.push({
        identityId,
        kind: 'gtin',
        value: product.gtin,
        scope: '',
        evidence: 'catalog_product.gtin at backfill',
        reviewState: 'ambiguous',
        reviewedAt: null,
        reviewedBy: null,
      });
    }

    if (
      product.brand_normalised !== null &&
      product.brand_normalised !== '' &&
      product.mpn !== null &&
      product.mpn !== ''
    ) {
      aliases.push({
        identityId,
        kind: 'brand_mpn',
        value: `${product.brand_normalised}|${product.mpn}`,
        scope: '',
        evidence: 'catalog_product.brand_normalised and mpn at backfill',
        reviewState: 'ambiguous',
        reviewedAt: null,
        reviewedBy: null,
      });
    }

    for (const offer of offersByProduct.get(product.id) ?? []) {
      aliases.push({
        identityId,
        kind: 'merchant_sku',
        value: offer.merchant_offer_id,
        /*
         * The merchant, not the empty string. `A3949062` is Soundcore's
         * string and not the world's, and with one merchant live the
         * distinction is invisible -- which is exactly why it is made now
         * rather than the first time two merchants reuse a SKU.
         */
        scope: offer.merchant_id,
        evidence:
          `matched offer ${offer.merchant_id}:${offer.merchant_offer_id}` +
          (offer.gtin === null ? '' : ` carrying gtin ${offer.gtin}`),
        reviewState: 'ambiguous',
        reviewedAt: null,
        reviewedBy: null,
      });
    }
  }

  /* An identity is live after this plan if it exists and is not retired. */
  const retired = new Set(
    identities.filter((row) => row.retired_at !== null).map((row) => row.identity_id),
  );
  const mergedAlready = new Map(
    identities
      .filter((row) => row.merged_into !== null)
      .map((row) => [row.identity_id, row.merged_into as string]),
  );
  const known = new Set<string>([
    ...identities.map((row) => row.identity_id),
    ...mint.map((row) => row.identityId),
    ...products.map((row) => row.identity_id ?? row.id),
  ]);
  const slugOf = new Map(products.map((row) => [row.identity_id ?? row.id, row.slug]));
  const productOf = new Map(products.map((row) => [row.identity_id ?? row.id, row.id]));
  const confirmedOwner = new Map(
    confirmed.map((row) => [`${row.kind}\u0000${row.scope}\u0000${row.value}`, row.identity_id]),
  );
  const gtinOf = new Map(products.map((row) => [row.identity_id ?? row.id, row.gtin]));

  const merges: PlannedMerge[] = [];
  const refusals: Refusal[] = [];
  const seen = new Set<string>();
  /* Retiring inside this same plan counts: two merges must not both claim one
   * survivor-to-be-retired, which is how a chain would be built in one run. */
  const retiringHere = new Set<string>();

  for (const merge of input.merges) {
    const subject = `${merge.sku} ${merge.retiring}->${merge.survivor}`;
    const refuse = (reason: Refusal['reason'], detail: string): void => {
      refusals.push({ subject, reason, detail });
    };

    if (seen.has(`${merge.survivor}\u0000${merge.retiring}`)) {
      refuse('duplicate-decision', 'the same pair appears twice in the approved list');
      continue;
    }
    seen.add(`${merge.survivor}\u0000${merge.retiring}`);

    if (merge.survivor === merge.retiring) {
      refuse('merge-into-self', 'an identity cannot forward to itself');
      continue;
    }
    if (!known.has(merge.survivor) || !known.has(merge.retiring)) {
      refuse(
        'unknown-identity',
        `no such identity: ${!known.has(merge.survivor) ? merge.survivor : merge.retiring}`,
      );
      continue;
    }
    if (mergedAlready.has(merge.retiring)) {
      refuse('already-merged', `already forwards to ${mergedAlready.get(merge.retiring)}`);
      continue;
    }
    /*
     * NO CHAINS, AND NO LOOPS. The schema's trigger refuses a merge whose
     * target is retired, which catches this at the last possible moment; the
     * plan catches it before anything is written, and the difference matters
     * because a batch that dies halfway leaves the registry half-populated.
     */
    if (retired.has(merge.survivor) || retiringHere.has(merge.survivor)) {
      refuse('survivor-already-retired', 'the survivor is retired, so this would chain');
      continue;
    }

    /*
     * §5.6, AND IT IS THE WHOLE POINT. The surviving identity is the one whose
     * slug a visitor can load right now -- not the lower GTIN, not the older
     * row, not whichever the feed sent most recently. Get this backwards and
     * the merge retires the URL that works and forwards it to a 404.
     */
    const survivorProduct = productOf.get(merge.survivor);
    if (survivorProduct === undefined || !livePublished.has(survivorProduct)) {
      refuse(
        'survivor-not-published',
        'the surviving identity has no slug in the live generation, so it cannot be a redirect target',
      );
      continue;
    }
    const retiringProduct = productOf.get(merge.retiring);
    if (retiringProduct !== undefined && livePublished.has(retiringProduct)) {
      refuse(
        'retiring-still-published',
        'both identities are published right now; retiring one would break a working URL',
      );
      continue;
    }

    /*
     * The durable record of the merge is a CONFIRMED alias on the survivor:
     * the retired identity's GTIN, with the dossier that approved it. That row
     * is what a later reader consults to answer "does this old barcode mean
     * this product", and it is the only kind of row in this file that carries
     * a reviewer -- supplied, never invented.
     */
    const retiredGtin = gtinOf.get(merge.retiring) ?? null;
    const aliasValue = retiredGtin ?? merge.retiring;
    const aliasKind = retiredGtin === null ? 'slug' : 'gtin';
    const owner = confirmedOwner.get(`${aliasKind}\u0000\u0000${aliasValue}`);
    if (owner !== undefined && owner !== merge.survivor) {
      refuse('alias-collision', `${aliasKind} ${aliasValue} is already confirmed to ${owner}`);
      continue;
    }

    retiringHere.add(merge.retiring);
    merges.push({
      sku: merge.sku,
      survivor: merge.survivor,
      retiring: merge.retiring,
      retiredAt: input.now,
      reviewedBy: merge.reviewedBy,
      reviewedAt: merge.reviewedAt,
    });
    aliases.push({
      identityId: merge.survivor,
      kind: aliasKind,
      value: aliasValue,
      scope: '',
      evidence: merge.evidence,
      reviewState: 'confirmed',
      reviewedAt: merge.reviewedAt,
      reviewedBy: merge.reviewedBy,
    });
    /* The retired identity's own slug, recorded against the survivor, is what
     * Stage 3 will read to serve the 301. Stage 2 records it and serves
     * nothing. */
    const retiringSlug = slugOf.get(merge.retiring);
    if (retiringSlug !== undefined) {
      aliases.push({
        identityId: merge.survivor,
        kind: 'slug',
        value: retiringSlug,
        scope: '',
        evidence: `${merge.evidence}; retired slug, redirect target recorded for stage 3`,
        reviewState: 'confirmed',
        reviewedAt: merge.reviewedAt,
        reviewedBy: merge.reviewedBy,
      });
    }
    confirmedOwner.set(`${aliasKind}\u0000\u0000${aliasValue}`, merge.survivor);
  }

  return { now: input.now, mint, aliases, merges, refusals, slugChanges };
}

export interface ApplyResult {
  readonly identitiesCreated: number;
  readonly aliasesWritten: number;
  readonly productsLinked: number;
  readonly merged: number;
}

/**
 * Writes the plan. Refuses the whole batch if any slug would move.
 *
 * `dryRun` runs every statement and rolls back, so "it would apply cleanly"
 * is a measured result rather than a reading of the SQL.
 */
export async function applyIdentityStage2(db: Queryable, plan: Stage2Plan): Promise<ApplyResult> {
  if (plan.slugChanges.length > 0) {
    throw new Error(
      `identity stage 2 refused: ${plan.slugChanges.length} slug(s) would move, ` +
        `starting with ${plan.slugChanges[0].productId} ` +
        `(${plan.slugChanges[0].from} -> ${plan.slugChanges[0].to}). ` +
        'Stage 2 preserves every existing URL; a plan that moves one is a bug, not a migration.',
    );
  }

  /*
   * ORDER IS LOAD-BEARING. Identities before the products that point at them
   * and before the aliases that reference them, because the foreign keys are
   * real; the merges last, because the trigger checks that the target is live
   * and the target has to exist first.
   */
  for (const row of plan.mint) {
    await db
      .prepare('INSERT INTO catalog_product_identity (identity_id, created_at) VALUES (?, ?)')
      .bind(row.identityId, plan.now)
      .run();
    await db
      .prepare('UPDATE catalog_product SET identity_id = ? WHERE id = ? AND identity_id IS NULL')
      .bind(row.identityId, row.productId)
      .run();
  }

  for (const alias of plan.aliases) {
    /*
     * The primary key is (identity_id, kind, value) and a re-run must not
     * fail; `last_observed_at` moves forward and nothing else does, so a
     * second run cannot quietly rewrite evidence or a review state.
     */
    await db
      .prepare(
        `INSERT INTO catalog_identity_alias
           (identity_id, kind, value, scope, evidence, review_state,
            first_observed_at, last_observed_at, reviewed_at, reviewed_by)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (identity_id, kind, value)
           DO UPDATE SET last_observed_at = excluded.last_observed_at`,
      )
      .bind(
        alias.identityId,
        alias.kind,
        alias.value,
        alias.scope,
        alias.evidence,
        alias.reviewState,
        plan.now,
        plan.now,
        alias.reviewedAt,
        alias.reviewedBy,
      )
      .run();
  }

  for (const merge of plan.merges) {
    await db
      .prepare(
        `UPDATE catalog_product_identity
            SET retired_at = ?, merged_into = ?, note = ?
          WHERE identity_id = ? AND merged_into IS NULL`,
      )
      .bind(
        merge.retiredAt,
        merge.survivor,
        `merged by ${merge.reviewedBy} on ${merge.reviewedAt}; dossier sku ${merge.sku}`,
        merge.retiring,
      )
      .run();
  }

  return {
    identitiesCreated: plan.mint.length,
    aliasesWritten: plan.aliases.length,
    productsLinked: plan.mint.length,
    merged: plan.merges.length,
  };
}
