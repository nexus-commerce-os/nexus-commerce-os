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
 * HOW LONG AN ENTRY MAY LIVE EVEN IF THE GENERATION NEVER MOVES — which is
 * the ceiling on how long a revoked image licence or a changed
 * classification can still be visible.
 *
 * WHY FIVE MINUTES AND NOT AN HOUR.
 *
 * The generation covers everything the twice-daily cron republishes: price
 * updates, withdrawn offers, product identity. Those cannot go stale here at
 * all, because a republish changes the key. Two things are NOT covered:
 *
 *   - `catalog_source_permission` (the image licence) has no write path in
 *     the code at all — a revocation is a manual SQL operation, so nothing
 *     can be invalidated automatically for it.
 *   - `catalog_classification_override` is upserted by the classifier, which
 *     updates `decided_at` on an existing row. Catching that exactly needs
 *     an index on `decided_at` so `MAX(decided_at)` is a lookup rather than a
 *     1,016-row scan per request. That is a migration, and it is the right
 *     follow-up; it is not something to apply while the database is refusing
 *     reads.
 *
 * Until then the window is bounded by this number rather than eliminated,
 * and five minutes is close to free. The reason is arithmetic: at the site's
 * measured human traffic — roughly 15 visitors a day — visitors could never
 * exhaust the quota in the first place. What exhausted it was automated:
 * test sweeps and crawlers, which arrive in bursts against the SAME urls.
 * Five minutes absorbs a burst as well as an hour does, and a crawl spread
 * across the day misses either way.
 *
 * So the hour bought almost no extra hit rate and cost an hour of possible
 * staleness on a licence. This is the honest trade, not the generous one.
 */
const TTL_SECONDS = 300;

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
  const key = new Request(`https://catalog.internal/v1/${generation}/${encodeURIComponent(name)}`);

  try {
    const hit = await cache.match(key);
    if (hit !== undefined) return (await hit.json()) as T;
  } catch {
    /* a cache that cannot be read is a cache that is not there */
  }

  const value = await compute();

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
