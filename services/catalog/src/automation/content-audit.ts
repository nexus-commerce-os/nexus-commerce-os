/*
 * DOES THE SITE STILL SAY WHAT IS TRUE?
 *
 * On 2026-12-20 four public claims were wrong at once (INC-0009). Every one
 * of them had been TRUE WHEN WRITTEN:
 *
 *   /faq and /how-we-rank      said 215 products; 212 were published
 *   /products                  printed "brands 1" above four manufacturers
 *   /for-developers            said "No price is served today." while serving 212
 *   /how-we-rank               demonstrated a ranking no live product supports
 *
 * Unit tests cannot catch this class of failure, because nothing in the
 * source is wrong — the CATALOGUE moved underneath prose that was accurate
 * when it shipped. The drift happens between deploys, so only something
 * that runs between deploys can see it.
 *
 * WHAT THIS IS NOT. It does not read English and judge it. It checks a
 * handful of claims that can be CHECKED, against the database the pages are
 * served from, and says plainly when it cannot check one. An audit that
 * guessed would be a fifth false claim.
 *
 * It fetches the live pages rather than reading the repository, so it sees
 * what a visitor sees: a stale deploy is itself a contradiction worth
 * raising, and reading the source would hide exactly that.
 */
import type { AlertCondition } from './watchdog.js';

/** The one shape this module needs from D1. */
export interface AuditDb {
  prepare(sql: string): {
    first<T>(): Promise<T | null>;
    all<T>(): Promise<{ results: T[] }>;
  };
}

/** Just enough of `fetch` to be substituted in a test. */
export type PageFetcher = (url: string) => Promise<{
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}>;

/** The pages that make checkable claims about the catalogue. */
export const AUDITED_PATHS = [
  '/faq',
  '/how-we-rank',
  '/products',
  '/for-developers',
  '/categories',
] as const;

/** What the database says, against which the prose is judged. */
export interface CatalogueTruth {
  readonly products: number;
  readonly merchants: number;
  readonly manufacturers: number;
  readonly pricedOffers: number;
  readonly deliveredTotalOffers: number;
}

export async function catalogueTruth(db: AuditDb): Promise<CatalogueTruth> {
  const live = await db
    .prepare(
      `SELECT generation FROM catalog_publication_generation
        WHERE status = 'live' ORDER BY generation DESC LIMIT 1`,
    )
    .first<{ generation: number }>();

  /*
   * NO LIVE GENERATION IS NOT ZERO PRODUCTS. Returning zero here would make
   * every count on every page look like a lie during a publication, which is
   * the inverse of this module's job. The caller raises an unknown instead.
   */
  if (live === null || live === undefined) {
    throw new Error('no live publication generation: the catalogue size is unknown, not zero');
  }

  const row = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM catalog_published_product
           WHERE first_generation <= ${live.generation}
             AND (last_generation IS NULL OR last_generation >= ${live.generation}))
           AS products,
         (SELECT COUNT(DISTINCT o.merchant_id) FROM catalog_merchant_offer AS o
           WHERE o.state = 'active') AS merchants,
         (SELECT COUNT(DISTINCT normalised_value) FROM catalog_classification_override
           WHERE subject = 'brand' AND normalised_value IS NOT NULL
             AND review_state <> 'rejected') AS manufacturers,
         (SELECT COUNT(*) FROM catalog_merchant_offer
           WHERE state = 'active'
             AND COALESCE(sale_price_minor, list_price_minor) IS NOT NULL) AS priced,
         (SELECT COUNT(*) FROM catalog_merchant_offer
           WHERE state = 'active' AND shipping_verified = 1 AND fees_verified = 1)
           AS delivered`,
    )
    .first<Record<string, number>>();

  if (row === null || row === undefined) throw new Error('the truth query returned no row');
  return {
    products: Number(row.products ?? 0),
    merchants: Number(row.merchants ?? 0),
    manufacturers: Number(row.manufacturers ?? 0),
    pricedOffers: Number(row.priced ?? 0),
    deliveredTotalOffers: Number(row.delivered ?? 0),
  };
}

/*
 * VISIBLE WORDS ONLY — WRITTEN AS A SCANNER, NOT A REGULAR EXPRESSION.
 *
 * Two versions of this were regular expressions, and CodeQL rejected both
 * (js/bad-tag-filter, high). It was right twice, and the second rejection
 * is the one that matters: `</script >` can be patched, but
 * `</script\t\n bar>` says the real problem is that A REGULAR EXPRESSION
 * CANNOT PARSE HTML. Patching the pattern again would be losing the
 * argument more slowly.
 *
 * So this implements the actual rule instead of approximating it. Inside a
 * raw-text element the HTML spec ends the element at `</` + the tag name +
 * whitespace, `/` or `>` — nothing else closes it, and everything up to
 * that point, including something that looks like markup, is text.
 *
 * Why it matters here and not merely in principle: anything left behind
 * arrives as PROSE. JSON-LD carries product counts, and inline page data
 * carries prices. A claim this module raises from a string no reader ever
 * saw is a false finding, and false findings are the failure mode it was
 * written to prevent.
 */
const RAW_TEXT = ['script', 'style'] as const;

function closesRawText(html: string, at: number, tag: string): boolean {
  if (!html.startsWith(`</`, at)) return false;
  const name = html.slice(at + 2, at + 2 + tag.length).toLowerCase();
  if (name !== tag) return false;
  const next = html[at + 2 + tag.length];
  /* End of input closes it too: an unterminated script has no visible text. */
  return next === undefined || next === '>' || next === '/' || /\s/.test(next);
}

function visibleText(html: string): string {
  const out: string[] = [];
  let i = 0;
  while (i < html.length) {
    const char = html[i];

    if (char !== '<') {
      out.push(char);
      i += 1;
      continue;
    }

    /* A raw-text element: skip to its real end tag, keeping none of it. */
    const opened = RAW_TEXT.find(
      (tag) =>
        html.slice(i + 1, i + 1 + tag.length).toLowerCase() === tag &&
        /[\s/>]/.test(html[i + 1 + tag.length] ?? '>'),
    );
    if (opened !== undefined) {
      /* Past the opening tag's own `>`, then to whatever closes the element. */
      let j = html.indexOf('>', i);
      if (j === -1) break;
      j += 1;
      while (j < html.length && !closesRawText(html, j, opened)) j += 1;
      i = j;
      out.push(' ');
      continue;
    }

    /* Any other tag, comment or doctype: dropped, and it separates words. */
    const close = html.indexOf('>', i);
    if (close === -1) break;
    out.push(' ');
    i = close + 1;
  }

  return out
    .join('')
    .replace(/&nbsp;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/*
 * A COUNT CLAIM: a number written next to a catalogue word.
 *
 * "212 products", "212 items in the catalogue". Not "100 parameters" and not
 * a year: the word has to be one the catalogue is measured in, and it has to
 * be adjacent.
 */
const COUNT_CLAIM = /\b(\d{2,6})\s+(products|items|listings)\b/gi;

/*
 * WHERE A BARE "N products" CAN ONLY MEAN THE WHOLE CATALOGUE.
 *
 * Found by running this audit against the live site: /categories prints
 * "Accessories 14 products", "headphone 32 products" — per-category figures,
 * every one of them correct, and every one of them a false contradiction
 * against the catalogue total. An audit that cried wolf 25 times a page is
 * how a real finding goes unread, which is the failure this module was
 * written to prevent.
 *
 * So the bare-count rule runs only on pages that make a catalogue-wide
 * claim, and /categories is checked by the labelled rule below instead.
 */
const CATALOGUE_WIDE_PATHS: readonly string[] = ['/faq', '/how-we-rank', '/for-developers'];

/*
 * A claim that LABELS ITSELF as the published total: "published 217".
 *
 * This one is safe to check anywhere, because the label says what the
 * figure is counting. It is how /categories states the catalogue size
 * beside its per-category breakdown.
 */
const LABELLED_TOTAL = /\bpublished\s+(\d{2,6})\b/gi;

export function labelledTotals(text: string): readonly number[] {
  const found: number[] = [];
  for (const match of text.matchAll(LABELLED_TOTAL)) found.push(Number(match[1]));
  return found;
}

/*
 * How far from the truth a number must be before it is called a lie.
 *
 * ZERO. A catalogue count is not an estimate, and "about 200" is not what
 * these pages say — they print an exact figure. 215 against 212 is the whole
 * incident this module exists for.
 */
export function countClaims(text: string): readonly number[] {
  const found: number[] = [];
  for (const match of text.matchAll(COUNT_CLAIM)) found.push(Number(match[1]));
  return found;
}

export interface AuditInput {
  readonly origin: string;
  readonly fetcher: PageFetcher;
  readonly truth: CatalogueTruth;
}

/**
 * Compare what the live pages say against what the database holds.
 *
 * Returns the same shape the watchdog already raises, so findings travel
 * through one alerting path rather than a second one built beside it.
 */
export async function auditPublicClaims(input: AuditInput): Promise<readonly AlertCondition[]> {
  const conditions: AlertCondition[] = [];

  for (const path of AUDITED_PATHS) {
    let text: string;
    try {
      const response = await input.fetcher(`${input.origin}${path}`);
      if (!response.ok) {
        /*
         * A PAGE THAT WILL NOT LOAD IS NOT A PAGE THAT AGREES WITH US.
         * Skipping it quietly would turn an outage into a clean audit.
         */
        conditions.push({
          key: `claim:unreachable:${path}`,
          kind: 'claim_contradicted',
          severity: 'warning',
          detail: `${path} answered HTTP ${response.status}, so its claims could not be checked`,
        });
        continue;
      }
      text = visibleText(await response.text());
    } catch (error) {
      conditions.push({
        key: `claim:unreachable:${path}`,
        kind: 'claim_contradicted',
        severity: 'warning',
        detail: `${path} could not be fetched: ${(error as Error).message}`,
      });
      continue;
    }

    /* ── a figure that says what it counts, anywhere ── */
    for (const claimed of labelledTotals(text)) {
      if (claimed !== input.truth.products) {
        conditions.push({
          key: `claim:published:${path}:${claimed}`,
          kind: 'claim_contradicted',
          severity: 'critical',
          detail:
            `${path} states ${claimed} products published; ` + `${input.truth.products} are live`,
        });
      }
    }

    /* ── a printed catalogue size that is not the catalogue size ── */
    if (CATALOGUE_WIDE_PATHS.includes(path))
      for (const claimed of countClaims(text)) {
        if (claimed !== input.truth.products) {
          conditions.push({
            key: `claim:count:${path}:${claimed}`,
            kind: 'claim_contradicted',
            severity: 'critical',
            detail:
              `${path} tells a reader there are ${claimed} products; ` +
              `${input.truth.products} are published`,
          });
        }
      }

    /*
     * ── a STATED NUMBER OF BRANDS that is not the number of brands ──
     *
     * The fault this catches is real: the published `brand` column carries
     * the ADVERTISER, so a page built from it said "brands 1" while five
     * manufacturers were classified underneath.
     *
     * THE FIRST VERSION OF THIS RULE FIRED ON THE FIXED PAGE TOO, and that
     * is the more interesting half. It matched any digit beside the word
     * "brand" and then only asked whether more than one manufacturer
     * existed — which, once the brand facet was built from the
     * classification overrides, is permanently true. So it matched the
     * facet's own "Any brand 219" row, where 219 is a count of PRODUCTS
     * under a filter and says nothing about brands at all.
     *
     * It was caught on 2026-12-29 by reproducing the audit against the live
     * site while diagnosing why every watchdog cycle was dying: this was the
     * one contradiction it found, and the page was right. An alert that is
     * permanently true is the alarm that cried wolf — main's own INC-0016 —
     * so the rule is narrowed rather than the page changed.
     *
     * Two things changed. The number must be a COUNT OF BRANDS, which in
     * English is either "1 brand" or the plural label "brands 1"; the
     * singular label form "brand 219" is a filter row, never a count. And
     * the number is now COMPARED with the manufacturers actually
     * classified, so a page that states the right number says nothing
     * wrong.
     */
    for (const match of text.matchAll(/(\d+)\s*\bbrands?\b|\bbrands\b\s*(\d+)/gi)) {
      const claimed = Number(match[1] ?? match[2]);
      if (claimed === input.truth.manufacturers) continue;
      conditions.push({
        key: `claim:brand-label:${path}:${claimed}`,
        kind: 'claim_contradicted',
        severity: 'warning',
        detail:
          `${path} states ${claimed} brand(s) while ${input.truth.manufacturers} manufacturers ` +
          `are classified across ${input.truth.merchants} merchant(s) — a figure built from ` +
          'the published brand column counts advertisers, not brands',
      });
    }

    /* ── a page that denies serving prices while prices are served ── */
    if (/\bno price (is|being) served\b/i.test(text) && input.truth.pricedOffers > 0) {
      conditions.push({
        key: `claim:no-price:${path}`,
        kind: 'claim_contradicted',
        severity: 'critical',
        detail:
          `${path} says no price is served, while ${input.truth.pricedOffers} active offers ` +
          'carry one',
      });
    }

    /*
     * ── a delivered-total ranking demonstrated on a catalogue that has none ──
     *
     * This is the subtlest of the four. The page was not lying about a
     * number; it was showing a worked example of a comparison that no live
     * product can take part in, which is a claim about the product itself.
     */
    if (
      /\bdelivered[_ -]?total[_ -]?asc\b|\blowest delivered price\b/i.test(text) &&
      input.truth.deliveredTotalOffers === 0
    ) {
      conditions.push({
        key: `claim:delivered-total:${path}`,
        kind: 'claim_contradicted',
        severity: 'warning',
        detail:
          `${path} presents ranking by delivered total, but not one active offer has both ` +
          'shipping and fees verified, so no product can be ranked that way',
      });
    }
  }

  return conditions;
}
