/*
 * THE CLAIM RULES, IN ONE PLACE.
 *
 * These were written twice: once in a CI test that scanned source, once in a
 * script that audited the live site. The two drifted, and the live one caught
 * four things the CI one did not — the same duplicated-text failure the rules
 * themselves exist to catch. So they live here, and both callers import them.
 *
 *   scripts/audit-live-claims.mjs    fetches production, judges rendered HTML
 *   test/commercial-claims.test.mjs  judges source, in CI, before deploy
 *
 * Neither is redundant. CI catches a claim before it ships; the live audit
 * catches one that reaches the page by a route source-scanning cannot follow
 * — a shared component, generated metadata, JSON-LD assembled from a FAQ
 * array. On 19 December the four that survived every source check were
 * exactly those: two FAQ answers, one of them duplicated into JSON-LD.
 */

export const UNAVAILABLE = 'UNAVAILABLE';
export const UNKNOWN = 'UNKNOWN';
export const CONFIRMED_ZERO = 'CONFIRMED_ZERO';

/*
 * The whole of INC-0006 lived in the gap between "Pre-launch." and
 * "· pre-launch". Punctuation, case, unicode dashes, non-breaking spaces and
 * word-joining hyphens are all removed, so a phrase matches however it is
 * typeset. Hyphenated words collapse to one token: "pre-launch" -> "prelaunch".
 */
export function normalise(text) {
  return text
    .toLowerCase()
    .replace(/[\u00a0\u2007\u202f]/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/&nbsp;?/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/[-–—_]/g, '')
    .replace(/[^\p{L}\p{N}$%.\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function phrase(text) {
  return normalise(text);
}

/*
 * Each claim is a question asked of production, and the forbidden phrasings
 * are what the answer rules out. `allow` entries must say why they are
 * legitimate — a bare exception is how a guard rots.
 */
export function claimsFor(state) {
  const live = state.products > 0;
  const oneMerchant = state.approvedMerchants >= 1;
  const noComparison = state.approvedMerchants < 2;

  return [
    {
      id: 'denies-partnership',
      direction: 'understated',
      when: oneMerchant && state.trackingLinksLive,
      because: `${state.approvedMerchants} merchant approved and tracking links are live`,
      forbid: [
        'no active affiliate partnership',
        'no affiliate partnership',
        'no merchant is connected',
        'no merchant partnerships',
        'no live data source',
        'currently earns us anything',
        'no connected merchant feed',
        'no merchant feed catalogue or partnership is connected',
        'no merchant feed catalogue or commission data is connected',
      ],
    },
    {
      id: 'denies-launch',
      direction: 'understated',
      when: live,
      because: `${state.products} products are published at generation ${state.generation}`,
      forbid: [
        'prelaunch',
        'nothing live',
        'nothing connected yet',
        'before the product exists',
        'the product is not built',
        'no ranker exists',
        'there is no ranker',
        'no catalogue exists',
      ],
      allow: [
        {
          text: 'prelaunch theatre',
          why: 'names the practice of inventing team pages, not this site’s status',
        },
        {
          text: 'prelaunch text',
          why: 'the disclosure page’s account of what it used to say — history, not a claim',
        },
      ],
    },
    {
      id: 'promises-shipping',
      direction: 'overstated',
      when: state.withVerifiedShipping === 0 && state.sampled > 0,
      because: `0 of ${state.sampled} sampled offers carry a verified delivered total`,
      forbid: [
        'free shipping',
        'free delivery',
        'shipping included',
        'lowest delivered price',
        'cheapest delivered',
        'delivered total shown',
      ],
    },
    {
      id: 'asserts-no-purchases',
      direction: 'overstated',
      when: state.commissionReporting === UNAVAILABLE,
      because: 'commission reporting is UNAVAILABLE, which is not the same as zero',
      forbid: [
        'nobody has bought anything',
        'no purchase has ever been made',
        'no one has bought',
        'zero commission earned',
        'we have earned nothing',
      ],
    },
    {
      id: 'claims-savings',
      direction: 'overstated',
      when: state.confirmedSavings === 0,
      because: 'CONFIRMED_ZERO savings — none has been confirmed, so none may be claimed',
      forbid: ['we have saved', 'saved shoppers', 'have saved our', 'total saved so far'],
    },
    {
      id: 'claims-comparison',
      direction: 'overstated',
      when: noComparison,
      because: `${state.approvedMerchants} merchant is not a comparison between merchants`,
      forbid: [
        'we compare merchants',
        'compared across merchants',
        'compare prices across retailers',
        'cheapest across stores',
      ],
    },
  ].filter((claim) => claim.when);
}

/*
 * Pairs that must never both be true of one page. This is the INC-0005 shape:
 * a banner saying one thing and a card beneath it saying the opposite, each
 * individually passing every phrase check.

/*
 * Pairs that must never both be true of one page. This is the INC-0005 shape:
 * a banner saying one thing and a card beneath it saying the opposite, each
 * individually passing every phrase check.
 */
export const CONTRADICTIONS = [
  {
    id: 'ranker',
    a: { label: 'says a ranker runs', any: ['a ranker now exists', 'ranker now exists and runs'] },
    b: { label: 'says no ranker exists', any: ['there is no ranker', 'no ranker exists'] },
  },
  {
    id: 'partnership',
    a: { label: 'names an active partnership', any: ['one active affiliate partnership'] },
    b: {
      label: 'denies any partnership',
      any: ['no active affiliate partnership', 'no affiliate partnership'],
    },
  },
  {
    id: 'feed',
    a: {
      label: 'says a feed is live',
      any: ['a single authorised feed is live', 'merchant feed is live'],
    },
    b: {
      label: 'says no feed is connected',
      any: ['no merchant feed', 'no connected merchant feed'],
    },
  },
];
