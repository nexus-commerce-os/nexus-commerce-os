/*
 * THE PUBLIC READ PATH — the only code allowed to answer "what is published?".
 *
 * ONE PLACE, ON PURPOSE. Every query here resolves the publication pointer and
 * then filters by generation interval:
 *
 *     first_generation <= :live AND (last_generation IS NULL OR last_generation >= :live)
 *
 * Getting that wrong exposes rows that were deliberately withheld —
 * unapproved merchants, quarantined records, a half-built generation. So the
 * filter exists exactly once, in `LIVE_WINDOW` below, and every function here
 * uses it. A second copy somewhere else is the defect this file is shaped to
 * prevent, which is also why the website must call this rather than write its
 * own SQL.
 *
 * NO WRITES. Nothing in this file writes, and nothing takes a decision. It
 * reads what publication already decided.
 */
import type { D1Like } from '../store/d1/d1-client';
import { exactInteger } from '../store/d1/d1-client';
import type { Money } from '../money';
import type { ItemCondition } from '../offer';
import { type ProductSort, orderByFor } from './sort.js';

/**
 * The interval filter. Both placeholders bind the live generation.
 *
 * Written once and interpolated into every query below rather than repeated,
 * because a typo in a repetition would be a disclosure rather than a bug.
 */
const LIVE_WINDOW = 'first_generation <= ? AND (last_generation IS NULL OR last_generation >= ?)';

/*
 * EVERY PRICE WE QUOTE IN PUBLIC BELONGS TO AN APPROVED MERCHANT.
 *
 * The offers query has always joined these two tables and filtered on
 * `relationship = 'approved'`. The three readers of PRICE HISTORY did not —
 * `bySlug`'s chart, `observedHighs`, and `priceDrops` all went straight from
 * catalog_offer_price_history to catalog_product_offer and never asked whose
 * offer it was.
 *
 * Nothing leaked, because production has exactly one merchant and it is
 * approved. The failure was waiting for the second one. A seller held at
 * `pending` while their application is decided would have been absent from
 * the offers list — correctly — and simultaneously present in the price
 * chart as "Lowest recorded USD 9.99", in the "we recorded X" line on the
 * detail page, and in a verified-drop badge on their card. We would have
 * been publishing a price from a merchant we are not authorised to send
 * anybody to, and attributing it to our own observation.
 *
 * Found by writing the two-merchant readiness test BEFORE a second merchant
 * existed, which is the only time this was ever going to be cheap to fix.
 */
const APPROVED_HISTORY_JOIN = `JOIN catalog_merchant_offer AS ho ON ho.id = h.offer_id
           JOIN catalog_merchant AS hm ON hm.id = ho.merchant_id`;
const APPROVED_HISTORY_WHERE = "hm.relationship = 'approved'";

/*
 * THE CATEGORY A LISTING MUST USE, which is not always the one the feed sent.
 *
 * `catalog_classification_override` exists because the merchant's own
 * category field is wrong often enough to matter. The correction layer writes
 * a decision per product per cycle, and the DETAIL page has always applied it
 * — but every LISTING read `category_slug` straight off the published row, so
 * the two surfaces disagreed in public:
 *
 *   /products/<the bracelet>            said "Products > Accessories"
 *   /products/category/accessories      did not contain it
 *   /products/category/home-theater-projectors  did
 *
 * A visitor who clicked the breadcrumb on a product's own page arrived at a
 * listing that denied the product was there. Applying the correction in ONE
 * place — here, where rows are read — is what stops a future surface from
 * forgetting to, which is how this happened in the first place.
 *
 * THREE CASES, AND THEY ARE NOT THE SAME:
 *   no override row          the feed's value stands. A product published
 *                            before the classifier has seen it is not
 *                            uncategorised; nobody has ruled yet.
 *   override with a value    that value, and only it.
 *   override with NULL       PUBLISH NOTHING. Not "fall back to the feed" —
 *                            falling back is the behaviour the table exists
 *                            to stop. The product is uncategorised.
 *
 * A REJECTED decision is skipped entirely, so the feed's value stands again:
 * a reviewer who rejects a correction is saying the original was right. The
 * schema already forbids a rejected row from carrying a value, so this is the
 * second line of that defence, matching `variantSiblings`.
 */
const CATEGORY_OVERRIDE_JOIN = (alias: string) =>
  `LEFT JOIN catalog_classification_override AS category_ov
     ON category_ov.product_id = ${alias}.product_id
    AND category_ov.subject = 'category'
    AND category_ov.review_state <> 'rejected'`;

const EFFECTIVE_CATEGORY = (alias: string) =>
  `CASE WHEN category_ov.product_id IS NULL
        THEN ${alias}.category_slug
        ELSE category_ov.normalised_value END`;

/*
 * THE BRAND A FILTER MUST USE — AND WHY IT HAS NO FALLBACK.
 *
 * EFFECTIVE_CATEGORY falls back to the published row's own column when no
 * decision was recorded. The brand equivalent MUST NOT, and the asymmetry is
 * the whole point.
 *
 * Measured on the live catalogue: `catalog_published_product.brand` reads
 * "Soundcore" for all 217 rows, because the feed's brand field carries the
 * ADVERTISER, not the maker. The resolved decisions are soundcore 116,
 * Anker 62, eufy 9, Nebula 1, AnkerWork 1 — and 28 with no decision at all.
 *
 * A fallback would file those 28 under "Soundcore", which is not a weaker
 * answer than the override but a different and wrong one, invented to make a
 * facet look complete. A product with no brand decision matches NO brand
 * filter, and is found without one.
 */
const BRAND_OVERRIDE_JOIN = (alias: string) =>
  `LEFT JOIN catalog_classification_override AS brand_ov
     ON brand_ov.product_id = ${alias}.product_id
    AND brand_ov.subject = 'brand'
    AND brand_ov.review_state <> 'rejected'`;

const EFFECTIVE_BRAND = 'brand_ov.normalised_value';

/*
 * THE LIVE GENERATION, AS A LITERAL, SO AN AGGREGATE CAN BE BOUNDED BY IT.
 *
 * Every join below aggregates `catalog_merchant_offer` per product. Written
 * without this, each one aggregates offers for EVERY product the catalogue
 * has ever published, then throws almost all of it away against a 218-row
 * live window. Measured with `wrangler d1 insights` on 2026-12-29, the two
 * facet statements carrying ITEM_PRICE_JOIN read 7,302 and 3,448 rows per
 * run — 291,688 rows a day over 60 runs, against offer tables of a few
 * hundred rows.
 *
 * WHY A LITERAL AND NOT A BINDING. The joins are interpolated ahead of the
 * WHERE clause, so a bound parameter here would have to be bound BEFORE the
 * clause's own and before ORDER BY's, across five call sites. This file
 * already warns what that costs: "Getting that order wrong binds a date into
 * a LIKE and returns nothing, silently." A validated integer carries no
 * injection surface, so it is spelled into the SQL instead and the bind lists
 * are left exactly as they were.
 *
 * WHY NOT READ THE POINTER IN THE SUBQUERY. Because then the aggregate and
 * the outer WHERE could answer different generations if the pointer moved
 * between them — the precise failure the single memoised `live` exists to
 * prevent. One instance answers one generation, this included.
 */
const generationLiteral = (live: number): string => {
  if (!Number.isSafeInteger(live) || live < 0) {
    throw new Error(`live generation must be a non-negative safe integer, got ${String(live)}`);
  }
  return String(live);
};

/*
 * The product_ids in the live window, for an IN (...) inside an aggregate.
 *
 * Equivalence: every statement using these joins LEFT JOINs them on
 * product_id and filters the outer table by LIVE_WINDOW unconditionally
 * (`filterClause` puts it in `where[0]`, always). A group this removes could
 * therefore never have matched a surviving outer row, and no live product's
 * group is removed — so no matched row changes and no row that was
 * NULL-extended stops being.
 */
const LIVE_PRODUCT_IDS = (live: number): string => {
  const gen = generationLiteral(live);
  return `SELECT lw.product_id FROM catalog_published_product AS lw
             WHERE lw.first_generation <= ${gen}
               AND (lw.last_generation IS NULL OR lw.last_generation >= ${gen})`;
};

/*
 * THE ITEM PRICE, IN SQL, SO IT CAN BE FILTERED BEFORE PAGINATION.
 *
 * This reproduces lowestItemPrices() exactly — same sale-beats-list rule,
 * same approved-merchant restriction, same per-product minimum. A second
 * spelling of one rule is a thing this file otherwise avoids; it exists
 * because a price filter applied in TypeScript after the page is cut would
 * filter 48 rows and report the total as 217.
 *
 * `currencies` travels with the figure deliberately. A product whose offers
 * span two currencies has NO lowest item price — the MIN() would have
 * compared two different units — so it must be excluded from a price range
 * rather than silently ranked inside one.
 */
const ITEM_PRICE_JOIN = (alias: string, live: number) =>
  `LEFT JOIN (
      SELECT po.product_id AS product_id,
             MIN(CASE
                   WHEN o.sale_price_minor IS NOT NULL
                    AND o.sale_price_minor < o.list_price_minor
                   THEN o.sale_price_minor
                   ELSE o.list_price_minor
                 END) AS item_minor,
             COUNT(DISTINCT o.currency) AS currencies,
             MIN(o.currency) AS currency
        FROM catalog_product_offer AS po
        JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
        JOIN catalog_merchant AS m ON m.id = o.merchant_id
       WHERE o.state = 'active' AND m.relationship = 'approved'
         AND po.product_id IN (${LIVE_PRODUCT_IDS(live)})
       GROUP BY po.product_id
    ) AS ip ON ip.product_id = ${alias}.product_id`;

/*
 * STOCK, WITH "WE DO NOT KNOW" AS A FIRST-CLASS ANSWER.
 *
 * `stated` counts the offers that actually said something. A product no
 * offer described is UNKNOWN, and unknown is never in stock — the same rule
 * this site applies to shipping, for the same reason.
 */
const AVAILABILITY_JOIN = (alias: string, live: number) =>
  `LEFT JOIN (
      SELECT po.product_id AS product_id,
             SUM(CASE WHEN LOWER(o.availability) = 'in_stock' THEN 1 ELSE 0 END) AS in_stock,
             SUM(CASE WHEN LOWER(o.availability) = 'out_of_stock' THEN 1 ELSE 0 END) AS out_of_stock,
             SUM(CASE WHEN o.availability IS NOT NULL AND o.availability <> '' THEN 1 ELSE 0 END) AS stated
        FROM catalog_product_offer AS po
        JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
        JOIN catalog_merchant AS m ON m.id = o.merchant_id
       WHERE o.state = 'active' AND m.relationship = 'approved'
         AND po.product_id IN (${LIVE_PRODUCT_IDS(live)})
       GROUP BY po.product_id
    ) AS av ON av.product_id = ${alias}.product_id`;

/**
 * The three availability states, as SQL predicates.
 *
 * `unknown` is "no offer said", NOT "nothing is in stock". A product whose
 * offers are all out of stock IS out of stock, which is knowledge; a product
 * nobody described is unknown, which is not.
 */
const AVAILABILITY_WHERE: Readonly<Record<string, string>> = {
  in_stock: 'COALESCE(av.in_stock, 0) > 0',
  out_of_stock: 'COALESCE(av.in_stock, 0) = 0 AND COALESCE(av.out_of_stock, 0) > 0',
  unknown: 'COALESCE(av.stated, 0) = 0',
};

/*
 * THE PRODUCTS WITH A VERIFIED PRICE DROP — the SAME rule priceDrops() uses.
 *
 * Reusing it rather than writing a second "is this a drop" test is the point:
 * two rules for one claim is how a filter and a page come to disagree about
 * whether we watched a price fall. This is priceDrops() without the ordering,
 * the limit, or the columns a card needs — only the question of membership.
 */
const DROPPED_JOIN = (alias: string, live: number) =>
  `LEFT JOIN (
      WITH eff AS (
        SELECT po.product_id AS pid,
               h.observed_at AS seen,
               COALESCE(h.sale_price_minor, h.list_price_minor) AS minor
          FROM catalog_offer_price_history AS h
          JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
          ${APPROVED_HISTORY_JOIN}
         WHERE COALESCE(h.sale_price_minor, h.list_price_minor) IS NOT NULL
           AND ${APPROVED_HISTORY_WHERE}
           AND po.product_id IN (${LIVE_PRODUCT_IDS(live)})
      ),
      /*
       * ONE PASS, NOT ONE PASS PER PRODUCT — the same fix priceDrops() got,
       * applied to the filter that says it shares priceDrops()' rule.
       *
       * The HAVING clause here was
       *
       *   HAVING MAX(e.minor) > (SELECT x.minor FROM eff AS x
       *                           WHERE x.pid = e.pid
       *                           ORDER BY x.seen DESC LIMIT 1)
       *
       * which SQLite re-evaluates for every group. Measured on production
       * with wrangler d1 insights on 2026-12-31: this one statement read
       * 873,316 rows in a rolling day across 119 calls — 7,339 rows PER CALL
       * against the 875-row catalog_offer_price_history, the 256-row
       * catalog_product_offer and the 236-row catalog_published_product it
       * touches. Five times every row of every table it reads, to answer one
       * yes-or-no question per product. It was 49.6% of every row this
       * database read that day.
       *
       * priceDrops() was rewritten with window functions on 2026-12-29 and
       * this was not, even though the comment above says in so many words
       * that it is the same rule. One rule, two spellings, and only one of
       * them was fixed.
       *
       * AND IT NOW AGREES WITH THE PAGE IN THE CASE THAT USED TO DIVIDE THEM.
       * When a product's two most recent observations share an instant,
       * ORDER BY seen DESC LIMIT 1 took ONE of them, arbitrarily. The page
       * joins its "latest" CTE, which keeps BOTH, so a product the page lists
       * as dropped could be absent from the drops FILTER depending on which
       * tied row SQLite happened to pick. MIN(minor) among the latest-seen
       * rows is what the page's join actually tests, so this is now the same
       * question and not merely a similar one.
       */
      ranked AS (
        SELECT pid, minor, seen,
               MAX(seen)  OVER (PARTITION BY pid) AS max_seen,
               MAX(minor) OVER (PARTITION BY pid) AS max_minor
          FROM eff
      )
      SELECT pid AS product_id
        FROM ranked
       WHERE seen = max_seen
       GROUP BY pid
      HAVING MAX(max_minor) > MIN(minor)
    ) AS dr ON dr.product_id = ${alias}.product_id`;

/** One line of a product sitemap: the page, and when it last really changed. */
export interface SitemapEntry {
  readonly slug: string;
  readonly lastModified: string | null;
}

/**
 * The columns the list page needs, denormalised so a listing needs no join
 * for anything but the correction layer.
 *
 * `category_slug` is the CORRECTED value under its original name, so every
 * caller that already read `category_slug` gets the corrected one without
 * knowing this exists. That is deliberate: the previous arrangement asked
 * each renderer to remember to apply the override, and one of them forgot
 * in public.
 */
/*
 * ONE GTIN IS NOT ONE THING ON OFFER.
 *
 * A used unit and a new unit carry the same barcode and are not the same
 * purchase. Printing "USD 24.99" beside "USD 5.99" with nothing between them
 * compares two different products and calls the difference a saving, which is
 * the exact shape of claim this project exists to refuse.
 *
 * So a figure presented as THE product's price describes the best condition
 * actually on offer, and the condition travels with it so the page can name
 * it. Offers in other conditions are still listed -- hiding a seller would
 * misrepresent who sells this -- they simply do not set the headline.
 *
 * The guard refuses any feed row whose condition is not one of these three
 * (`invalid-condition`), so there is no unknown case to handle here.
 */
const CONDITION_RANK: Readonly<Record<ItemCondition, number>> = {
  new: 0,
  refurbished: 1,
  used: 2,
};

/** The best condition in a set, or null when the set is empty. */
function bestConditionOf(conditions: readonly ItemCondition[]): ItemCondition | null {
  let best: ItemCondition | null = null;
  for (const condition of conditions) {
    if (best === null || CONDITION_RANK[condition] < CONDITION_RANK[best]) best = condition;
  }
  return best;
}

/**
 * A price together with the condition it is the price OF.
 *
 * The two travel as one value because they are one fact. An earlier version
 * returned the figure alone and left the caller to find the condition, which
 * is how a page ends up printing a used unit's price under a new unit's name.
 */
export interface PricedCondition {
  readonly price: Money;
  readonly condition: ItemCondition;
}

const LIST_COLUMNS = (alias: string) =>
  [
    `${alias}.product_id`,
    `${alias}.slug`,
    `${alias}.title`,
    `${alias}.brand`,
    `${EFFECTIVE_CATEGORY(alias)} AS category_slug`,
    `${alias}.data_verified_at`,
    `${alias}.from_price_minor`,
    `${alias}.from_currency`,
    `${alias}.offer_count`,
  ].join(', ');

export interface FamilyVariant {
  readonly productId: string;
  readonly slug: string;
  readonly title: string;
  /** The colourway or size, as the splitter resolved it. Null when unnamed. */
  readonly variant: string | null;
  /** NOT a delivered cost. The same item-price rule the listing uses. */
  readonly itemPrice: Money | null;
  readonly imageUrl: string | null;
}

export interface ProductFamily {
  readonly family: string;
  readonly variantCount: number;
  /** Null where the priced variants do not agree on one currency. */
  readonly fromItemPrice: Money | null;
  readonly toItemPrice: Money | null;
  /** How many variants the range actually covers; may be fewer than all. */
  readonly pricedVariantCount: number;
  readonly heroSlug: string;
  readonly heroImage: string | null;
  readonly variants: readonly FamilyVariant[];
}

/**
 * What the sidebar may offer, and how many products each choice would leave.
 *
 * Every tally is computed under the OTHER active filters but not its own, so
 * the brand list beside "Anker" still shows what soundcore would give. The
 * alternative — obeying every filter including the one being tallied — makes
 * each unselected option read 0 and turns the sidebar into a list of dead
 * ends.
 *
 * A dimension with ONE value is reported as such rather than hidden here.
 * Whether to draw a control is the caller's decision; this says what is
 * true, and on the live catalogue what is true is that all 217 products are
 * in stock and priced in USD.
 */
export interface CatalogueFacets {
  readonly total: number;
  /** Resolved brands only. `undecided` is the count with no brand decision. */
  readonly brands: readonly { readonly brand: string; readonly count: number }[];
  readonly brandUndecided: number;
  readonly categories: readonly { readonly slug: string; readonly count: number }[];
  readonly categoryless: number;
  readonly availability: readonly { readonly state: string; readonly count: number }[];
  readonly drops: number;
  /**
   * The price window the current result set actually spans, per currency.
   * More than one entry means a range control must name its currency or say
   * nothing — there is no rate here to collapse them.
   */
  readonly price: readonly {
    readonly currency: string;
    readonly minMinor: number;
    readonly maxMinor: number;
    readonly count: number;
  }[];
}

export interface PublishedProduct {
  readonly productId: string;
  readonly slug: string;
  readonly title: string;
  readonly brand: string | null;
  readonly categorySlug: string | null;
  /** Shown to the visitor. The newest offer confirmation behind this row. */
  readonly dataVerifiedAt: string;
  /**
   * The cheapest VERIFIED delivered cost, or null.
   *
   * Null is the normal case today and must be rendered as "shipping not
   * stated" rather than as a missing price — an item price shown where a
   * delivered cost belongs is the half-truth the catalogue refuses to publish.
   */
  readonly fromPrice: Money | null;
  /**
   * The lowest ITEM price a merchant has actually published for this product,
   * or null.
   *
   * NOT a delivered cost and never to be rendered as one: it excludes
   * shipping and fees, exactly like `itemPrice()` in offer.ts, whose rule it
   * reproduces in SQL. It exists because a listing that showed only
   * `fromPrice` showed NO price at all for the whole live catalogue — every
   * card read "Shipping not stated" and nothing else, while the product's own
   * page stated the merchant's price. Refusing to publish a delivered total
   * nobody stated is right; refusing to show the price that WAS published is
   * a different thing, and it made the listing less honest rather than more.
   *
   * Read live from the offers rather than denormalised into the published row,
   * so a card cannot quote a price the product page contradicts.
   *
   * Null where no active offer of an approved merchant carries a price, and
   * null where those offers disagree about the currency — there is no
   * authorised exchange rate in this system, so there is no lowest.
   */
  /**
   * A PRODUCT PHOTOGRAPH WE ARE ACTUALLY LICENSED TO SHOW, or null.
   *
   * Null is the default and the safe state. 216 of 217 active offers carry
   * an image URL and this field stays null for every one of them until the
   * merchant's row in `catalog_source_permission` says `eligible` with
   * `images_permitted = 1` — a verdict written from the advertiser's own
   * contract, not from the fact that a URL responds.
   *
   * The gate is in the SQL and not in the renderer, so there is no code path
   * that can show an unlicensed image by forgetting to check.
   */
  readonly imageUrl: string | null;
  readonly fromItemPrice: Money | null;
  /**
   * The condition `fromItemPrice` is the price OF, or null where there is no
   * price.
   *
   * Almost always `new`, and it is surfaced anyway: the one time it is not,
   * a card printing a used unit's price under the product's name is a
   * comparison between two different things. `cardPrice` names it whenever
   * it is not `new`.
   */
  readonly fromItemCondition: ItemCondition | null;
  readonly offerCount: number;
}

export interface Page<T> {
  readonly items: readonly T[];
  /** Total matching the filters, for pagination. */
  readonly total: number;
  readonly limit: number;
  readonly offset: number;
  /** The generation these rows came from. Lets a caller detect a move. */
  readonly generation: number | null;
}

export interface ListQuery {
  readonly category?: string | null;
  /**
   * The RESOLVED brand, matched case-insensitively against the recorded
   * decision — never the published row's brand column, which carries the
   * advertiser. See BRAND_OVERRIDE_JOIN.
   */
  readonly brand?: string | null;
  /** Free text. Matched against the denormalised search column. */
  readonly q?: string | null;
  /**
   * An item-price window in minor units, with the currency it is expressed
   * in. The currency is REQUIRED for a bound to apply: "under 50" means
   * nothing until it says under 50 of what, and this project holds no rate
   * with which to span two units.
   */
  readonly minItemPriceMinor?: number | null;
  readonly maxItemPriceMinor?: number | null;
  readonly priceCurrency?: string | null;
  /** 'in_stock' | 'out_of_stock' | 'unknown'. Unknown is never in stock. */
  readonly availability?: string | null;
  /** Only products whose price we have actually watched fall. */
  readonly onlyDrops?: boolean;
  readonly limit?: number;
  readonly offset?: number;
  readonly sort?: ProductSort;
}

/*
 * EVERY JOIN A FILTER MAY NEED, SPELLED ONCE.
 *
 * The count query and the page query must see the SAME rows or the pager
 * lies — "217 results" over a page of 48 filtered differently is a bug a
 * visitor only finds on page 5. They are two statements, so the joins are
 * one constant rather than two lists that drift.
 *
 * All LEFT joins: a query with no price bound reads the rows it always did.
 */
const FILTER_JOINS = (
  live: number,
  need: { price?: boolean; stock?: boolean; drops?: boolean } = {},
): string =>
  [
    CATEGORY_OVERRIDE_JOIN('catalog_published_product'),
    BRAND_OVERRIDE_JOIN('catalog_published_product'),
    need.price === true ? ITEM_PRICE_JOIN('catalog_published_product', live) : '',
    need.stock === true ? AVAILABILITY_JOIN('catalog_published_product', live) : '',
    need.drops === true ? DROPPED_JOIN('catalog_published_product', live) : '',
  ]
    .filter((join) => join !== '')
    .join('\n           ');

/**
 * Which of the optional joins a query actually needs.
 *
 * AN ORNAMENT MUST NOT BE ABLE TO TAKE THE PAGE DOWN WITH IT.
 *
 * The first version joined all five unconditionally, which put the price-drop
 * CTE — a scan of every price-history row — into the ordinary unfiltered
 * listing. An existing test caught it: the suite breaks the drop query on
 * purpose and requires the catalogue to render anyway, because a missing
 * badge is a missing ornament and not a 500. Joined unconditionally, the
 * ornament had become load-bearing and the page returned 503.
 *
 * So each join is present only when something asks a question that needs it.
 * The unfiltered listing runs exactly the two joins it ran before this
 * feature existed.
 */
const JOINS_FOR = (query: ListQuery): { price: boolean; stock: boolean; drops: boolean } => ({
  price:
    (query.minItemPriceMinor !== null && query.minItemPriceMinor !== undefined) ||
    (query.maxItemPriceMinor !== null && query.maxItemPriceMinor !== undefined),
  stock: Boolean(query.availability),
  drops: query.onlyDrops === true,
});

/** 48 rows is one screen of cards; 100 is the ceiling a URL may ask for. */
const DEFAULT_LIMIT = 48;
const MAX_LIMIT = 100;

export interface PublicOffer {
  readonly offerId: string;
  readonly merchantId: string;
  readonly merchantName: string | null;
  readonly merchantOfferId: string;
  readonly itemPrice: Money;
  /*
   * THE MERCHANT'S OWN LIST PRICE, AS A CLAIM — never as a saving.
   *
   * `itemPrice` is what you pay. This is what the merchant says the price
   * would otherwise be, and 155 of 212 live offers state one above what
   * you pay. It is surfaced so a reader can SAY whose claim it is, which
   * is the only reason it may appear at all: struck through beside the
   * price it would be our claim, made silently.
   *
   * Null when the feed states none, or states one at or below the payable
   * price — neither is a reduction, and a negative one is a feed fault.
   */
  readonly listPriceMinor: number | null;
  readonly availability: string;
  readonly condition: string;
  /**
   * Where the visitor is sent.
   *
   * The merchant's own affiliate URL when the relationship is APPROVED, and
   * the plain product URL otherwise — the database CHECK makes an affiliate
   * link impossible to store for an unapproved merchant, so this cannot leak
   * one by accident.
   */
  readonly destinationUrl: string;
  readonly shippingVerified: boolean;
  readonly shippingCost: Money | null;
  readonly shippingDestination: string | null;
  readonly feesVerified: boolean;
  /** Null unless every component is verified. Never a partial sum. */
  readonly deliveredTotal: Money | null;
  readonly lastSeenAt: string;
}

export interface ProductDetail extends PublishedProduct {
  readonly offers: readonly PublicOffer[];
  readonly specifications: readonly { label: string; value: string }[];
  readonly priceHistory: readonly {
    readonly offerId: string;
    readonly observedAt: string;
    readonly listPrice: Money;
    readonly salePrice: Money | null;
  }[];
}

export class PublicCatalogue {
  constructor(
    private readonly db: D1Like,
    /*
     * `pinGeneration` MUST ONLY BE SET BY A CALLER WHOSE INSTANCE LIVES FOR
     * ONE REQUEST.
     *
     * The first version of this memoised unconditionally and broke two
     * tests that were exactly right to break: the watchdog and the runner
     * hold a PublicCatalogue for their whole lifetime, and they exist to
     * notice when the live generation moves. A rollback that the read path
     * cannot see is not a rollback. So the default is unchanged — every
     * caller still reads the pointer — and the Worker, which builds a new
     * instance per request, opts in.
     */
    private readonly options: { readonly pinGeneration?: boolean } = {},
  ) {}

  /*
   * THE LIVE GENERATION IS ASKED FOR ONCE PER REQUEST, NOT ONCE PER QUERY.
   *
   * Rendering /products asked `SELECT live_generation FROM
   * catalog_publication_pointer WHERE id = 1` EIGHT TIMES — the summary, the
   * count, the page, the categories, the brands, each facet tally and the
   * families all began by asking which generation is live, and every one of
   * them paid a round trip for the same single row.
   *
   * It cannot change underneath a half-rendered page in any way the page
   * could survive anyway: a listing counted against generation 47 and paged
   * against 48 is already wrong. So one instance answers one generation, and
   * an instance lives exactly as long as one request.
   *
   * This is a cache with the lifetime of a request, which is the only
   * lifetime that needs no invalidation.
   */
  private liveGenerationOnce: Promise<number | null> | null = null;
  private cacheEpochOnce: Promise<string | null> | null = null;

  /** The generation the public is being served, or null if nothing is. */
  /*
   * WHAT A SITEMAP NEEDS, AND NOTHING ELSE.
   *
   * Two queries rather than reusing `list()`: a sitemap wants every live
   * product, in a stable order, with a date — not titles, prices, brands or
   * offer counts. At 218 products the difference is small; at the 10,000 the
   * growth targets name it is the difference between a sitemap that renders
   * and one that times out.
   *
   * THE DATE IS THE ONE WORTH EXPLAINING. `lastmod` claims "this page changed
   * then", and a date that moves when nothing changed teaches a crawler to
   * ignore it. `data_verified_at` moves every cycle — it is the newest
   * last-seen among the offers, and re-reading an unchanged feed updates it.
   * So the date here is the completion of the generation in which this row
   * OPENED, because `differs()` deliberately excludes freshness: a row is
   * re-opened only when its published content actually changed. That makes
   * this the honest answer to "when did this page last change".
   */
  async sitemapCount(): Promise<number> {
    const live = await this.liveGeneration();
    if (live === null) return 0;
    const row = await this.db
      .prepare(`SELECT COUNT(*) AS n FROM catalog_published_product WHERE ${LIVE_WINDOW}`)
      .bind(live, live)
      .first<{ n: number }>();
    return row === null || row === undefined ? 0 : exactInteger(row.n, 'sitemap count');
  }

  /** One page of live products, ordered by slug so shards are stable. */
  async sitemapPage(input: {
    readonly limit: number;
    readonly offset: number;
  }): Promise<readonly SitemapEntry[]> {
    const live = await this.liveGeneration();
    if (live === null) return [];
    const limit = Math.min(Math.max(Math.trunc(input.limit), 1), 50_000);
    const offset = Math.max(Math.trunc(input.offset), 0);
    const rows = await this.db
      .prepare(
        `SELECT p.slug AS slug, COALESCE(g.completed_at, g.started_at) AS lastmod
           FROM catalog_published_product AS p
           LEFT JOIN catalog_publication_generation AS g ON g.generation = p.first_generation
          WHERE ${LIVE_WINDOW}
          ORDER BY p.slug
          LIMIT ? OFFSET ?`,
      )
      .bind(live, live, limit, offset)
      .all<{ slug: string; lastmod: string | null }>();
    return rows.results.map((row) => ({
      slug: String(row.slug),
      lastModified: row.lastmod === null || row.lastmod === undefined ? null : String(row.lastmod),
    }));
  }

  async liveGeneration(): Promise<number | null> {
    /*
     * The PROMISE is memoised, not the value. Eight callers that start
     * together would otherwise all miss an unresolved cache and issue the
     * eight queries this exists to prevent.
     */
    if (this.options.pinGeneration !== true) return this.readLiveGeneration();
    this.liveGenerationOnce ??= this.readLiveGeneration();
    return this.liveGenerationOnce;
  }

  /*
   * EVERYTHING A CACHE KEY HAS TO NOTICE, IN ONE ROW.
   *
   * The generation ALONE IS NOT ENOUGH, and assuming it was is the mistake
   * this method exists to correct. `catalog_published_product` records which
   * products are published — their identity, slug, title, category. It does
   * NOT record prices. Prices, offer states and availability live in
   * `catalog_merchant_offer` and are read live at render time, so changing a
   * price and republishing leaves the generation exactly where it was. That
   * was measured, not assumed: after an offer went from 19.00 to 9,999.00 and
   * the catalogue was republished, the live generation was still 1.
   *
   * A cache keyed on the generation alone would therefore serve a stale PRICE
   * until its entry expired — on a site whose entire proposition is that the
   * price is the merchant's real one.
   *
   * `catalog_import_run` closes it. Every price, every withdrawn offer and
   * every availability change arrives through an import, imports append one
   * row each, and nothing ever updates one. `MAX(rowid)` on an append-only
   * table is a constant-time lookup, so this costs nothing to ask.
   *
   * THE TWO THINGS A REPUBLISH CANNOT SEE, now asked for in the same row.
   *
   * `catalog_import_run` closes prices. It does not close these:
   *
   *   - `catalog_classification_override` is UPSERTED — `apply.ts` writes
   *     ON CONFLICT (subject, product_id) DO UPDATE — so an edited decision
   *     keeps its rowid and its key. Nothing about it moves except
   *     `decided_at`, so that is what is asked for. It is a seek rather than
   *     a 1,016-row walk only because migration 0023 indexes that column;
   *     before it, asking this question every render would have cost more
   *     than the staleness it prevents.
   *   - `catalog_source_permission` — the image licence — has NO WRITE PATH
   *     IN THE CODE AT ALL. A revocation is manual SQL, so there is nothing
   *     to hook: the only way to notice is to look. It is one row per
   *     merchant (two today), so looking is close to free, and the digest
   *     covers every column the licence gate reads — id, domain, verdict,
   *     images_permitted — rather than only the two that state the verdict.
   *   - `catalog_merchant` has no write path either. Suspending a programme,
   *     or pasting in a tracking url, is manual SQL in exactly the same way,
   *     and it closes the OTHER HALF OF THE IMAGE GATE:
   *     `m.relationship = 'approved' AND sp.verdict = 'eligible' AND
   *     sp.images_permitted = 1`. Asking only the licence half left a
   *     SUSPENDED merchant's photographs on the page for a whole TTL, which
   *     is the same exposure the licence question exists to prevent — the
   *     gate is an AND, so half of it is not most of it.
   *
   * WHICH MERCHANT COLUMNS, and why the list is written out.
   *
   * The digest names `id, relationship, name, destination_url,
   * affiliate_url` — every column of that table this service renders, and no
   * others. `network`, `advertiser_id` and `verified_at` are bookkeeping; a
   * change to one would mint a new epoch for a page that cannot look
   * different, which is a free miss bought for nothing. The cost of naming
   * them is that a column added to a rendered query LATER would not be
   * covered and nothing would say so, so there is a test that reads this
   * file and fails when a `m.`/`hm.` column appears in a query without
   * appearing here.
   *
   * The two url columns are NULLABLE and so are wrapped in `COALESCE(…, '')`.
   * That is not cosmetic: without it the whole concatenation for that row
   * goes NULL and `group_concat` SKIPS the row — a merchant with no tracking
   * url would simply not be watched, silently. It does mean NULL and `''` mint
   * the same digest, which is correct, because `firstUrl()` treats them the
   * same way.
   *
   * WHAT IS STILL NOT COVERED, stated rather than glossed:
   *
   *   - A decision BACKDATED by hand. `MAX(decided_at)` moves only forward,
   *     so an edit that writes an earlier timestamp than the newest row is
   *     invisible. The classifier always writes `now`; a human correcting a
   *     row by hand may not. That is the one remaining case the TTL bounds
   *     rather than eliminates.
   *
   * THE COST IS STILL ONE STATEMENT AND ABOUT SEVEN ROWS: the pointer (1),
   * the last import rowid (1), the last `decided_at` (1, via 0023's index),
   * the permission table in full (2 today) and the merchant table in full
   * (2 today). There is a test that asserts the statement count exactly,
   * because one extra statement is under every cost ceiling in the suite and
   * would not otherwise be noticed.
   *
   * THE TWO FULL SCANS ARE O(MERCHANTS), which is the one thing here that
   * does not stay free. Both tables hold one row per programme, so at a
   * hundred merchants this reads ~200 rows per render instead of ~4. At the
   * site's traffic that is still nothing, but it is the number to watch: past
   * roughly fifty merchants the right answer is a single digest row these
   * tables maintain, not two scans. That is deliberately NOT done now — it
   * means triggers, and a trigger that a migration forgets to install fails
   * silently in exactly the way INC-0002 describes, which is a worse bug than
   * the one it would save a few hundred row reads on.
   */
  async cacheEpoch(): Promise<string | null> {
    if (this.options.pinGeneration !== true) return this.readCacheEpoch();
    this.cacheEpochOnce ??= this.readCacheEpoch();
    return this.cacheEpochOnce;
  }

  private async readCacheEpoch(): Promise<string | null> {
    const row = await this.db
      .prepare(
        /*
         * FIVE SCALAR SUBQUERIES, ONE ROW, ONE ROUND TRIP. Asking them
         * separately would be five round trips for one cache key.
         *
         * `char(31)` is the unit separator: it cannot occur in a domain, a
         * verdict or an id, so the digest below can split the concatenation
         * back into rows and sort them. Without that, `group_concat` order
         * is SQLite's business and a row-order change would mint a new epoch
         * for an unchanged table — a free miss, not a wrong answer, but a
         * needless one.
         *
         * Every column concatenated is NOT NULL in the schema. If one were
         * not, SQL concatenation would make that row's whole string NULL and
         * `group_concat` would SKIP it — the row would vanish from the digest
         * silently, which is the failure mode this comment exists to name.
         */
        `SELECT (SELECT live_generation FROM catalog_publication_pointer WHERE id = 1) AS gen,
                (SELECT COALESCE(MAX(rowid), 0) FROM catalog_import_run) AS imports,
                (SELECT COALESCE(MAX(decided_at), '') FROM catalog_classification_override)
                  AS decided,
                (SELECT COALESCE(
                          group_concat(id || '|' || domain || '|' || verdict || '|' ||
                                       images_permitted, char(31)), '')
                   FROM catalog_source_permission) AS licences,
                (SELECT COALESCE(
                          group_concat(id || '|' || relationship || '|' || name || '|' ||
                                       COALESCE(destination_url, '') || '|' ||
                                       COALESCE(affiliate_url, ''), char(31)), '')
                   FROM catalog_merchant) AS merchants`,
      )
      .first<{
        gen: number | null;
        imports: number | null;
        decided: string | null;
        licences: string | null;
        merchants: string | null;
      }>();
    const generation = row?.gen;
    if (generation === null || generation === undefined) {
      /*
       * Nothing live. The caller must not cache, and priming the generation
       * memo with null is correct — it is the same answer liveGeneration()
       * would have read.
       */
      if (this.options.pinGeneration === true) this.liveGenerationOnce ??= Promise.resolve(null);
      return null;
    }
    const gen = exactInteger(generation, 'live_generation');
    /*
     * The generation memo is PRIMED here, so a page that asks for the epoch
     * and then renders does not pay for the pointer twice. One statement
     * answers both questions.
     */
    if (this.options.pinGeneration === true) this.liveGenerationOnce ??= Promise.resolve(gen);
    return [
      gen,
      exactInteger(row?.imports ?? 0, 'import runs'),
      /*
       * The classification segment is kept READABLE rather than hashed —
       * `20261129T093000000Z` — because when somebody reports a page that
       * will not refresh, the first useful question is which signal moved,
       * and a timestamp answers it from the cache key alone. Stripping the
       * punctuation is only so the segment cannot contain the `.` that
       * separates segments or anything a URL path would have to escape.
       */
      (row?.decided ?? '').replace(/[^0-9A-Za-z]/g, '') || '0',
      /*
       * TWO DIGESTS, NOT ONE OVER BOTH TABLES. Folding them together would be
       * sixteen characters shorter and would lose the only thing a cache key
       * can tell you for free: WHICH manual table moved. A page that will not
       * refresh is reported by a human, and the first question is always
       * which signal changed — the same reason the decision segment above is
       * left readable. Separate digests also mean neither table's rows can be
       * mistaken for the other's, which a shared concatenation would have to
       * guarantee with yet another separator rule.
       */
      digest(row?.licences ?? ''),
      digest(row?.merchants ?? ''),
    ].join('.');
  }

  private async readLiveGeneration(): Promise<number | null> {
    const row = await this.db
      .prepare('SELECT live_generation FROM catalog_publication_pointer WHERE id = 1')
      .first<{ live_generation: number | null }>();
    const value = row?.live_generation;
    return value === null || value === undefined ? null : exactInteger(value, 'live_generation');
  }

  /*
   * ONE DEFINITION OF "WHICH PRODUCTS MATCH", used by the page, by the count
   * beside it, and by every facet tally.
   *
   * It was inline in list(). Facets need the same predicate with ONE
   * dimension lifted out — a brand tally that obeyed the brand filter would
   * read 0 for every brand but the chosen one, turning the sidebar into a
   * list of dead ends. Writing that second predicate by hand is exactly how
   * a count and a page come to disagree, so there is one builder and `omit`
   * names the dimension to leave out.
   */
  private filterClause(
    query: ListQuery,
    live: number,
    omit: 'brand' | 'category' | 'availability' | 'price' | 'drops' | null = null,
  ): { clause: string; bind: unknown[]; phrase: string } {
    // Folded exactly as `search_text` was, so the phrase can match it.
    const phrase = query.q ? normaliseQuery(query.q) : '';
    const where: string[] = [LIVE_WINDOW];
    const bind: unknown[] = [live, live];

    if (query.category && omit !== 'category') {
      // Prefix match, so `home` also returns `home/drinkware`. The trailing
      // separator stops `home` matching `homeware`.
      const effective = EFFECTIVE_CATEGORY('catalog_published_product');
      where.push(`(${effective} = ? OR ${effective} LIKE ?)`);
      bind.push(query.category, `${escapeLike(query.category)}/%`);
    }
    if (query.brand && omit !== 'brand') {
      /*
       * The RECORDED DECISION, case-insensitively. Not `brand = ?` on the
       * published row, which was the old behaviour and which matched the
       * ADVERTISER: on the live catalogue `?brand=Soundcore` returned all
       * 217 products, the eufy doorbells and the Nebula projector included.
       * A filter that returns everything is not a filter.
       */
      where.push(`LOWER(${EFFECTIVE_BRAND}) = LOWER(?)`);
      bind.push(query.brand);
    }

    /*
     * A PRICE BOUND WITHOUT A CURRENCY IS NOT APPLIED.
     *
     * Not clamped, not guessed, not defaulted to the catalogue's commonest
     * unit — ignored, because "under 50" means nothing until it says under
     * 50 of what. `ip.currencies = 1` then keeps out any product whose own
     * offers disagree about units, which therefore has no comparable price
     * at all.
     */
    const bounded =
      (query.minItemPriceMinor !== null && query.minItemPriceMinor !== undefined) ||
      (query.maxItemPriceMinor !== null && query.maxItemPriceMinor !== undefined);
    if (bounded && query.priceCurrency && omit !== 'price') {
      where.push('ip.currencies = 1 AND ip.currency = ?');
      bind.push(query.priceCurrency);
      if (query.minItemPriceMinor !== null && query.minItemPriceMinor !== undefined) {
        where.push('ip.item_minor >= ?');
        bind.push(Math.trunc(query.minItemPriceMinor));
      }
      if (query.maxItemPriceMinor !== null && query.maxItemPriceMinor !== undefined) {
        where.push('ip.item_minor <= ?');
        bind.push(Math.trunc(query.maxItemPriceMinor));
      }
    }

    if (query.availability && omit !== 'availability') {
      /*
       * An unrecognised value lets NOTHING through rather than being
       * ignored. A URL asking for a state we do not model is a question we
       * cannot answer, and answering it with the whole catalogue would be
       * the decorative-control bug again, wearing a different disguise.
       */
      const predicate = AVAILABILITY_WHERE[query.availability];
      where.push(predicate === undefined ? '1 = 0' : `(${predicate})`);
    }

    if (query.onlyDrops === true && omit !== 'drops') {
      where.push('dr.product_id IS NOT NULL');
    }
    if (query.q && query.q.trim() !== '') {
      /*
       * NORMALISE FIRST, THEN DECIDE.
       *
       * The folding that built `search_text` keeps only a-z, 0-9 and spaces,
       * so a query of `%` normalises to nothing — and binding `%%` then
       * matched the ENTIRE CATALOGUE for a search the visitor typed. Escaping
       * the wildcard was not enough: normalisation had already removed the
       * character before the escape could see it.
       *
       * A query with no searchable content matches NOTHING. Treating it as
       * "no filter" is the dangerous reading, because it answers a search with
       * everything.
       */
      /*
       * EVERY TERM MUST MATCH, not the whole phrase as one substring.
       *
       * A single LIKE over the joined query means "northwind travel mug"
       * finds nothing, because the product's search text reads "northwind
       * trading travel mug 1 fixture" and those words are not contiguous.
       * Measured on staging: a reasonable query returned 0 of 5 matching
       * products. A search box that fails on a reasonable query is the
       * decorative control this project refuses to ship.
       *
       * So the query is split and each term becomes its own LIKE, ANDed
       * together. Order stops mattering and extra words in the title stop
       * hurting, which is what somebody typing a product name expects.
       *
       * Capped at eight terms: each one is another LIKE over the same column,
       * and an unbounded query would let a visitor choose how much work the
       * database does.
       */
      const terms = phrase.split(' ').filter((term) => term !== '');
      if (terms.length === 0) {
        /*
         * A SEARCH WITH NOTHING SEARCHABLE IN IT MATCHES NOTHING.
         *
         * This was an early `return` of an empty page from list(). As a
         * PREDICATE it has to be `1 = 0`, and that is not merely a
         * translation — it is more correct. The early return skipped the
         * facet tallies entirely, so a sidebar built beside it would have
         * reported the counts of an unfiltered catalogue next to a page
         * showing nothing. Now every tally answers the same question the
         * page does, and answers zero.
         */
        where.push('1 = 0');
        return { clause: where.join(' AND '), bind, phrase };
      }
      /*
       * A TERM ALSO MATCHES THE COLUMN WITH ITS SPACES TAKEN OUT.
       *
       * Measured on production: "power bank" returns 10 products and
       * "powerbank" returns 0 — while the catalogue holds "Anker 733 Power
       * Bank (GaNPrime PowerCore 65W)". One word is how most people type it,
       * and the compound/spaced split is a coin toss the shopper is not
       * party to: powerbank, soundbar, earbuds, webcam, keycap, USB-C are
       * each written both ways by the merchants themselves.
       *
       * So every term is tried against search_text AND against search_text
       * with its spaces removed, ORed. "powerbank" then finds "power bank",
       * while "power bank" keeps working because its two terms still match
       * the spaced column.
       *
       * THIS ADDS NO SCAN. A leading-wildcard LIKE cannot use an index, so
       * the query was already reading every live row; replace() runs on rows
       * the scan visits anyway. It does not widen what matches beyond
       * joining words that were already adjacent — it cannot invent a match
       * across two different products, because search_text is per row.
       */
      for (const term of terms.slice(0, 8)) {
        where.push(
          "(search_text LIKE ? ESCAPE '\\' OR replace(search_text, ' ', '') LIKE ? ESCAPE '\\')",
        );
        const pattern = `%${escapeLike(term)}%`;
        bind.push(pattern, pattern);
      }
    }

    return { clause: where.join(' AND '), bind, phrase };
  }

  async list(query: ListQuery = {}): Promise<Page<PublishedProduct>> {
    const live = await this.liveGeneration();
    const limit = clamp(query.limit);
    const offset = Math.max(0, Math.floor(query.offset ?? 0));

    // Nothing published is an EMPTY PAGE, not an error. A catalogue with no
    // authorised data in it is a legitimate state for this project.
    if (live === null) {
      return { items: [], total: 0, limit, offset, generation: null };
    }

    // Folded exactly as `search_text` was, so the phrase can match it.
    const { clause, bind, phrase } = this.filterClause(query, live);
    /*
     * The ORDER BY may need values bound (the search phrase, the price-drop
     * window), so it comes back as sql + bind and its binds go in BETWEEN the
     * WHERE's and the LIMIT's. Getting that order wrong binds a date into a
     * LIKE and returns nothing, silently.
     */
    const order = orderByFor(query.sort ?? 'title', { phrase });

    const counted = await this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM catalog_published_product
           ${FILTER_JOINS(live, JOINS_FOR(query))}
          WHERE ${clause}`,
      )
      .bind(...bind)
      .first<{ n: number }>();

    const rows = await this.db
      .prepare(
        `SELECT ${LIST_COLUMNS('catalog_published_product')}
           FROM catalog_published_product
           ${FILTER_JOINS(live, JOINS_FOR(query))}
          WHERE ${clause} ORDER BY ${order.sql} LIMIT ? OFFSET ?`,
      )
      .bind(...bind, ...order.bind, limit, offset)
      .all<Record<string, unknown>>();

    /*
     * ONE MORE QUERY FOR THE WHOLE PAGE, not a join per row — the shape this
     * table was denormalised to avoid. It reads offers for the products this
     * page actually shows, so the work is bounded by the page size and not by
     * the catalogue.
     */
    const itemPrices = await this.lowestItemPrices(
      rows.results.map((row) => String(row.product_id)),
    );
    /*
     * The same one-query-per-page shape, for the same reason: D1 bills rows
     * read, and a per-card lookup turns a 48-card listing into 48 extra
     * statements.
     */
    const images = await this.licensedImages(rows.results.map((row) => String(row.product_id)));

    return {
      items: rows.results.map((row) =>
        toPublished(
          row,
          itemPrices.get(String(row.product_id)) ?? null,
          images.get(String(row.product_id)) ?? null,
        ),
      ),
      total: exactInteger(counted?.n ?? 0, 'total'),
      limit,
      offset,
      generation: live,
    };
  }

  /** The categories that actually have published products, with counts. */
  /**
   * CATEGORIES, WITH A REAL COUNT AND ONE PICTURE EACH.
   *
   * The hub used to be a row of words. A shopper arriving on the home page
   * could read "Accessories (18)" and still not know what was in it, so the
   * first thing most of them did was leave. A tile needs a photograph, and a
   * photograph needs the same licence gate as everywhere else — so the gate
   * is in this SQL, not in the renderer, exactly as licensedImagesForSlugs
   * puts it in its own.
   *
   * THE SLUG AND THE IMAGE COME FROM ONE ROW. Writing
   * `MIN(slug), MIN(image_url)` would have been the obvious thing and it is
   * wrong: two independent minima can land on two different products, so the
   * tile would carry one product's photograph under another product's link.
   * Concatenating them makes the pair atomic. A newline is the separator
   * because a slug is [a-z0-9-] and a URL has no newline in it, and because
   * it sorts below every character a slug can hold — so the minimum of the
   * pair is the minimum of the slug, with its own image attached.
   *
   * A category whose products have no licensed photograph still comes back,
   * with image null. It is a real category with a real count, and dropping
   * it would hide products from the catalogue to make a grid look tidier.
   */
  async facets(query: ListQuery = {}): Promise<CatalogueFacets> {
    const live = await this.liveGeneration();
    const empty: CatalogueFacets = {
      total: 0,
      brands: [],
      brandUndecided: 0,
      categories: [],
      categoryless: 0,
      availability: [],
      drops: 0,
      price: [],
    };
    if (live === null) return empty;

    const all = this.filterClause(query, live);
    const forBrand = this.filterClause(query, live, 'brand');
    const forCategory = this.filterClause(query, live, 'category');
    const forAvailability = this.filterClause(query, live, 'availability');
    const forDrops = this.filterClause(query, live, 'drops');
    const forPrice = this.filterClause(query, live, 'price');

    const need = { ...JOINS_FOR(query), price: true };
    const count = async (
      c: { clause: string; bind: unknown[] },
      extra: { drops?: boolean; stock?: boolean } = {},
    ): Promise<number> => {
      const row = await this.db
        .prepare(
          `SELECT COUNT(*) AS n FROM catalog_published_product
             ${FILTER_JOINS(live, { ...need, ...extra })}
            WHERE ${c.clause}`,
        )
        .bind(...c.bind)
        .first<{ n: number }>();
      return exactInteger(row?.n ?? 0, 'facet count');
    };

    const grouped = async (
      c: { clause: string; bind: unknown[] },
      expression: string,
    ): Promise<{ key: string | null; n: number }[]> => {
      const rows = await this.db
        .prepare(
          `SELECT ${expression} AS k, COUNT(*) AS n
             FROM catalog_published_product
             ${FILTER_JOINS(live, need)}
            WHERE ${c.clause}
            GROUP BY k ORDER BY n DESC, k`,
        )
        .bind(...c.bind)
        .all<Record<string, unknown>>();
      return rows.results.map((row) => ({
        key: row.k === null || row.k === undefined ? null : String(row.k),
        n: exactInteger(row.n, 'facet count'),
      }));
    };

    const [total, brandRows, categoryRows, dropCount] = await Promise.all([
      count(all),
      grouped(forBrand, EFFECTIVE_BRAND),
      grouped(forCategory, EFFECTIVE_CATEGORY('catalog_published_product')),
      count(
        { clause: `${forDrops.clause} AND dr.product_id IS NOT NULL`, bind: forDrops.bind },
        { drops: true },
      ),
    ]);

    /*
     * Availability is counted per STATE rather than grouped, because the
     * three states are predicates over several columns and "which bucket is
     * this row in" is not a column SQLite can GROUP BY.
     *
     * ONE STATEMENT, NOT THREE. This loop ran one COUNT(*) per state and the
     * comment above it claimed "three cheap counts over an already-joined
     * table, not three scans of the catalogue". They were three statements,
     * so they were three scans — each dragging the whole join stack with it:
     * two LEFT JOINs onto the 1,024-row override table, the item-price
     * subquery over the offers, and the availability subquery.
     *
     * Measured on production with wrangler d1 insights on 2026-12-31, the
     * facet COUNT(*) family read about 524,000 rows in a rolling day at
     * 3,454 to 3,461 rows per run against a 236-row published table. Three
     * of those runs per facets() call were these.
     *
     * Conditional SUMs over ONE pass give the identical numbers: the three
     * predicates are mutually exclusive, they are evaluated against the same
     * rows the same WHERE clause selects, and nothing about the join changes.
     * The zero-suppression below is preserved exactly — a state nobody is in
     * is still absent from the list rather than present with a 0.
     */
    const availabilityRow = await this.db
      .prepare(
        `SELECT ${Object.keys(AVAILABILITY_WHERE)
          .map(
            (state) => `SUM(CASE WHEN ${AVAILABILITY_WHERE[state]} THEN 1 ELSE 0 END) AS ${state}`,
          )
          .join(', ')}
           FROM catalog_published_product
           ${FILTER_JOINS(live, { ...need, stock: true })}
          WHERE ${forAvailability.clause}`,
      )
      .bind(...forAvailability.bind)
      .first<Record<string, unknown>>();
    const availability: { state: string; count: number }[] = [];
    for (const state of Object.keys(AVAILABILITY_WHERE)) {
      const n = exactInteger(availabilityRow?.[state] ?? 0, 'facet count');
      if (n > 0) availability.push({ state, count: n });
    }

    /*
     * ONE WINDOW PER CURRENCY, never one window over all of them. A single
     * MIN/MAX across two units would produce a range no product is in.
     * Products whose own offers span currencies have no comparable price and
     * are excluded by `ip.currencies = 1`, exactly as the filter excludes
     * them.
     */
    const priceRows = await this.db
      .prepare(
        `SELECT ip.currency AS currency, MIN(ip.item_minor) AS lo,
                MAX(ip.item_minor) AS hi, COUNT(*) AS n
           FROM catalog_published_product
           ${FILTER_JOINS(live, need)}
          WHERE ${forPrice.clause}
            AND ip.currencies = 1 AND ip.item_minor IS NOT NULL
          GROUP BY ip.currency ORDER BY n DESC, currency`,
      )
      .bind(...forPrice.bind)
      .all<Record<string, unknown>>();

    return {
      total,
      brands: brandRows
        .filter((row) => row.key !== null && row.key !== '')
        .map((row) => ({ brand: row.key as string, count: row.n })),
      brandUndecided: brandRows
        .filter((row) => row.key === null || row.key === '')
        .reduce((sum, row) => sum + row.n, 0),
      categories: categoryRows
        .filter((row) => row.key !== null && row.key !== '')
        .map((row) => ({ slug: row.key as string, count: row.n })),
      categoryless: categoryRows
        .filter((row) => row.key === null || row.key === '')
        .reduce((sum, row) => sum + row.n, 0),
      availability,
      drops: dropCount,
      price: priceRows.results.map((row) => ({
        currency: String(row.currency),
        minMinor: exactInteger(row.lo, 'price floor'),
        maxMinor: exactInteger(row.hi, 'price ceiling'),
        count: exactInteger(row.n, 'priced products'),
      })),
    };
  }

  async categoryShowcase(): Promise<
    readonly {
      slug: string;
      name: string;
      count: number;
      heroSlug: string | null;
      heroImage: string | null;
    }[]
  > {
    const live = await this.liveGeneration();
    if (live === null) return [];
    const rows = await this.db
      .prepare(
        `WITH licensed AS (
            SELECT po.product_id AS product_id, MIN(o.image_url) AS image_url
              FROM catalog_product_offer AS po
              JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
              JOIN catalog_merchant AS m ON m.id = o.merchant_id
              JOIN catalog_source_permission AS sp ON sp.id = m.id
             WHERE o.state = 'active'
               AND m.relationship = 'approved'
               AND sp.verdict = 'eligible'
               AND sp.images_permitted = 1
               AND o.image_url IS NOT NULL
               AND o.image_url LIKE 'https://%'
             GROUP BY po.product_id
          )
          SELECT ${EFFECTIVE_CATEGORY('p')} AS effective_category,
                 COALESCE(c.name, ${EFFECTIVE_CATEGORY('p')}) AS name,
                 COUNT(*) AS n,
                 MIN(CASE WHEN l.image_url IS NOT NULL
                          THEN p.slug || CHAR(10) || l.image_url END) AS hero
            FROM catalog_published_product AS p
            ${CATEGORY_OVERRIDE_JOIN('p')}
            LEFT JOIN catalog_category AS c ON c.slug = ${EFFECTIVE_CATEGORY('p')}
            LEFT JOIN licensed AS l ON l.product_id = p.product_id
           WHERE ${LIVE_WINDOW} AND ${EFFECTIVE_CATEGORY('p')} IS NOT NULL
             AND ${EFFECTIVE_CATEGORY('p')} <> ''
           GROUP BY ${EFFECTIVE_CATEGORY('p')}, COALESCE(c.name, ${EFFECTIVE_CATEGORY('p')})
           ORDER BY n DESC, name`,
      )
      .bind(live, live)
      .all<Record<string, unknown>>();
    return rows.results.map((row) => {
      const pair = row.hero === null || row.hero === undefined ? null : String(row.hero);
      const cut = pair === null ? -1 : pair.indexOf('\n');
      return {
        slug: String(row.effective_category),
        name: String(row.name),
        count: exactInteger(row.n, 'count'),
        heroSlug: pair === null || cut < 0 ? null : pair.slice(0, cut),
        heroImage: pair === null || cut < 0 ? null : pair.slice(cut + 1),
      };
    });
  }

  /*
   * THE SAME PRODUCT IN FIVE COLOURS IS ONE THING TO BUY, NOT FIVE.
   *
   * /products lists published products, and five colourways of the P20i are
   * five published products, so the first screen was four near-identical
   * AeroFit 2 Pro cards. That is an accurate listing and a poor shop.
   *
   * This groups them. It returns ONLY families with more than one live
   * variant, because a family of one is a product and drawing it as a family
   * would claim a choice the catalogue does not offer. Products whose family
   * is unresolved are not returned at all — 129 of the 217 live products —
   * and the caller lists those individually. That asymmetry is deliberate:
   * wrongly joining two different products is worse than leaving a variant
   * ungrouped, because a shopper told these are "the same thing in another
   * colour" has been misinformed by us.
   *
   * The variants carry their own slugs, so every one of them stays one click
   * from the listing. Nothing here changes a canonical URL, a GTIN, an
   * affiliate link or a price history: this reads the same published rows
   * /products reads, and groups them for display.
   */
  async families(): Promise<readonly ProductFamily[]> {
    const live = await this.liveGeneration();
    if (live === null) return [];

    const rows = await this.db
      .prepare(
        `SELECT pub.product_id AS product_id, pub.slug AS slug, pub.title AS title,
                f.normalised_value AS family, v.normalised_value AS variant
           FROM catalog_published_product AS pub
           JOIN catalog_classification_override AS f
             ON f.product_id = pub.product_id AND f.subject = 'family'
            AND f.review_state <> 'rejected'
           LEFT JOIN catalog_classification_override AS v
             ON v.product_id = pub.product_id AND v.subject = 'variant'
            AND v.review_state <> 'rejected'
          WHERE ${LIVE_WINDOW}
            AND f.normalised_value IS NOT NULL AND f.normalised_value <> ''
          ORDER BY f.normalised_value, v.normalised_value, pub.slug`,
      )
      .bind(live, live)
      .all<Record<string, unknown>>();

    /* Grouped in order, so the SQL ORDER BY is the variant order a visitor
     * sees and there is no second sort to disagree with it. */
    const grouped = new Map<string, Record<string, unknown>[]>();
    for (const row of rows.results) {
      const key = String(row.family);
      const bucket = grouped.get(key);
      if (bucket === undefined) grouped.set(key, [row]);
      else bucket.push(row);
    }

    const members = [...grouped.values()].filter((group) => group.length > 1);
    const ids = members.flat().map((row) => String(row.product_id));
    /* The same one-query-per-page shape the listing uses: D1 bills rows read,
     * and a lookup per variant turns one view into a hundred statements. */
    const prices = await this.lowestItemPrices(ids);
    const images = await this.licensedImages(ids);

    const families: ProductFamily[] = [];
    for (const group of members) {
      const variants = group.map((row) => {
        const productId = String(row.product_id);
        return {
          productId,
          slug: String(row.slug),
          title: String(row.title),
          variant: row.variant === null || row.variant === undefined ? null : String(row.variant),
          itemPrice: prices.get(productId)?.price ?? null,
          imageUrl: images.get(productId) ?? null,
        };
      });

      /*
       * A RANGE ACROSS TWO CURRENCIES IS NOT A RANGE.
       *
       * "From USD 27.99 to EUR 49.99" states a span that does not exist, and
       * the arithmetic that would make it exist is a conversion this site has
       * no rate for and no permission to invent. Where the priced variants do
       * not agree on a currency, the family reports no range at all and the
       * caller shows the per-variant prices instead.
       */
      const priced = variants.filter((variant) => variant.itemPrice !== null);
      const currencies = new Set(priced.map((variant) => variant.itemPrice!.currency));
      let fromItemPrice: Money | null = null;
      let toItemPrice: Money | null = null;
      if (priced.length > 0 && currencies.size === 1) {
        const amounts = priced.map((variant) => variant.itemPrice!.amountMinor);
        const currency = priced[0]!.itemPrice!.currency;
        fromItemPrice = { amountMinor: Math.min(...amounts), currency };
        toItemPrice = { amountMinor: Math.max(...amounts), currency };
      }

      /*
       * The card's photograph comes from a variant that HAS one, not from
       * whichever variant sorted first. A family whose first colourway has no
       * licensed image would otherwise draw an empty tile beside four that
       * could have filled it.
       */
      const hero = variants.find((variant) => variant.imageUrl !== null) ?? variants[0]!;

      families.push({
        family: String(group[0]!.family),
        variantCount: variants.length,
        fromItemPrice,
        toItemPrice,
        /* Not every variant is priced, so a count of what the range covers. */
        pricedVariantCount: priced.length,
        heroSlug: hero.slug,
        heroImage: hero.imageUrl,
        variants,
      });
    }

    /* Biggest choice first, then alphabetical so the order is stable. */
    return families.sort(
      (a, b) => b.variantCount - a.variantCount || a.family.localeCompare(b.family),
    );
  }

  async categories(): Promise<readonly { slug: string; name: string; count: number }[]> {
    const live = await this.liveGeneration();
    if (live === null) return [];
    const rows = await this.db
      .prepare(
        /*
         * GROUPED BY THE EXPRESSIONS, NOT BY THE OUTPUT NAMES, and the name
         * is `effective_category` rather than `category_slug` — because
         * `category_slug` is ALSO a real column on catalog_published_product,
         * holding exactly the feed value a correction exists to replace.
         *
         * SQLite resolved `GROUP BY category_slug` to that column, so for
         * four hours on 27 Dec 2026 the hub rendered "Accessories (14)",
         * "Accessories (3)" and "Accessories (1)" as three chips pointing at
         * one URL: the single category, split by where its products came
         * from. Nothing was invented — they add to 18, the true count — but
         * the hub grouped by the thing it was supposed to be correcting.
         *
         * Repeating the expressions is the point. An alias that shadows a
         * column binds silently and reads as if it were right.
         */
        `SELECT ${EFFECTIVE_CATEGORY('p')} AS effective_category,
                COALESCE(c.name, ${EFFECTIVE_CATEGORY('p')}) AS name,
                COUNT(*) AS n
           FROM catalog_published_product AS p
           ${CATEGORY_OVERRIDE_JOIN('p')}
           LEFT JOIN catalog_category AS c ON c.slug = ${EFFECTIVE_CATEGORY('p')}
          WHERE ${LIVE_WINDOW} AND ${EFFECTIVE_CATEGORY('p')} IS NOT NULL
            AND ${EFFECTIVE_CATEGORY('p')} <> ''
          GROUP BY ${EFFECTIVE_CATEGORY('p')}, COALESCE(c.name, ${EFFECTIVE_CATEGORY('p')})
          ORDER BY name`,
      )
      .bind(live, live)
      .all<Record<string, unknown>>();
    return rows.results.map((row) => ({
      slug: String(row.effective_category),
      name: String(row.name),
      count: exactInteger(row.n, 'count'),
    }));
  }

  /**
   * The published classifications, by product id.
   *
   * One query for a whole page rather than one per card: D1 bills rows read,
   * and a per-row lookup turns a 48-card listing into 96 extra reads.
   *
   * A product MISSING from the result is not the same as one present with a
   * null value. Missing means no decision has been recorded, so the caller
   * falls back to its own rule; present-and-null means a decision WAS made
   * and the decision is to publish nothing. Collapsing those two is how a
   * eufy doorbell gets published as a Soundcore one again.
   */
  /*
   * THE SAME PRODUCT IN ANOTHER COLOUR.
   *
   * Measured on the live catalogue: 13 families hold 33 of the 212
   * products between them, and the first screen of /products is four
   * near-identical "AeroFit 2 Pro" cards. A visitor on one of them has
   * no way to reach the other three today.
   *
   * Only published products are returned — an unpublished sibling is not
   * a link we may offer — and only siblings whose family decision was not
   * rejected by a reviewer. A product is never its own sibling.
   *
   * It returns nothing rather than guessing when the family is unresolved,
   * which is 128 of the 212: wrongly joining two different products is
   * worse than leaving a variant unlinked, because a visitor sent to "the
   * other colour" of a thing that is not the same thing has been
   * misinformed by us.
   */
  async variantSiblings(
    productId: string,
  ): Promise<
    readonly { readonly productId: string; readonly slug: string; readonly variant: string }[]
  > {
    const family = await this.db
      .prepare(
        `SELECT normalised_value FROM catalog_classification_override
          WHERE subject = 'family' AND product_id = ? AND review_state <> 'rejected'`,
      )
      .bind(productId)
      .first<Record<string, unknown>>();
    const value = family?.normalised_value;
    if (value === null || value === undefined || String(value) === '') return [];

    /*
     * The live-generation window is spelled ONCE, in LIVE_WINDOW. A second
     * copy of that filter is how a reader starts serving a generation the
     * pointer has already moved off.
     */
    const live = await this.liveGeneration();
    if (live === null) return [];
    const rows = await this.db
      .prepare(
        `SELECT pub.product_id AS product_id, pub.slug AS slug,
                v.normalised_value AS variant
           FROM catalog_published_product AS pub
           JOIN catalog_classification_override AS f
             ON f.product_id = pub.product_id AND f.subject = 'family'
            AND f.review_state <> 'rejected'
           LEFT JOIN catalog_classification_override AS v
             ON v.product_id = pub.product_id AND v.subject = 'variant'
            AND v.review_state <> 'rejected'
          WHERE ${LIVE_WINDOW}
            AND f.normalised_value = ?
            AND pub.product_id <> ?
          ORDER BY v.normalised_value`,
      )
      .bind(live, live, String(value), productId)
      .all<Record<string, unknown>>();

    const siblings: { productId: string; slug: string; variant: string }[] = [];
    for (const row of rows.results) {
      /*
       * A sibling with no variant name is dropped. "Also available in —"
       * is not a link anybody can act on, and the name is the whole point
       * of the link.
       */
      if (row.variant === null || row.variant === undefined) continue;
      siblings.push({
        productId: String(row.product_id),
        slug: String(row.slug),
        variant: String(row.variant),
      });
    }
    return siblings;
  }

  /*
   * WHERE A CLICK ON "VISIT <MERCHANT>" IS ALLOWED TO LAND.
   *
   * The destination comes from HERE and from nowhere else. `/go/<offerId>`
   * takes an offer id and never a URL, so there is no parameter a stranger
   * could fill in to make this site redirect somewhere of their choosing.
   * That is the whole reason this method exists rather than the worker simply
   * forwarding what it was handed.
   *
   * The gate is the same one the offer list uses — an ACTIVE offer on an
   * APPROVED merchant, attached to a product that is currently published.
   * A retired offer, a withheld product or a merchant whose relationship
   * lapsed therefore stops redirecting the moment it stops being shown, which
   * is the behaviour you would want if a programme were ever suspended.
   *
   * Returns null when there is no such offer. The caller must treat that as
   * "no", never as "probably fine".
   */
  async outboundTarget(offerId: string): Promise<string | null> {
    const live = await this.liveGeneration();
    if (live === null) return null;
    const row = await this.db
      .prepare(
        `SELECT o.product_url, m.affiliate_url, m.destination_url
           FROM catalog_merchant_offer AS o
           JOIN catalog_merchant AS m ON m.id = o.merchant_id
           JOIN catalog_product_offer AS po ON po.offer_id = o.id
           JOIN catalog_published_product AS p ON p.product_id = po.product_id
          WHERE o.id = ?
            AND o.state = 'active'
            AND m.relationship = 'approved'
            AND ${LIVE_WINDOW}
          LIMIT 1`,
      )
      .bind(offerId, live, live)
      .first<Record<string, unknown>>();
    if (!row) return null;
    const url = firstUrl(row.product_url, row.affiliate_url, row.destination_url);
    /*
     * The same https-only test the rendered CTA applies. An offer whose
     * stored link is http, a relative path, or a javascript: URL is not a
     * destination, and discovering that here rather than in the browser is
     * the point of resolving server-side at all.
     */
    return url.toLowerCase().startsWith('https://') ? url : null;
  }

  /*
   * COUNT A CLICK. AGGREGATE, AND NOTHING ELSE.
   *
   * One row per offer per UTC day holding a number. No identifier of any kind
   * is accepted by this method, so none can be stored by it — the signature
   * is the privacy guarantee, not a promise in a comment.
   *
   * This THROWS on failure rather than swallowing, so the caller decides. The
   * worker swallows it, deliberately: a shopper's click must not depend on
   * our bookkeeping. Somewhere that wanted to know whether counting worked
   * would otherwise have no way to find out.
   */
  async recordOutboundClick(offerId: string, day: string): Promise<void> {
    await this.db
      .prepare(
        `INSERT INTO catalog_outbound_click (offer_id, day, clicks)
              VALUES (?, ?, 1)
         ON CONFLICT (offer_id, day) DO UPDATE SET clicks = clicks + 1`,
      )
      .bind(offerId, day)
      .run();
  }

  async classifications(
    subject: 'brand' | 'category' | 'family' | 'variant',
    productIds: readonly string[],
  ): Promise<ReadonlyMap<string, string | null>> {
    const found = new Map<string, string | null>();
    if (productIds.length === 0) return found;
    /*
     * D1 refuses more than 100 bound parameters, measured. The subject takes
     * one, so the ids are chunked to 99.
     */
    const CHUNK = 99;
    for (let i = 0; i < productIds.length; i += CHUNK) {
      const slice = productIds.slice(i, i + CHUNK);
      const holes = slice.map(() => '?').join(',');
      const rows = await this.db
        .prepare(
          `SELECT product_id, normalised_value
             FROM catalog_classification_override
            WHERE subject = ? AND review_state <> 'rejected'
              AND product_id IN (${holes})`,
        )
        .bind(subject, ...slice)
        .all<Record<string, unknown>>();
      for (const row of rows.results) {
        const value = row.normalised_value;
        found.set(
          String(row.product_id),
          value === null || value === undefined ? null : String(value),
        );
      }
    }
    return found;
  }

  /**
   * THE HIGHEST PRICE WE EVER RECORDED AS PAYABLE, per product.
   *
   * This is what separates a reduction we can vouch for from one a merchant
   * merely asserts. The merchant's own list price is deliberately NOT a
   * source here: if it were, every claimed reduction would validate itself
   * and the distinction would be decorative.
   *
   * THE PAYABLE PRICE IS COALESCE(sale, list), NOT sale.
   *
   * When a feed states no sale price the ingester writes sale_price_minor
   * NULL and puts the payable price in list_price_minor — the same shape
   * the offer itself takes, where an empty salePrice means you pay `price`.
   * Reading sale_price_minor alone therefore DISCARDS exactly the snapshots
   * that prove the full price was being charged, which is the evidence this
   * reader exists to find.
   *
   * Production has no NULL sale prices today, so this changes nothing there
   * and the bug would have sat unnoticed. The synthetic feed produces the
   * shape, which is how it was caught.
   *
   * MAX() needs the date that goes with it, which a bare aggregate loses, so
   * the window picks the top row per product rather than grouping. Measured
   * on production: 110 of the 155 offers claiming a reduction have one.
   */
  async observedHighs(
    productIds: readonly string[],
  ): Promise<ReadonlyMap<string, { minor: number; at: string }>> {
    const found = new Map<string, { minor: number; at: string }>();
    if (productIds.length === 0) return found;
    const CHUNK = 99;
    for (let i = 0; i < productIds.length; i += CHUNK) {
      const slice = productIds.slice(i, i + CHUNK);
      const holes = slice.map(() => '?').join(',');
      const rows = await this.db
        .prepare(
          `SELECT product_id, price_minor, observed_at FROM (
             SELECT po.product_id AS product_id,
                    COALESCE(h.sale_price_minor, h.list_price_minor) AS price_minor,
                    h.observed_at AS observed_at,
                    ROW_NUMBER() OVER (
                      PARTITION BY po.product_id
                      ORDER BY COALESCE(h.sale_price_minor, h.list_price_minor) DESC,
                               h.observed_at ASC
                    ) AS rank
               FROM catalog_offer_price_history AS h
               JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
               ${APPROVED_HISTORY_JOIN}
              WHERE po.product_id IN (${holes}) AND ${APPROVED_HISTORY_WHERE}
                AND COALESCE(h.sale_price_minor, h.list_price_minor) IS NOT NULL
           ) WHERE rank = 1`,
        )
        .bind(...slice)
        .all<Record<string, unknown>>();
      for (const row of rows.results) {
        const minor = row.price_minor;
        const at = row.observed_at;
        if (typeof minor !== 'number' || !Number.isInteger(minor) || typeof at !== 'string') {
          // A malformed history row is not evidence. Dropping it downgrades
          // the product to 'claimed', which is the safe direction.
          continue;
        }
        found.set(String(row.product_id), { minor, at });
      }
    }
    return found;
  }

  /**
   * How a classification subject currently stands, for the audit surface.
   *
   * Counts rather than rows: "how much of the catalogue has a decision, and
   * how many of those decisions are a human's" is the question an operator
   * actually asks, and it must be answerable without reading the catalogue.
   */
  async classificationCoverage(subject: 'brand' | 'category'): Promise<{
    decided: number;
    byRule: number;
    byReview: number;
    unresolved: number;
    publishingNothing: number;
  }> {
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS decided,
                SUM(CASE WHEN basis = 'rule' THEN 1 ELSE 0 END) AS by_rule,
                SUM(CASE WHEN basis = 'review' THEN 1 ELSE 0 END) AS by_review,
                SUM(CASE WHEN basis = 'unresolved' THEN 1 ELSE 0 END) AS unresolved,
                SUM(CASE WHEN normalised_value IS NULL THEN 1 ELSE 0 END) AS nothing
           FROM catalog_classification_override
          WHERE subject = ? AND review_state <> 'rejected'`,
      )
      .bind(subject)
      .first<Record<string, unknown>>();
    return {
      decided: exactInteger(row?.decided ?? 0, 'decided'),
      byRule: exactInteger(row?.by_rule ?? 0, 'byRule'),
      byReview: exactInteger(row?.by_review ?? 0, 'byReview'),
      unresolved: exactInteger(row?.unresolved ?? 0, 'unresolved'),
      publishingNothing: exactInteger(row?.nothing ?? 0, 'publishingNothing'),
    };
  }

  /**
   * How many live products are in no category at all.
   *
   * `categories()` groups by `category_slug` and therefore cannot see the
   * rows where it is NULL. On production that is 60 of 215 products — so a
   * category hub adding up to 155 looked complete, and the 60 were reachable
   * only by paging the full list. A number nobody can see is how a gap
   * survives an audit, so the hub states it.
   */
  async uncategorised(): Promise<number> {
    const live = await this.liveGeneration();
    if (live === null) return 0;
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS n FROM catalog_published_product AS p
           ${CATEGORY_OVERRIDE_JOIN('p')}
          WHERE ${LIVE_WINDOW}
            AND (${EFFECTIVE_CATEGORY('p')} IS NULL OR ${EFFECTIVE_CATEGORY('p')} = '')`,
      )
      .bind(live, live)
      .first<Record<string, unknown>>();
    return exactInteger(row?.n ?? 0, 'uncategorised');
  }

  /**
   * How many live products could actually be ranked by delivered total.
   *
   * The condition is the one `deliveredTotal` uses in this file — shipping
   * AND fees both verified — because a sort offered on a looser rule than
   * the figure it sorts by would rank rows that show no total.
   *
   * On production this is 0: all 251 offers carry shipping_verified = 0. The
   * listing offered "lowest verified delivered total" anyway, which could
   * never reorder anything. The option is not removed from the system; it is
   * not OFFERED while nothing can satisfy it, and it returns by itself when a
   * merchant states shipping.
   */
  async deliveredTotals(): Promise<number> {
    const live = await this.liveGeneration();
    if (live === null) return 0;
    const row = await this.db
      .prepare(
        `SELECT COUNT(DISTINCT p.product_id) AS n
           FROM catalog_published_product AS p
           JOIN catalog_product_offer AS po ON po.product_id = p.product_id
           JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
           JOIN catalog_merchant AS m ON m.id = o.merchant_id
          WHERE ${LIVE_WINDOW}
            AND o.state = 'active' AND m.relationship = 'approved'
            AND o.shipping_verified = 1 AND o.fees_verified = 1
            AND o.shipping_cost_minor IS NOT NULL AND o.fees_total_minor IS NOT NULL`,
      )
      .bind(live, live)
      .first<Record<string, unknown>>();
    return exactInteger(row?.n ?? 0, 'deliveredTotals');
  }

  /**
   * Products whose price WE WATCHED FALL.
   *
   * "Verified" here means one specific thing and nothing more: this pipeline
   * observed a price for a live offer, observed a lower one later, and both
   * observations are rows in catalog_offer_price_history. It is not a claim
   * about a recommended retail price, not a discount the merchant announced,
   * and not a comparison against any other seller. The lowest and the latest
   * both come from our own record, which is why the page can name the dates.
   *
   * Only CURRENTLY PUBLISHED products are eligible, so a drop cannot outlive
   * the listing it belongs to, and only offers seen in the newest import run
   * count — a price that fell and then vanished is not a price anyone can pay.
   *
   * The comparison is on the effective price (sale where there is one, list
   * otherwise), because that is the number a visitor would pay and the number
   * the rest of this site shows. Comparing list against list would report a
   * "drop" on a product whose sale price had just been withdrawn.
   */
  async priceDrops(limit = 24): Promise<
    readonly {
      productId: string;
      slug: string;
      title: string;
      brand: string | null;
      categorySlug: string | null;
      currency: string;
      previousMinor: number;
      currentMinor: number;
      peakObservedAt: string;
      lastObservedAt: string;
    }[]
  > {
    const live = await this.liveGeneration();
    if (live === null) return [];
    const rows = await this.db
      .prepare(
        `WITH eff AS (
           SELECT po.product_id AS pid,
                  h.observed_at AS seen,
                  COALESCE(h.sale_price_minor, h.list_price_minor) AS minor,
                  h.currency AS cur
             FROM catalog_offer_price_history AS h
             JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
             ${APPROVED_HISTORY_JOIN}
            WHERE COALESCE(h.sale_price_minor, h.list_price_minor) IS NOT NULL
              AND ${APPROVED_HISTORY_WHERE}
         ),
         /*
          * ONE PASS, NOT ONE PASS PER ROW.
          *
          * latest and peak below each used a CORRELATED subquery over
          * eff — (SELECT MAX(seen) FROM eff AS x WHERE x.pid = e.pid) —
          * which SQLite re-evaluates for every row of eff. Measured on
          * production with wrangler d1 insights on 2026-12-29: this one
          * statement read 1,242,396 rows in a rolling day across 90 calls,
          * an average of 13,804 rows PER CALL against a
          * catalog_offer_price_history table holding 870 rows. Sixteen
          * times the whole table, to render one page. It was 52.6% of every
          * row this database read that day — more than the catalogue,
          * the facets, the ledger and the watchdog combined.
          *
          * MAX(...) OVER (PARTITION BY pid) computes the identical value
          * in a single pass. It is identical and not merely similar: a
          * window MAX returns the same number for every row of the
          * partition, which is exactly what the correlated subquery
          * returned, TIES INCLUDED. A product observed twice at the same
          * instant still yields both rows here, as it did before. That
          * matters: ROW_NUMBER() ... = 1 would have been the obvious
          * rewrite and would have silently dropped one of them, changing
          * what the page shows while claiming to be an optimisation.
          */
         ranked AS (
           SELECT pid, minor, cur, seen,
                  MAX(seen)  OVER (PARTITION BY pid) AS max_seen,
                  MAX(minor) OVER (PARTITION BY pid) AS max_minor
             FROM eff
         ),
         latest AS (
           SELECT pid, minor, cur, seen FROM ranked WHERE seen = max_seen
         ),
         /*
          * THE PEAK ROW, NOT THE PEAK PRICE PLUS AN UNRELATED DATE.
          *
          * The first version took MAX(minor) and MIN(seen) in one GROUP BY,
          * which pairs the highest price with the EARLIEST OBSERVATION OF
          * ANYTHING. The page names that date — "USD 489.99 on <date>" — so
          * the two have to come from the same row or the sentence is false
          * whenever the peak was not also the first thing we saw.
          *
          * MAX(seen) among rows at the peak price: if a price sat at its high
          * for a week, the honest "until" date is the last time we still saw
          * it there, not the first.
          */
         peak AS (
           SELECT pid,
                  minor,
                  MAX(seen) AS seen
             FROM ranked
            WHERE minor = max_minor
            GROUP BY pid, minor
         )
         SELECT p.product_id, p.slug, p.title, p.brand, p.category_slug,
                latest.cur AS currency,
                peak.minor AS previous_minor,
                latest.minor AS current_minor,
                peak.seen AS peak_observed_at,
                latest.seen AS last_observed_at
           FROM catalog_published_product AS p
           JOIN latest ON latest.pid = p.product_id
           JOIN peak ON peak.pid = p.product_id
          WHERE ${LIVE_WINDOW} AND peak.minor > latest.minor
          ORDER BY (peak.minor - latest.minor) * 1.0 / peak.minor DESC, p.title
          LIMIT ?`,
      )
      .bind(live, live, limit)
      .all<Record<string, unknown>>();
    return rows.results.map((row) => ({
      /*
       * The product id travels with the drop so the page can group colours of
       * one product into one card. Grouping on the SLUG cannot work: a slug
       * carries the colour, which is precisely what has to be collapsed.
       */
      productId: String(row.product_id),
      slug: String(row.slug),
      title: String(row.title),
      brand: row.brand === null ? null : String(row.brand),
      categorySlug: row.category_slug === null ? null : String(row.category_slug),
      currency: String(row.currency),
      previousMinor: exactInteger(row.previous_minor, 'previousMinor'),
      currentMinor: exactInteger(row.current_minor, 'currentMinor'),
      peakObservedAt: String(row.peak_observed_at),
      lastObservedAt: String(row.last_observed_at),
    }));
  }

  /** The brands that actually have published products, with counts. */
  async brands(): Promise<readonly { brand: string; count: number }[]> {
    const live = await this.liveGeneration();
    if (live === null) return [];
    const rows = await this.db
      .prepare(
        `SELECT brand, COUNT(*) AS n FROM catalog_published_product
          WHERE ${LIVE_WINDOW} AND brand IS NOT NULL
          GROUP BY brand ORDER BY brand`,
      )
      .bind(live, live)
      .all<Record<string, unknown>>();
    return rows.results.map((row) => ({
      brand: String(row.brand),
      count: exactInteger(row.n, 'count'),
    }));
  }

  /**
   * The lowest published item price for each of these products.
   *
   * WHY THIS IS NOT A COLUMN. `catalog_published_product` is denormalised so a
   * listing needs no join, and a stored item price would have fitted that
   * pattern — but it would also have been a SNAPSHOT, free to disagree with
   * the offers the product's own page reads live. A card reading USD 109.99
   * beside a page reading USD 119.99 is precisely the half-truth this
   * catalogue exists to refuse, so the figure is read from the offers that are
   * live now.
   *
   * GATED EXACTLY AS `bySlug` GATES ITS OFFERS: active offers of approved
   * merchants only. An offer row outlives the publication that included it, so
   * a withdrawn merchant's price must not survive in a listing either.
   *
   * The CASE reproduces `itemPrice()` in offer.ts — the lower of list and sale
   * — in SQL. It is the one place in this file that restates a rule from
   * elsewhere, and it is restated rather than re-derived because the
   * alternative is reading every offer of every listed product into the
   * Worker to take a minimum.
   */
  /**
   * The licensed image URL for one PUBLISHED slug, for the image proxy.
   *
   * THE PROXY HAS NO OTHER WAY TO LEARN A URL. It is handed a slug off the
   * request path and nothing else; the address it will fetch comes from here,
   * from this database, through the same permission gate the pages use. A
   * visitor cannot name a destination, which is the whole of the SSRF
   * defence — there is no attacker-controlled URL anywhere in the path, so
   * there is nothing to validate against an internal-address blocklist.
   *
   * Null is returned for a slug that is not published, for a published
   * product with no active offer, and for an offer whose merchant has no
   * `eligible` permission row. The caller cannot tell those apart and does
   * not need to: all three mean "no image", and distinguishing them would
   * answer questions about unpublished data.
   */
  async licensedImageForSlug(slug: string): Promise<string | null> {
    const live = await this.liveGeneration();
    if (live === null) return null;
    const row = await this.db
      .prepare(
        `SELECT MIN(o.image_url) AS image_url
           FROM catalog_published_product AS p
           JOIN catalog_product_offer AS po ON po.product_id = p.product_id
           JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
           JOIN catalog_merchant AS m ON m.id = o.merchant_id
           JOIN catalog_source_permission AS sp ON sp.id = m.id
          WHERE p.slug = ?
            AND ${LIVE_WINDOW}
            AND o.state = 'active'
            AND m.relationship = 'approved'
            AND sp.verdict = 'eligible'
            AND sp.images_permitted = 1
            AND o.image_url IS NOT NULL
            AND o.image_url LIKE 'https://%'`,
      )
      .bind(slug, live, live)
      .first<{ image_url: string | null }>();
    const url = row?.image_url;
    return url === null || url === undefined ? null : String(url);
  }

  /**
   * THE SAME GATE, FOR A PAGE THAT KNOWS SLUGS AND NOT PRODUCT IDS.
   *
   * /price-drops is built from `priceDrops()`, whose rows carry a slug and no
   * product id, so it could not use `licensedImages` and rendered the only
   * cards on the site with no photograph. Rather than widen that row shape —
   * which would put an image URL into a price-history result, where it has no
   * business being — this asks the same question keyed the way that page can
   * answer it.
   *
   * THE PREDICATE IS COPIED, NOT RELAXED. Every condition in `licensedImages`
   * is here: live generation, active offer, approved merchant, an `eligible`
   * permission row with `images_permitted = 1`, and an https address. A second
   * reader of licensed images is a second place the licence could be let go
   * of, so there is a test that holds the two to the same answer.
   */
  async licensedImagesForSlugs(slugs: readonly string[]): Promise<ReadonlyMap<string, string>> {
    const found = new Map<string, string>();
    if (slugs.length === 0) return found;
    const live = await this.liveGeneration();
    if (live === null) return found;

    /* Chunked: D1 refuses a statement with more than 100 bound parameters,
     * and each chunk binds its slugs plus the two generation bounds. */
    for (let at = 0; at < slugs.length; at += 50) {
      const chunk = slugs.slice(at, at + 50);
      const holes = chunk.map(() => '?').join(', ');
      const rows = await this.db
        .prepare(
          `SELECT p.slug AS slug, MIN(o.image_url) AS image_url
             FROM catalog_published_product AS p
             JOIN catalog_product_offer AS po ON po.product_id = p.product_id
             JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
             JOIN catalog_merchant AS m ON m.id = o.merchant_id
             JOIN catalog_source_permission AS sp ON sp.id = m.id
            WHERE p.slug IN (${holes})
              AND ${LIVE_WINDOW}
              AND o.state = 'active'
              AND m.relationship = 'approved'
              AND sp.verdict = 'eligible'
              AND sp.images_permitted = 1
              AND o.image_url IS NOT NULL
              AND o.image_url LIKE 'https://%'
            GROUP BY p.slug`,
        )
        .bind(...chunk, live, live)
        .all<{ slug: string; image_url: string | null }>();
      for (const row of rows.results) {
        if (row.image_url === null) continue;
        found.set(String(row.slug), String(row.image_url));
      }
    }
    return found;
  }

  /**
   * ONE PRODUCT PHOTOGRAPH PER PRODUCT, AND ONLY WHERE WE ARE LICENSED.
   *
   * THE GATE IS THIS QUERY. Three conditions have to hold together before a
   * URL leaves this method, and all three are in the SQL rather than in the
   * caller, so a renderer cannot show an unlicensed image by forgetting to
   * check:
   *
   *   · the offer is active and its merchant relationship is `approved` —
   *     the same pair every price on this site is already gated on;
   *   · the merchant has a row in `catalog_source_permission` whose verdict
   *     is `eligible` AND whose `images_permitted` is 1. That row is written
   *     from the advertiser's own contract by the runner, never by hand, and
   *     its default is 0. A merchant with NO row gets nothing, because the
   *     absence of an audit is not the result of one;
   *   · the URL is https. Not a cosmetic check: an http image on an https
   *     page is a mixed-content block in every browser, so the visitor would
   *     see a broken frame rather than no frame.
   *
   * WHY `MIN(image_url)` AND NOT THE NEWEST. Every offer joined to a product
   * is an offer OF that product, so any of their images depicts the right
   * thing and there is no "more correct" one. What matters instead is that
   * the same product shows the same picture on every page and on every
   * render, and `MIN` of a text column is the cheapest thing that is stable.
   * Ordering by `last_seen_at` would make the picture change whenever a feed
   * touched a sibling offer, for no gain a visitor could name.
   */
  private async licensedImages(
    productIds: readonly string[],
  ): Promise<ReadonlyMap<string, string>> {
    const images = new Map<string, string>();
    if (productIds.length === 0) return images;

    /* Chunked at 50, for the 100-bind-parameter ceiling measured on D1. */
    for (let start = 0; start < productIds.length; start += 50) {
      const chunk = productIds.slice(start, start + 50);
      const rows = await this.db
        .prepare(
          `SELECT po.product_id AS product_id, MIN(o.image_url) AS image_url
             FROM catalog_product_offer AS po
             JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
             JOIN catalog_merchant AS m ON m.id = o.merchant_id
             JOIN catalog_source_permission AS sp ON sp.id = m.id
            WHERE po.product_id IN (${chunk.map(() => '?').join(',')})
              AND o.state = 'active'
              AND m.relationship = 'approved'
              AND sp.verdict = 'eligible'
              AND sp.images_permitted = 1
              AND o.image_url IS NOT NULL
              AND o.image_url LIKE 'https://%'
            GROUP BY po.product_id`,
        )
        .bind(...chunk)
        .all<Record<string, unknown>>();

      for (const row of rows.results) {
        if (row.image_url === null || row.image_url === undefined) continue;
        images.set(String(row.product_id), String(row.image_url));
      }
    }
    return images;
  }

  private async lowestItemPrices(
    productIds: readonly string[],
  ): Promise<ReadonlyMap<string, PricedCondition>> {
    const lowest = new Map<string, PricedCondition>();
    if (productIds.length === 0) return lowest;

    /*
     * CHUNKED AT 50 BIND PARAMETERS. D1 refuses a statement carrying more
     * than 100 of them (measured), and a listing may ask for 100 rows — so a
     * single IN list would fail on exactly the widest page a URL can request,
     * which is the page where a missing price would be most visible.
     */
    for (let start = 0; start < productIds.length; start += 50) {
      const chunk = productIds.slice(start, start + 50);
      const rows = await this.db
        .prepare(
          `SELECT po.product_id AS product_id,
                  MIN(CASE
                        WHEN o.sale_price_minor IS NOT NULL
                         AND o.sale_price_minor < o.list_price_minor
                        THEN o.sale_price_minor
                        ELSE o.list_price_minor
                      END) AS minor,
                  COUNT(DISTINCT o.currency) AS currencies,
                  MIN(o.currency) AS currency,
                  o.condition AS condition
             FROM catalog_product_offer AS po
             JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
             JOIN catalog_merchant AS m ON m.id = o.merchant_id
            WHERE po.product_id IN (${chunk.map(() => '?').join(',')})
              AND o.state = 'active'
              AND m.relationship = 'approved'
            GROUP BY po.product_id, o.condition`,
        )
        .bind(...chunk)
        .all<Record<string, unknown>>();

      for (const row of rows.results) {
        if (row.minor === null || row.minor === undefined) continue;
        /*
         * Offers in more than one currency have no lowest price, and the
         * minimum above would have compared two different units. Null is the
         * honest answer; a converted one would be invented.
         */
        if (exactInteger(row.currencies, 'currencies') > 1) continue;
        /*
         * ONE ROW PER CONDITION NOW, so the best one wins rather than the
         * cheapest. Grouping by condition as well as product is what makes
         * the currency test above mean something finer too: new offers that
         * agree on a currency still produce a figure when a used offer in
         * another currency exists, because they are no longer in one group.
         */
        const id = String(row.product_id);
        const condition = String(row.condition) as ItemCondition;
        const price = {
          amountMinor: exactInteger(row.minor, 'item_price_minor'),
          currency: String(row.currency),
        };
        const held = lowest.get(id);
        if (
          held === undefined ||
          CONDITION_RANK[condition] < CONDITION_RANK[held.condition] ||
          (condition === held.condition && price.amountMinor < held.price.amountMinor)
        ) {
          lowest.set(id, { price, condition });
        }
      }
    }
    return lowest;
  }

  /**
   * One product by slug, with its offers.
   *
   * THE OFFER QUERY IS GATED TWICE. The product must be inside the live
   * window, and each offer must still be active and belong to an APPROVED
   * merchant — because an offer row outlives the publication that included it,
   * and a merchant whose approval was withdrawn this morning must not still
   * be linked from a page published last night.
   */
  /**
   * Has this slug EVER been published, in any generation?
   *
   * Not the same question as `bySlug`, and the difference is what makes it
   * safe to fall back to an exported page. A slug with no row at all has
   * never been through this pipeline, so an exported page for it is a
   * different catalogue, not a stale copy of a record the pipeline withheld.
   * A slug that was published and later closed DOES have a row, answers true,
   * and must keep 404ing — serving its old exported page would be publishing
   * something the eligibility rules have since refused.
   *
   * Deliberately ignores the interval filter, which is the only query here
   * that may.
   */
  async everPublished(slug: string): Promise<boolean> {
    const row = await this.db
      .prepare('SELECT 1 AS present FROM catalog_published_product WHERE slug = ? LIMIT 1')
      .bind(slug)
      .first<{ present: number }>();
    return row !== null && row !== undefined;
  }

  /**
   * THE PUBLISHED ROWS FOR A SET OF SLUGS, AS LISTING CARDS.
   *
   * Exists for the browser-local watchlist, whose whole design rests on the
   * site never being told who is watching what. The browser keeps the list;
   * when a visitor opens it, the browser asks for the CURRENT price of those
   * slugs and nothing else travels. So the read has to be by slug, in one
   * statement, with no identifier anywhere in it.
   *
   * IT RETURNS `PublishedProduct`, NOT `ProductDetail`, AND THAT IS THE
   * POINT. `bySlug` is the detail read: offers, history, siblings, the
   * merchant claim. Calling it once per watched item would read an order of
   * magnitude more rows than the page needs and would turn a ten-item
   * watchlist into ten statements. This reads exactly what a card prints.
   *
   * ONE STATEMENT PER 50 SLUGS, for the measured 100-bind-parameter ceiling
   * D1 enforces: each chunk binds its slugs plus the two generation bounds.
   *
   * A SLUG THAT IS NOT LIVE SIMPLY HAS NO ROW HERE, and the caller must say
   * so rather than quietly dropping it. That is how a watched product being
   * withdrawn becomes visible to the person watching it instead of silently
   * disappearing from their own list.
   *
   * The order of the result follows the rows, not the argument: a caller that
   * needs its own order has the slugs and can impose it.
   */
  async bySlugs(slugs: readonly string[]): Promise<readonly PublishedProduct[]> {
    if (slugs.length === 0) return [];
    const live = await this.liveGeneration();
    /* Nothing published is an EMPTY ANSWER, exactly as `list()` treats it. */
    if (live === null) return [];

    /* Deduplicated before it reaches SQL: a repeated slug costs a bind
     * parameter and returns the same row twice. */
    const unique = [...new Set(slugs)];
    const rows: Record<string, unknown>[] = [];
    for (let at = 0; at < unique.length; at += 50) {
      const chunk = unique.slice(at, at + 50);
      const holes = chunk.map(() => '?').join(', ');
      const found = await this.db
        .prepare(
          `SELECT ${LIST_COLUMNS('catalog_published_product')}
             FROM catalog_published_product
             ${CATEGORY_OVERRIDE_JOIN('catalog_published_product')}
            WHERE catalog_published_product.slug IN (${holes})
              AND ${LIVE_WINDOW}`,
        )
        .bind(...chunk, live, live)
        .all<Record<string, unknown>>();
      rows.push(...found.results);
    }
    if (rows.length === 0) return [];

    /*
     * THE SAME TWO PER-PAGE READS THE LISTING MAKES, for the same reason:
     * the price is read live from the offers so a watchlist cannot quote a
     * figure the product page contradicts, and the photograph passes the
     * same licence gate it passes everywhere else.
     */
    const ids = rows.map((row) => String(row.product_id));
    const [prices, images] = await Promise.all([
      this.lowestItemPrices(ids),
      this.licensedImages(ids),
    ]);
    return rows.map((row) =>
      toPublished(
        row,
        prices.get(String(row.product_id)) ?? null,
        images.get(String(row.product_id)) ?? null,
      ),
    );
  }

  async bySlug(slug: string): Promise<ProductDetail | null> {
    const live = await this.liveGeneration();
    if (live === null) return null;

    const row = await this.db
      .prepare(
        `SELECT ${LIST_COLUMNS('catalog_published_product')}
           FROM catalog_published_product
           ${CATEGORY_OVERRIDE_JOIN('catalog_published_product')}
          WHERE catalog_published_product.slug = ? AND ${LIVE_WINDOW} LIMIT 1`,
      )
      .bind(slug, live, live)
      .first<Record<string, unknown>>();
    if (!row) return null;

    const productId = String(row.product_id);

    const offers = await this.db
      .prepare(
        `SELECT o.id, o.merchant_id, m.name AS merchant_name, o.merchant_offer_id,
                o.list_price_minor, o.sale_price_minor, o.currency,
                o.availability, o.condition, o.product_url,
                o.shipping_verified, o.shipping_cost_minor, o.shipping_destination,
                o.fees_verified, o.fees_total_minor, o.last_seen_at,
                m.affiliate_url, m.destination_url, m.relationship
           FROM catalog_product_offer AS po
           JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
           JOIN catalog_merchant AS m ON m.id = o.merchant_id
          WHERE po.product_id = ?
            AND o.state = 'active'
            AND m.relationship = 'approved'
          ORDER BY o.merchant_id`,
      )
      .bind(productId)
      .all<Record<string, unknown>>();

    const specifications = await this.db
      .prepare(
        `SELECT label, value FROM catalog_specification
          WHERE product_id = ? ORDER BY position, label`,
      )
      .bind(productId)
      .all<Record<string, unknown>>();

    const history = await this.db
      .prepare(
        `SELECT h.offer_id, h.observed_at, h.list_price_minor, h.sale_price_minor, h.currency
           FROM catalog_offer_price_history AS h
           JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
           ${APPROVED_HISTORY_JOIN}
          WHERE po.product_id = ? AND ${APPROVED_HISTORY_WHERE}
          ORDER BY h.observed_at DESC
          LIMIT 50`,
      )
      .bind(productId)
      .all<Record<string, unknown>>();

    /*
     * The detail page needs no extra query for its item price: the offers are
     * already here, and the listing's figure is derived from the same rule
     * over the same gated set.
     */
    const publicOffers = offers.results.map(toPublicOffer);

    const images = await this.licensedImages([productId]);

    return {
      ...toPublished(row, lowestItemPrice(publicOffers), images.get(productId) ?? null),
      offers: publicOffers,
      specifications: specifications.results.map((spec) => ({
        label: String(spec.label),
        value: String(spec.value),
      })),
      priceHistory: history.results.map((entry) => {
        const currency = String(entry.currency);
        return {
          offerId: String(entry.offer_id),
          observedAt: String(entry.observed_at),
          listPrice: {
            amountMinor: exactInteger(entry.list_price_minor, 'list_price_minor'),
            currency,
          },
          salePrice:
            entry.sale_price_minor === null || entry.sale_price_minor === undefined
              ? null
              : {
                  amountMinor: exactInteger(entry.sale_price_minor, 'sale_price_minor'),
                  currency,
                },
        };
      }),
    };
  }

  /**
   * Counts for a status page. Reads only the published side.
   *
   * It also carries the watchdog's own last check, which is not a count and
   * not about the catalogue at all. It is here because this is the one thing
   * the site publishes that an observer OUTSIDE our infrastructure can read,
   * and a watchdog that has stopped running is invisible from inside: it
   * alerts on faults, so silence is either "all well" or "dead since
   * November". An external check cannot tell those apart unless the pulse is
   * where it can reach it.
   *
   * Nothing here is private. A timestamp and the word `checked` say the
   * monitor ran; they do not say what it found. The count of open conditions
   * is deliberately NOT published — our internal faults are not the public's
   * business, and the external observer does not need them to tell a living
   * watchdog from a stopped one.
   */
  async summary(options?: { withWatchdog?: boolean }): Promise<{
    generation: number | null;
    products: number;
    categories: number;
    brands: number;
    newestVerifiedAt: string | null;
    catalogueCheckedAt: string | null;
    watchdogCheckedAt: string | null;
    watchdogOutcome: string | null;
    openAlerts: number;
    openCriticalAlerts: number;
    incidentsLastDay: number;
  }> {
    /*
     * The pulse is one more row read, and the rendered product list does not
     * show it. A caller that does not need it can say so — but the DEFAULT is
     * to read it, because the cost of forgetting must fall on the page that
     * wastes a read, not on the external monitor that would silently stop
     * being able to see whether anything is alive.
     */
    const watchdog =
      options?.withWatchdog === false
        ? {
            watchdogCheckedAt: null,
            watchdogOutcome: null,
            openAlerts: 0,
            openCriticalAlerts: 0,
            incidentsLastDay: 0,
          }
        : await this.watchdogPulse();
    const live = await this.liveGeneration();
    if (live === null) {
      return {
        generation: null,
        products: 0,
        categories: 0,
        brands: 0,
        newestVerifiedAt: null,
        catalogueCheckedAt: null,
        // The pulse is reported even with no live catalogue. An empty
        // catalogue is a legitimate state; it is not a reason to also go
        // quiet about whether anything is still watching.
        ...watchdog,
      };
    }
    /*
     * `brands` COUNTS MERCHANTS, NOT BRANDS.
     *
     * catalog_published_product.brand carries the SOURCE feed's brand
     * column, and that column holds the affiliate ADVERTISER — "Soundcore"
     * on all 251 offers, whatever the product actually is. The
     * manufacturer a visitor sees is derived at read time by
     * classifyBrand, and is not this.
     *
     * The number is right; only its name was ever wrong. The field keeps
     * the name its column has, and every surface that shows it to a
     * person must label it "merchant" — "brands 1" printed above Anker,
     * soundcore, eufy and Nebula cards is a plain contradiction on one
     * screen.
     */
    /*
     * WHEN THE CATALOGUE WAS LAST CHECKED, which is not when it last CHANGED.
     *
     * `data_verified_at` only advances when a publication happens, and a
     * publication only happens when the merchant's feed actually differs.
     * The runner checks twice a day; this merchant changes about once. So the
     * field named "verified" sits still through a perfectly healthy check,
     * and an observer reading it for freshness is reading the merchant's
     * publishing habits, not ours.
     *
     * Measured over 21-27 December 2026: the 02:17 cycle ran every day and
     * skipped publication on six of seven. On 24 December the 14:17 cycle
     * skipped too, so `newestVerifiedAt` stood still for 36 HOURS while the
     * pipeline ran four times without fault. The external heartbeat's limit
     * is 26 hours, and it duly failed and emailed — about nothing.
     *
     * That is the cost of conflating the two: a monitor that cries wolf gets
     * muted, and then it is no longer a monitor. So both are published, and
     * each can be given the threshold it deserves — hours for "did our
     * pipeline run", days for "has their feed gone quiet".
     *
     * Only 'ran' counts. A cycle can also be 'paused', 'budget_exhausted' or
     * 'failed', and a failed run that still advanced the clock would be the
     * same bug in the opposite direction: silence read as health.
     */
    const row = await this.db
      .prepare(
        `SELECT COUNT(*) AS products,
                COUNT(DISTINCT ${EFFECTIVE_CATEGORY('p')}) AS categories,
                COUNT(DISTINCT p.brand) AS brands,
                MAX(p.data_verified_at) AS newest,
                (SELECT MAX(started_at) FROM catalog_sync_cycle
                  WHERE outcome = 'ran') AS checked
           FROM catalog_published_product AS p
           ${CATEGORY_OVERRIDE_JOIN('p')}
          WHERE ${LIVE_WINDOW}`,
      )
      .bind(live, live)
      .first<Record<string, unknown>>();
    return {
      generation: live,
      products: exactInteger(row?.products ?? 0, 'products'),
      categories: exactInteger(row?.categories ?? 0, 'categories'),
      brands: exactInteger(row?.brands ?? 0, 'brands'),
      newestVerifiedAt:
        row?.newest === null || row?.newest === undefined ? null : String(row.newest),
      catalogueCheckedAt:
        row?.checked === null || row?.checked === undefined ? null : String(row.checked),
      ...watchdog,
    };
  }

  /**
   * The watchdog's one row, if it has ever written one.
   *
   * No try/catch. If this read fails the whole status endpoint fails, which is
   * the honest outcome: a database we cannot read is not a watchdog we can
   * vouch for, and answering `null` would report a dead monitor on the
   * strength of a broken query.
   */
  private async watchdogPulse(): Promise<{
    watchdogCheckedAt: string | null;
    watchdogOutcome: string | null;
    openAlerts: number;
    openCriticalAlerts: number;
    incidentsLastDay: number;
  }> {
    /*
     * OPEN ALERTS, because a freshness reading does not survive the gap
     * between two samples and an open row does.
     *
     * The external observer is a GitHub Actions cron. Its schedule says every
     * hour; measured over its own run history on 27 December 2026 the real
     * gap was a median of 8.3 hours. The watchdog outage of 26-27 December
     * lasted two hours and five minutes and fell entirely between two
     * samples, so a check reading only `watchdogCheckedAt` could not have
     * seen it and did not.
     *
     * An open alert is different in kind: it stays open until something
     * resolves it, so a sample taken six hours late still finds it. That is
     * what makes a rarely-sampled observer able to see a short fault.
     *
     * COUNTS ONLY. Not keys, not details, not the merchant or product a fault
     * concerns. "Two faults are open, one critical" tells an outsider the
     * site has a problem and nothing whatever about what it is, which is the
     * amount an external monitor needs and the most a public endpoint should
     * give. This stays a read: nothing here writes, and nothing here triggers
     * an alert.
     */
    /*
     * INCIDENTS IN THE LAST DAY, RESOLVED ONES INCLUDED.
     *
     * An open count still cannot see a fault that opened AND closed between
     * two samples, and that is the common case: the watchdog outage of 26-27
     * December lasted 2h05m while the observer's real gap is a median of 8.3
     * hours. By the time anything looked it would have been resolved and the
     * open count back to zero.
     *
     * The alert table keeps resolved rows deliberately — "how long did it
     * last" is the question asked immediately afterwards, and a deleted row
     * cannot answer it. Counting the last day's rows is what turns that
     * durability into something an outsider can see.
     *
     * ISO-8601 strings compare lexicographically, so the plain string
     * comparison is correct rather than a shortcut.
     */
    const row = await this.db
      .prepare(
        `SELECT
           (SELECT last_checked_at FROM catalog_watchdog_run WHERE id = 1) AS last_checked_at,
           (SELECT outcome FROM catalog_watchdog_run WHERE id = 1) AS outcome,
           (SELECT COUNT(*) FROM catalog_alert WHERE resolved_at IS NULL) AS open_alerts,
           (SELECT COUNT(*) FROM catalog_alert
             WHERE resolved_at IS NULL AND severity = 'critical') AS open_critical,
           (SELECT COUNT(*) FROM catalog_alert
             WHERE last_seen_at >= strftime('%Y-%m-%dT%H:%M:%S', 'now', '-1 day'))
             AS recent_incidents`,
      )
      .first<Record<string, unknown>>();
    if (row === null || row === undefined) {
      return {
        watchdogCheckedAt: null,
        watchdogOutcome: null,
        openAlerts: 0,
        openCriticalAlerts: 0,
        incidentsLastDay: 0,
      };
    }
    return {
      watchdogCheckedAt:
        row.last_checked_at === null || row.last_checked_at === undefined
          ? null
          : String(row.last_checked_at),
      watchdogOutcome:
        row.outcome === null || row.outcome === undefined ? null : String(row.outcome),
      openAlerts: exactInteger(row.open_alerts ?? 0, 'openAlerts'),
      openCriticalAlerts: exactInteger(row.open_critical ?? 0, 'openCriticalAlerts'),
      incidentsLastDay: exactInteger(row.recent_incidents ?? 0, 'incidentsLastDay'),
    };
  }
}

/* ──────────────────────────── helpers ──────────────────────────── */

function clamp(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return DEFAULT_LIMIT;
  return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
}

/** Escapes LIKE wildcards so a search for `50%` is not a search for anything. */
function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}

/** The same folding `searchText` was built with, so a query can match it. */
function normaliseQuery(value: string): string {
  return value
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/*
 * `fromItemPrice` is a PARAMETER rather than a column, because it is not one.
 * The published row carries the delivered from-price that publication decided;
 * the item price is read from the offers that are live right now, so that a
 * card and the product page it links to cannot quote different figures.
 */
function toPublished(
  row: Record<string, unknown>,
  lowestItem: PricedCondition | null,
  imageUrl: string | null = null,
): PublishedProduct {
  const minor = row.from_price_minor;
  return {
    productId: String(row.product_id),
    slug: String(row.slug),
    title: String(row.title),
    brand: row.brand === null || row.brand === undefined ? null : String(row.brand),
    categorySlug:
      row.category_slug === null || row.category_slug === undefined
        ? null
        : String(row.category_slug),
    dataVerifiedAt: String(row.data_verified_at),
    fromPrice:
      minor === null || minor === undefined
        ? null
        : {
            amountMinor: exactInteger(minor, 'from_price_minor'),
            currency: String(row.from_currency),
          },
    fromItemPrice: lowestItem === null ? null : lowestItem.price,
    fromItemCondition: lowestItem === null ? null : lowestItem.condition,
    imageUrl,
    offerCount: exactInteger(row.offer_count ?? 0, 'offer_count'),
  };
}

/**
 * The lowest of these offers' item prices, or null.
 *
 * The same rule `rankOffers` applies to delivered costs: a single currency or
 * no answer. Mixed currencies have no lowest without an exchange rate, and
 * this system is not authorised to hold one.
 */
function lowestItemPrice(
  offers: readonly { readonly itemPrice: Money; readonly condition: string }[],
): PricedCondition | null {
  /*
   * THE SET IS NARROWED BEFORE THE MINIMUM IS TAKEN, exactly as the SQL
   * version narrows it, so the detail page and the listing cannot disagree
   * about what the product's price is.
   */
  const best = bestConditionOf(offers.map((offer) => offer.condition as ItemCondition));
  if (best === null) return null;
  const comparable = offers.filter((offer) => offer.condition === best);

  let lowest: Money | null = null;
  for (const offer of comparable) {
    if (lowest === null) {
      lowest = offer.itemPrice;
      continue;
    }
    if (offer.itemPrice.currency !== lowest.currency) return null;
    if (offer.itemPrice.amountMinor < lowest.amountMinor) lowest = offer.itemPrice;
  }
  return lowest === null ? null : { price: lowest, condition: best };
}

function toPublicOffer(row: Record<string, unknown>): PublicOffer {
  const currency = String(row.currency);
  const money = (value: unknown, field: string): Money | null =>
    value === null || value === undefined
      ? null
      : { amountMinor: exactInteger(value, field), currency };

  const list = { amountMinor: exactInteger(row.list_price_minor, 'list_price_minor'), currency };
  const sale = money(row.sale_price_minor, 'sale_price_minor');
  // The lower of list and sale, matching itemPrice() in offer.ts.
  const item = sale !== null && sale.amountMinor < list.amountMinor ? sale : list;

  const shippingVerified = row.shipping_verified === 1 || row.shipping_verified === true;
  const feesVerified = row.fees_verified === 1 || row.fees_verified === true;
  const shippingCost = money(row.shipping_cost_minor, 'shipping_cost_minor');
  const feesTotal = money(row.fees_total_minor, 'fees_total_minor');

  /*
   * A delivered total only when EVERY component is verified and in one
   * currency. No partial sums and no best effort: an "estimated total" is the
   * failure mode this whole project exists to avoid, and a reader is the
   * easiest place for one to appear.
   */
  const deliveredTotal =
    shippingVerified &&
    feesVerified &&
    shippingCost !== null &&
    feesTotal !== null &&
    shippingCost.currency === currency &&
    feesTotal.currency === currency
      ? {
          amountMinor: item.amountMinor + shippingCost.amountMinor + feesTotal.amountMinor,
          currency,
        }
      : null;

  const affiliate = row.affiliate_url;
  const destination = row.destination_url;
  return {
    offerId: String(row.id),
    merchantId: String(row.merchant_id),
    merchantName:
      row.merchant_name === null || row.merchant_name === undefined
        ? null
        : String(row.merchant_name),
    merchantOfferId: String(row.merchant_offer_id),
    itemPrice: item,
    listPriceMinor:
      typeof row.list_price_minor === 'number' &&
      Number.isInteger(row.list_price_minor) &&
      row.list_price_minor > item.amountMinor
        ? row.list_price_minor
        : null,
    availability: String(row.availability),
    condition: String(row.condition),
    /*
     * THE PRODUCT'S OWN URL WINS, and the order used to be the other way round.
     *
     * `catalog_merchant.affiliate_url` and `destination_url` are ONE url for a
     * whole programme; they cannot name a product. CJ's tracking link is
     * per product — `linkCode(pid:) { clickUrl }`, which the feed carries in
     * its LINK column and the importer stores as `product_url`. Preferring the
     * merchant-level field therefore sent every one of 218 products to
     * soundcore.com's front page, which is not where somebody who clicked a
     * named product expects to arrive, and is not a link that would be
     * credited either.
     *
     * The merchant-level fields stay as a FALLBACK, for a programme whose
     * feed carries no per-product link at all. They are still gated: the
     * table CHECK refuses an `affiliate_url` on a merchant that is not
     * approved, so an unapproved merchant cannot acquire one by configuration.
     */
    destinationUrl: firstUrl(row.product_url, affiliate, destination),
    shippingVerified,
    shippingCost,
    shippingDestination:
      row.shipping_destination === null || row.shipping_destination === undefined
        ? null
        : String(row.shipping_destination),
    feesVerified,
    deliveredTotal,
    lastSeenAt: String(row.last_seen_at),
  };
}

/** The first of these that is actually a url, in the order given. */
function firstUrl(...candidates: readonly unknown[]): string {
  for (const candidate of candidates) {
    if (candidate === null || candidate === undefined) continue;
    const value = String(candidate).trim();
    if (value !== '') return value;
  }
  return '';
}

/*
 * A SHORT, STABLE FINGERPRINT OF THE IMAGE-LICENCE TABLE, for the cache epoch.
 *
 * WHY A HASH AT ALL. The licence state is a SET of rows, and the epoch is
 * interpolated into a cache key — a URL. Putting the rows in verbatim is
 * lossless and legible at two merchants and a 1.5 KB key at a hundred, so the
 * thing that has to be bounded is length, not information.
 *
 * WHY IT IS SORTED FIRST. `group_concat` makes no promise about row order.
 * Sorting makes the fingerprint a property of the SET rather than of the order
 * SQLite happened to return, so an unchanged table cannot mint a new epoch.
 *
 * WHY FNV-1a AND NOT SHA-256. `crypto.subtle` would make this function async
 * and would fail the read path outright wherever a WebCrypto global is
 * missing; `node:crypto` is not importable here at all — this module is
 * bundled into a Worker, and a dynamic require of it is the build failure
 * documented at the top of apps/web/worker/catalog.ts. There is no adversary
 * to defend against: nobody chooses the contents of this table in order to
 * collide with a previous state of it. What is needed is that two DIFFERENT
 * states almost never produce the same 64 bits, and over the handful of
 * states this table will ever hold that probability is on the order of 1e-17.
 * A collision would cost up to one TTL of staleness, not a wrong answer
 * forever.
 *
 * The empty table hashes like any other string, so "no licence rows" is a
 * state with its own fingerprint rather than a special case.
 */
function digest(value: string): string {
  const parts = value === '' ? [] : value.split('\u001f');
  const canonical = [...parts].sort().join('\u001f');
  /* FNV-1a, 64-bit. BigInt because the multiply overflows 53 bits at once. */
  let hash = 14_695_981_039_346_656_037n;
  for (const byte of new TextEncoder().encode(canonical)) {
    hash ^= BigInt(byte);
    hash = (hash * 1_099_511_628_211n) & 0xffff_ffff_ffff_ffffn;
  }
  return hash.toString(16).padStart(16, '0');
}
