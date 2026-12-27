/*
 * ZERO IS NOT UNKNOWN.
 *
 * Every test in this file exists to defend one distinction:
 *
 *   · CJ was asked and said no commissions occurred  → a MEASURED zero
 *   · CJ was not asked, or could not answer          → UNKNOWN
 *
 * Both render as "$0.00" in any dashboard that stores a number, and they
 * could not be more different. The first means the links work and nobody
 * bought. The second means nobody knows whether the links work at all.
 *
 * Nothing here calls CJ. The responses are fakes, which is the point: the
 * failure modes below cannot be produced on demand against a live API, and
 * "what does this do when CJ returns a partial page?" has to be answerable
 * before it happens rather than after.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  USD_BY_FIELD_DEFINITION,
  CJ_COMMISSION_URL,
  commissionQuery,
  describeCommissionReport,
  fetchCommissionReport,
  recordCommissionReportSql,
  redactSecrets,
  refusalDetail,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';

const WINDOW = { from: '2026-12-01', to: '2026-12-11' };
const BASE = { token: 'pat-test', publisherCid: '8038031', ...WINDOW };

const answering = (body, init = {}) => {
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), {
      status: init.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  };
  return { fetchImpl, calls };
};

const commissions = (records, payloadComplete = true) => ({
  data: { publisherCommissions: { count: records.length, payloadComplete, records } },
});

/* ───────────────────────── the distinction itself ───────────────────────── */

test('NO CREDENTIAL IS UNKNOWN, and says so in those words', async () => {
  /*
   * The state this account is in today. Reporting it as zero would be a
   * claim that the links were checked and nobody bought.
   */
  let called = false;
  const report = await fetchCommissionReport({
    ...BASE,
    token: '   ',
    fetchImpl: async () => {
      called = true;
      return new Response('{}');
    },
  });

  assert.equal(report.state, 'unknown');
  assert.match(report.reason, /no CJ reporting credential/);
  assert.match(
    report.reason,
    /not evidence of zero earnings/,
    'the reason has to say this, because the reason is what gets reported upward',
  );
  assert.equal(called, false, 'and it does not call CJ without a credential');
});

test('CJ ASKED AND ANSWERED NOTHING IS A MEASURED ZERO, not unknown', async () => {
  /*
   * The other half of the distinction, and the half that is easy to get
   * wrong by being cautious: "we checked and there were no sales" is real
   * information and must not be downgraded to missing data.
   */
  const { fetchImpl } = answering(commissions([]));
  const report = await fetchCommissionReport({ ...BASE, fetchImpl });

  assert.equal(report.state, 'known');
  assert.equal(report.totals.commissionCount, 0);
  assert.equal(report.totals.commissionAmount.amount, 0);
  assert.match(describeCommissionReport(report), /measured zero, not missing data/);
});

test('and the two never describe themselves the same way', async () => {
  const measured = await fetchCommissionReport({
    ...BASE,
    fetchImpl: answering(commissions([])).fetchImpl,
  });
  const unavailable = await fetchCommissionReport({ ...BASE, token: '' });

  assert.notEqual(describeCommissionReport(measured), describeCommissionReport(unavailable));
  assert.match(describeCommissionReport(unavailable), /NOT KNOWN/);
  assert.doesNotMatch(describeCommissionReport(unavailable), /\$?0\.00/);
});

/* ────────────── every failure is unknown, and none is a zero ────────────── */

test('a GraphQL error at HTTP 200 is unknown, not an empty report', async () => {
  /*
   * This is the one that would bite. GraphQL answers 200 with an `errors`
   * array, so code that reads `data` first turns a permission failure into
   * "no earnings".
   */
  const { fetchImpl } = answering({
    errors: [{ message: 'Not authorized for publisherCommissions' }],
    data: { publisherCommissions: null },
  });
  const report = await fetchCommissionReport({ ...BASE, fetchImpl });

  assert.equal(report.state, 'unknown');
  assert.match(report.reason, /Not authorized/);
});

test('AN INCOMPLETE PAYLOAD IS NOT A TOTAL', async () => {
  /*
   * Under-reporting is the error most likely to be believed, because it is
   * the one nobody complains about.
   */
  const { fetchImpl } = answering(
    commissions(
      [
        {
          saleAmountUsd: '100.00',
          pubCommissionAmountUsd: '5.00',
        },
      ],
      false,
    ),
  );
  const report = await fetchCommissionReport({ ...BASE, fetchImpl });

  assert.equal(report.state, 'unknown');
  assert.match(report.reason, /incomplete/);
});

test('a non-200, a non-JSON body and a network failure are each unknown', async () => {
  const cases = [
    [{ fetchImpl: answering({}, { status: 403 }).fetchImpl }, /HTTP 403/],
    [{ fetchImpl: answering('<html>maintenance</html>').fetchImpl }, /not JSON/],
    [
      {
        fetchImpl: async () => {
          throw new Error('ECONNRESET');
        },
      },
      /ECONNRESET/,
    ],
    [{ fetchImpl: answering({ data: {} }).fetchImpl }, /no publisherCommissions block/],
    [
      { fetchImpl: answering({ data: { publisherCommissions: {} } }).fetchImpl },
      /no records array/,
    ],
  ];

  for (const [overrides, expected] of cases) {
    const report = await fetchCommissionReport({ ...BASE, ...overrides });
    assert.equal(report.state, 'unknown', expected.source);
    assert.match(report.reason, expected);
  }
});

test("an HTTP error does not quote CJ's body, which can echo the token", async () => {
  const { fetchImpl } = answering(
    { message: 'bad request', echo: { authorization: 'Bearer pat-test' } },
    { status: 400 },
  );
  const report = await fetchCommissionReport({ ...BASE, fetchImpl });

  assert.equal(report.state, 'unknown');
  assert.doesNotMatch(report.reason, /pat-test/, 'a reason is logged; a token must not be');
});

test('an amount that is not a number refuses rather than counting as nothing', async () => {
  const { fetchImpl } = answering(
    commissions([
      {
        saleAmountUsd: 'pending',
        pubCommissionAmountUsd: '5.00',
      },
    ]),
  );
  const report = await fetchCommissionReport({ ...BASE, fetchImpl });

  assert.equal(report.state, 'unknown');
  assert.match(report.reason, /not a number/);
});

test('THE QUERY ASKS ONLY FOR FIELDS CJ DOCUMENTS', () => {
  /*
   * THE REGRESSION GUARD FOR 27 DECEMBER 2026.
   *
   * The query asked for `pubCommissionCurrency`, which does not exist on
   * `PublisherCommission`, and CJ answered:
   *
   *     Cannot query field 'pubCommissionCurrency' on type
   *     'PublisherCommission'.
   *
   * It also asked for `actionStatus`, which is not a field either — CJ's
   * reference lists `actionStatuses` as an ARGUMENT to the query, and
   * `reviewedStatus` as the record attribute. GraphQL stopped at the first
   * invalid field, so the second would have surfaced only after fixing the
   * first: two cycles burned instead of one.
   *
   * Field names verified against the Commission Detail API Reference at
   * developers.cj.com on 27 December 2026.
   */
  const query = commissionQuery('8038031', '2026-12-01', '2026-12-27');

  for (const absent of ['pubCommissionCurrency', 'actionStatus']) {
    assert.ok(!query.includes(absent), `${absent} is not a field on PublisherCommission`);
  }
  for (const present of ['saleAmountUsd', 'pubCommissionAmountUsd']) {
    assert.ok(query.includes(present), `${present} is documented and carries its own currency`);
  }
});

test('THE REPORTED CURRENCY COMES FROM THE FIELD NAME, not from CJ', async () => {
  /*
   * `PublisherCommission` returns no currency attribute at all. The amounts
   * arrive twice: once in the publisher's currency, naming no currency
   * anywhere, and once converted. Only the converted pair states what it is,
   * so only it can be reported honestly.
   */
  const { fetchImpl } = answering(
    commissions([
      { saleAmountUsd: '100.00', pubCommissionAmountUsd: '5.00' },
      { saleAmountUsd: '90.00', pubCommissionAmountUsd: '4.50' },
    ]),
  );
  const report = await fetchCommissionReport({ ...BASE, fetchImpl });

  assert.equal(report.state, 'known');
  assert.equal(report.totals.saleAmount.currency, USD_BY_FIELD_DEFINITION);
  assert.equal(report.totals.commissionAmount.currency, 'USD');
  assert.equal(report.totals.saleAmount.amount, 190);
  assert.equal(report.totals.commissionAmount.amount, 9.5);
});
test('a backwards or malformed window is refused before CJ is called', async () => {
  let called = false;
  const fetchImpl = async () => {
    called = true;
    return new Response('{}');
  };

  const backwards = await fetchCommissionReport({
    ...BASE,
    from: '2026-12-11',
    to: '2026-12-01',
    fetchImpl,
  });
  assert.equal(backwards.state, 'unknown');
  assert.match(backwards.reason, /ends before it starts/);

  const malformed = await fetchCommissionReport({ ...BASE, from: 'last week', fetchImpl });
  assert.equal(malformed.state, 'unknown');
  assert.match(malformed.reason, /YYYY-MM-DD/);

  assert.equal(called, false);
});

/* ─────────────────────── and a real total adds up ─────────────────────── */

test('amounts CJ sends as strings are summed, and the window is echoed back', async () => {
  const { fetchImpl, calls } = answering(
    commissions([
      /* CJ sends decimals as strings; one record here arrives as numbers. */
      { saleAmountUsd: '109.99', pubCommissionAmountUsd: '5.50' },
      { saleAmountUsd: 59.99, pubCommissionAmountUsd: 3 },
    ]),
  );
  const report = await fetchCommissionReport({
    ...BASE,
    fetchImpl,
    now: () => new Date('2026-12-11T07:30:00.000Z'),
  });

  assert.equal(report.state, 'known');
  assert.equal(report.totals.commissionCount, 2);
  assert.equal(report.totals.saleAmount.amount.toFixed(2), '169.98');
  assert.equal(report.totals.commissionAmount.amount.toFixed(2), '8.50');
  assert.equal(report.totals.commissionAmount.currency, 'USD');
  assert.equal(report.from, '2026-12-01');
  assert.equal(report.checkedAt, '2026-12-11T07:30:00.000Z');
  assert.match(describeCommissionReport(report), /2 commission\(s\), sales 169\.98 USD/);

  /* The credential travels as a header and never in the URL or the query. */
  const { url, options } = calls[0];
  assert.equal(options.headers.authorization, 'Bearer pat-test');
  assert.doesNotMatch(url, /pat-test/);
  assert.doesNotMatch(options.body, /pat-test/);
});

test('the query asks for the completeness flag, which the parser relies on', async () => {
  const query = commissionQuery('8038031', '2026-12-01', '2026-12-11');
  assert.match(query, /publisherCommissions\(forPublishers: \["8038031"\]/);
  assert.match(query, /sincePostingDate: "2026-12-01T00:00:00Z"/);
  assert.match(query, /beforePostingDate: "2026-12-11T23:59:59Z"/);
  assert.match(
    query,
    /payloadComplete/,
    'asking without this is how a partial page becomes a total',
  );
});

test('NOTHING HERE CREATES A CLICK OR AN ORDER: it only reads', async () => {
  /*
   * Generating affiliate activity is against the network's terms and is also
   * the one way to make the earnings number meaningless. Asserted rather
   * than assumed, because a future edit could add a tracking call here and
   * nothing else would notice.
   */
  const { fetchImpl, calls } = answering(commissions([]));
  await fetchCommissionReport({ ...BASE, fetchImpl });

  assert.equal(calls.length, 1, 'one request');
  /*
   * This line read `ads.api.cj.com` and so guarded the bug instead of the
   * behaviour: the product-feed host, which has no publisherCommissions
   * field. The assertion the test is FOR is the one below it — that the
   * request only ever reads. The host is corrected here, not relaxed.
   */
  assert.equal(
    calls[0].url,
    'https://commissions.api.cj.com/query',
    'to the reporting endpoint only',
  );
  assert.doesNotMatch(
    calls[0].options.body,
    /click|impression|createOrder|track/i,
    'and it asks for records, never creating activity',
  );
});

/*
 * PERSISTENCE — because the log is not readable later.
 *
 * Workers Logs retention is enabled on the runner, and this account's
 * credential has no observability scope: the API answers
 * `no_access_to_workers_observability`. So the commission answer existed only
 * in a line nobody could retrieve. These tests pin the one property that
 * matters in the stored form: A MEASURED ZERO AND AN UNANSWERED QUESTION MUST
 * NOT BOTH BECOME "0".
 */
test('a MEASURED ZERO stores a count of 0 and no reason', async () => {
  const db = createSqliteD1(await d1Schema());
  const report = {
    state: 'known',
    from: '2026-11-19',
    to: '2026-12-19',
    totals: {
      commissionCount: 0,
      saleAmount: { amount: 0, currency: 'USD' },
      commissionAmount: { amount: 0, currency: 'USD' },
    },
  };
  const { sql, values } = recordCommissionReportSql(
    report,
    '2026-12-20T02:17:12.000Z',
    'CJ_PERSONAL_ACCESS_TOKEN',
  );
  await db
    .prepare(sql)
    .bind(...values)
    .run();

  const rows = await db.prepare('SELECT * FROM catalog_commission_report').all();
  const row = rows.results[0];
  assert.equal(row.state, 'known');
  assert.equal(Number(row.commission_count), 0);
  assert.equal(row.reason, null, 'a measured zero has no reason to be unknown');
  assert.equal(row.credential_ref, 'CJ_PERSONAL_ACCESS_TOKEN');
});

test('an UNANSWERED QUESTION stores the reason and leaves every amount NULL', async () => {
  const db = createSqliteD1(await d1Schema());
  const { sql, values } = recordCommissionReportSql(
    { state: 'unknown', from: '2026-11-19', to: '2026-12-19', reason: 'CJ answered 403' },
    '2026-12-20T02:17:12.000Z',
    'CJ_PERSONAL_ACCESS_TOKEN',
  );
  await db
    .prepare(sql)
    .bind(...values)
    .run();

  const rows = await db.prepare('SELECT * FROM catalog_commission_report').all();
  const row = rows.results[0];
  assert.equal(row.state, 'unknown');
  assert.match(row.reason, /403/);
  assert.equal(row.commission_count, null, 'THE POINT: no zero for anyone to add up');
  assert.equal(row.sale_amount, null);
  assert.equal(row.commission_amount, null);
  assert.equal(row.currency, null);
});

test('the schema refuses a row that claims to be known without a count', async () => {
  const db = createSqliteD1(await d1Schema());
  await assert.rejects(() =>
    db
      .prepare(
        `INSERT INTO catalog_commission_report
           (recorded_at, window_from, window_to, state, reason, commission_count)
         VALUES ('2026-12-20T02:17:12.000Z','2026-11-19','2026-12-19','known',NULL,NULL)`,
      )
      .run(),
  );
  await assert.rejects(
    () =>
      db
        .prepare(
          `INSERT INTO catalog_commission_report
             (recorded_at, window_from, window_to, state, reason, commission_count)
           VALUES ('2026-12-20T02:17:12.000Z','2026-11-19','2026-12-19','unknown',NULL,NULL)`,
        )
        .run(),
    undefined,
    'an unknown with no reason is the exact ambiguity this table exists to prevent',
  );
});

test('the stored amount is CJ figure as stated, never converted to minor units', async () => {
  const db = createSqliteD1(await d1Schema());
  const { sql, values } = recordCommissionReportSql(
    {
      state: 'known',
      from: '2026-11-19',
      to: '2026-12-19',
      totals: {
        commissionCount: 2,
        saleAmount: { amount: 149.98, currency: 'USD' },
        commissionAmount: { amount: 7.49, currency: 'USD' },
      },
    },
    '2026-12-20T02:17:12.000Z',
    'CJ_PERSONAL_ACCESS_TOKEN',
  );
  await db
    .prepare(sql)
    .bind(...values)
    .run();
  const rows = await db.prepare('SELECT * FROM catalog_commission_report').all();
  assert.equal(rows.results[0].sale_amount, '149.98');
  assert.equal(rows.results[0].commission_amount, '7.49');
  assert.equal(rows.results[0].currency, 'USD');
});

/*
 * The first persisted commission answer, 20 December 2026, read in full:
 *
 *   state=unknown  reason="CJ answered HTTP 400"
 *
 * A 400 is not a permission problem — 401 and 403 are — so that row was
 * reporting OUR malformed request, which had been failing on every cycle
 * since the call was added and had never been readable. The row knew that
 * something was wrong and could not say what.
 *
 * These assertions are about the second half: a refusal has to carry the
 * provider's own words, minus the one identifier the query contains.
 */
test("a refusal carries CJ's own message, so the next operator knows which field", async () => {
  const body = JSON.stringify({
    errors: [
      { message: "Validation error of type FieldUndefined: Field 'sincePostingDate' is undefined" },
    ],
  });
  const detail = await refusalDetail(new Response(body, { status: 400 }), {
    publisherCid: '7654321',
    token: 't',
  });
  assert.match(detail, /FieldUndefined/);
  assert.match(detail, /sincePostingDate/);
});

test('THE PUBLISHER ID IS REMOVED even when CJ echoes the whole query back', async () => {
  const cid = '7654321';
  const body = JSON.stringify({
    errors: [{ message: `Invalid argument in publisherCommissions(forPublishers: ["${cid}"])` }],
  });
  const detail = await refusalDetail(new Response(body, { status: 400 }), {
    publisherCid: cid,
    token: 't',
  });
  assert.ok(!detail.includes(cid), 'the publisher id survived into a stored reason');
  assert.match(detail, /<publisher-cid>/, 'and it should be visible that something was removed');
});

test('several GraphQL errors are all kept — the first is not always the useful one', async () => {
  const body = JSON.stringify({
    errors: [{ message: 'first complaint' }, { message: 'second complaint' }],
  });
  const detail = await refusalDetail(new Response(body, { status: 400 }), {
    publisherCid: 'x',
    token: 't',
  });
  assert.match(detail, /first complaint/);
  assert.match(detail, /second complaint/);
});

test('a body that is not GraphQL is kept as a bounded prefix, not discarded', async () => {
  const detail = await refusalDetail(
    new Response('<html>Gateway blocked the request</html>', { status: 403 }),
    { publisherCid: 'publisher-x', token: 'pat-fixture-token-value' },
  );
  assert.match(detail, /no GraphQL errors array/);
  assert.match(detail, /bytes/, 'the shape and size are reported');
  assert.ok(
    !detail.includes('Gateway blocked'),
    'AN ARBITRARY BODY IS NEVER QUOTED. A provider that echoes the request ' +
      'echoes the Authorization header with it — which is what the fixture ' +
      'in this file has always done, and what caught the second version of ' +
      'this helper.',
  );
});

test('a long refusal is truncated rather than stored whole', async () => {
  const body = JSON.stringify({ errors: [{ message: 'x'.repeat(5000) }] });
  const detail = await refusalDetail(new Response(body, { status: 400 }), {
    publisherCid: 'x',
    token: 't',
  });
  assert.equal(detail.length, 300);
});

test('an empty body says so instead of storing nothing', async () => {
  assert.equal(
    await refusalDetail(new Response('', { status: 502 }), {
      publisherCid: 'publisher-x',
      token: 'pat-fixture-token-value',
    }),
    'no body',
  );
});

test('DESCRIBING A FAILURE NEVER THROWS A SECOND ONE', async () => {
  const broken = {
    text: () => Promise.reject(new Error('stream already consumed')),
  };
  const detail = await refusalDetail(broken, {
    publisherCid: 'publisher-x',
    token: 'pat-fixture-token-value',
  });
  assert.match(detail, /could not be read/);
  assert.match(detail, /stream already consumed/);
});

test('THE TOKEN IS REMOVED even when the provider echoes the header back', () => {
  const echoed = 'bad request: {"authorization":"Bearer pat-secret-value"} for publisher 7654321';
  const safe = redactSecrets(echoed, {
    publisherCid: '7654321',
    token: 'pat-secret-value',
  });
  assert.ok(!safe.includes('pat-secret-value'), 'the bearer value survived redaction');
  assert.ok(!safe.includes('7654321'), 'the publisher id survived redaction');
  assert.match(safe, /<token>/);
  assert.match(safe, /<publisher-cid>/);
});

test('a secret too short to be distinctive is left alone rather than mangling the message', () => {
  const message = "Validation error of type FieldUndefined: Field 'x' is undefined";
  assert.equal(
    redactSecrets(message, { publisherCid: '1', token: 't' }),
    message,
    'a one-character token matches everywhere and protects nothing; redacting ' +
      "it turns the provider's explanation into mush, which is how this " +
      'guard was found',
  );
});

/* ─────────────── the address the question is sent to ─────────────── */

/*
 * CJ PUBLISHES SEVERAL GRAPHQL APIS ON SEPARATE HOSTS, and this module spent
 * a month asking the wrong one.
 *
 * `ads.api.cj.com/query` is the Product Feed API. Commission Detail is a
 * different API at `commissions.api.cj.com/query`, documented at
 * developers.cj.com/graphql/reference/Commission Detail. This file imported
 * the feed's URL constant and posted `publisherCommissions` to the
 * product-feed schema, which has no such field.
 *
 * Production recorded the consequence twice a day, honestly, for a month:
 * state `unknown`, reason "CJ answered HTTP 400". Nothing was fabricated —
 * the pipeline was asking at an address that could not answer.
 */
test('A COMMISSION QUERY GOES TO THE COMMISSION API, not the product feed', async () => {
  const { fetchImpl, calls } = answering(commissions([]));
  await fetchCommissionReport({ ...BASE, fetchImpl });

  assert.equal(calls.length, 1, 'exactly one request');
  const url = new URL(calls[0].url);
  assert.equal(url.host, 'commissions.api.cj.com', 'the Commission Detail API, as CJ documents it');
  assert.equal(url.pathname, '/query');
  assert.notEqual(
    url.host,
    'ads.api.cj.com',
    'the product-feed host has no publisherCommissions field — that was the bug',
  );
});

test('THE EXPORTED CONSTANT NAMES THE COMMISSION HOST', () => {
  /*
   * Asserted on the constant as well as on the call, so that re-importing
   * the feed's URL cannot pass by accident if the call site is refactored.
   */
  assert.equal(CJ_COMMISSION_URL, 'https://commissions.api.cj.com/query');
});

test('THE WINDOW STAYS INSIDE CJ\u2019S DOCUMENTED 31-DAY LIMIT', () => {
  /*
   * CJ: "Date ranges of no more than 31 days are allowed in the arguments."
   * A wider window is refused by the API, which would read as `unknown`
   * forever — the same silence this fix removes.
   */
  const text = commissionQuery('8038031', '2026-11-26', '2026-12-26');
  const since = new Date(/sincePostingDate: "([^"]+)"/.exec(text)[1]);
  const before = new Date(/beforePostingDate: "([^"]+)"/.exec(text)[1]);
  const days = (before - since) / 86_400_000;
  assert.ok(days > 0, 'the window runs forwards');
  assert.ok(days <= 31, `the window is ${days} days; CJ allows at most 31`);
});
