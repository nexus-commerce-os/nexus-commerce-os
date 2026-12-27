/*
 * COMMISSION REPORTING, AND THE DIFFERENCE BETWEEN ZERO AND UNKNOWN.
 *
 * This file exists to make one distinction impossible to lose:
 *
 *   · CJ was asked and said no commissions occurred      → earned: zero
 *   · CJ was not asked, or could not answer              → UNKNOWN
 *
 * Both of those render as "$0.00" in any dashboard that stores a number, and
 * they could not be more different. The first means the links work and nobody
 * bought. The second means nobody knows whether the links work at all — and
 * it is the state this account is in right now, because the reporting
 * credential has not been issued yet.
 *
 * So there is no number type here. Every answer is a discriminated union, and
 * `unknown` carries the reason it is unknown. A caller cannot accidentally add
 * up an unavailable report, because there is nothing in it to add.
 *
 * WHAT IS AND IS NOT VERIFIED. The transport, the authentication header, the
 * budget and the timeout are the same ones the feed retrieval has used
 * against the live `ads.api.cj.com` since November. The SHAPE of a commission
 * response is NOT verified against the live API, because no credential with
 * reporting scope exists yet; it follows CJ's published schema. Every field
 * is therefore read defensively and anything unexpected becomes `unknown`
 * with the reason attached, rather than a zero or a crash. When the
 * credential arrives, the first real call will either confirm the shape or
 * say exactly which field disagreed.
 *
 * AND NOTHING HERE GENERATES TRAFFIC. It reads what CJ already recorded. No
 * click, no impression, no order is created by asking — which is both the
 * network's rule and the only honest way to find out whether a site earns.
 */
import { USER_AGENT } from './cj-feed';

/*
 * COMMISSION DATA LIVES AT ITS OWN HOST, and this file spent a month asking
 * the wrong one.
 *
 * CJ publishes several GraphQL APIs on separate hosts, each with its own
 * schema. `ads.api.cj.com/query` serves the Product Feed API — the one
 * `cj-feed.ts` uses, correctly. Commission Detail is a DIFFERENT API at
 * `commissions.api.cj.com/query`, documented at
 * https://developers.cj.com/graphql/reference/Commission%20Detail
 *
 * This module imported CJ_QUERY_URL from cj-feed and posted a
 * `publisherCommissions` query to the product-feed schema, which has no such
 * field. CJ answered HTTP 400 on every cycle from the day commission reads
 * began — twice a day, recorded faithfully as `unknown` with the reason
 * attached. Nothing was lost and nothing was fabricated; the pipeline was
 * simply asking a question at an address that could not answer it.
 *
 * It is a separate constant rather than a second import BECAUSE the two are
 * different APIs. Sharing the name is what made one look like the other.
 */
export const CJ_COMMISSION_URL = 'https://commissions.api.cj.com/query';

/*
 * The currency of `saleAmountUsd` and `pubCommissionAmountUsd`. It is a
 * constant because the field names are the statement; CJ returns no currency
 * attribute to read. Written out rather than inlined so the reason travels
 * with the value.
 */
export const USD_BY_FIELD_DEFINITION = 'USD';

/** A money amount as CJ states it: minor units are not assumed. */
export interface CommissionAmount {
  readonly amount: number;
  readonly currency: string;
}

export interface CommissionTotals {
  /** Commissions CJ has recorded in the window, by its own status words. */
  readonly commissionCount: number;
  readonly saleAmount: CommissionAmount;
  readonly commissionAmount: CommissionAmount;
}

/**
 * THE WHOLE POINT OF THIS FILE.
 *
 * `known` with zeroes is a real measurement: CJ was asked and nothing was
 * earned. `unknown` is the absence of a measurement. They are different
 * variants so that no caller can treat the second as the first.
 */
export type CommissionReport =
  | {
      readonly state: 'known';
      readonly from: string;
      readonly to: string;
      readonly totals: CommissionTotals;
      readonly checkedAt: string;
    }
  | {
      readonly state: 'unknown';
      /** In words a human reads, because this is what gets reported upward. */
      readonly reason: string;
      readonly from: string;
      readonly to: string;
      readonly checkedAt: string;
    };

export interface CommissionQuery {
  /** The resolved personal access token with reporting scope. */
  readonly token: string;
  /** The PUBLISHER's CJ company id. */
  readonly publisherCid: string;
  /** Inclusive start date, `YYYY-MM-DD`. */
  readonly from: string;
  /** Inclusive end date, `YYYY-MM-DD`. */
  readonly to: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** The most a provider's refusal may occupy in a stored reason. */
const REFUSAL_DETAIL_LIMIT = 300;

/**
 * What CJ said, with every secret the answer could be carrying taken out.
 *
 * The first version of this stored only `CJ answered HTTP 400`, and the cost
 * of that vagueness was four months: a 400 is not a permission problem — 401
 * and 403 are — so the row was reporting OUR malformed request, on every
 * cycle, without ever naming the field CJ disliked.
 *
 * The second version read the body and removed the publisher id, on the
 * argument that the token lives in a header and not in a body. A TEST
 * WRITTEN BEFORE EITHER VERSION CAUGHT THAT: a provider that echoes the
 * request back can echo the Authorization header with it, and the fixture
 * does exactly that. The caution in the original comment was right; only its
 * reason was wrong.
 *
 * So this quotes ONE thing: the `message` strings of a GraphQL `errors`
 * array. Those are the provider's description of what is wrong with the
 * query — "Validation error of type FieldUndefined: Field 'x' is undefined"
 * — which is what an operator needs. Anything else is described by its shape
 * and size and is never quoted, because an arbitrary body may contain
 * arbitrary things. The known secrets are removed from the messages as well:
 * a GraphQL error can echo the query it refused.
 *
 * Never throws. This runs on a path that is already reporting a failure, and
 * a failure to describe a failure must not replace it.
 */
export async function refusalDetail(
  response: Pick<Response, 'text'>,
  secrets: { readonly publisherCid: string; readonly token: string },
): Promise<string> {
  let text: string;
  try {
    text = await response.text();
  } catch (error) {
    return `the body could not be read (${(error as Error).message})`;
  }
  if (text.trim() === '') return 'no body';

  let messages: readonly string[] = [];
  try {
    const parsed = JSON.parse(text) as { errors?: readonly { message?: unknown }[] };
    messages = (parsed.errors ?? [])
      .map((entry) => entry?.message)
      .filter((message): message is string => typeof message === 'string' && message !== '');
  } catch {
    /* Not JSON. Described below rather than quoted. */
  }

  if (messages.length === 0) {
    return `a body with no GraphQL errors array (${text.length} bytes), not quoted`;
  }
  return redactSecrets(messages.join(' | '), secrets).slice(0, REFUSAL_DETAIL_LIMIT);
}

/**
 * Remove from a provider's message anything that identifies or authenticates
 * this account.
 *
 * Replaced rather than deleted, so a reader can see that something was taken
 * out and where it sat. The token is removed FIRST: a bearer value can
 * contain any substring, including the publisher id.
 */
export function redactSecrets(
  text: string,
  secrets: { readonly publisherCid: string; readonly token: string },
): string {
  let out = text;
  if (long(secrets.token)) out = out.split(secrets.token).join('<token>');
  if (long(secrets.publisherCid)) {
    out = out.split(secrets.publisherCid).join('<publisher-cid>');
  }
  return out;
}

/**
 * Whether a secret is distinctive enough to search for.
 *
 * A short value matches everywhere. A fixture using the token `'t'` turned
 * "Validation error of type FieldUndefined" into "Valida<token>ion error of
 * <token>ype FieldUndefined" — unreadable, and protecting nothing, because a
 * one-character secret is not a secret.
 *
 * FOUR, NOT EIGHT. The first guard used eight and a test immediately failed:
 * CJ publisher CIDs are SEVEN DIGITS, so an eight-character floor would have
 * left every real publisher id in place while looking careful. The threshold
 * has to clear the shortest value it must still redact, and that value is a
 * 7-digit CID — not a round number chosen for looking safe.
 */
const MIN_DISTINCTIVE_SECRET = 4;

function long(secret: string): boolean {
  return secret.length >= MIN_DISTINCTIVE_SECRET;
}

/**
 * CJ's publisher commission query, built as a string because that is what the
 * endpoint takes. The date bounds are validated before they reach it.
 */
export function commissionQuery(publisherCid: string, from: string, to: string): string {
  return `{
  publisherCommissions(forPublishers: ["${publisherCid}"], sincePostingDate: "${from}T00:00:00Z", beforePostingDate: "${to}T23:59:59Z") {
    count
    payloadComplete
    records {
      saleAmountUsd
      pubCommissionAmountUsd
    }
  }
}`;
}

/** A number CJ sent as a string, or nothing we are willing to call a number. */
function parseAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Asks CJ what it has recorded, and returns `unknown` for every answer that
 * is not an unambiguous one.
 *
 * There is deliberately no `catch` that falls back to zero. A report that
 * silently becomes "no earnings" when the network fails is how a broken
 * integration looks exactly like a site nobody buys from.
 */
export async function fetchCommissionReport(query: CommissionQuery): Promise<CommissionReport> {
  const now = query.now ?? (() => new Date());
  const checkedAt = now().toISOString();
  const doFetch = query.fetchImpl ?? fetch;
  const bounds = { from: query.from, to: query.to, checkedAt };

  if (query.token.trim() === '') {
    return {
      state: 'unknown',
      /*
       * The state this account is in today, and the reason it is spelled out
       * rather than reported as zero: there is no evidence either way.
       */
      reason:
        'no CJ reporting credential is configured, so no commission data has been requested — this is not evidence of zero earnings',
      ...bounds,
    };
  }

  if (!DATE.test(query.from) || !DATE.test(query.to)) {
    return {
      state: 'unknown',
      reason: `the reporting window is not two YYYY-MM-DD dates: ${query.from}..${query.to}`,
      ...bounds,
    };
  }

  if (query.from > query.to) {
    return {
      state: 'unknown',
      reason: `the reporting window ends before it starts: ${query.from}..${query.to}`,
      ...bounds,
    };
  }

  let response: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), query.timeoutMs ?? 30_000);
  try {
    response = await doFetch(CJ_COMMISSION_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${query.token}`,
        'content-type': 'application/json',
        'user-agent': USER_AGENT,
      },
      body: JSON.stringify({ query: commissionQuery(query.publisherCid, query.from, query.to) }),
      signal: controller.signal,
    });
  } catch (error) {
    return {
      state: 'unknown',
      reason: `the request to CJ failed: ${(error as Error).message}`,
      ...bounds,
    };
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    /*
     * THE STATUS ALONE WAS NOT ENOUGH, AND SAYING SO COST FOUR MONTHS.
     *
     * The first version stored `CJ answered HTTP 400` and nothing else,
     * reasoning that "a CJ error body can echo the request, and the request
     * carries the token". The risk is real but that sentence named the wrong
     * secret: THE TOKEN IS IN THE AUTHORIZATION HEADER, NOT IN THE BODY. What
     * a GraphQL error can echo is the QUERY, and the only sensitive thing in
     * the query is the publisher CID — which is removable.
     *
     * The cost of being vague: on 20 December the first persisted answer read
     * `state=unknown, reason=CJ answered HTTP 400`. A 400 is not a permission
     * problem — 401 and 403 are — so this was our own malformed request,
     * failing silently on every cycle since the call was added, and the row
     * could not say which field CJ disliked.
     *
     * So the body is read, the CID is removed, and the result is truncated.
     * An operator needs to know WHICH field was rejected; nobody needs to see
     * their own publisher id echoed back.
     */
    return {
      state: 'unknown',
      reason: `CJ answered HTTP ${response.status}: ${await refusalDetail(response, {
        publisherCid: query.publisherCid,
        token: query.token,
      })}`,
      ...bounds,
    };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    return {
      state: 'unknown',
      reason: `CJ's answer was not JSON: ${(error as Error).message}`,
      ...bounds,
    };
  }

  const envelope = body as {
    errors?: unknown;
    data?: {
      publisherCommissions?: {
        count?: unknown;
        payloadComplete?: unknown;
        records?: unknown;
      } | null;
    } | null;
  };

  /*
   * GraphQL answers HTTP 200 with an `errors` array. Reading `data` first and
   * ignoring that is how a permission failure becomes a zero.
   */
  if (Array.isArray(envelope.errors) && envelope.errors.length > 0) {
    const first = envelope.errors[0] as { message?: unknown };
    const message = typeof first?.message === 'string' ? first.message : 'no message given';
    return { state: 'unknown', reason: `CJ returned an error: ${message}`, ...bounds };
  }

  const block = envelope.data?.publisherCommissions;
  if (block === undefined || block === null) {
    return {
      state: 'unknown',
      reason: "CJ's answer contained no publisherCommissions block",
      ...bounds,
    };
  }

  /*
   * CJ paginates and says so. A PARTIAL answer is not a total, and calling it
   * one would under-report earnings — which is the error most likely to be
   * believed, because it is the one nobody complains about.
   */
  if (block.payloadComplete === false) {
    return {
      state: 'unknown',
      reason: 'CJ reported the payload as incomplete, so these records are not a total',
      ...bounds,
    };
  }

  const records = block.records;
  if (!Array.isArray(records)) {
    return {
      state: 'unknown',
      reason: "CJ's answer carried no records array",
      ...bounds,
    };
  }

  let saleTotal = 0;
  let commissionTotal = 0;
  const currencies = new Set<string>();

  for (const entry of records as ReadonlyArray<Record<string, unknown>>) {
    const sale = parseAmount(entry.saleAmountUsd);
    const commission = parseAmount(entry.pubCommissionAmountUsd);

    if (sale === null || commission === null) {
      return {
        state: 'unknown',
        reason: 'a commission record carried an amount that is not a number',
        ...bounds,
      };
    }

    saleTotal += sale;
    commissionTotal += commission;
    /*
     * THE CURRENCY COMES FROM THE FIELD NAME, not from a field.
     *
     * `PublisherCommission` has no currency attribute. It was asked for one —
     * `pubCommissionCurrency` — which does not exist, and CJ said so on
     * 27 December 2026 02:17 UTC:
     *
     *     Cannot query field 'pubCommissionCurrency' on type
     *     'PublisherCommission'.
     *
     * What it does have is each amount twice: once in the publisher's
     * currency (`saleAmountPubCurrency`, `pubCommissionAmountPubCurrency`,
     * which name no currency anywhere) and once converted
     * (`saleAmountUsd`, `pubCommissionAmountUsd`). Only the second pair
     * states what it is, so only the second pair can be reported honestly.
     *
     * The check this replaces refused to sum a window that mixed currencies.
     * That protection is not lost, it is made unnecessary: these fields are
     * USD by their own definition, so there is nothing to mix. An absent or
     * unparseable amount still fails above.
     */
    currencies.add(USD_BY_FIELD_DEFINITION);
  }

  /*
   * Adding two currencies produces a number that means nothing. Better to
   * report that the window mixes them than to publish a plausible total.
   */
  if (currencies.size > 1) {
    return {
      state: 'unknown',
      reason: `the window mixes currencies (${[...currencies].sort().join(', ')}), which cannot be summed`,
      ...bounds,
    };
  }

  /*
   * AND HERE IS THE GENUINE ZERO. No records, CJ asked and answered, payload
   * complete: nothing was earned in the window. That is a measurement, and it
   * is reported as `known` with zeroes — never as `unknown`, because "we
   * checked and there were no sales" is real information.
   *
   * With no records there is also no currency to name, so the publisher's own
   * is used; the amounts are zero, so it labels nothing it could misstate.
   */
  const currency = currencies.size === 1 ? [...currencies][0] : 'USD';

  return {
    state: 'known',
    totals: {
      commissionCount: records.length,
      saleAmount: { amount: saleTotal, currency },
      commissionAmount: { amount: commissionTotal, currency },
    },
    ...bounds,
  };
}

/**
 * One line a human can read, which says "not known" when it is not known.
 *
 * Any dashboard that formats a report itself will eventually format an
 * unavailable one as `$0.00`. This is here so none of them has to.
 */
export function describeCommissionReport(report: CommissionReport): string {
  if (report.state === 'unknown') {
    return `${report.from}..${report.to}: NOT KNOWN — ${report.reason}`;
  }
  const { commissionCount, saleAmount, commissionAmount } = report.totals;
  if (commissionCount === 0) {
    return `${report.from}..${report.to}: no commissions recorded (CJ asked and answered — a measured zero, not missing data)`;
  }
  return (
    `${report.from}..${report.to}: ${commissionCount} commission(s), ` +
    `sales ${saleAmount.amount.toFixed(2)} ${saleAmount.currency}, ` +
    `commission ${commissionAmount.amount.toFixed(2)} ${commissionAmount.currency}`
  );
}

/*
 * PERSISTING THE ANSWER.
 *
 * `describeCommissionReport` made the result readable; it did not make it
 * READABLE LATER. The line went to the Worker log and nowhere else, and this
 * account's credential has no observability scope, so the answer was gone
 * from anywhere anyone could query within minutes of being obtained.
 *
 * This writes the same report to `catalog_commission_report` so that "has
 * this site earned anything, and was CJ actually asked?" can be answered by a
 * query instead of by catching a log live.
 *
 * It preserves the distinction the whole file is built around: `known` with
 * zeroes writes a count of 0 and no reason; `unknown` writes the reason and
 * leaves every amount NULL, so there is no zero in a column for anybody to
 * mistake for an answer.
 */
export function recordCommissionReportSql(
  report: CommissionReport,
  recordedAt: string,
  credentialRef: string | null,
): { sql: string; values: unknown[] } {
  const sql =
    `INSERT INTO catalog_commission_report ` +
    `(recorded_at, window_from, window_to, state, reason, credential_ref, ` +
    `commission_count, sale_amount, commission_amount, currency) ` +
    `VALUES (?,?,?,?,?,?,?,?,?,?)`;

  if (report.state === 'unknown') {
    return {
      sql,
      values: [
        recordedAt,
        report.from,
        report.to,
        'unknown',
        report.reason,
        credentialRef,
        null,
        null,
        null,
        null,
      ],
    };
  }

  const { commissionCount, saleAmount, commissionAmount } = report.totals;
  return {
    sql,
    values: [
      recordedAt,
      report.from,
      report.to,
      'known',
      null,
      credentialRef,
      commissionCount,
      /*
       * The amount as CJ stated it, as text. Not minor units: CJ's own field
       * is a decimal and converting it here would be this file inventing a
       * precision the provider did not state.
       */
      saleAmount.amount.toFixed(2),
      commissionAmount.amount.toFixed(2),
      commissionAmount.currency,
    ],
  };
}
