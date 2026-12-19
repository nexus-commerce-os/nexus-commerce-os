/*
 * IS THIS ADVERTISER ACTUALLY JOINED?
 *
 * The repository has carried an unresolved contradiction for months: it
 * records the CJ application as PENDING, while a later note claims approval.
 * Both cannot be current, and nothing has been published on the strength of
 * either — correctly, because publishing a merchant's offers is the one
 * decision this project cannot take back.
 *
 * A RECURRING FEED DELIVERY IS NOT THE ANSWER. CJ keeps sending a
 * subscription that was created while a relationship existed; an export
 * landing in a mailbox says a subscription exists, not that the relationship
 * is current, and certainly not that it is in good standing. Treating
 * delivery as proof is how an unauthorised offer reaches the public.
 *
 * CJ's Advertiser Lookup API answers the actual question. Quoting its
 * documentation: "This API displays advertiser account status so publishers
 * can determine whether their joined advertisers' programs are in good
 * standing with CJ (active), or temporarily deactivated." Two independent
 * facts come back and BOTH are required here:
 *
 *   · relationship-status — joined, or not;
 *   · account-status      — the program is active, or it is not.
 *
 * Documented limit: 25 calls per minute, publishers only.
 */

/** The documented endpoint. */
export const CJ_ADVERTISER_LOOKUP_URL = 'https://advertiser-lookup.api.cj.com/v2/advertiser-lookup';

export interface CjAdvertiser {
  readonly advertiserId: string;
  readonly advertiserName: string | null;
  /** As CJ spells it, lowercased. `joined` is the only one that authorises. */
  readonly relationshipStatus: string | null;
  /** As CJ spells it, lowercased. `active` is the only one in good standing. */
  readonly accountStatus: string | null;
  readonly programUrl: string | null;
}

/*
 * SIX ANSWERS, NOT TWO.
 *
 * `ok: false` was one bucket holding a revoked relationship and a network
 * timeout, and acting on it would have been acting on both. Anything that
 * disables commercial content needs to know which it is looking at, so the
 * verdict now carries a status and the two groups are named:
 *
 *   CONFIRMED LOSS — CJ said so, in words this code recognises
 *     revoked   the relationship is explicitly ended, declined or removed
 *     expired   it explicitly lapsed
 *
 *   NOT AN ANSWER — nothing was learned, and nothing may be concluded
 *     auth_failed  our credential was rejected (401/403)
 *     timeout      the request did not finish
 *     unknown      anything else, INCLUDING a status string this code does
 *                  not recognise and an advertiser absent from the response
 *
 * The default is `unknown`, deliberately. A status CJ adds next year, or
 * spells differently, must land in the group that does nothing — never in the
 * group that withdraws products. The cost of that choice is a revocation
 * spelled unexpectedly going unnoticed by the auto-disable; the alternative
 * cost is a timeout taking a live catalogue down, and those are not
 * comparable.
 */
export type PermissionStatus =
  'approved' | 'revoked' | 'expired' | 'auth_failed' | 'timeout' | 'unknown';

/**
 * Whether CJ actually told us the rights are gone, as opposed to telling us
 * nothing. Only this may disable commercial content.
 */
export function isConfirmedLoss(status: PermissionStatus): boolean {
  return status === 'revoked' || status === 'expired';
}

/*
 * The only strings that mean a confirmed loss. Compared with punctuation and
 * spacing removed, because feeds spell these inconsistently — but NOT by
 * substring, or "notjoined" would also match a hypothetical "notjoinedyet".
 */
const REVOKED_WORDS = new Set([
  'notjoined',
  'declined',
  'terminated',
  'selfremoved',
  'removed',
  'deactivated',
  'closed',
  'rejected',
]);
const EXPIRED_WORDS = new Set(['expired', 'lapsed']);

/** `temp_removed`, `pending`, `extended` and anything unrecognised: unknown. */
function classifyStatusWord(value: string | null): Exclude<PermissionStatus, 'approved'> {
  if (value === null) return 'unknown';
  const word = value.toLowerCase().replace(/[^a-z]/g, '');
  if (REVOKED_WORDS.has(word)) return 'revoked';
  if (EXPIRED_WORDS.has(word)) return 'expired';
  return 'unknown';
}

export type RelationshipVerdict =
  | {
      readonly ok: true;
      readonly status: 'approved';
      readonly advertiser: CjAdvertiser;
      readonly checkedAt: string;
      /** What to record against the merchant row, in words a human reads. */
      readonly evidence: string;
    }
  | {
      readonly ok: false;
      readonly status: Exclude<PermissionStatus, 'approved'>;
      readonly reason: string;
      readonly advertiser: CjAdvertiser | null;
      readonly checkedAt: string;
    };

export interface VerifyOptions {
  /** The resolved personal access token. */
  readonly token: string;
  /** The PUBLISHER's CJ company id. */
  readonly requestorCid: string;
  /** The advertiser's CID to check. */
  readonly advertiserId: string;
  readonly fetchImpl?: typeof fetch;
  readonly now?: () => Date;
  readonly timeoutMs?: number;
}

/**
 * Asks CJ, and believes only an unambiguous yes.
 *
 * Every failure mode — a bad token, a network error, an advertiser that is
 * not in the response, a status CJ spells in a way this code does not
 * recognise — is `ok: false`. An unreadable answer is not a yes, and the
 * caller must treat it the same as a no.
 */
export async function verifyAdvertiserRelationship(
  options: VerifyOptions,
): Promise<RelationshipVerdict> {
  const now = options.now ?? (() => new Date());
  const checkedAt = now().toISOString();
  const doFetch = options.fetchImpl ?? fetch;

  if (options.token.trim() === '') {
    return {
      ok: false,
      // Not `unknown`: a missing credential is a fact about us, and naming it
      // separately is what stops it being read as a fact about the merchant.
      status: 'auth_failed',
      reason: 'no personal access token was provided',
      advertiser: null,
      checkedAt,
    };
  }

  const url = new URL(CJ_ADVERTISER_LOOKUP_URL);
  url.searchParams.set('requestor-cid', options.requestorCid);
  url.searchParams.set('advertiser-ids', options.advertiserId);

  let response: Response;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
  try {
    response = await doFetch(url.toString(), {
      headers: { authorization: `Bearer ${options.token}`, accept: 'application/xml' },
      signal: controller.signal,
      // `manual`, not `error`: Workers does not implement `error` and throws
      // before sending. A redirect is still refused below rather than
      // followed — this request carries a bearer token.
      redirect: 'manual',
    });
  } catch (error) {
    // An abort is OUR timer firing, so it is a timeout and nothing else.
    const aborted =
      controller.signal.aborted || (error instanceof Error && error.name === 'AbortError');
    return {
      ok: false,
      status: aborted ? 'timeout' : 'unknown',
      reason: aborted
        ? `the lookup did not finish within ${options.timeoutMs ?? 30_000}ms`
        : `the lookup failed: ${error instanceof Error ? error.message : String(error)}`,
      advertiser: null,
      checkedAt,
    };
  } finally {
    clearTimeout(timer);
  }

  if (response.status >= 300 && response.status < 400) {
    return {
      ok: false,
      status: 'unknown',
      reason: `CJ redirected the advertiser lookup (${response.status}); a token is never followed elsewhere`,
      advertiser: null,
      checkedAt,
    };
  }
  if (!response.ok) {
    /*
     * 401 and 403 are about the credential, not the relationship. CJ returns
     * 403 both for a token without scope and for a token that is fine but
     * whose publisher is not allowed to ask about this advertiser — and those
     * are indistinguishable from here, which is exactly why neither disables
     * anything. 429 and 5xx are the provider having a bad day.
     */
    const credentialRejected = response.status === 401 || response.status === 403;
    return {
      ok: false,
      status: credentialRejected ? 'auth_failed' : 'unknown',
      reason: credentialRejected
        ? `CJ rejected the credential with ${response.status}; this says nothing about the relationship`
        : `CJ answered ${response.status} to the advertiser lookup`,
      advertiser: null,
      checkedAt,
    };
  }

  const advertiser = firstAdvertiser(await response.text(), options.advertiserId);
  if (advertiser === null) {
    return {
      ok: false,
      /*
       * NOT `revoked`, however much it looks like one. An advertiser missing
       * from a lookup response is a response we cannot read — a changed
       * payload shape would produce exactly this — and a catalogue must not
       * come down because a parser stopped recognising its input.
       */
      status: 'unknown',
      reason: `advertiser ${options.advertiserId} was not in the lookup response`,
      advertiser: null,
      checkedAt,
    };
  }

  if (advertiser.relationshipStatus !== 'joined') {
    const status = classifyStatusWord(advertiser.relationshipStatus);
    return {
      ok: false,
      status,
      reason:
        `relationship-status is "${advertiser.relationshipStatus ?? 'absent'}", not "joined"` +
        (status === 'unknown'
          ? ' — and this code does not recognise that word, so it concludes nothing from it'
          : ''),
      advertiser,
      checkedAt,
    };
  }
  if (advertiser.accountStatus !== 'active') {
    const status = classifyStatusWord(advertiser.accountStatus);
    return {
      ok: false,
      status,
      reason:
        `account-status is "${advertiser.accountStatus ?? 'absent'}", not "active"` +
        (status === 'unknown'
          ? ' — and this code does not recognise that word, so it concludes nothing from it'
          : ''),
      advertiser,
      checkedAt,
    };
  }

  return {
    ok: true,
    status: 'approved',
    advertiser,
    checkedAt,
    evidence:
      `CJ Advertiser Lookup ${checkedAt}: advertiser ${advertiser.advertiserId} ` +
      `(${advertiser.advertiserName ?? 'unnamed'}) relationship-status=joined account-status=active`,
  };
}

/*
 * A DELIBERATELY SMALL XML READER.
 *
 * The response is a flat, CJ-defined document and the four values wanted from
 * it are leaf text nodes. Adding an XML parser to this package for that would
 * be a dependency, a bundle size and a parser-differential surface on a
 * response that is already authenticated — for four fields.
 *
 * What this does NOT do is anything a general parser would: no entity
 * expansion, no external entities, no namespaces, no attributes. Each regex
 * is anchored to one tag and takes the first match, and anything it cannot
 * read becomes null, which the caller treats as a refusal.
 */
function firstAdvertiser(xml: string, wanted: string): CjAdvertiser | null {
  for (const block of xml.split(/<advertiser>/i).slice(1)) {
    const advertiserId = tag(block, 'advertiser-id');
    if (advertiserId === null) continue;
    if (advertiserId !== wanted) continue;
    return {
      advertiserId,
      advertiserName: tag(block, 'advertiser-name'),
      relationshipStatus: lower(tag(block, 'relationship-status')),
      accountStatus: lower(tag(block, 'account-status')),
      programUrl: tag(block, 'program-url'),
    };
  }
  return null;
}

function tag(block: string, name: string): string | null {
  // Bounded: `[^<]*` cannot cross into the next tag, so this cannot run away
  // on a long document the way a lazy `.*?` between two tags can.
  const match = new RegExp(`<${name}>([^<]*)</${name}>`, 'i').exec(block);
  return match === null ? null : match[1].trim();
}

function lower(value: string | null): string | null {
  return value === null ? null : value.toLowerCase();
}
