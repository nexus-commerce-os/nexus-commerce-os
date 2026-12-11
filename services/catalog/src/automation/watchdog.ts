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
export interface PipelineObservation {
  /** The newest SCHEDULED cycle, or null when there has never been one. */
  readonly lastScheduledCycleAt: string | null;
  /** The outcome of that cycle. */
  readonly lastScheduledOutcome: 'ran' | 'paused' | 'budget_exhausted' | 'failed' | null;
  /** Enabled, unpaused sources and how many times each has failed in a row. */
  readonly sources: readonly {
    readonly id: string;
    readonly consecutiveFailures: number;
    readonly lastFailureReason: string | null;
  }[];
}

export interface AlertCondition {
  readonly key: string;
  readonly kind: 'missed_cron' | 'cycle_failed' | 'source_failing';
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
 * Three consecutive failures, not one. A single failed retrieval is routine —
 * a provider's export is briefly absent, a request times out — and the
 * pipeline already retries. Three in a row is a pattern, and on a twice-daily
 * schedule it means a day and a half of a merchant's prices going stale.
 */
export const SOURCE_FAILING_AFTER = 3;

/** What is wrong right now, as judged from what could be observed. */
export function assess(observation: PipelineObservation, now: Date): readonly AlertCondition[] {
  const conditions: AlertCondition[] = [];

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

export async function observe(db: Db): Promise<PipelineObservation> {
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

  return {
    lastScheduledCycleAt: cycle?.started_at ?? null,
    lastScheduledOutcome: cycle?.outcome ?? null,
    sources: sources.results.map((row) => ({
      id: row.id,
      consecutiveFailures: Number(row.consecutive_failures ?? 0),
      lastFailureReason: row.last_failure_reason,
    })),
  };
}

export interface WatchdogResult {
  readonly raised: readonly AlertCondition[];
  readonly refreshed: number;
  readonly resolved: readonly string[];
  readonly open: number;
}

/** Runs a check and records what it found. Returns what changed. */
export async function runWatchdog(db: Db, now: Date): Promise<WatchdogResult> {
  const stamp = now.toISOString();
  const observation = await observe(db);
  const conditions = assess(observation, now);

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
     * The detail is refreshed too: "14.2 hours ago" stops being true an hour
     * later, and a stale number in an open alert is how someone concludes the
     * watchdog is not running either.
     */
    await db
      .prepare(
        `UPDATE catalog_alert
            SET last_seen_at = ?, seen_count = seen_count + 1, severity = ?, detail = ?
          WHERE key = ?`,
      )
      .bind(stamp, condition.severity, condition.detail, condition.key)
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

  return {
    raised: decided.raise,
    refreshed: decided.refresh.length,
    resolved: decided.resolve,
    open: Number(openRow?.n ?? 0),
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
