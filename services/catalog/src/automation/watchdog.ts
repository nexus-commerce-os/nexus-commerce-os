/*
 * THE WATCHDOG: ASKING, FROM OUTSIDE, WHETHER THE PIPELINE IS STILL RUNNING.
 *
 * `catalog_sync_cycle` records what every cycle did, and that answers "did it
 * run, and what did it do?" for anyone who looks. Nobody looks at 02:17.
 *
 * And it cannot answer the failure that matters most: A CYCLE THAT NEVER
 * HAPPENED. A scheduler that stops firing writes no row, and a missing row is
 * indistinguishable from a quiet day — the record of a Worker that died three
 * weeks ago looks exactly like one that ran and found nothing to do. Every
 * check the pipeline has is a check on work it performed.
 *
 * WHAT "INDEPENDENT" HONESTLY MEANS HERE. This runs in a different Worker on
 * a different cron, so it does not depend on the runner's code, its schedule,
 * or its success. It does share the database — so it cannot detect "D1 is
 * unreachable", because it would be unreachable to the watchdog too. That is
 * a real limit and worth stating plainly rather than implying a completeness
 * this does not have. What it CAN detect is the gap that was invisible: the
 * runner not running.
 *
 * WHY THE DECISION IS A PURE FUNCTION. Everything below takes observations
 * and returns conclusions. A watchdog is only worth having if it is right,
 * and "is fourteen hours without a cycle a fault?" is a question that must be
 * answerable in a test rather than by waiting a day to see.
 */

/** What the watchdog was able to observe. */
/*
 * THE RUN THAT WENT BEFORE THIS ONE, read before this run overwrites it.
 *
 * The watchdog wrote to `catalog_watchdog_run` three times and had never once
 * read it, so it was the only part of the pipeline with nobody watching it.
 * On 26 December 2026 it threw on every run for two hours and the row never
 * moved; nothing noticed, because noticing required reading the row it was
 * failing to write.
 */
export interface PriorRun {
  /** When the last run that COMPLETED finished. Null before the first. */
  readonly completedAt: string | null;
  /** When the last run to START began. Null on a database older than 0022. */
  readonly startedAt: string | null;
  /** How that run ended, as it last recorded. */
  readonly outcome: 'started' | 'checked' | 'refused' | 'failed' | null;
  /** Why, when it ended badly. */
  readonly failureDetail: string | null;
}

export interface PipelineObservation {
  /** The newest SCHEDULED cycle, or null when there has never been one. */
  readonly lastScheduledCycleAt: string | null;
  /*
   * THE WATCHDOG'S OWN PREVIOUS RUN. Supplied by the caller, because it has
   * to be read BEFORE this run marks itself started — after that, the row
   * describes this run and the evidence is gone.
   */
  readonly priorRun: PriorRun | null;
  /** The outcome of that cycle. */
  readonly lastScheduledOutcome: 'ran' | 'paused' | 'budget_exhausted' | 'failed' | null;
  /** Enabled, unpaused sources and how many times each has failed in a row. */
  readonly sources: readonly {
    readonly id: string;
    readonly consecutiveFailures: number;
    readonly lastFailureReason: string | null;
  }[];
  /*
   * THE NEWEST APPLIED IMPORT, which is the only place a SILENT SHRINK is
   * visible. Null when no import has ever been applied.
   */
  readonly lastImport: {
    readonly at: string;
    readonly offersRemoved: number;
    /** Offers active BEFORE that import, so a share can be computed. */
    readonly offersActiveBefore: number;
  } | null;
  /*
   * MERCHANTS WHOSE PERMISSION IS LOAD-BEARING. One row per merchant that
   * either still has active offers or is still marked approved, because those
   * are the two ways a permission problem reaches a customer: products live
   * under rights we have not confirmed, or rights we know are gone that the
   * catalogue has not caught up with yet.
   */
  /*
   * PRODUCTS THAT CHANGED IDENTITY between the two newest generations: one
   * product_id left the candidate set and another arrived carrying exactly
   * the same title. Empty when nothing swapped, which is the normal case.
   */
  readonly identitySwaps: readonly {
    readonly gone: string;
    readonly arrived: string;
    readonly title: string;
  }[];
  /*
   * DEPLOY LEDGER ROWS THAT OPENED AND NEVER CLOSED. Empty when every
   * deploy said how it ended, which is the normal case.
   */
  readonly unfinishedDeploys: readonly {
    readonly id: number;
    readonly worker: string;
    readonly sha: string;
    readonly at: string;
  }[];
  readonly merchants: readonly {
    readonly id: string;
    readonly relationship: string;
    /** When approval was last CONFIRMED, not when it was last asked. */
    readonly verifiedAt: string | null;
    readonly activeOffers: number;
  }[];
}

export interface AlertCondition {
  readonly key: string;
  readonly kind:
    | 'missed_cron'
    | 'cycle_failed'
    | 'source_failing'
    | 'catalogue_shrank'
    | 'permission_stale'
    /*
     * A PUBLIC CLAIM THAT THE CATALOGUE NO LONGER SUPPORTS. Raised by
     * content-audit.ts, which compares the live pages against this
     * database rather than against the repository. Four such claims were
     * wrong at once on 2026-12-20, and every one had been true when it
     * shipped.
     */
    | 'claim_contradicted'
    /*
     * THE SAME PRODUCT UNDER A NEW IDENTITY. Product identity keys on GTIN,
     * and a merchant can change a GTIN on a listing it otherwise leaves
     * alone. When that happens the old product_id stops being a candidate
     * and a new one appears carrying the same title: one URL starts
     * answering 404 while the identical product sells at another.
     *
     * Measured in production on 26 Dec 2026 — a soundcore P20i moved from
     * gtin:00194644035815 to gtin:00194644296049 for one cycle and back
     * twelve hours later. Nothing noticed, because nothing was looking.
     */
    | 'identity_swapped'
    /*
     * A DEPLOY THAT NEVER SAID HOW IT ENDED. The ledger writes `started`
     * before activation and a terminal row after it, so a `started` with no
     * terminal partner means the script died between the two — or the
     * database was unreachable when it tried to say so (INC-0010).
     *
     * Three such rows have been corrected BY HAND, which is precisely what
     * a ledger meant to be trustworthy without hand-correction cannot rely
     * on. One row has sat unreconciled since 20 Dec 2026 and nothing
     * noticed.
     */
    | 'deploy_unfinished';
  readonly severity: 'warning' | 'critical';
  readonly detail: string;
}

/*
 * HOW LATE IS LATE. The runner fires at 02:17 and 14:17, so twelve hours
 * apart, and a cycle that has not happened in twelve hours and two minutes is
 * not yet evidence of anything — Workers' cron is not a real-time guarantee
 * and a few minutes of drift is normal.
 *
 * Fourteen hours is two hours of grace on a twelve-hour schedule: late enough
 * that drift, a slow provider and a retried cycle all fit inside it, early
 * enough that a dead scheduler is caught before the NEXT window would have
 * been missed as well. A threshold of exactly twelve would cry wolf; one of
 * twenty-four could not tell one missed cycle from two.
 */
export const MISSED_CYCLE_AFTER_HOURS = 14;

/*
 * HOW STALE IS A STALE PERMISSION. The runner asks CJ twice a day, so
 * seventy-two hours is six consecutive checks that failed to confirm — far
 * past anything a provider outage or a rate limit explains, and still short of
 * a week of selling under rights nobody has verified.
 *
 * This is NOT the auto-disable. Nothing here withdraws a product: an
 * unconfirmed permission and a withdrawn permission are different facts, and
 * only the second may act. This condition exists so the first stops being
 * invisible, which is what it was for twenty-two days.
 */
export const PERMISSION_STALE_AFTER_HOURS = 72;

/*
 * Three consecutive failures, not one. A single failed retrieval is routine —
 * a provider's export is briefly absent, a request times out — and the
 * pipeline already retries. Three in a row is a pattern, and on a twice-daily
 * schedule it means a day and a half of a merchant's prices going stale.
 */
export const SOURCE_FAILING_AFTER = 3;

/*
 * A CATALOGUE THAT SHRINKS WHILE EVERY CHECK SAYS "OK".
 *
 * This is the failure none of the conditions above can see. The cycle fires,
 * the feed is retrieved, the import applies, zero sources fail — and forty
 * percent of the products quietly stop existing, because the provider
 * truncated its export, or changed a column, or an advertiser pulled a
 * product line. Every signal the pipeline emits says success. The site is
 * simply smaller, and nobody is told.
 *
 * CALIBRATED, not guessed. The eight scheduled imports from 4 to 10 Dec 2026
 * removed 0, 1, 2, 5, 2, 5, 3 and 1 offers against an active catalogue of
 * ~218 — so ordinary churn peaks near 2.3%. Twenty percent is an order of
 * magnitude above that: it cannot fire on a merchant discontinuing a few
 * items, and it cannot miss a feed that lost a quarter of its rows.
 *
 * THE FLOOR MATTERS AS MUCH AS THE SHARE. With ten offers, losing two is
 * twenty percent and means nothing. Requiring an absolute count as well is
 * what stops this alerting constantly on a small or new merchant.
 */
export const SHRINK_SHARE = 0.2;
export const SHRINK_AT_LEAST = 10;

/** What is wrong right now, as judged from what could be observed. */
export function assess(observation: PipelineObservation, now: Date): readonly AlertCondition[] {
  const conditions: AlertCondition[] = [];

  /* ── the watchdog's own silence, which nobody used to notice ── */
  const prior = observation.priorRun;
  if (prior?.completedAt) {
    const previous = Date.parse(prior.completedAt);
    if (!Number.isNaN(previous)) {
      const silent = now.getTime() - previous;
      if (silent > WATCHDOG_SILENT_AFTER_MS) {
        const hours = (silent / 3_600_000).toFixed(1);
        conditions.push({
          key: 'watchdog-silent',
          kind: 'missed_cron',
          severity: 'critical',
          detail:
            `the watchdog did not complete a run for ${hours} hours before ` +
            `this one (last completed ${prior.completedAt}); its schedule is ` +
            'hourly, so at least two consecutive runs produced nothing',
        });
      }
    }
  }

  /*
   * A RUN THAT STARTED AND NEVER SAID ANYTHING AGAIN.
   *
   * `started` means the row was never updated after the mark at the top of
   * the run: not `checked`, not even `failed`. The code cannot reach its own
   * failure handler when the Worker is killed outright, so this is the only
   * shape that catches that. `failed` is reported too, because a failure
   * nobody read is a failure that did not happen.
   */
  if (prior && (prior.outcome === 'started' || prior.outcome === 'failed')) {
    conditions.push({
      key: 'watchdog-run-died',
      kind: 'cycle_failed',
      severity: 'critical',
      detail:
        prior.outcome === 'started'
          ? `the previous watchdog run began at ${prior.startedAt ?? 'an unrecorded time'} ` +
            'and never finished: it was killed between its first write and its last'
          : `the previous watchdog run failed: ${prior.failureDetail ?? 'no detail was recorded'}`,
    });
  }

  /* ── the cycle that never happened ── */
  if (observation.lastScheduledCycleAt === null) {
    conditions.push({
      key: 'missed-cron',
      kind: 'missed_cron',
      severity: 'critical',
      detail:
        'no scheduled cycle has ever been recorded: either the runner has ' +
        'never been deployed with a cron, or it has never reached the database',
    });
  } else {
    const last = Date.parse(observation.lastScheduledCycleAt);
    /*
     * An unparseable timestamp is treated as a fault rather than ignored. A
     * watchdog that silently passes on data it cannot read is worse than no
     * watchdog, because it is also reassuring.
     */
    if (Number.isNaN(last)) {
      conditions.push({
        key: 'missed-cron',
        kind: 'missed_cron',
        severity: 'critical',
        detail: `the newest scheduled cycle has an unreadable timestamp: ${observation.lastScheduledCycleAt}`,
      });
    } else {
      const hours = (now.getTime() - last) / 3_600_000;
      if (hours >= MISSED_CYCLE_AFTER_HOURS) {
        conditions.push({
          key: 'missed-cron',
          kind: 'missed_cron',
          severity: 'critical',
          detail:
            `the last scheduled cycle was ${hours.toFixed(1)} hours ago ` +
            `(${observation.lastScheduledCycleAt}); the schedule is twice a day, ` +
            `so anything past ${MISSED_CYCLE_AFTER_HOURS} hours means a window was missed`,
        });
      }
    }
  }

  /* ── a cycle that ran and failed ── */
  if (observation.lastScheduledOutcome === 'failed') {
    conditions.push({
      key: 'cycle-failed',
      kind: 'cycle_failed',
      severity: 'critical',
      detail:
        `the most recent scheduled cycle (${observation.lastScheduledCycleAt ?? 'unknown time'}) ` +
        'finished with outcome "failed"',
    });
  }

  /* ── a deploy that never said how it ended ── */
  /*
   * CRITICAL, unlike the identity swap, because this one is about not
   * knowing. A `started` row with no terminal partner means either the
   * deploy script died mid-flight or the database was unreachable when it
   * tried to record the outcome — and from the row alone those are
   * indistinguishable from a Worker that was activated and never recorded.
   *
   * Three such rows have been closed BY HAND (INC-0008, INC-0009,
   * INC-0010). A ledger whose completeness depends on an operator noticing
   * is not a ledger.
   */
  for (const deploy of observation.unfinishedDeploys ?? []) {
    conditions.push({
      key: `deploy-unfinished:${deploy.id}`,
      kind: 'deploy_unfinished',
      severity: 'critical',
      detail:
        `deployment ${deploy.id} (${deploy.worker}, ${deploy.sha.slice(0, 12)}) opened at ` +
        `${deploy.at} and never recorded how it ended. Ask Cloudflare what is live ` +
        'before assuming either way: the row cannot tell an aborted deploy from an ' +
        'activated one that failed to write its outcome.',
    });
  }

  /* ── the same product, wearing a different identity ── */
  /*
   * A WARNING, NOT CRITICAL, and the line is where the fix lives rather than
   * how much it matters. Nothing here is broken: the publisher did exactly
   * what it was told with the GTIN it was given. The merchant changed an
   * identifier, and our identity model follows it. What is wrong is that a
   * URL customers and search engines hold started answering 404 while the
   * identical product sold at another address, and until now that happened
   * in silence.
   *
   * Keyed on the pair, so the swap BACK raises its own alert rather than
   * resolving the first one as if nothing had happened.
   */
  for (const swap of observation.identitySwaps ?? []) {
    conditions.push({
      key: `identity-swapped:${swap.gone}->${swap.arrived}`,
      kind: 'identity_swapped',
      severity: 'warning',
      detail:
        `"${swap.title}" left the catalogue as ${swap.gone} and returned as ` +
        `${swap.arrived} in the newest generation. The product did not change; ` +
        'its identifier did. The old URL now answers 404 while the same item ' +
        'is published at the new one.',
    });
  }

  /* ── a source that keeps failing ── */
  for (const source of observation.sources) {
    if (source.consecutiveFailures < SOURCE_FAILING_AFTER) continue;
    conditions.push({
      key: `source-failing:${source.id}`,
      kind: 'source_failing',
      severity: source.consecutiveFailures >= SOURCE_FAILING_AFTER * 2 ? 'critical' : 'warning',
      detail:
        `${source.id} has failed ${source.consecutiveFailures} times in a row` +
        (source.lastFailureReason === null ? '' : `: ${source.lastFailureReason}`),
    });
  }

  /* ── a catalogue that shrank while everything reported success ── */
  const seen = observation.lastImport;
  /*
   * `if (seen)` and not `seen !== null`: the type says null, and a JavaScript
   * caller that simply omits the field hands over undefined, which is not
   * null and would have dereferenced it one line later. The type system does
   * not reach the tests or the Worker's own JS.
   */
  if (seen && seen.offersActiveBefore > 0) {
    const share = seen.offersRemoved / seen.offersActiveBefore;
    if (seen.offersRemoved >= SHRINK_AT_LEAST && share >= SHRINK_SHARE) {
      const percent = (share * 100).toFixed(1);
      conditions.push({
        key: 'catalogue-shrank',
        kind: 'catalogue_shrank',
        /*
         * A WARNING, NOT CRITICAL, and the distinction is honest rather than
         * cautious. Nothing is broken that anyone here can fix: the provider
         * sent fewer rows and the pipeline did exactly as it was told. What
         * this says is "a human should look at why", which is what a warning
         * is for. Half the catalogue going is a different matter.
         */
        severity: share >= 0.5 ? 'critical' : 'warning',
        detail:
          `the import at ${seen.at} removed ${seen.offersRemoved} of ` +
          `${seen.offersActiveBefore} active offers (${percent}%), which every other ` +
          'signal reports as a successful cycle — ordinary churn here is under 3%',
      });
    }
  }

  /* ── selling under rights nobody has confirmed, or has confirmed are gone ── */
  for (const merchant of observation.merchants) {
    /*
     * CONFIRMED LOSS THAT IS STILL SELLING. The runner marks the row the
     * moment CJ says the rights are gone, but products only leave at the next
     * publication. Between those two moments the catalogue is offering goods
     * under rights we know we do not have, and that is the most serious thing
     * this file can say.
     */
    if (merchant.relationship !== 'approved' && merchant.activeOffers > 0) {
      conditions.push({
        key: `permission-lost-${merchant.id}`,
        kind: 'permission_stale',
        severity: 'critical',
        detail:
          `${merchant.id} is recorded as "${merchant.relationship}" and still has ` +
          `${merchant.activeOffers} active offer(s). Publication removes them at the next ` +
          'cycle; until then the catalogue is selling under rights we know are gone',
      });
      continue;
    }

    if (merchant.relationship !== 'approved') continue;

    /*
     * APPROVED, BUT WHEN WAS THAT LAST TRUE? A null here is not a merchant
     * who failed a check — it is one nobody has ever checked, and saying
     * "never" is the whole point. Soundcore sat at a 27 November timestamp for
     * twenty-two days and no part of this system mentioned it.
     */
    const confirmed = merchant.verifiedAt === null ? null : Date.parse(merchant.verifiedAt);
    if (confirmed === null || !Number.isFinite(confirmed)) {
      conditions.push({
        key: `permission-unverified-${merchant.id}`,
        kind: 'permission_stale',
        severity: 'warning',
        detail:
          `${merchant.id} is marked approved but its approval has never been confirmed ` +
          `against the network (verified_at is ${merchant.verifiedAt === null ? 'null' : 'unreadable'})`,
      });
      continue;
    }

    const hours = (now.getTime() - confirmed) / 3_600_000;
    if (hours > PERMISSION_STALE_AFTER_HOURS) {
      conditions.push({
        key: `permission-stale-${merchant.id}`,
        kind: 'permission_stale',
        // A warning: unconfirmed is not withdrawn, and treating it as though
        // it were is the mistake the whole status vocabulary exists to avoid.
        severity: 'warning',
        detail:
          `${merchant.id} was last confirmed approved ${Math.floor(hours)}h ago ` +
          `(${merchant.verifiedAt}), past the ${PERMISSION_STALE_AFTER_HOURS}h threshold. ` +
          'The relationship may well be fine; what is certain is that nobody has checked',
      });
    }
  }

  return conditions;
}

/*
 * WHAT TO DO WITH THE CONCLUSIONS, also decided in a pure function.
 *
 * Raising is not the interesting part. The interesting parts are NOT raising
 * the same thing a hundred times, and noticing when something stops being
 * true — a watchdog that only ever shouts teaches people to stop listening,
 * and one that never says "it recovered" leaves them unable to tell a current
 * outage from last week's.
 */
export interface StoredAlert {
  readonly key: string;
  readonly resolvedAt: string | null;
  readonly seenCount: number;
}

export interface AlertPlan {
  /** Conditions seen for the first time, or seen again after resolving. */
  readonly raise: readonly AlertCondition[];
  /** Conditions still true: bump the counter, say nothing new. */
  readonly refresh: readonly AlertCondition[];
  /** Keys of open alerts whose condition is no longer true. */
  readonly resolve: readonly string[];
}

export function plan(
  conditions: readonly AlertCondition[],
  stored: readonly StoredAlert[],
): AlertPlan {
  const open = new Set(
    stored.filter((alert) => alert.resolvedAt === null).map((alert) => alert.key),
  );
  const current = new Set(conditions.map((condition) => condition.key));

  const raise: AlertCondition[] = [];
  const refresh: AlertCondition[] = [];
  for (const condition of conditions) {
    /*
     * OPEN means refresh; anything else means raise.
     *
     * "Anything else" covers both a condition never seen and one seen before
     * and RESOLVED, and they are deliberately the same case: a fault that
     * comes back is news. Treating a recurrence as a continuation would hide
     * a flapping pipeline behind one very old row whose first_seen_at says it
     * started last month.
     */
    if (open.has(condition.key)) refresh.push(condition);
    else raise.push(condition);
  }

  const resolve = [...open].filter((key) => !current.has(key));
  return { raise, refresh, resolve };
}

/* ───────────────────────── the database side ───────────────────────── */

/** The narrow slice of D1 this needs, so the logic above stays testable. */
interface Db {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      first<T>(): Promise<T | null>;
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<unknown>;
    };
    first<T>(): Promise<T | null>;
    all<T>(): Promise<{ results: T[] }>;
    run(): Promise<unknown>;
  };
}

/*
 * HOW LONG A DEPLOY MAY STAY OPEN. The deploy lock expires after 20 minutes,
 * so anything still `started` after thirty is not a deploy in progress.
 */
export /*
 * HOW LONG THE WATCHDOG MAY BE SILENT before its silence is itself a fault.
 *
 * The cron is hourly. One missed run is not proof of anything — Cloudflare
 * states that scheduled invocation is best-effort, and a single skew would
 * otherwise cry wolf every week. Two consecutive misses is not weather.
 *
 * On 26 December 2026 the gap was two hours and five minutes, and this
 * threshold is set below it deliberately: the number is chosen so that the
 * outage that prompted it would be caught, not so that it reads well.
 */
const WATCHDOG_SILENT_AFTER_MS = 135 * 60_000;

const UNFINISHED_DEPLOY_AFTER_MS = 30 * 60_000;

export async function observe(
  db: Db,
  now: Date = new Date(),
  priorRun: PriorRun | null = null,
): Promise<PipelineObservation> {
  const cycle = await db
    .prepare(
      `SELECT started_at, outcome FROM catalog_sync_cycle
        WHERE trigger = 'scheduled' ORDER BY started_at DESC LIMIT 1`,
    )
    .first<{ started_at: string; outcome: PipelineObservation['lastScheduledOutcome'] }>();

  /*
   * Only sources that are SUPPOSED to be running. A disabled source is
   * configuration and a paused one is a deliberate operator action with a
   * recorded reason; alerting on either would be alerting on a decision
   * somebody already made.
   */
  const sources = await db
    .prepare(
      `SELECT id, consecutive_failures, last_failure_reason
         FROM catalog_feed_source WHERE enabled = 1 AND paused = 0`,
    )
    .all<{ id: string; consecutive_failures: number; last_failure_reason: string | null }>();

  /*
   * The newest APPLIED import. A skipped one (unchanged content hash) removes
   * nothing and reports zeroes, so judging on it would answer "did the
   * catalogue shrink?" with the result of a run that did not look.
   */
  const imported = await db
    .prepare(
      `SELECT started_at, offers_removed, offers_added, offers_updated, offers_unchanged
         FROM catalog_import_run
        WHERE status = 'applied'
          AND (offers_added + offers_removed + offers_updated + offers_unchanged) > 0
        ORDER BY started_at DESC LIMIT 1`,
    )
    .first<{
      started_at: string;
      offers_removed: number | null;
      offers_added: number | null;
      offers_updated: number | null;
      offers_unchanged: number | null;
    }>();

  /*
   * The denominator is what was active BEFORE the import, reconstructed from
   * the run's own counters: everything it touched and kept, plus what it took
   * away.
   *
   * NOT `rows_total`, even though that column now gets written. It is NULL on
   * every run recorded before the store was fixed, so a watchdog that
   * preferred it would read NULL as zero and conclude "nothing was active, so
   * nothing can have shrunk" — silence that looks exactly like health. And it
   * is the wrong number anyway: rows_total is how many rows the PROVIDER
   * sent, while the question here is how much of OUR catalogue went away.
   * Those differ by the quarantined rows and by anything the feed added.
   */
  /*
   * Merchants whose permission matters right now. A merchant with no active
   * offers and no approval is dormant configuration, not a risk.
   */
  const merchants = await db
    .prepare(
      `SELECT m.id,
              m.relationship,
              m.verified_at,
              (SELECT COUNT(*) FROM catalog_merchant_offer AS o
                WHERE o.merchant_id = m.id AND o.state = 'active') AS active_offers
         FROM catalog_merchant AS m
        WHERE m.relationship = 'approved'
           OR EXISTS (SELECT 1 FROM catalog_merchant_offer AS o2
                       WHERE o2.merchant_id = m.id AND o2.state = 'active')
        ORDER BY m.id`,
    )
    .all<{
      id: string;
      relationship: string;
      verified_at: string | null;
      active_offers: number;
    }>();

  /*
   * IDENTITY SWAPS BETWEEN THE TWO NEWEST GENERATIONS.
   *
   * Joined on TITLE, not on a slug stem, because the slug is truncated and
   * two genuinely different products can share a truncated stem. An exact
   * title match between a product_id that left and one that arrived in the
   * same transition is the signature of a GTIN change on an otherwise
   * unchanged listing.
   *
   * Measured against production on 26 Dec 2026: this query returns the one
   * real P20i swap and NOTHING on the stable 43→44 transition, across 249
   * candidates. A query that cannot tell a quiet day from a loud one is
   * worse than none, so both directions were checked before it shipped.
   *
   * Only the two newest generations are compared. The candidate table keeps
   * a handful of generations, so this answers "did identity move in the last
   * cycle", not "has it ever moved".
   */
  const swaps = await db
    .prepare(
      `WITH gens AS (
         SELECT DISTINCT generation FROM catalog_publication_candidate
          ORDER BY generation DESC LIMIT 2
       ),
       newest AS (SELECT MAX(generation) AS g FROM gens),
       prev   AS (SELECT MIN(generation) AS g FROM gens)
       SELECT v.product_id AS gone, a.product_id AS arrived, v.title AS title
         FROM catalog_publication_candidate AS v
         JOIN catalog_publication_candidate AS a
           ON a.title = v.title AND a.product_id <> v.product_id
        WHERE v.generation = (SELECT g FROM prev)
          AND a.generation = (SELECT g FROM newest)
          AND (SELECT g FROM prev) <> (SELECT g FROM newest)
          AND v.product_id NOT IN
              (SELECT product_id FROM catalog_publication_candidate
                WHERE generation = (SELECT g FROM newest))
          AND a.product_id NOT IN
              (SELECT product_id FROM catalog_publication_candidate
                WHERE generation = (SELECT g FROM prev))
        ORDER BY v.product_id`,
    )
    .all<{ gone: string; arrived: string; title: string }>();

  /*
   * DEPLOYS THAT OPENED A LEDGER ROW AND NEVER CLOSED IT.
   *
   * Matched on (worker, git_sha) with a LATER id carrying any outcome other
   * than 'started'. Not on id alone: the same sha is deployed more than once
   * (twice today), and not on worker alone: a later deploy of a DIFFERENT
   * commit must not be read as closing an earlier one.
   *
   * A grace period, because a row is legitimately `started` while a deploy
   * is running. Thirty minutes is longer than the deploy lock's own 20, so
   * a deploy in progress is never reported as abandoned.
   *
   * Measured against production on 27 Dec 2026: exactly one row, id 49,
   * `web` at 2026-12-20T02:51 — unreconciled for a week with nothing
   * looking at it.
   */
  const unfinished = await db
    .prepare(
      /*
       * ONE GROUPED PASS, NOT A SCAN PER CANDIDATE.
       *
       * This was a correlated NOT EXISTS, re-evaluated for every 'started'
       * row. Measured on production 2026-12-29 with wrangler d1 insights:
       * 8,921 rows read per call over 17 calls in a rolling day, against a
       * catalog_deployment table of 244 rows — 36 times the table, to
       * answer a question whose answer was zero. Second only to the price
       * drops query, which had the same shape.
       *
       * Rewritten as a LEFT JOIN onto the highest terminal id per
       * (worker, git_sha). Same measurement after: 910 rows, 0.56 ms.
       *
       *     before   8,921 rows   3.74 ms
       *     after      910 rows   0.56 ms      -89.8%
       *
       * It is equivalent and not merely similar. NOT EXISTS(t with
       * t.id > s.id) is exactly "no terminal row is newer", which is
       * MAX(t.id) IS NULL OR MAX(t.id) < s.id. The ids cannot be equal:
       * s is 'started' and every t is not.
       */
      `SELECT s.id AS id, s.worker AS worker, s.git_sha AS sha, s.recorded_at AS at
         FROM catalog_deployment AS s
         LEFT JOIN (
               SELECT worker, git_sha, MAX(id) AS closed_id
                 FROM catalog_deployment
                WHERE outcome <> 'started'
                GROUP BY worker, git_sha
              ) AS c ON c.worker = s.worker AND c.git_sha = s.git_sha
        WHERE s.outcome = 'started'
          AND s.recorded_at < ?
          AND (c.closed_id IS NULL OR c.closed_id < s.id)
        ORDER BY s.id`,
    )
    .bind(new Date(now.getTime() - UNFINISHED_DEPLOY_AFTER_MS).toISOString())
    .all<{ id: number; worker: string; sha: string; at: string }>();

  const removed = Number(imported?.offers_removed ?? 0);
  const before =
    removed + Number(imported?.offers_updated ?? 0) + Number(imported?.offers_unchanged ?? 0);

  return {
    lastScheduledCycleAt: cycle?.started_at ?? null,
    priorRun,
    lastScheduledOutcome: cycle?.outcome ?? null,
    lastImport:
      imported === null
        ? null
        : { at: imported.started_at, offersRemoved: removed, offersActiveBefore: before },
    sources: sources.results.map((row) => ({
      id: row.id,
      consecutiveFailures: Number(row.consecutive_failures ?? 0),
      lastFailureReason: row.last_failure_reason,
    })),
    unfinishedDeploys: unfinished.results.map((row) => ({
      id: Number(row.id),
      worker: String(row.worker),
      sha: String(row.sha),
      at: String(row.at),
    })),
    identitySwaps: swaps.results.map((row) => ({
      gone: String(row.gone),
      arrived: String(row.arrived),
      title: String(row.title),
    })),
    merchants: merchants.results.map((row) => ({
      id: row.id,
      relationship: String(row.relationship),
      verifiedAt: row.verified_at,
      activeOffers: Number(row.active_offers ?? 0),
    })),
  };
}

/*
 * THE WATCHDOG'S OWN PULSE.
 *
 * When the pipeline is healthy this Worker writes no alert, so an empty
 * `catalog_alert` means either "checked, all well" or "this Worker has not
 * run since November" — AND THOSE ARE NOT THE SAME THING. That is precisely
 * the failure the watchdog exists to catch, turned on itself.
 *
 * Measured on 11 Dec 2026: the alert table was legitimately empty and there
 * was no way to tell from the data whether the 16:41 check had happened.
 *
 * Recorded AFTER the alert writes, deliberately. A heartbeat stamped before
 * the work would report a living watchdog whose writes were failing.
 */
/*
 * WHAT THE CONTENT AUDIT DID, WHERE SOMEONE CAN SEE IT.
 *
 * The audit logs one line per run, and that line exists only while
 * somebody is tailing the Worker. An attempt to tail it timed out before
 * it ever attached, which left no way to tell "the audit ran and found
 * nothing" apart from "the audit is not running at all" — both are
 * silence.
 *
 * NULL means a build that predates the audit, which is a third state
 * again, and the reason this is not a boolean.
 */
export interface AuditEvidence {
  readonly outcome: 'audited' | 'failed';
  readonly pages: number;
  readonly contradictions: number;
}

/*
 * A RUN IS STARTING. Written FIRST, before any work, so the schedule firing
 * is recorded even when everything after it throws.
 *
 * It deliberately does NOT touch `last_checked_at`: that column means "the
 * last run that completed", and a run that is only beginning has completed
 * nothing. Advancing it here is what would make a failing watchdog look
 * alive — the fault the original design was careful to avoid, and which this
 * keeps avoiding while still proving the cron fired.
 */
/*
 * READ THE PREVIOUS RUN, before `recordRunStarted` overwrites it.
 *
 * Order matters and cannot be rearranged: `recordRunStarted` sets
 * `outcome = 'started'` for THIS run, so after it the previous run's ending
 * is unrecoverable. The one thing it deliberately leaves alone is
 * `last_checked_at`, which is why freshness survives into `observe`.
 *
 * A database older than migration 0022 has no `started_at`, so this returns
 * what it can rather than throwing — a watchdog that refuses to run because
 * its self-check is unavailable is worse than one that runs without it.
 */
export async function readPriorRun(db: Db): Promise<PriorRun | null> {
  try {
    const row = await db
      .prepare(
        `SELECT last_checked_at, started_at, outcome, failure_detail
           FROM catalog_watchdog_run WHERE id = 1`,
      )
      .first<{
        last_checked_at: string | null;
        started_at: string | null;
        outcome: PriorRun['outcome'];
        failure_detail: string | null;
      }>();
    if (!row) return null;
    return {
      completedAt: row.last_checked_at ?? null,
      startedAt: row.started_at ?? null,
      outcome: row.outcome ?? null,
      failureDetail: row.failure_detail ?? null,
    };
  } catch {
    return null;
  }
}

export async function recordRunStarted(db: Db, now: Date): Promise<void> {
  await db
    .prepare(
      `INSERT INTO catalog_watchdog_run (id, started_at, last_checked_at, finished_at, outcome)
       VALUES (1, ?1, ?1, NULL, 'started')
       ON CONFLICT (id) DO UPDATE SET
         started_at = excluded.started_at,
         finished_at = NULL,
         outcome = 'started',
         failure_detail = NULL`,
    )
    .bind(now.toISOString())
    .run();
}

/*
 * A RUN HAS FAILED. The whole point of this change: two runs threw on
 * 26-27 December and the database said nothing at all, so a Worker killed on
 * arrival was indistinguishable from a cron that had stopped.
 *
 * `last_checked_at` is left where it was. Freshness must go stale when runs
 * stop completing — that staleness IS the signal, and writing it here would
 * erase it.
 */
export async function recordRunFailed(db: Db, now: Date, detail: string): Promise<void> {
  await db
    .prepare(
      `UPDATE catalog_watchdog_run
          SET finished_at = ?, outcome = 'failed', failure_detail = ?
        WHERE id = 1`,
    )
    .bind(now.toISOString(), detail.slice(0, 500))
    .run();
}

export async function recordHeartbeat(
  db: Db,
  now: Date,
  open: number,
  outcome: 'checked' | 'refused',
  audit: AuditEvidence | null = null,
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO catalog_watchdog_run
         (id, started_at, last_checked_at, finished_at, conditions_open, outcome,
          audit_outcome, audit_pages, audit_contradictions)
       VALUES (1, ?1, ?1, ?1, ?2, ?3, ?4, ?5, ?6)
       ON CONFLICT (id) DO UPDATE SET
         finished_at = excluded.last_checked_at,
         failure_detail = NULL,
         last_checked_at = excluded.last_checked_at,
         conditions_open = excluded.conditions_open,
         outcome = excluded.outcome,
         audit_outcome = excluded.audit_outcome,
         audit_pages = excluded.audit_pages,
         audit_contradictions = excluded.audit_contradictions`,
    )
    .bind(
      now.toISOString(),
      open,
      outcome,
      audit === null ? null : audit.outcome,
      audit === null ? null : audit.pages,
      audit === null ? null : audit.contradictions,
    )
    .run();
}

export interface WatchdogResult {
  readonly raised: readonly AlertCondition[];
  readonly refreshed: number;
  readonly resolved: readonly string[];
  readonly open: number;
}

/** Runs a check and records what it found. Returns what changed. */
export async function runWatchdog(
  db: Db,
  now: Date,
  /*
   * Findings from checks that need more than this database — today the
   * content audit, which fetches the live pages. They are MERGED here
   * rather than alerted on separately, so there is one place that decides
   * what is new, what is still true and what has gone away. A second
   * alerting path beside this one is how an alert ends up delivered twice
   * and resolved never.
   */
  extra: readonly AlertCondition[] = [],
  /* Recorded alongside the heartbeat, so a clean run proves it looked. */
  audit: AuditEvidence | null = null,
  /*
   * THE PREVIOUS RUN, which only the caller can supply: by the time this
   * function is reached, `recordRunStarted` has already overwritten the row
   * with this run. Defaulting to null keeps every existing caller working and
   * simply declines to check — silently skipping the check is acceptable,
   * silently reporting a healthy watchdog is not, and null does the first.
   */
  priorRun: PriorRun | null = null,
): Promise<WatchdogResult> {
  const stamp = now.toISOString();
  /*
   * The watchdog's own clock, not the wall clock: the grace period for an
   * unfinished deploy is measured from the moment this run claims to be.
   */
  const observation = await observe(db, now, priorRun);
  const conditions = [...assess(observation, now), ...extra];

  const stored = await db
    .prepare('SELECT key, resolved_at, seen_count FROM catalog_alert')
    .all<{ key: string; resolved_at: string | null; seen_count: number }>();

  const decided = plan(
    conditions,
    stored.results.map((row) => ({
      key: row.key,
      resolvedAt: row.resolved_at,
      seenCount: Number(row.seen_count ?? 0),
    })),
  );

  for (const condition of decided.raise) {
    /*
     * UPSERT that RESETS the history, because a recurrence is a new episode.
     * `first_seen_at` has to move or "this has been broken since November"
     * would be said about a fault that recovered in November and came back
     * this morning. `notified_at` is cleared for the same reason: this
     * episode has not been delivered anywhere yet.
     */
    await db
      .prepare(
        `INSERT INTO catalog_alert
           (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail, notified_at)
         VALUES (?,?,?,?,?,1,NULL,?,NULL)
         ON CONFLICT (key) DO UPDATE SET
           kind = excluded.kind,
           severity = excluded.severity,
           first_seen_at = excluded.first_seen_at,
           last_seen_at = excluded.last_seen_at,
           seen_count = 1,
           resolved_at = NULL,
           detail = excluded.detail,
           notified_at = NULL`,
      )
      .bind(condition.key, condition.kind, condition.severity, stamp, stamp, condition.detail)
      .run();
  }

  for (const condition of decided.refresh) {
    /*
     * ESCALATION IS NEWS. A warning that becomes critical has not been
     * delivered as a critical, so the CASE below clears notified_at and lets
     * it go out again. Every SET expression in an UPDATE reads the OLD row,
     * so the bare `severity` inside the CASE is the severity before this
     * update — that is what makes the comparison mean "it rose". A
     * de-escalation deliberately does not re-notify: nobody needs paging
     * because something got better.
     *
     * The detail is refreshed too: "14.2 hours ago" stops being true an hour
     * later, and a stale number in an open alert is how someone concludes the
     * watchdog is not running either.
     */
    await db
      .prepare(
        `UPDATE catalog_alert
            SET last_seen_at = ?,
                seen_count = seen_count + 1,
                severity = ?,
                detail = ?,
                notified_at = CASE
                  WHEN ? = 'critical' AND severity <> 'critical' THEN NULL
                  ELSE notified_at
                END
          WHERE key = ?`,
      )
      .bind(stamp, condition.severity, condition.detail, condition.severity, condition.key)
      .run();
  }

  for (const key of decided.resolve) {
    /*
     * Resolved, not deleted. How long a fault lasted is the question asked
     * immediately afterwards, and a deleted row cannot answer it.
     */
    await db
      .prepare('UPDATE catalog_alert SET resolved_at = ?, last_seen_at = ? WHERE key = ?')
      .bind(stamp, stamp, key)
      .run();
  }

  const openRow = await db
    .prepare('SELECT COUNT(*) AS n FROM catalog_alert WHERE resolved_at IS NULL')
    .first<{ n: number }>();

  const open = Number(openRow?.n ?? 0);

  /*
   * Last, after every alert write above has succeeded. If one of them threw,
   * this line is never reached and the heartbeat goes stale — which is the
   * signal, not a loss.
   */
  await recordHeartbeat(db, now, open, 'checked', audit);

  return {
    raised: decided.raise,
    refreshed: decided.refresh.length,
    resolved: decided.resolve,
    open,
  };
}

/*
 * WHICH DATABASE AM I BOUND TO.
 *
 * Lives here rather than inside each Worker because two implementations of
 * this question is one of them being wrong: every scheduled Worker in this
 * account refuses to act unless the bound database identifies itself, and a
 * copy of the check that drifts is a Worker that runs the production
 * schedule against staging — or imports staging fixtures into production.
 */
export async function boundEnvironment(db: Db): Promise<string | null> {
  const row = await db
    .prepare('SELECT environment FROM catalog_automation_config WHERE id = 1')
    .first<{ environment: string | null }>();
  return row?.environment ?? null;
}
