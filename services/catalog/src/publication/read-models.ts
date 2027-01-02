/*
 * ANSWERS COMPUTED WHEN THE CATALOGUE IS PUBLISHED, NOT WHEN IT IS READ.
 *
 * WHY THIS EXISTS, with the measurement that caused it. At the close of the
 * 2027-01-02 observation window this account read 3,472,468 D1 rows in a
 * rolling day against a 5,000,000 free-tier limit and an internal target below
 * 2,000,000. Production's share was 3,344,043, and NINE aggregate shapes were
 * 2,283,666 of it -- 68%. Every one of them recomputes, from the whole
 * catalogue, an answer that changes only when the catalogue is republished.
 *
 * AND CACHING DID NOT FIX IT, which is the part worth understanding before
 * touching any of this. Thirty consecutive production requests added ZERO calls
 * to those shapes: the Cache API tier works. The calls are the cache REFILLING
 * -- it is per-colocation with a one-hour TTL, so each key is recomputed once
 * an hour per colo whether or not anybody visits. No amount of caching removes
 * a refill. Computing the answer once, at publication, is what removes it.
 *
 * SO THIS IS A SECOND TIER BEHIND THE FIRST, not a replacement for it. The
 * Cache API still answers warm requests without touching D1 at all; this table
 * answers the refill. The order is: Cache API, then this, then compute.
 *
 * NOTHING HERE IS ALLOWED TO BECOME A DEPENDENCY. Every reader falls through
 * to the live computation when the table is missing, the epoch is unsealed, a
 * payload is absent, the JSON will not parse or the row is too old. A deploy
 * that outruns migration 0027 is slower than intended and never wrong.
 */
import type { PublicCatalogue } from '../public/read';
import type { D1Like } from '../store/d1/d1-client';

/*
 * HOW OLD A PRECOMPUTED ANSWER MAY BE, even though the epoch says it is current.
 *
 * The epoch is meant to be sufficient on its own: it digests the live
 * generation, the newest import run, the newest classification decision, every
 * image licence and every merchant relationship, so anything that changes these
 * answers mints a new key and leaves the old row unreachable.
 *
 * "Meant to be" is not a guarantee, and the tier this sits behind bounded the
 * same risk with a one-hour TTL. A table has no TTL, so removing that bound
 * silently would be trading a measured cost for an unmeasured exposure. 26
 * hours is the bound: longer than the 12-hour publication interval with room
 * for one missed cycle, short enough that a gap in the epoch cannot outlive a
 * day. Past it, readers compute live -- slower, never stale.
 */
export const READ_MODEL_MAX_AGE_MS = 26 * 60 * 60 * 1000;

/**
 * One precomputed answer: the name a reader asks under, and how to produce it.
 *
 * THE NAME IS THE CONTRACT between this file and `apps/web/worker/catalog.ts`.
 * It is the same string that file passes to `generationScoped`, so one name
 * means one answer in both tiers. A name here that no reader asks for is dead
 * weight that costs a row write per publication; a name a reader asks for that
 * is missing here simply computes live. Neither is a fault, and the test that
 * pins the list is what keeps them honest.
 */
export interface ReadModelBuilder {
  readonly name: string;
  build(catalogue: PublicCatalogue): Promise<unknown>;
}

/*
 * THE DEFAULT LISTING, which is the only signature that can be precomputed.
 *
 * `/products?brand=x&page=3` mints its own cache key and there is no bounded
 * set of them, so the filtered listings are left to the first tier. The
 * UNFILTERED first page is not one signature among many -- it is the one every
 * crawler and every home page asks for, and the measurement shows it: the
 * listing shapes ran 442 and 232 times a day while the catalogue has 218
 * products and nothing like 442 distinct filter combinations is being browsed.
 *
 * These literals mirror `queryFrom()`/`DEFAULT_LIMIT` in the worker and the
 * reader. If they drift apart the precomputed row is simply never asked for,
 * which is why drift is a slow site and not a wrong one.
 */
const DEFAULT_LIST = { limit: 48, offset: 0 } as const;

/**
 * Every answer precomputed at publication, in the order they are written.
 *
 * WHAT IS AND IS NOT IN HERE. The expensive aggregates are: the verified price
 * drops (7,345 rows a run, the largest single consumer in the account), the
 * facet tallies (the availability SUM at 4,603, brand and category at ~2,860
 * each, the price range at 2,627), the unfiltered listing and its count, and
 * the summary, category, brand and family lists the chrome of every page reads.
 *
 * The per-product reads are NOT in here and must not be: `list:brands:...` and
 * the licensed-image maps are keyed by the products one page happens to show,
 * so precomputing them means precomputing a row per page of every possible
 * filter. The unfiltered page's own are covered by the unfiltered entries.
 *
 * TWO NAMES WERE TAKEN BACK OUT, and both are worth naming because they looked
 * right:
 *
 *   `categories` -- the Worker does not cache `catalogue.categories()` under
 *   that name. It caches `categoriesForDisplay()`, which maps every row
 *   through `categoryLabel()`, presentation that lives in the Worker and has
 *   no business in the catalogue service. Precomputing the raw rows under the
 *   same name would have served UNLABELLED category names from the second tier
 *   and labelled ones from the first, so a page would read differently
 *   depending on whether a cache entry happened to be warm.
 *
 *   `home:families` -- cached with `generationScopedMap`, which stores a Map
 *   as its entries and rebuilds it on the way out. A builder answering with
 *   the plain array from `families()` would have been a different shape under
 *   a matching name. Map-shaped entries get no second tier at all rather than
 *   a second tier that is nearly right.
 *
 * Both were caught by reading the call sites, not by a test, which is the
 * argument for the drift test existing: the next one will not be.
 */
export const READ_MODELS: readonly ReadModelBuilder[] = [
  { name: 'priceDrops:pool', build: (c) => c.priceDrops(250) },
  { name: 'summary', build: (c) => c.summary({ withWatchdog: false }) },
  { name: 'brands', build: (c) => c.brands() },
  { name: 'families', build: (c) => c.families() },
  { name: 'deliveredTotals', build: (c) => c.deliveredTotals() },
  { name: 'home:list', build: (c) => c.list({ ...DEFAULT_LIST }) },
  /*
   * `n=48` IS THE UNFILTERED SIGNATURE, spelled by `filterSignature()` in the
   * worker: the limit, and nothing else, because nothing else was asked for.
   * It is not a guess -- the drift test renders the unfiltered listing and
   * fails if the key it actually mints is not one of these names, and the
   * equivalence test renders the same page with and without these rows and
   * requires byte-identical output.
   */
  { name: 'list:n=48', build: (c) => c.list({ ...DEFAULT_LIST }) },
  { name: 'facets:n=48', build: (c) => c.facets({ ...DEFAULT_LIST }) },
];

export interface ReadModelWriteResult {
  readonly epoch: string | null;
  readonly written: number;
  /** Set when nothing was written, naming why, so a caller can log a reason. */
  readonly skipped: string | null;
}

/**
 * Computes every read model for the epoch that is live NOW and stores them.
 *
 * CALLED AFTER THE POINTER HAS MOVED, deliberately. The epoch digests the live
 * generation, so computing it before the pointer moves would key every payload
 * to the generation being replaced -- rows for an epoch that is already
 * superseded, which no reader would ever ask for. Publishing first and
 * precomputing second costs one window, between the pointer moving and these
 * rows landing, in which readers compute live. That is the correct failure:
 * slower for a moment, never wrong.
 *
 * ONE BATCH, BECAUSE A BATCH IS THE TRANSACTION. D1 has no usable
 * BEGIN/COMMIT and `batch()` rolls the whole sequence back on any failure, so
 * the payloads and the seal land together or not at all. There is no state in
 * which a reader can see some of this epoch's answers and not others.
 *
 * AND IT NEVER FAILS A PUBLICATION. A catalogue that is live and correct but
 * has no precomputed answers is a working site; a publication rolled back
 * because an optimisation could not be stored is not. Every error is caught
 * and returned as `skipped`.
 */
export async function writeReadModels(
  db: D1Like,
  catalogue: PublicCatalogue,
  now: Date,
): Promise<ReadModelWriteResult> {
  try {
    const epoch = await catalogue.cacheEpoch();
    /*
     * No live generation means nothing to precompute and no key to store it
     * under. `generationScoped` refuses to cache on the same condition.
     */
    if (epoch === null) return { epoch: null, written: 0, skipped: 'no_live_generation' };

    const payloads: { name: string; json: string }[] = [];
    for (const model of READ_MODELS) {
      const value = await model.build(catalogue);
      /*
       * `undefined` does not survive JSON.stringify -- it returns undefined,
       * not a string -- and storing the literal text "undefined" would give a
       * reader a payload that throws on parse. A builder that answers with
       * nothing is skipped, and the reader computes live.
       */
      const json = JSON.stringify(value);
      if (json === undefined) continue;
      payloads.push({ name: model.name, json });
    }

    const at = now.toISOString();
    const statements = payloads.map((p) =>
      db
        .prepare(
          `INSERT INTO catalog_generation_read_model (epoch, name, payload, computed_at)
             VALUES (?, ?, ?, ?)
           ON CONFLICT (epoch, name) DO UPDATE
             SET payload = excluded.payload, computed_at = excluded.computed_at`,
        )
        .bind(epoch, p.name, p.json, at),
    );
    /*
     * THE SEAL IS LAST IN THE ARRAY as well as atomic with the rest. The
     * atomicity is what makes a partial set impossible; the ordering is what
     * keeps it impossible if this ever has to be split across batches for the
     * 100-parameter limit. `count` is the completeness assertion: a reader
     * compares it against the payloads it can actually see.
     */
    statements.push(
      db
        .prepare(
          `INSERT INTO catalog_generation_read_model_seal (epoch, count, sealed_at)
             VALUES (?, ?, ?)
           ON CONFLICT (epoch) DO UPDATE
             SET count = excluded.count, sealed_at = excluded.sealed_at`,
        )
        .bind(epoch, payloads.length, at),
    );

    await db.batch(statements);
    return { epoch, written: payloads.length, skipped: null };
  } catch (error) {
    /*
     * Most often: migration 0027 is not applied, so the tables do not exist.
     * That is an expected state -- applying a migration is a separate act from
     * deploying, which is INC-0002 -- and it must not cost a publication.
     */
    return {
      epoch: null,
      written: 0,
      skipped: error instanceof Error ? error.message : 'unknown',
    };
  }
}

/**
 * One precomputed answer, or `undefined` if the caller must compute it.
 *
 * ONE STATEMENT, NOT TWO. The seal check is an EXISTS subquery rather than a
 * separate read because the warm-render ceiling in the web suite is one
 * statement per render, and a second read here would break it for every refill.
 * Two rows read instead of 7,345 is the entire point; two STATEMENTS would
 * start giving some of it back.
 *
 * Returns `undefined` -- never throws -- when the table is absent, the epoch
 * unsealed, the payload missing, the JSON unparseable or the row older than
 * READ_MODEL_MAX_AGE_MS.
 */
let tablesUnavailable = false;

/*
 * WHETHER AN EPOCH HAS A COMPLETE SET, ASKED ONCE PER ISOLATE.
 *
 * Without this, every precomputed name pays its own D1 statement to discover
 * that there is nothing to read -- measured on the web suite, a cold /products
 * render went from 18 statements to 25. Seven reads to learn nothing is an
 * optimisation that costs money, which is the opposite of the point.
 *
 * The seal is one row, so one read settles every name for that epoch. And the
 * epoch is the right unit: when a publication writes a new set it writes it
 * under a NEW epoch, so a cached "no" can never hide a set that has since
 * arrived -- the next epoch asks its own question. Nothing is invalidated
 * because nothing needs to be.
 *
 * The PROMISE is stored, not the answer, so concurrent requests in one isolate
 * share one probe rather than racing to make the same one.
 */
const sealed = new Map<string, Promise<boolean>>();

/**
 * Forgets what this isolate learned about availability. Tests only.
 *
 * Both memos are per-isolate and sticky on purpose, which in a test process
 * makes them per-RUN: whichever test renders first pays the probe and every
 * later test pays nothing. That is right for production and makes a statement
 * count depend on test order, so a suite that asserts one resets this.
 */
export function resetReadModelAvailability(): void {
  tablesUnavailable = false;
  sealed.clear();
}

async function isSealed(db: D1Like, epoch: string, now: Date): Promise<boolean> {
  const known = sealed.get(epoch);
  if (known !== undefined) return await known;
  const probe = (async (): Promise<boolean> => {
    try {
      const row = await db
        .prepare('SELECT count, sealed_at FROM catalog_generation_read_model_seal WHERE epoch = ?')
        .bind(epoch)
        .first<{ count: number; sealed_at: string }>();
      if (row === null || row === undefined || Number(row.count) <= 0) return false;
      /*
       * FRESHNESS IS A PROPERTY OF THE WHOLE SEALED SET, checked here rather
       * than per payload, and the difference is seven statements.
       *
       * Measured while building this: a set written 32 days before the reader
       * asked -- a fixture publishing at a fixed past date -- passed the seal
       * check and then failed the age check on each of seven payloads, one
       * statement apiece, before every caller computed anyway. The seal is
       * written in the same batch as the payloads and therefore carries the
       * same instant, so asking it once answers for all of them.
       */
      const age = now.getTime() - Date.parse(row.sealed_at);
      return Number.isFinite(age) && age >= 0 && age <= READ_MODEL_MAX_AGE_MS;
    } catch (error) {
      /*
       * "no such table" is the expected state before migration 0027 is
       * applied -- applying one is a separate act from deploying it
       * (INC-0002) -- and it is not transient, so it is remembered for every
       * epoch at once rather than probed again per epoch.
       */
      if (error instanceof Error && /no such table/i.test(error.message)) tablesUnavailable = true;
      return false;
    }
  })();
  sealed.set(epoch, probe);
  return await probe;
}

export async function readReadModel<T>(
  db: D1Like,
  epoch: string,
  name: string,
  now: Date,
): Promise<T | undefined> {
  /*
   * ASKED ONCE PER ISOLATE WHEN THE ANSWER IS "THERE IS NO TABLE".
   *
   * Applying migration 0027 is a separate act from deploying it (INC-0002), so
   * there is a real window -- and production is in it right now -- where this
   * code is live and the tables are not there. Without this flag every
   * precomputed name would pay a D1 statement per refill to be told the same
   * thing again: measured on the web suite, a cold /products render went from
   * 18 statements to 25. Seven extra reads to learn nothing is an optimisation
   * that costs money, which is the opposite of the point.
   *
   * A missing TABLE is not a transient condition, so one probe settles it for
   * the life of the isolate. A missing ROW is different and is not cached: the
   * next publication writes it and the next refill must see it.
   */
  if (tablesUnavailable) return undefined;
  if (!(await isSealed(db, epoch, now))) return undefined;
  try {
    const row = await db
      .prepare(
        `SELECT m.payload AS payload, m.computed_at AS computed_at
           FROM catalog_generation_read_model AS m
          WHERE m.epoch = ? AND m.name = ?
            AND EXISTS (SELECT 1 FROM catalog_generation_read_model_seal AS s
                         WHERE s.epoch = m.epoch)`,
      )
      .bind(epoch, name)
      .first<{ payload: string; computed_at: string }>();
    if (row === null || row === undefined) return undefined;

    const age = now.getTime() - Date.parse(row.computed_at);
    /*
     * `Number.isFinite` guards an unparseable timestamp, and the negative case
     * guards a row from the future -- a clock that disagrees is a reason to
     * compute, not a reason to trust a figure.
     */
    if (!Number.isFinite(age) || age < 0 || age > READ_MODEL_MAX_AGE_MS) return undefined;

    return JSON.parse(row.payload) as T;
  } catch (error) {
    /*
     * "no such table" is the expected pre-migration state and is remembered.
     * Anything else -- a timeout, a malformed payload -- might be transient,
     * so it is NOT remembered: the caller computes this once and asks again
     * next time.
     */
    if (error instanceof Error && /no such table/i.test(error.message)) tablesUnavailable = true;
    return undefined;
  }
}

/** What a refresh did, so a cycle can log it rather than assume it. */
export interface ReadModelRefreshResult {
  readonly epoch: string | null;
  /** Payloads written, 0 when the epoch was already sealed. */
  readonly written: number;
  /** Rows deleted from both tables together. */
  readonly deleted: number;
  readonly skipped: string | null;
}

/**
 * Seals the live epoch if nothing has, and bounds what the old epochs cost.
 *
 * THE BUG THIS FIXES IS THE ONE THAT WOULD HAVE MADE THE WHOLE THING POINTLESS.
 * `writeReadModels` runs on a successful publication. But the epoch does not
 * digest the generation alone -- it digests the newest IMPORT RUN too, and
 * every classification decision, image licence and merchant row. A feed import
 * that changes no product still mints a new epoch, and `publishCatalogue`
 * correctly skips as `catalogue_unchanged`, so nothing writes a payload for the
 * epoch every reader is now asking under. One import later the precomputed tier
 * is empty and every page computes live again -- the measured saving gone,
 * silently, with no error anywhere. This is the refresh path that closes it:
 * once per cycle, at publisher cadence, whether or not anything published.
 *
 * AND THE CLEANUP IS NOT OPTIONAL EITHER. A superseded epoch's rows are
 * unreachable, not stale, so they are never WRONG -- they are just there,
 * forever, against a 5 GB limit. Nine rows an epoch is small and unbounded
 * growth is unbounded growth; the same mistake `prune` was written for. Deleted
 * rows cost writes, so the count is capped and the cap is the caller's.
 *
 * THE SEAL GOES FIRST when deleting. A payload without its seal is unreachable
 * (no reader looks past an absent seal); a seal without its payloads is an
 * epoch that claims completeness it does not have. The first is safe and the
 * second is the one to avoid, so seals die first and payload deletion is pure
 * space reclamation afterwards.
 */
export async function refreshReadModels(
  db: D1Like,
  catalogue: PublicCatalogue,
  now: Date,
  options: { readonly maxDeletes: number; readonly keepEpochs?: number } = { maxDeletes: 200 },
): Promise<ReadModelRefreshResult> {
  try {
    const epoch = await catalogue.cacheEpoch();
    if (epoch === null)
      return { epoch: null, written: 0, deleted: 0, skipped: 'no_live_generation' };

    /*
     * Asked directly rather than through `isSealed`, which memoises per isolate
     * and would answer from a cached `true` for an epoch whose seal this very
     * call may be about to replace as too old.
     */
    const seal = await db
      .prepare('SELECT sealed_at FROM catalog_generation_read_model_seal WHERE epoch = ?')
      .bind(epoch)
      .first<{ sealed_at: string }>();
    const age = seal === null ? Infinity : now.getTime() - Date.parse(seal.sealed_at);
    const stale = !Number.isFinite(age) || age < 0 || age > READ_MODEL_MAX_AGE_MS;

    let written = 0;
    if (stale) {
      const result = await writeReadModels(db, catalogue, now);
      if (result.skipped !== null) {
        return { epoch, written: 0, deleted: 0, skipped: result.skipped };
      }
      written = result.written;
    }

    /*
     * KEPT: the live epoch, plus the most recently sealed few. A rollback moves
     * the pointer back, which restores a PREVIOUS epoch string, so the rows for
     * it are worth more than the bytes they occupy -- that is the one case
     * where an unreachable epoch becomes reachable again.
     */
    const keep = Math.max(1, options.keepEpochs ?? 3);
    const survivors = await db
      .prepare(
        `SELECT epoch FROM catalog_generation_read_model_seal
          ORDER BY sealed_at DESC LIMIT ?`,
      )
      .bind(keep)
      .all<{ epoch: string }>();
    const keepSet = new Set<string>([epoch, ...survivors.results.map((row) => String(row.epoch))]);
    const placeholders = Array.from(keepSet, () => '?').join(', ');
    /*
     * ONE CAP ACROSS BOTH STATEMENTS, not one each. Capping them separately
     * deleted twice the stated maximum -- measured: a cap of 5 removed 10 --
     * and a write cap that the number of tables multiplies is not a cap. Seals
     * go first, so an allowance that runs out between the two leaves payloads
     * unreachable rather than an epoch half-sealed.
     */
    const allowance = Math.max(0, options.maxDeletes);

    const seals = await db
      .prepare(
        `DELETE FROM catalog_generation_read_model_seal
          WHERE epoch IN (
            SELECT epoch FROM catalog_generation_read_model_seal
             WHERE epoch NOT IN (${placeholders}) LIMIT ?
          )`,
      )
      .bind(...keepSet, allowance)
      .run();
    const sealsDeleted = Number(seals.meta?.changes ?? 0);
    const payloads = await db
      .prepare(
        `DELETE FROM catalog_generation_read_model
          WHERE rowid IN (
            SELECT rowid FROM catalog_generation_read_model
             WHERE epoch NOT IN (${placeholders}) LIMIT ?
          )`,
      )
      .bind(...keepSet, Math.max(0, allowance - sealsDeleted))
      .run();
    const deleted = sealsDeleted + Number(payloads.meta?.changes ?? 0);

    return { epoch, written, deleted, skipped: null };
  } catch (error) {
    if (error instanceof Error && /no such table/i.test(error.message)) {
      return { epoch: null, written: 0, deleted: 0, skipped: 'tables_absent' };
    }
    return {
      epoch: null,
      written: 0,
      deleted: 0,
      skipped: `refresh_failed:${error instanceof Error ? error.message.slice(0, 60) : 'unknown'}`,
    };
  }
}
