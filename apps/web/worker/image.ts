/*
 * THE PRODUCT IMAGE PROXY.
 *
 * WHY A PROXY AND NOT AN <img> POINTING AT THE MERCHANT.
 *
 * Hotlinking is less code and costs us nothing. It also means the visitor's
 * browser asks cdn.shopify.com for the picture, so Shopify learns the IP
 * address of everybody who reads a product page here. The privacy notice on
 * this site says, in those words, "no third-party embeds", and invites the
 * reader to check it against the code. Hotlinking would have made that
 * sentence false, quietly, for a feature nobody asked us to add.
 *
 * So the bytes come through us. The merchant's CDN sees one Worker and never
 * a reader, and the CSP keeps `img-src 'self'`, which is the claim a reader
 * can actually verify.
 *
 * THE SSRF POSTURE, WHICH IS THE WHOLE REASON THIS SHAPE WAS CHOSEN.
 *
 * This route does NOT take a URL. It takes a published product slug, and the
 * address it fetches is read out of D1 by `licensedImageForSlug`. A visitor
 * therefore has no way to name a destination — not an internal address, not
 * a cloud metadata endpoint, not a file:// path, not a DNS name that
 * resolves to a private range after we check it. There is no user-controlled
 * URL to validate, because there is no user-controlled URL.
 *
 * Everything below is defence in depth against a POISONED FEED rather than
 * against a visitor: an importer that wrote a hostile image_url into the
 * catalogue is the only way a bad address can reach `fetch` here.
 *
 *   · the host must be in IMAGE_HOSTS, a constant in this repository;
 *   · the scheme must be https;
 *   · redirects are NOT followed (`redirect: 'manual'`), so a 302 cannot
 *     walk out of the allowlist after the check has passed;
 *   · the response must carry an image content-type from a fixed list;
 *   · the body is capped, by content-length where it is given AND by
 *     counting bytes where it is not, because a hostile origin can simply
 *     omit the header or lie in it.
 */
import type { D1Like } from '../../../services/catalog/dist/store/d1/d1-client.js';
import { PublicCatalogue } from '../../../services/catalog/dist/public/read.js';
import { IMAGE_HOSTS } from './catalog';

export interface ImageEnv {
  readonly CATALOG?: unknown;
}

/*
 * 3 MiB. The largest image in the live feed is 412 KiB, so this is roughly
 * seven times the real worst case — big enough that no legitimate photograph
 * is refused, small enough that a hostile origin cannot use this Worker to
 * pull a large file through Cloudflare's network on our account.
 *
 * It is enforced TWICE because content-length is a claim by the origin, not a
 * fact. A response with no content-length, or with a false one, is counted as
 * it streams and cut off at the same ceiling.
 */
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;

/* What an image may be served as. A content-type outside this list is not
 * refused because it is dangerous to us — we never execute it — but because
 * a product photograph that arrives as text/html is not a product
 * photograph, and passing it on under our own origin would be serving
 * somebody else's document as ours. */
const IMAGE_TYPES: readonly string[] = [
  'image/avif',
  'image/gif',
  'image/jpeg',
  'image/png',
  'image/webp',
];

/*
 * A YEAR, IMMUTABLE — and it is safe because the URL is not the image.
 *
 * /img/<slug> is an indirection: when the merchant replaces the photograph,
 * the feed's image_url changes and the NEXT fetch through this route returns
 * the new bytes. A visitor holding a year-old copy keeps a picture of the
 * product they are looking at, which is the thing that has to stay true.
 *
 * The long browser cache is also what keeps this feature inside the free
 * tier. Every proxied image is one Worker request against an account-wide
 * 100,000 per day (Cloudflare's documented Free-plan limit, Error 1027 when
 * exceeded, reset at midnight UTC), so a page of cards costs one request per
 * image the first time a visitor sees it and zero every time after.
 */
/*
 * A DAY, NOT A YEAR, AND NOT `immutable`.
 *
 * The permission that makes these bytes publishable is a contract, and a
 * contract can be withdrawn. The HTML reacts at once — `licensedImages` gates
 * every page render, so the moment the permission row stops saying
 * `eligible`+1 no page emits an <img> again. What a year of `immutable` would
 * have kept alive is the direct `/img/<slug>` address: a copy already in a
 * reader's browser, which `immutable` tells it never to revalidate.
 *
 * A day bounds that to a day. It is the difference between "we stopped
 * publishing it" and "we stopped publishing it and some browsers kept showing
 * it until 2027".
 *
 * The cost is one conditional request per image per day per reader, which the
 * merchant's CDN answers cheaply, against a licence risk that does not expire
 * on its own.
 */
const BROWSER_CACHE = 'public, max-age=86400';

/*
 * THE SIZES THIS SITE ASKS FOR, and nothing else.
 *
 * The merchant's CDN renders a smaller copy on request — measured on a real
 * catalogue image: 313,853 bytes at full size, 27,976 at width=400, 9,124 at
 * width=200. A card tile is about 200 CSS pixels, so shipping the 2400px
 * original to fill it wastes roughly eleven times the bytes.
 *
 * AN ALLOWLIST RATHER THAN A NUMBER FROM THE QUERY STRING. An arbitrary width
 * would make this an open resizing service for anyone who can write a URL, and
 * every distinct width is a separate cache entry, so it would also be a free
 * way to evict ours. Three sizes cover the two places images appear.
 */
const SIZES: readonly number[] = [240, 480, 960];
const DEFAULT_SIZE = 480;

/**
 * Serve `/img/<slug>`, or null when the path is not an image path.
 *
 * Null rather than a 404, so the caller can go on matching its other routes:
 * returning a response here would claim this route owns every path.
 */
export async function handleProductImage(
  request: Request,
  env: ImageEnv,
): Promise<Response | null> {
  const url = new URL(request.url);
  if (!url.pathname.startsWith('/img/')) return null;

  /* A method we do not implement is 405 with Allow, not a silent 404: the
   * path exists, the verb does not. HEAD is handled by returning the full
   * response and letting the runtime drop the body. */
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', {
      status: 405,
      headers: { allow: 'GET, HEAD', 'cache-control': 'no-store' },
    });
  }

  /*
   * REFUSED RATHER THAN ROUNDED. A width outside the allowlist is answered
   * 404 instead of being quietly served at the default: rounding would let
   * any number of distinct URLs map onto one cached object, which is a way to
   * make this page look broken to a reader and a way to spend our subrequests
   * for whoever asks. A missing `w` is not an error — it is the default size,
   * so a hand-typed /img/<slug> still works.
   */
  const asked = url.searchParams.get('w');
  const width = asked === null ? DEFAULT_SIZE : Number(asked);
  if (!SIZES.includes(width)) return missing();

  const slug = decodeURIComponent(url.pathname.slice('/img/'.length)).replace(/\/+$/, '');
  if (slug === '' || slug.length > 200) return missing();
  if (env.CATALOG === undefined) return missing();

  /*
   * THE CACHE IS CHECKED BEFORE THE DATABASE.
   *
   * A hit costs one D1 read fewer and one subrequest fewer. It does NOT
   * save the Worker invocation — Cloudflare's pricing page states that
   * Workers runs before the cache and that only requests which hit a Worker
   * count, so the 100,000/day budget is spent either way. The saving is
   * latency and the merchant's bandwidth, not our quota.
   */
  /*
   * The width is part of the identity of the thing being cached. Without it
   * in the key, whichever size was fetched first would be served to every
   * other size for a day.
   */
  const cache = caches.default;
  const cacheKey = new Request(
    new URL(`/img/${encodeURIComponent(slug)}?w=${width}`, url.origin).toString(),
    { method: 'GET' },
  );
  const cached = await cache.match(cacheKey);
  if (cached !== undefined) return cached;

  /*
   * ONE INSTANCE PER REQUEST, so the live generation is read once and reused
   * instead of once per method. See the option's own comment in
   * services/catalog/src/public/read.ts for why this is not the default:
   * a long-lived caller must still see a republish or a rollback.
   */
  const catalogue = new PublicCatalogue(env.CATALOG as unknown as D1Like, {
    pinGeneration: true,
  });

  /*
   * A DATABASE FAILURE IS NOT A MISSING IMAGE.
   *
   * 503 and no caching, so a transient D1 outage does not teach every
   * browser and every cache that this product has no picture for a year.
   * Distinguishing infrastructure failure from genuine absence is a standing
   * rule in this codebase and it applies to an <img> exactly as it applies
   * to a catalogue page.
   */
  let source: string | null;
  try {
    source = await catalogue.licensedImageForSlug(slug);
  } catch {
    return new Response('Image lookup failed', {
      status: 503,
      headers: { 'cache-control': 'no-store' },
    });
  }

  /* No row, no active offer, or no eligible permission. All three are "no
   * image" to a caller, and telling them apart would answer questions about
   * products we have not published. */
  if (source === null) return missing();

  /* Defence in depth against a poisoned feed. The visitor did not choose
   * this address; the importer did. */
  let origin: URL;
  try {
    origin = new URL(source);
  } catch {
    return missing();
  }
  if (origin.protocol !== 'https:') return missing();
  if (!IMAGE_HOSTS.includes(origin.hostname)) return missing();

  /*
   * `set`, not string concatenation: these addresses already carry a `?v=`
   * cache-busting parameter of the merchant's own, and appending a second `?`
   * produces a URL their CDN ignores — which is how this was first measured
   * returning the full-size image while appearing to ask for a small one.
   */
  origin.searchParams.set('width', String(width));

  let upstream: Response;
  try {
    upstream = await fetch(origin.toString(), {
      method: 'GET',
      /* NOT FOLLOWED. A 302 after the host check would otherwise take this
       * fetch anywhere the origin liked, which is the one way a host
       * allowlist can be defeated from outside. */
      redirect: 'manual',
      headers: {
        accept: IMAGE_TYPES.join(', '),
        /* No referer, no cookie, no authorization: this request carries
         * nothing about us and nothing about the reader. */
        'user-agent': 'HonestTotal-image-proxy',
      },
    });
  } catch {
    return new Response('Image fetch failed', {
      status: 502,
      headers: { 'cache-control': 'no-store' },
    });
  }

  if (upstream.status !== 200) return missing();

  const type = (upstream.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase();
  if (type === undefined || !IMAGE_TYPES.includes(type)) return missing();

  const declared = Number(upstream.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) return tooLarge();

  /* Counted as well as declared, because the header is the origin's claim. */
  const body = await readCapped(upstream, MAX_IMAGE_BYTES);
  if (body === null) return tooLarge();

  const response = new Response(body, {
    status: 200,
    headers: {
      'content-type': type,
      'content-length': String(body.byteLength),
      'cache-control': BROWSER_CACHE,
      /* The bytes are the merchant's photograph served under our origin. It
       * is an image and nothing else, and the browser is told not to guess
       * otherwise. */
      'x-content-type-options': 'nosniff',
      'cross-origin-resource-policy': 'same-origin',
    },
  });

  await cache.put(cacheKey, response.clone());
  return response;
}

/**
 * Read a body, refusing it rather than truncating it once it passes the cap.
 *
 * TRUNCATION WOULD BE WORSE THAN REFUSAL. Half a JPEG is a broken image in
 * the page and a corrupt entry in the cache, kept for a year. Null means the
 * caller sends 413 and caches nothing.
 */
async function readCapped(response: Response, cap: number): Promise<Uint8Array | null> {
  const reader = response.body?.getReader();
  if (reader === undefined) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    total += value.byteLength;
    if (total > cap) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.byteLength;
  }
  return out;
}

/*
 * 404 with a SHORT cache, not the year an image gets.
 *
 * A product whose permission arrives tomorrow should show its picture
 * tomorrow, not next December. Five minutes is long enough to absorb a
 * crawler and short enough that turning images on is not a cache-busting
 * exercise.
 */
function missing(): Response {
  return new Response('No licensed image', {
    status: 404,
    headers: { 'cache-control': 'public, max-age=300', 'content-type': 'text/plain' },
  });
}

function tooLarge(): Response {
  return new Response('Image too large', {
    status: 413,
    headers: { 'cache-control': 'public, max-age=300', 'content-type': 'text/plain' },
  });
}
