/*
 * THE PUBLIC CATALOGUE ON honesttotal.com.
 *
 * Every read goes through `PublicCatalogue`, which is the only code that
 * knows the generation-interval filter. This file writes no catalogue SQL of
 * its own, deliberately: a second copy of that filter is how rows that were
 * withheld — an unapproved merchant, a quarantined record, a half-built
 * generation — end up served to the public.
 *
 * WHAT THE PRODUCTION DATABASE CONTAINS TODAY: nothing. No merchant has been
 * authorised, so there is no eligible product, so the publication pointer has
 * never moved. So these routes step aside and let the exported catalogue —
 * the specification-only records that survived the source-terms audit — keep
 * serving /products, which is what honesttotal.com shows today. They render
 * an honest empty state only when there is no exported page either, and they
 * never render fixtures. The populated version of exactly this code runs on
 * the staging Worker against the staging database.
 *
 * NOTHING HERE WRITES. The only write path on this Worker is the waitlist, and
 * it is untouched.
 */
/*
 * THE READ MODULE ONLY, not the package's worker entry.
 *
 * `dist/worker.js` re-exports the ingestion pipeline, which reaches
 * `publication/fingerprint` and `node:crypto` — and this Worker has no
 * `nodejs_compat` flag, so the runtime refused to start at all:
 * "Dynamic require of node:crypto is not supported". Caught by Playwright
 * before it reached the live site.
 *
 * Importing the read path directly is the right answer rather than a
 * workaround. The public site has no business bundling the importer: it is a
 * smaller bundle, it pulls in no Node builtins, and code that cannot be
 * reached cannot be a vulnerability.
 */
import type {
  CatalogueFacets,
  ListQuery,
  ProductDetail,
  ProductFamily,
  PublishedProduct,
} from '../../../services/catalog/dist/public/read.js';
import type { Money } from '../../../services/catalog/dist/money.js';
import type { ItemCondition } from '../../../services/catalog/dist/offer.js';
import { generationScoped, generationScopedMap } from './catalog-cache.js';
import { PublicCatalogue } from '../../../services/catalog/dist/public/read.js';
/*
 * The sort menu comes from the same module that builds the ORDER BY, so the
 * options a visitor is offered and the orders the database can actually
 * perform are one list. A menu that offers a sort nothing implements is the
 * decorative control this project refuses to ship.
 */
import { PRODUCT_SORTS, normaliseSort } from '../../../services/catalog/dist/public/sort.js';
import {
  CONDITIONS_UNKNOWN,
  priceBasis,
} from '../../../services/catalog/dist/public/price-basis.js';
import {
  CLASSIFY_RULES_VERSION,
  classifyBrand,
  classifyCategory,
} from '../../../services/catalog/dist/public/classify.js';

/*
 * The adapter's own D1 shape, imported rather than restated.
 *
 * A local copy typechecked and was wrong in the way a local copy always is:
 * `prepare` returned `unknown`, so the compiler refused the real binding.
 * Importing the interface means a change to it is a compile error here rather
 * than a runtime surprise on the live site.
 */
import type { D1Like } from '../../../services/catalog/dist/store/d1/d1-client.js';

export interface CatalogEnv {
  readonly CATALOG?: D1Database;
  /*
   * OUTBOUND REDIRECT AND CLICK COUNTING — OFF UNLESS THIS SAYS '1'.
   *
   * Counting clicks means routing them through `/go/<offerId>`, and that puts
   * a D1 read between a buyer and the shop. Before it existed the link was a
   * plain href that worked whatever the database was doing. INC-0015 was D1
   * read exhaustion: the one failure we have actually had is exactly the one
   * that would now break every affiliate click.
   *
   * So the measurement is opt-in, and stays off through the recovery
   * observation window. Off, `handleOutboundClick` declines the route before
   * it constructs a catalogue, and the rendered link is the merchant's own
   * URL again — the path that has been working all along.
   */
  readonly OUTBOUND_REDIRECT?: string;
  /*
   * The asset service, so these routes can ask whether the exported site
   * already has a page for this path before deciding to answer themselves.
   * Optional because the unit suites construct an env without it; a missing
   * one simply means "nothing exported", which is the safe reading.
   */
  readonly ASSETS?: Fetcher;
}

const MAX_AGE_SECONDS = 60;

/*
 * A MISSING TABLE IS A FAILURE, NOT AN EMPTY CATALOGUE.
 *
 * `wrangler dev --local` hands the Worker a D1 with no tables, and for a
 * moment this file treated that as "nothing published" to get the browser
 * tests green. That was the wrong direction, and it is worth saying why
 * rather than just reverting it: a production database that had lost its
 * schema would then have shown a visitor a tidy "no products yet" page while
 * the real answer was "this is broken". Zero products and a broken read are
 * different facts and must not render the same.
 *
 * So every database error is still treated as a failure here. What changed is
 * only what a visitor gets WHILE it is failing: the exported catalogue, if the
 * site has one, instead of a 503 over the top of a page that works. The claim
 * "nothing is published" is never made on a failed read, which is the part
 * that mattered.
 *
 * `wrangler dev --local` is therefore the no-schema case on purpose: the
 * browser suite exercises the fall-through, and `worker/catalog.test.ts`
 * exercises the 503 with an asset service that has no page to offer.
 */
/**
 * Cache headers for catalogue responses.
 *
 * SIXTY SECONDS, and `stale-while-revalidate` on top. The point of reading
 * from D1 rather than a build artefact is that a price change appears without
 * a deploy — a long cache would hand that property straight back. A minute is
 * short enough that "without redeploying" stays true in any sense a visitor
 * cares about, and long enough that a burst of traffic does not become a burst
 * of database reads.
 *
 * NOT `no-store`: that is for the nonce-bearing HTML the asset path serves,
 * and these responses carry no nonce.
 */
function cacheHeaders(status = 200): Record<string, string> {
  /*
   * A FAILURE IS NEVER CACHED.
   *
   * Every response went out with the same sixty-second edge cache, including
   * the 503 that says the catalogue could not be read. So a transient
   * database fault kept the site down for up to a minute after the database
   * had recovered — five, counting the stale window — and a 404 for a product
   * that has just been published would keep saying 404.
   *
   * Caching an answer is a claim that it will still be true shortly. That is
   * a reasonable claim about a price and an unreasonable one about an outage.
   */
  if (status >= 400) return { 'cache-control': 'no-store' };
  return {
    'cache-control': `public, max-age=0, s-maxage=${MAX_AGE_SECONDS}, stale-while-revalidate=300`,
  };
}

/*
 * THE API'S OWN POLICY, which is STRICTER than a document's.
 *
 * MEASURED ON PRODUCTION, Worker 1289169f: /api/catalog/summary came back
 * with `default-src 'self'` and a script nonce — the policy written for
 * DOCUMENTS. Better than the nothing it had before, and still wrong: these
 * endpoints return JSON and never a document, so nothing legitimate should
 * ever load from them, and `default-src 'none'` is what says so. The
 * waitlist API has said that since November; the catalogue API never did,
 * because it builds its responses here rather than through index.ts.
 *
 * `withDocumentSecurity` fills in only UNSET headers, which is exactly the
 * rule that lets this stand — and the test asserting the API "keeps its own
 * stricter policy" was passing against the document policy, because it
 * checked that a CSP was PRESENT and never that it was the strict one. A test
 * weaker than its own name is how this survived a review of its own fix.
 */
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'";

function json(body: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'content-security-policy': API_CSP,
      ...cacheHeaders(status),
      ...extra,
    },
  });
}

/**
 * The catalogue API.
 *
 * Returns null when the path is not ours, so the caller falls through to the
 * asset service rather than this file having to know about every other route.
 */
export async function handleCatalogApi(
  request: Request,
  env: CatalogEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/api/catalog/')) return null;

  /*
   * THE ONE POST, TAKEN BEFORE THE METHOD GUARD. See handleWatched for why a
   * watchlist lookup must not be a GET: its argument is the visitor's own
   * list, and a query string is a log entry.
   */
  if (url.pathname === '/api/catalog/watched') return await handleWatched(request, env);

  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return json({ error: 'method not allowed' }, 405);
  }

  /*
   * NO BINDING IS A FAILURE.
   *
   * The first version of this served an empty catalogue instead, reasoning
   * that a configuration gap should not look like an outage. That is backwards:
   * it makes an outage look like a configuration-free empty shop, and a
   * visitor cannot tell that the site simply forgot its database.
   */
  if (env.CATALOG === undefined) {
    // A deploy without the binding is a MISCONFIGURATION, not an empty shop.
    // This used to answer 200 with an empty list, which made a missing
    // database indistinguishable from a catalogue nobody has published into.
    console.error('catalogue: the CATALOG binding is absent from this deployment');
    return json({ error: 'the catalogue is not configured in this deployment' }, 503, {
      'cache-control': 'no-store',
    });
  }

  /*
   * ONE INSTANCE PER REQUEST, so the live generation is read once and reused
   * instead of once per method. See the option's own comment in
   * services/catalog/src/public/read.ts for why this is not the default:
   * a long-lived caller must still see a republish or a rollback.
   */
  const catalogue = new PublicCatalogue(env.CATALOG as unknown as D1Like, {
    pinGeneration: true,
  });
  const path = url.pathname.slice('/api/catalog/'.length);

  try {
    if (path === 'summary') return json(await catalogue.summary());
    /*
     * RAW, NOT NORMALISED, and that is the deliberate half of this split.
     *
     * The pages print `categoryLabel(...)` so a reader never sees "clip
     * earbuds" beside "Smart Lock". This endpoint is a data surface: it
     * serves the merchant's own wording, which is what is actually stored,
     * so "preserve the original merchant data" still has somewhere to be
     * true. test/category-taxonomy.test.mjs pins both halves.
     */
    if (path === 'categories') return json({ categories: await catalogue.categories() });
    if (path === 'brands') {
      /*
       * THIS ENDPOINT USED TO CALL THE ADVERTISER A BRAND.
       *
       * `catalogue.brands()` groups the stored column, and that column is
       * the advertiser's name — so this answered "Soundcore: 215" for a
       * catalogue holding Anker, eufy and Nebula hardware. The counts are
       * still worth serving, under the name of what they actually count,
       * next to the version of the rule that derives the real brand, so a
       * consumer can tell the two apart instead of guessing which it got.
       */
      return json({
        advertisers: await catalogue.brands(),
        brandRulesVersion: BRAND_RULES_VERSION,
        note: "advertisers are the feed's own brand column, which names the affiliate programme, not the manufacturer",
      });
    }
    if (path === 'products') return json(await catalogue.list(queryFrom(url)));
    if (path.startsWith('products/')) {
      const slug = decodeURIComponent(path.slice('products/'.length));
      const detail = await catalogue.bySlug(slug);
      return detail === null ? json({ error: 'not found' }, 404) : json(detail);
    }
  } catch (error) {
    // The message, never the query. A database error can carry a fragment of
    // SQL, and this response is public.
    console.error(`catalogue read failed: ${(error as Error).message}`);
    return json({ error: 'the catalogue is temporarily unavailable' }, 503, {
      'cache-control': 'no-store',
    });
  }

  return json({ error: 'not found' }, 404);
}

/*
 * THE WATCHLIST LOOKUP.
 *
 * A watchlist normally means an account: a row with your identifier on it, a
 * cookie to recognise you by, and a promise about what is done with both.
 * This one is a list in your own browser. The site never learns who keeps it,
 * and there is no table it could be written into.
 *
 * So this endpoint answers one question and keeps nothing: given these slugs,
 * what do they cost NOW. It is the only POST in the catalogue API, and the
 * method is the point rather than a preference -- a GET would put the list in
 * a query string, where it would land in a request log, and "we keep no
 * record of who watches what" would stop being true of our own logs.
 *
 * THE COST IS BOUNDED AND DELIBERATE. `bySlugs` reads a listing row rather
 * than a detail record, in one statement per fifty slugs, capped at sixty per
 * request. This database has been exhausted once; a feature whose read cost
 * grew with the length of someone's list would put that budget in a
 * visitor's hands instead of ours.
 */
const WATCH_MAX = 60;

/** Larger than sixty slugs can be, small enough that a junk body is refused early. */
const WATCH_BODY_LIMIT = 8192;

/*
 * A SLUG AS THIS CATALOGUE ACTUALLY MAKES THEM: lower-case, digits, hyphens,
 * no slash. Anything else cannot match a published row, so it is dropped
 * before it reaches SQL rather than bound into an IN list -- a rejected
 * request would tell a prober which shapes we consider interesting, and
 * binding them would spend parameters on guesses.
 */
const WATCH_SLUG = /^[a-z0-9][a-z0-9-]{0,118}[a-z0-9]$/;

const NO_STORE = { 'cache-control': 'no-store' } as const;

async function handleWatched(request: Request, env: CatalogEnv): Promise<Response> {
  if (request.method !== 'POST') {
    return json({ error: 'method not allowed' }, 405, { ...NO_STORE, allow: 'POST' });
  }

  /*
   * NO BINDING IS A FAILURE, the same rule the rest of this API follows. An
   * empty answer here would tell a visitor their saved products no longer
   * exist, which is a far worse lie than an honest 503.
   */
  if (env.CATALOG === undefined) {
    console.error('watchlist: the CATALOG binding is absent from this deployment');
    return json({ error: 'the catalogue is not configured in this deployment' }, 503, NO_STORE);
  }

  let body: string;
  try {
    body = await request.text();
  } catch {
    return json({ error: 'the request body could not be read' }, 400, NO_STORE);
  }
  if (body.length > WATCH_BODY_LIMIT) {
    return json({ error: 'the request body is too large' }, 413, NO_STORE);
  }

  let asked: unknown;
  try {
    asked = JSON.parse(body === '' ? 'null' : body);
  } catch {
    return json({ error: 'the request body must be JSON' }, 400, NO_STORE);
  }
  const slugs = (asked as { slugs?: unknown } | null)?.slugs;
  if (!Array.isArray(slugs)) {
    return json({ error: 'expected {"slugs": [...]}' }, 400, NO_STORE);
  }
  if (slugs.length > WATCH_MAX) {
    return json({ error: `at most ${WATCH_MAX} slugs in one request` }, 400, NO_STORE);
  }

  const wanted = slugs.filter(
    (slug): slug is string => typeof slug === 'string' && WATCH_SLUG.test(slug),
  );
  /*
   * NOTHING ASKABLE MEANS NOTHING ASKED. An empty list is a legitimate state
   * -- a visitor who cleared their watchlist -- and it must not cost a read.
   */
  if (wanted.length === 0) return json({ products: [] }, 200, NO_STORE);

  try {
    const catalogue = new PublicCatalogue(env.CATALOG as unknown as D1Like, {
      pinGeneration: true,
    });
    const found = await catalogue.bySlugs(wanted);
    return json(
      {
        products: found.map((item) => ({
          slug: item.slug,
          title: item.title,
          offerCount: item.offerCount,
          dataVerifiedAt: item.dataVerifiedAt,
          /*
           * A FLAG, NEVER THE MERCHANT'S URL. The browser builds
           * `/img/<slug>` from this, which is our own origin and the same
           * proxy every other page uses; handing out the upstream address
           * would put a third-party image host in the browser for the first
           * time on this site.
           */
          image: item.imageUrl !== null,
          deliveredTotal: item.fromPrice,
          itemPrice: item.fromItemPrice,
          /*
           * Sent so the watchlist can say the same thing every other card
           * says. Without it this one surface shows a used unit's price
           * under the unqualified words "lowest item price".
           */
          itemCondition: item.fromItemCondition,
        })),
      },
      200,
      NO_STORE,
    );
  } catch (error) {
    // The message, never the query -- the same rule the listing API follows.
    console.error(`watchlist read failed: ${(error as Error).message}`);
    return json({ error: 'the catalogue is temporarily unavailable' }, 503, NO_STORE);
  }
}

/**
 * Far beyond any real catalogue, and small enough to be a bounded key space.
 *
 * Not a page count: it is a ceiling on absurdity. A catalogue would have to
 * grow a hundredfold before a visitor could reach it by paging.
 */
const MAX_OFFSET = 100_000;

/*
 * THE LISTING'S PAGE SIZE, MIRRORED FROM THE CATALOGUE SERVICE.
 *
 * DEFAULT_LIMIT and MAX_LIMIT are private to services/catalog's reader, and
 * exporting them to translate a query parameter would widen that module's
 * surface for one caller. They are copied here instead, and
 * test/pagination.test.mjs parses both files and fails if the numbers ever
 * disagree — the same guard design-tokens.test.mjs uses for the palette,
 * and for the same reason: a silent copy is the risk, so the copy is
 * checked rather than trusted.
 */
const LIST_PAGE_SIZE = 48;
const LIST_MAX_PAGE_SIZE = 100;

/** The page size a request will actually be served, given its `?limit=`. */
function listLimit(limit: number | undefined): number {
  if (limit === undefined || !Number.isFinite(limit)) return LIST_PAGE_SIZE;
  return Math.min(LIST_MAX_PAGE_SIZE, Math.max(1, Math.floor(limit)));
}

function boundedOffset(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  return Math.min(Math.max(0, Math.floor(value)), MAX_OFFSET);
}

function queryFrom(url: URL): ListQuery {
  const number = (name: string): number | undefined => {
    const raw = url.searchParams.get(name);
    if (raw === null) return undefined;
    const value = Number(raw);
    return Number.isFinite(value) ? value : undefined;
  };
  /*
   * A SEARCH PHRASE IS BOUNDED BEFORE IT BECOMES A CACHE KEY.
   *
   * Every distinct `?q=` is a distinct cache key and therefore a guaranteed
   * MISS, and a miss pays full price — measured at 17 statements. Left
   * unbounded, a crawler walking a search box is a quota bill: INC-0015 put
   * that at roughly 160 requests against a two-million-row budget.
   *
   * Trimming and collapsing whitespace folds the variants that mean the same
   * thing ("  anker  nc " and "anker nc") onto one key instead of two. The
   * 64-character cap is the blunt half: a phrase longer than that is not a
   * search anybody typed, and a 10,000-character one is a way to make a
   * unique key cheaply.
   *
   * This bounds the key SPACE. It does not bound the RATE, which is a
   * separate problem and not solved here.
   */
  const rawQ = url.searchParams.get('q');
  const q = rawQ === null ? null : rawQ.trim().replace(/\s+/g, ' ').slice(0, 64);
  /*
   * A PRICE TYPED IN MAJOR UNITS, STORED IN MINOR ONES.
   *
   * `?min=25` is 25 dollars, not 25 cents — the box a visitor types into
   * says "25" and means the price on the card. Rounding is toward the
   * visitor's intent at both ends: a floor rounds DOWN and a ceiling rounds
   * UP, so a product at exactly the boundary is never excluded by a
   * half-cent of arithmetic.
   */
  const major = (name: string, round: 'floor' | 'ceil'): number | undefined => {
    const value = number(name);
    if (value === undefined || !Number.isFinite(value) || value < 0) return undefined;
    const minor = value * 100;
    return round === 'floor' ? Math.floor(minor) : Math.ceil(minor);
  };
  /*
   * THE CURRENCY IS NOT DEFAULTED.
   *
   * `?currency=` absent means the price bounds do not apply, which is what
   * read.ts enforces. Guessing the catalogue's commonest unit here would put
   * the guess back in by the front door.
   */
  const currency = url.searchParams.get('currency');
  /*
   * `?page=2` MEANT NOTHING AND SAID NOTHING. Measured 2026-12-30: the
   * listing pages with `?offset=`, so a visitor or a crawler that guessed
   * `?page=2` — the commonest pagination parameter on the web — was served
   * page one at an address that promised page two, with no redirect and no
   * error. Silently wrong is the worst of the three available answers.
   *
   * It is translated rather than supported as a second URL shape: the links
   * this site writes still use `?offset=`, the canonical of every listing
   * page is still /products, and `?page=` is only ever an inbound guess.
   *
   * `offset` wins when both are present, because that is the form our own
   * markup emits and a hand-typed page number should not override a link
   * the visitor actually clicked.
   */
  const pageParam = number('page');
  const fromPage =
    pageParam === undefined || !Number.isFinite(pageParam) || pageParam < 2
      ? undefined
      : Math.floor(pageParam - 1) * listLimit(number('limit'));

  return {
    category: url.searchParams.get('category'),
    brand: url.searchParams.get('brand'),
    q,
    minItemPriceMinor: major('min', 'floor'),
    maxItemPriceMinor: major('max', 'ceil'),
    priceCurrency:
      currency === null || currency.trim() === '' ? null : currency.trim().toUpperCase(),
    availability: url.searchParams.get('availability'),
    onlyDrops: url.searchParams.get('drops') === '1',
    limit: number('limit'),
    /*
     * CAPPED, because `?offset=99999999` is a free unique cache key and a
     * query that scans to find nothing. Past the end of the catalogue the
     * honest answer is "no results" either way, so the cap changes nothing a
     * visitor could observe and removes a way to mint keys.
     */
    offset: boundedOffset(number('offset') ?? fromPage),
    /*
     * One resolver, shared with the menu. An unknown `?sort=` value falls back
     * rather than erroring — a URL someone typed wrong should still show the
     * catalogue — and `?sort=cheapest`, which is in the wild, keeps meaning
     * what it meant: lowest verified delivered total.
     */
    sort: normaliseSort(url.searchParams.get('sort'), q !== null && q.trim() !== ''),
  };
}

/**
 * Collapse the filter drawer on a narrow screen.
 *
 * Runs inline, immediately after the element, so the drawer is shut before
 * the browser paints it rather than snapping shut afterwards. 999px is the
 * width at which the stylesheet stops showing the sidebar and starts showing
 * the summary; the two must not disagree, or a visitor gets a closed panel
 * with no way to open it.
 */
const DRAWER_DEFAULT =
  `(function(){var d=document.currentScript.previousElementSibling;` +
  `if(d&&d.tagName==='DETAILS'&&window.matchMedia('(max-width:999px)').matches){d.open=false;}})();`;

/**
 * Everything about a request that changes what a listing read returns.
 *
 * THE CACHE KEY MUST NOT BE THE WHOLE URL. A URL carries things that change
 * nothing — utm tags, a fragment, a repeated parameter, the order they were
 * written in — and keying on it would store one entry per tracking link and
 * miss on every visit. It must also not be too SMALL: a key that forgot the
 * offset would serve page 1 to page 4, which is the kind of wrong that looks
 * like it works.
 *
 * So the parameters that matter are listed, read in a fixed order, and
 * nothing else is included.
 */
function filterSignature(url: URL, limit: number, query: ListQuery): string {
  const parts = [`n=${limit}`];
  for (const name of [...FILTER_PARAMS, 'sort'].sort()) {
    const value = url.searchParams.get(name);
    if (value !== null && value !== '') parts.push(`${name}=${value}`);
  }
  /*
   * `q` AND `offset` COME FROM THE PARSED QUERY, NOT THE URL.
   *
   * They are the two that `queryFrom` bounds — the phrase is trimmed,
   * whitespace-collapsed and capped, the offset is clamped. Reading them
   * back off the URL here would hand the cache the unbounded spelling and
   * undo both: "  anker " and "anker" would be two entries for one answer,
   * and `?offset=99999999` would still be a free unique key.
   *
   * The rest are read from the URL on purpose, so an unknown brand is a
   * distinct key from a known one — they are already bounded by being
   * compared against real values in SQL.
   */
  if (query.q !== null && query.q !== undefined && query.q !== '') parts.push(`q=${query.q}`);
  if (query.offset !== undefined && query.offset > 0) parts.push(`offset=${query.offset}`);
  return parts.join('&');
}

/** What the sidebar shows when the facet read failed: nothing, drawn safely. */
const NO_FACETS: CatalogueFacets = {
  total: 0,
  brands: [],
  brandUndecided: 0,
  categories: [],
  categoryless: 0,
  availability: [],
  drops: 0,
  price: [],
};

/* ────────────────────────── the outbound redirect ───────────────────────── */

/*
 * DEFAULT OFF, AND THE DEFAULT IS THE POINT. Anything but the exact string
 * '1' leaves the direct links in place — an unset binding, a typo, a stray
 * 'true'. A flag guarding the revenue path should fail towards the behaviour
 * that earns.
 */
export function outboundRedirectEnabled(env: CatalogEnv): boolean {
  return env.OUTBOUND_REDIRECT === '1';
}

/*
 * `/go/<offerId>` — THE ONLY PLACE A VISITOR LEAVES FOR A MERCHANT.
 *
 * WHY A HOP AT ALL. Until this existed, nobody could answer "does anyone
 * actually click through?" — the catalogue could have been sending every
 * reader away, or nobody anywhere, and the site would have looked identical
 * either way. One number per offer per day answers it.
 *
 * WHY IT TAKES AN ID AND NOT A URL. A route that redirected to a URL handed
 * to it would be an open redirect: anyone could post a link that wore this
 * site's name and landed somewhere else. The destination is looked up from
 * the database by offer id and is never read from the request, so the set of
 * places this route can send you is exactly the set of approved offers that
 * are live right now — no larger, and it shrinks on its own when a programme
 * ends.
 *
 * WHAT IS RECORDED. That this offer was clicked, and on what UTC day. No IP,
 * no user agent, no cookie, no referrer, no identifier of any kind — see
 * migration 0026 and the `recordOutboundClick` signature, which cannot
 * accept one. Bots are counted too and nothing tells them apart, so the
 * number is "recorded clicks", never "people".
 */
export async function handleOutboundClick(
  request: Request,
  env: CatalogEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/go/')) return null;
  /*
   * BEFORE ANY DATABASE WORK, deliberately. Disabled, this route costs
   * exactly one string comparison and issues no D1 read and no D1 write —
   * `catalog-worker.test.mjs` counts the statements to prove it rather than
   * trusting the reading.
   */
  if (!outboundRedirectEnabled(env)) return null;
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('This link is followed, not posted to.', {
      status: 405,
      headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' },
    });
  }

  const offerId = decodeURIComponent(url.pathname.slice('/go/'.length)).replace(/\/+$/, '');
  if (offerId === '') return outboundRefusal(404, 'This link names no offer.');

  const catalogue = new PublicCatalogue(env.CATALOG as unknown as D1Like, {
    pinGeneration: true,
  });

  let target: string | null;
  try {
    target = await catalogue.outboundTarget(offerId);
  } catch (error) {
    /*
     * A DATABASE FAILURE IS NOT A MISSING OFFER, and must never be reported
     * as one. "That offer doesn't exist" would be a lie told to somebody who
     * was trying to go and buy something, and it would send them away rather
     * than inviting them to try again.
     */
    console.error(`outbound lookup failed: ${(error as Error).message}`);
    return outboundRefusal(
      503,
      'This link cannot be checked right now, because the database it is stored in is unreachable. ' +
        'Nothing is wrong with the offer itself. Please try again shortly.',
    );
  }

  if (target === null) {
    return outboundRefusal(
      404,
      'This offer is no longer listed. It may have been withdrawn by the merchant, ' +
        'or the programme it belonged to may have ended.',
    );
  }

  /*
   * COUNTED BEFORE THE REDIRECT, AND SWALLOWED IF IT FAILS.
   *
   * The order is deliberate: after the redirect there is no "after", because
   * the response has been returned. The swallow is equally deliberate — if
   * migration 0026 has not been applied, or D1 refuses the write, the shopper
   * still goes where they were going. A click that earns is worth more than a
   * click that is counted, and the two are not in competition often enough to
   * trade the first for the second.
   */
  try {
    await catalogue.recordOutboundClick(offerId, new Date().toISOString().slice(0, 10));
  } catch (error) {
    console.error(`outbound click not counted: ${(error as Error).message}`);
  }

  return new Response(null, {
    status: 302,
    headers: {
      location: target,
      /*
       * NEVER CACHED. A cached 302 would be a click nobody counts, and worse,
       * a destination that outlives the offer it belonged to.
       */
      'cache-control': 'no-store',
    },
  });
}

function outboundRefusal(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store' },
  });
}

/* ─────────────────────────── the rendered pages ─────────────────────────── */

export async function handleCatalogPage(
  request: Request,
  env: CatalogEnv,
  nonce: string,
): Promise<Response | null> {
  const url = new URL(request.url);
  const isList = url.pathname === '/products' || url.pathname === '/products/';
  /*
   * `/products/category/<slug>` is matched BEFORE the detail route, which
   * would otherwise read "category" as a product slug. A product slug cannot
   * collide: it is built from a title and an identifier and never contains a
   * slash, so nothing under this prefix can be a product.
   *
   * The slug itself may contain slashes — `home/drinkware` is a real one —
   * so everything after the prefix is the category.
   */
  const categorySlug = url.pathname.startsWith(CATEGORY_PREFIX)
    ? decodeURIComponent(url.pathname.slice(CATEGORY_PREFIX.length)).replace(/\/+$/, '')
    : null;
  const isCategories = url.pathname === '/categories' || url.pathname === '/categories/';
  const isFamilies = url.pathname === '/families' || url.pathname === '/families/';
  const isDrops = url.pathname === '/price-drops' || url.pathname === '/price-drops/';
  const isWatchlist = url.pathname === '/watchlist' || url.pathname === '/watchlist/';
  const isDetail = url.pathname.startsWith('/products/') && !isList && categorySlug === null;
  /*
   * THE HOME PAGE MOVES HERE FROM THE EXPORTED SITE.
   *
   * It was `out/index.html`, a build-time file, which is why it carried its
   * own navigation — `Products | How it works | Commission-blind | Verified
   * savings | For developers | FAQ | Join the waitlist` — while every
   * catalogue page carried `Home | Products | Categories | Price drops | How
   * we rank`, and why its catalogue counts were fetched by script, so a
   * crawler with no JavaScript read "Loading the catalogue…" on a site with
   * 217 published products.
   *
   * Both of those are one fact: a static file cannot see the database. The
   * exported page stays on disk and still serves whenever this render cannot
   * be made honestly, which is the same fallback the listing already uses.
   */
  const isHome = url.pathname === '/' || url.pathname === '';
  if (
    !isList &&
    !isDetail &&
    categorySlug === null &&
    !isCategories &&
    !isFamilies &&
    !isDrops &&
    !isWatchlist &&
    !isHome
  )
    return null;

  /*
   * ANSWERED BEFORE THE DATABASE IS EVEN LOOKED AT, and that is a property
   * worth keeping rather than an accident of ordering. This page holds no
   * catalogue data: the list is in the visitor's browser and the prices are
   * fetched by it afterwards. So it is the one page on this site that still
   * works while D1 is down -- it will say it could not refresh the prices,
   * which is exactly what a reader needs to know.
   */
  if (isWatchlist) return page(renderWatchlist(nonce), nonce, 200, WATCHLIST_META);

  if (env.CATALOG === undefined) {
    if (await exportedPageExists(request, env)) return null;
    return page(
      unavailableState('The catalogue database is not connected in this deployment.'),
      nonce,
      503,
      UNAVAILABLE_META,
    );
  }

  /*
   * ONE INSTANCE PER REQUEST, so the live generation is read once and reused
   * instead of once per method. See the option's own comment in
   * services/catalog/src/public/read.ts for why this is not the default:
   * a long-lived caller must still see a republish or a rollback.
   */
  const catalogue = new PublicCatalogue(env.CATALOG as unknown as D1Like, {
    pinGeneration: true,
  });

  try {
    if (categorySlug !== null) {
      return await categoryPage(categorySlug, url, catalogue, nonce);
    }

    if (isFamilies) {
      const generation = await catalogue.cacheEpoch();
      const [families, summary] = await Promise.all([
        generationScoped('families', generation, () => catalogue.families()),
        generationScoped('summary', generation, () => catalogue.summary({ withWatchdog: false })),
      ]);
      /*
       * A catalogue with nothing in it falls through to the exported page,
       * exactly as the listing does. An empty FAMILY list is different and
       * must not fall through: 217 products with no resolved family is a
       * legitimate state of this page, not a database failure.
       */
      if (summary.products === 0 && (await exportedPageExists(request, env))) {
        return null;
      }
      const brandOverrides = await generationScopedMap('families:brands', generation, () =>
        catalogue.classifications(
          'brand',
          families.flatMap((family) => family.variants.map((variant) => variant.productId)),
        ),
      );
      return page(
        renderFamilies(families, summary, brandOverrides),
        nonce,
        200,
        familiesMeta(families, summary),
      );
    }

    if (isCategories) {
      const generation = await catalogue.cacheEpoch();
      const [categories, uncategorised] = await Promise.all([
        generationScoped('categories', generation, () => categoriesForDisplay(catalogue)),
        generationScoped('uncategorised', generation, () => catalogue.uncategorised()),
      ]);
      return page(
        renderCategories(categories, uncategorised),
        nonce,
        200,
        categoriesMeta(categories),
      );
    }

    if (isDrops) {
      const dropsGeneration = await catalogue.cacheEpoch();
      /*
       * MORE THAN ARE SHOWN, because colours are folded below.
       *
       * MEASURED on the local fixture before this changed: 24 cards carried
       * 11 products. The P30i alone took five of them, and — because the
       * page is ordered by how far each price fell — those five were split
       * across positions 2, 3, 4, 23 and 24, so the same earbuds opened and
       * closed the page. Half the page was one product said again.
       *
       * Asking for more rows is nearly free: the cost of this statement is
       * the history scan, not the LIMIT. Measured on production, the 24-row
       * call and the 250-row call both read about 7,344 rows.
       */
      const dropPool = await generationScoped('priceDrops:pool', dropsGeneration, () =>
        catalogue.priceDrops(250),
      );
      /*
       * THE FOLDING IS AN ORNAMENT AND MUST NOT COST THE PAGE.
       *
       * A failed classifier read here used to throw, and the throw reached
       * the outer handler, and /price-drops answered 503 — a page of real
       * verified price falls withheld because the nicety of grouping two
       * colours together could not be computed. The drops are the point.
       *
       * Caught, the page renders the pool as it arrived: 24 rows, colours
       * possibly repeated, every one of them true. That is strictly what
       * the page showed before the folding existed.
       */
      let dropFamilies: ReadonlyMap<string, string | null> = new Map();
      try {
        dropFamilies = await generationScopedMap('priceDrops:families', dropsGeneration, () =>
          catalogue.classifications(
            'family',
            dropPool.map((drop) => drop.productId),
          ),
        );
      } catch {
        dropFamilies = new Map();
      }
      /*
       * The SAME rule the home page uses, not a second one: where the
       * classifier resolved no family, the product is its own family, so
       * "we could not tell" never quietly becomes "these are the same".
       * An empty map is therefore the safe answer above: every product
       * becomes its own family and nothing is folded that should not be.
       */
      const drops = oneOfEachFamily(dropPool, dropFamilies, 24);
      /*
       * One query for the whole page, after the drops are known: the slugs
       * are not knowable before. A failure here costs the photographs and not
       * the page — the drops are the point, the pictures are how they look.
       */
      let images: ReadonlyMap<string, string> = new Map();
      try {
        images = await generationScopedMap('priceDrops:images', dropsGeneration, () =>
          catalogue.licensedImagesForSlugs(drops.map((drop) => drop.slug)),
        );
      } catch {
        images = new Map();
      }
      return page(renderDrops(drops, images), nonce, 200, DROPS_META);
    }

    if (isHome) {
      /*
       * The home page is the most-requested page on the site and every read
       * on it is generation-scoped, so it is the one that benefits most.
       */
      const generation = await catalogue.cacheEpoch();
      const [summary, listed, categories] = await Promise.all([
        generationScoped('summary', generation, () => catalogue.summary({ withWatchdog: false })),
        /*
         * More than are shown, because variants are collapsed below and a
         * catalogue with six colours of one speaker would otherwise fill the
         * page with one product.
         */
        generationScoped('home:list', generation, () => catalogue.list({ limit: 48, offset: 0 })),
        /*
         * Ordered by how many products are in each, not alphabetically.
         * `categories()` sorts by name, and the home page took the first
         * ten of that — so a shopper was offered "Alarm System (1)" and
         * "Series 7 (1)" while Headphones (33), Speakers (26) and Earbuds
         * (24) were off the end of the list. It also carries one licensed
         * photograph per category, so the hub can be looked at rather than
         * read.
         */
        generationScoped('categoryShowcase', generation, () => catalogue.categoryShowcase()),
      ]);
      /*
       * AN EMPTY CATALOGUE IS NOT A HOME PAGE. If the database answers zero —
       * genuinely empty, or a read that failed and was caught — the exported
       * page serves instead. Nothing here invents a count.
       */
      if (summary.products === 0 && (await exportedPageExists(request, env))) {
        return null;
      }
      const families = await generationScopedMap('home:families', generation, () =>
        catalogue.classifications(
          'family',
          listed.items.map((item) => item.productId),
        ),
      );
      const brandOverrides = await generationScopedMap('home:brands', generation, () =>
        catalogue.classifications(
          'brand',
          listed.items.map((item) => item.productId),
        ),
      );
      const drops = await verifiedDrops(catalogue, generation);
      const dropRows = await generationScoped('home:drops8', generation, () =>
        catalogue.priceDrops(8),
      );
      let dropImages: ReadonlyMap<string, string> = new Map();
      try {
        dropImages = await generationScopedMap('home:dropImages', generation, () =>
          catalogue.licensedImagesForSlugs(dropRows.map((row) => row.slug)),
        );
      } catch {
        dropImages = new Map();
      }
      return page(
        renderHome({
          summary,
          items: listed.items,
          families,
          brandOverrides,
          drops,
          dropRows,
          dropImages,
          categories,
        }),
        nonce,
        200,
        HOME_META,
      );
    }

    if (isList) {
      const query = queryFrom(url);
      /*
       * ONE READ BEFORE THE REST, so everything after it can be keyed on the
       * generation and come from the Cache API instead of D1. See
       * worker/catalog-cache.ts for why that matters and what it cost not to
       * do it.
       */
      const generation = await catalogue.cacheEpoch();
      const signature = filterSignature(url, query.limit ?? 48, query);
      const [summary, listed, categories, brands, deliveredTotals, facets, families] =
        await Promise.all([
          // The rendered page shows counts, not the monitor's pulse.
          generationScoped('summary', generation, () => catalogue.summary({ withWatchdog: false })),
          generationScoped(`list:${signature}`, generation, () =>
            catalogue.list({ ...query, limit: query.limit ?? 48 }),
          ),
          generationScoped('categories', generation, () => categoriesForDisplay(catalogue)),
          generationScoped('brands', generation, () => catalogue.brands()),
          generationScoped('deliveredTotals', generation, () => catalogue.deliveredTotals()),
          /*
           * The SAME query the listing ran. A sidebar counted under a
           * different predicate than the page beside it is worse than no
           * sidebar: both look authoritative and only one is right.
           */
          /*
           * A SIDEBAR IS NOT WORTH A PAGE, and neither is a view count.
           *
           * Both are ornaments over a listing that is already read and
           * correct, so a failure in either renders the catalogue without
           * them rather than returning 503. This is the same rule the drop
           * badge follows, and the existing test for that rule is what
           * caught the first version of this feature making an ornament
           * load-bearing.
           */
          generationScoped(`facets:${signature}`, generation, () => catalogue.facets(query)).catch(
            () => NO_FACETS,
          ),
          generationScoped('families', generation, () => catalogue.families()).catch(() => []),
        ]);
      if (summary.products === 0 && (await exportedPageExists(request, env))) {
        return null;
      }
      /*
       * Loaded AFTER the listing, because the decisions wanted are the ones
       * for the rows this page actually shows. Fetching them for the whole
       * catalogue would be a read per product per page view.
       */
      const brandOverrides = await generationScopedMap(`list:brands:${signature}`, generation, () =>
        catalogue.classifications(
          'brand',
          listed.items.map((item) => item.productId),
        ),
      );
      /*
       * ONE QUERY FOR THE WHOLE PAGE, and the SAME query /price-drops runs.
       * Reusing it rather than writing a second "is this a drop" rule is the
       * point: two rules for one claim is how a card and a page come to
       * disagree about whether we watched a price fall.
       */
      const drops = await verifiedDrops(catalogue, generation);
      return page(
        renderList({
          summary,
          listed,
          categories,
          brands,
          deliveredTotals,
          brandOverrides,
          facets,
          familyCount: families.length,
          drops,
          url,
          nonce,
        }),
        nonce,
        200,
        listMeta(summary, url, listed.items),
      );
    }

    const slug = decodeURIComponent(url.pathname.slice('/products/'.length));
    const detail = await catalogue.bySlug(slug);
    if (detail === null) {
      /*
       * A SLUG THIS PIPELINE HAS NEVER SEEN IS NOT A WITHHELD RECORD.
       *
       * The first version asked only whether anything was published at all,
       * which was right while the database was empty and wrong the moment it
       * was not: /products/sennheiser-hd-600 and
       * /products/das-keyboard-4-professional are exported pages, they are
       * indexed, and they would have started answering 404 the instant an
       * unrelated merchant's first generation went live.
       *
       * So the question asked is whether the slug has EVER been published
       * here. Never — no row in any generation — means the exported page is a
       * different catalogue and may serve. Once — a row whose interval has
       * closed — means the eligibility rules have withheld it since, and its
       * old exported page must NOT come back; that is the case this check
       * exists to refuse, and it still 404s.
       */
      if (!(await catalogue.everPublished(slug)) && (await exportedPageExists(request, env))) {
        return null;
      }
      return page(renderMissing(slug), nonce, 404, MISSING_META);
    }
    /*
     * RELATED PRODUCTS, WHERE "RELATED" MEANS SOMETHING.
     *
     * The same category the merchant stated, nothing cleverer. No "customers
     * also viewed" — there are no customers to have viewed anything — and no
     * similarity score invented from a title.
     *
     * THE SECOND BASIS IS THE BRAND, AND IT IS THE SAME KIND OF FACT.
     *
     * Measured on the live catalogue, 20 December 2026: of 215 published
     * products, 147 have peers in their category and 68 do not — 60 carry no
     * category at all and 8 are the only product in theirs. Those 68 pages
     * offered no way onward, and in Search Console every product page sat at
     * "Discovered - currently not indexed, Last crawled: N/A".
     *
     * THIS BLOCK ONCE SAID "a brand is not a guess, it is a field the
     * merchant stated". The field was stated, and it was wrong: it holds the
     * ADVERTISER, so "More from Soundcore" sat on pages for Anker power
     * stations and a eufy breast pump. Being sourced is not the same as
     * being true, and that sentence is how the error got shipped.
     *
     * So the stored value is used for what it honestly is — a way to find
     * products from the same MERCHANT — and the heading then says only what
     * the surviving items support:
     *
     *   same category            ->  "More in this category"
     *   same brand, by its name  ->  "More from <brand>"
     *   same merchant only       ->  "More from this merchant"
     *
     * A product with none of the three still gets nothing. An empty block is
     * better than a dishonest one, and that was the original rule.
     */
    const merchantPool = async (): Promise<readonly PublishedProduct[]> => {
      const key = detail.brand;
      if (key === null || key === '') return [];
      return (
        await catalogue.list({ brand: key, limit: MERCHANT_POOL, sort: 'title' })
      ).items.filter((item) => item.slug !== detail.slug);
    };

    const byCategory = (
      detail.categorySlug === null || detail.categorySlug === ''
        ? { items: [] as readonly PublishedProduct[] }
        : await catalogue.list({
            category: detail.categorySlug,
            limit: RELATED_PRODUCTS + 1,
            sort: 'title',
          })
    ).items
      .filter((item) => item.slug !== detail.slug)
      .slice(0, RELATED_PRODUCTS);

    let related: RelatedProducts;
    if (byCategory.length > 0) {
      related = { basis: 'category', items: byCategory, brand: null };
    } else {
      const pool = await merchantPool();
      const own = brandFromTitle(detail.title);
      const sameBrand =
        own === null ? [] : pool.filter((item) => brandFromTitle(item.title) === own);
      related =
        sameBrand.length > 0
          ? { basis: 'brand', items: sameBrand.slice(0, RELATED_PRODUCTS), brand: own }
          : { basis: 'merchant', items: pool.slice(0, RELATED_PRODUCTS), brand: null };
    }

    /*
     * The categories are read so the detail page can tell a category that
     * HAS a page from one that does not. Two live categories hold a single
     * product each — series-7 and smart-lighting — and the breadcrumb linked
     * both to a 404, because the eligibility rule lived only on the pages
     * that build hub links.
     */
    /*
     * Fetched unconditionally now. It used to be skipped when the product
     * carried no category, on the reasoning that an uncategorised product
     * needs no hub links — true then, wrong now: the category rule needs the
     * catalogue's own list to check that a correction points somewhere real,
     * and an uncategorised ACCESSORY is exactly the case a correction should
     * be able to rescue. Skipping the read made that case unreachable by
     * construction, which is the quietest kind of unreachable.
     */
    const detailCategories = await categoriesForDisplay(catalogue);

    /*
     * One query for this product and its siblings together: the detail page
     * renders a brand for each related card as well as for itself, and asking
     * per card would turn one page into a dozen reads.
     */
    const ids = [detail.productId, ...related.items.map((item) => item.productId)];
    const [brandDecisions, categoryDecisions, observedHighs, siblings] = await Promise.all([
      catalogue.classifications('brand', ids),
      catalogue.classifications('category', [detail.productId]),
      /*
       * Only THIS product's observation. The related cards show no price
       * basis, so reading theirs would be work nobody looks at.
       */
      catalogue.observedHighs([detail.productId]),
      catalogue.variantSiblings(detail.productId),
    ]);

    return page(
      renderDetail(
        detail,
        related,
        detailCategories,
        brandDecisions,
        categoryDecisions,
        observedHighs.get(detail.productId) ?? null,
        siblings,
        outboundRedirectEnabled(env),
      ),
      nonce,
      200,
      detailMeta(detail, brandDecisions),
    );
  } catch (error) {
    /*
     * A DATABASE FAILURE MUST NOT TAKE DOWN A CATALOGUE THAT WORKS.
     *
     * The rule being kept is "a broken read never renders as an empty shop",
     * and it is kept: nothing below claims that nothing is published. What is
     * NOT required is answering 503 while the exported catalogue — a real
     * published catalogue of records that passed the source-terms audit — sits
     * one layer down, perfectly serveable. Shadowing a working page because a
     * second source failed would be an outage this site did not have to have.
     *
     * The failure is never silent. It is logged, and `/api/catalog/*` answers
     * 503 with `no-store`, so the machine-readable surface states the fault
     * even while visitors keep seeing the catalogue that does work.
     *
     * When there is no exported page, the 503 stands. That is the case the
     * rule is really about, and it is still loud.
     */
    console.error(`catalogue page failed: ${(error as Error).message}`);
    /*
     * A FAILED READ IS NOT AN EMPTY CATALOGUE, and this used to answer as
     * though it were.
     *
     * The fall-through above — for a catalogue that is genuinely EMPTY — is
     * still right and still there. This is the other case, and it is not the
     * same question. On 2026-12-28 D1 began refusing reads, and every route
     * that asks it anything answered 503 and said so. /products did not: it
     * fell through here and served the exported page, two products with a
     * count beside them, while 226 were live and simply unreadable. A
     * visitor saw a tiny shop. A crawler saw a tiny shop and a 200. Neither
     * was told anything was wrong.
     *
     * THIS REVERSES A DELIBERATE DECISION, on the owner's instruction, and
     * the two tests that asserted the old behaviour were right to exist and
     * are updated rather than deleted. The old reasoning was that keeping a
     * page up beats an error, with the API answering 503 so the failure was
     * never silent to a machine. What that reasoning missed is that the
     * failure was silent to a PERSON, and a shop that misrepresents its own
     * size is a worse outcome than a shop that admits it is broken.
     *
     * The rule it breaks was already written: "Do not silently treat
     * database failures as an empty catalog. Distinguish genuine zero
     * products from infrastructure failures."
     */
    return page(
      unavailableState('The catalogue is temporarily unavailable. Please try again shortly.'),
      nonce,
      503,
      UNAVAILABLE_META,
    );
  }
}

/*
 * NOTHING IN D1 MUST NOT MEAN NOTHING ON THE SITE.
 *
 * honesttotal.com already serves a catalogue at /products: the
 * specification-only records that survived the source-terms audit, exported
 * at build time by `scripts/build-catalog.mjs`. These routes run in FRONT of
 * the asset service, so the first version of this file shadowed that page and
 * replaced two genuine published records with "no products are published
 * yet". Two real products on the site and a tidy empty state are not the same
 * answer, and the second one is false while the first is true.
 *
 * So a catalogue path is handed back to the asset service whenever this file
 * has nothing better to say — the database published nothing, the binding is
 * absent, or the read failed — but only after asking whether the exported
 * site actually has that page. If it does not, the honest empty state (or, for
 * a failed read, the loud 503) is the right answer and falling through to an
 * exported 404 would not be.
 *
 * The moment a merchant is authorised and a generation goes live, the D1
 * catalogue takes over the path, which is the point of building it.
 */
/*
 * ASKED ONCE PER PATH, PER ASSET SERVICE.
 *
 * Which pages the exported site has changes only when a new build is
 * deployed, and a deploy is a new isolate — so within the lifetime of one
 * binding the answer cannot go stale. Without this, every catalogue request
 * made its own subrequest to the asset service, and in CI, where the database
 * has no schema and therefore every read fails, that was two per page view.
 *
 * KEYED ON THE BINDING, not on the path alone, and the tests are why: a
 * module-level map keyed only by path answered one test with another test's
 * asset service, and five of them failed at once. They were right to. "Does
 * this page exist" is a question about a particular asset service, and a
 * cache that forgets which one it asked is answering a different question.
 * A WeakMap also lets the entry go when the binding does.
 */
const exportedPages = new WeakMap<Fetcher, Map<string, boolean>>();

async function exportedPageExists(request: Request, env: CatalogEnv): Promise<boolean> {
  if (env.ASSETS === undefined) return false;
  const key = new URL(request.url).pathname;
  let known = exportedPages.get(env.ASSETS);
  if (known === undefined) {
    known = new Map<string, boolean>();
    exportedPages.set(env.ASSETS, known);
  }
  const cached = known.get(key);
  if (cached !== undefined) return cached;
  try {
    /*
     * A GET, not a HEAD. The asset service is documented for GET and HEAD, but
     * `not_found_handling` and the exported 404 page are the behaviour being
     * relied on here, and GET is the request that definitely exercises them.
     * The body is discarded immediately — only the status is wanted — and the
     * normal asset path will fetch it again if this returns null.
     */
    const probe = await env.ASSETS.fetch(new Request(request.url, { method: 'GET' }));
    /*
     * The body is READ and discarded, not cancelled.
     *
     * Cancelling the asset service's stream mid-flight is what this did
     * first, and `wrangler dev` in CI began dying partway through the browser
     * suite — an empty `✘ [ERROR]`, the server gone, every remaining test
     * failing with ECONNREFUSED, after a /products that took 4.2 seconds.
     * Reading it to the end costs a few kilobytes that were already on the
     * wire and leaves nothing half-closed behind.
     */
    await probe.arrayBuffer().catch(() => undefined);
    const exists = probe.status >= 200 && probe.status < 300;
    known.set(key, exists);
    return exists;
  } catch (error) {
    // A probe that fails tells us nothing about the exported site, so it must
    // not be read as "the page is missing".
    console.error(`asset probe failed: ${(error as Error).message}`);
    return false;
  }
}

/* ─────────────────────────────── rendering ─────────────────────────────── */

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function money(value: { amountMinor: number; currency: string } | null): string {
  if (value === null) {
    return '<span class="ht-unknown">Shipping not stated</span>';
  }
  return `${escapeHtml(value.currency)}&nbsp;${(value.amountMinor / 100).toFixed(2)}`;
}

/**
 * A price as PLAIN TEXT, for places that are not HTML.
 *
 * `money()` returns markup: a non-breaking space entity, and a whole <span>
 * when the value is missing. That is right in a document and wrong in an
 * attribute that a screen reader reads aloud. The chart's aria-label was
 * built from money() and came out as
 *
 *   aria-label="Lowest recorded price ... USD&amp;nbsp;28.49 to ..."
 *
 * — escapeHtml ran over an entity and escaped its ampersand, so the label a
 * blind visitor hears contains the literal characters "ampersand n b s p".
 * The sighted reader saw a correct chart and nobody would have noticed.
 *
 * Same numbers, no markup, a real space.
 */
function moneyText(value: { amountMinor: number; currency: string }): string {
  return `${value.currency} ${(value.amountMinor / 100).toFixed(2)}`;
}

function when(iso: string): string {
  return escapeHtml(iso.slice(0, 16).replace('T', ' ')) + ' UTC';
}

/**
 * The page shell.
 *
 * Styles are inline because `style-src` already permits inline styles and
 * adding a stylesheet would mean another request for a page that is mostly
 * text. Scripts are NOT inline: these pages have none, which is why the nonce
 * is accepted and unused.
 */
/*
 * WHAT A PAGE SAYS ABOUT ITSELF.
 *
 * Every one of these pages shipped with the same `<title>Products — Honest
 * Total</title>` and the same description — 218 product pages that, to a
 * search engine, were one page repeated. No canonical, no Open Graph, no
 * structured data. The catalogue was discoverable and indistinguishable.
 *
 * Each field below is DERIVED FROM THE RECORD, never invented: the title is
 * the merchant's product name, the description states the real price and
 * says "shipping not stated" where that is the truth. A page about a product
 * with no price says so rather than guessing one.
 */
export const CATEGORY_PREFIX = '/products/category/';

/*
 * HOW MANY PRODUCTS MAKE A PAGE WORTH HAVING.
 *
 * The live catalogue has 22 categories and ten of them hold one or two
 * products — "Baby Monitor (1)", "RoboVac (1)". A landing page for one
 * product is a page whose entire content is a link to another page, which is
 * the thin page this project refuses to generate; it also competes with the
 * product page it links to.
 *
 * Three is the smallest number at which a category page says something the
 * product pages do not: here are several of a kind, with prices, side by
 * side. Below it the category still FILTERS — /products?category=… keeps
 * working — it simply gets no landing page and no sitemap entry.
 */
export const MIN_PRODUCTS_FOR_CATEGORY_PAGE = 3;

/** Categories that have earned a page, in the order they are shown. */
export function eligibleCategories(
  categories: readonly { slug: string; name: string; count: number }[],
): readonly { slug: string; name: string; count: number }[] {
  return categories.filter((category) => category.count >= MIN_PRODUCTS_FOR_CATEGORY_PAGE);
}

/*
 * THE FEED'S BRAND COLUMN HOLDS THE ADVERTISER'S NAME, NOT THE MAKER'S.
 *
 * Measured on production on 20 December 2026: all 251 imported offers carry
 * brand="Soundcore". That includes "Anker SOLIX C1000 Portable Power
 * Station" and "eufy Wearable Breast Pump S1 Pro". Soundcore, Anker, eufy
 * and Nebula are different brands of one group, and the feed comes from CJ
 * advertiser 7382109, which is the SOUNDCORE PROGRAMME. The column names
 * who pays the commission, not who made the thing.
 *
 * We were publishing that column as schema.org Product.brand, which is a
 * statement about the manufacturer. For 98 of 215 live products it was
 * false, in structured data, to a search engine, under our name.
 *
 * The raw column is not edited. Provenance is not ours to rewrite, and the
 * feed said what it said. The brand we SHOW and PUBLISH is derived instead,
 * by one rule, from the product's own name:
 *
 *   title begins with a brand on a closed list  ->  that brand
 *   anything else                               ->  no brand claim at all
 *
 * The list is closed deliberately. "First word of the title" would invent a
 * brand called Life out of "Life Q30 Bluetooth Headphone", and inventing a
 * brand is the thing we are fixing. 196 of 215 products resolve; the other
 * 19 state nothing, which is the point — one of them is a eufy video
 * doorbell that the feed calls Soundcore.
 */
const BRAND_RULES_VERSION = CLASSIFY_RULES_VERSION;

/**
 * The brand a product's own title states, or null when it states none.
 *
 * ONE RULE, NOT A SECOND COPY OF ONE. This used to hold its own KNOWN_BRANDS
 * list and its own boundary regex, written before the classifier existed.
 * Two copies of a rule that must agree is a bug with a delay on it: the
 * classifier writes decisions into the database and this function answers
 * for every product that has none yet, so a divergence would show as a
 * handful of products disagreeing with the rest for no visible reason.
 *
 * Null is a real answer and must stay sayable: it is how a eufy doorbell
 * avoids being published as a Soundcore one.
 */
export function brandFromTitle(title: string | null): string | null {
  return classifyBrand(title, null).value;
}

/*
 * A RECORDED DECISION BEATS A LIVE RULE — INCLUDING A RECORDED "NOTHING".
 *
 * `catalog_classification_override` holds one decision per field per
 * product, with the value it replaced, the evidence, the rule version and
 * whether a human has ruled. The map below is that table for the products on
 * this page.
 *
 * PRESENT-WITH-NULL AND ABSENT ARE DIFFERENT, and collapsing them is the
 * whole bug coming back: present-with-null means somebody (or some rule)
 * decided to publish no brand — which is correct for a eufy doorbell the
 * feed calls Soundcore — while absent means nothing has been decided yet.
 * Only the second may fall back.
 *
 * The fallback is the same rule the classifier runs, applied live. That is
 * deliberate: it means this code is correct before the migration is applied
 * and before the classifier has ever run, so shipping it cannot regress a
 * page, and a reviewer's override simply takes precedence once it exists.
 */
function publishedBrand(
  item: { readonly productId: string; readonly title: string },
  overrides: ReadonlyMap<string, string | null>,
): string | null {
  if (overrides.has(item.productId)) return overrides.get(item.productId) ?? null;
  return brandFromTitle(item.title);
}

/**
 * The category to show, by the same precedence — AND WITH THE SAME FALLBACK.
 *
 * This used to fall back to `item.categorySlug`, the raw feed value, while
 * the brand resolver beside it fell back to the live rule. That asymmetry
 * had a cost nobody would have chosen on purpose: a wearable bracelet filed
 * by the merchant under "home-theater-projectors" stayed there until the
 * next scheduled cycle happened to run, and stayed there FOREVER if the
 * classifier was failing — which is precisely the case the publication
 * cycle is designed to survive, because it refuses to let a classification
 * failure stop a catalogue.
 *
 * Making the two symmetric means a rule is in force the moment it ships,
 * and the stored decision is what makes it auditable afterwards, rather
 * than what makes it true in the first place.
 *
 * `known` is required for the same reason the classifier requires it: a
 * correction may only point at a category the catalogue already has, or a
 * rule change silently creates an empty hub page.
 */
/*
 * WHICH GUIDE, IF ANY, IS HONESTLY ABOUT THIS KIND OF PRODUCT.
 *
 * MEASURED AGAINST THE REAL CATALOGUE, not guessed. The live categories are
 * headphone, the earbud family (clip, open-ear, true-wireless, sleep,
 * translation, ttshop), speaker, voice-recorder, projectors, and a set of
 * home-security and household lines. Four of the thirteen guides — SSDs,
 * mechanical keyboards, laptops, OLED televisions — describe categories this
 * shop does not sell a single product in. They stay unlinked from any
 * product, because there is no product they belong to.
 *
 * THE DELIBERATE OMISSIONS ARE THE POINT. A speaker, a projector, a robot
 * vacuum and a doorbell camera get NOTHING here. It would be easy to attach
 * "How noise cancelling actually works" to anything that makes a sound and
 * call the page richer, and it would be a small lie about relevance told
 * hundreds of times.
 *
 * EARBUDS GET THE FIT COMPARISON AND NOT THE OVER-EAR GUIDE. In-ear is one of
 * the three things that guide compares, so it speaks to an earbud buyer;
 * "How to choose over-ear headphones" does not, however close the shelf.
 *
 * And no ANC guide is attached by category, because the category does not say
 * whether a given model has ANC. Sending somebody to read about a feature
 * their product may not have is the same small lie in a different coat.
 */
const IN_EAR = [
  'clip-earbuds',
  'open-ear-earbuds',
  'true-wireless-earbuds',
  'sleep-headphones',
  'translation-earbuds',
  'ttshop-earbuds',
] as const;

const GUIDES_FOR_CATEGORY: ReadonlyMap<string, readonly { slug: string; title: string }[]> =
  new Map([
    [
      'headphone',
      [
        { slug: 'over-ear-headphones', title: 'How to choose over-ear headphones' },
        { slug: 'over-ear-vs-on-ear-vs-in-ear', title: 'Over-ear vs on-ear vs in-ear' },
      ],
    ],
    ...IN_EAR.map(
      (slug) =>
        [
          slug,
          [{ slug: 'over-ear-vs-on-ear-vs-in-ear', title: 'Over-ear vs on-ear vs in-ear' }],
        ] as [string, readonly { slug: string; title: string }[]],
    ),
  ]);

/*
 * Renders nothing at all when no guide fits, rather than a heading over an
 * empty list. An empty "Background reading" box would advertise an absence.
 */
export function guideSection(categorySlug: string | null): string {
  const guides = categorySlug === null ? undefined : GUIDES_FOR_CATEGORY.get(categorySlug);
  if (guides === undefined || guides.length === 0) return '';
  return (
    `<section class="ht-guides"><h2>Background reading</h2>` +
    `<p class="ht-meta">How this kind of product works, with no model named and nothing ranked. ` +
    `These are explainers, not recommendations.</p><ul>` +
    guides
      .map((guide) => `<li><a href="/guides/${guide.slug}">${escapeHtml(guide.title)}</a></li>`)
      .join('') +
    `</ul><p class="ht-meta"><a href="/guides">All buying guides</a></p></section>`
  );
}

function publishedCategory(
  item: {
    readonly productId: string;
    readonly categorySlug: string | null;
    readonly title: string;
  },
  overrides: ReadonlyMap<string, string | null>,
  known: readonly string[],
): string | null {
  if (overrides.has(item.productId)) return overrides.get(item.productId) ?? null;
  return classifyCategory(item.title, item.categorySlug, known).value;
}

/*
 * AN ABSENT BRAND IS ABSENT, NOT A DASH.
 *
 * The card printed "—" where no brand could be established, which was
 * about one card in five: 21 of a 100-product sample state no brand their
 * title can be trusted for. A row of em-dashes reads as broken data, and
 * it is not broken data — it is the absence of a claim we are not entitled
 * to make, which is a different thing and should not look like a fault.
 *
 * Same lesson the lede learned: build the parts, join once, and a missing
 * part disappears instead of leaving its punctuation behind.
 */
function cardMeta(item: PublishedProduct, brands: ReadonlyMap<string, string | null>): string {
  const brand = publishedBrand(item, brands);
  const offers = `${item.offerCount} offer${item.offerCount === 1 ? '' : 's'}`;
  return [brand === null ? '' : escapeHtml(brand), offers]
    .filter((part) => part !== '')
    .join(' · ');
}

/** No decisions loaded. Every caller then falls back to the live rule. */
const NO_OVERRIDES: ReadonlyMap<string, string | null> = new Map();

/** The canonical address of a category page. Slugs may contain slashes. */
export function categoryUrl(slug: string, page = 1): string {
  const path = `${CATEGORY_PREFIX}${slug.split('/').map(encodeURIComponent).join('/')}`;
  return page > 1 ? `${ORIGIN}${path}?page=${page}` : `${ORIGIN}${path}`;
}

/*
 * ONE WORDMARK FOR ONE SITE.
 *
 * This read "Honest Total" while every Next-rendered page, the OpenGraph
 * siteName, the applicationName and the WebSite JSON-LD all read
 * "HonestTotal" — so a visitor moving from the home page to the catalogue
 * crossed a brand boundary as well as a rendering one, and a search engine
 * was told two different names for one site. The domain settles which is
 * the outlier.
 */
const SITE_NAME = 'HonestTotal';
const ORIGIN = 'https://honesttotal.com';

/** Products per category page. One screen, and a stable shard for crawlers. */
const CATEGORY_PAGE_SIZE = 24;

/**
 * A category landing page.
 *
 * It exists only where the category has earned one. A slug that is real but
 * too small, or not a category at all, is a 404 rather than an empty page
 * wearing a heading — an empty landing page is the thin page in its purest
 * form, and a 200 would invite a crawler to keep it.
 */
async function categoryPage(
  slug: string,
  url: URL,
  catalogue: PublicCatalogue,
  nonce: string,
): Promise<Response> {
  const categories = await categoriesForDisplay(catalogue);
  const eligible = eligibleCategories(categories);
  const here = eligible.find((category) => category.slug === slug);
  if (here === undefined) {
    return page(renderMissingCategory(eligible), nonce, 404, {
      title: 'Category not found',
      description: 'No category page exists at that address.',
      canonical: `${ORIGIN}/products`,
      noindex: true,
    });
  }

  const requested = Number(url.searchParams.get('page') ?? '1');
  const pages = Math.max(Math.ceil(here.count / CATEGORY_PAGE_SIZE), 1);
  const current =
    Number.isInteger(requested) && requested >= 1 && requested <= pages ? requested : 1;

  const listed = await catalogue.list({
    category: slug,
    limit: CATEGORY_PAGE_SIZE,
    offset: (current - 1) * CATEGORY_PAGE_SIZE,
    sort: 'title',
  });

  /*
   * EACH PAGE IS ITS OWN CANONICAL. Pointing page 2 at page 1 tells a crawler
   * the products on page 2 do not exist anywhere, which is the opposite of
   * what a sitemap for them is for. rel=prev/next states the sequence.
   */
  const canonical = categoryUrl(slug, current);
  const siblings = eligible
    .filter((category) => category.slug !== slug)
    .map(
      (category) =>
        `<li><a href="${escapeHtml(categoryUrl(category.slug).slice(ORIGIN.length))}">${escapeHtml(
          category.name,
        )}</a> <span class="ht-meta">${category.count}</span></li>`,
    )
    .join('');

  const categoryBrands = await catalogue.classifications(
    'brand',
    listed.items.map((item) => item.productId),
  );

  const pager = renderCategoryPager(slug, current, pages);
  const counted = `${here.count} product${here.count === 1 ? '' : 's'}`;
  const ofPages = pages > 1 ? ` Page ${current} of ${pages}.` : '';

  const body = `<nav class="ht-meta" aria-label="Breadcrumb"><a href="/products">Products</a> › ${escapeHtml(
    here.name,
  )}</nav>
    <h1>${escapeHtml(here.name)}</h1>
    <p class="ht-lede">${counted} in this category. Every price here is one a merchant has
    published, with the delivered cost stated or honestly marked unknown.</p>
    ${renderCards(listed.items, categoryBrands)}
    ${pager}
    ${siblings === '' ? '' : `<h2>Other categories</h2><ul class="ht-chips">${siblings}</ul>`}`;

  return page(body, nonce, 200, {
    title: here.name,
    description: `${counted} in ${here.name}, with the price each merchant published and the delivered cost stated or marked unknown.${ofPages}`,
    canonical,
    structuredData: [
      jsonLd({
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Products', item: `${ORIGIN}/products` },
          { '@type': 'ListItem', position: 2, name: here.name, item: categoryUrl(slug) },
        ],
      }),
    ],
  });
}

/*
 * EVERY PAGE IS AN ORDINARY LINK.
 *
 * `rel="prev"`/`rel="next"` are kept because they describe the sequence
 * honestly, but NOTHING depends on them: Google stopped using them as an
 * indexing signal in 2019, and a crawler that ignores them must still be able
 * to reach page 7. So each page is a plain numbered anchor, which also means
 * every page of a category is one hop from the first rather than six.
 *
 * Beyond a handful of pages the list is windowed — first, last, and the
 * neighbours of the current page — so a 40-page category does not put 40
 * links in front of a reader. The window always contains the first and last,
 * so no page is ever more than two hops away.
 */
function renderCategoryPager(slug: string, current: number, pages: number): string {
  if (pages <= 1) return '';

  const wanted = new Set<number>([1, pages, current, current - 1, current + 1]);
  const shown = [...wanted].filter((n) => n >= 1 && n <= pages).sort((a, b) => a - b);

  const anchor = (target: number, label: string, rel?: string): string =>
    `<a${rel === undefined ? '' : ` rel="${rel}"`}${
      target === current ? ' aria-current="page"' : ''
    } href="${escapeHtml(categoryUrl(slug, target).slice(ORIGIN.length))}">${label}</a>`;

  const numbers = shown
    .map((n, i) => {
      // A gap in the sequence is shown as one, rather than silently skipped.
      const gap = i > 0 && n - shown[i - 1] > 1 ? '<span class="ht-meta">…</span>' : '';
      return `${gap}${anchor(n, String(n))}`;
    })
    .join('');

  return `<nav class="ht-pager" aria-label="Pagination">
    ${current > 1 ? anchor(current - 1, '← Previous', 'prev') : ''}
    ${numbers}
    ${current < pages ? anchor(current + 1, 'Next →', 'next') : ''}
    <span class="ht-meta">Page ${current} of ${pages}</span></nav>`;
}

/** A category that has no page, with the ones that do. */
function renderMissingCategory(
  eligible: readonly { slug: string; name: string; count: number }[],
): string {
  const list = eligible
    .map(
      (category) =>
        `<li><a href="${escapeHtml(categoryUrl(category.slug).slice(ORIGIN.length))}">${escapeHtml(
          category.name,
        )}</a></li>`,
    )
    .join('');
  return `<h1>Category not found</h1>
    <div class="ht-empty"><strong>No category page exists at that address.</strong>
    A category gets a page once it holds at least ${MIN_PRODUCTS_FOR_CATEGORY_PAGE} published
    products; smaller ones can still be filtered from
    <a href="/products">the catalogue</a>.</div>
    ${list === '' ? '' : `<h2>Categories</h2><ul class="ht-chips">${list}</ul>`}`;
}

/*
 * STRUCTURED DATA, AND THE FIELDS DELIBERATELY ABSENT FROM IT.
 *
 * A Product block carries what the merchant published and nothing else. In
 * particular it NEVER carries `aggregateRating` or `review`: this site has no
 * reviews, and inventing them to win a rich result would be the single
 * clearest way to make the catalogue dishonest — and the one Google most
 * reliably penalises.
 *
 * `shippingDetails` is absent for the same reason. Soundcore's feed states no
 * shipping, and an omitted `shippingDetails` means "unknown", while a zero
 * would mean "free". The whole site exists to keep those apart.
 *
 * An Offer appears only when there is a real price and a real currency. A
 * product with neither gets a Product block with no offer rather than an
 * offer with an invented price.
 */
function jsonLd(value: unknown): string {
  // `<` cannot appear raw inside a script element; the rest is plain JSON.
  return JSON.stringify(value).replace(/</g, '\\u003c');
}

/** schema.org availability, from the merchant's own word. */
function availabilitySchema(availability: string): string | null {
  switch (availability.trim().toLowerCase()) {
    case 'in_stock':
    case 'instock':
      return 'https://schema.org/InStock';
    case 'out_of_stock':
    case 'outofstock':
      return 'https://schema.org/OutOfStock';
    case 'preorder':
      return 'https://schema.org/PreOrder';
    case 'backorder':
      return 'https://schema.org/BackOrder';
    default:
      // An availability we do not recognise is left out, not guessed at.
      return null;
  }
}

/** Minor units back to the decimal string schema.org wants. */
function priceText(amountMinor: number, currency: string): string | null {
  if (!Number.isFinite(amountMinor)) return null;
  const exponent = currency.toUpperCase() === 'JPY' ? 0 : 2;
  return (amountMinor / 10 ** exponent).toFixed(exponent);
}

const UNAVAILABLE_META: PageMeta = {
  title: 'Catalogue unavailable',
  description: 'The catalogue could not be read. Please try again shortly.',
  canonical: `${ORIGIN}/products`,
  noindex: true,
};

/*
 * The hub's own structured data is built per request, because the set of
 * categories that HAS a page is read from the catalogue — `eligibleCategories`
 * excludes the ones below the threshold, and listing a category here that
 * answers 404 is the dead link this hub was fixed for once already.
 */
function categoriesMeta(
  categories: readonly { slug: string; name: string; count: number }[],
): PageMeta {
  const eligible = eligibleCategories(categories);
  return {
    title: 'Product categories',
    description:
      'Every category with published products, and how many each holds. Counts come from the live catalogue, not from a hand-written list.',
    canonical: `${ORIGIN}/categories`,
    structuredData: [
      jsonLd({
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Products', item: `${ORIGIN}/products` },
          { '@type': 'ListItem', position: 2, name: 'Categories', item: `${ORIGIN}/categories` },
        ],
      }),
      jsonLd({
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: 'Product categories',
        numberOfItems: eligible.length,
        itemListElement: eligible.map((entry, index) => ({
          '@type': 'ListItem',
          position: index + 1,
          name: entry.name,
          url: categoryUrl(entry.slug),
        })),
      }),
    ],
  };
}

const HOME_META: PageMeta = {
  title: 'Save first. We earn later.',
  description:
    'A price comparison that records what merchants publish, shows the dates it saw them, and never lets a commission change where a product ranks.',
  canonical: `${ORIGIN}/`,
  /*
   * THE HOME PAGE DESCRIBED ITSELF TO NOBODY. /products carries an ItemList
   * and a BreadcrumbList, a product page carries Product and
   * BreadcrumbList, and the one page every link on the internet points at
   * emitted no structured data at all — measured 2026-12-30
   * (PREMIUM-4.5-AUDIT.md §5).
   *
   * WHAT IS CLAIMED HERE IS DELIBERATELY SMALL. A WebSite with a search
   * action that genuinely works, and an Organization that is the name, the
   * address of the site and its own logo. No rating, no review count, no
   * employee count, no founding date, no sameAs: every one of those is a
   * fact a search engine will display beside our name, and we have none of
   * them to give that would be true.
   *
   * No ranking claim is being made for this. Structured data is how a page
   * states what it is in a form a machine can read; whether any engine does
   * anything with it is not something this repository can measure, and
   * PREMIUM-4.5-AUDIT.md §5 says so in the same words.
   */
  structuredData: [
    jsonLd({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: SITE_NAME,
      url: `${ORIGIN}/`,
      /*
       * The query parameter is the one the catalogue actually reads —
       * queryFrom() takes `q` — so this describes a search that works
       * rather than one that would 404 the moment anybody followed it.
       */
      potentialAction: {
        '@type': 'SearchAction',
        target: {
          '@type': 'EntryPoint',
          urlTemplate: `${ORIGIN}/products?q={search_term_string}`,
        },
        'query-input': 'required name=search_term_string',
      },
    }),
    jsonLd({
      '@context': 'https://schema.org',
      '@type': 'Organization',
      name: SITE_NAME,
      url: `${ORIGIN}/`,
      logo: `${ORIGIN}/icon.svg`,
      description:
        'A price comparison that ranks by the total a buyer pays and never lets commission change the order.',
    }),
  ],
};

const DROPS_META: PageMeta = {
  title: 'Verified price drops',
  description:
    'Products whose price this pipeline watched fall: a price we recorded, a lower one we recorded later, both with the dates we saw them.',
  canonical: `${ORIGIN}/price-drops`,
};

/**
 * The category hub.
 *
 * Every category with published products, not only the ones large enough for
 * their own landing page: a category below the threshold still FILTERS, and
 * saying "Baby monitor (1)" with a working filter behind it is true. The link
 * target differs — a landing page where one exists, the filter otherwise —
 * which is the same rule the listing chips use, and for the same reason: a
 * link to a 404 is worse than a weaker link.
 */
function renderCategories(
  categories: readonly { slug: string; name: string; count: number }[],
  uncategorised = 0,
): string {
  if (categories.length === 0) {
    return `<h1>Product categories</h1><div class="ht-empty"><strong>No category has published products yet.</strong>This is the live catalogue's own answer, not a placeholder.</div>`;
  }
  const categoriesWithPages = new Set(eligibleCategories(categories).map((entry) => entry.slug));
  const total = categories.reduce((sum, entry) => sum + entry.count, 0);
  const hubCards = categories
    .map((entry) => {
      const href = categoriesWithPages.has(entry.slug)
        ? `${CATEGORY_PREFIX}${entry.slug.split('/').map(encodeURIComponent).join('/')}`
        : `/products?category=${encodeURIComponent(entry.slug)}`;
      return `<li><a href="${escapeHtml(href)}">${escapeHtml(entry.name)}<span>${entry.count} ${
        entry.count === 1 ? 'product' : 'products'
      }</span></a></li>`;
    })
    .join('');
  /*
   * THE PRODUCTS THIS PAGE CANNOT SHOW ARE COUNTED ON IT.
   *
   * `categories()` groups by category_slug, so rows where it is NULL are
   * invisible to it. This page therefore added up to 155 while the catalogue
   * held 215, and nothing said so — an audit read the 155 as the whole shop,
   * which is exactly the reading the page invited.
   *
   * The gap is now stated and linked. A hub that silently omits 28% of the
   * catalogue is worse than one that admits it: the first looks complete.
   */
  const gap =
    uncategorised === 0
      ? ''
      : `<p class="ht-meta"><a href="/products?sort=title">${uncategorised} more ${
          uncategorised === 1 ? 'product is' : 'products are'
        } published without a category</a> and so appear in no hub above. They are in the full catalogue.</p>`;

  return (
    `<h1>Product categories</h1>` +
    `<p class="ht-lede">Every category that has published products, with the number each holds. The counts are read from the live catalogue when this page is served.</p>` +
    `<div class="ht-stats"><span>categories <b>${categories.length}</b></span><span>in a category <b>${total}</b></span>${
      uncategorised === 0 ? '' : `<span>no category <b>${uncategorised}</b></span>`
    }<span>published <b>${total + uncategorised}</b></span></div>` +
    `<ul class="ht-hub">${hubCards}</ul>` +
    gap
  );
}

/**
 * Verified price drops.
 *
 * "Verified" is doing exact work here: this pipeline recorded a price for a
 * live offer and recorded a lower one later. Both dates are shown because
 * both are ours. It is NOT a discount the merchant announced, NOT a claim
 * against a recommended retail price, and NOT a comparison with any other
 * seller — none of those are things this catalogue knows.
 */
/** A row of `priceDrops()`, named so the home page can take the same shape. */
interface DropRow {
  readonly slug: string;
  readonly title: string;
  readonly brand: string | null;
  readonly currency: string;
  readonly previousMinor: number;
  readonly currentMinor: number;
  readonly peakObservedAt: string;
  readonly lastObservedAt: string;
}

/*
 * THE GRID ALONE, with no heading of its own.
 *
 * Split out of `renderDrops` for the home page, which shows four of these
 * under an `<h2>`. The alternative was a `heading: false` argument, which
 * would have left one function rendering two different documents; this way
 * the page that owns the heading writes it, and there is only ever one `<h1>`.
 */
function dropGrid(drops: readonly DropRow[], images: ReadonlyMap<string, string>): string {
  const dropCards = drops
    .map((drop) => {
      const pct = Math.round(((drop.previousMinor - drop.currentMinor) / drop.previousMinor) * 100);
      const media = productImage(images.get(drop.slug) ?? null, drop.slug, 480, false, SIZES.card);
      const was = money({ amountMinor: drop.previousMinor, currency: drop.currency });
      const now = money({ amountMinor: drop.currentMinor, currency: drop.currency });
      return (
        /*
         * The same tile the listing cards use, from the same gated source and
         * through the same proxy. A drop with no licensed photograph renders
         * exactly as it did before — a card with no media box, not a card
         * with an empty one.
         */
        `<li class="ht-card${media === '' ? '' : ' ht-card-media'}">` +
        (media === ''
          ? ''
          : `<a class="ht-shot" href="/products/${encodeURIComponent(drop.slug)}" tabindex="-1" aria-hidden="true">${media}</a>`) +
        `<a href="/products/${encodeURIComponent(drop.slug)}">${escapeHtml(drop.title)}</a>` +
        `<div class="ht-meta">${((b) => (b === null ? '' : `${escapeHtml(b)} · `))(brandFromTitle(drop.title))}` +
        /*
         * NOT escapeHtml(was). money() already returns HTML — it emits a
         * &nbsp; so a price cannot wrap between its currency and its amount
         * — and escaping it again turned that entity's ampersand into
         * &amp;, so the LIVE PAGE READ "seen at USD&nbsp;489.99". Visible,
         * in a card, under a heading that says "Verified".
         */
        `seen at ${was} on ${when(drop.peakObservedAt)}</div>` +
        `<div class="ht-price">${now}<span class="ht-was">${was}</span>` +
        `<span class="ht-pricenote ht-asof">as of ${when(drop.lastObservedAt)}</span></div>` +
        `<div><span class="ht-drop">−${pct}% since we started watching</span></div>` +
        `</li>`
      );
    })
    .join('');
  return `<ul class="ht-grid">${dropCards}</ul>`;
}

function renderDrops(
  drops: readonly DropRow[],
  images: ReadonlyMap<string, string> = new Map(),
): string {
  if (drops.length === 0) {
    return (
      `<h1>Verified price drops</h1>` +
      `<div class="ht-empty"><strong>No published product's price has fallen since we started watching.</strong>` +
      `This is a real answer, not a missing one: every published offer is either at the first price we recorded or above it. ` +
      `The page will fill as prices move.</div>`
    );
  }
  return (
    `<h1>Verified price drops</h1>` +
    `<p class="ht-lede">Every product below is one whose price <strong>this pipeline watched fall</strong>: a price we recorded, a lower one we recorded later, with the dates we saw each. These are not merchant-announced discounts, and they are not compared against any recommended retail price — only against what we ourselves observed.</p>` +
    dropGrid(drops, images)
  );
}

const MISSING_META: PageMeta = {
  title: 'Product not published',
  description:
    'No published product has that address. It may never have been published, or it may have been withdrawn.',
  canonical: `${ORIGIN}/products`,
  noindex: true,
};

/**
 * The listing.
 *
 * A FILTERED OR SEARCHED VIEW IS `noindex`. It is real content and a visitor
 * may link to it, but `?q=` and `?category=` produce an unbounded number of
 * near-identical pages, which is the thin-duplicate problem exactly. The
 * canonical always points at the unfiltered listing, so the crawl budget goes
 * to one page and the links on it.
 */
function listMeta(
  summary: { readonly products: number; readonly categories: number; readonly brands: number },
  url: URL,
  items: readonly PublishedProduct[] = [],
): PageMeta {
  /*
   * EVERY FACETED VIEW IS noindex, AND THE LIST IS SHARED WITH THE PANEL.
   *
   * This read `has('q') || has('category')` while the sidebar offered brand,
   * price, availability and drops — so four of six filters produced
   * crawlable, near-identical, combinatorially unbounded pages, which is the
   * thin-duplicate problem in its textbook form. Faceted navigation is the
   * single commonest way a catalogue wastes its crawl budget.
   *
   * FILTER_PARAMS is the one list: a filter added to the panel without being
   * added here would quietly become indexable, so the panel and this
   * decision read from the same array.
   */
  const filtered =
    url.searchParams.has('q') || FILTER_PARAMS.some((name) => url.searchParams.has(name));
  /*
   * PAGE TWO IS NOT PAGE ONE, AND MUST NOT DESCRIBE ITSELF AS IT.
   *
   * The canonical of every listing page is /products — deliberately, so the
   * crawl budget goes to one page, and every product is in the sitemap
   * anyway. But the ItemList was emitted on EVERY page, so
   * /products?offset=48 shipped structured data listing products 49 to 60
   * under a canonical that says it is the page showing products 1 to 48.
   * That is not a thin page; it is a page whose machine-readable
   * description contradicts its own canonical.
   *
   * So the structured data belongs to the first page only, which is the
   * page the canonical actually names.
   */
  const paged =
    (boundedOffset(Number(url.searchParams.get('offset'))) ?? 0) > 0 ||
    Number(url.searchParams.get('page') ?? 1) > 1;
  /*
   * AN EMPTY LISTING IS NEVER INDEXABLE. `?offset=9999` answered 200 with no
   * products, no noindex and a canonical pointing at a page that is full —
   * a crawler is entitled to treat that as a soft 404 against the whole
   * listing. A zero-result filtered view was already noindex by the rule
   * above; this covers the unfiltered ones.
   */
  const empty = items.length === 0 && summary.products > 0;
  const counted =
    summary.products === 0
      ? 'No products are published yet.'
      : `${summary.products} products from ${summary.brands} ${
          summary.brands === 1 ? 'merchant' : 'merchants'
        } across ${summary.categories} categories.`;
  /*
   * THE CATALOGUE'S FRONT DOOR DESCRIBED ITSELF TO NOBODY.
   *
   * Product pages carry Product and BreadcrumbList, and category pages
   * carry BreadcrumbList, but /products — the page the sitemap gives
   * priority 1 and the only route that reaches every other one — emitted
   * no structured data at all.
   *
   * An ItemList of the rows actually on this page, as URLs rather than as
   * copies of their data. A copy would be a second place for a price to be
   * wrong, and the page it points at already states the price with the
   * verification time beside it.
   *
   * A FILTERED VIEW GETS NEITHER. It is already noindex, and an ItemList
   * describing a search result as though it were a catalogue section is
   * the kind of structured data that earns a manual action.
   */
  const structuredData =
    filtered || paged || empty
      ? []
      : [
          jsonLd({
            '@context': 'https://schema.org',
            '@type': 'BreadcrumbList',
            itemListElement: [
              { '@type': 'ListItem', position: 1, name: 'Products', item: `${ORIGIN}/products` },
            ],
          }),
          jsonLd({
            '@context': 'https://schema.org',
            '@type': 'ItemList',
            name: 'Published products',
            numberOfItems: items.length,
            itemListOrder: 'https://schema.org/ItemListUnordered',
            itemListElement: items.map((item, index) => ({
              '@type': 'ListItem',
              position: index + 1,
              url: `${ORIGIN}/products/${item.slug}`,
            })),
          }),
        ];

  return {
    title: 'Products',
    description: `${counted} Every price is one a merchant has published, with the delivered cost stated or honestly marked unknown.`,
    canonical: `${ORIGIN}/products`,
    structuredData,
    noindex: filtered || empty,
  };
}

/**
 * A product page, described by its own record.
 *
 * The description states the price when there is one and says shipping is not
 * stated when it is not — which is the same thing the page itself says, and
 * the reason somebody searching an all-in price might want this result.
 */
function detailMeta(
  detail: ProductDetail,
  brandDecisions: ReadonlyMap<string, string | null> = NO_OVERRIDES,
): PageMeta {
  const canonical = `${ORIGIN}/products/${detail.slug}`;
  const offer = detail.offers[0];
  const price =
    offer?.itemPrice === null || offer?.itemPrice === undefined
      ? null
      : priceText(offer.itemPrice.amountMinor, offer.itemPrice.currency);
  const priceSentence =
    price === null || offer === undefined
      ? 'No price is published for this product right now.'
      : `${offer.merchantName ?? offer.merchantId} lists it at ${offer.itemPrice?.currency} ${price}` +
        (detail.offers.some((o) => o.deliveredTotal !== null)
          ? ', delivered cost included.'
          : ', and has not stated shipping, so no delivered total is shown.');

  const specs = detail.specifications
    .slice(0, 2)
    .map((spec) => `${spec.label}: ${spec.value}`)
    .join('. ');

  const product: Record<string, unknown> = {
    '@context': 'https://schema.org',
    '@type': 'Product',
    name: detail.title,
    url: canonical,
  };
  /*
   * DERIVED, never `detail.brand`. See BRAND_RULES_VERSION: the stored value
   * is the advertiser's name and was publishing Anker hardware as Soundcore.
   * No brand is published when the product's own name does not carry one.
   */
  const statedBrand = publishedBrand(detail, brandDecisions);
  if (statedBrand !== null) product.brand = { '@type': 'Brand', name: statedBrand };
  /*
   * THE IDENTIFIER THE PIPELINE ACTUALLY MATCHED ON.
   *
   * `productId` is how products were identified across merchants —
   * `gtin:0019…` when a GTIN passed its check digit, `brand-mpn:…` when it
   * did not and brand+MPN carried the identity instead. Publishing it as
   * `gtin` only in the first case keeps the claim exact: a GTIN here is a
   * GTIN the importer verified, not a number scraped off a title.
   */
  const gtin = /^gtin:(\d{8,14})$/.exec(detail.productId);
  if (gtin !== null) product.gtin = gtin[1];
  if (specs !== '') product.description = clamp(specs, 300);

  const offers = detail.offers
    .map((candidate) => {
      if (candidate.itemPrice === null) return null;
      const amount = priceText(candidate.itemPrice.amountMinor, candidate.itemPrice.currency);
      if (amount === null) return null;
      const entry: Record<string, unknown> = {
        '@type': 'Offer',
        price: amount,
        priceCurrency: candidate.itemPrice.currency,
        seller: { '@type': 'Organization', name: candidate.merchantName ?? candidate.merchantId },
        url: canonical,
      };
      const availability = availabilitySchema(candidate.availability);
      if (availability !== null) entry.availability = availability;
      return entry;
    })
    .filter((entry): entry is Record<string, unknown> => entry !== null);
  if (offers.length > 0) product.offers = offers;

  const breadcrumb = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Products', item: `${ORIGIN}/products` },
      { '@type': 'ListItem', position: 2, name: detail.title, item: canonical },
    ],
  };

  /*
   * The brand is appended only when the title does not already say it.
   * "Anker soundcore Space 2 Pro" followed by "— Soundcore" spends characters
   * to repeat itself, and those characters are what tells one variant from
   * another.
   */
  const metaBrand = publishedBrand(detail, brandDecisions);
  const names = metaBrand !== null && detail.title.toLowerCase().includes(metaBrand.toLowerCase());

  return {
    title: metaBrand === null || names ? detail.title : `${detail.title} — ${metaBrand}`,
    description: priceSentence,
    canonical,
    structuredData: [jsonLd(product), jsonLd(breadcrumb)],
  };
}

interface PageMeta {
  /** Without the brand suffix; `page()` adds it. */
  readonly title: string;
  readonly description: string;
  /** Absolute, and the one URL this page wants to be known by. */
  readonly canonical: string;
  /** JSON-LD blocks, already serialised. */
  readonly structuredData?: readonly string[];
  /** True for a filtered or searched view: real content, but not a landing page. */
  readonly noindex?: boolean;
}

/** Trimmed to a length a search result will actually show. */
function clamp(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/*
 * A TITLE IS SHORTENED FROM THE MIDDLE, NOT THE END.
 *
 * Measured on the live site after per-page titles shipped: the first three
 * products returned ONE distinct title between them. They are colour variants
 * — "AeroFit 2 Pro | 2-in-1 Earbuds that Switch Between Open-Ear and ANC
 * Modes Gloss Blue", and the same again in Gloss White and Matte Black — and
 * the only thing telling them apart sits at the very end, exactly where
 * trimming to 70 characters cut. The duplicate-title problem that per-page
 * titles were meant to fix had simply moved to the variant families, which
 * are a large part of a catalogue like this one.
 *
 * So the head and the TAIL are both kept, with the elision in between. The
 * tail is sized to hold the kind of thing that distinguishes a variant — a
 * colour, a capacity, a size — and both ends are cut at word boundaries so
 * the result reads as words rather than fragments.
 */
function clampTitle(value: string, max: number): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;

  /* Enough for "Gloss Blue", "Matte Black", "1TB Space Grey". */
  const tailBudget = 24;
  const tailStart = text.length - tailBudget;
  const tailBreak = text.indexOf(' ', tailStart);
  const tail = (tailBreak === -1 ? text.slice(tailStart) : text.slice(tailBreak)).trim();

  const headBudget = max - tail.length - 2; // the ellipsis and two spaces
  if (headBudget < 12) return clamp(text, max);

  const head = text.slice(0, headBudget);
  const headBreak = head.lastIndexOf(' ');
  return `${(headBreak > headBudget * 0.5 ? head.slice(0, headBreak) : head).trimEnd()} … ${tail}`;
}

/*
 * THE BRAND, DECLARED IN THE DOCUMENT HEAD.
 *
 * Measured on production 2026-12-30 03:30Z and recorded in
 * PREMIUM-4.5-AUDIT.md §1: /favicon.ico, /apple-touch-icon.png and
 * /manifest.webmanifest all answered 404, and no page carried a rel="icon"
 * at all. Every tab showed the browser's default glyph and every saved
 * shortcut showed a screenshot of the page.
 *
 * The files these point at are committed under public/ and rendered from one
 * set of coordinates by scripts/brand/render-brand-assets.py.
 *
 * THE SVG IS LISTED FIRST ON PURPOSE. A browser that understands
 * image/svg+xml takes it and never asks for the .ico; the .ico line exists
 * for the ones that do not, and for the address-bar and bookmark surfaces
 * that still want a bitmap.
 *
 * theme-color is given twice, keyed on the scheme, because this site has two
 * real themes. A single value would paint the mobile browser's chrome jade
 * for a visitor who chose light.
 */
const BRAND_HEAD =
  `<link rel="icon" href="/icon.svg" type="image/svg+xml">\n` +
  `<link rel="icon" href="/favicon.ico" sizes="48x48 32x32 16x16">\n` +
  `<link rel="apple-touch-icon" href="/apple-touch-icon.png">\n` +
  `<link rel="manifest" href="/manifest.webmanifest">\n` +
  `<meta name="theme-color" media="(prefers-color-scheme:light)" content="#fafaf5">\n` +
  `<meta name="theme-color" media="(prefers-color-scheme:dark)" content="#092c25">`;

/*
 * THE SHARING CARD IS OURS, NOT A PRODUCT PHOTOGRAPH, and that is a licensing
 * decision rather than a design one.
 *
 * We are permitted to display an authorised merchant's photograph on this
 * site through its proxy. An og:image is different in kind: the platform that
 * reads it FETCHES AND RE-HOSTS the bytes on its own domain, which is
 * republication somewhere we have no permission for. "Do not treat access to
 * an image URL as permission to republish it" is the standing rule, and a
 * social preview is exactly the case it is about.
 *
 * So every page shares the same original brand card. It states the name, the
 * promise and the one rule — and no product, no price, no merchant and no
 * count, because a committed PNG cannot be kept in step with a live
 * catalogue and INC-0009 is what happens when a static surface tries.
 *
 * twitter:card is summary_large_image, matching the 1200x630 the file
 * actually is. It said `summary` before, which asks for a small square crop:
 * the card we now have would have been centre-cropped to the middle of the
 * wordmark.
 */
const SHARE_IMAGE = `${ORIGIN}/og-default.png`;
const SHARE_CARD =
  `<meta property="og:image" content="${SHARE_IMAGE}">\n` +
  `<meta property="og:image:type" content="image/png">\n` +
  `<meta property="og:image:width" content="1200">\n` +
  `<meta property="og:image:height" content="630">\n` +
  `<meta property="og:image:alt" content="${SITE_NAME} — Save first. We earn later. Commission never changes the order.">\n` +
  `<meta name="twitter:card" content="summary_large_image">\n` +
  `<meta name="twitter:image" content="${SHARE_IMAGE}">\n` +
  `<meta name="twitter:image:alt" content="${SITE_NAME} — Save first. We earn later.">`;

/*
 * The mark beside the wordmark, inline rather than an <img>.
 *
 * It is about 400 bytes and it is on every page, so a request for it would be
 * a round trip per visit to draw something smaller than the HTTP headers that
 * fetched it. Inline, it also inherits the page's colours and needs no
 * second CSP source.
 *
 * aria-hidden: the anchor it sits in already says "HonestTotal". Letting the
 * mark announce the name too would read the brand twice to a screen reader.
 */
const BRAND_MARK =
  `<svg class="ht-mark" viewBox="0 0 32 32" width="26" height="26" aria-hidden="true" focusable="false">` +
  `<path d="M11.5 6.5h9l7 7.5h-23z" fill="#e4f2eb"/>` +
  `<path d="M4.5 14h23L16 26.5z" fill="#079669"/>` +
  `<path d="M11.1 14 16 26.5M20.9 14 16 26.5" stroke="#0e3a30" stroke-width=".7" fill="none"/>` +
  `</svg>`;

function page(body: string, nonce: string, status: number, meta: PageMeta): Response {
  /*
   * The site name is attached AFTER the trim, never trimmed with it. Trimming
   * the joined string preserved the wrong tail — " — Honest Total", which
   * every page already shares — and the colour that tells one variant from
   * another was still the part that got cut.
   */
  const suffix = ` — ${SITE_NAME}`;
  const title = `${clampTitle(meta.title, 70 - suffix.length)}${suffix}`;
  const description = clamp(meta.description, 160);
  const structured = (meta.structuredData ?? [])
    .map((json) => `<script type="application/ld+json">${json}</script>`)
    .join('');
  return new Response(
    `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escapeHtml(title)}</title>
<meta name="description" content="${escapeHtml(description)}">
<link rel="canonical" href="${escapeHtml(meta.canonical)}">
${BRAND_HEAD}
${meta.noindex === true ? '<meta name="robots" content="noindex,follow">\n' : ''}<meta property="og:type" content="website">
<meta property="og:site_name" content="${SITE_NAME}">
<meta property="og:title" content="${escapeHtml(title)}">
<meta property="og:description" content="${escapeHtml(description)}">
<meta property="og:url" content="${escapeHtml(meta.canonical)}">
${SHARE_CARD}
<style nonce="${nonce}">${STYLE}</style>
<script nonce="${nonce}">${THEME_BOOT}</script>
<script nonce="${nonce}">${WATCH_LIB}</script>${structured}
</head><body>
<a class="ht-skip" href="#main-content">Skip to content</a>
<header class="ht-top">
  <a class="ht-brand" href="/">${BRAND_MARK}<span>HonestTotal</span></a>
  <nav class="ht-nav" aria-label="Main">${navLinks(meta.canonical)}<button type="button" class="ht-theme" id="ht-theme" aria-label="Switch between light and dark" title="Light / dark">◐</button></nav>
</header>
<main class="ht-main" id="main-content">${body}</main>
<footer class="ht-foot">
  <a href="/products">Products</a> ·
  <a href="/how-we-rank">How we rank</a> ·
  <a href="/disclosure">Disclosure</a> ·
  <a href="/privacy">Privacy</a> ·
  <a href="/terms">Terms</a> ·
  <a href="/contact">Contact</a>
</footer>
<nav class="ht-bottom" aria-label="Sections">${bottomNav(meta.canonical)}</nav>
<script nonce="${nonce}">${THEME_TOGGLE}</script>
<script nonce="${nonce}">${WATCH_BOOT}</script>
</body></html>`,
    {
      status,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        ...cacheHeaders(status),
      },
    },
  );
}

/*
 * THE DARK PALETTE, WRITTEN ONCE AND APPLIED TWICE.
 *
 * It has to reach two selectors that cannot be combined: CSS has no way to
 * put `:root[data-theme='dark']` and an `@media (prefers-color-scheme:dark)`
 * block in one selector list. The first draft tried, producing
 *
 *   :root[data-theme='dark'],
 *   @media (prefers-color-scheme:dark){...
 *
 * which is not a selector list at all — the browser discards the whole rule
 * and dark mode silently does not exist. Interpolating the declarations into
 * both rules keeps one source for the values.
 *
 * The media rule is scoped `:not([data-theme='light'])` so a visitor who
 * explicitly chose light is not overridden by their operating system.
 */
/*
 * THE PHOTO TILE STAYS LIGHT IN DARK MODE, and that is deliberate.
 *
 * A merchant's product photograph is shot on white and usually delivered as a
 * PNG with a transparent background. Put one on #092c25 and a black pair of
 * earbuds becomes a black rectangle — the page is darker and the product is
 * invisible. The tile is a window onto someone else's picture, not a surface
 * of ours, so it keeps the backdrop the picture was made for.
 *
 * Slightly off-white rather than #fff: at this size a pure white block beside
 * a dark card reads as a hole punched in the page.
 */
const DARK_TOKENS = `--paper:#092c25;--card:#0e3a30;--ink:#e4f2eb;--muted:#9cbdb0;--line:#14473b;--line-strong:#1c5a4a;
--accent:#2fd39a;--btn-primary-bg:#2fd39a;--accent-ink:#9fe9cc;--accent-wash:#0c3a2e;
--amber:#e4a94a;--amber-ink:#e4a94a;--amber-wash:#241b0c;
--danger:#e5695b;--danger-ink:#f2a89e;--danger-wash:#241110;
--e1:0 1px 2px rgba(0,0,0,.5),0 2px 4px -2px rgba(0,0,0,.4);
--e2:0 1px 2px rgba(0,0,0,.5),0 10px 24px -10px rgba(0,0,0,.7),0 24px 48px -28px rgba(0,0,0,.8);
--surface-hi:inset 0 1px 0 rgba(255,255,255,.06);
/*
 * THE PRODUCT TILE STAYS PURE WHITE IN DARK MODE, and that is not an
 * oversight. It was #f3f7f3, a pale mint that sat better against the jade
 * page — until a merchant photograph with an opaque white background
 * landed next to two with transparency. The transparent ones took the
 * mint; the opaque one drew its own white rectangle inside the tile, so
 * one of three thumbnails had a visible box around it.
 *
 * We do not control which images carry an alpha channel, and we may not
 * edit a licensed photograph to find out. Matching the tile to the
 * background these photographs are actually shot on is the only version
 * that looks deliberate for every image in the feed rather than for the
 * ones that happen to be cut out.
 */
--shot-bg:#ffffff`;

const DARK_TOKENS_RULE =
  `:root[data-theme='dark']{${DARK_TOKENS}}\n` +
  `@media (prefers-color-scheme:dark){:root:not([data-theme='light']){${DARK_TOKENS}}}`;

/*
 * THE THEME, HONOURED ON THESE PAGES TOO.
 *
 * The toggle on the Next pages writes `nexus-theme` to localStorage and the
 * root layout replays it in a blocking head script, so a visitor who chose
 * dark keeps dark. These Worker-rendered pages had neither, which meant the
 * catalogue — the commercial surface — ignored the choice and flipped back
 * to the operating system's preference the moment a visitor clicked
 * "Products". Two seams, the colour one and this one, in the same crossing.
 *
 * Same storage key, same blocking placement, same reason it is tiny and
 * wrapped: a thrown error in <head> takes the document down, and a colour
 * preference is never worth that.
 */
const THEME_BOOT =
  "try{var t=localStorage.getItem('nexus-theme');" +
  "if(t==='dark'||t==='light')document.documentElement.setAttribute('data-theme',t)}catch(e){}";

/*
 * The control itself, at the end of <body> so it never blocks paint. It
 * resolves the CURRENT appearance before flipping — a visitor who has chosen
 * nothing yet is on their system preference, and toggling from "no choice"
 * has to move away from what they can actually see, not from a default this
 * script assumed.
 */
const THEME_TOGGLE =
  "(function(){var b=document.getElementById('ht-theme');if(!b)return;" +
  "b.addEventListener('click',function(){try{" +
  "var r=document.documentElement,c=r.getAttribute('data-theme');" +
  "if(!c)c=window.matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';" +
  "var n=c==='dark'?'light':'dark';r.setAttribute('data-theme',n);" +
  "localStorage.setItem('nexus-theme',n)}catch(e){}})})();";

/*
 * THE WATCHLIST, AND WHY IT LIVES IN THE BROWSER.
 *
 * Every other site's watchlist is an account: a row that says this person
 * wants this product, which is a shopping-intent record of exactly the kind
 * this project's privacy page promises does not exist here. There is no
 * account to hang one on and no table to write one into.
 *
 * So the list is a single localStorage key, `ht-watchlist`, holding the slug,
 * the title, the date and the price AT THE MOMENT IT WAS SAVED. That last
 * field is what makes the feature worth having: without it a list can only
 * say what something costs now, which the product page already said.
 *
 * DEFINED IN <head>, USED AT THE END OF <body>. It only declares functions,
 * and every one that touches storage is wrapped -- a browser with storage
 * disabled, or a full quota, must lose the watchlist and nothing else.
 */
const WATCH_LIB =
  "window.HTW=(function(){var K='ht-watchlist',M=60;" +
  'function read(){try{var r=localStorage.getItem(K);if(!r)return[];' +
  'var d=JSON.parse(r),a=(d&&d.items)||[];' +
  "return a.filter(function(i){return i&&typeof i.slug==='string'&&i.slug!=='';});}" +
  'catch(e){return[];}}' +
  'function write(a){try{localStorage.setItem(K,JSON.stringify({v:1,items:a.slice(0,M)}));}catch(e){}}' +
  'return{key:K,max:M,read:read,write:write,' +
  'has:function(s){return read().some(function(i){return i.slug===s;});},' +
  'add:function(i){var a=read().filter(function(x){return x.slug!==i.slug;});a.unshift(i);write(a);},' +
  'remove:function(s){write(read().filter(function(i){return i.slug!==s;}));},' +
  'clear:function(){try{localStorage.removeItem(K);}catch(e){}},' +
  /*
   * The count on the navigation link, painted from the list rather than
   * counted anywhere else, so the badge and the page can never disagree.
   * Absent at zero: a nav item reading "Watchlist 0" is noise.
   */
  'count:function(){var a=document.querySelector(\'.ht-nav a[href="/watchlist"]\');if(!a)return;' +
  "var n=read().length,b=a.querySelector('i');" +
  'if(n===0){if(b)a.removeChild(b);return;}' +
  "if(!b){b=document.createElement('i');b.className='ht-wn';a.appendChild(b);}" +
  'b.textContent=String(n);}};})();';

/*
 * THE SAVE CONTROLS, BOUND WHERE THEY EXIST AND NOWHERE ELSE.
 *
 * Runs on every Worker-rendered page: a page with no save button binds
 * nothing and only repaints the navigation count, which it must do anyway so
 * the badge is right after a visitor removes something and navigates back.
 *
 * The button is rendered `hidden` by the server and unhidden HERE. A control
 * whose whole behaviour is client-side must not appear to a reader who has no
 * client-side behaviour -- that is the decorative control this project
 * refuses to ship, and hiding it is the honest version of a graceful
 * degradation.
 */
const WATCH_BOOT =
  '(function(){var W=window.HTW;if(!W)return;W.count();' +
  "var all=document.querySelectorAll('button.ht-save');" +
  'for(var k=0;k<all.length;k++){(function(b){' +
  "var s=b.getAttribute('data-slug'),t=b.getAttribute('data-title')||s;" +
  'if(!s)return;' +
  "function paint(on){b.setAttribute('aria-pressed',on?'true':'false');" +
  "b.querySelector('span').textContent=on?'Saved':'Save';" +
  "b.querySelector('i').textContent=on?'\\u2713':'+';" +
  "b.setAttribute('aria-label',(on?'Remove '+t+' from':'Save '+t+' to')+' your watchlist');}" +
  'paint(W.has(s));b.hidden=false;' +
  "b.addEventListener('click',function(){" +
  "if(W.has(s)){W.remove(s);paint(false);}else{var m=b.getAttribute('data-minor');" +
  'W.add({slug:s,title:t,savedAt:new Date().toISOString().slice(0,10),' +
  "priceMinor:m===null?null:Number(m),currency:b.getAttribute('data-cur')||null," +
  "condition:b.getAttribute('data-cond')||null});" +
  'paint(true);}W.count();});})(all[k]);}})();';

/*
 * THE WATCHLIST PAGE ITSELF.
 *
 * Four states, and the last two are the ones most implementations get wrong:
 *
 *   1. nothing saved -- say so, and point at the catalogue;
 *   2. saved and refreshed -- the CURRENT price, beside what it was when it
 *      was saved, with the difference named;
 *   3. saved, lookup still in flight -- the saved figures, labelled as being
 *      checked. This state is its own rather than borrowed from state 4
 *      because the first version reused the failure text for it, so every
 *      card announced that today's price could not be read during the
 *      fraction of a second before it was;
 *   4. saved and NOT refreshed, because the lookup failed -- the saved
 *      figures, labelled as a record in this browser and explicitly not as
 *      today's price. A watchlist that silently shows a stale number as a
 *      live one is the same defect as a catalogue that serves an empty page
 *      when its database is down, and this project has already refused that.
 *
 * A slug the catalogue no longer publishes is reported, not dropped. Someone
 * watching a withdrawn product has to be told it was withdrawn.
 */
const WATCH_PAGE = `(function(){
var W=window.HTW;if(!W)return;
var list=document.getElementById('ht-wl'),note=document.getElementById('ht-wl-note'),
tools=document.getElementById('ht-wl-tools'),blank=document.getElementById('ht-wl-blank');
if(!list||!note||!tools||!blank)return;
function esc(v){var d=document.createElement('div');d.textContent=v==null?'':String(v);return d.innerHTML;}
function fig(m,c){return esc(c==null?'':c)+'\\u00a0'+(Number(m)/100).toFixed(2);}
function stamp(v){return esc(String(v==null?'':v).slice(0,16).replace('T',' '))+' UTC';}
function priced(p){
if(p.deliveredTotal)return fig(p.deliveredTotal.amountMinor,p.deliveredTotal.currency)+'<span class="ht-pricenote">delivered total</span>';
if(!p.itemPrice)return '<span class="ht-unknown">No price published</span>';
var c=p.itemCondition&&p.itemCondition!=='new'?', '+esc(p.itemCondition):'';
return fig(p.itemPrice.amountMinor,p.itemPrice.currency)+'<span class="ht-pricenote">'+(p.offerCount>1?'lowest item price':'item price')+c+'</span><span class="ht-unknown">Shipping not stated</span>';}
function moved(saved,now){
if(saved.priceMinor==null||saved.currency==null)return '<p class="ht-wl-flat">No price was recorded when you saved this, so there is nothing to compare.</p>';
if(!now.itemPrice)return '<p class="ht-wl-flat">No price is published today, so there is nothing to compare.</p>';
if(now.itemPrice.currency!==saved.currency)return '<p class="ht-wl-flat">Now priced in '+esc(now.itemPrice.currency)+', so there is nothing to compare.</p>';
/* TWO FIGURES ARE COMPARABLE ONLY IF THEY BUY THE SAME THING. A price saved
 * against a new unit, set beside today's cheaper used one, yields "down
 * $19.00 since you saved it" from a change of goods and not a change of
 * price. An entry saved before this site recorded conditions carries none;
 * every offer published up to then was new (255 of 255, measured 1 January
 * 2027), so it is compared against a new one and refused against any other
 * rather than guessed at. */
var nc=now.itemCondition||'new',sc=saved.condition||null;
if(sc===null?nc!=='new':sc!==nc)return '<p class="ht-wl-flat">Now listed in a different condition ('+esc(nc)+'), so there is nothing to compare.</p>';
var d=saved.priceMinor-now.itemPrice.amountMinor;
if(d===0)return '<p class="ht-wl-flat">The same price as when you saved it.</p>';
if(d>0)return '<p class="ht-wl-down">Down '+fig(d,saved.currency)+' since you saved it.</p>';
return '<p class="ht-wl-up">Up '+fig(-d,saved.currency)+' since you saved it.</p>';}
function saved_line(saved){
if(saved.priceMinor==null||saved.currency==null)return 'Saved '+esc(saved.savedAt||'')+', with no price recorded';
return 'Saved '+esc(saved.savedAt||'')+' at '+fig(saved.priceMinor,saved.currency);}
function card(saved,now,state){
var href='/products/'+encodeURIComponent(saved.slug);
var img='/img/'+encodeURIComponent(saved.slug);
var shot=now&&now.image?'<a class="ht-shot" href="'+href+'" tabindex="-1" aria-hidden="true"><img src="'+img+'?w=240" srcset="'+img+'?w=240 240w, '+img+'?w=480 480w" sizes="(max-width:760px) 47vw, (max-width:1000px) 32vw, 270px" alt="" loading="lazy" decoding="async" width="240" height="240"></a>':'';
var body;
if(state==='pending'){body='<div class="ht-meta">'+saved_line(saved)+'</div><p class="ht-wl-flat">Checking today\\u2019s price\\u2026</p>';}
else if(state==='failed'){body='<div class="ht-meta">'+saved_line(saved)+'</div><p class="ht-wl-flat">Today\\u2019s price could not be read, so this is the figure recorded in your browser and not the price now.</p>';}
else if(now===null){body='<div class="ht-unknown">No longer listed</div><div class="ht-meta">'+saved_line(saved)+'. We publish no offer for it today.</div>';}
else{body='<div class="ht-price">'+priced(now)+'</div>'+moved(saved,now)+'<div class="ht-meta">'+saved_line(saved)+'</div><div class="ht-meta">Verified '+stamp(now.dataVerifiedAt)+'</div>';}
return '<li class="ht-card'+(shot===''?'':' ht-card-media')+'"><a href="'+href+'">'+esc((now&&now.title)||saved.title||saved.slug)+'</a>'+body+'<button type="button" class="ht-wl-rm" data-slug="'+esc(saved.slug)+'">Remove<span class="ht-sr"> '+esc(saved.title||saved.slug)+' from your watchlist</span></button></li>';}
function draw(items,current,state){
list.innerHTML=items.map(function(i){
return card(i,state==='ok'?(current[i.slug]||null):null,state);}).join('');
var rm=list.querySelectorAll('button.ht-wl-rm');
for(var k=0;k<rm.length;k++){(function(b){b.addEventListener('click',function(){
W.remove(b.getAttribute('data-slug'));render();});})(rm[k]);}}
function render(){
var items=W.read();
W.count();
blank.hidden=items.length>0;
tools.hidden=items.length===0;
list.hidden=items.length===0;
if(items.length===0){note.textContent='';list.innerHTML='';return;}
note.textContent='Checking today\\u2019s prices\\u2026';
draw(items,{},'pending');
var slugs=items.slice(0,W.max).map(function(i){return i.slug;});
fetch('/api/catalog/watched',{method:'POST',headers:{'content-type':'application/json'},
body:JSON.stringify({slugs:slugs})}).then(function(r){
if(!r.ok)throw new Error('status '+r.status);return r.json();}).then(function(d){
var current={};(d&&d.products||[]).forEach(function(p){current[p.slug]=p;});
note.textContent='';
draw(items,current,'ok');}).catch(function(){
note.textContent='Today\\u2019s prices could not be read just now. Everything below is what your browser recorded when you saved it.';
draw(items,{},'failed');});}
var clear=document.getElementById('ht-wl-clear');
if(clear)clear.addEventListener('click',function(){
if(!window.confirm('Remove every product from this browser\\u2019s watchlist?'))return;
W.clear();render();});
render();})();`;

/**
 * THE SAVE CONTROL.
 *
 * Hidden in the markup and unhidden by WATCH_BOOT. The price travels in data
 * attributes so the watchlist can later say what the figure WAS -- it is the
 * figure this very card is printing, so the two cannot disagree, and a
 * product with no published price simply carries no price attributes rather
 * than a zero.
 *
 * No `aria-label` here: WATCH_BOOT sets one from `data-title`, which keeps
 * the product name out of the markup a third time on a page of 48 cards.
 */
function saveButton(item: {
  readonly slug: string;
  readonly title: string;
  readonly fromItemPrice: Money | null;
  readonly fromItemCondition: ItemCondition | null;
}): string {
  const price = item.fromItemPrice;
  /*
   * THE CONDITION IS RECORDED WITH THE FIGURE, never after it.
   *
   * What the browser keeps is the evidence for a later sentence reading
   * "down $19.00 since you saved it". A figure saved against a new unit and
   * compared against a used one produces that sentence out of a change of
   * goods rather than a change of price, which is a saving this site did not
   * observe. The condition is the only thing that makes the two figures
   * comparable, so it is stored at the same moment or the comparison is
   * refused later.
   */
  const figure =
    price === null
      ? ''
      : ` data-minor="${price.amountMinor}" data-cur="${escapeHtml(price.currency)}"` +
        ` data-cond="${escapeHtml(item.fromItemCondition ?? 'new')}"`;
  return (
    `<button type="button" class="ht-save" hidden aria-pressed="false"` +
    ` data-slug="${escapeHtml(item.slug)}" data-title="${escapeHtml(item.title)}"${figure}>` +
    `<i aria-hidden="true">+</i><span>Save</span></button>`
  );
}

const WATCHLIST_META: PageMeta = {
  title: 'Your watchlist',
  description:
    'Products you have saved in this browser, with what they cost now against what they cost when you saved them. No account, no cookie, nothing kept on our side.',
  canonical: `${ORIGIN}/watchlist`,
  /*
   * NOINDEX, because there is nothing here to index. The page a crawler sees
   * is an empty shell -- the contents exist only in one visitor's browser --
   * and letting it into the index would put a permanently empty result in
   * front of people searching for this site. `follow`, so the links out of
   * it still count.
   */
  noindex: true,
};

/**
 * THE WATCHLIST PAGE SHELL.
 *
 * Deliberately static and deliberately empty: the server cannot know what is
 * on this list and must not pretend to. Everything a reader can verify about
 * the feature -- where the list lives, what leaves the browser, how to delete
 * it -- is in the prose, which is rendered for everyone including a reader
 * with no scripting, who is told plainly that the list itself needs it.
 */
function renderWatchlist(nonce: string): string {
  return (
    `<h1>Your watchlist</h1>` +
    `<p class="ht-lede">Saved in this browser, not in an account. We cannot see this list, ` +
    `and there is nothing on our side to delete.</p>` +
    `<noscript><div class="ht-empty"><strong>This page needs JavaScript.</strong>` +
    `The list is held in your own browser rather than on our server, so reading it is ` +
    `something only your browser can do. Every other page on this site works without it.` +
    `</div></noscript>` +
    `<p class="ht-note" id="ht-wl-note" role="status" aria-live="polite"></p>` +
    `<div class="ht-empty" id="ht-wl-blank" hidden><strong>Nothing saved yet.</strong>` +
    `Press <b>Save</b> on any product and it will appear here, with the price it had on the day ` +
    `you saved it. <p style="margin:14px 0 0"><a href="/products">Browse the catalogue</a></p></div>` +
    `<ul class="ht-grid" id="ht-wl" hidden></ul>` +
    `<div class="ht-wl-tools" id="ht-wl-tools" hidden>` +
    `<button type="button" id="ht-wl-clear" class="ht-wl-clear">Clear the whole list</button>` +
    `<span class="ht-meta">Deletes it from this browser. Nothing is sent to us.</span></div>` +
    `<h2>What this does and does not do</h2>` +
    `<ul class="ht-wl-facts">` +
    `<li><b>It is one key in this browser.</b> <code>ht-watchlist</code> in local storage, holding ` +
    `a slug, a title, a date and the price we showed you. Open your developer tools and read it.</li>` +
    `<li><b>Another browser shows a different list.</b> There is no account to sync it with, ` +
    `which is the same reason nobody can take it from us.</li>` +
    `<li><b>Opening this page asks us for prices.</b> Your browser posts the saved slugs to ` +
    `<code>/api/catalog/watched</code> and we answer with today's figures. The request carries ` +
    `no identifier, no cookie and no name, and we write nothing down when we answer it. ` +
    `It is described on our <a href="/cookies#watchlist">cookie page</a>.</li>` +
    `<li><b>The comparison is against your own record.</b> "Down $3 since you saved it" means the ` +
    `price your browser recorded, against the price published now. Where we have watched a ` +
    `reduction happen ourselves, it is on <a href="/price-drops">price drops</a> instead.</li>` +
    `<li><b>Prices are item prices.</b> Shipping is stated by almost no merchant in this ` +
    `catalogue, so a figure here is what the item costs and not what arrives at your door. ` +
    `<a href="/how-we-rank">How we rank</a> explains why we refuse to add the two up.</li>` +
    `</ul>` +
    `<script nonce="${nonce}">${WATCH_PAGE}</script>`
  );
}

/*
 * The main navigation, with the current section marked.
 *
 * `aria-current="page"` is matched on the canonical URL the page already
 * carries rather than on a path parsed again here: the canonical is the one
 * address this page agrees it has, and deriving the highlight from anything
 * else is how a nav ends up disagreeing with the page it sits on.
 */
/**
 * The path of a canonical URL of OURS, or '/' for anything else.
 *
 * This was `canonical.startsWith(ORIGIN)` with a slice, and CodeQL was right
 * to refuse it: a prefix test on an origin matches any host that merely
 * BEGINS with it. `https://honesttotal.com.example.net/anything` passes, and
 * so does `https://honesttotal.community/x` — the second is not an attack,
 * just a real domain that a prefix test would have claimed as ours and whose
 * path the navigation would then have highlighted.
 *
 * Comparing parsed origins has no such ambiguity: an origin either is this
 * site's or it is not. The parse is wrapped because this runs while rendering
 * a page, and a navigation highlight is never worth throwing a request away.
 */
function pathOfCanonical(canonical: string): string {
  try {
    const url = new URL(canonical);
    return url.origin === ORIGIN ? url.pathname : '/';
  } catch {
    return '/';
  }
}

/*
 * EVERY DESTINATION, DECLARED ONCE.
 *
 * `bar` marks the ones the mobile bottom bar carries. That single flag
 * drives both navigations, which is the point: on a phone the top nav used
 * to keep its first three links while the bottom bar showed four, so Home,
 * Products and Categories were on screen twice at once in two different
 * visual languages. Hiding the first three by position would have fixed
 * the symptom and drifted the moment either list changed — add a fifth
 * destination to the bar and the top nav would start repeating it again,
 * silently. Deriving it from the flag means the top nav stops repeating
 * whatever the bar is actually carrying, today and after the next edit.
 */
const DESTINATIONS: readonly {
  href: string;
  label: string;
  bar?: { label: string; mark: string };
}[] = [
  { href: '/', label: 'Home', bar: { label: 'Home', mark: '⌂' } },
  { href: '/products', label: 'Products', bar: { label: 'Browse', mark: '▦' } },
  /* Not in the bottom bar. The bar holds four and four is the most a 320px
   * phone fits with 44px targets; this stays in the top nav, where the
   * mobile layout still shows every destination the bar does not carry. */
  { href: '/families', label: 'Families' },
  { href: '/categories', label: 'Categories', bar: { label: 'Categories', mark: '☰' } },
  { href: '/price-drops', label: 'Price drops', bar: { label: 'Drops', mark: '↓' } },
  /* Not in the bottom bar either, and for a second reason on top of the
   * four-target limit: the bar is how a phone reaches the catalogue, and a
   * list that is empty for most visitors does not belong in it. The count
   * WATCH_LIB paints on this link is what advertises it once it is not. */
  { href: '/watchlist', label: 'Watchlist' },
  { href: '/how-we-rank', label: 'How we rank' },
  /*
   * The guides were reachable only by exact URL until the hub was built, and
   * a hub nothing links to is the same problem one level up.
   */
  { href: '/guides', label: 'Guides' },
];

/* One current-page rule, so the two bars can never disagree about where
 * the visitor is. */
function isCurrent(path: string, href: string): boolean {
  return href === '/' ? path === '/' : path === href || path.startsWith(`${href}/`);
}

function navLinks(canonical: string): string {
  const path = pathOfCanonical(canonical);
  return DESTINATIONS.map((item) => {
    const current = isCurrent(path, item.href) ? ' aria-current="page"' : '';
    /* Read by the stylesheet at the width where the bottom bar appears. */
    const dup = item.bar === undefined ? '' : ' data-bar="1"';
    return `<a href="${item.href}"${current}${dup}>${item.label}</a>`;
  }).join('');
}

function bottomNav(canonical: string): string {
  const path = pathOfCanonical(canonical);
  return DESTINATIONS.filter((item) => item.bar !== undefined)
    .map((item) => {
      const bar = item.bar as { label: string; mark: string };
      const current = isCurrent(path, item.href) ? ' aria-current="page"' : '';
      return (
        `<a href="${item.href}"${current}>` +
        `<b aria-hidden="true">${bar.mark}</b>${bar.label}</a>`
      );
    })
    .join('');
}

const STYLE = `
/*
 * THE SAME DESIGN SYSTEM AS THE REST OF THE SITE.
 *
 * These pages are rendered by the Worker as HTML strings, so they cannot
 * import packages/ui/styles.css the way every Next page does. For most of
 * this site's life that meant they had their OWN look: a blue #0b5cad
 * accent against the brand emerald, flat borders where every other surface
 * has layered elevation, and ad-hoc pixel font sizes where the rest of the
 * site has a whole-pixel scale. A visitor moving from the home page to the
 * catalogue crossed a visible seam, and the catalogue is the commercial
 * surface — the pages that have to look trustworthy are the ones that
 * looked cheapest.
 *
 * The tokens below are COPIES of the ones in packages/ui/styles.css, kept
 * inline because a render-blocking stylesheet request on the LCP path is a
 * worse trade than duplication. Duplication is the real risk, so
 * design-tokens.test.mjs parses both files and fails when any shared token
 * drifts. That test can exist because both files are on this branch; it is
 * the guard the cross-lineage drift never had.
 */
:root{
color-scheme:light dark;
--paper:#fafaf5;--card:#ffffff;--ink:#14201d;--muted:#4a5a54;--line:#e2e8e2;--line-strong:#c9d4cd;
/* The backdrop behind a product photograph. See DARK_TOKENS for why it is
   its own token and not --paper. */
--shot-bg:#ffffff;
--accent:#079669;--btn-primary-bg:#079669;--accent-ink:#065c44;--accent-wash:#e4f2eb;
--amber:#b8791a;--amber-ink:#6d460b;--amber-wash:#f6ecd8;
--danger:#b23b2e;--danger-ink:#7d2317;--danger-wash:#f4e1de;
--e1:0 1px 2px rgba(17,26,22,.05),0 2px 4px -2px rgba(17,26,22,.06);
--e2:0 1px 2px rgba(17,26,22,.05),0 8px 20px -8px rgba(17,26,22,.12),0 20px 40px -24px rgba(17,26,22,.14);
--surface-hi:inset 0 1px 0 rgba(255,255,255,.85);
--maxw:1120px;--r:14px;--speed:.18s;
--fs-2xs:.6875rem;--fs-xs:.75rem;--fs-sm:.8125rem;--fs-md:.875rem;--fs-ms:.9375rem;
--fs-base:1rem;--fs-lg:1.0625rem;--fs-xl:1.1875rem;--fs-2xl:1.3125rem;--fs-3xl:1.5rem;--fs-4xl:2rem;
--sans:system-ui,-apple-system,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif
}
${DARK_TOKENS_RULE}
*{box-sizing:border-box}
body{margin:0;background:var(--paper);color:var(--ink);font:var(--fs-base)/1.6 var(--sans);-webkit-font-smoothing:antialiased}
a{color:inherit}
:focus-visible{outline:2px solid var(--accent);outline-offset:2px;border-radius:4px}
/* The first thing in the tab order, and invisible until it has focus. The
   header carries a brand link, six navigation links and a theme control, so
   a keyboard visitor crossed eight stops before reaching the catalogue on
   every page. It is positioned rather than clipped off-screen so that it
   lands in a predictable place when it appears. */
.ht-skip{position:absolute;left:12px;top:-60px;z-index:50;padding:11px 16px;border-radius:10px;background:var(--accent);color:#06281c;font-weight:650;text-decoration:none;box-shadow:var(--e2);transition:top var(--speed)}
.ht-skip:focus{top:12px}
.ht-top{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:14px 20px;background:var(--card);border-bottom:1px solid var(--line);box-shadow:var(--e1);position:sticky;top:0;z-index:20;flex-wrap:wrap}
.ht-brand{display:inline-flex;align-items:center;gap:9px;font-weight:700;text-decoration:none;font-size:var(--fs-xl);letter-spacing:-.02em;color:var(--ink)}
.ht-mark{flex:none;display:block}
.ht-nav{display:flex;align-items:center;gap:4px;flex-wrap:wrap}
.ht-nav a{padding:7px 11px;border-radius:9px;text-decoration:none;color:var(--muted);font-size:var(--fs-md);font-weight:500;transition:color var(--speed),background var(--speed)}
.ht-nav a:hover{color:var(--ink);background:var(--accent-wash)}
.ht-nav a[aria-current=page]{color:var(--accent-ink);background:var(--accent-wash);font-weight:600}
.ht-main{max-width:var(--maxw);margin:0 auto;padding:30px 20px 72px}
h1{font-size:var(--fs-4xl);line-height:1.18;margin:4px 0 8px;letter-spacing:-.025em}
h2{font-size:var(--fs-2xl);margin:40px 0 14px;letter-spacing:-.015em}
.ht-lede{color:var(--muted);margin:0 0 24px;max-width:62ch;font-size:var(--fs-lg)}
.ht-stats{display:flex;flex-wrap:wrap;gap:8px 28px;padding:14px 18px;margin:0 0 22px;background:var(--card);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--e1),var(--surface-hi);font-size:var(--fs-md);color:var(--muted)}
.ht-stats b{color:var(--ink);font-variant-numeric:tabular-nums;font-weight:650}
form.ht-search{display:flex;gap:10px;margin:0 0 22px;flex-wrap:wrap}
input[type=search]{flex:1 1 240px;min-width:0;padding:12px 15px;border:1px solid var(--line-strong);border-radius:11px;background:var(--card);color:var(--ink);font-size:var(--fs-ms);box-shadow:var(--e1);transition:border-color var(--speed),box-shadow var(--speed)}
input[type=search]:focus{border-color:var(--accent);box-shadow:var(--e1),0 0 0 3px var(--accent-wash);outline:none}
button,select{padding:12px 16px;border:1px solid var(--line-strong);border-radius:11px;background:var(--card);color:var(--ink);font-size:var(--fs-ms);cursor:pointer;box-shadow:var(--e1);transition:transform var(--speed),box-shadow var(--speed)}
button{background:var(--btn-primary-bg);color:#06281c;border-color:transparent;font-weight:650}
button:hover,select:hover{box-shadow:var(--e2)}
button:active{transform:translateY(1px)}
.ht-chips{display:flex;flex-wrap:wrap;gap:8px;margin:0 0 24px;padding:0;list-style:none;font-size:var(--fs-md)}
.ht-chips a{display:inline-block;padding:7px 14px;border:1px solid var(--line);border-radius:999px;background:var(--card);text-decoration:none;color:var(--muted);font-weight:500;transition:all var(--speed)}
.ht-chips a:hover{color:var(--ink);border-color:var(--line-strong);box-shadow:var(--e1)}
.ht-chips a[aria-current=true]{border-color:transparent;background:var(--accent-wash);color:var(--accent-ink);font-weight:650}
/*
 * THE HOME PAGE COMPOSITION.
 *
 * Two columns on a desktop: what we promise on the left, what we sell on the
 * right. The right-hand side is three real products, because a shopping site
 * whose first screen holds no product is a brochure. Below it each idea gets
 * a band of its own — categories, falls we recorded, newly verified stock.
 *
 * Mobile is NOT this stacked. The two columns become one, the three-product
 * composition becomes a single wide shot, and the category grid becomes a
 * row you swipe. Stacking a desktop hero on a phone buries the first product
 * under a screen and a half of words.
 */
.ht-stage{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1.05fr);gap:clamp(22px,3.5vw,52px);align-items:start;padding:clamp(12px,1.7vw,22px) 0 clamp(14px,1.8vw,24px)}
.ht-stage-say{min-width:0}
.ht-kicker{font-size:var(--fs-2xs);letter-spacing:.14em;text-transform:uppercase;color:var(--accent-ink);font-weight:650;margin:0 0 11px}
.ht-stage h1{font-size:clamp(2rem,3.9vw,3.1rem);line-height:1.05;letter-spacing:-.034em;margin:0 0 14px;font-weight:720}
.ht-stage .ht-lede{max-width:42ch;margin:0 0 20px;font-size:var(--fs-md)}
.ht-search-big{margin:0 0 16px;max-width:34rem}
.ht-search-big input[type=search]{padding:13px 16px;font-size:var(--fs-ms)}
.ht-search-big button{padding:13px 22px}
.ht-assure{list-style:none;padding:0;margin:0;display:grid;gap:7px;font-size:var(--fs-sm);color:var(--muted)}
.ht-assure li{padding-left:22px;position:relative}
.ht-assure li::before{content:"";position:absolute;left:1px;top:.34em;width:11px;height:6px;border-left:2px solid var(--accent);border-bottom:2px solid var(--accent);transform:rotate(-45deg)}
.ht-stage-show{display:grid;gap:12px;min-width:0}
.ht-stage-strip{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px;list-style:none;padding:0;margin:0}
.ht-thumb{display:block;aspect-ratio:4/3;border-radius:calc(var(--r) - 4px);overflow:hidden;background:var(--shot-bg);border:1px solid var(--line);box-shadow:var(--e1);transition:transform var(--speed),box-shadow var(--speed)}
.ht-thumb:hover{transform:translateY(-2px);box-shadow:var(--e2)}
.ht-thumb img{width:100%;height:100%;object-fit:contain;padding:11%}
.ht-tile-lead .ht-tile-shot{aspect-ratio:16/11}
/*
 * THE CAPTION SITS BELOW THE PHOTOGRAPH, NOT ON IT.
 *
 * The first version laid white text over a gradient on the product shot, the
 * way a lifestyle photograph carries a headline. These are not lifestyle
 * photographs: a merchant's product shot is a dark object on a white or
 * transparent ground, so white-on-gradient fell to roughly the contrast of
 * grey on white over the bright half of every tile and the product name was
 * unreadable. A solid surface under the photograph gives the same ink on the
 * same card as the rest of the site — a ratio we have measured — and it
 * cannot vary with the picture behind it.
 */
.ht-tile{position:relative;display:grid;grid-template-rows:1fr auto;border-radius:var(--r);overflow:hidden;background:var(--card);border:1px solid var(--line);box-shadow:var(--e1);text-decoration:none;color:var(--ink);isolation:isolate;transition:transform var(--speed),box-shadow var(--speed)}
.ht-tile:hover{transform:translateY(-3px);box-shadow:var(--e2)}
.ht-tile-shot{position:relative;display:block;min-height:0;background:var(--shot-bg);border-bottom:1px solid var(--line)}
.ht-tile-shot img{width:100%;height:100%;object-fit:contain;padding:9%}
.ht-tile-say{position:relative;z-index:1;display:grid;gap:3px;padding:11px 13px;background:var(--card);color:var(--ink)}
.ht-tile-name{font-size:var(--fs-sm);font-weight:600;line-height:1.3;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ht-tile-price{font-size:var(--fs-md);font-weight:700;line-height:1.25}
/*
 * THE WHOLE PRICE STATEMENT, ON ONE LINE.
 *
 * cardPrice() emits three things: the figure, whether it is the item price
 * or the lowest of several, and — when no offer states delivery — "Shipping
 * not stated". The first version of this tile hid the last two to win back
 * vertical room, which would have put a bare figure under a product on the
 * first screen of the site: exactly the implied total the ranking rules
 * promise we never show. They are laid out inline instead, so the claim is
 * complete and costs one line rather than three.
 */
.ht-tile-say .ht-pricenote,.ht-tile-say .ht-unknown{display:inline;font-size:var(--fs-2xs);font-weight:500;margin-left:6px;padding:0;background:none;border:none}
.ht-tile-say .ht-pricenote{color:var(--muted);text-transform:none;letter-spacing:0}
.ht-tile-say .ht-unknown{color:var(--amber-ink)}
.ht-tile-cut{position:absolute;top:10px;left:10px;z-index:1}
.ht-stats{display:flex;flex-wrap:wrap;gap:6px 18px;padding:11px 15px;margin:18px 0 0;background:var(--card);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--e1),var(--surface-hi);font-size:var(--fs-sm);color:var(--muted)}
.ht-stats strong{color:var(--ink);font-variant-numeric:tabular-nums;font-weight:680}
.ht-stats>span{white-space:nowrap}
.ht-variants{list-style:none;margin:10px 0 0;padding:9px 0 0;display:flex;flex-wrap:wrap;gap:6px;border-top:1px solid var(--line)}
.ht-variants a{display:inline-flex;align-items:baseline;gap:5px;padding:5px 9px;border:1px solid var(--line);border-radius:999px;font-size:var(--fs-2xs);line-height:1.3;text-decoration:none;color:var(--muted);background:var(--surface-hi);min-height:28px}
.ht-variants a:hover{border-color:var(--accent);color:var(--accent)}
.ht-variants a b{font-weight:650;color:var(--ink);font-variant-numeric:tabular-nums}
.ht-fam>a:not(.ht-shot){min-height:0}
.ht-withside{display:grid;grid-template-columns:minmax(0,1fr);gap:12px;align-items:start;margin:14px 0 0}
/*
 * THE SIDEBAR WAITS UNTIL THERE IS ROOM FOR IT.
 *
 * It first appeared at 761px, where 252px of filters left about 490px of
 * main column — enough for exactly ONE card. A tablet got a filter panel
 * and a single file of products, which is worse than the filters being a
 * drawer and the products being two abreast. The band BETWEEN breakpoints
 * is where this site has been caught before.
 *
 * 1000px is the first width where the main column still holds two cards
 * (1000 - 252 - 28 = 720, and a card floors at 248px).
 */
/*
 * THE FILTER DRAWER'S OWN BREAKPOINT, which is NOT the navigation's.
 *
 * These rules first lived in the 760px block above, and widening that block
 * to 999px for the drawer moved the mobile bottom navigation bar with it —
 * a change to this site's navigation, made by accident, in a change about
 * filtering. An existing nav test caught it. They are separate questions
 * and they get separate blocks: the nav flips at 760px as it always has,
 * and the sidebar waits for 1000px because that is where there is room for
 * two cards beside it.
 */
@media (max-width:999px){
.ht-filters{position:static}
.ht-fdrawer>summary{display:flex;align-items:center;justify-content:space-between;gap:8px;min-height:44px;padding:0 14px;font-size:var(--fs-xs);font-weight:650;color:var(--ink);cursor:pointer;list-style:none}
.ht-fdrawer>summary::-webkit-details-marker{display:none}
.ht-fdrawer>summary::after{content:'';flex:none;width:8px;height:8px;border-right:2px solid var(--muted);border-bottom:2px solid var(--muted);transform:rotate(45deg) translate(-2px,-2px)}
.ht-fdrawer[open]>summary::after{transform:rotate(-135deg) translate(-2px,-2px)}
.ht-fdrawer>summary>b{flex:none;min-width:20px;height:20px;display:inline-flex;align-items:center;justify-content:center;border-radius:999px;background:var(--accent);color:var(--accent-ink);font-size:var(--fs-2xs);font-weight:700}
.ht-fdrawer[open]>summary{border-bottom:1px solid var(--line)}
.ht-fdrawer[open]>.ht-fbody{max-height:min(56vh,430px);overflow-y:auto;overscroll-behavior:contain}
.ht-viewsel{display:flex;width:100%}
.ht-viewsel a{flex:1 1 0;justify-content:center}
}
@media (min-width:1000px){
.ht-withside{grid-template-columns:252px minmax(0,1fr);gap:clamp(16px,2vw,28px)}
}
.ht-side-main{min-width:0}
.ht-filters{position:sticky;top:14px}
.ht-fdrawer{border:1px solid var(--line);border-radius:var(--r);background:var(--card);overflow:hidden}
.ht-fdrawer>summary{display:none}
.ht-fbody{padding:14px}
.ht-fgroup{border:0;margin:0 0 16px;padding:0}
.ht-fgroup:last-of-type{margin-bottom:0}
.ht-fgroup>legend{padding:0 0 7px;font-size:var(--fs-2xs);font-weight:650;letter-spacing:.06em;text-transform:uppercase;color:var(--muted)}
.ht-fopt{display:flex;align-items:center;gap:8px;min-height:32px;padding:3px 0;font-size:var(--fs-xs);color:var(--ink);cursor:pointer}
.ht-fopt input{flex:none;width:15px;height:15px;accent-color:var(--accent);margin:0}
.ht-fopt>span{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.ht-fopt>b{flex:none;font-weight:600;font-size:var(--fs-2xs);color:var(--muted);font-variant-numeric:tabular-nums}
.ht-fnote{margin:7px 0 0;font-size:var(--fs-2xs);line-height:1.45;color:var(--muted)}
.ht-fprice{display:flex;align-items:center;gap:6px;flex-wrap:nowrap}
.ht-fprice input[type=number]{flex:1 1 0;min-width:0;width:100%;padding:7px 8px;border:1px solid var(--line);border-radius:9px;background:var(--paper);color:var(--ink);font:inherit;font-size:var(--fs-2xs)}
.ht-fprice select{flex:none;padding:7px 6px;border:1px solid var(--line);border-radius:9px;background:var(--paper);color:var(--ink);font:inherit;font-size:var(--fs-2xs)}
.ht-funit{flex:none;font-size:var(--fs-2xs);font-weight:650;color:var(--muted)}
.ht-factions{margin:14px 0 0}
.ht-factions button{width:100%;min-height:40px;padding:0 14px;border:0;border-radius:10px;background:var(--btn-primary-bg);color:#06281c;font:inherit;font-weight:650;cursor:pointer}
.ht-viewsel{display:inline-flex;gap:4px;margin:14px 0 0;padding:4px;border:1px solid var(--line);border-radius:999px;background:var(--surface-hi)}
.ht-viewsel a{display:inline-flex;align-items:baseline;gap:6px;min-height:34px;padding:7px 14px;border-radius:999px;text-decoration:none;color:var(--muted);font-size:var(--fs-xs);font-weight:600}
.ht-viewsel a[aria-current=page]{background:var(--card);color:var(--ink);box-shadow:var(--e1)}
.ht-viewsel a>b{font-size:var(--fs-2xs);font-weight:650;font-variant-numeric:tabular-nums}
.ht-chips-on{margin:0 0 12px}
.ht-chip-on{display:inline-flex;align-items:center;gap:6px;background:var(--accent-wash);border-color:var(--accent);color:var(--accent-ink)}
.ht-chip-clear{text-decoration:underline}
.ht-sr{position:absolute;width:1px;height:1px;margin:-1px;padding:0;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;border:0}
.ht-sec{margin:clamp(24px,2.7vw,36px) 0 0}
.ht-sec-head{display:flex;align-items:flex-end;justify-content:space-between;gap:20px;flex-wrap:wrap;margin:0 0 16px}
.ht-sec-head h2{margin:0 0 4px}
.ht-sec-head .ht-lede{margin:0;font-size:var(--fs-ms)}
.ht-more{font-size:var(--fs-sm);font-weight:620;color:var(--accent-ink);text-decoration:none;white-space:nowrap;padding:7px 14px;border:1px solid var(--line);border-radius:999px;background:var(--card);transition:border-color var(--speed),box-shadow var(--speed)}
.ht-more:hover{border-color:var(--accent);box-shadow:var(--e1)}
.ht-more::after{content:" \\2192"}
.ht-cats{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:16px;list-style:none;padding:0;margin:0}
.ht-cat{position:relative;display:grid;grid-template-rows:1fr auto;aspect-ratio:1/1;border-radius:var(--r);overflow:hidden;border:1px solid var(--line);background:var(--card);box-shadow:var(--e1);text-decoration:none;color:var(--ink);transition:transform var(--speed),box-shadow var(--speed)}
.ht-cat:hover{transform:translateY(-3px);box-shadow:var(--e2)}
.ht-cat-shot{position:relative;display:block;min-height:0;background:var(--shot-bg)}
.ht-cat-shot img{width:100%;height:100%;object-fit:contain;padding:11%}
.ht-cat-say{position:relative;z-index:1;display:grid;gap:2px;padding:12px 14px;background:var(--card);border-top:1px solid var(--line);color:var(--ink)}
.ht-cat-bare{grid-template-rows:1fr}
.ht-cat-bare .ht-cat-say{border-top:none;align-content:center;text-align:center}
.ht-cat-name{font-size:var(--fs-ms);font-weight:680;line-height:1.25}
.ht-cat-n{font-size:var(--fs-xs);color:var(--muted);font-variant-numeric:tabular-nums}
/*
 * THE DROPS BAND: the largest fall large, the next three as rows.
 *
 * Both halves are dropGrid, so the figures and the wording are the same
 * markup the /price-drops page renders — only the room each one gets
 * changes. The rows lay the existing card out on a grid rather than wrap it
 * in a new element: the photograph takes column one and spans every row, and
 * everything else stacks in column two. One column of 500-pixel squares is
 * what the first attempt produced, and a price fall is not worth half a
 * screen each.
 */
.ht-drop-feature{display:grid;grid-template-columns:minmax(0,1.05fr) minmax(0,1fr);gap:16px;align-items:start}
.ht-drop-lead .ht-grid{grid-template-columns:1fr}
.ht-drop-lead .ht-shot{aspect-ratio:16/10;max-height:250px}
.ht-drop-lead .ht-card>a:not(.ht-shot){min-height:0}
.ht-drop-rest .ht-grid{grid-template-columns:1fr;gap:10px}
/*
 * THE ROWS ARE DECLARED, not left implicit. A grid-row of 1 / -1 counts to the
 * end of the EXPLICIT grid, and with no grid-template-rows that grid is one
 * row — so the photograph spanned row one only, the title was centred in an
 * 86-pixel row beside it, and the card carried a gap it had no reason to.
 * Four rows for the four things a drop card says.
 */
.ht-drop-rest .ht-card{display:grid;grid-template-columns:86px minmax(0,1fr);grid-template-rows:repeat(4,auto);column-gap:14px;align-content:center;padding:11px}
.ht-drop-rest .ht-card:not(.ht-card-media){grid-template-columns:minmax(0,1fr)}
.ht-drop-rest .ht-shot{grid-column:1;grid-row:1/-1;width:86px;aspect-ratio:1/1;margin:0;border:1px solid var(--line);border-radius:calc(var(--r) - 6px);align-self:center}
.ht-drop-rest .ht-card>*:not(.ht-shot){grid-column:2;min-width:0}
.ht-drop-rest .ht-card>a:not(.ht-shot){font-size:var(--fs-sm);min-height:0;margin-bottom:3px}
.ht-drop-rest .ht-meta{font-size:var(--fs-2xs)}
.ht-drop-rest .ht-price{margin-top:3px;padding-top:0;font-size:var(--fs-ms)}
.ht-pricenote.ht-asof{text-transform:none;letter-spacing:.01em}
.ht-drop-rest .ht-pricenote.ht-asof{display:inline;margin:0 0 0 7px;font-size:var(--fs-2xs)}
.ht-rank{border-top:1px solid var(--line);margin-top:clamp(38px,5vw,64px);padding-top:28px}
.ht-rank ul{list-style:none;padding:0;margin:0;display:grid;gap:.6rem}
.ht-rank li{padding-left:1.25rem;position:relative;color:var(--muted);line-height:1.5}
.ht-rank li::before{content:"";position:absolute;left:0;top:.55em;width:.5rem;height:.5rem;border-radius:50%;background:var(--accent)}
.ht-rank li strong{color:var(--ink);font-weight:650}
.ht-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(248px,1fr));gap:16px;list-style:none;padding:0;margin:0}
.ht-card{display:flex;flex-direction:column;border:1px solid var(--line);border-radius:var(--r);padding:18px;background:var(--card);box-shadow:var(--e1),var(--surface-hi);transition:transform var(--speed),box-shadow var(--speed),border-color var(--speed)}
.ht-card:hover{transform:translateY(-2px);box-shadow:var(--e2),var(--surface-hi);border-color:var(--line-strong)}
.ht-card a{font-weight:650;text-decoration:none;display:block;margin-bottom:7px;letter-spacing:-.01em;line-height:1.35}
.ht-card a:hover{color:var(--accent-ink)}
.ht-meta{color:var(--muted);font-size:var(--fs-sm)}
/*
 * PRODUCT PHOTOGRAPHY. Emitted only where the merchant's contract permits it
 * — see licensedImages() in read.ts — so these rules describe a card that
 * HAS a picture, never a frame waiting for one.
 *
 * The tile is a fixed square with contain, not cover: a merchant's shot is
 * already composed, and cropping it to fill a box is how a pair of earbuds
 * loses an earbud. The neutral wash behind it is what makes a transparent PNG
 * and a white JPEG sit at the same weight in one grid.
 */
.ht-shot{display:block;margin:-18px -18px 14px;border-radius:var(--r) var(--r) 0 0;overflow:hidden;background:var(--shot-bg);border-bottom:1px solid var(--line)}
.ht-shot img{display:block;width:100%;height:auto;aspect-ratio:1/1;object-fit:contain;padding:10px;background:transparent}
.ht-card-media{padding-top:18px}
/* The detail page hero: beside the heading when there is room, above it when
   there is not. A single-column grid with no media cell is byte-identical to
   the layout this page had before images existed. */
.ht-head{display:grid;grid-template-columns:1fr;gap:0}
.ht-head-media{grid-template-columns:minmax(0,340px) minmax(0,1fr);gap:28px;align-items:start}
@media (min-width:1100px){.ht-head-media{grid-template-columns:minmax(0,400px) minmax(0,1fr);gap:34px}}
@media (min-width:1400px){.ht-head-media{grid-template-columns:minmax(0,480px) minmax(0,1fr);gap:40px}}
.ht-hero{margin:0 0 10px;padding:14px;background:var(--shot-bg);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--e1),var(--surface-hi)}
.ht-hero img{display:block;width:100%;height:auto;aspect-ratio:1/1;object-fit:contain}
.ht-headtext{min-width:0}
.ht-price{margin-top:auto;padding-top:12px;font-size:var(--fs-xl);font-variant-numeric:tabular-nums;font-weight:650;letter-spacing:-.01em}
.ht-unknown{color:var(--amber-ink);background:var(--amber-wash);border-radius:7px;padding:3px 8px;font-size:var(--fs-xs);font-weight:650;display:inline-block}
.ht-pricenote{display:block;font-size:var(--fs-2xs);font-weight:400;color:var(--muted);letter-spacing:.03em;text-transform:uppercase;margin-top:3px}
.ht-save{display:inline-flex;align-items:center;gap:7px;margin-top:12px;align-self:flex-start;min-height:44px;padding:10px 15px;background:var(--card);color:var(--muted);border:1px solid var(--line-strong);font-size:var(--fs-md);font-weight:600}
.ht-save[hidden]{display:none}
.ht-save i{font-style:normal;font-size:var(--fs-lg);line-height:1;color:var(--accent-ink)}
.ht-save:hover{color:var(--ink);border-color:var(--accent);box-shadow:var(--e1)}
.ht-save[aria-pressed=true]{background:var(--accent-wash);border-color:transparent;color:var(--accent-ink)}
.ht-wn{font-style:normal;margin-left:7px;padding:1px 7px;border-radius:999px;background:var(--accent);color:#06281c;font-size:var(--fs-2xs);font-weight:700;font-variant-numeric:tabular-nums}
.ht-note{color:var(--muted);font-size:var(--fs-md);margin:0 0 18px}
.ht-note:empty{display:none}
.ht-wl-tools{display:flex;align-items:center;gap:14px;flex-wrap:wrap;margin:26px 0 0}
.ht-wl-clear{background:var(--card);color:var(--danger-ink);border:1px solid var(--danger);min-height:44px;font-weight:650}
.ht-wl-clear:hover{background:var(--danger-wash)}
.ht-wl-rm{margin-top:12px;align-self:flex-start;min-height:44px;background:var(--card);color:var(--muted);border:1px solid var(--line-strong);font-size:var(--fs-md);font-weight:600}
.ht-wl-rm:hover{color:var(--danger-ink);border-color:var(--danger)}
.ht-wl-down,.ht-wl-up{margin:8px 0 0;border-radius:7px;padding:5px 9px;font-size:var(--fs-sm);font-weight:650;display:inline-block;font-variant-numeric:tabular-nums}
.ht-wl-down{color:var(--accent-ink);background:var(--accent-wash)}
.ht-wl-up{color:var(--amber-ink);background:var(--amber-wash)}
.ht-wl-flat{margin:8px 0 0;color:var(--muted);font-size:var(--fs-sm)}
.ht-wl-facts{margin:0;padding:0;list-style:none;display:grid;gap:12px;max-width:72ch}
.ht-wl-facts li{padding:14px 16px;background:var(--card);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--e1),var(--surface-hi);color:var(--muted);font-size:var(--fs-md)}
.ht-wl-facts b{color:var(--ink)}
.ht-wl-facts code{font-size:var(--fs-sm);background:var(--accent-wash);color:var(--accent-ink);padding:1px 6px;border-radius:5px}
table{width:100%;border-collapse:separate;border-spacing:0;font-size:var(--fs-md);margin-top:12px;background:var(--card);border:1px solid var(--line);border-radius:var(--r);overflow:hidden;box-shadow:var(--e1)}
th,td{text-align:left;padding:12px 14px;border-bottom:1px solid var(--line)}
tr:last-child td{border-bottom:0}
th{color:var(--muted);font-weight:650;font-size:var(--fs-sm);letter-spacing:.02em;text-transform:uppercase;background:var(--paper)}
.ht-empty{border:1px dashed var(--line-strong);border-radius:var(--r);padding:34px;color:var(--muted);max-width:62ch;background:var(--card)}
.ht-empty strong{color:var(--ink);display:block;margin-bottom:10px;font-size:var(--fs-lg)}
.ht-foot{border-top:1px solid var(--line);background:var(--card);padding:26px 20px;text-align:center;color:var(--muted);font-size:var(--fs-md)}
.ht-foot a{color:var(--muted);text-decoration:none}
.ht-foot a:hover{color:var(--accent-ink)}
.ht-pager{display:flex;gap:12px;margin-top:30px;align-items:center;font-size:var(--fs-ms)}
.ht-pager a{padding:10px 16px;border:1px solid var(--line);border-radius:11px;background:var(--card);text-decoration:none;box-shadow:var(--e1);font-weight:500;transition:box-shadow var(--speed)}
.ht-pager a:hover{box-shadow:var(--e2)}
.ht-theme{padding:7px 10px;margin-left:6px;border-radius:9px;background:var(--card);color:var(--muted);border:1px solid var(--line);box-shadow:none;font-size:var(--fs-md);line-height:1}
.ht-theme:hover{color:var(--ink);border-color:var(--line-strong);box-shadow:var(--e1)}
/* The hub cards on /categories and the drop rows on /price-drops. */
.ht-hub{display:grid;grid-template-columns:repeat(auto-fill,minmax(210px,1fr));gap:16px;list-style:none;padding:0;margin:0}
.ht-hub a{display:flex;flex-direction:column;gap:5px;padding:20px;border:1px solid var(--line);border-radius:var(--r);background:var(--card);box-shadow:var(--e1),var(--surface-hi);text-decoration:none;font-weight:650;letter-spacing:-.01em;transition:transform var(--speed),box-shadow var(--speed)}
.ht-hub a:hover{transform:translateY(-2px);box-shadow:var(--e2),var(--surface-hi);color:var(--accent-ink)}
.ht-hub span{color:var(--muted);font-size:var(--fs-sm);font-weight:400}
.ht-drop{color:var(--accent-ink);background:var(--accent-wash);border-radius:7px;padding:3px 8px;font-size:var(--fs-xs);font-weight:650;display:inline-block;font-variant-numeric:tabular-nums}
/* The same badge on a card needs the gap a row does not. */
.ht-card .ht-drop{margin-top:8px;align-self:flex-start}
.ht-was{color:var(--muted);text-decoration:line-through;font-size:var(--fs-md);font-weight:400;margin-left:8px}
/*
 * MOBILE BOTTOM NAVIGATION.
 *
 * Shown only where the top nav stops being comfortably reachable. It is a
 * second rendering of the SAME destinations, not a different set, so a
 * visitor who learns one learns the other.
 */
/* The price chart. No script: stroke and fill are the whole rendering. */
.ht-chart{margin:0 0 10px;padding:16px 10px 10px;background:var(--card);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--e1),var(--surface-hi)}
.ht-chart svg{display:block;width:100%;height:160px}
.ht-chart-fill{fill:var(--accent-wash)}
.ht-chart-line{fill:none;stroke:var(--accent);stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round;vector-effect:non-scaling-stroke}
.ht-chart-dot{fill:var(--accent);stroke:var(--card);stroke-width:2}
.ht-chart figcaption{margin-top:12px;font-size:var(--fs-sm);line-height:1.5}
.ht-figures summary{cursor:pointer;color:var(--muted);font-size:var(--fs-md);padding:6px 0;font-weight:500}
.ht-figures summary:hover{color:var(--ink)}
/* The merchant offer, as a card rather than a row. */
.ht-guides{margin:28px 0}
.ht-guides ul{margin:10px 0 6px;padding-left:20px}
.ht-guides li{margin-bottom:6px}
.ht-offer{display:flex;flex-wrap:wrap;align-items:center;gap:14px 22px;padding:20px;margin-bottom:12px;background:var(--card);border:1px solid var(--line);border-radius:var(--r);box-shadow:var(--e1),var(--surface-hi)}
.ht-offer-main{flex:1 1 220px;min-width:0}
.ht-offer-seller{font-weight:650;letter-spacing:-.01em;font-size:var(--fs-lg)}
.ht-offer-price{font-size:var(--fs-3xl);font-weight:680;letter-spacing:-.02em;font-variant-numeric:tabular-nums;line-height:1.15}
.ht-offer-cta{display:inline-block;padding:13px 22px;border-radius:11px;background:var(--btn-primary-bg);color:#06281c;font-weight:680;text-decoration:none;box-shadow:var(--e1);white-space:nowrap;transition:box-shadow var(--speed),transform var(--speed)}
.ht-offer-cta:hover{box-shadow:var(--e2);color:#06281c}
.ht-offer-cta:active{transform:translateY(1px)}
.ht-badge{display:inline-block;padding:3px 9px;border-radius:7px;font-size:var(--fs-xs);font-weight:650;background:var(--accent-wash);color:var(--accent-ink)}
.ht-badge-cond{background:var(--amber-wash);color:var(--amber-ink)}
.ht-badge-out{background:var(--amber-wash);color:var(--amber-ink)}
/* A reduction WE recorded is the only one that gets the accent. A
   merchant's claim stays in muted body text, because colour is emphasis
   and emphasis on someone else's claim reads as agreement. */
.ht-basis-ours{color:var(--accent-ink)}
.ht-also{margin-top:22px}
.ht-also-list{display:flex;flex-wrap:wrap;gap:8px;list-style:none;padding:0;margin:12px 0 0}
.ht-also-list a{display:inline-block;padding:7px 13px;border:1px solid var(--line);
border-radius:999px;text-decoration:none;color:var(--ink);background:var(--card);font-size:14px}
.ht-also-list a:hover{border-color:var(--accent);color:var(--accent-ink)}
.ht-bottom{display:none}
/*
 * CARD ALIGNMENT. Every card is the same shape whatever is in it: a square
 * photograph, a title that stops at two lines, then the meta and the price,
 * pushed to the bottom by one spacer. Without that the grid steps up and
 * down with the length of a product name, which is the single thing that
 * makes a catalogue look unfinished.
 */
.ht-card{height:100%}
.ht-card>a:not(.ht-shot){font-size:var(--fs-ms);min-height:2.7em;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.ht-shot{aspect-ratio:1/1}
.ht-shot img{width:100%;height:100%;object-fit:contain;padding:8%}
.ht-card .ht-drop{align-self:start}
@media (prefers-reduced-motion:reduce){*{transition:none!important;animation:none!important}.ht-card:hover{transform:none}.ht-hub a:hover{transform:none}.ht-tile:hover{transform:none}.ht-cat:hover{transform:none}.ht-cats,.ht-drop-rest .ht-grid{scroll-behavior:auto}}
@media (max-width:980px){
.ht-stage{grid-template-columns:1fr;gap:26px;padding:22px 0 18px}
.ht-stage-strip{gap:10px}
.ht-cats{grid-template-columns:repeat(3,minmax(0,1fr))}
.ht-drop-feature{grid-template-columns:1fr}
}
@media (max-width:760px){
.ht-head-media{grid-template-columns:1fr;gap:4px}
.ht-hero{max-width:420px;margin-inline:auto}
.ht-top{position:static}
.ht-nav a{padding:6px 9px;font-size:var(--fs-sm)}
.ht-nav a[data-bar]{display:none}
/*
 * A PHONE IS NOT A NARROW DESKTOP. The hero keeps one wide product instead
 * of three cramped ones, and the category grid becomes a row you swipe —
 * eight tiles stacked would be eight screens of scrolling before the first
 * price.
 */
/*
 * THE ORDER CHANGES, NOT THE MARKUP.
 *
 * Stacked as written, a phone showed a kicker, a headline, three lines of
 * lede, a search box, three assurances and a statistics ribbon before the
 * first product — the whole of the first screen, on a shopping site. Making
 * the left column display:contents hands its children to the hero's own flex
 * box, and then order puts the lead product directly under the search, with
 * the assurances and the counts after it. The reading order of the document
 * is unchanged for anything that ignores CSS.
 */
/*
 * align-items:stretch, because the desktop rule centres the two columns and
 * in a column flex box that centres every child horizontally — which is how
 * the headline ended up centred on a phone and the lede beside it did not.
 */
.ht-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
/* THE SIDEBAR BECOMES A DRAWER. One column, and <details> does the opening —
 * no script, so it works with the nonce-CSP and is keyboard-operable because
 * the browser implements it rather than because we remembered the aria. */
.ht-stage{display:flex;flex-direction:column;align-items:stretch}
.ht-stage-say{display:contents}
/* The button fits beside the field at 390px once the field stops asking for 240. */
.ht-search-big input[type=search]{flex-basis:150px}
.ht-kicker{order:1;margin-bottom:8px}
.ht-stage h1{order:2;font-size:clamp(1.85rem,7.4vw,2.35rem);margin-bottom:10px}
.ht-stage .ht-lede{order:3;font-size:var(--fs-md);margin-bottom:14px}
.ht-search-big{order:4;margin-bottom:16px;max-width:none}
.ht-stage-show{order:5;margin-bottom:16px}
.ht-assure{order:6;grid-template-columns:1fr;gap:7px;font-size:var(--fs-xs)}
.ht-stats{order:7}
.ht-tile-lead .ht-tile-shot{aspect-ratio:16/10}
.ht-cats{display:flex;gap:12px;overflow-x:auto;scroll-snap-type:x mandatory;-webkit-overflow-scrolling:touch;padding-bottom:6px;scrollbar-width:none}
.ht-cats::-webkit-scrollbar{display:none}
.ht-cats li{flex:0 0 46%;scroll-snap-align:start}
.ht-sec{margin-top:34px}
.ht-sec-head{margin-bottom:14px;align-items:center}
.ht-sec-head h2{font-size:var(--fs-xl)}
.ht-stats{font-size:var(--fs-xs);padding:11px 14px;gap:4px 16px}
/*
 * The bar is lighter than it was: translucent over the page, hairline rule,
 * and it keeps clear of the home indicator. The targets stay 44px so it is
 * unobtrusive without being hard to hit.
 */
.ht-bottom{display:flex;position:fixed;left:0;right:0;bottom:0;z-index:30;background:color-mix(in srgb,var(--card) 88%,transparent);backdrop-filter:saturate(1.6) blur(14px);-webkit-backdrop-filter:saturate(1.6) blur(14px);border-top:1px solid var(--line);padding:4px 6px calc(env(safe-area-inset-bottom) + 4px)}
.ht-bottom a{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;min-height:44px;padding:5px 2px;text-decoration:none;color:var(--muted);font-size:var(--fs-2xs);font-weight:600;letter-spacing:.01em;border-radius:11px}
.ht-bottom a[aria-current=page]{color:var(--accent-ink);background:var(--accent-wash)}
.ht-bottom b{font-size:var(--fs-ms);font-weight:400;line-height:1}
.ht-main{padding-bottom:84px}
}
@media (max-width:420px){h1{font-size:var(--fs-3xl)}.ht-main{padding:20px 16px 90px}.ht-grid{gap:12px}.ht-card{padding:12px}.ht-shot{margin:-12px -12px 10px}.ht-cats li{flex:0 0 58%}.ht-price{font-size:var(--fs-lg)}}
`;

/*
 * The FAILURE page. Deliberately not headed "Nothing is published yet",
 * which is what it said until this was noticed: a broken read would have
 * reassured the visitor that the shop was merely empty. Zero products and a
 * catalogue we cannot read are different facts and must not read the same.
 */
function unavailableState(message: string): string {
  return `<h1>Products</h1><div class="ht-empty"><strong>The catalogue could not be read.</strong>${escapeHtml(
    message,
  )}</div>`;
}

/**
 * The empty catalogue, said plainly.
 *
 * This is the state the production database is actually in, and the wording
 * matters: it says no merchant is authorised YET, because the alternative —
 * a spinner, a "coming soon", or a grid of placeholder cards — would imply a
 * catalogue exists and is merely slow.
 */
function renderEmptyCatalogue(): string {
  return `<div class="ht-empty">
  <strong>No products are published yet.</strong>
  HonestTotal only lists a product once a merchant has authorised us to, and only
  with prices that merchant has actually published. No merchant authorisation is
  in place today, so this catalogue is empty rather than filled with estimates.
  <p style="margin:14px 0 0">The automation that imports, classifies and publishes a
  merchant feed is built and running; it has nothing authorised to publish.</p>
</div>`;
}

/**
 * The product grid, in one place.
 *
 * Extracted so the category pages show the same card as the listing rather
 * than a second version of it that drifts — the price rule in particular
 * ("a from-price only where a delivered total is known") must not have two
 * implementations.
 */
/**
 * WHAT A CARD IS ALLOWED TO SAY ABOUT PRICE.
 *
 * Three states, and they are not interchangeable:
 *
 *   a delivered total is known  → show it, and say that is what it is;
 *   only an item price is known → show THAT, say it is an item price, and keep
 *                                 saying shipping was never stated;
 *   no merchant published either → say so, and show no figure.
 *
 * The middle state is every product on the live site, and the cards used to
 * render it as "Shipping not stated" and nothing else — no price at all, on a
 * listing whose own lede promises "every price here is one a merchant has
 * published". The product page had the figure the whole time. Showing it is
 * not a softening of the delivered-cost rule: the item price is labelled as an
 * item price, the unknown shipping is still stated in the same breath, and no
 * total is claimed, implied, or left to the reader to assume is zero.
 *
 * WHAT MUST NEVER HAPPEN HERE: an item price printed bare, where a delivered
 * total belongs. That is the half-truth every competitor publishes and the
 * reason this site exists.
 */
function cardPrice(item: PublishedProduct): string {
  if (item.fromPrice !== null) {
    return `${money(item.fromPrice)}<span class="ht-pricenote">delivered total</span>`;
  }
  if (item.fromItemPrice === null) {
    /*
     * No offer of an approved merchant carries a price — or the offers are in
     * currencies with no authorised rate between them, so there is no lowest
     * one. Either way there is no published figure to show, and "shipping not
     * stated" would be answering a question nobody got to ask.
     */
    return '<span class="ht-unknown">No price published</span>';
  }
  /*
   * THE CONDITION IS PART OF THE LABEL, not an afterthought beside it.
   * "Lowest item price" for a product whose cheapest offer is a used unit
   * describes a different purchase from the one the title names, and the
   * note is the only place on a card with room to say which.
   */
  const condition =
    item.fromItemCondition === null || item.fromItemCondition === 'new'
      ? ''
      : `, ${item.fromItemCondition}`;
  return (
    `${money(item.fromItemPrice)}` +
    `<span class="ht-pricenote">${
      item.offerCount > 1 ? 'lowest item price' : 'item price'
    }${condition}</span>` +
    // The wording the rest of the site uses for this, unchanged.
    `<span class="ht-unknown">Shipping not stated</span>`
  );
}

/*
 * THE HOSTS A PRODUCT PHOTOGRAPH MAY COME FROM.
 *
 * A SECOND LOCK, not the first one. `licensedImages()` in read.ts already
 * refuses any image whose merchant has no `eligible` permission row, and that
 * is the lock that matters. This list exists because the CSP needs concrete
 * hostnames and a policy of `https:` would allow every host on the internet
 * to place a picture on this page.
 *
 * It is a CONSTANT and not derived from the data, so the policy a reader sees
 * in `documentHeaders` and the hosts this file will emit are the same list,
 * checked by `worker-security.test.mjs`. A merchant whose images live
 * somewhere else gets no image until this line is edited — which is the right
 * way round, because the alternative is a feed choosing what the browser may
 * load.
 */
export const IMAGE_HOSTS: readonly string[] = ['cdn.shopify.com'];

/**
 * The <img>, or nothing at all.
 *
 * THERE IS NO PLACEHOLDER AND THERE IS NO BROKEN FRAME. A card with no image
 * area is a deliberate layout; a card with an empty one is a layout that has
 * failed to load, and ten of those in a grid read as a broken page rather
 * than as a principled refusal to use somebody else's photography.
 *
 * `alt` is EMPTY on purpose. The product's name is the very next thing in the
 * card and in the heading on the detail page, so a screen reader that also
 * read the title out of the alt attribute would say the same name twice. An
 * image whose only information is already adjacent is decorative to a
 * listener even when it is the point of the card to a viewer.
 *
 * `referrerpolicy="no-referrer"` because the merchant's CDN has no business
 * learning which of our pages a visitor is reading.
 */
/*
 * Kept in step with SIZES in worker/image.ts by a test: a width this file
 * emits and that file refuses is a 404 where a photograph should be.
 */
const IMAGE_VARIANTS: readonly number[] = [240, 480, 960];

/*
 * WHAT EACH PHOTOGRAPH IS ACTUALLY DISPLAYED AT, measured against the rules
 * in STYLE rather than guessed, because a `sizes` that is wrong is worse than
 * no `sizes` at all: the browser believes it.
 *
 * The proxy renders three widths — 240, 480 and 960 — so these values decide
 * which one a device asks for. Every one is rounded UP from the measured box,
 * never down: an over-request costs bytes, an under-request costs a blurred
 * product photograph, and this is a shopping site.
 *
 * Before this existed every <img> named a single width and every device got
 * it. The product page was the expensive one: the hero asked for 960 and is
 * displayed in a 340px column (`.ht-head-media` is
 * `minmax(0,340px) minmax(0,1fr)`, the figure takes 14px of padding each
 * side), so an ordinary desktop downloaded roughly three times the pixels it
 * could draw — on the image that decides that page's Largest Contentful
 * Paint.
 */
/*
 * A CANDIDATE LIST IS CAPPED PER SURFACE, and that cap is the part that keeps
 * this change from backfiring.
 *
 * `srcset` hands the choice to the browser, which multiplies the CSS box by
 * the device pixel ratio and takes the smallest candidate at least that
 * large. Offer all three widths on a listing card and a 3x phone computes
 * 47vw of 414px = 194px, times three = 583, and downloads the 960 — for a
 * tile under two centimetres wide. The markup it replaced asked for a flat
 * 480, so "responsive" would have made that device's listing page heavier,
 * not lighter.
 *
 * So each surface offers at most about twice its largest drawn box. Bytes are
 * not what the free tier meters — Cloudflare does not charge for them, and
 * the request count is unchanged because a browser still fetches one image
 * per slot — but they are what a phone on a slow connection pays in Largest
 * Contentful Paint.
 */
const SIZES = {
  /*
   * `.ht-grid` is `repeat(auto-fill,minmax(248px,1fr))` with a 16px gap in a
   * 1080px content box, which is three columns beside the filter sidebar and
   * four without it: about 258px either way. Under 760px the grid is forced
   * to two columns, so roughly half the viewport less the padding and gap.
   */
  card: { sizes: '(max-width:760px) 47vw, (max-width:1000px) 32vw, 270px', widths: [240, 480] },
  /*
   * `.ht-hero` is the 340px column less 14px of padding on each side. Under
   * 760px it goes full width capped at 420px, again less its padding.
   */
  /*
   * No 240 candidate: the smallest box this is ever drawn in is 90vw of a
   * 320px phone, which is 288 CSS pixels, so a 240 would never be chosen
   * and listing it would only widen the attribute.
   *
   * THE DESKTOP HERO WAS THE PHONE HERO. Until 2027-01-01 the image column
   * was a flat 340px at every width above 760, so a product photograph on a
   * 1440px screen was drawn at 312 CSS pixels — the same size it gets on a
   * phone, on the one page whose entire job is to show the thing being
   * bought. The column now grows at 1100 and 1400, and these numbers follow
   * it: 400 and 480 less the 14px of padding on each side.
   *
   * IT STOPS AT 480 ON PURPOSE. 480 CSS pixels at 2x is 960, which is the
   * largest variant the proxy allows. Going wider would either upscale a 960
   * or need a fourth entry in an allowlist whose own comment explains why it
   * is short — a bigger picture is not worth an open resizing surface.
   */
  hero: {
    sizes:
      '(max-width:760px) min(392px,90vw), (max-width:1100px) 312px, (max-width:1400px) 372px, 452px',
    widths: [480, 960],
  },
  /*
   * `.ht-tile-lead` is the wider half of the two-column `.ht-stage`
   * (`minmax(0,1fr) minmax(0,1.05fr)`), and the tile takes 9% padding. The
   * stage collapses to one column at 980px.
   */
  stageLead: {
    sizes: '(max-width:760px) 92vw, (max-width:980px) 90vw, 46vw',
    widths: [240, 480, 960],
  },
  /* Three `.ht-thumb` across `.ht-stage-strip`, inside that same column. */
  stageThumb: { sizes: '(max-width:760px) 29vw, (max-width:980px) 30vw, 15vw', widths: [240, 480] },
  /*
   * `.ht-cats` is four tiles across, three under 980px, and under 760px it
   * becomes a horizontal scroller whose items are `flex:0 0 46%`.
   */
  categoryTile: {
    sizes: '(max-width:760px) 46vw, (max-width:980px) 31vw, 23vw',
    widths: [240, 480],
  },
} as const;

/** The widths this surface offers, as a srcset candidate list. */
function srcsetFor(slug: string, widths: readonly number[]): string {
  const path = `/img/${encodeURIComponent(slug)}`;
  /*
   * Filtered against IMAGE_VARIANTS, not merely interpolated. The proxy
   * refuses any other width — measured: 160, 320, 640 and 1280 all 404 — so
   * a candidate it will not render is a broken image the browser may well
   * choose, and the one that chooses it is the high-density device we were
   * trying to serve.
   */
  return widths
    .filter((width) => IMAGE_VARIANTS.includes(width))
    .map((width) => `${path}?w=${width} ${width}w`)
    .join(', ');
}

function productImage(
  url: string | null,
  slug: string,
  sizePx: number,
  /**
   * EAGER IS FOR THE LARGEST THING ON THE FIRST SCREEN, and nothing else.
   *
   * `loading="lazy"` on the hero's own photograph delays the very image that
   * decides the page's Largest Contentful Paint, which is the opposite of
   * what lazy loading is for. One image is marked eager and given fetch
   * priority; every other image on the page stays lazy, because each proxied
   * image is a Worker request against an account-wide 100,000 a day.
   */
  eager = false,
  /**
   * The box this photograph is drawn in, as a CSS `sizes` list. Defaults to
   * the single width the caller asked for, which is what every call site did
   * before `SIZES` existed and is still right for a fixed-size tile.
   */
  surface: { sizes: string; widths: readonly number[] } = {
    sizes: `${sizePx}px`,
    widths: IMAGE_VARIANTS,
  },
  /**
   * ALT IS EMPTY BY DEFAULT, and that is the correct default here rather
   * than a gap.
   *
   * Nearly every photograph on this site sits inside a link that already
   * carries the product's name — as its own text, as an `aria-label`, or
   * beside an `aria-hidden` media link. Giving those an alt repeats the
   * title to a screen reader for no added meaning, which is the failure
   * mode alt text is usually blamed for.
   *
   * The product page's hero is the exception and passes one: it is the
   * single large representation of the thing being sold, and a reader who
   * cannot see it should be told what it is and where it came from.
   */
  alt = '',
): string {
  if (url === null || url === '') return '';
  /*
   * The merchant's URL is checked HERE TOO, even though the proxy checks it
   * again before fetching. Not belt and braces for its own sake: this is
   * what decides whether an <img> is emitted at all, so a product whose
   * image lives somewhere unexpected renders with no media box rather than
   * with a box pointing at a route that will 404.
   */
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'https:') return '';
    if (!IMAGE_HOSTS.includes(parsed.hostname)) return '';
  } catch {
    return '';
  }
  /*
   * SRC IS OUR OWN ORIGIN. The merchant's address never reaches the browser
   * — see worker/image.ts for why. `loading="lazy"` is not decoration
   * either: an image below the fold is never requested, and every proxied
   * image is one Worker request against an account-wide 100,000 a day.
   */
  /*
   * THE WIDTH IS ASKED FOR, not accepted. The merchant's CDN renders a
   * smaller copy when the address says so — 27,976 bytes at width=400 against
   * 313,853 at full size, measured on a real catalogue image — and a card
   * tile is about 200 CSS pixels. Without this a listing of 48 cards shipped
   * roughly fifteen megabytes of photographs to fill tiles a thumbnail would
   * have filled.
   *
   * The value is one of the proxy's three allowed sizes, chosen as the
   * smallest that is at least as large as the box it has to fill, so a
   * high-density screen still has pixels to use.
   */
  const variant = IMAGE_VARIANTS.find((size) => size >= sizePx) ?? IMAGE_VARIANTS.at(-1);
  /*
   * `src` is kept beside `srcset`, not replaced by it. A browser that
   * understands srcset ignores src entirely; one that does not — and the
   * social and preview crawlers that read this markup are the real
   * population here — still gets a usable photograph instead of a broken
   * image box.
   */
  return (
    `<img src="/img/${encodeURIComponent(slug)}?w=${variant}" ` +
    `srcset="${srcsetFor(slug, surface.widths)}" sizes="${surface.sizes}" ` +
    `alt="${escapeHtml(alt)}"` +
    `${eager ? ' loading="eager" fetchpriority="high"' : ' loading="lazy"'} decoding="async" ` +
    `width="${sizePx}" height="${sizePx}">`
  );
}

/**
 * The verified drops, keyed by slug, for marking the cards on one page.
 *
 * Capped, because this is decoration on a listing and not the listing: if a
 * product's drop is past the cap it simply shows no badge, which is a missing
 * ornament rather than a wrong statement. The /price-drops page is where the
 * full set is answered for.
 */
async function verifiedDrops(
  catalogue: PublicCatalogue,
  generation: string | number | null,
): Promise<VerifiedDrops> {
  try {
    /*
     * CACHED HERE RATHER THAN AT THE CALL SITES, because the call sites
     * forgot. Every other read on the home page was generation-scoped and
     * these were not, which is how the single most expensive statement in
     * the database came to run uncached on the two busiest pages while
     * /price-drops — the page almost nobody opens — was the only one that
     * cached it.
     *
     * MEASURED, 2026-12-31: priceDrops() reads 7,344 rows a call against
     * tables holding 876 + 257 + 231 rows, and across a rolling day it was
     * 1,005,752 rows over 137 calls — 63% of every row this database read.
     * The home page accounted for two of those calls per cold render, this
     * one and priceDrops(8) below it.
     *
     * Putting the cache INSIDE the function rather than around it is the
     * actual fix. A third caller cannot now forget, which is exactly what
     * the second one did.
     */
    return await generationScopedMap('verifiedDrops', generation, async () => {
      const map = new Map<
        string,
        { previousMinor: number; currentMinor: number; currency: string }
      >();
      for (const drop of await catalogue.priceDrops(250)) {
        map.set(drop.slug, {
          previousMinor: drop.previousMinor,
          currentMinor: drop.currentMinor,
          currency: drop.currency,
        });
      }
      return map;
    });
  } catch {
    /*
     * A BADGE IS NOT WORTH A PAGE. The listing above it is already read and
     * correct; failing the whole response because an ornament could not be
     * computed would turn a cosmetic query into an outage. The cards render
     * with no badges, which is what they did before this existed.
     */
    return NO_DROPS;
  }
}

/**
 * A VERIFIED PRICE DROP, by slug.
 *
 * Built from `priceDrops()`, which is the one thing on this site that may
 * call a reduction ours: this pipeline observed a price for a live offer and
 * observed a lower one later, and both observations are rows in
 * `catalog_offer_price_history`.
 *
 * NOTHING ELSE EARNS THE BADGE. A merchant's own `list_price` above its sale
 * price is a CLAIM — `priceBasis` labels it "the merchant states X; we have
 * not recorded that price being charged", and the detail page prints that
 * sentence in full. A struck-through "was $X" on a card, which is what every
 * other comparison site shows, would be publishing that claim as a fact in a
 * space too small to qualify it. So cards get a badge only for the kind we
 * watched happen, and the figure is OUR observation, not the merchant's.
 */
export type VerifiedDrops = ReadonlyMap<
  string,
  { readonly previousMinor: number; readonly currentMinor: number; readonly currency: string }
>;

const NO_DROPS: VerifiedDrops = new Map();

function dropBadge(slug: string, drops: VerifiedDrops): string {
  const drop = drops.get(slug);
  if (drop === undefined) return '';
  const from = priceText(drop.previousMinor, drop.currency);
  const to = priceText(drop.currentMinor, drop.currency);
  /* A figure we cannot format is a figure we cannot talk about. */
  if (from === null || to === null) return '';
  const off = Math.round(((drop.previousMinor - drop.currentMinor) / drop.previousMinor) * 100);
  if (!Number.isFinite(off) || off <= 0) return '';
  /*
   * THE EXISTING CLASS AND THE EXISTING WORDING, verbatim.
   *
   * `.ht-drop` and "−N% since we started watching" already existed, on
   * /price-drops. The first version of this added a second `.ht-drop` rule
   * and a second phrasing — a duplicate token definition and a near-miss of
   * the site's own sentence, in a codebase that has a whole test asserting
   * tokens do not drift. One claim should read the same wherever it appears,
   * or a visitor comparing the card with the page it links to finds two
   * different statements about one fact.
   */
  return (
    `<span class="ht-drop" title="We recorded ${escapeHtml(from)} and later ${escapeHtml(to)}">` +
    `\u2212${off}% since we started watching</span>`
  );
}

/*
 * ONE PRODUCT PER FAMILY, for the featured rows only.
 *
 * Six colours of the Select 4 Go are six published products and all six
 * belong in /products. On a home page they are one speaker shown six times,
 * which is why the brief asks for variants to be collapsed here.
 *
 * The grouping key is the `family` the classifier RESOLVED, never a guess
 * made here. Where it resolved nothing — 144 products say
 * `variant_none_stated` — the product is its own family, because "we could
 * not tell" must not quietly become "these are the same thing".
 */
function oneOfEachFamily<T extends { readonly productId: string }>(
  items: readonly T[],
  families: ReadonlyMap<string, string | null>,
  limit: number,
): readonly T[] {
  const seen = new Set<string>();
  const picked: T[] = [];
  for (const item of items) {
    const family = families.get(item.productId) ?? null;
    const key = family === null ? `product:${item.productId}` : `family:${family}`;
    if (seen.has(key)) continue;
    seen.add(key);
    picked.push(item);
    if (picked.length === limit) break;
  }
  return picked;
}

/*
 * HOW WE RANK, written from what the code does.
 *
 * The sentence this replaces said "Price and shipping normalised". Every one
 * of the 217 published products currently renders "Shipping not stated",
 * because no offer in the feed carries a delivered total — so that line
 * promised a normalisation that has never once happened. The claims below
 * were each checked against the implementation before being written:
 *
 *   itemPrice() in offer.ts returns the merchant's own published price, or
 *   the lower of list and sale. It never computes an estimate.
 *
 *   An offer carries shippingVerified and shippingCost, and read.ts
 *   documents null as "the normal case today", rendered as not stated.
 *
 *   sort.ts offers freshest, newest, relevance and title. There is no
 *   commission, payout or network rate among them, and public-sort.test.mjs
 *   asserts it.
 *
 *   read.ts gates every public row on an approved merchant, an active offer
 *   and an eligible permission — sixteen clauses of it.
 */
function rankingRules(): string {
  const rules: readonly { claim: string; detail: string }[] = [
    {
      claim: 'The price is the one the merchant published',
      detail: 'not an estimate, and not a total we assembled.',
    },
    {
      claim: 'Shipping counts towards a total only when it is known',
      detail: 'and the merchant has to have stated it.',
    },
    {
      claim: 'Where shipping is unknown, the page says so',
      detail: 'rather than showing a total that quietly leaves it out.',
    },
    {
      claim: 'Commission is not an input to ranking',
      detail: 'it is not among the things a sort can be ordered by.',
    },
    {
      claim: 'An offer we could not verify is not listed',
      detail: 'the merchant must be approved and the offer current.',
    },
  ];
  return (
    `<section class="ht-rank" aria-labelledby="ht-rank-h">` +
    `<h2 id="ht-rank-h">How we rank</h2>` +
    `<ul>${rules
      .map(
        /*
         * AN EM DASH, NOT A SPACE, between the claim and what follows it.
         *
         * `<strong>claim</strong> detail` renders as one sentence with no
         * punctuation in it, and on 2026-12-30 three of these five read as
         * run-ons on the live home page: "Commission is not an input to
         * ranking it is not among the things a sort can be ordered by."
         * (PREMIUM-4.5-AUDIT.md §4, confirmed byte by byte with od -c.)
         *
         * The dash rather than a full stop because the second half is a
         * gloss on the first, not a new statement — and rather than a comma
         * because two of the five already contain commas of their own.
         */
        (rule) =>
          `<li><strong>${escapeHtml(rule.claim)}</strong> — ${escapeHtml(rule.detail)}</li>`,
      )
      .join('')}</ul>` +
    `<p class="ht-meta"><a href="/how-we-rank">The longer version, with the rules in full</a></p>` +
    `</section>`
  );
}

function renderHome(input: {
  summary: {
    generation: number | null;
    products: number;
    categories: number;
    brands: number;
    newestVerifiedAt: string | null;
  };
  items: readonly PublishedProduct[];
  families: ReadonlyMap<string, string | null>;
  brandOverrides: ReadonlyMap<string, string | null>;
  drops: VerifiedDrops;
  dropRows: readonly DropRow[];
  dropImages: ReadonlyMap<string, string>;
  categories: readonly {
    slug: string;
    name: string;
    count: number;
    heroSlug: string | null;
    heroImage: string | null;
  }[];
}): string {
  const { summary, items, families, brandOverrides, drops, dropRows, dropImages } = input;
  const featured = oneOfEachFamily(items, families, 8);
  /*
   * THE HERO'S OWN PRODUCTS ARE NOT SHOWN TWICE. They are taken off the
   * front of the featured list rather than picked separately, so the page
   * never puts the same speaker in the hero and again three rows down.
   */
  const stage = featured.filter((item) => productImage(item.imageUrl, item.slug, 960) !== '');
  /* A lead plus three in the strip: the strip is a three-column grid. */
  const heroItems = stage.slice(0, 4);
  const heroSlugs = new Set(heroItems.map((item) => item.slug));
  const rest = featured.filter((item) => !heroSlugs.has(item.slug));
  /*
   * THE COUNTS ARE THE DATABASE'S, rendered into the HTML.
   *
   * The exported page fetched them with a script, so a crawler — which is
   * most of what reads a home page — got a waiting message where a number
   * belongs, on a site with 217 published products.
   *
   * This explanation lives here and not beside the `.ht-stats` rule, because
   * the stylesheet is inlined into every page this Worker renders: a sentence
   * in a CSS comment is a sentence in the HTML. Two tests have already caught
   * that — one looked for a class name and found it in the stylesheet rather
   * than the markup, and one bans filler vocabulary on an empty catalogue and
   * found the word in a comment explaining its absence.
   */
  const verified =
    summary.newestVerifiedAt === null
      ? 'not yet verified'
      : `checked ${when(summary.newestVerifiedAt)}`;

  return `
<section class="ht-stage">
  <div class="ht-stage-say">
    <p class="ht-kicker">Referral only — we never take your payment</p>
    <h1>Save first.<br>We earn later.</h1>
    <p class="ht-lede">Every price here is one a merchant published. Where a merchant has not
    stated shipping, we say so instead of guessing a total.</p>
    <form class="ht-search ht-search-big" method="get" action="/products" role="search">
      <input type="search" name="q" placeholder="Search ${summary.products} products"
        aria-label="Search products" autocomplete="off">
      <button type="submit">Search</button>
    </form>
    <ul class="ht-assure">
      <li>Published prices, never an estimate</li>
      <li>Shipping stated, or marked unknown</li>
      <li>Commission never moves a product up</li>
    </ul>
    <p class="ht-stats"><span><strong>${summary.products}</strong> products</span><span><strong>${summary.categories}</strong> categories</span><span><strong>${summary.brands}</strong> merchant${summary.brands === 1 ? '' : 's'}</span><span>${escapeHtml(verified)}</span></p>
  </div>
  ${heroStage(heroItems, drops)}
</section>

${categoryTiles(input.categories)}

${
  dropRows.length === 0
    ? ''
    : `<section class="ht-sec" aria-labelledby="ht-drops-h">
  <div class="ht-sec-head">
    <div><h2 id="ht-drops-h">Prices we watched fall</h2>
      <p class="ht-lede">Not a merchant's claimed discount — a price we recorded, and a lower
      one we recorded later.</p></div>
    <a class="ht-more" href="/price-drops">Every verified drop</a>
  </div>
  ${dropFeature(dropRows.slice(0, 4), dropImages)}</section>`
}

<section class="ht-sec" aria-labelledby="ht-new-h">
  <div class="ht-sec-head">
    <div><h2 id="ht-new-h">Recently verified</h2></div>
    <a class="ht-more" href="/products">All ${summary.products} products</a>
  </div>
  ${renderCards(rest, brandOverrides, drops)}
</section>

${rankingRules()}
`;
}

/**
 * THE HERO'S PRODUCT COMPOSITION — one tall photograph and two beside it.
 *
 * Every tile is a real product with a real link and a real licensed
 * photograph. Nothing here is a mock-up or a stock shot: if the catalogue
 * cannot supply three licensed products the composition renders what it has,
 * and with none it renders nothing at all rather than three empty frames.
 */
function heroStage(items: readonly PublishedProduct[], drops: VerifiedDrops): string {
  if (items.length === 0) return '';
  const [lead, ...others] = items;
  const leadMedia = productImage(lead.imageUrl, lead.slug, 960, true, SIZES.stageLead);
  if (leadMedia === '') return '';
  const cut = dropBadge(lead.slug, drops);
  /*
   * ONE PRODUCT IS GIVEN THE ROOM, AND THREE ARE SHOWN BESIDE IT.
   *
   * The first composition was three equal tiles, and measuring it is what
   * settled the shape: on the two smaller ones the caption took 94 pixels
   * against 120 for the photograph, so nearly half of a product tile was
   * type and the product itself was a smudge. A full statement — figure,
   * which figure it is, and whether delivery is known — does not fit a
   * quarter-width tile, and shortening the statement to make it fit is the
   * one thing this site may not do.
   *
   * So the lead carries the whole statement under a large photograph, and
   * the other three are photographs only. A thumbnail shows no figure, so it
   * implies no total; its accessible name is the product's own title, and it
   * links to the page where the full statement is.
   */
  return `<div class="ht-stage-show">
    <a class="ht-tile ht-tile-lead" href="/products/${encodeURIComponent(lead.slug)}">
      <span class="ht-tile-shot">${leadMedia}</span>
      ${cut === '' ? '' : `<span class="ht-tile-cut">${cut}</span>`}
      <span class="ht-tile-say">
        <span class="ht-tile-name">${escapeHtml(lead.title)}</span>
        <span class="ht-tile-price">${cardPrice(lead)}</span>
      </span>
    </a>
    ${
      others.length === 0
        ? ''
        : `<ul class="ht-stage-strip">${others
            .map((item) => {
              /* Above the fold like the lead, so eager like the lead. */
              const media = productImage(item.imageUrl, item.slug, 240, true, SIZES.stageThumb);
              if (media === '') return '';
              return `<li><a class="ht-thumb" href="/products/${encodeURIComponent(item.slug)}"
                aria-label="${escapeHtml(item.title)}">${media}</a></li>`;
            })
            .join('')}</ul>`
    }
  </div>`;
}

/**
 * THE CATEGORY HUB, AS TILES RATHER THAN WORDS.
 *
 * The count on each tile is the database's own, and the photograph is one
 * product actually in that category — picked by the same query that counted
 * it, so the two can never disagree. A category with no licensed photograph
 * keeps its tile and loses only the picture: hiding it would hide products.
 */
/**
 * A CATEGORY LABEL, NOT A DATABASE VALUE.
 *
 * `catalog_category.name` is the merchant's own wording where there is one
 * and the slug where there is not, so the hub showed "headphone" and "clip
 * earbuds" beside "Home Theater Projectors". This capitalises the first
 * letter of each word and changes nothing else — it does not pluralise
 * "headphone", because the catalogue says headphone and inventing an "s"
 * would be this function deciding what the merchant meant.
 */
/*
 * TERMS WHOSE CAPITALISATION CARRIES MEANING, and must survive title-casing.
 *
 * Without this list "PoE Cameras" becomes "Poe Cameras", "RoboVac" becomes
 * "Robovac" and "TTshop" becomes "Ttshop" — a normaliser that tidies the
 * casing of nine categories by corrupting the five that were already right.
 *
 * Consulted ONLY for a word that arrives entirely lower case — anything
 * already carrying a capital is left alone before this map is reached. In
 * practice that means slugs: a category with no stored name arrives as
 * "poe-cameras", and without this it would be drawn as "Poe Cameras".
 *
 * Every entry is a term that appears in the live catalogue or in a
 * merchant's own naming. This is not a general dictionary and should not
 * become one.
 */
const EXACT_CASE: readonly string[] = [
  'PoE',
  'RoboVac',
  'TTshop',
  'eufy',
  'AnkerWork',
  'MACH',
  'USB',
  'USB-C',
  'HDMI',
  'ANC',
  'LED',
  'OLED',
  'SSD',
  'TV',
  'HD',
  '4K',
  'Wi-Fi',
  'NVR',
  'PTZ',
];

const EXACT_CASE_BY_LOWER = new Map(EXACT_CASE.map((term) => [term.toLowerCase(), term]));

/* Words that stay lowercase inside a title, but not at the start of one. */
const MINOR_WORDS = new Set(['a', 'an', 'and', 'for', 'in', 'of', 'on', 'or', 'the', 'to', 'with']);

/**
 * A category name as a reader should see it.
 *
 * WHY THIS EXISTS. `catalog_category.name` is whatever the merchant called
 * the category, and the live table holds both "Smart Lock" and "clip
 * earbuds" — measured 2026-12-30, 25 rows, 9 of them lowercase. The home
 * page's tiles were the ONLY surface that title-cased them. The category
 * page's own <h1>, its <title>, its breadcrumb, its JSON-LD, the hub list,
 * the filter panel, the selected-filter chips and the "also in" line on a
 * product page all printed the raw value, so the site showed "Clip Earbuds"
 * on one page and "clip earbuds" on the page that tile linked to.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO. It does not rename, merge, split or
 * hide a category, and it never touches a slug — every URL that worked
 * before this still resolves to the same page. "TTshop earbuds" is a
 * merchant's internal channel name and "Series 7" is a product line rather
 * than a category, and both are left exactly as they are: deciding they
 * should be called something else is a taxonomy judgement with commercial
 * consequences, not a formatting one, and it belongs to a human.
 *
 * The stored value is untouched. This is a display rule, applied on the way
 * out, so the merchant's original wording remains the thing in the database.
 */
function categoryLabel(name: string): string {
  /*
   * A SLUG STANDING IN FOR A MISSING NAME. `categories()` selects
   * `COALESCE(c.name, effective_category)`, so a category with no row in
   * catalog_category arrives here as its own slug and would otherwise be
   * drawn as "Video-Doorbell". Only an all-lowercase, hyphen-joined value
   * qualifies, which is what a slug is and what a human-written name is not.
   */
  const slugShaped = /^[a-z0-9]+(?:[-/][a-z0-9]+)+$/.test(name);
  /*
   * A nested slug is shown by its LEAF. `Home > poe cameras` publishes as
   * `home/poe-cameras`, and the parent is already the page you came from —
   * drawing the tile as "Home/poe cameras" states the path rather than the
   * category. The slug itself is untouched; only the label loses the stem.
   */
  const readable = slugShaped ? (name.split('/').at(-1) ?? name).replace(/-/g, ' ') : name;
  const words = readable.split(/(\s+)/).filter((part) => part !== '');

  return words
    .map((word, index) => {
      if (/^\s+$/.test(word)) return word;
      /*
       * A WORD THAT ALREADY CARRIES A CAPITAL IS LEFT ENTIRELY ALONE.
       *
       * This, rather than the list below, is what protects "PoE Cameras",
       * "RoboVac", "TTshop earbuds" and anything like "eufyCam" or
       * "iPhone" that nobody has thought to list. Someone chose that
       * spelling; a formatter has no business second-guessing it. The rule
       * also means the list only ever has to cover terms that arrive
       * ALL lower case — which is exactly the slug case below.
       */
      if (/[A-Z]/.test(word)) return word;
      const exact = EXACT_CASE_BY_LOWER.get(word.toLowerCase());
      if (exact !== undefined) return exact;
      // index counts separators too, so the first WORD is index 0 only.
      if (index > 0 && MINOR_WORDS.has(word)) return word;
      return word[0].toUpperCase() + word.slice(1);
    })
    .join('');
}

/**
 * Every live category, named for a reader.
 *
 * Funnelled through one helper rather than normalised at each call site: the
 * reason this was wrong in eleven places and right in one is that there were
 * twelve places to remember.
 */
async function categoriesForDisplay(
  catalogue: PublicCatalogue,
): Promise<readonly { slug: string; name: string; count: number }[]> {
  const rows = await catalogue.categories();
  return rows.map((row) => ({ ...row, name: categoryLabel(row.name) }));
}

function categoryTiles(
  rows: readonly {
    slug: string;
    name: string;
    count: number;
    heroSlug: string | null;
    heroImage: string | null;
  }[],
): string {
  const shown = rows.filter((row) => row.count > 0).slice(0, 8);
  if (shown.length === 0) return '';
  return `<section class="ht-sec" aria-labelledby="ht-cats-h">
    <div class="ht-sec-head">
      <div><h2 id="ht-cats-h">Shop by category</h2></div>
      <a class="ht-more" href="/categories">All ${rows.length} categories</a>
    </div>
    <ul class="ht-cats">${shown
      .map((row) => {
        const media =
          row.heroSlug === null || row.heroImage === null
            ? ''
            : productImage(row.heroImage, row.heroSlug, 480, false, SIZES.categoryTile);
        return `<li><a class="ht-cat${media === '' ? ' ht-cat-bare' : ''}"
          href="/products/category/${encodeURIComponent(row.slug)}">
          ${media === '' ? '' : `<span class="ht-cat-shot">${media}</span>`}
          <span class="ht-cat-say">
            <span class="ht-cat-name">${escapeHtml(categoryLabel(row.name))}</span>
            <span class="ht-cat-n">${row.count} product${row.count === 1 ? '' : 's'}</span>
          </span></a></li>`;
      })
      .join('')}</ul></section>`;
}

/**
 * THE DROPS SECTION — the largest fall given the room it deserves.
 *
 * The figures are the ones dropGrid already renders and they come from the
 * same rows; this only changes how much of the page each one gets. The first
 * row is the largest because priceDrops() returns them in that order.
 */
function dropFeature(rows: readonly DropRow[], images: ReadonlyMap<string, string>): string {
  if (rows.length === 0) return '';
  if (rows.length === 1) return dropGrid(rows, images);
  return `<div class="ht-drop-feature">
    <div class="ht-drop-lead">${dropGrid(rows.slice(0, 1), images)}</div>
    <div class="ht-drop-rest">${dropGrid(rows.slice(1), images)}</div>
  </div>`;
}

function renderCards(
  items: readonly PublishedProduct[],
  brands: ReadonlyMap<string, string | null> = NO_OVERRIDES,
  drops: VerifiedDrops = NO_DROPS,
): string {
  if (items.length === 0) {
    return `<div class="ht-empty"><strong>Nothing matches that.</strong>Try a different search, or <a href="/products">see everything</a>.</div>`;
  }
  return `<ul class="ht-grid">${items
    .map((item) => {
      const media = productImage(item.imageUrl, item.slug, 480, false, SIZES.card);
      return `<li class="ht-card${media === '' ? '' : ' ht-card-media'}">
          ${media === '' ? '' : `<a class="ht-shot" href="/products/${encodeURIComponent(item.slug)}" tabindex="-1" aria-hidden="true">${media}</a>`}
          <a href="/products/${encodeURIComponent(item.slug)}">${escapeHtml(item.title)}</a>
          <div class="ht-meta">${cardMeta(item, brands)}</div>
          <div class="ht-price">${cardPrice(item)}</div>
          ${dropBadge(item.slug, drops)}
          <div class="ht-meta">Verified ${when(item.dataVerifiedAt)}</div>
          ${saveButton(item)}
        </li>`;
    })
    .join('')}</ul>`;
}

/*
 * THE FAMILY-FIRST VIEW.
 *
 * /products answers "what is published" and answers it exactly: 217 rows, one
 * per published product. Five of those rows are the P20i in five colours, and
 * a shopper reading five near-identical cards is being shown the database
 * instead of the shop.
 *
 * This page answers "what can I buy". Measured on the live catalogue:
 * 29 families hold 78 of the 217 products, so this page draws 29 family cards
 * and /products keeps every one of its 217 rows, its filters, its pagination
 * and its canonical URL untouched. Nothing is hidden here and nothing is
 * merged: a product whose family is unresolved — 129 of them — simply has no
 * family card to appear on, and is found where it always was.
 *
 * Every variant is a direct link. That matters twice over: a shopper reaches
 * the colour they want in one click, and no product page loses an internal
 * link by being represented on this page by a sibling.
 */
function familyPrice(family: ProductFamily): string {
  if (family.fromItemPrice === null || family.toItemPrice === null) {
    /*
     * Either nothing in the family is priced, or the priced variants disagree
     * on a currency and there is no authorised rate to span them. Each
     * variant still states its own price below, which is true on its own —
     * this only declines to state a RANGE.
     */
    return '<span class="ht-unknown">Prices shown per option</span>';
  }
  const one = family.fromItemPrice.amountMinor === family.toItemPrice.amountMinor;
  /*
   * The currency is printed ONCE. `USD 27.99 – USD 32.99` is not wrong, only
   * clumsy, and dropping the second is safe rather than a shortcut: the range
   * exists at all only because families() established that every priced
   * variant agrees on one currency. Where they do not, there is no range here
   * to shorten.
   */
  const figure = one
    ? money(family.fromItemPrice)
    : `${money(family.fromItemPrice)} – ${(family.toItemPrice.amountMinor / 100).toFixed(2)}`;
  /*
   * THE NOTE SAYS WHAT THE RANGE COVERS, not just what it is. Where only
   * three of four options carry a price, "USD 79.99 – 99.99" over four
   * options would imply the fourth sits inside it. It may not.
   */
  const covers =
    family.pricedVariantCount === family.variantCount
      ? one
        ? 'item price, every option'
        : 'item price across every option'
      : `item price across ${family.pricedVariantCount} of ${family.variantCount} options`;
  return (
    `${figure}<span class="ht-pricenote">${covers}</span>` +
    `<span class="ht-unknown">Shipping not stated</span>`
  );
}

function renderFamilies(
  families: readonly ProductFamily[],
  summary: { readonly products: number; readonly categories: number; readonly brands: number },
  brands: ReadonlyMap<string, string | null> = NO_OVERRIDES,
): string {
  const grouped = families.reduce((total, family) => total + family.variantCount, 0);
  const ungrouped = summary.products - grouped;

  const head =
    `<h1>Product families</h1>` +
    `<p class="ht-lede">The same product in another colour is one thing to buy, not several. ` +
    `These are the families we can group with confidence.</p>`;

  /*
   * THE TWO COUNTS ARE NAMED SEPARATELY AND BOTH ARE SHOWN.
   *
   * "29 families" on a site with 217 products invites the reading that the
   * catalogue holds 29 things. It holds 217, grouped into 29 families plus
   * the rest. Printing one number without the other is the misleading half.
   */
  const stats =
    `<p class="ht-stats">` +
    `<span><strong>${families.length}</strong> famil${families.length === 1 ? 'y' : 'ies'}</span>` +
    `<span><strong>${grouped}</strong> products grouped</span>` +
    `<span><strong>${ungrouped}</strong> not grouped</span>` +
    `<span><strong>${summary.products}</strong> published in total</span>` +
    `</p>`;

  /*
   * WHY A PRODUCT IS NOT HERE, said on the page rather than left to be
   * guessed. A shopper who cannot find the P20i's siblings deserves to know
   * the catalogue declined to group them, not to conclude the site is broken.
   */
  const rest =
    ungrouped === 0
      ? ''
      : `<p class="ht-meta">${ungrouped} published product${ungrouped === 1 ? '' : 's'} ` +
        `${ungrouped === 1 ? 'is' : 'are'} not in a family — either nothing else in the ` +
        `catalogue is the same product in another finish, or the match was not certain ` +
        `enough to group. ${ungrouped === 1 ? 'It is' : 'They are'} all in ` +
        `<a href="/products">the full listing</a>, which lists every product individually.</p>`;

  if (families.length === 0) {
    return (
      head +
      stats +
      `<div class="ht-empty"><strong>No family has a second variant yet.</strong>` +
      `Every published product is listed individually in <a href="/products">the catalogue</a>.</div>`
    );
  }

  const cards = families
    .map((family) => {
      const media = productImage(family.heroImage, family.heroSlug, 480, false, SIZES.card);
      const hero = `/products/${encodeURIComponent(family.heroSlug)}`;
      /* The decision recorded for the representative variant. publishedBrand
       * falls back to the live title rule when none was recorded, exactly as
       * the listing cards do. */
      const representative = family.variants.find((v) => v.slug === family.heroSlug)!;
      const brand = publishedBrand(representative, brands);
      /*
       * "4 options", never "4 colours". The splitter resolves a variant NAME
       * and does not know whether it names a colour, a size or a bundle, and
       * a card that says "colours" over a row of capacities has invented a
       * fact about the product.
       */
      const count = `${family.variantCount} option${family.variantCount === 1 ? '' : 's'}`;
      const options = family.variants
        .map((variant: ProductFamily['variants'][number]) => {
          const label = variant.variant === null ? variant.title : variant.variant;
          const price = variant.itemPrice === null ? '' : ` <b>${money(variant.itemPrice)}</b>`;
          return (
            `<li><a href="/products/${encodeURIComponent(variant.slug)}">` +
            `${escapeHtml(label)}${price}</a></li>`
          );
        })
        .join('');
      return (
        `<li class="ht-card ht-fam${media === '' ? '' : ' ht-card-media'}">` +
        (media === ''
          ? ''
          : `<a class="ht-shot" href="${hero}" tabindex="-1" aria-hidden="true">${media}</a>`) +
        `<a href="${hero}">${escapeHtml(family.family)}</a>` +
        `<div class="ht-meta">${[brand === null ? '' : escapeHtml(brand), count]
          .filter((part) => part !== '')
          .join(' · ')}</div>` +
        `<div class="ht-price">${familyPrice(family)}</div>` +
        `<ul class="ht-variants" aria-label="Options in this family">${options}</ul>` +
        `</li>`
      );
    })
    .join('');

  return head + stats + `<ul class="ht-grid">${cards}</ul>` + rest;
}

/**
 * The family hub's own metadata.
 *
 * Indexable, and canonical to itself: it is a distinct hub with distinct
 * content, not a filtered twin of /products. Its ItemList points at the
 * representative product page of each family — URLs, not copies of prices,
 * for the same reason /products does it that way.
 */
function familiesMeta(
  families: readonly ProductFamily[],
  summary: { readonly products: number },
): PageMeta {
  const grouped = families.reduce((total, family) => total + family.variantCount, 0);
  return {
    title: 'Product families',
    description:
      families.length === 0
        ? `No product family has a second variant yet. All ${summary.products} published products are listed individually.`
        : `${families.length} product families covering ${grouped} of ${summary.products} published products, each with every colour or option priced separately.`,
    canonical: `${ORIGIN}/families`,
    structuredData:
      families.length === 0
        ? []
        : [
            jsonLd({
              '@context': 'https://schema.org',
              '@type': 'BreadcrumbList',
              itemListElement: [
                {
                  '@type': 'ListItem',
                  position: 1,
                  name: 'Product families',
                  item: `${ORIGIN}/families`,
                },
              ],
            }),
            jsonLd({
              '@context': 'https://schema.org',
              '@type': 'ItemList',
              name: 'Product families',
              numberOfItems: families.length,
              itemListOrder: 'https://schema.org/ItemListUnordered',
              itemListElement: families.map((family, index) => ({
                '@type': 'ListItem',
                position: index + 1,
                url: `${ORIGIN}/products/${family.heroSlug}`,
              })),
            }),
          ],
  };
}

/*
 * THE FILTER PANEL — ONE GET FORM, NO JAVASCRIPT.
 *
 * Three things follow from that choice rather than being bolted on:
 * the URL carries the whole state, so every filtered view is shareable and
 * bookmarkable by construction; it works under the nonce-CSP with nothing
 * added to script-src; and a <details> drawer is keyboard- and
 * screen-reader-operable because the browser implements it, not because we
 * remembered the aria.
 *
 * Offset is deliberately NOT carried. Changing a filter while sitting on
 * page 4 of the old result set lands you on page 4 of a set that may have
 * three pages, which reads as "no results" for a filter that has plenty.
 */
/**
 * Every parameter the filter panel can set.
 *
 * Read by the panel, by the chips, by "clear all", and by the indexing
 * decision in listMeta. One array, because a filter that appears in the
 * panel but not in the noindex test becomes a crawlable duplicate page
 * without anybody deciding that it should.
 */
const FILTER_PARAMS = [
  'brand',
  'category',
  'min',
  'max',
  'currency',
  'availability',
  'drops',
] as const;

function filterCount(url: URL): number {
  return FILTER_PARAMS.filter((name) => name !== 'currency').filter((name) => {
    const value = url.searchParams.get(name);
    return value !== null && value !== '' && !(name === 'drops' && value !== '1');
  }).length;
}

/** A URL with one parameter changed, and the page reset. Never offset. */
function withParam(url: URL, name: string, value: string | null): string {
  const next = new URL(url.toString());
  if (value === null || value === '') next.searchParams.delete(name);
  else next.searchParams.set(name, value);
  next.searchParams.delete('offset');
  const search = next.search;
  return escapeHtml(next.pathname + search);
}

/*
 * THE CHOSEN FILTERS, EACH WITH ITS OWN WAY OUT.
 *
 * A chip that only displays a filter is decoration; this one removes it.
 * "Clear all" keeps the search text, because a visitor who typed a word and
 * then narrowed it has not asked to lose the word.
 */
function selectedChips(url: URL, labels: ReadonlyMap<string, string>): string {
  const chips: string[] = [];
  const add = (name: string, text: string): void => {
    chips.push(
      `<a class="ht-chip ht-chip-on" href="${withParam(url, name, null)}">` +
        `${escapeHtml(text)}<span aria-hidden="true">×</span>` +
        `<span class="ht-sr">Remove this filter</span></a>`,
    );
  };
  const brand = url.searchParams.get('brand');
  if (brand) add('brand', brand);
  const category = url.searchParams.get('category');
  if (category) add('category', labels.get(category) ?? category);
  const availability = url.searchParams.get('availability');
  if (availability) add('availability', AVAILABILITY_LABELS[availability] ?? availability);
  const currency = url.searchParams.get('currency');
  const min = url.searchParams.get('min');
  const max = url.searchParams.get('max');
  if (min || max) {
    /*
     * The chip NAMES THE CURRENCY. "25 – 80" is not a price, and a range
     * chip that omits the unit is the same half-truth as an item price
     * labelled as a delivered total.
     */
    const unit = currency === null || currency === '' ? '' : `${currency.toUpperCase()} `;
    const text =
      min && max ? `${unit}${min} – ${max}` : min ? `${unit}${min} and up` : `up to ${unit}${max}`;
    chips.push(
      `<a class="ht-chip ht-chip-on" href="${escapeHtml(
        (() => {
          const next = new URL(url.toString());
          for (const name of ['min', 'max', 'currency', 'offset']) next.searchParams.delete(name);
          return next.pathname + next.search;
        })(),
      )}">${escapeHtml(text)}<span aria-hidden="true">×</span>` +
        `<span class="ht-sr">Remove the price filter</span></a>`,
    );
  }
  if (url.searchParams.get('drops') === '1') add('drops', 'Price dropped');

  if (chips.length === 0) return '';
  const cleared = new URL(url.toString());
  for (const name of [...FILTER_PARAMS, 'offset']) cleared.searchParams.delete(name);
  return (
    `<div class="ht-chips ht-chips-on" role="group" aria-label="Filters you have chosen">${chips.join('')}` +
    `<a class="ht-chip ht-chip-clear" href="${escapeHtml(cleared.pathname + cleared.search)}">Clear all</a>` +
    `</div>`
  );
}

const AVAILABILITY_LABELS: Readonly<Record<string, string>> = {
  in_stock: 'In stock',
  out_of_stock: 'Out of stock',
  unknown: 'Stock not stated',
};

/**
 * The sidebar, which is the same markup as the mobile drawer.
 *
 * A dimension with ONE value is NOT drawn. Three availability radio buttons
 * where every product answers "in stock" is a control that cannot change a
 * result — the decorative control this project already refused to ship for
 * the delivered-total sort, for the same reason. It is withheld, not
 * deleted: the count comes from the catalogue, so the moment a second state
 * exists the control returns with no deploy.
 */
function renderFilterPanel(
  facets: CatalogueFacets,
  url: URL,
  q: string,
  sort: string,
  nonce: string,
): string {
  const active = filterCount(url);
  const selectedBrand = url.searchParams.get('brand');
  const selectedCategory = url.searchParams.get('category');
  const selectedAvailability = url.searchParams.get('availability');

  const group = (title: string, body: string): string =>
    body === ''
      ? ''
      : `<fieldset class="ht-fgroup"><legend>${escapeHtml(title)}</legend>${body}</fieldset>`;

  /* Brands, with the count each choice would actually leave. */
  const brands =
    facets.brands.length < 2
      ? ''
      : facets.brands
          .map(
            (entry) =>
              `<label class="ht-fopt"><input type="radio" name="brand" value="${escapeHtml(entry.brand)}"` +
              `${entry.brand === selectedBrand ? ' checked' : ''}>` +
              `<span>${escapeHtml(entry.brand)}</span><b>${entry.count}</b></label>`,
          )
          .join('') +
        `<label class="ht-fopt"><input type="radio" name="brand" value=""${selectedBrand ? '' : ' checked'}>` +
        `<span>Any brand</span><b>${facets.total}</b></label>` +
        (facets.brandUndecided === 0
          ? ''
          : /*
             * SAID OUT LOUD RATHER THAN QUIETLY MISSING. These products have
             * no recorded brand decision, so they answer to no brand filter.
             * A visitor who filters by every brand in turn and still cannot
             * find one deserves to know why.
             */
            `<p class="ht-fnote">${facets.brandUndecided} product${
              facets.brandUndecided === 1 ? '' : 's'
            } ${facets.brandUndecided === 1 ? 'has' : 'have'} no brand recorded and ` +
            `${facets.brandUndecided === 1 ? 'is' : 'are'} found without this filter.</p>`);

  /*
   * NOT A SECOND CATEGORY CONTROL — just the one already chosen, carried.
   *
   * The band of category chips above the results is this page's category
   * filter and lists all of them with counts. A group here would have been
   * the same 25 names a second time, so what remains is a hidden input:
   * without it, applying a brand would submit the form and silently drop
   * the category the visitor had picked from the band.
   */
  const cats =
    selectedCategory === null
      ? ''
      : `<input type="hidden" name="category" value="${escapeHtml(selectedCategory)}">`;

  const stock =
    facets.availability.length < 2
      ? ''
      : facets.availability
          .map(
            (entry) =>
              `<label class="ht-fopt"><input type="radio" name="availability" value="${escapeHtml(entry.state)}"` +
              `${entry.state === selectedAvailability ? ' checked' : ''}>` +
              `<span>${escapeHtml(AVAILABILITY_LABELS[entry.state] ?? entry.state)}</span><b>${entry.count}</b></label>`,
          )
          .join('') +
        `<label class="ht-fopt"><input type="radio" name="availability" value=""${
          selectedAvailability ? '' : ' checked'
        }><span>Any</span><b>${facets.total}</b></label>`;

  /*
   * THE PRICE BOXES CARRY THEIR CURRENCY WITH THEM.
   *
   * Where the catalogue holds one currency it is a hidden input and a label,
   * because asking somebody to choose from a list of one is a question with
   * no information in it. Where it holds several it becomes a select, and
   * until one is chosen the bounds do not apply — which is what read.ts
   * enforces and what the empty state explains.
   */
  const price =
    facets.price.length === 0
      ? ''
      : (() => {
          const chosen = (
            url.searchParams.get('currency') ?? facets.price[0]!.currency
          ).toUpperCase();
          const window =
            facets.price.find((entry) => entry.currency === chosen) ?? facets.price[0]!;
          const lo = (window.minMinor / 100).toFixed(2);
          const hi = (window.maxMinor / 100).toFixed(2);
          const unit =
            facets.price.length === 1
              ? `<input type="hidden" name="currency" value="${escapeHtml(window.currency)}">` +
                `<span class="ht-funit">${escapeHtml(window.currency)}</span>`
              : `<select name="currency" aria-label="Currency">${facets.price
                  .map(
                    (entry) =>
                      `<option value="${escapeHtml(entry.currency)}"${
                        entry.currency === chosen ? ' selected' : ''
                      }>${escapeHtml(entry.currency)}</option>`,
                  )
                  .join('')}</select>`;
          return (
            `<div class="ht-fprice">${unit}` +
            `<label class="ht-sr" for="ht-min">Lowest price</label>` +
            `<input id="ht-min" type="number" name="min" inputmode="decimal" min="0" step="0.01" ` +
            `placeholder="${lo}" value="${escapeHtml(url.searchParams.get('min') ?? '')}">` +
            `<span aria-hidden="true">–</span>` +
            `<label class="ht-sr" for="ht-max">Highest price</label>` +
            `<input id="ht-max" type="number" name="max" inputmode="decimal" min="0" step="0.01" ` +
            `placeholder="${hi}" value="${escapeHtml(url.searchParams.get('max') ?? '')}">` +
            `</div>` +
            `<p class="ht-fnote">Item price, before shipping. ${escapeHtml(window.currency)} ${lo} to ${hi} across ` +
            `${window.count} product${window.count === 1 ? '' : 's'}.</p>`
          );
        })();

  const drops =
    facets.drops === 0
      ? ''
      : `<label class="ht-fopt"><input type="checkbox" name="drops" value="1"` +
        `${url.searchParams.get('drops') === '1' ? ' checked' : ''}>` +
        `<span>Price we watched fall</span><b>${facets.drops}</b></label>`;

  const body =
    cats +
    group('Brand', brands) +
    group('Price', price) +
    group('Availability', stock) +
    group('Price drops', drops);

  if (body === '') return '';

  return (
    `<form class="ht-filters" method="get" action="/products">` +
    (q === '' ? '' : `<input type="hidden" name="q" value="${escapeHtml(q)}">`) +
    `<input type="hidden" name="sort" value="${escapeHtml(sort)}">` +
    /*
     * ALWAYS `open`, and the viewport decides what that looks like.
     *
     * A closed <details> hides its body, and CSS cannot open one — there is
     * no attribute selector that writes an attribute. The first version left
     * the drawer closed and hid the summary at desktop width, which produced
     * an empty 252px column with nothing in it and nothing to click.
     *
     * Overriding the closed state from CSS was the obvious repair and is not
     * a sound one: engines hide that content by different mechanisms
     * (::details-content with content-visibility in current Chromium, a
     * slot elsewhere), so the override that works here is not the override
     * that works everywhere, and I can only test one of them.
     *
     * So the markup never depends on overriding the element at all. It is
     * open, which is correct at desktop with the summary hidden; on a phone
     * the summary shows and the body is capped and scrollable, so an open
     * panel cannot push the products off the screen — and tapping the
     * summary still closes it, because that is what <details> does.
     */
    `<details class="ht-fdrawer" open>` +
    `<summary><span>Filters</span>${active === 0 ? '' : `<b>${active}</b>`}</summary>` +
    `<div class="ht-fbody">${body}` +
    `<div class="ht-factions"><button type="submit">Show results</button></div>` +
    `</div></details>` +
    /*
     * A DEFAULT, NOT A DEPENDENCY.
     *
     * The panel is `open` in the HTML because that is the state the desktop
     * layout needs and the one a browser running no script must end up in:
     * CSS cannot open a closed <details>, so shipping it closed would leave
     * a desktop visitor an empty column with nothing to click.
     *
     * On a narrow screen open is the wrong default — it is a drawer, and a
     * drawer standing open puts a screen and a half of filters above the
     * products. This closes it there, once, before first paint. It is
     * nonce'd like the two scripts this page already carries, so script-src
     * is untouched; and with scripts off the drawer stays open, capped at
     * 430px and scrolling, which is exactly what it did before this line.
     */
    `<script nonce="${nonce}">${DRAWER_DEFAULT}</script>` +
    `</form>`
  );
}

function renderList(input: {
  summary: {
    generation: number | null;
    products: number;
    categories: number;
    brands: number;
    newestVerifiedAt: string | null;
  };
  listed: {
    items: readonly PublishedProduct[];
    total: number;
    limit: number;
    offset: number;
    generation: number | null;
  };
  categories: readonly { slug: string; name: string; count: number }[];
  brands: readonly { brand: string; count: number }[];
  /** How many live products could actually be ranked by a delivered total. */
  deliveredTotals: number;
  /** Verified price drops, for the badge on the cards that have one. */
  drops?: VerifiedDrops;
  /** Recorded brand decisions for the products on this page. */
  brandOverrides: ReadonlyMap<string, string | null>;
  /** What the sidebar may offer, counted under the current filters. */
  facets: CatalogueFacets;
  /** How many product families exist, for the view selector. */
  familyCount: number;
  url: URL;
  /** The page's CSP nonce, for the one line of script the drawer needs. */
  nonce: string;
}): string {
  const { summary, listed, categories, deliveredTotals, facets, url } = input;
  const q = url.searchParams.get('q') ?? '';
  const category = url.searchParams.get('category');
  // Resolved, not raw: the option shown as selected must be the one the rows
  // were actually ordered by, or the control lies about what it did.
  const sort = normaliseSort(url.searchParams.get('sort'), q !== '');

  if (summary.products === 0 && q === '' && category === null) {
    return `<h1>Products</h1>
      <p class="ht-lede">Every price here is one a merchant has published, with the delivered
      cost stated or honestly marked unknown.</p>
      ${renderEmptyCatalogue()}`;
  }

  const stats = `<div class="ht-stats">
    <span>products <b>${summary.products}</b></span>
    <span>categories <b>${summary.categories}</b></span>
    <span>${summary.brands === 1 ? 'merchant' : 'merchants'} <b>${summary.brands}</b></span>
    ${summary.newestVerifiedAt === null ? '' : `<span>data verified <b>${when(summary.newestVerifiedAt)}</b></span>`}
  </div>`;

  /*
   * A CATEGORY THAT HAS A PAGE IS LINKED TO ITS PAGE, NOT TO A FILTER.
   *
   * These chips used to point at `/products?category=<slug>` without
   * exception. That URL filters correctly, and as an internal link it was
   * close to worthless: the canonical address of a category is
   * `/products/category/<slug>`, that is what the sitemap submits, and a
   * query-parameter twin of an indexable page is the kind of URL a crawler
   * is entitled to ignore.
   *
   * Measured on 20 December 2026, four months after the sitemap was first
   * read: 210 product pages sat in Search Console as "Discovered - currently
   * not indexed" with `Last crawled: N/A` — Google had the addresses and had
   * never fetched one. Nothing on the site linked to a category page, and
   * the only route to products 49 onward was a five-link chain of
   * `?offset=` URLs. The category pages each list 24 products and 13
   * siblings; they were a working hub network with no door into it.
   *
   * Linking the eligible ones here puts every product three hops from the
   * home page instead of six, through addresses that are canonical.
   *
   * A category BELOW the threshold has no page to link to, so it keeps the
   * filter URL — the filter is what it has, and inventing a link to a 404
   * would be worse than a weak link.
   */
  const withPages = new Set(eligibleCategories(categories).map((entry) => entry.slug));
  /*
   * THE CATEGORY CONTROL IS THIS BAND, and there is only one of it.
   *
   * The filter sidebar first carried a Category group of its own, which put
   * two category controls on one page listing the same 25 names — the
   * sidebar one worth having only because it could combine with a brand or
   * a price, which these chips could not. So the combining moved here and
   * the duplicate went: with another filter active, a chip keeps it and
   * adds a category to it rather than starting over.
   *
   * With NO other filter active the hrefs are exactly what they were. That
   * is deliberate: those twelve links to canonical category pages are how
   * this site's hubs get crawled, and /products with nothing applied is the
   * copy of this band a crawler actually sees. A filtered listing is
   * noindex, so swapping its links for filter URLs costs no indexing.
   */
  const carry = filterCount(url) > 0;
  const chipHref = (slug: string): string => {
    if (carry) {
      const target = new URL(url.toString());
      target.searchParams.set('category', slug);
      target.searchParams.delete('offset');
      return `${target.pathname}${target.search}`;
    }
    return withPages.has(slug)
      ? `${CATEGORY_PREFIX}${slug.split('/').map(encodeURIComponent).join('/')}`
      : `/products?category=${encodeURIComponent(slug)}`;
  };
  const allHref = (): string => {
    if (!carry) return '/products';
    const target = new URL(url.toString());
    target.searchParams.delete('category');
    target.searchParams.delete('offset');
    return `${target.pathname}${target.search}`;
  };
  const chips =
    categories.length === 0
      ? ''
      : `<ul class="ht-chips"><li><a href="${escapeHtml(allHref())}"${
          category ? '' : ' aria-current="true"'
        }>All</a></li>` +
        categories
          .map((entry) => {
            return `<li><a href="${escapeHtml(chipHref(entry.slug))}"${
              category === entry.slug ? ' aria-current="true"' : ''
            }>${escapeHtml(entry.name)} (${entry.count})</a></li>`;
          })
          .join('') +
        '</ul>';

  const cards = renderCards(listed.items, input.brandOverrides, input.drops ?? NO_DROPS);

  const pageSize = listed.limit;
  const prev = listed.offset - pageSize;
  const next = listed.offset + pageSize;
  const link = (offset: number, label: string): string => {
    const target = new URL(url.toString());
    target.searchParams.set('offset', String(offset));
    return `<a href="${escapeHtml(target.pathname + target.search)}">${label}</a>`;
  };
  const pager =
    listed.total <= pageSize
      ? ''
      : `<div class="ht-pager">
          ${prev >= 0 ? link(prev, '&larr; Previous') : ''}
          <span class="ht-meta">${listed.offset + 1}–${Math.min(listed.offset + pageSize, listed.total)} of ${listed.total}</span>
          ${next < listed.total ? link(next, 'Next &rarr;') : ''}
        </div>`;

  /*
   * THE TWO WAYS TO READ THE SAME CATALOGUE, named with their own counts.
   *
   * "217" and "29" describe different things — individual products and
   * families — so each number sits with the view it belongs to rather than
   * one of them standing for the catalogue.
   */
  const viewSelector =
    input.familyCount === 0
      ? ''
      : `<div class="ht-viewsel" role="group" aria-label="How to view the catalogue">` +
        `<a href="/products" aria-current="page"><span>All products</span><b>${summary.products}</b></a>` +
        `<a href="/families"><span>Product families</span><b>${input.familyCount}</b></a>` +
        `</div>`;

  return `<h1>Products</h1>
    <p class="ht-lede">Every price here is one a merchant has published. Where a merchant has
    not stated shipping, we say so instead of guessing a total.</p>
    ${viewSelector}
    ${stats}
    <form class="ht-search" method="get" action="/products">
      <input type="search" name="q" placeholder="Search products" value="${escapeHtml(q)}" aria-label="Search products">
      ${category === null ? '' : `<input type="hidden" name="category" value="${escapeHtml(category)}">`}
      <select name="sort" aria-label="Sort">${PRODUCT_SORTS.filter(
        // Relevance with nothing typed would order by nothing, so it is not
        // offered until there is something to be relevant to.
        (option) => option.key !== 'relevance' || q !== '',
      )
        /*
         * AND NEITHER IS A SORT NOTHING CAN SATISFY.
         *
         * Every one of the 251 live offers has shipping_verified = 0, so no
         * product has a verified delivered total, so "lowest verified
         * delivered total" could not reorder a single row. It was a control
         * that looked like it ranked by price and did nothing — the exact
         * thing the comment at the top of sort.ts says this project refuses
         * to ship, still being shipped.
         *
         * It is withheld, not deleted: the moment one merchant states
         * shipping and fees, the count is non-zero and the option is back
         * without a deploy.
         */
        .filter(
          (option) =>
            option.key !== 'delivered_total_asc' ||
            deliveredTotals > 0 ||
            /*
             * ...UNLESS IT IS THE ORDER THE ROWS ARE ACTUALLY IN.
             *
             * `?sort=cheapest` is a legacy address that still normalises to
             * this key. Hiding the option outright meant such a request
             * ordered by delivered total while the menu showed no selection
             * at all — the control would have been lying about what it had
             * just done, which is the same defect as the decorative option,
             * wearing the opposite disguise. Caught by the existing test for
             * that legacy address, not by the one I wrote.
             */
            option.key === sort,
        )
        .map(
          (option) =>
            `<option value="${option.key}"${option.key === sort ? ' selected' : ''}>${escapeHtml(option.label)}</option>`,
        )
        .join('')}</select>
      <button type="submit">Search</button>
    </form>
    ${chips}
    <div class="ht-withside">
      ${renderFilterPanel(facets, url, q, sort, input.nonce)}
      <div class="ht-side-main">
        ${selectedChips(url, new Map(categories.map((entry) => [entry.slug, entry.name])))}
        <p class="ht-meta" role="status">${listed.total} result${listed.total === 1 ? '' : 's'}${
          filterCount(url) === 0 ? '' : ` of ${summary.products}`
        }</p>
        ${listed.total === 0 ? filteredEmptyState(url) : cards}
        ${pager}
      </div>
    </div>`;
}

/*
 * NOTHING MATCHED — AND WHY, AND WHAT TO DO.
 *
 * renderCards() already has an empty state, but it answers a search; this
 * answers a FILTER, where the useful thing to say is which choice to undo.
 * A dead end with no way back out is how a visitor concludes the catalogue
 * is empty when it holds 217 products.
 */
function filteredEmptyState(url: URL): string {
  const cleared = new URL(url.toString());
  for (const name of [...FILTER_PARAMS, 'offset']) cleared.searchParams.delete(name);
  const kept = url.searchParams.get('q');
  const bounds = url.searchParams.get('min') ?? url.searchParams.get('max');
  const noCurrency = bounds !== null && !url.searchParams.get('currency');
  return (
    `<div class="ht-empty" role="status">` +
    `<strong>No product matches all of those filters.</strong>` +
    (noCurrency
      ? `A price range needs a currency before it can be applied, and none was given. `
      : '') +
    `Removing one of them will bring results back` +
    (kept ? `, and your search for “${escapeHtml(kept)}” is kept` : '') +
    `. <a href="${escapeHtml(cleared.pathname + cleared.search)}">Clear the filters</a>` +
    ` or <a href="/products">start again</a>.</div>`
  );
}

/*
 * THE LINK OUT, AND WHAT IT HAS TO SAY FOR ITSELF.
 *
 * This is the first place on honesttotal.com that earns money, so it is also
 * the first place that can mislead. Three things are deliberate:
 *
 *   · `rel="sponsored nofollow noopener"` — `sponsored` is what Google asks
 *     for on a paid link and is simply true here; `noopener` because the new
 *     tab must not get a handle on this one.
 *   · the disclosure sits WITH the links, not only in a policy page. A
 *     reader deciding whether to click is the one who needs to know.
 *   · only `https` is linked. The url comes from a merchant feed, and a
 *     `javascript:` or `data:` url reaching an href would be the feed
 *     scripting our page.
 */
const AFFILIATE_DISCLOSURE = `<p class="ht-meta" style="margin-top:10px">
  <strong>How we are paid.</strong> Going to a merchant from here may earn HonestTotal a
  commission, at no extra cost to you. It does not change the price you pay, and it does not
  change what is listed or in what order — every product on this page is here because a merchant
  published it, not because of what it pays.</p>`;

/** A safe outbound link, or plain text when there is nothing safe to link. */

/**
 * One merchant's offer, as a card.
 *
 * It was a table row, and a table was the right shape for the comparison this
 * site exists to make — several sellers, one product, prices side by side. It
 * is the wrong shape for what the catalogue ACTUALLY HOLDS TODAY: one
 * authorised merchant, so one row, and a six-column table rendering a single
 * row implies a comparison that is not happening. A table also puts the one
 * thing a visitor came to do — go to the merchant — in the last column of a
 * horizontally scrolling grid on a phone.
 *
 * When a second merchant is authorised, a table comes back. That will be a
 * real comparison; this is not one, and the markup should not pretend.
 *
 * THE DELIVERED TOTAL IS UNCHANGED. It appears only where the merchant stated
 * shipping and fees, and says so plainly where it does not. Every offer in
 * production today has shipping_verified = 0, so what this card mostly renders
 * is the absence — which is the honest thing for it to render.
 */
/*
 * The Google/CJ shopping-feed availability tokens, in the words a shopper
 * uses. Only the tokens the specification defines are here; a merchant who
 * invents one keeps their own wording.
 */
const AVAILABILITY_WORDS: Readonly<Record<string, string>> = {
  in_stock: 'In stock',
  out_of_stock: 'Out of stock',
  preorder: 'Pre-order',
  backorder: 'On backorder',
};

function renderOffer(
  offer: {
    /*
     * The offer's own id, because the link now goes through `/go/<offerId>`
     * rather than straight to the merchant. It is listed FIRST because it is
     * the one field here that decides where a click lands.
     */
    readonly offerId: string;
    readonly merchantName: string | null;
    readonly merchantId: string;
    readonly itemPrice: Money | null;
    readonly deliveredTotal: Money | null;
    readonly availability: string;
    readonly condition: string;
    readonly lastSeenAt: string;
    readonly destinationUrl: string;
    readonly listPriceMinor: number | null;
  },
  observed: { minor: number; at: string } | null,
  /*
   * False sends the reader straight to the merchant, which is what this did
   * before the counter existed and what it does again whenever the flag is
   * off. True routes through `/go/` so the click can be counted.
   */
  viaRedirect = false,
): string {
  const inStock = offer.availability.toLowerCase().includes('in_stock');
  /*
   * THE FEED'S WORD, WRITTEN THE WAY A SHOPPER WRITES IT.
   *
   * All 217 live offers say `in_stock`, and until now the page printed
   * exactly that — underscore and all — in the one badge a shopper looks at
   * before deciding whether this is purchasable. A machine token on the
   * commercial surface is the kind of detail that makes a site read as a
   * database someone exported rather than a shop.
   *
   * PRESENTATION ONLY. The stored value is untouched, `inStock` above still
   * tests the raw token, and anything NOT in this map falls through to the
   * merchant's own word rather than being guessed at or hidden — an
   * availability we have no phrasing for is still an availability, and
   * showing it verbatim is more honest than showing nothing.
   */
  const spelled = AVAILABILITY_WORDS[offer.availability.toLowerCase()];
  /*
   * THE FALLBACK IS THE DEFAULT PATH, written out rather than hidden behind a
   * `??`. `price-chart.test.mjs` asserts that `escapeHtml(offer.availability)`
   * appears in this function, and it is right to: its subject is that
   * availability is the MERCHANT'S WORD and never derived from a stock count.
   * A spelling table does not change that, but a `??` would have removed the
   * literal the guard looks for, and quietly editing a guard to accommodate a
   * cosmetic change is how a deliberate decision becomes an accident.
   */
  const availabilityText =
    spelled === undefined ? escapeHtml(offer.availability) : escapeHtml(spelled);
  const url = offer.destinationUrl.trim();
  /*
   * THE LINK POINTS AT OUR OWN /go/ AND NOT AT THE MERCHANT DIRECTLY.
   *
   * The merchant URL is still what decides whether a link is offered at all —
   * the https test below is unchanged, so an offer with no usable destination
   * still renders the "no link" line rather than a button that goes nowhere.
   * What changes is only where the click lands first: `/go/<offerId>` looks
   * the destination up again at click time and counts the click, then
   * forwards. See `handleOutboundClick`.
   *
   * The consequence worth naming: the destination is resolved TWICE, once
   * here and once on the way out, and between the two the offer may have been
   * withdrawn. That is a feature — the click then meets an honest "no longer
   * listed" instead of a dead merchant page — but it does mean a button can
   * be rendered and then decline to travel.
   */
  const cta = url.toLowerCase().startsWith('https://')
    ? `<a class="ht-offer-cta" href="${viaRedirect ? `/go/${encodeURIComponent(offer.offerId)}` : escapeHtml(url)}" rel="sponsored nofollow noopener" target="_blank">Visit ${escapeHtml(
        offer.merchantName ?? offer.merchantId,
      )} &rarr;</a>`
    : `<span class="ht-meta">No link: this merchant supplied no destination for this offer.</span>`;
  return (
    `<div class="ht-offer">` +
    `<div class="ht-offer-main">` +
    `<div class="ht-offer-seller">${escapeHtml(offer.merchantName ?? offer.merchantId)}</div>` +
    `<div class="ht-meta">` +
    `<span class="ht-badge${inStock ? '' : ' ht-badge-out'}">${availabilityText}</span>` +
    conditionBadge(offer.condition) +
    ` · checked ${when(offer.lastSeenAt)}</div>` +
    `</div>` +
    `<div><div class="ht-offer-price">${money(offer.itemPrice)}</div>` +
    basisLine(offer.itemPrice, offer.listPriceMinor, observed) +
    `<div class="ht-meta">delivered total: ${money(offer.deliveredTotal)}</div></div>` +
    `<div>${cta}</div>` +
    `</div>`
  );
}

/**
 * THE CONDITION, SHOWN ONLY WHEN IT IS NOT `new`.
 *
 * Two sellers of one GTIN can be selling two different things: the barcode
 * is the same on a boxed unit and on somebody's returned one. A page that
 * printed USD 24.99 beside USD 5.99 with nothing between them would be
 * comparing those two and inviting the reader to call the gap a saving.
 *
 * `new` is not printed, and the silence is not an omission. Every offer in
 * this catalogue is new today, so a "New" chip on all 212 of them would be
 * noise on every row and would make the one row that matters harder to see,
 * not easier. The guard refuses any feed row whose condition is not one of
 * the three, so a missing badge means `new` and never "unstated".
 */
function conditionBadge(condition: string): string {
  const word = condition.trim().toLowerCase();
  if (word === '' || word === 'new') return '';
  const label = word === 'refurbished' ? 'Refurbished' : word === 'used' ? 'Used' : condition;
  return ` <span class="ht-badge ht-badge-cond">${escapeHtml(label)}</span>`;
}

/*
 * WHAT KIND OF PRICE, AND WHOSE CLAIM IT IS.
 *
 * 155 of 212 live offers carry a sale price under their list price. We
 * recorded the higher price being payable on 110 of them and never saw it
 * on the other 45, and those two facts may not look alike on the page.
 *
 * A reduction WE recorded names the price and the date, because that is a
 * finding. A reduction the merchant asserts is attributed to the merchant
 * in words — not struck through, not coloured, not shown as a saving —
 * because a strikethrough IS the claim, made in our voice.
 */
function basisLine(
  itemPrice: Money | null,
  listMinor: number | null,
  observed: { minor: number; at: string } | null,
): string {
  if (itemPrice === null) return '';
  const basis = priceBasis(listMinor, itemPrice.amountMinor, observed);
  if (basis.kind === 'unknown' || basis.kind === 'unconditional') return '';
  /*
   * A price we cannot format is a price we cannot talk about. Saying
   * nothing is correct here: the figure beside it is already shown, and an
   * unlabelled one is better than a mislabelled one.
   */
  if (basis.kind === 'recorded_reduction') {
    const from = priceText(basis.fromMinor, itemPrice.currency);
    if (from === null) return '';
    return (
      `<div class="ht-meta ht-basis-ours">we recorded ${escapeHtml(from)} on ` +
      `${when(basis.observedAt)}</div>`
    );
  }
  const claimed = priceText(basis.claimedMinor, itemPrice.currency);
  if (claimed === null) return '';
  return (
    `<div class="ht-meta">the merchant states ${escapeHtml(claimed)}; ` +
    `we have not recorded that price being charged</div>`
  );
}

/** How many related products a page shows. One row, never a wall. */
const RELATED_PRODUCTS = 6;

/**
 * What a related-products block is based on.
 *
 * The basis travels WITH the items rather than being guessed from them,
 * because the heading is a claim: "More in this category" and "More from
 * <brand>" are different statements, and a reader is entitled to know which
 * one they are reading. A caller that passes brand siblings under a category
 * heading would be stating something the data does not support.
 */
interface RelatedProducts {
  readonly basis: 'category' | 'brand' | 'merchant';
  readonly items: readonly PublishedProduct[];
  /** Set only when `basis` is 'brand', so the heading cannot name one otherwise. */
  readonly brand: string | null;
}

/*
 * Siblings are filtered by DERIVED brand after the query, because the
 * database cannot filter on a brand it does not store. The window has to be
 * wider than the number shown, and bounded, so a page costs a predictable
 * number of row reads whatever the catalogue grows to.
 */
const MERCHANT_POOL = 60;

/** How many days of price history the chart draws. */
const HISTORY_DAYS = 60;

/**
 * One day's lowest recorded price.
 *
 * WHY THE LOWEST AND WHY PER DAY. The history table holds a row per offer per
 * observation, so a product with two offers has two rows for the same moment
 * and a single line through all of them would zig-zag between sellers rather
 * than show a price moving. The lowest per day is the number this site's whole
 * premise is about — what the best recorded price was that day — and with the
 * one offer per product this catalogue currently has, it is simply the price.
 *
 * The EFFECTIVE price: sale where there is one, list otherwise. That is the
 * number a visitor would have paid and the number every other surface shows.
 * Charting list against list would draw a rise on the day a sale ended.
 */
function dailyLows(
  history: readonly {
    observedAt: string;
    listPrice: Money;
    salePrice: Money | null;
  }[],
): readonly { day: string; minor: number; currency: string }[] {
  const byDay = new Map<string, { minor: number; currency: string }>();
  for (const entry of history) {
    const effective = entry.salePrice ?? entry.listPrice;
    const day = entry.observedAt.slice(0, 10);
    if (day.length !== 10) continue;
    const seen = byDay.get(day);
    if (seen === undefined || effective.amountMinor < seen.minor) {
      byDay.set(day, { minor: effective.amountMinor, currency: effective.currency });
    }
  }
  return [...byDay.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .slice(-HISTORY_DAYS)
    .map(([day, value]) => ({ day, ...value }));
}

/**
 * The price history: a chart, and the figures it was drawn from.
 *
 * The chart is inline SVG with no script. That is not minimalism for its own
 * sake — a charting library on a product page is render-blocking weight on the
 * LCP path, and this site's CSP allows no script without the document's own
 * nonce. The figures stay, inside a <details>, because a picture of a price is
 * not a price: a reader who wants the numbers must be able to get them, and so
 * must a screen reader.
 *
 * A SINGLE OBSERVATION IS NOT A HISTORY. One point draws a dot that implies a
 * flat line nobody measured, so below two distinct days this renders the
 * figures and says plainly how little is known.
 */
function renderPriceHistory(
  history: readonly { observedAt: string; listPrice: Money; salePrice: Money | null }[],
): string {
  if (history.length === 0) return '';
  const points = dailyLows(history);
  const rows = `<table><thead><tr><th>Observed</th><th>Lowest recorded</th></tr></thead><tbody>${points
    .slice()
    .reverse()
    .map(
      (point) =>
        `<tr><td>${when(`${point.day}T00:00:00Z`)}</td><td>${money({
          amountMinor: point.minor,
          currency: point.currency,
        })}</td></tr>`,
    )
    .join('')}</tbody></table>`;

  if (points.length < 2) {
    return (
      `<h2>Price history</h2>` +
      `<p class="ht-meta">This product has been recorded on ${points.length === 1 ? 'one day' : 'no day'} so far, which is not enough to draw a trend. The figures are below.</p>` +
      rows
    );
  }

  const lows = points.map((point) => point.minor);
  const min = Math.min(...lows);
  const max = Math.max(...lows);
  const span = max - min;
  const W = 640;
  const H = 160;
  const PAD = 12;
  const x = (index: number): number =>
    PAD + (index * (W - PAD * 2)) / Math.max(1, points.length - 1);
  /*
   * A FLAT SERIES IS DRAWN FLAT, down the middle. Dividing by a zero span
   * would put every point at the top of the box and draw a price that never
   * moved as if it were at its maximum.
   */
  const y = (minor: number): number =>
    span === 0 ? H / 2 : H - PAD - ((minor - min) * (H - PAD * 2)) / span;

  const line = points.map((point, index) => `${x(index)},${y(point.minor)}`).join(' ');
  const area = `${PAD},${H - PAD} ${line} ${x(points.length - 1)},${H - PAD}`;
  const currency = points[points.length - 1].currency;
  const label =
    `Lowest recorded price from ${points[0].day} to ${points[points.length - 1].day}: ` +
    `${moneyText({ amountMinor: lows[0], currency })} to ` +
    `${moneyText({ amountMinor: lows[lows.length - 1], currency })}, low ` +
    `${moneyText({ amountMinor: min, currency })}, high ` +
    `${moneyText({ amountMinor: max, currency })}.`;

  return (
    `<h2>Price history</h2>` +
    `<figure class="ht-chart">` +
    `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${escapeHtml(label)}" preserveAspectRatio="none">` +
    `<polygon class="ht-chart-fill" points="${area}"/>` +
    `<polyline class="ht-chart-line" points="${line}"/>` +
    `<circle class="ht-chart-dot" cx="${x(points.length - 1)}" cy="${y(lows[lows.length - 1])}" r="4"/>` +
    `</svg>` +
    `<figcaption class="ht-meta">Lowest price <strong>this pipeline recorded</strong> on each day it ran, ` +
    `${points[0].day} to ${points[points.length - 1].day}. ` +
    `Not a recommended retail price and not a comparison with any other seller.</figcaption>` +
    `</figure>` +
    `<details class="ht-figures"><summary>Show the recorded figures</summary>${rows}</details>`
  );
}

function renderDetail(
  detail: ProductDetail,
  related: RelatedProducts = { basis: 'category', items: [], brand: null },
  categories: readonly { slug: string; name: string; count: number }[] = [],
  brandDecisions: ReadonlyMap<string, string | null> = NO_OVERRIDES,
  categoryDecisions: ReadonlyMap<string, string | null> = NO_OVERRIDES,
  /*
   * The highest price THIS PIPELINE recorded as payable for this product,
   * or null when it recorded none above the current price. Null is the
   * safe default: with no observation every reduction falls back to the
   * merchant's claim, attributed to the merchant.
   */
  observed: { minor: number; at: string } | null = null,
  /*
   * The same product in another colour. Empty is the NORMAL case: 128 of
   * the 212 live products state no colour at the end of their title, and
   * the rule declines to guess a family for any of them.
   */
  siblings: readonly { productId: string; slug: string; variant: string }[] = [],
  /* See `outboundRedirectEnabled`. Off by default, here as everywhere. */
  viaRedirect = false,
): string {
  const ledeBrand = publishedBrand(detail, brandDecisions);
  const relatedBrands = brandDecisions;
  /*
   * The category a correction put it in, not the shelf the merchant used: a
   * wearable bracelet arrived filed under "home-theater-projectors".
   */
  const shownCategory = publishedCategory(
    detail,
    categoryDecisions,
    categories.map((entry) => entry.slug),
  );
  /*
   * THE SAME PRODUCT IN ANOTHER COLOUR.
   *
   * 13 families hold 33 of the 212 products, and until now a visitor on
   * one colourway had no way to reach the others — the catalogue's first
   * screen is four near-identical "AeroFit 2 Pro" cards that each led
   * nowhere near the other three.
   *
   * These are links, not cards. A price beside a colour name would be
   * read as the price FOR that colour, and a sibling's price is a
   * separate offer with its own availability.
   */
  const alsoIn =
    siblings.length === 0
      ? ''
      : `<section class="ht-also"><h2>The same product in another colour</h2>` +
        `<p class="ht-meta">Each colour is sold as its own item, with its own price and ` +
        `availability. These are the ones this merchant lists.</p>` +
        `<ul class="ht-also-list">${siblings
          .map(
            (sibling) =>
              `<li><a href="/products/${encodeURIComponent(sibling.slug)}">` +
              `${escapeHtml(sibling.variant)}</a></li>`,
          )
          .join('')}</ul></section>`;

  const offers =
    detail.offers.length === 0
      ? `<div class="ht-empty"><strong>No offer is purchasable right now.</strong>Every merchant that listed this product is currently out of stock, or is no longer authorised.</div>`
      : `${detail.offers.map((offer) => renderOffer(offer, observed, viaRedirect)).join('')}
      <p class="ht-meta" style="margin-top:10px">A delivered total appears only where the merchant
      stated shipping <em>and</em> fees. Where it does not, no total is shown — an item price is not
      a checkout total.</p>
      <p class="ht-meta">${escapeHtml(CONDITIONS_UNKNOWN)}</p>
      ${AFFILIATE_DISCLOSURE}`;

  const specs =
    detail.specifications.length === 0
      ? ''
      : `<h2>Specifications</h2><table><tbody>${detail.specifications
          .map(
            (spec) =>
              `<tr><th>${escapeHtml(spec.label)}</th><td>${escapeHtml(spec.value)}</td></tr>`,
          )
          .join('')}</tbody></table>`;

  const history = renderPriceHistory(detail.priceHistory);

  /*
   * The category is a LINK when it has a page, and plain text when it does
   * not. A link to a 404 is worse than no link, and the same eligibility
   * rule decides both.
   */
  const hasPage =
    shownCategory !== null &&
    eligibleCategories(categories).some((entry) => entry.slug === shownCategory);

  /*
   * THE NAME, NOT THE SLUG.
   *
   * This printed `shownCategory` directly, so a visitor read "series-7"
   * and "ttshop-headphone" where the category hub three clicks away said
   * "Series 7" and "TTshop headphone". The slug is a URL component; it
   * was never meant to be shown to anybody, and showing it is the detail
   * page quietly looking less finished than the hub.
   *
   * It falls back to the slug when the catalogue has no name for it,
   * which is better than printing nothing — but the fallback is the
   * unusual case now, not the only case.
   */
  const categoryName =
    shownCategory === null
      ? null
      : (categories.find((entry) => entry.slug === shownCategory)?.name ?? shownCategory);
  const categoryLabel =
    shownCategory === null || categoryName === null
      ? ''
      : hasPage
        ? `<a href="${escapeHtml(
            categoryUrl(shownCategory).slice(ORIGIN.length),
          )}">${escapeHtml(categoryName)}</a>`
        : `<a href="/products?category=${encodeURIComponent(
            shownCategory,
          )}">${escapeHtml(categoryName)}</a>`;

  /*
   * THE SEPARATOR BELONGS TO THE JOIN, NOT TO THE PART.
   *
   * Each piece used to carry its own leading " · ", which works only while
   * every piece is present. The brand can now legitimately be absent — 19 of
   * 215 products state none — and the lede opened with a dangling separator:
   *   " · ttshop-headphone · Data verified …"
   * Building the parts and joining them once makes an absent part absent
   * rather than visible, whichever one it is.
   */
  const lede = [
    ledeBrand === null ? '' : escapeHtml(ledeBrand),
    categoryLabel,
    `Data verified ${when(detail.dataVerifiedAt)}`,
  ]
    .filter((part) => part !== '')
    .join(' · ');

  const alsoHere =
    related.items.length === 0
      ? ''
      : `<h2>${
          related.basis === 'category'
            ? 'More in this category'
            : related.basis === 'brand' && related.brand !== null
              ? `More from ${escapeHtml(related.brand)}`
              : 'More from this merchant'
        }</h2>${renderCards(related.items, relatedBrands)}`;

  /*
   * THE HERO, which exists only when there is something licensed to put in
   * it. The heading and the lede sit BESIDE the photograph on a wide screen
   * and above the offers on a narrow one; with no photograph the same markup
   * collapses to exactly what this page rendered before, because the grid
   * has one column and the media cell is absent rather than empty.
   */
  /*
   * THE ONE IMAGE ON THIS SITE THAT IS BOTH EAGER AND DESCRIBED.
   *
   * It was `loading="lazy"` with no priority — on the Largest Contentful
   * Paint element of the page a visitor arrives on from a search result.
   * Measured 2026-12-30 (PREMIUM-4.5-AUDIT.md §2), and the home page had
   * already had the correct treatment for weeks, so this was a seam rather
   * than an unsolved problem.
   *
   * The alt says what the thing is and who photographed it. It does NOT
   * describe the picture: we have not seen it, we may not alter it, and
   * inventing "black earbuds on a white background" would be a claim about
   * a merchant's photograph that nothing in the feed supports.
   */
  const hero = productImage(
    detail.imageUrl,
    detail.slug,
    720,
    true,
    SIZES.hero,
    `${detail.title} — photograph supplied by the merchant`,
  );

  return `<nav class="ht-meta" aria-label="Breadcrumb"><a href="/products">Products</a>${
    categoryName === null ? '' : ` › ${escapeHtml(categoryName)}`
  } › ${escapeHtml(detail.title)}</nav>
    <div class="ht-head${hero === '' ? '' : ' ht-head-media'}">
    ${hero === '' ? '' : `<figure class="ht-hero">${hero}</figure>`}
    <div class="ht-headtext">
    <h1>${escapeHtml(detail.title)}</h1>
    <p class="ht-lede">${lede}</p>
    ${saveButton(detail)}
    </div>
    </div>
    <h2>Offers</h2>
    ${offers}
    ${guideSection(shownCategory)}
    ${alsoIn}
    ${specs}
    ${history}
    ${alsoHere}`;
}

function renderMissing(slug: string): string {
  return `<h1>Not published</h1>
    <div class="ht-empty"><strong>No published product has that address.</strong>
    It may never have been published, or it may have been withdrawn.
    <p style="margin:14px 0 0"><a href="/products">See the catalogue</a></p></div>`;
  void slug;
}
