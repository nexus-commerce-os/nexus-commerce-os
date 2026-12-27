/*
 * THE PRODUCTION CATALOGUE CYCLE, ON A SCHEDULE AND NOTHING ELSE.
 *
 * One handler. No `fetch`, deliberately: a Worker with no fetch handler has
 * no HTTP surface, so there is no administrative endpoint here to leave
 * unauthenticated and no fixture endpoint to serve synthetic data from a
 * production-named Worker. Everything a human needs to see about these runs
 * is already in `catalog_sync_cycle` and in the dashboard that reads it.
 *
 * WHAT IT RUNS. `runSyncCycle` — the same function the staging Worker has run
 * twice a day since 26-Nov, which retrieves every due source, imports,
 * classifies, matches and (when `auto_publish` is set) publishes a new
 * generation. Not a production-specific copy of it: a second implementation
 * of the eligibility rules is exactly how an unapproved merchant reaches the
 * public.
 */
import type { D1Like } from '../../../services/catalog/dist/worker.js';
import {
  assessImagePermission,
  boundEnvironment,
  cleanSecret,
  describeCommissionReport,
  recordCommissionReportSql,
  fetchCommissionReport,
  fetchProgramTerms,
  isConfirmedLoss,
  runSyncCycle,
  verifyAdvertiserRelationship,
} from '../../../services/catalog/dist/worker.js';

interface Env {
  readonly CATALOG: D1Database;
  /*
   * Feed credentials, by the NAME a `catalog_feed_source` row gives in its
   * `credential_ref`. They are Worker secrets and are read through the index
   * signature below rather than named here, because which ones exist is a
   * deployment fact and not a compile-time one — adding a merchant must not
   * require editing this file.
   */
  readonly [secret: string]: unknown;
}

/** What the bound database must say about itself before anything runs. */
const REQUIRED_ENVIRONMENT = 'production';

/*
 * The publisher's own CJ company id — an account identifier, not a secret,
 * and already in the feed config. The token that authorises a call with it is
 * the secret, and that stays in the secret store.
 */
const PUBLISHER_CID = '8038031';

/*
 * THE BINDING IS CHECKED, NOT ASSUMED.
 *
 * This Worker's name says production and its cron writes to whatever database
 * is bound to CATALOG. A copy-pasted database id in wrangler.toml would
 * therefore run the production schedule against staging — or, far worse, let
 * a Worker that believes it is staging import fixture merchants into
 * production. `catalog_automation_config.environment` is the row the
 * scheduler already uses to refuse fixture sources, so it is the right thing
 * to agree with, and disagreeing with it is a refusal rather than a warning.
 */

/** One structured line per cycle: what happened, never what was in the feed. */
function log(line: Record<string, unknown>): void {
  console.log(JSON.stringify(line));
}

/**
 * The secret name an enabled CJ feed source declares. Null when no such source
 * exists, which is a different thing from a missing secret and is reported as
 * such: a publisher with no CJ feed has no CJ commissions to ask about.
 */
async function cjCredentialRef(db: D1Like): Promise<string | null> {
  const row = await db
    .prepare(
      `SELECT credential_ref
         FROM catalog_feed_source
        WHERE enabled = 1 AND credential_ref IS NOT NULL AND id LIKE 'cj-%'
        ORDER BY id
        LIMIT 1`,
    )
    .first<{ credential_ref: string | null }>();
  const ref = row?.credential_ref ?? null;
  // A name without the shape of an identifier is not used to index the
  // environment. Nothing here should be able to reach another binding.
  return ref !== null && /^[A-Z][A-Z0-9_]*$/.test(ref) ? ref : null;
}

export default {
  async scheduled(event: ScheduledController, env: Env): Promise<void> {
    const at = new Date(event.scheduledTime).toISOString();
    const db = env.CATALOG as unknown as D1Like;

    let environment: string | null;
    try {
      environment = await boundEnvironment(db);
    } catch (error) {
      // A database that cannot answer this is a database no cycle should run
      // against, and the console line is the only record available.
      log({
        at,
        cron: event.cron,
        outcome: 'refused',
        detail: `cannot read the environment: ${(error as Error).message}`,
      });
      return;
    }

    if (environment !== REQUIRED_ENVIRONMENT) {
      log({
        at,
        cron: event.cron,
        outcome: 'refused',
        detail: `the bound database says environment="${environment ?? 'unset'}", not "${REQUIRED_ENVIRONMENT}"`,
      });
      return;
    }

    /*
     * THE HANDLER RECORDS ITS OWN FAILURE.
     *
     * `runSyncCycle` writes a row for every outcome it reaches, refusals
     * included — but it cannot write one for a throw before it starts. That
     * failure is INVISIBLE: the cycle log stays empty, which reads exactly
     * like a cron that never fired. The same lesson the staging Worker
     * learned by watching an empty log for five minutes.
     */
    /*
     * THE SECRET HAS TO REACH THE RETRIEVAL, and it does not by default.
     *
     * `retrieveFeed` resolves a source's `credential_ref` through a resolver
     * the CALLER supplies; with none, it refuses the source outright. The
     * first production run of the CJ feed failed six times in a row with
     * "no credential resolver supplied" — the token was a Worker secret, the
     * config row named it correctly, and nothing connected the two.
     *
     * Found because the cycle was run with publication disabled first. The
     * failure is recorded per source, so the next operator sees the reason
     * rather than an empty catalogue.
     */
    const resolveCredential = async (ref: string): Promise<string | undefined> => {
      // `cleanSecret`, not a bare read: a UTF-8 BOM in front of a stored
      // token cost a day of 403s that looked like the provider's doing.
      return typeof env[ref] === 'string' ? cleanSecret(env[ref] as string) : undefined;
    };

    let result;
    try {
      result = await runSyncCycle(db, {
        now: new Date(event.scheduledTime),
        trigger: 'scheduled',
        scheduler: { retrieveOptions: { resolveCredential } },
      });
    } catch (error) {
      const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      log({ at, cron: event.cron, outcome: 'failed', detail });
      try {
        await db
          .prepare(
            `INSERT INTO catalog_sync_cycle
               (id, started_at, finished_at, trigger, outcome, detail)
             VALUES (?,?,?,'scheduled','failed',?)
             ON CONFLICT (id) DO UPDATE SET detail = excluded.detail`,
          )
          .bind(`cycle-${at}-scheduled`, at, new Date().toISOString(), detail.slice(0, 500))
          .run();
      } catch {
        // If the database is the broken thing, this fails too, and the line
        // above is the record. Throwing from a cron handler buys nothing.
      }
      return;
    }

    /*
     * The figures a human would ask for, and no feed content. `considered` is
     * how many sources were due, not how many exist — with none configured it
     * is 0, which is the line that proves the schedule fired and found
     * nothing to do rather than failing to fire at all.
     */
    log({
      at,
      cron: event.cron,
      outcome: result.outcome,
      detail: result.detail,
      sourcesConsidered: result.retrieval?.considered ?? 0,
      publicationRan: result.publication?.ran ?? false,
      publicationSkipped: result.publication?.skipped ?? null,
      generation: result.publication?.generation ?? null,
      productsPublished: result.publication?.counts.products ?? null,
      /*
       * The classifier's own line. Written as totals across its subjects
       * because the log is read when something looks wrong, and the two
       * questions asked then are "did it run" and "did it change anything".
       *
       * `classifyError` is reported separately from a zero: a cycle that
       * classified nothing because there was nothing to do and a cycle that
       * classified nothing because it threw are different facts, and a
       * single number cannot say which.
       */
      classifyWritten:
        result.publication?.classification?.reduce((sum, r) => sum + r.written, 0) ?? null,
      classifyUnresolved:
        result.publication?.classification?.reduce((sum, r) => sum + r.unresolved, 0) ?? null,
      classifyReviewed:
        result.publication?.classification?.reduce((sum, r) => sum + r.skippedReviewed, 0) ?? null,
      classifyError: result.publication?.classificationError ?? null,
      rowsWritten: result.cost.rowsWritten,
    });

    /*
     * WHAT THE SITE EARNED — AFTER the cycle, and inside its own `try`.
     *
     * IT WAS BEFORE THE CYCLE AND UNPROTECTED, and that cost the 14:17 window
     * of 11 Dec 2026: the call threw, `scheduled()` unwound, and NO CYCLE ROW
     * WAS WRITTEN AT ALL — which looks exactly like a cron that never fired.
     * A reporting nicety was able to stop the ingestion the whole site runs
     * on, and the ordering alone made that possible.
     *
     * Now nothing it does can reach the pipeline. Prices are the product;
     * knowing what they earned is not, and it must never be able to say
     * otherwise.
     *
     * AND ZERO IS NOT UNKNOWN. With no credential configured this makes NO
     * request and reports "not known", which is the honest state today: the
     * live products may have earned nothing, or may have earned something
     * nobody has asked about, and a dashboard showing $0.00 asserts the
     * first. They are different variants in the type, so the line below
     * cannot print one as the other.
     *
     * Read-only. No click, order or impression is created by asking — the
     * network's rule, and the only way the number means anything.
     */
    try {
      const thirtyDays = (() => {
        const end = new Date(event.scheduledTime);
        const start = new Date(end.getTime() - 30 * 86_400_000);
        const day = (d: Date): string => d.toISOString().slice(0, 10);
        return { from: day(start), to: day(end) };
      })();

      /*
       * THE CREDENTIAL IS NAMED BY THE DATABASE, NOT BY THIS FILE.
       *
       * This line read `env.CJ_API_TOKEN`. No such secret exists. The one that
       * does is `CJ_PERSONAL_ACCESS_TOKEN`, and the feed finds it because a
       * `catalog_feed_source` row names it in `credential_ref` — which is why
       * imports have worked every day while the commission read sent an empty
       * token and reported "not known" on every cycle since it was added. The
       * report was honest about not knowing; it was wrong about why, and
       * indistinguishable from a credential that had never been issued.
       *
       * `Env` is an index signature, so `env.CJ_API_TOKEN` type-checked, was
       * `undefined`, and fell through to ''. A typo in a secret name cannot be
       * caught by the compiler here, so it must not be written here at all:
       * the name comes from the same row the feed reads, and the two can no
       * longer drift apart. A test asserts that rule for every Worker.
       */
      const credentialRef = await cjCredentialRef(db);
      const secret = credentialRef === null ? undefined : env[credentialRef];
      const commissions = await fetchCommissionReport({
        token: typeof secret === 'string' ? cleanSecret(secret) : '',
        publisherCid: PUBLISHER_CID,
        ...thirtyDays,
        now: () => new Date(event.scheduledTime),
      });
      log({
        at,
        cron: event.cron,
        outcome: 'commissions',
        state: commissions.state,
        // The NAME, never the value. Without it "not known" cannot be told
        // apart from "asked with the wrong credential", which is the mistake
        // this line exists because of.
        credential: credentialRef ?? '(no enabled CJ feed source declares one)',
        detail: describeCommissionReport(commissions),
      });

      /*
       * AND INTO THE DATABASE, because the log above is not readable later.
       * Workers Logs retention is on, but this account's credential has no
       * observability scope — the API answers
       * `no_access_to_workers_observability` — so until now the one fact the
       * business rests on vanished from anywhere queryable within minutes.
       *
       * Written after the log, not instead of it, and its own failure is
       * logged rather than thrown: a reporting write must not be able to
       * hide a successful import, which is why the whole block is out here
       * past the cycle in the first place.
       */
      try {
        const persisted = recordCommissionReportSql(commissions, at, credentialRef);
        await db
          .prepare(persisted.sql)
          .bind(...persisted.values)
          .run();
      } catch (error) {
        log({
          at,
          cron: event.cron,
          outcome: 'commissions',
          state: 'unknown',
          detail: `the commission report could not be stored: ${(error as Error).message}`,
        });
      }
    } catch (error) {
      /*
       * A watchdog-visible line rather than a throw. The cycle has already
       * finished and been recorded by this point; turning a reporting failure
       * into a handler failure now would only hide a successful import.
       */
      log({
        at,
        cron: event.cron,
        outcome: 'commissions',
        state: 'unknown',
        detail: `the commission read itself failed: ${(error as Error).message}`,
      });
    }

    /*
     * IS THE RELATIONSHIP STILL APPROVED?
     *
     * `verifyAdvertiserRelationship` has existed since November and NOTHING
     * CALLED IT. Soundcore's row has said `approved` with a `verified_at` of
     * 27 November ever since, and a feed that keeps arriving is not an answer:
     * CJ goes on delivering after an approval is withdrawn, and the feed says
     * nothing about its own permission.
     *
     * WHAT THIS DOES NOT DO IS CHANGE `relationship`. A single API answer must
     * not be able to withdraw 213 products from sale, and an unreadable answer
     * is `ok: false` by design — a timeout would do it. So a yes refreshes
     * `verified_at`, and anything else leaves the row exactly as it is and
     * says so. A stale `verified_at` is then a fact somebody can query, which
     * is the whole improvement: the alternative was no fact at all.
     *
     * Last, and outside the cycle, for the same reason the commission read is:
     * a permission question must never be able to hide a successful import.
     */
    try {
      const credentialRef = await cjCredentialRef(db);
      const secret = credentialRef === null ? undefined : env[credentialRef];
      const merchants = await db
        .prepare(
          `SELECT id, advertiser_id
             FROM catalog_merchant
            WHERE relationship = 'approved' AND network = 'cj' AND advertiser_id IS NOT NULL
            ORDER BY id`,
        )
        .all<{ id: string; advertiser_id: string }>();

      for (const merchant of merchants.results) {
        const verdict = await verifyAdvertiserRelationship({
          token: typeof secret === 'string' ? cleanSecret(secret) : '',
          requestorCid: PUBLISHER_CID,
          advertiserId: merchant.advertiser_id,
          now: () => new Date(event.scheduledTime),
        });

        /*
         * THREE OUTCOMES, AND ONLY ONE OF THEM TOUCHES THE CATALOGUE.
         *
         *   approved        refresh verified_at, which is what quiets the
         *                   watchdog's permission condition
         *   confirmed loss  write the status to `relationship`, making every
         *                   product of this merchant ineligible at the next
         *                   publication through `merchant_not_approved`
         *   anything else   NOTHING AT ALL. A timeout, a rejected credential,
         *                   an advertiser missing from the response, or a
         *                   status word this code does not recognise leaves
         *                   the row exactly as it was.
         *
         * The middle case is reached only when CJ names the loss in words
         * `isConfirmedLoss` recognises. The disable is not instant and is not
         * pretended to be: it takes effect at the next publication, and the
         * watchdog raises a CRITICAL permission_stale until then precisely
         * because the catalogue is still selling in the meantime.
         */
        let action: string;
        if (verdict.ok) {
          await db
            .prepare('UPDATE catalog_merchant SET verified_at = ? WHERE id = ?')
            .bind(verdict.checkedAt, merchant.id)
            .run();
          action = 'verified_at refreshed';
        } else if (isConfirmedLoss(verdict.status)) {
          /*
           * `verified_at` is deliberately NOT touched. It means "when approval
           * was last confirmed", and that moment did happen — overwriting it
           * with the time we learned the opposite would destroy the only
           * record of how long the catalogue sold legitimately.
           */
          await db
            .prepare('UPDATE catalog_merchant SET relationship = ? WHERE id = ?')
            .bind(verdict.status, merchant.id)
            .run();
          action = `relationship set to ${verdict.status}; products withdraw at the next publication`;
        } else {
          action = 'row unchanged — nothing was learned';
        }

        log({
          at,
          cron: event.cron,
          outcome: 'relationship',
          merchant: merchant.id,
          state: verdict.status,
          confirmedLoss: verdict.ok ? false : isConfirmedLoss(verdict.status),
          credential: credentialRef ?? '(no enabled CJ feed source declares one)',
          // On a no this is the reason; on a yes it is CJ's own wording.
          detail: verdict.ok ? verdict.evidence : verdict.reason,
          // Said plainly, because a reader will otherwise assume a no acted.
          action,
        });
      }
    } catch (error) {
      log({
        at,
        cron: event.cron,
        outcome: 'relationship',
        state: 'unknown',
        detail: `the relationship check itself failed: ${(error as Error).message}`,
        action: 'row unchanged',
      });
    }

    /*
     * WHAT THE CONTRACT SAYS, as opposed to whether there is one.
     *
     * `verifyAdvertiserRelationship` above answers "may we link to them".
     * This answers "what did we agree to", and the catalogue has been blocked
     * on one sentence of that answer since the feed first imported: 216
     * product image URLs are stored and none is published, because having a
     * URL is not having a licence.
     *
     * Its own try block, and last. A permission question must never be able
     * to hide a successful import, and a terms read must never be able to
     * hide a relationship verdict.
     */
    try {
      const credentialRef = await cjCredentialRef(db);
      const secret = credentialRef === null ? undefined : env[credentialRef];
      const merchants = await db
        .prepare(
          `SELECT id, advertiser_id, destination_url
             FROM catalog_merchant
            WHERE network = 'cj' AND advertiser_id IS NOT NULL
            ORDER BY id`,
        )
        .all<{ id: string; advertiser_id: string; destination_url: string | null }>();

      for (const merchant of merchants.results) {
        const reading = await fetchProgramTerms({
          token: typeof secret === 'string' ? cleanSecret(secret) : '',
          publisherId: PUBLISHER_CID,
          advertiserId: merchant.advertiser_id,
          now: () => new Date(event.scheduledTime),
        });
        const verdict = assessImagePermission(reading);

        /*
         * The domain is the MERCHANT's, not the image host's. A permission is
         * something a party granted, and `cdn.shopify.com` is not a party —
         * it is a bucket millions of unrelated shops share, so a row keyed on
         * it would read as a licence from all of them.
         */
        let domain = merchant.id;
        try {
          domain = new URL(merchant.destination_url ?? '').hostname;
        } catch {
          /* Keep the merchant id: a row that cannot name a domain still has
           * to exist, because its absence is indistinguishable from a domain
           * nobody has audited. */
        }

        await db
          .prepare(
            `INSERT INTO catalog_source_permission
               (id, domain, verdict, terms_url, reason, audited_on, images_permitted)
             VALUES (?,?,?,?,?,?,?)
             ON CONFLICT (id) DO UPDATE SET
               domain = excluded.domain,
               verdict = excluded.verdict,
               terms_url = excluded.terms_url,
               reason = excluded.reason,
               audited_on = excluded.audited_on,
               images_permitted = excluded.images_permitted`,
          )
          .bind(
            merchant.id,
            domain,
            verdict.verdict,
            'https://developers.cj.com/docs/data-imports/product-feeds',
            /*
             * The verbatim special terms travel WITH the verdict. A reason
             * that said only "eligible" would make the next reader repeat
             * the whole audit to check it.
             */
            reading.specialTermsBody === null
              ? verdict.reason
              : `${verdict.reason} VERBATIM SPECIAL TERMS: ${reading.specialTermsBody}`,
            reading.checkedAt,
            verdict.imagesPermitted,
          )
          .run();

        log({
          at,
          cron: event.cron,
          outcome: 'program-terms',
          merchant: merchant.id,
          state: reading.state,
          contractStatus: reading.contractStatus,
          verdict: verdict.verdict,
          imagesPermitted: verdict.imagesPermitted === 1,
          /* The words that stopped an automatic verdict, so a human reading
           * the log knows what to go and read. */
          matched: verdict.matched,
          specialTermsPresent: reading.specialTermsBody !== null,
          /*
           * THE COMMISSION RATE, which this business has never been able to
           * state. Logged and not yet stored: a column for it is a migration
           * and a migration is its own deploy window, so this round reads it
           * and the next round persists it.
           */
          commissions: reading.commissions.map(
            (c) =>
              `${c.situation ?? 'default'}=${c.rateValue ?? '?'}${c.rateType === 'PERCENTAGE' ? '%' : ` ${c.currency ?? ''}`}`,
          ),
          detail: reading.reason ?? verdict.reason,
        });
      }
    } catch (error) {
      log({
        at,
        cron: event.cron,
        outcome: 'program-terms',
        state: 'unavailable',
        detail: `the program terms read itself failed: ${(error as Error).message}`,
        /* Said plainly: a failed read leaves the previous verdict standing,
         * and the previous verdict starts at "not permitted". */
        action: 'permission row unchanged',
      });
    }
  },
};
