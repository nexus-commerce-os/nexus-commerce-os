/*
 * THE WATCHDOG. ASKS WHETHER THE PIPELINE IS STILL RUNNING, FROM OUTSIDE IT.
 *
 * `catalog_sync_cycle` records what every cycle did, which answers "did it
 * run, and what did it do?" for anyone who looks. Nobody looks at 02:17.
 *
 * And no record the runner writes can answer the failure that matters most: A
 * CYCLE THAT NEVER HAPPENED. A scheduler that stops firing writes nothing,
 * and a missing row is indistinguishable from a quiet day — the record of a
 * Worker that died three weeks ago looks exactly like one that ran and found
 * nothing to do. Every check the pipeline had was a check on work it did.
 *
 * WHAT "INDEPENDENT" HONESTLY MEANS. A separate Worker, a separate cron, a
 * separate deploy: this does not depend on the runner's code, its schedule or
 * its success. It DOES share the database, so it cannot detect "D1 is
 * unreachable" — D1 would be unreachable to the watchdog too. That limit is
 * real and stated rather than papered over. What it can detect is the gap
 * that was previously invisible.
 *
 * NO `fetch` HANDLER, like the runner: a Worker without one has no HTTP
 * surface, so there is no unauthenticated endpoint here exposing which parts
 * of the pipeline are currently broken — which is exactly the thing an
 * attacker would most like to read.
 *
 * ITS OWN PULSE. When the pipeline is healthy this writes no alert, so an
 * empty alert table would mean either "checked, all well" or "this Worker has
 * not run since November" — the very ambiguity it was built to remove, turned
 * on itself. So every run also stamps one row in `catalog_watchdog_run`,
 * last, after the alert writes. Stale heartbeat, dead watchdog.
 *
 * WHERE THE ALERTS GO. Into `catalog_alert`, which persists them, and into
 * this Worker's own log. No delivery channel is wired up because adding one
 * would mean either a paid service or a destination only the founder can
 * supply; neither is something to invent. The detection, the de-duplication
 * and the recovery are all here and all tested, and SINCE 19 DECEMBER 2026 so
 * is the sending: set ALERT_WEBHOOK_URL and alerts go out. That sentence used
 * to say "configuring a destination later is a secret and not a rewrite" while
 * no sender existed, which made it false — setting the secret would have done
 * nothing. It is true now.
 */
import type {
  AuditEvidence,
  D1Like,
  EmailTransport,
  PriorRun,
} from '../../../services/catalog/dist/worker.js';
import {
  alertDestinationRef,
  AUDITED_PATHS,
  auditPublicClaims,
  catalogueTruth,
  identityConditions,
  readIdentityPairs,
  boundEnvironment,
  deliverAlerts,
  recordHeartbeat,
  recordRunFailed,
  readPriorRun,
  recordRunStarted,
  runWatchdog,
} from '../../../services/catalog/dist/worker.js';

interface Env {
  readonly CATALOG: D1Database;
  /*
   * Secrets are reached BY NAME FROM THE DATABASE, never by a name written
   * here. `catalog_automation_config.alert_webhook_ref` holds the name of the
   * secret that holds the destination, exactly as
   * `catalog_feed_source.credential_ref` does for feed credentials, and
   * `worker-entry-exports.test.mjs` enforces it: a Worker that names a secret
   * in its own source can drift from wherever that secret is really set.
   */
  readonly [secretName: string]: unknown;
}

const REQUIRED_ENVIRONMENT = 'production';

/*
 * The site this audit reads. It is written here rather than read from the
 * database because it is not a secret and not per-environment: the audit
 * exists to check THE PUBLIC SITE, and pointing it somewhere else would
 * make a clean result meaningless.
 */
const PUBLIC_ORIGIN = 'https://honesttotal.com';

/*
 * A plain client name. Our own crawler should be identifiable in our own
 * logs, and it carries nothing about the founder or the project.
 */
const AUDIT_AGENT = 'HonestTotal-content-audit/1.0';

/** One structured line per check: what it found, never anything secret. */
function log(line: Record<string, unknown>): void {
  console.log(JSON.stringify(line));
}

/*
 * THE EMAIL BINDING, kept at the edge of the Worker on purpose.
 *
 * `cloudflare:email` exists only inside a Worker runtime, and
 * `alert-delivery.ts` is built into the web lineage too, where importing it
 * would produce the `undefined` that INC-0001 is about. So the Worker owns
 * the module and the binding; the delivery module owns the message and every
 * decision about whether to send it.
 */
interface SendEmailBinding {
  send(message: unknown): Promise<void>;
}

function hasEmailBinding(env: Record<string, unknown>): boolean {
  const binding = env.ALERT_EMAIL as SendEmailBinding | undefined;
  return typeof binding?.send === 'function';
}

/*
 * The sender address. It need not be a mailbox that exists — Cloudflare
 * requires only that the domain is one of the account's — and it is written
 * to be obviously unattended.
 */
const ALERT_FROM = 'watchdog@honesttotal.com';

function emailTransport(env: Record<string, unknown>): EmailTransport | undefined {
  const binding = env.ALERT_EMAIL as SendEmailBinding | undefined;
  if (typeof binding?.send !== 'function') return undefined;
  /*
   * No hidden default. An address missing from the configuration means the
   * transport does not exist, which shows up in the log as a binding present
   * with nowhere to send — a fault someone can see. A constant compiled in
   * here would instead be a second place the address lives, and the two
   * would drift.
   */
  const to = typeof env.ALERT_EMAIL_TO === 'string' ? env.ALERT_EMAIL_TO : '';
  if (to === '') return undefined;
  return {
    from: ALERT_FROM,
    to,
    send: async (message) => {
      const { EmailMessage } = await import('cloudflare:email');
      await binding.send(new EmailMessage(message.from, message.to, message.raw));
    },
  };
}

export default {
  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    const at = new Date(event.scheduledTime).toISOString();
    const db = env.CATALOG as unknown as D1Like;

    /*
     * THE SCHEDULE FIRED. Written before anything else, because on
     * 26-27 December two runs threw before reaching the heartbeat and the
     * database could not tell a Worker killed on arrival from a cron that
     * had stopped. Those need opposite responses.
     *
     * Its own failure is logged, not thrown: if D1 is unreachable there is
     * nowhere to record anything, and the run should still try the work.
     */
    /*
     * Null means "not read", not "nothing was there". A failed read must not
     * look like a clean previous run, so the self-check declines rather than
     * reassures.
     */
    let priorRun: PriorRun | null = null;
    try {
      /*
       * READ BEFORE WRITING. `recordRunStarted` sets this run's outcome to
       * 'started', which destroys the only record of how the previous run
       * ended. The read has to come first or the self-check has nothing to
       * look at.
       */
      priorRun = await readPriorRun(db);
      await recordRunStarted(db, new Date(event.scheduledTime));
    } catch (error) {
      log({ at, cron: event.cron, outcome: 'start-mark-failed', detail: (error as Error).message });
    }

    /*
     * The same environment check the runner makes, for the same reason: this
     * Worker's name says production, and a copy-pasted staging database id
     * would have it watching a pipeline nobody is relying on while the real
     * one fails unobserved.
     */
    let environment: string | null;
    try {
      environment = await boundEnvironment(db);
    } catch (error) {
      log({
        at,
        cron: event.cron,
        outcome: 'refused',
        detail: `cannot read the environment: ${(error as Error).message}`,
      });
      /*
       * This path used to return leaving nothing behind at all: one transient
       * D1 read could make a whole run vanish. It is a failure, not a
       * refusal — the environment is unknown, not wrong.
       */
      try {
        await recordRunFailed(
          db,
          new Date(event.scheduledTime),
          `cannot read the environment: ${(error as Error).message}`,
        );
      } catch {
        /* Already logged above; D1 is the thing that is failing. */
      }
      return;
    }

    if (environment !== REQUIRED_ENVIRONMENT) {
      log({
        at,
        cron: event.cron,
        outcome: 'refused',
        detail: `the bound database says environment=${String(environment)}`,
      });
      /*
       * A refusal still counts as a pulse, and it is recorded in whichever
       * database this Worker is actually bound to. Someone reading the
       * staging database then sees that the watchdog ran and declined; and if
       * production was mis-bound, ITS heartbeat goes stale, which is the
       * signal. Its own failure must not mask the refusal above, so it is
       * logged rather than thrown.
       */
      try {
        await recordHeartbeat(db, new Date(event.scheduledTime), 0, 'refused');
      } catch (error) {
        log({
          at,
          cron: event.cron,
          outcome: 'heartbeat-failed',
          detail: (error as Error).message,
        });
      }
      return;
    }

    /*
     * DOES THE SITE STILL SAY WHAT IS TRUE?
     *
     * Four public claims were wrong at once on 2026-12-20, and every one
     * had been true when it shipped — the catalogue moved underneath prose
     * that was accurate at the time. Nothing in the source was wrong, so
     * no unit test could have caught it; only a check that runs BETWEEN
     * deploys can.
     *
     * It fetches the live pages, not the repository, so a stale deploy is
     * itself a finding instead of being invisible.
     *
     * ITS OWN FAILURE IS A FINDING, NOT A PASS. If the truth cannot be
     * established — mid-publication, say — that is raised as a condition
     * and the pipeline checks below still run. An audit that returned
     * "nothing wrong" because it could not look would be the fifth false
     * claim in this list.
     */
    let claims: Awaited<ReturnType<typeof auditPublicClaims>> = [];
    let evidence: AuditEvidence = { outcome: 'failed', pages: 0, contradictions: 0 };
    try {
      claims = await auditPublicClaims({
        origin: PUBLIC_ORIGIN,
        fetcher: (url) => fetch(url, { headers: { 'user-agent': AUDIT_AGENT } }),
        truth: await catalogueTruth(db),
      });
      evidence = {
        outcome: 'audited',
        pages: AUDITED_PATHS.length,
        contradictions: claims.length,
      };
      log({ at, cron: event.cron, outcome: 'audited', contradictions: claims.length });
    } catch (error) {
      claims = [
        {
          key: 'claim:audit-failed',
          kind: 'claim_contradicted',
          severity: 'warning',
          detail: `the content audit could not run: ${(error as Error).message}`,
        },
      ];
      log({ at, cron: event.cron, outcome: 'audit-failed', detail: (error as Error).message });
    }

    /*
     * PRODUCTS PUBLISHED UNDER TWO IDENTITIES.
     *
     * Wrapped exactly as the audit above is, and for the reason INC-0019
     * taught: a throw anywhere before `recordHeartbeat` loses the whole
     * cycle, so the watchdog stops reporting at all because one of its
     * checks could not run. A check that cannot run must say so and let the
     * others finish.
     */
    let identity: Awaited<ReturnType<typeof identityConditions>> = [];
    try {
      const pairs = await readIdentityPairs(db);
      identity = identityConditions(pairs);
      log({
        at,
        cron: event.cron,
        outcome: 'identity-read',
        pairs: pairs.findings.length,
        oscillating: pairs.findings.filter((f) => f.oscillating).length,
        ambiguous: pairs.findings.filter((f) => f.confidence === 'ambiguous').length,
        generations: pairs.generationsExamined,
      });
    } catch (error) {
      identity = [
        {
          key: 'identity-check-failed',
          kind: 'identity_swapped',
          severity: 'warning',
          detail: `the identity evidence check could not run: ${(error as Error).message}`,
        },
      ];
      log({ at, cron: event.cron, outcome: 'identity-failed', detail: (error as Error).message });
    }

    try {
      const result = await runWatchdog(
        db,
        new Date(event.scheduledTime),
        [...claims, ...identity],
        evidence,
        priorRun,
      );
      log({
        at,
        cron: event.cron,
        outcome: 'checked',
        raised: result.raised.map((condition) => condition.key),
        refreshed: result.refreshed,
        resolved: result.resolved,
        open: result.open,
        /*
         * The details of what was raised go in the log as well as the table.
         * A watchdog whose findings are only in a database nobody can reach
         * yet has found nothing, as far as anyone is concerned.
         */
        detail: result.raised.map((condition) => condition.detail),
      });

      /*
       * DELIVERY, after recording and never instead of it. A destination that
       * rejects the POST must not cost us the row that says what was wrong,
       * so this runs last and its own failure is logged, not thrown.
       */
      const ref = await alertDestinationRef(db);
      const destination = ref === null ? undefined : env[ref];
      const delivery = await deliverAlerts(
        db,
        new Date(event.scheduledTime),
        typeof destination === 'string' ? destination : undefined,
        undefined,
        emailTransport(env),
      );
      log({
        at,
        cron: event.cron,
        outcome: 'delivery',
        status: delivery.status,
        delivered: delivery.delivered,
        /*
         * The NAME of the secret, which is configuration and safe to log, and
         * whether a value was actually found under it — the two are different
         * failures and `no-destination` alone cannot tell them apart.
         */
        destinationRef: ref ?? '(catalog_automation_config.alert_webhook_ref is null)',
        secretPresent: typeof destination === 'string' && destination !== '',
        /*
         * Whether the binding was there at all. `no-destination` cannot tell
         * "no binding" from "binding present, nothing to send", and those are
         * a configuration fault and a quiet hour.
         */
        emailBinding: hasEmailBinding(env),
        /* Never the URL: the detail strings are written not to contain it. */
        detail: delivery.detail,
      });
    } catch (error) {
      /*
       * A watchdog that fails silently is worse than none, because the
       * absence of alerts then means nothing at all.
       */
      log({
        at,
        cron: event.cron,
        outcome: 'failed',
        detail: (error as Error).message,
      });
      /*
       * AND IN THE DATABASE, not only the log. A log line is visible to
       * whoever happens to be tailing at that second; this outage was found
       * by catching one live, two hours and two silent runs late.
       *
       * `last_checked_at` is deliberately left stale — freshness going stale
       * is the signal, and writing it here would erase it.
       */
      try {
        await recordRunFailed(db, new Date(event.scheduledTime), (error as Error).message);
      } catch (writeError) {
        log({
          at,
          cron: event.cron,
          outcome: 'failure-mark-failed',
          detail: (writeError as Error).message,
        });
      }
      throw error;
    }
  },
};
