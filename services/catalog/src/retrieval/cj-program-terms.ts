/*
 * THE PROGRAM TERMS API — what our contract with an advertiser actually says.
 *
 * Until now this project knew two things about a merchant relationship:
 * `joined` and `active`, both from the Advertiser Lookup API. Those answer
 * "may we link to them". They do not answer "what did we agree to", and two
 * questions the business has been blocked on live in the answer:
 *
 *   1. MAY WE SHOW THEIR PRODUCT PHOTOGRAPHS. The catalogue has had 216
 *      image URLs sitting unused since the feed first imported, because
 *      having a URL is not having a licence and this project refuses to
 *      treat it as one. `specialTerms.body` is where an advertiser states
 *      restrictions beyond CJ's standard arrangement, so it is the document
 *      that settles it.
 *
 *   2. WHAT THE COMMISSION RATE IS. Never to rank by — that rule does not
 *      move — but a referral business that cannot state its own rate cannot
 *      forecast anything.
 *
 * WHAT THIS DELIBERATELY DOES NOT DO. It does not decide. It reads, and it
 * records what it read, including the verbatim special-terms text. The
 * judgement about images is a separate pure function below, and the row it
 * writes carries the evidence so a human can overturn it by reading the same
 * words this did.
 *
 * ENDPOINT: https://programs.api.cj.com/query (GraphQL, publishers only).
 * Documented at https://developers.cj.com/graphql/reference/Program%20Terms
 */

/** The documented endpoint. */
export const CJ_PROGRAM_TERMS_URL = 'https://programs.api.cj.com/query';

/**
 * CJ's own published statement about publisher use of the image field, which
 * is addressed to the ADVERTISER who submits the feed — so it is a term of
 * the arrangement they entered, not a claim we are making about them.
 *
 * Quoted here because the permission row has to carry its evidence, and a URL
 * that may move is not evidence on its own.
 */
export const CJ_IMAGE_FIELD_NOTE =
  'CJ Shopping Feed spec, Image Link: CJ publishers may use your product ' +
  'image in a variety of different website and business models, so providing ' +
  'the largest, highest-quality image possible enables them to resize without ' +
  'losing resolution. (developers.cj.com/docs/data-imports/product-feeds)';

export interface ProgramCommission {
  readonly rank: number | null;
  readonly situation: string | null;
  readonly itemList: string | null;
  readonly rateType: string | null;
  readonly rateValue: number | null;
  readonly currency: string | null;
}

export interface ProgramTermsReading {
  /**
   * `read` only when CJ answered with a contract for this advertiser.
   * Everything else is a fact about us or the network, never about them.
   */
  readonly state: 'read' | 'auth_failed' | 'timeout' | 'absent' | 'unavailable';
  readonly reason: string | null;
  readonly checkedAt: string;
  readonly advertiserId: string;
  readonly contractStatus: string | null;
  readonly startedAt: string | null;
  readonly endedAt: string | null;
  readonly programTermsId: string | null;
  readonly programTermsName: string | null;
  readonly specialTermsName: string | null;
  /** VERBATIM. Never summarised: the whole point is that a human can read it. */
  readonly specialTermsBody: string | null;
  readonly commissions: readonly ProgramCommission[];
}

export interface ProgramTermsOptions {
  readonly token: string;
  /** The PUBLISHER's CJ company id. Not a secret. */
  readonly publisherId: string;
  readonly advertiserId: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
}

/*
 * The query, written out rather than built, so what is asked for is readable
 * in one place. `specialTerms` and the commission rates are the whole reason
 * this exists; the rest is what identifies the contract they belong to.
 */
const QUERY = `{
  publisher {
    contracts(publisherId: "$PUB", limit: 5, filters: {advertiserId: "$ADV"}) {
      totalCount
      count
      resultList {
        startTime
        endTime
        status
        advertiserId
        programTerms {
          id
          name
          isDefault
          specialTerms { name body }
          actionTerms {
            commissions {
              rank
              situation { name }
              itemList { name }
              rate { type value currency }
            }
          }
        }
      }
    }
  }
}`;

function emptyReading(
  state: ProgramTermsReading['state'],
  reason: string,
  advertiserId: string,
  checkedAt: string,
): ProgramTermsReading {
  return {
    state,
    reason,
    checkedAt,
    advertiserId,
    contractStatus: null,
    startedAt: null,
    endedAt: null,
    programTermsId: null,
    programTermsName: null,
    specialTermsName: null,
    specialTermsBody: null,
    commissions: [],
  };
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function num(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * Reads the contract. Any answer that is not a contract is a state, never a
 * silent empty result — `absent` and `unavailable` mean different things and
 * a caller that cannot tell them apart will act on the wrong one.
 */
export async function fetchProgramTerms(
  options: ProgramTermsOptions,
): Promise<ProgramTermsReading> {
  const now = options.now ?? (() => new Date());
  const checkedAt = now().toISOString();
  const doFetch = options.fetchImpl ?? fetch;
  const { advertiserId } = options;

  if (options.token.trim() === '') {
    return emptyReading(
      'auth_failed',
      'no personal access token was provided',
      advertiserId,
      checkedAt,
    );
  }

  /*
   * The ids go into the query string, so they are checked against a pattern
   * that cannot contain a quote or a brace BEFORE they get there. CJ ids are
   * digits; anything else is refused rather than escaped.
   */
  if (!/^[0-9]{1,16}$/.test(options.publisherId) || !/^[0-9]{1,16}$/.test(advertiserId)) {
    return emptyReading(
      'unavailable',
      'publisher or advertiser id is not a CJ numeric id; nothing was sent',
      advertiserId,
      checkedAt,
    );
  }

  const query = QUERY.replace('$PUB', options.publisherId).replace('$ADV', advertiserId);

  let response: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
  try {
    response = await doFetch(CJ_PROGRAM_TERMS_URL, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${options.token}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify({ query, variables: null }),
      signal: controller.signal,
      /* This request carries a bearer token; a redirect would resend it. */
      redirect: 'manual',
    });
  } catch (error) {
    const aborted = error instanceof Error && error.name === 'AbortError';
    return emptyReading(
      aborted ? 'timeout' : 'unavailable',
      aborted ? 'the request did not finish' : `the request failed: ${String(error)}`,
      advertiserId,
      checkedAt,
    );
  } finally {
    clearTimeout(timer);
  }

  if (response.status === 401 || response.status === 403) {
    return emptyReading(
      'auth_failed',
      `CJ rejected the credential (${response.status})`,
      advertiserId,
      checkedAt,
    );
  }
  if (response.status >= 300 && response.status < 400) {
    return emptyReading(
      'unavailable',
      `CJ answered a redirect (${response.status}), which is not followed with a token attached`,
      advertiserId,
      checkedAt,
    );
  }
  if (!response.ok) {
    return emptyReading('unavailable', `CJ answered ${response.status}`, advertiserId, checkedAt);
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return emptyReading(
      'unavailable',
      'CJ answered something that is not JSON',
      advertiserId,
      checkedAt,
    );
  }

  const root = body as {
    errors?: readonly { message?: string }[];
    data?: { publisher?: { contracts?: { resultList?: readonly unknown[] } } };
  };

  /*
   * GRAPHQL ANSWERS 200 AND THEN SAYS NO. An `errors` array with data absent
   * is a refusal, and reporting it as "no contract" would turn our own broken
   * query into a statement about the advertiser. INC-0014 was exactly this.
   */
  const errors = Array.isArray(root.errors) ? root.errors : [];
  const list = root.data?.publisher?.contracts?.resultList;
  if (errors.length > 0 && (list === undefined || list.length === 0)) {
    const first = str(errors[0]?.message) ?? 'no message';
    return emptyReading('unavailable', `CJ refused the query: ${first}`, advertiserId, checkedAt);
  }
  if (!Array.isArray(list) || list.length === 0) {
    return emptyReading(
      'absent',
      'CJ returned no contract for this advertiser under this publisher id',
      advertiserId,
      checkedAt,
    );
  }

  /*
   * PREFER AN ACTIVE CONTRACT. A publisher can hold an expired one alongside
   * a live one, and reading terms off the expired row would describe an
   * arrangement that ended.
   */
  const rows = list as readonly {
    startTime?: unknown;
    endTime?: unknown;
    status?: unknown;
    programTerms?: {
      id?: unknown;
      name?: unknown;
      specialTerms?: { name?: unknown; body?: unknown } | null;
      actionTerms?: readonly { commissions?: readonly unknown[] }[];
    } | null;
  }[];
  const active = rows.find((row) => String(row.status ?? '').toUpperCase() === 'ACTIVE');
  const row = active ?? rows[0];
  const terms = row.programTerms ?? null;

  const commissions: ProgramCommission[] = [];
  for (const action of terms?.actionTerms ?? []) {
    for (const raw of action.commissions ?? []) {
      const c = raw as {
        rank?: unknown;
        situation?: { name?: unknown } | null;
        itemList?: { name?: unknown } | null;
        rate?: { type?: unknown; value?: unknown; currency?: unknown } | null;
      };
      commissions.push({
        rank: num(c.rank),
        situation: str(c.situation?.name),
        itemList: str(c.itemList?.name),
        rateType: str(c.rate?.type),
        rateValue: num(c.rate?.value),
        currency: str(c.rate?.currency),
      });
    }
  }

  return {
    state: 'read',
    reason: null,
    checkedAt,
    advertiserId,
    contractStatus: str(row.status),
    startedAt: str(row.startTime),
    endedAt: str(row.endTime),
    programTermsId: str(terms?.id),
    programTermsName: str(terms?.name),
    specialTermsName: str(terms?.specialTerms?.name),
    specialTermsBody: str(terms?.specialTerms?.body),
    commissions,
  };
}

/* ───────────────────────── the image judgement ───────────────────────── */

/**
 * Words that mean a human has to read the terms before any image is shown.
 *
 * Deliberately WIDE and deliberately one-directional: a match never permits
 * anything, it only withholds the automatic verdict. A restriction spelled in
 * a way this list does not contain is the failure mode to fear, so the list
 * errs towards matching — "creative", "asset" and "logo" are here even though
 * most of their uses will be harmless, because a false stop costs a question
 * and a false go costs a licence.
 */
export const IMAGE_TERM_WORDS: readonly string[] = [
  'image',
  'images',
  'imagery',
  'photo',
  'photograph',
  'picture',
  'creative',
  'creatives',
  'asset',
  'assets',
  'logo',
  'trademark',
  'artwork',
  'copyright',
];

export interface ImagePermissionVerdict {
  /** Matches `catalog_source_permission.verdict`. */
  readonly verdict: 'eligible' | 'quarantined' | 'unread';
  readonly imagesPermitted: 0 | 1;
  /** Written into the row. Carries the evidence, never a bare conclusion. */
  readonly reason: string;
  /** The words that stopped an automatic verdict, if any. */
  readonly matched: readonly string[];
}

/**
 * THE JUDGEMENT, with no network and no database in it.
 *
 * Three outcomes and one rule behind them: an automatic yes requires a live
 * contract AND special terms that say nothing about imagery. Everything else
 * withholds.
 *
 *   eligible    the contract is ACTIVE and its special terms are silent on
 *               imagery, so CJ's standard arrangement is the whole of it —
 *               and CJ publishes, to the advertiser submitting the feed, that
 *               publishers may use the product image.
 *
 *   quarantined the special terms DO mention imagery. Not a refusal: a
 *               referral to a human, with the matched words and the verbatim
 *               text recorded so they can read what this read.
 *
 *   unread      nothing was learned, or the contract is not active. Unread is
 *               not permissive — that sentence is in the migration that
 *               created this table and it has not changed.
 */
export function assessImagePermission(reading: ProgramTermsReading): ImagePermissionVerdict {
  if (reading.state !== 'read') {
    return {
      verdict: 'unread',
      imagesPermitted: 0,
      reason: `the program terms could not be read (${reading.state}: ${reading.reason ?? 'no reason given'}). Unread is not permissive.`,
      matched: [],
    };
  }

  const status = (reading.contractStatus ?? '').toUpperCase();
  if (status !== 'ACTIVE') {
    return {
      verdict: 'unread',
      imagesPermitted: 0,
      reason: `the contract status is ${status === '' ? 'absent' : status}, not ACTIVE. Only a live contract carries a licence.`,
      matched: [],
    };
  }

  const body = reading.specialTermsBody ?? '';
  const name = reading.specialTermsName ?? '';
  const haystack = `${name}\n${body}`.toLowerCase();
  const matched = IMAGE_TERM_WORDS.filter((word) => new RegExp(`\\b${word}\\b`).test(haystack));

  if (matched.length > 0) {
    return {
      verdict: 'quarantined',
      imagesPermitted: 0,
      reason:
        `the advertiser's special terms mention ${matched.join(', ')} — a human must read them ` +
        `before any image is published. Verbatim text is recorded alongside this row.`,
      matched,
    };
  }

  return {
    verdict: 'eligible',
    imagesPermitted: 1,
    reason:
      `contract ACTIVE since ${reading.startedAt ?? 'an unstated date'}; special terms ` +
      `${body === '' ? 'are empty' : 'say nothing about imagery'}, so CJ's standard arrangement ` +
      `is the whole of it. ${CJ_IMAGE_FIELD_NOTE}`,
    matched: [],
  };
}
