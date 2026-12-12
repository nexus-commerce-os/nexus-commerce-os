/*
 * HOW A LISTING IS ORDERED, AND WHAT EACH ORDER PROMISES.
 *
 * The listing used to offer "Cheapest delivered", which was ambiguous in the
 * worst possible way: every product on the live site has an UNKNOWN delivered
 * total, so the option named the one figure the catalogue almost never has,
 * and the honest `NULLS LAST` behind it meant the sort did nothing visible.
 * A control that appears to rank by price and does not is the decorative
 * control this project refuses to ship.
 *
 * So the options are named for exactly what they order by, and each one states
 * what it does with the rows it cannot rank:
 *
 *   item_price_asc       lowest ITEM price (shipping excluded, and said so)
 *   item_price_desc      highest item price
 *   delivered_total_asc  lowest VERIFIED delivered total — item + shipping
 *                        + fees, all of them stated by the merchant
 *   price_drop           biggest drop against this offer's OWN observed
 *                        history, in percent
 *   newest               most recently first published
 *   freshest             most recently re-verified
 *   relevance            only with a search; phrase match first
 *   title                A-Z
 *
 * FOUR RULES THAT ARE NOT NEGOTIABLE HERE.
 *
 * 1. AN UNKNOWN PRICE IS NOT ZERO. SQLite sorts NULL first, so every price
 *    order puts `IS NULL` last explicitly — in BOTH directions, including
 *    descending, where the naive `DESC` would also lead with the unknowns.
 *
 * 2. UNKNOWN SHIPPING IS NOT FREE. `delivered_total_asc` ranks only rows whose
 *    delivered total a merchant actually stated. The rest follow, labelled by
 *    the card as an item price with shipping not stated. They are never mixed
 *    into the ranked block by treating the missing part as 0.
 *
 * 3. TWO CURRENCIES ARE NOT COMPARABLE. There is no authorised exchange rate
 *    in this system, so there is no "lower" between $9 and €9. Price orders
 *    therefore sort by currency FIRST and by amount within it: the catalogue
 *    groups rather than converts, and /how-we-rank says so. Today every offer
 *    is USD, so this is invisible — which is exactly when it must already be
 *    right.
 *
 * 4. COMMISSION IS NOT A SORT KEY. No expression in this file reads a
 *    commission, a payout or a network rate, and a test asserts it.
 */

/** The item price rule from `offer.ts`, in SQL. Sale price only when it is lower. */
const ITEM_PRICE = `CASE
            WHEN o.sale_price_minor IS NOT NULL AND o.sale_price_minor < o.list_price_minor
            THEN o.sale_price_minor ELSE o.list_price_minor END`;

const HISTORY_ITEM_PRICE = `CASE
                WHEN ph.sale_price_minor IS NOT NULL AND ph.sale_price_minor < ph.list_price_minor
                THEN ph.sale_price_minor ELSE ph.list_price_minor END`;

/** Live offers of approved merchants for the row being ordered. */
const LIVE_OFFERS = `FROM catalog_product_offer AS po
         JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
         JOIN catalog_merchant AS m ON m.id = o.merchant_id
        WHERE po.product_id = catalog_published_product.product_id
          AND o.state = 'active'
          AND m.relationship = 'approved'`;

/*
 * The lowest item price, as a correlated scalar — the same rule
 * `lowestItemPrices()` uses for display, so the order of a page and the prices
 * printed on it cannot disagree. Multi-currency yields NULL, because a minimum
 * across currencies would be a comparison nobody authorised.
 */
const LOWEST_ITEM_PRICE = `(SELECT CASE WHEN COUNT(DISTINCT o.currency) = 1
                                        THEN MIN(${ITEM_PRICE}) ELSE NULL END
       ${LIVE_OFFERS})`;

const LOWEST_ITEM_CURRENCY = `(SELECT CASE WHEN COUNT(DISTINCT o.currency) = 1
                                          THEN MIN(o.currency) ELSE NULL END
       ${LIVE_OFFERS})`;

/*
 * THE BIGGEST GENUINE DROP, IN BASIS POINTS.
 *
 * Per offer, never across merchants: merchant A having charged $50 while
 * merchant B charges $20 today is a cheaper merchant, NOT a price drop, and
 * ranking it as one would be a fabricated saving. So the high and the current
 * price belong to the SAME offer, the high comes from
 * `catalog_offer_price_history` — rows written one per offer per import run,
 * i.e. real observations — and an offer whose history is in another currency
 * is excluded rather than converted.
 *
 * Basis points rather than money, so a $5 fall from $10 outranks $5 from $500,
 * and integer arithmetic throughout because D1 has no decimals to lose.
 *
 * COST: one correlated subquery per candidate row, which is fine for a
 * catalogue of this size and would not be at 50,000 products. See
 * docs/engineering/capacity.md.
 */
const BIGGEST_DROP_BP = `(SELECT MAX(
          CASE WHEN d.hi IS NULL OR d.hi <= 0 OR d.cur IS NULL OR d.hi <= d.cur
                 OR d.foreign_readings > 0
               THEN NULL
               ELSE ((d.hi - d.cur) * 10000) / d.hi END)
       FROM (SELECT ${ITEM_PRICE} AS cur,
                    (SELECT MAX(${HISTORY_ITEM_PRICE})
                       FROM catalog_offer_price_history AS ph
                      WHERE ph.offer_id = o.id AND ph.observed_at >= ?) AS hi,
                    (SELECT COUNT(*) FROM catalog_offer_price_history AS ph2
                      WHERE ph2.offer_id = o.id AND ph2.observed_at >= ?
                        AND ph2.currency IS NOT o.currency) AS foreign_readings
             ${LIVE_OFFERS}) AS d)`;

/** How far back a price drop may be claimed from. */
export const DROP_WINDOW_DAYS = 90;

export type ProductSort =
  | 'relevance'
  | 'item_price_asc'
  | 'item_price_desc'
  | 'delivered_total_asc'
  | 'price_drop'
  | 'newest'
  | 'freshest'
  | 'title';

/** The menu, in the order a visitor sees it. */
export const PRODUCT_SORTS: readonly { readonly key: ProductSort; readonly label: string }[] = [
  { key: 'relevance', label: 'Search relevance' },
  { key: 'item_price_asc', label: 'Lowest item price' },
  { key: 'item_price_desc', label: 'Highest item price' },
  { key: 'delivered_total_asc', label: 'Lowest verified delivered total' },
  { key: 'price_drop', label: 'Biggest verified price drop' },
  { key: 'newest', label: 'Newest products' },
  { key: 'freshest', label: 'Most recently verified' },
  { key: 'title', label: 'Name A–Z' },
];

const KEYS = new Set<string>(PRODUCT_SORTS.map((s) => s.key));

/*
 * URLS ALREADY IN THE WILD KEEP WORKING. `?sort=cheapest` meant "lowest
 * verified delivered total" and is mapped to it rather than dropped — the name
 * was ambiguous, the behaviour was not.
 */
const LEGACY: Readonly<Record<string, ProductSort>> = {
  cheapest: 'delivered_total_asc',
};

/**
 * What a URL asked for, resolved to something this module can order by.
 *
 * `relevance` without a search term is meaningless, so it falls back to the
 * default rather than ordering by nothing.
 */
export function normaliseSort(raw: string | null | undefined, hasQuery: boolean): ProductSort {
  const asked = raw === null || raw === undefined ? '' : raw;
  const key = KEYS.has(asked) ? (asked as ProductSort) : (LEGACY[asked] ?? null);
  if (key === null) return hasQuery ? 'relevance' : 'title';
  if (key === 'relevance' && !hasQuery) return 'title';
  return key;
}

/**
 * The ORDER BY, and anything it needs bound.
 *
 * EVERY ORDER ENDS WITH `slug ASC`. The slug is unique, so the order is total:
 * the same page of the same query returns the same rows in the same places,
 * which is what makes pagination safe. Ending with `title` instead left two
 * products with the same title free to swap places between page 2 and page 3 —
 * one would appear twice and the other never.
 */
export function orderByFor(
  sort: ProductSort,
  options: { readonly phrase?: string | null; readonly now?: Date } = {},
): { readonly sql: string; readonly bind: readonly unknown[] } {
  switch (sort) {
    case 'item_price_asc':
      return {
        sql: `${LOWEST_ITEM_PRICE} IS NULL, ${LOWEST_ITEM_CURRENCY}, ${LOWEST_ITEM_PRICE} ASC, slug ASC`,
        bind: [],
      };
    case 'item_price_desc':
      // `IS NULL` first even here: a plain DESC would put the unknowns on top.
      return {
        sql: `${LOWEST_ITEM_PRICE} IS NULL, ${LOWEST_ITEM_CURRENCY}, ${LOWEST_ITEM_PRICE} DESC, slug ASC`,
        bind: [],
      };
    case 'delivered_total_asc':
      return {
        sql: 'from_price_minor IS NULL, from_currency, from_price_minor ASC, slug ASC',
        bind: [],
      };
    case 'price_drop': {
      const since = new Date(
        (options.now?.getTime() ?? Date.now()) - DROP_WINDOW_DAYS * 86_400_000,
      ).toISOString();
      return {
        sql: `${BIGGEST_DROP_BP} IS NULL, ${BIGGEST_DROP_BP} DESC, slug ASC`,
        // Four binds: the expression appears twice and carries two each.
        bind: [since, since, since, since],
      };
    }
    case 'newest':
      /*
       * FIRST published, not last touched. `published_at` moves every time a
       * generation re-publishes an unchanged product, so ordering by it would
       * call the whole catalogue new after every cycle.
       */
      return { sql: 'first_generation DESC, published_at DESC, slug ASC', bind: [] };
    case 'freshest':
      return { sql: 'data_verified_at DESC, slug ASC', bind: [] };
    case 'relevance': {
      /*
       * NOT A SCORING ENGINE, and it does not pretend to be one: rows whose
       * search text contains the typed phrase CONTIGUOUSLY come first, then
       * the shortest title (a title that is mostly the query is more likely to
       * be the thing), then the slug. Every row here already matched every
       * term — the WHERE clause did that — so this only decides which of the
       * matches a reader sees first.
       */
      const phrase = (options.phrase ?? '').trim();
      if (phrase === '') return { sql: 'length(title) ASC, slug ASC', bind: [] };
      return {
        sql: `CASE WHEN search_text LIKE ? ESCAPE '\\' THEN 0 ELSE 1 END ASC, length(title) ASC, slug ASC`,
        bind: [`%${phrase.replace(/[\\%_]/g, (c) => `\\${c}`)}%`],
      };
    }
    case 'title':
    default:
      return { sql: 'title ASC, slug ASC', bind: [] };
  }
}
