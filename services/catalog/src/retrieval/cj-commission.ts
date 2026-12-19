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
import { CJ_QUERY_URL, USER_AGENT } from './cj-feed';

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
      saleAmountPubCurrency
      pubCommissionAmountPubCurrency
      pubCommissionCurrency
      actionStatus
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
    response = await doFetch(CJ_QUERY_URL, {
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
    return {
      state: 'unknown',
      /*
       * The status is enough to act on and the body is not quoted: a CJ error
       * body can echo the request, and the request carries the token.
       */
      reason: `CJ answered HTTP ${response.status}`,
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
    const sale = parseAmount(entry.saleAmountPubCurrency);
    const commission = parseAmount(entry.pubCommissionAmountPubCurrency);
    const currency = entry.pubCommissionCurrency;

    if (sale === null || commission === null) {
      return {
        state: 'unknown',
        reason: 'a commission record carried an amount that is not a number',
        ...bounds,
      };
    }
    if (typeof currency !== 'string' || currency.trim() === '') {
      return {
        state: 'unknown',
        reason: 'a commission record carried no currency',
        ...bounds,
      };
    }

    saleTotal += sale;
    commissionTotal += commission;
    currencies.add(currency.trim().toUpperCase());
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
