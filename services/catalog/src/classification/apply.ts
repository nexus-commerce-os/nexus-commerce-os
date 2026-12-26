/*
 * RECORDING A CLASSIFICATION DECISION, FOR EVERY PRODUCT, EVERY TIME.
 *
 * Not a migration and not a one-off repair script. Running the rules is a
 * normal operation that happens again whenever the rules change or the
 * catalogue grows, and it must be safe to run twice: the second run of an
 * unchanged rule set rewrites nothing.
 *
 * WHAT IT WILL NOT DO:
 *   - touch catalog_merchant_offer or catalog_product. The source keeps
 *     saying what arrived. An import that cannot be replayed to the same
 *     result is not an import.
 *   - overwrite a human's decision. A reviewer who looked at a product and
 *     ruled outranks any rule, and a rule run that quietly reverted them
 *     would make review pointless. Reviewed rows are counted and skipped.
 */
import { CLASSIFY_RULES_VERSION, classifyBrand, classifyCategory } from '../public/classify.js';
import { VARIANT_RULES_VERSION, splitVariant } from '../public/variant.js';

/** Every identity the rules can decide. */
export type ClassificationSubject = 'brand' | 'category' | 'family' | 'variant';

/*
 * THE VERSION RECORDED MUST BE THE VERSION THAT DECIDED.
 *
 * rules_version exists so a stored decision can be re-judged when the rule
 * behind it changes. Writing 'classify-v1' against a variant decision would
 * make a variant row claim lineage from a rule set that never saw it, and
 * bumping the brand rules would then silently invalidate — or silently fail
 * to invalidate — every variant row.
 */
function versionFor(subject: ClassificationSubject): string {
  return subject === 'family' || subject === 'variant'
    ? VARIANT_RULES_VERSION
    : CLASSIFY_RULES_VERSION;
}

/** The one shape this module needs from D1, so tests can supply their own. */
export interface ClassifyDb {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<unknown>;
      first<T>(): Promise<T | null>;
    };
    all<T>(): Promise<{ results: T[] }>;
  };
}

export interface ApplyReport {
  /*
   * WHICH IDENTITY THIS REPORT IS ABOUT. A run returns one report per
   * subject, and before this field they were told apart only by their
   * position in the array — so an operator reading "written: 0" in the
   * log could not tell which identity had stopped being decided.
   */
  readonly subject: ClassificationSubject;
  readonly rulesVersion: string;
  readonly considered: number;
  readonly written: number;
  readonly unchanged: number;
  readonly skippedReviewed: number;
  readonly resolved: number;
  readonly unresolved: number;
}

/*
 * FAMILY AND VARIANT COME FROM THE SAME SPLIT, so they cannot contradict
 * each other: a product with a family always has the variant that was
 * taken off it, and a title the rule declined to split yields neither.
 *
 * They are stored as two rows because they are two identities a reviewer
 * may rule on separately — "this IS a colour but the family is wrong" is
 * a real correction — and because the override table is keyed
 * (subject, product_id).
 */
function decide(
  subject: ClassificationSubject,
  product: ProductRow,
  categories: readonly string[],
): {
  readonly value: string | null;
  readonly basis: 'rule' | 'unresolved';
  readonly evidence: string;
  readonly reasonCode: string;
} {
  if (subject === 'brand') return classifyBrand(product.title, product.brand);
  if (subject === 'category')
    return classifyCategory(product.title, product.category_slug, categories);
  const split = splitVariant(product.title ?? '');
  const value = subject === 'family' ? split.family : split.variant;
  return {
    value,
    basis: value === null ? 'unresolved' : 'rule',
    evidence: split.evidence,
    reasonCode: split.reasonCode,
  };
}

/*
 * The ORIGINAL value this decision replaces, kept so a correction can
 * always be read back against what arrived.
 *
 * Family and variant have no source field at all — the merchant sends no
 * family key and not one of the 212 offers carries an MPN — so the source
 * is the title the split was read from. Recording null instead would lose
 * the only thing the decision was derived from.
 */
function sourceValueFor(subject: ClassificationSubject, product: ProductRow): string | null {
  if (subject === 'brand') return product.brand;
  if (subject === 'category') return product.category_slug;
  return product.title;
}

interface ProductRow {
  readonly id: string;
  readonly title: string | null;
  readonly brand: string | null;
  readonly category_slug: string | null;
}

/**
 * Run the rules over every product and record what they conclude.
 *
 * `now` is injected rather than read, because a decision's timestamp is
 * evidence and evidence that changes when you re-run the test is not
 * evidence.
 */
export async function applyClassifications(
  db: ClassifyDb,
  options: { now: Date; subject?: ClassificationSubject },
): Promise<readonly ApplyReport[]> {
  const products = (
    await db
      .prepare(`SELECT id, title, brand, category_slug FROM catalog_product`)
      .all<ProductRow>()
  ).results;

  const categories = (
    await db
      .prepare(
        `SELECT DISTINCT category_slug AS slug FROM catalog_product
          WHERE category_slug IS NOT NULL AND category_slug <> ''`,
      )
      .all<{ slug: string }>()
  ).results.map((row) => row.slug);

  const subjects: readonly ClassificationSubject[] =
    options.subject === undefined ? ['brand', 'category', 'family', 'variant'] : [options.subject];

  const reports: ApplyReport[] = [];
  for (const subject of subjects) {
    /*
     * Existing decisions are read ONCE. The alternative — asking per product
     * whether a row exists — is one read per product per run, which on a
     * catalogue of any size is the dominant cost of the whole operation.
     */
    const existing = new Map<
      string,
      { value: string | null; version: string; state: string; basis: string }
    >();
    const rows = (
      await db
        .prepare(
          `SELECT product_id, normalised_value, rules_version, review_state, basis
             FROM catalog_classification_override WHERE subject = ?`,
        )
        .bind(subject)
        .all<Record<string, unknown>>()
    ).results;
    for (const row of rows) {
      existing.set(String(row.product_id), {
        value:
          row.normalised_value === null || row.normalised_value === undefined
            ? null
            : String(row.normalised_value),
        version: String(row.rules_version),
        state: String(row.review_state),
        basis: String(row.basis),
      });
    }

    let written = 0;
    const version = versionFor(subject);
    let unchanged = 0;
    let skippedReviewed = 0;
    let resolved = 0;
    let unresolved = 0;

    for (const product of products) {
      const decision = decide(subject, product, categories);

      if (decision.basis === 'unresolved') unresolved += 1;
      else resolved += 1;

      const prior = existing.get(product.id);

      /*
       * A HUMAN'S DECISION IS NOT OVERWRITTEN BY A RULE.
       *
       * 'automatic' means a machine decided and nobody has checked. Anything
       * else means somebody looked, and a rule re-run that silently reverted
       * them would turn review into theatre.
       */
      if (prior !== undefined && prior.state !== 'automatic') {
        skippedReviewed += 1;
        continue;
      }

      if (
        prior !== undefined &&
        prior.value === decision.value &&
        prior.version === version &&
        prior.basis === decision.basis
      ) {
        unchanged += 1;
        continue;
      }

      await db
        .prepare(
          `INSERT INTO catalog_classification_override
             (id, subject, product_id, source_value, normalised_value, basis,
              evidence, rules_version, reason_code, review_state, decided_by, decided_at)
           VALUES (?,?,?,?,?,?,?,?,?,'automatic',?,?)
           ON CONFLICT (subject, product_id) DO UPDATE SET
             source_value = excluded.source_value,
             normalised_value = excluded.normalised_value,
             basis = excluded.basis,
             evidence = excluded.evidence,
             rules_version = excluded.rules_version,
             reason_code = excluded.reason_code,
             decided_by = excluded.decided_by,
             decided_at = excluded.decided_at`,
        )
        .bind(
          `${subject}:${product.id}`,
          subject,
          product.id,
          sourceValueFor(subject, product),
          decision.value,
          decision.basis,
          decision.evidence,
          version,
          decision.reasonCode,
          `rule:${version}`,
          options.now.toISOString(),
        )
        .run();
      written += 1;
    }

    reports.push({
      subject,
      rulesVersion: version,
      considered: products.length,
      written,
      unchanged,
      skippedReviewed,
      resolved,
      unresolved,
    });
  }
  return reports;
}
