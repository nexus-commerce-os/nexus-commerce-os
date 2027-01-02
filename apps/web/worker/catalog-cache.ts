/*
 * READS THAT ONLY CHANGE WHEN THE CATALOGUE IS REPUBLISHED.
 *
 * WHY THIS EXISTS, with the number that caused it: on 2026-12-28 this
 * account read 8,859,244 D1 rows in a day against a free-tier limit of
 * 5,000,000, and /families, /price-drops and /categories began answering 503
 * while /products fell back to a two-product static export. One render of
 * /products issued 27 statements, eight of them five-table joins across the
 * whole catalogue, and every one of them was recomputed for every visitor.
 *
 * None of that work is per-visitor. The catalogue is republished twice a day
 * by a cron; between publications the summary, the category list, the brand
 * list, the families and the facet tallies are the same bytes for everyone.
 * So they are computed once per generation and kept in the Cache API, which
 * is free, local to the colo, and needs no new binding.
 *
 * WHAT IS DELIBERATELY NOT CACHED HERE: the rendered HTML. Every page on
 * this site carries a per-response CSP nonce, and a cached page would serve
 * one nonce to everybody for as long as the entry lived — which is precisely
 * the reuse a nonce exists to prevent, and would turn an injected <script>
 * carrying that known nonce into an executable one. Caching the DATA and
 * rendering fresh HTML keeps the nonce per-response and the policy intact.
 *
 * THE KEY CARRIES THE GENERATION, so a republish does not invalidate
 * anything — it simply stops being asked for. There is no purge to get
 * wrong, and a stale entry is unreachable rather than merely old.
 */

/*
 * HOW LONG AN ENTRY MAY LIVE EVEN IF THE GENERATION NEVER MOVES.
 *
 * WHY THIS WENT BACK TO AN HOUR — and what did and did not change.
 *
 * It was an hour, then five minutes, and is an hour again. Nothing about the
 * traffic changed. What changed is what the cache key can see.
 *
 * Five minutes was not chosen for hit rate. It was chosen because the key
 * could not see two manual-SQL tables — `catalog_source_permission`, the
 * image licence, and `catalog_classification_override`, which the classifier
 * upserts without moving a rowid — so the TTL was the ONLY ceiling on how
 * long a revoked licence stayed visible. Five minutes was the price of that
 * exposure, and an hour was too much to pay for it.
 *
 * `PublicCatalogue.cacheEpoch()` now asks for both of those, and for
 * `catalog_merchant`, in the same single statement that reads the generation
 * — see the long comment above `cacheEpoch()` in
 * services/catalog/src/public/read.ts for what each one costs. A revoked
 * licence, a suspended merchant, a retracted tracking url and an edited
 * classification all mint a new key now, which means they are not stale for
 * five minutes either. They are not stale at all.
 *
 * So the reason for five minutes is gone, and the hour is cheap again.
 *
 * WHAT THE HOUR STILL COSTS, because something always does. One case
 * survives: a `decided_at` BACKDATED BY HAND. `MAX(decided_at)` only moves
 * forward, so a human correcting a classification to a timestamp older than
 * the newest row is invisible to the key, and that correction can now sit
 * behind a cached page for an hour rather than five minutes. That is a
 * taxonomy label — a brand, a category, a family — not a price and not a
 * licence, and the classifier itself always writes `now`. It is an
 * acceptable hour; a licence never was.
 *
 * WHAT THE HOUR BUYS IS NOT MEASURED HERE, and this comment is not going to
 * pretend otherwise. The earlier arithmetic still holds: at roughly 15 human
 * visitors a day, visitors never threatened the quota — automated sweeps did,
 * and those arrive in bursts against the same urls, which five minutes
 * absorbs about as well as an hour. The honest statement is that the hour is
 * taken because its COST fell to one named manual operation, not because a
 * measurement showed the five minutes was costing hits.
 */
const TTL_SECONDS = 3600;

/*
 * Computations this isolate is already doing, by key. See the comment in
 * `generationScoped` for what it covers and what it cannot.
 */
const inFlight = new Map<string, Promise<unknown>>();

/**
 * A cache miss must never be worse than no cache.
 *
 * Every failure path here falls through to the real read: an unavailable
 * Cache API, a malformed entry, a body that will not parse. The caller
 * cannot tell a miss from a broken cache, which is the point — this is an
 * optimisation and it is not allowed to become a dependency.
 */
export async function generationScoped<T>(
  name: string,
  generation: string | number | null,
  compute: () => Promise<T>,
): Promise<T> {
  /*
   * NOTHING LIVE, NOTHING TO CACHE. A null generation means the catalogue is
   * mid-publish or empty, and a key without one would pin that answer for an
   * hour across the very moment it changes.
   */
  if (generation === null) return compute();

  const cache = cacheOrNull();
  if (cache === null) return compute();

  /*
   * A SYNTHETIC KEY, not the visitor's URL. These entries are fragments of
   * data and not responses to a request; keying them on a real address would
   * put them where a response to that address belongs.
   */
  const url = `https://catalog.internal/v1/${generation}/${encodeURIComponent(name)}`;
  const key = new Request(url);

  try {
    const hit = await cache.match(key);
    if (hit !== undefined) return (await hit.json()) as T;
  } catch {
    /* a cache that cannot be read is a cache that is not there */
  }

  /*
   * ONE COMPUTATION PER MISS, NOT ONE PER CONCURRENT REQUEST.
   *
   * An entry expires at a moment, not gradually, and everything in flight at
   * that moment misses together. Each of those then ran `compute()` on its
   * own: the cheapest read on this site costs a few hundred rows and the
   * dearest costs about 7,345, so a burst of six crawler requests arriving in
   * the same second after an expiry paid for six of them and stored one.
   *
   * WHAT THIS DOES AND DOES NOT COVER, because the difference matters. It
   * de-duplicates within ONE Worker isolate. Two isolates, or two
   * colocations, still compute separately, and there is no free way to
   * coordinate them -- a Durable Object would be the usual answer and this
   * project is on the free tier deliberately. So this is a real reduction
   * with a named ceiling, not a guarantee of exactly-once.
   *
   * The promise is registered BEFORE any await after it, so a second caller
   * in the same tick finds it. It is removed in `finally`, so a rejection is
   * never shared with a later caller: the next miss computes again, which is
   * the same behaviour a failure had before this existed.
   */
  const pending = inFlight.get(url);
  if (pending !== undefined) return (await pending) as T;

  const work = compute();
  inFlight.set(url, work);
  let value: T;
  try {
    value = await work;
  } finally {
    inFlight.delete(url);
  }

  try {
    await cache.put(
      key,
      new Response(JSON.stringify(value), {
        headers: {
          'content-type': 'application/json',
          'cache-control': `max-age=${TTL_SECONDS}`,
        },
      }),
    );
  } catch {
    /*
     * Not being able to STORE is not a reason to fail: the value is already
     * computed and correct. Values that do not serialise (a Map, a Date)
     * land here, which is why callers pass plain data.
     */
  }

  return value;
}

/** The Cache API is absent in some test runtimes; absent is not an error. */
function cacheOrNull(): Cache | null {
  try {
    const api = (globalThis as { caches?: { default?: Cache } }).caches;
    return api?.default ?? null;
  } catch {
    return null;
  }
}

/*
 * THE SAME CACHE FOR READS THAT ANSWER WITH A MAP.
 *
 * JSON.stringify(new Map()) is "{}" — not an error, not empty, just silently
 * the wrong shape, and a page built from it would lose every brand override
 * and every licensed image without anything failing. So a Map is stored as
 * its entries and rebuilt on the way out, and callers that answer with one
 * use this function rather than the other.
 */
export async function generationScopedMap<V>(
  name: string,
  generation: string | number | null,
  compute: () => Promise<ReadonlyMap<string, V>>,
): Promise<ReadonlyMap<string, V>> {
  const entries = await generationScoped<readonly (readonly [string, V])[]>(
    name,
    generation,
    async () => [...(await compute())],
  );
  return new Map(entries);
}
