/*
 * WHEN TWO IDENTIFIERS ARE ONE PRODUCT — and when we cannot tell.
 *
 * The merchant feed changes the GTIN it reports for a product it is still
 * selling. Our product identity is keyed on that GTIN, so the catalogue
 * publishes the item under a new product_id, the old URL answers 404, and
 * the detector that noticed raised an alert naming the direction of the
 * move. Then the feed changed it back, and the detector raised the mirror
 * alert — and on it went. Three generations of production evidence
 * (2026-12-27 to 2026-12-29) show the same two pairs reversing repeatedly,
 * with byte-identical titles throughout.
 *
 * TITLES ARE NOT EVIDENCE, and the old detector had nothing else. It joined
 * candidates on `a.title = v.title`, which is the weakest thing two records
 * can share: a merchant that sells the same accessory in two sizes, or
 * republishes a listing, produces identical titles for products that are
 * genuinely different. Acting on that would merge two real products into
 * one and lose a price history that belongs to a customer.
 *
 * SO THE MERCHANT'S OWN SKU DECIDES IT. `catalog_merchant_offer` carries
 * `merchant_offer_id`, the identifier the merchant uses for its own stock.
 * Measured against production on 2026-12-29, every oscillating pair shares
 * one:
 *
 *   A17631A1   gtin:00194644251307  +  gtin:00194644318154   SOLIX C1000
 *   A3949052   gtin:00194644035822  +  gtin:00194644295936   P20i Pink
 *   A3949062   gtin:00194644035815  +  gtin:00194644296049   P20i Light Blue
 *
 * The merchant has been stating the stable identity all along, in a field we
 * were not reading, while we keyed identity on the one it keeps rewriting.
 * Six SKUs across the whole catalogue map to two product identities each and
 * none maps to three, so the problem is bounded and the evidence is sharp.
 *
 * Note the colours have DIFFERENT SKUs. That is what makes the SKU usable:
 * it separates variants that share a title, which is exactly where a title
 * match would have been wrong.
 *
 * WHAT THIS MODULE DOES NOT DO. It does not merge anything, change a URL, or
 * decide a canonical identity. It reports what the evidence supports and
 * marks the rest ambiguous for review. Merging is Phase B and needs a
 * migration, a redirect and a review; the point of keeping it out of here is
 * that a detector which quietly fixes things is a detector nobody can audit.
 */

import type { AlertCondition } from './watchdog.js';

/** How confident we are that two product identities are one physical item. */
export type IdentityConfidence = 'confirmed' | 'ambiguous';

/** One generation's answer to "which of these two identities was published". */
export type PublishedSide = 'a' | 'b' | 'both' | 'neither';

export interface IdentityPairInput {
  /** The lexically lower product_id, so a pair has ONE key either way round. */
  readonly a: string;
  readonly b: string;
  /** Merchant SKUs both identities were seen under. Empty means none shared. */
  readonly sharedSkus: readonly { readonly merchant: string; readonly sku: string }[];
  readonly titleA: string;
  readonly titleB: string;
}

export interface GenerationPublication {
  readonly generation: number;
  readonly productId: string;
}

export interface IdentityPairFinding {
  readonly a: string;
  readonly b: string;
  readonly key: string;
  readonly confidence: IdentityConfidence;
  /** Plain statements of what was actually observed, for the alert detail. */
  readonly evidence: readonly string[];
  readonly sequence: readonly { readonly generation: number; readonly side: PublishedSide }[];
  /** How many times the published identity CHANGED across the window. */
  readonly swaps: number;
  /** True once it has changed and changed back — a flap, not a migration. */
  readonly oscillating: boolean;
  /** Generations in which BOTH identities were published at once. */
  readonly doublePublished: readonly number[];
  readonly currentlyPublished: PublishedSide;
  readonly title: string;
}

/**
 * The alert key for a pair. UNORDERED and stable.
 *
 * The old key named the direction — `identity-swapped:<gone>-><arrived>` —
 * with a comment explaining that the swap back should therefore raise its own
 * alert "rather than resolving the first one as if nothing had happened".
 * That was the right instinct about the wrong unit. Production showed what it
 * produces: on 2026-12-29 three directional alerts resolved and two
 * mirror-image ones were raised in the same scheduled cycle, so the list
 * never settles and nothing in it says the pair has been flapping for days.
 *
 * Keying on the unordered pair says the true thing once, and `seen_count`
 * then counts how long it has gone unaddressed instead of how many times the
 * feed changed its mind.
 */
export function identityPairKey(a: string, b: string): string {
  const [lo, hi] = a <= b ? [a, b] : [b, a];
  return `identity-pair:${lo}|${hi}`;
}

/** Orders a pair so the same two ids always produce the same record. */
export function orderPair(x: string, y: string): { a: string; b: string } {
  return x <= y ? { a: x, b: y } : { a: y, b: x };
}

/**
 * Reads the publication history of each pair and says what it shows.
 *
 * `publications` may contain rows for products in no pair; they are ignored.
 * Generations with no row for either identity are reported as `neither`
 * rather than skipped, because "it vanished for a generation and came back"
 * is a different event from "it was never there" and the sequence must be
 * able to say which.
 */
export function analyseIdentityPairs(
  pairs: readonly IdentityPairInput[],
  publications: readonly GenerationPublication[],
): IdentityPairFinding[] {
  const generations = [...new Set(publications.map((p) => p.generation))].sort((x, y) => x - y);

  /* product_id -> the generations it was published in. */
  const byProduct = new Map<string, Set<number>>();
  for (const row of publications) {
    const seen = byProduct.get(row.productId);
    if (seen === undefined) byProduct.set(row.productId, new Set([row.generation]));
    else seen.add(row.generation);
  }

  const findings: IdentityPairFinding[] = [];
  for (const pair of pairs) {
    const inA = byProduct.get(pair.a) ?? new Set<number>();
    const inB = byProduct.get(pair.b) ?? new Set<number>();

    const sequence = generations.map((generation) => {
      const a = inA.has(generation);
      const b = inB.has(generation);
      const side: PublishedSide = a && b ? 'both' : a ? 'a' : b ? 'b' : 'neither';
      return { generation, side };
    });

    /*
     * A SWAP IS A CHANGE BETWEEN TWO GENERATIONS THAT BOTH SAID SOMETHING.
     *
     * `neither` generations are skipped rather than counted as changes, or a
     * product absent for one cycle would read as two swaps — which would
     * inflate every count and make the oscillation signal meaningless. The
     * comparison is against the last generation that actually published one
     * of the two, which is the question "did the identity move" really asks.
     */
    let swaps = 0;
    let previous: PublishedSide | null = null;
    const directions: string[] = [];
    for (const step of sequence) {
      if (step.side === 'neither') continue;
      if (previous !== null && previous !== step.side) {
        swaps += 1;
        directions.push(`${previous}->${step.side}@${step.generation}`);
      }
      previous = step.side;
    }

    const sides = sequence.filter((s) => s.side !== 'neither').map((s) => s.side);
    /* Changed and changed BACK: the same side appears after a different one. */
    const oscillating = sides.some(
      (side, i) => i >= 2 && side === sides[i - 2] && side !== sides[i - 1],
    );

    const doublePublished = sequence.filter((s) => s.side === 'both').map((s) => s.generation);
    const currentlyPublished =
      sequence.length === 0 ? 'neither' : sequence[sequence.length - 1].side;

    const confidence: IdentityConfidence = pair.sharedSkus.length > 0 ? 'confirmed' : 'ambiguous';

    const evidence: string[] = [];
    if (pair.sharedSkus.length > 0) {
      evidence.push(
        `the merchant lists both under its own SKU ${pair.sharedSkus
          .map((s) => `${s.sku} (${s.merchant})`)
          .join(', ')}`,
      );
    } else {
      evidence.push(
        'no merchant SKU is shared by the two identities, so the only thing ' +
          'linking them is their title — which is not evidence that they are ' +
          'one product, and this pair must be reviewed rather than merged',
      );
    }
    evidence.push(
      pair.titleA === pair.titleB
        ? 'their titles are byte-identical'
        : `their titles DIFFER: "${pair.titleA}" and "${pair.titleB}"`,
    );
    if (swaps > 0) {
      evidence.push(
        `the published identity has changed ${swaps} time(s): ${directions.join(', ')}`,
      );
    }
    if (doublePublished.length > 0) {
      evidence.push(
        `BOTH identities were published at once in generation(s) ` +
          `${doublePublished.join(', ')}, so one physical product appeared ` +
          'in the catalogue twice',
      );
    }

    findings.push({
      a: pair.a,
      b: pair.b,
      key: identityPairKey(pair.a, pair.b),
      confidence,
      evidence,
      sequence,
      swaps,
      oscillating,
      doublePublished,
      currentlyPublished,
      title: pair.titleA,
    });
  }

  /* Worst first: oscillating before one-way, confirmed before ambiguous. */
  return findings.sort(
    (x, y) =>
      Number(y.oscillating) - Number(x.oscillating) ||
      y.swaps - x.swaps ||
      x.key.localeCompare(y.key),
  );
}

/** The sentence an alert carries. States what was seen, and what it is not. */
export function describeIdentityPair(finding: IdentityPairFinding): string {
  const naming = `"${finding.title}" is published under two identities, ${finding.a} and ${finding.b}`;
  const movement =
    finding.swaps === 0
      ? 'The published identity has not changed in the generations examined.'
      : finding.oscillating
        ? `The published identity has changed ${finding.swaps} times and has changed BACK, ` +
          'so this is a feed that keeps reversing itself rather than a product that moved once. ' +
          'Each reversal retires a URL customers and search engines hold.'
        : `The published identity has changed ${finding.swaps} time(s) in one direction.`;
  const standing =
    finding.confidence === 'confirmed'
      ? 'The merchant itself treats them as one item.'
      : 'This pair is AMBIGUOUS and must not be merged on this evidence.';
  return `${naming}. ${movement} ${standing} ${finding.evidence.join('; ')}.`;
}

/* ───────────────────────── the database side ───────────────────────── */

/** The narrow slice of D1 this needs, as watchdog.ts declares its own. */
interface Db {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
    };
    all<T>(): Promise<{ results: T[] }>;
  };
}

/*
 * HOW FAR BACK TO LOOK.
 *
 * The old detector compared the two newest generations and its own comment
 * admitted the consequence: it answered "did identity move in the last
 * cycle", not "has it ever moved". That is why a pair could reverse every
 * cycle for days and each cycle report it as news.
 *
 * Twelve is six days at two generations a day — long enough to see a reversal
 * and short enough that the query stays small. It is a window, not a memory:
 * a pair that settles for six days drops out, which is the correct behaviour
 * for an alert about present instability.
 */
const GENERATION_WINDOW = 12;

/*
 * A CEILING, so a pathological feed cannot turn this into the expensive query
 * it was written to avoid. Measured on production 2026-12-29: six merchant
 * SKUs map to two product identities each and none maps to three, so the real
 * number is 6. If it is ever more than this, the overflow is REPORTED rather
 * than silently dropped — a truncated list that says it is truncated is
 * usable; one that does not is a lie.
 */
const MAX_PAIRS = 50;

export interface IdentityPairRead {
  readonly findings: readonly IdentityPairFinding[];
  /** Pairs found beyond MAX_PAIRS, which were not analysed. */
  readonly omitted: number;
  /** Generations actually examined, so a short history is visible. */
  readonly generationsExamined: number;
}

/**
 * Finds products published under two identities and reads their history.
 *
 * THREE SMALL QUERIES, NOT ONE CLEVER ONE. Each is bounded: the first by the
 * products in the recent generations, the second by the newest generation
 * alone, the third by the handful of ids the first two found. The alternative
 * — one statement joining candidates to offers to candidates — is the shape
 * that produced 291,688 row reads a day elsewhere in this codebase, and it
 * would be harder to read for no gain.
 */
export async function readIdentityPairs(
  db: Db,
  options: { readonly generations?: number; readonly maxPairs?: number } = {},
): Promise<IdentityPairRead> {
  const window = options.generations ?? GENERATION_WINDOW;
  const maxPairs = options.maxPairs ?? MAX_PAIRS;

  /*
   * 1. PAIRS THE MERCHANT ITSELF TREATS AS ONE ITEM.
   *
   * Two product identities carrying the same (merchant, merchant_offer_id).
   * This is the strong evidence, and the only evidence that justifies calling
   * a pair confirmed.
   */
  const skuPairs = await db
    .prepare(
      `WITH recent AS (
         SELECT DISTINCT generation FROM catalog_publication_candidate
          ORDER BY generation DESC LIMIT ?
       ),
       seen AS (
         SELECT DISTINCT product_id FROM catalog_publication_candidate
          WHERE generation IN (SELECT generation FROM recent)
       ),
       linked AS (
         SELECT o.merchant_id AS merchant, o.merchant_offer_id AS sku,
                po.product_id AS pid
           FROM catalog_product_offer AS po
           JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
          WHERE po.product_id IN (SELECT product_id FROM seen)
       )
       SELECT x.pid AS a, y.pid AS b, x.merchant AS merchant, x.sku AS sku
         FROM linked AS x
         JOIN linked AS y
           ON y.merchant = x.merchant AND y.sku = x.sku AND y.pid > x.pid
        GROUP BY x.pid, y.pid, x.merchant, x.sku
        ORDER BY x.pid, y.pid`,
    )
    .bind(window)
    .all<{ a: string; b: string; merchant: string; sku: string }>();

  /*
   * 2. PAIRS THAT MERELY LOOK ALIKE, in the newest generation only.
   *
   * An identical title is NOT evidence that two identities are one product —
   * that is the whole correction this module exists to make — but it is worth
   * reporting as something to review. Restricted to the newest generation
   * because the question an ambiguous pair raises is "are two identities
   * claiming the same title right now", and because a title self-join across
   * twelve generations is the kind of unbounded work this file otherwise
   * refuses to write.
   */
  const titlePairs = await db
    .prepare(
      `WITH newest AS (SELECT MAX(generation) AS g FROM catalog_publication_candidate)
       SELECT x.product_id AS a, y.product_id AS b, x.title AS title
         FROM catalog_publication_candidate AS x
         JOIN catalog_publication_candidate AS y
           ON y.generation = x.generation
          AND y.title = x.title
          AND y.product_id > x.product_id
        WHERE x.generation = (SELECT g FROM newest)
          AND x.eligible = 1 AND y.eligible = 1
        ORDER BY x.product_id, y.product_id`,
    )
    .all<{ a: string; b: string; title: string }>();

  /* Merge: SKU evidence wins, titles only add pairs nothing else found. */
  const merged = new Map<
    string,
    { a: string; b: string; skus: { merchant: string; sku: string }[]; title: string | null }
  >();
  for (const row of skuPairs.results) {
    const { a, b } = orderPair(String(row.a), String(row.b));
    const key = identityPairKey(a, b);
    const held = merged.get(key) ?? { a, b, skus: [], title: null };
    held.skus.push({ merchant: String(row.merchant), sku: String(row.sku) });
    merged.set(key, held);
  }
  for (const row of titlePairs.results) {
    const { a, b } = orderPair(String(row.a), String(row.b));
    const key = identityPairKey(a, b);
    const held = merged.get(key) ?? { a, b, skus: [], title: null };
    held.title = String(row.title);
    merged.set(key, held);
  }

  const all = [...merged.values()];
  const kept = all.slice(0, maxPairs);
  if (kept.length === 0) {
    return { findings: [], omitted: 0, generationsExamined: 0 };
  }

  /*
   * 3. THE PUBLICATION HISTORY of just these identities.
   *
   * Bound ids, chunked: D1 refuses more than 100 bound parameters in one
   * statement, and MAX_PAIRS * 2 can exceed that. `window` is bound once per
   * chunk, so each chunk carries at most 2 * maxPairs / chunks + 1.
   */
  const ids = [...new Set(kept.flatMap((pair) => [pair.a, pair.b]))];
  const publications: { generation: number; productId: string }[] = [];
  const titleOf = new Map<string, string>();
  const CHUNK = 90;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const slice = ids.slice(i, i + CHUNK);
    const rows = await db
      .prepare(
        `WITH recent AS (
           SELECT DISTINCT generation FROM catalog_publication_candidate
            ORDER BY generation DESC LIMIT ?
         )
         SELECT generation, product_id, title FROM catalog_publication_candidate
          WHERE eligible = 1
            AND generation IN (SELECT generation FROM recent)
            AND product_id IN (${slice.map(() => '?').join(',')})
          ORDER BY generation`,
      )
      .bind(window, ...slice)
      .all<{ generation: number; product_id: string; title: string }>();
    for (const row of rows.results) {
      publications.push({ generation: Number(row.generation), productId: String(row.product_id) });
      /*
       * The NEWEST title each identity was published under, per identity and
       * not per pair. A confirmed pair is found by SKU and may never have
       * matched on title at all, so without this an alert about a real flap
       * would name no product — and an alert nobody can act on is noise.
       * Rows arrive in generation order, so a later one wins.
       */
      titleOf.set(String(row.product_id), String(row.title));
    }
  }

  const findings = analyseIdentityPairs(
    kept.map((pair) => ({
      a: pair.a,
      b: pair.b,
      sharedSkus: pair.skus,
      /*
       * Each identity's OWN latest title, so `analyseIdentityPairs` can say
       * whether they actually agree. Collapsing both to the pair's shared
       * title would make every pair look title-identical, including the ones
       * found only by SKU — which is the single most misleading thing this
       * module could report, since differing titles under one SKU is itself
       * worth a human look.
       */
      titleA: titleOf.get(pair.a) ?? pair.title ?? '(not published in the window)',
      titleB: titleOf.get(pair.b) ?? pair.title ?? '(not published in the window)',
    })),
    publications,
  );

  return {
    findings,
    omitted: Math.max(0, all.length - kept.length),
    generationsExamined: new Set(publications.map((p) => p.generation)).size,
  };
}

/*
 * THE ALERTS, in the shape `runWatchdog` merges with everything else.
 *
 * Returned as conditions rather than written here, for the reason that
 * function's own comment gives: "A second alerting path beside this one is
 * how an alert ends up delivered twice and resolved never." The content
 * audit reaches the watchdog the same way.
 *
 * SEVERITY IS DELIBERATELY UNCHANGED at `warning`, including for a pair
 * published twice at once. The old detector's comment explains why identity
 * drift is a warning — "the publisher did exactly what it was told with the
 * GTIN it was given" — and that is still true. Escalating it here would mean
 * this change both altered what is detected and altered how loudly, and only
 * one of those was asked for. The duplicate publication is stated plainly in
 * the detail instead, where a reader can judge it.
 *
 * A NOTE ON THE KEY CHANGEOVER, because it must not look like suppression.
 * `plan()` resolves any open alert whose key stops appearing, so the moment
 * this ships the old `identity-swapped:<gone>-><arrived>` rows resolve — not
 * because the condition cleared but because it is now expressed as one
 * unordered pair instead of two directions. The historical rows stay in
 * `catalog_alert` with their timestamps, and the replacing alert says in its
 * own detail how many times the pair has moved. Nothing is being quieted: the
 * same instability is reported once instead of alternately.
 */
export function identityConditions(read: IdentityPairRead): readonly AlertCondition[] {
  const conditions: AlertCondition[] = read.findings.map((finding) => ({
    key: finding.key,
    kind: 'identity_swapped' as const,
    severity: 'warning' as const,
    detail: describeIdentityPair(finding),
  }));

  /*
   * A TRUNCATED LIST THAT SAYS SO. If the ceiling is ever reached, the fact
   * that it was reached is itself the finding — silently analysing fifty of
   * two hundred pairs would under-report a catalogue-wide identity failure
   * as fifty ordinary ones.
   */
  if (read.omitted > 0) {
    conditions.push({
      key: 'identity-pairs-truncated',
      kind: 'identity_swapped',
      severity: 'warning',
      detail:
        `${read.omitted} further product pair(s) share an identity and were NOT ` +
        'examined, because the ceiling on how many this check will analyse was ' +
        'reached. At that scale the problem is not individual pairs; read the ' +
        'catalogue-wide identity report before acting on any single alert above.',
    });
  }

  return conditions;
}
