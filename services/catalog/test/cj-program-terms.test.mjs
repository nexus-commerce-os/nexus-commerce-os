/*
 * THE PROGRAM TERMS READ, and the image judgement that hangs off it.
 *
 * The catalogue has held 216 product image URLs unused since the feed first
 * imported, because a URL is not a licence. These tests cover the one path
 * that can change that: reading the advertiser's own contract.
 *
 * Most of them are about the judgement REFUSING to conclude. An automatic
 * "yes" needs a live contract and special terms silent on imagery; every
 * other shape of answer — a refused query, an expired contract, terms that
 * mention photographs — withholds, and withholds in a way a human can act on.
 *
 * No socket is opened. `fetchImpl` is injected throughout.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  CJ_PROGRAM_TERMS_URL,
  IMAGE_TERM_WORDS,
  assessImagePermission,
  fetchProgramTerms,
} from '../dist/index.js';

const OPTS = { token: 'pat-xyz', publisherId: '8038031', advertiserId: '7382109' };
const NOW = () => new Date('2026-12-27T14:17:00.000Z');

function responder(payload, status = 200) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
    };
  };
  return { calls, fetchImpl };
}

function contract(overrides = {}) {
  return {
    data: {
      publisher: {
        contracts: {
          totalCount: 1,
          count: 1,
          resultList: [
            {
              startTime: '2026-08-04T10:00:00Z',
              endTime: null,
              status: 'ACTIVE',
              advertiserId: '7382109',
              programTerms: {
                id: '266444',
                name: 'Default Program Terms',
                isDefault: true,
                specialTerms: { name: null, body: null },
                actionTerms: [
                  {
                    commissions: [
                      {
                        rank: 1,
                        situation: { name: 'Default' },
                        itemList: null,
                        rate: { type: 'PERCENTAGE', value: 8, currency: 'USD' },
                      },
                    ],
                  },
                ],
              },
              ...overrides,
            },
          ],
        },
      },
    },
  };
}

/* ───────────────────────────── the read ───────────────────────────── */

test('THE CONTRACT IS READ, and the commission rate comes with it', async () => {
  const { calls, fetchImpl } = responder(contract());
  const r = await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });

  assert.equal(r.state, 'read');
  assert.equal(r.contractStatus, 'ACTIVE');
  assert.equal(r.startedAt, '2026-08-04T10:00:00Z');
  assert.equal(r.commissions.length, 1);
  assert.equal(r.commissions[0].rateType, 'PERCENTAGE');
  assert.equal(r.commissions[0].rateValue, 8);
  assert.equal(calls[0].url, CJ_PROGRAM_TERMS_URL);
  assert.equal(calls[0].init.method, 'POST');
});

test('THE TOKEN IS SENT AS A BEARER AND A REDIRECT IS NOT FOLLOWED', async () => {
  const { calls, fetchImpl } = responder(contract());
  await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });

  assert.equal(calls[0].init.headers.authorization, 'Bearer pat-xyz');
  assert.equal(
    calls[0].init.redirect,
    'manual',
    'a redirect would resend the bearer token to wherever the first hop names',
  );
});

test('THE IDS GO INTO THE QUERY, and only CJ numeric ids are allowed there', async () => {
  const { calls, fetchImpl } = responder(contract());
  await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });
  const sent = JSON.parse(calls[0].init.body).query;
  assert.match(sent, /publisherId: "8038031"/);
  assert.match(sent, /advertiserId: "7382109"/);

  /* A value that could change the shape of the query is refused, not escaped. */
  for (const bad of ['7382109"', '" OR "1', '73821 09', '', 'abc']) {
    const probe = responder(contract());
    const r = await fetchProgramTerms({
      ...OPTS,
      advertiserId: bad,
      fetchImpl: probe.fetchImpl,
      now: NOW,
    });
    assert.equal(r.state, 'unavailable', `advertiserId ${JSON.stringify(bad)}`);
    assert.equal(probe.calls.length, 0, 'and nothing is sent at all');
  }
});

test('A MISSING TOKEN IS A FACT ABOUT US, not about the advertiser', async () => {
  const { calls, fetchImpl } = responder(contract());
  const r = await fetchProgramTerms({ ...OPTS, token: '  ', fetchImpl, now: NOW });
  assert.equal(r.state, 'auth_failed');
  assert.equal(calls.length, 0);
});

test('401 AND 403 ARE auth_failed, not "no contract"', async () => {
  for (const status of [401, 403]) {
    const { fetchImpl } = responder({}, status);
    const r = await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });
    assert.equal(r.state, 'auth_failed', String(status));
  }
});

test('A GRAPHQL 200 CARRYING ERRORS IS A REFUSAL — the INC-0014 shape', async () => {
  /*
   * The commission query spent a month answering 200 with an `errors` array
   * because it named fields CJ does not have. Reading that as "no contract"
   * would turn our broken query into a statement about the advertiser.
   */
  const { fetchImpl } = responder({
    errors: [{ message: 'Cannot query field "specialTerm" on type "ProgramTerms"' }],
    data: null,
  });
  const r = await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });
  assert.equal(r.state, 'unavailable');
  assert.match(r.reason, /CJ refused the query/);
  assert.match(r.reason, /specialTerm/);
});

test('AN EMPTY RESULT LIST IS `absent`, which is not the same as unavailable', async () => {
  const { fetchImpl } = responder({
    data: { publisher: { contracts: { totalCount: 0, count: 0, resultList: [] } } },
  });
  const r = await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });
  assert.equal(r.state, 'absent');
});

test('A TIMEOUT IS A TIMEOUT, and says nothing else', async () => {
  const fetchImpl = async () => {
    const error = new Error('aborted');
    error.name = 'AbortError';
    throw error;
  };
  const r = await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });
  assert.equal(r.state, 'timeout');
});

test('AN ACTIVE CONTRACT IS PREFERRED OVER AN EXPIRED ONE HELD ALONGSIDE IT', async () => {
  const payload = {
    data: {
      publisher: {
        contracts: {
          resultList: [
            {
              status: 'EXPIRED',
              startTime: '2024-01-01T00:00:00Z',
              endTime: '2025-01-01T00:00:00Z',
              programTerms: {
                id: 'old',
                specialTerms: { name: null, body: 'No use of advertiser images.' },
                actionTerms: [],
              },
            },
            {
              status: 'ACTIVE',
              startTime: '2026-08-04T10:00:00Z',
              endTime: null,
              programTerms: {
                id: 'new',
                specialTerms: { name: null, body: null },
                actionTerms: [],
              },
            },
          ],
        },
      },
    },
  };
  const { fetchImpl } = responder(payload);
  const r = await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });
  assert.equal(r.programTermsId, 'new');
  assert.equal(
    r.specialTermsBody,
    null,
    'reading terms off the expired row would describe an arrangement that ended',
  );
});

test('THE SPECIAL TERMS ARE KEPT VERBATIM, never summarised', async () => {
  const body = 'Publishers may not use Advertiser photographs without written consent.';
  const { fetchImpl } = responder(
    contract({
      programTerms: { id: '1', specialTerms: { name: 'Creative', body }, actionTerms: [] },
    }),
  );
  const r = await fetchProgramTerms({ ...OPTS, fetchImpl, now: NOW });
  assert.equal(r.specialTermsBody, body);
});

/* ─────────────────────── the image judgement ─────────────────────── */

function reading(overrides = {}) {
  return {
    state: 'read',
    reason: null,
    checkedAt: '2026-12-27T14:17:00.000Z',
    advertiserId: '7382109',
    contractStatus: 'ACTIVE',
    startedAt: '2026-08-04T10:00:00Z',
    endedAt: null,
    programTermsId: '266444',
    programTermsName: 'Default',
    specialTermsName: null,
    specialTermsBody: null,
    commissions: [],
    ...overrides,
  };
}

test('AN ACTIVE CONTRACT WITH TERMS SILENT ON IMAGERY PERMITS IMAGES', async () => {
  const v = assessImagePermission(reading());
  assert.equal(v.verdict, 'eligible');
  assert.equal(v.imagesPermitted, 1);
  assert.match(v.reason, /ACTIVE since 2026-08-04/);
  assert.match(
    v.reason,
    /CJ publishers may use your product image/,
    'the row has to carry its evidence, not a bare conclusion',
  );
});

test('TERMS THAT MENTION IMAGERY ARE QUARANTINED, NOT REFUSED AND NOT ALLOWED', async () => {
  const v = assessImagePermission(
    reading({ specialTermsBody: 'Use of Advertiser images requires prior written approval.' }),
  );
  assert.equal(v.verdict, 'quarantined');
  assert.equal(v.imagesPermitted, 0);
  assert.deepEqual(v.matched, ['images']);
  assert.match(v.reason, /a human must read them/);
});

test('THE WORD LIST ERRS TOWARDS STOPPING — creative, logo and copyright all match', async () => {
  for (const word of ['creative', 'logo', 'copyright', 'artwork', 'photograph', 'trademark']) {
    const v = assessImagePermission(
      reading({ specialTermsBody: `Some clause about ${word} usage.` }),
    );
    assert.equal(v.verdict, 'quarantined', word);
    assert.equal(v.imagesPermitted, 0, word);
  }
  assert.ok(IMAGE_TERM_WORDS.length >= 10);
});

test('A MATCH NEVER PERMITS — it only withholds the automatic verdict', async () => {
  /*
   * Terms that EXPLICITLY allow images still quarantine, because reading
   * "may use images" correctly and "may not use images" incorrectly are the
   * same code path, and only one of those mistakes is survivable.
   */
  const v = assessImagePermission(
    reading({ specialTermsBody: 'Publishers may freely use all product images.' }),
  );
  assert.equal(v.verdict, 'quarantined');
  assert.equal(v.imagesPermitted, 0);
});

test('A CONTRACT THAT IS NOT ACTIVE PERMITS NOTHING', async () => {
  for (const status of ['EXPIRED', 'PENDING', '', null]) {
    const v = assessImagePermission(reading({ contractStatus: status }));
    assert.equal(v.verdict, 'unread', String(status));
    assert.equal(v.imagesPermitted, 0, String(status));
  }
});

test('AN UNREADABLE ANSWER PERMITS NOTHING, and says so in those words', async () => {
  for (const state of ['auth_failed', 'timeout', 'absent', 'unavailable']) {
    const v = assessImagePermission(reading({ state, reason: 'because' }));
    assert.equal(v.verdict, 'unread', state);
    assert.equal(v.imagesPermitted, 0, state);
    assert.match(v.reason, /Unread is not permissive/);
  }
});

test('THE JUDGEMENT TOUCHES NO NETWORK AND NO DATABASE', async () => {
  /*
   * Structural, not incidental: it takes a reading and returns a verdict, so
   * there is no path by which a credential or a live fetch reaches it. A
   * reviewer can confirm that by the signature alone, and this asserts the
   * signature stays that shape.
   */
  assert.equal(assessImagePermission.length, 1);
  const v = assessImagePermission(reading());
  assert.equal(typeof v.reason, 'string');
  assert.doesNotMatch(v.reason, /pat-|Bearer|token/i, 'no credential can reach the reason text');
});
