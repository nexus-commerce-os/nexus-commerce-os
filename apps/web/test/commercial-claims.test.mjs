/*
 * WHAT THE SITE SAYS ABOUT THE BUSINESS, CHECKED AGAINST WHAT THE BUSINESS IS.
 *
 * WHY THIS FILE EXISTS. For nine days `/disclosure` said "no active affiliate
 * partnership and no live data source. No link on this site currently earns us
 * anything", while 213 product pages said "may earn Honest Total a commission"
 * and every outbound link went through CJ's tracking domain. Six other pages
 * said the product was not launched. Every test passed the whole time.
 *
 * Nothing was broken. Each sentence was true when written, and the world moved
 * underneath it. That is the failure mode no guard here was looking for,
 * because every other guard points at claims that are too STRONG — and a claim
 * that is too weak passes all of them and reads as modesty.
 *
 * SO THIS TEST CHECKS BOTH DIRECTIONS. The state below is the single place the
 * commercial facts are written down. Change a fact, and this test names every
 * page that now contradicts it. It cannot know whether the state itself is
 * true — that is a human reading production — but it makes the state and the
 * copy impossible to drift apart silently, which is the whole of the bug.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { extname, join, relative } from 'node:path';
import { test } from 'node:test';

const WEB = fileURLToPath(new URL('..', import.meta.url));
const APP = join(WEB, 'src', 'app');

/*
 * THE MEASURED COMMERCIAL STATE. Every value here was read from production
 * D1 or from honesttotal.com on 19 December 2026, not assumed.
 *
 * WHEN ANY OF THIS CHANGES, CHANGE IT HERE FIRST. The failures will tell you
 * which sentences on the site have stopped being true.
 */
const STATE = {
  /** `catalog_merchant` rows with relationship='approved'. */
  approvedMerchants: 1,
  /** Outbound product links carry affiliate tracking. */
  trackingLinksLive: true,
  /** CJ transaction/commission reporting is wired up. */
  commissionReportingConnected: false,
  /** Offers whose shipping the merchant actually stated. */
  offersWithVerifiedShipping: 0,
  /** Savings that have reached the Confirmed state. */
  confirmedSavings: 0,
};

/** Source files that render copy, with comments stripped: a comment ships nothing. */
function pages() {
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (extname(entry.name) === '.tsx') out.push(full);
    }
  };
  walk(APP);
  return out.map((file) => ({
    file: relative(WEB, file).replace(/\\/g, '/'),
    // Block comments, JSX comment wrappers and line comments, in that order.
    text: readFileSync(file, 'utf8')
      .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, ' ')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/^\s*\/\/.*$/gm, ' '),
  }));
}

/**
 * Each rule forbids phrases while its condition holds. `direction` is only
 * for the failure message, but it is the point: both directions are bugs.
 */
const RULES = [
  {
    direction: 'understated',
    when: () => STATE.approvedMerchants >= 1 && STATE.trackingLinksLive,
    why: 'a merchant is approved and links earn commission, so the site must not deny the relationship',
    forbid: [
      'no active affiliate partnership',
      'no affiliate partnership',
      'no merchant is connected',
      'no merchant partnerships',
      'no live data source',
      'currently earns us anything',
      'no connected merchant feed',
      'Pre-launch.',
    ],
  },
  {
    /*
     * THE RULE THIS FILE SHOULD HAVE HAD ON 19 DECEMBER.
     *
     * The first version forbade the exact string 'Pre-launch.' — with the
     * period, because that is how the banners wrote it. Every banner was
     * fixed and the suite went green, while NINETEEN page footers still read
     * "· pre-launch", /about's own og:title read "Independent, self-funded,
     * and pre-launch — in writing", and the site-wide description said
     * "Method published, nothing live". None of them had a period after the
     * word, so none of them matched.
     *
     * Metadata is the worst place to leave this: a footer is seen by someone
     * already on the page, but og:title and description are what a search
     * result and a shared link show to someone who has not arrived yet.
     *
     * So the phrase is forbidden, not one punctuation of it, and the
     * exceptions are listed by name.
     */
    direction: 'understated',
    when: () => STATE.approvedMerchants >= 1,
    why: 'a live catalogue may not call itself pre-launch, in body text or in metadata',
    forbid: ['pre-launch', 'nothing connected yet', 'nothing live', 'before the product exists'],
    // These describe the PRACTICE of pre-launch theatre, or the site's own
    // history of having said it. Neither is a claim about today's status.
    allow: ['pre-launch theatre', 'pre-launch text'],
  },
  {
    direction: 'understated',
    when: () => STATE.approvedMerchants >= 1,
    why: 'products are live, so the site must not say the product is unbuilt',
    forbid: ['the product is not built', 'no ranker exists'],
  },
  {
    direction: 'overstated',
    when: () => STATE.offersWithVerifiedShipping === 0,
    why: 'no merchant has stated shipping, so no page may promise a delivered price or free delivery',
    forbid: ['free shipping', 'free delivery', 'shipping included', 'lowest delivered price'],
  },
  {
    direction: 'overstated',
    when: () => !STATE.commissionReportingConnected,
    why: 'without reporting we cannot know what was bought, so no page may assert that nothing was',
    forbid: ['nobody has bought anything', 'no purchase has ever been made'],
  },
  {
    direction: 'overstated',
    when: () => STATE.confirmedSavings === 0,
    why: 'no saving has been confirmed, so no page may say savings were delivered to anyone',
    forbid: ['we have saved', 'saved shoppers', 'have saved our', 'total saved so far'],
  },
  {
    direction: 'overstated',
    when: () => STATE.approvedMerchants < 2,
    why: 'one merchant is not a comparison, so no page may claim merchants are being compared today',
    forbid: ['we compare merchants', 'compared across merchants'],
  },
];

for (const rule of RULES) {
  if (!rule.when()) continue;
  test(`no ${rule.direction} claim: ${rule.why}`, () => {
    const found = [];
    for (const page of pages()) {
      // Sanctioned uses are removed first, so a forbidden phrase that is only
      // ever part of a longer allowed one does not register.
      let text = page.text.toLowerCase();
      for (const allowed of rule.allow ?? []) {
        text = text.split(allowed.toLowerCase()).join(' ');
      }
      for (const phrase of rule.forbid) {
        if (text.includes(phrase.toLowerCase())) {
          found.push(`${page.file} says "${phrase}"`);
        }
      }
    }
    assert.deepEqual(
      found,
      [],
      `${rule.why}\n  ${found.join('\n  ')}\n` +
        '  If the commercial state changed, update STATE in this file and the copy with it.',
    );
  });
}

test('the state is the only place these facts are written down', () => {
  // A rule whose condition is false protects nothing, which is fine — but a
  // rule list that no longer mentions a state field is a field nobody checks.
  const source = readFileSync(fileURLToPath(import.meta.url), 'utf8');
  for (const key of Object.keys(STATE)) {
    // The declaration is `key:`, without the `STATE.` prefix, so every
    // occurrence of `STATE.key` is a read. One is enough; none is the bug.
    const reads = source.split(`STATE.${key}`).length - 1;
    assert.ok(reads >= 1, `STATE.${key} is declared but no rule reads it`);
  }
});

test('A COMMENT IS NOT A CLAIM — the stripper removes what does not render', () => {
  // The incident comments quote the false sentences verbatim, on purpose. If
  // stripping ever breaks, every rule above fails at once and this says why.
  const disclosure = pages().find((p) => p.file.endsWith('app/disclosure/page.tsx'));
  assert.ok(disclosure, 'the disclosure page must exist');
  assert.ok(
    !disclosure.text.includes('NO LINK ON THIS SITE CURRENTLY EARNS US ANYTHING'),
    'the quoted-in-a-comment version of the old claim must not be read as copy',
  );
  assert.ok(disclosure.text.includes('CJ Affiliate'), 'but the real copy must still be read');
});
