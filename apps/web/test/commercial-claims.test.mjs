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
/*
 * The rules themselves are shared with scripts/audit-live-claims.mjs, which
 * judges the LIVE site. They were written twice and drifted, and the live copy
 * caught four things this one did not — the same duplicated-text failure the
 * rules exist to catch. One copy now, two callers.
 */
import { CONTRADICTIONS, claimsFor, phrase } from '../scripts/lib/claims.mjs';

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
    text: readFileSync(file, 'utf8')
      // Block comments, JSX comment wrappers and line comments, in that order.
      // A comment ships nothing, so it cannot be a claim.
      .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, ' ')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/^\s*\/\/.*$/gm, ' ')
      /*
       * AND THE ATTRIBUTES THAT ARE NOT WORDS ANYONE READS. There is a CSS
       * class called `prelaunch` on nineteen pages, used for the muted
       * paragraph style. The normaliser folds "pre-launch" to "prelaunch" so
       * that punctuation cannot hide a claim, and that is exactly what makes
       * the class name collide with one. The live audit never saw it, because
       * it reads rendered text; this scanner reads source, so it has to model
       * what a visitor can actually read.
       *
       * Only className, id and style go. href and aria-label stay, because a
       * link's target and a label ARE read — by a crawler and by a screen
       * reader respectively, and a false claim in either still counts.
       */
      .replace(/className\s*=\s*(["'])[\s\S]*?\1/g, ' ')
      .replace(/className\s*=\s*\{[^{}]*\}/g, ' ')
      .replace(/\bid\s*=\s*(["'])[\s\S]*?\1/g, ' ')
      .replace(/style\s*=\s*\{\{[\s\S]*?\}\}/g, ' '),
  }));
}

/*
 * The claims are derived from STATE the same way the live audit derives them
 * from production, so the two ask the same questions of different evidence.
 */
const CLAIMS = claimsFor({
  products: STATE.approvedMerchants >= 1 ? 215 : 0,
  generation: 38,
  approvedMerchants: STATE.approvedMerchants,
  trackingLinksLive: STATE.trackingLinksLive,
  commissionReporting: STATE.commissionReportingConnected ? 'VERIFIED' : 'UNAVAILABLE',
  confirmedSavings: STATE.confirmedSavings,
  withVerifiedShipping: STATE.offersWithVerifiedShipping,
  sampled: 215,
});

for (const claim of CLAIMS) {
  test(`no ${claim.direction} claim: ${claim.because}`, () => {
    const found = [];
    for (const page of pages()) {
      // Normalised, so punctuation cannot hide a claim. INC-0006 was exactly
      // the gap between "Pre-launch." and "· pre-launch".
      let text = phrase(page.text);
      for (const allowed of claim.allow ?? []) {
        text = text.split(phrase(allowed.text)).join(' ');
      }
      for (const forbidden of claim.forbid) {
        if (text.includes(phrase(forbidden))) {
          found.push(`${page.file} says "${forbidden}"`);
        }
      }
    }
    assert.deepEqual(
      found,
      [],
      `${claim.because}\n  ${found.join('\n  ')}\n` +
        '  If the commercial state changed, update STATE in this file and the copy with it.',
    );
  });
}

test('NO PAGE CONTRADICTS ITSELF', () => {
  // INC-0005's shape: a corrected banner above a card that still said the
  // opposite. Each sentence passes every phrase check on its own.
  const found = [];
  for (const page of pages()) {
    const text = phrase(page.text);
    for (const pair of CONTRADICTIONS) {
      const hasA = pair.a.any.some((t) => text.includes(phrase(t)));
      const hasB = pair.b.any.some((t) => text.includes(phrase(t)));
      if (hasA && hasB) {
        found.push(`${page.file} ${pair.a.label} AND ${pair.b.label}`);
      }
    }
  }
  assert.deepEqual(
    found,
    [],
    `a page may not assert a thing and its opposite\n  ${found.join('\n  ')}`,
  );
});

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

/*
 * THE PROMISE THAT HAD TO BE KEPT WHEN IT BECAME INCONVENIENT.
 *
 * /cookies said, in public and unprompted, that adding analytics of any kind
 * would be "published here first, named specifically, and dated". On
 * 1 Jan 2027 outbound click counting was added. That sentence was therefore a
 * debt, and these tests are what stop it being quietly defaulted on — by
 * tying the privacy pages to the CODE, so that counting clicks without saying
 * so breaks the build rather than merely being wrong.
 */

const privacyPage = (name) => readFileSync(join(APP, name, 'page.tsx'), 'utf8');
const countingExists = () =>
  readFileSync(join(WEB, 'worker', 'catalog.ts'), 'utf8').includes('recordOutboundClick');

test('IF THE CODE COUNTS CLICKS, EVERY PRIVACY PAGE SAYS SO', () => {
  assert.ok(countingExists(), 'precondition: the worker must actually count clicks');

  for (const name of ['cookies', 'faq', 'disclosure']) {
    assert.match(
      privacyPage(name),
      /1 January 2027/,
      `/${name} must name the date counting began — the page promised "named specifically, and dated"`,
    );
  }
});

test('AND NO PAGE STILL CLAIMS THERE IS NO ANALYTICS', () => {
  assert.ok(countingExists(), 'precondition: the worker must actually count clicks');

  assert.doesNotMatch(
    privacyPage('faq').replace(/\s+/g, ' '),
    /There is no analytics, no cookie and no fingerprinting/,
    'the FAQ still denies analytics outright while the worker counts clicks',
  );
  assert.doesNotMatch(
    privacyPage('disclosure').replace(/\s+/g, ' '),
    /If analytics are ever added, this page will name them/,
    'the disclosure still speaks of analytics as hypothetical',
  );
});

test('the things that are STILL true are not given away with them', () => {
  /*
   * The correction must not overshoot. No cookie is set, nothing
   * third-party is embedded, and no reader is distinguishable — all three
   * survived this change and the pages must keep saying so, or the honesty
   * runs backwards and understates the site.
   */
  assert.match(privacyPage('cookies'), /sets no cookies at all/);
  assert.match(
    privacyPage('faq').replace(/\s+/g, ' '),
    /not distinguishable from any other reader/,
  );
  assert.match(privacyPage('disclosure'), /embeds no third-party trackers/);
});

test('the count is never described as people', () => {
  const said = privacyPage('cookies').replace(/\s+/g, ' ');
  assert.match(said, /recorded clicks/, 'the page must name what the number actually is');
  assert.match(said, /Automated traffic is counted too/, 'and admit bots are in it');
});

/*
 * THE PAGES AND THE DEPLOYED CONFIGURATION MUST NOT DRIFT APART.
 *
 * The privacy pages now state that click counting is switched OFF. That is
 * true only while `OUTBOUND_REDIRECT` is not set to '1' in wrangler.toml. The
 * day somebody turns it on, those pages become false — quietly, with nothing
 * failing — and a privacy page that is quietly false is worse than one that
 * never made the promise.
 *
 * So the claim is tied to the configuration rather than to anybody's memory.
 */
const SAYS_OFF = /switched <strong>off<\/strong>|switched OFF|switched off|Not running yet/;

function redirectEnabledInDeploy() {
  const toml = readFileSync(join(WEB, 'wrangler.toml'), 'utf8');
  return /^\s*OUTBOUND_REDIRECT\s*=\s*["']1["']/m.test(toml);
}

test('IF COUNTING IS OFF, EVERY PRIVACY PAGE SAYS IT IS OFF', () => {
  if (redirectEnabledInDeploy()) return; // the other test owns that case
  for (const name of ['cookies', 'faq', 'disclosure']) {
    assert.match(
      privacyPage(name),
      SAYS_OFF,
      `/${name} must not describe click counting as happening while it is switched off`,
    );
  }
});

test('AND IF IT IS TURNED ON, NO PAGE MAY STILL SAY IT IS OFF', () => {
  if (!redirectEnabledInDeploy()) return; // the other test owns that case
  for (const name of ['cookies', 'faq', 'disclosure']) {
    assert.doesNotMatch(
      privacyPage(name),
      SAYS_OFF,
      `/${name} still says counting is off, but wrangler.toml has turned it on`,
    );
  }
});

test('exactly one of those two cases is live, so neither can pass by being skipped', () => {
  /*
   * Both tests above begin with a conditional return. Without this, deleting
   * the flag from wrangler.toml AND the wording from the pages would leave
   * both of them vacuously green. This asserts the pair is exhaustive.
   */
  const off = SAYS_OFF.test(privacyPage('cookies'));
  assert.equal(
    off,
    !redirectEnabledInDeploy(),
    'the cookies page and wrangler.toml disagree about whether clicks are counted',
  );
});
