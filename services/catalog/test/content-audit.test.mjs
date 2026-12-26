/*
 * THE TEST FOR THIS MODULE IS THE INCIDENT ITSELF.
 *
 * Every page body below is the real wording that was live on 2026-12-20,
 * and every one of the four findings is one that a unit test could not have
 * caught, because nothing in the source was wrong. If this audit cannot
 * reproduce all four, it would not have prevented the incident it exists
 * for, whatever else it reports.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AUDITED_PATHS, auditPublicClaims, countClaims } from '../dist/automation/content-audit.js';

/** The live catalogue as it actually stood when those four claims were up. */
const TRUTH = {
  products: 212,
  merchants: 1,
  manufacturers: 5,
  pricedOffers: 212,
  deliveredTotalOffers: 0,
};

function serve(pages) {
  return async (url) => {
    const path = new URL(url).pathname;
    const body = pages[path];
    if (body === undefined) return { ok: true, status: 200, text: async () => '<p>nothing</p>' };
    if (typeof body === 'number') return { ok: false, status: body, text: async () => '' };
    return { ok: true, status: 200, text: async () => body };
  };
}

const CLEAN = Object.fromEntries(AUDITED_PATHS.map((path) => [path, '<p>nothing claimed</p>']));

async function audit(pages, truth = TRUTH) {
  return auditPublicClaims({
    origin: 'https://honesttotal.com',
    fetcher: serve({ ...CLEAN, ...pages }),
    truth,
  });
}

test('A PAGE THAT CLAIMS 215 PRODUCTS WHEN 212 ARE PUBLISHED IS CAUGHT', async () => {
  const found = await audit({
    '/faq': '<p>We compare 215 products from one merchant today.</p>',
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].kind, 'claim_contradicted');
  assert.equal(found[0].severity, 'critical');
  assert.match(found[0].detail, /215 products/);
  assert.match(found[0].detail, /212 are published/);
});

test('THE EXACT FIGURE IS THE CLAIM — one off is as wrong as a hundred off', async () => {
  /*
   * These pages print an exact number, not an estimate. A tolerance would
   * mean deciding how large a false claim has to be before it counts.
   */
  const near = await audit({ '/faq': '<p>213 products</p>' });
  assert.equal(near.length, 1, '213 against 212 is a contradiction');
  const right = await audit({ '/faq': '<p>212 products</p>' });
  assert.deepEqual(right, [], 'and the true figure raises nothing');
});

test('"brands 1" over five classified manufacturers is caught', async () => {
  const found = await audit({ '/products': '<p>merchants 1 brands 1 categories 25</p>' });
  assert.equal(found.length, 1);
  assert.match(found[0].detail, /counts advertisers, not brands/);
});

test('a page denying that prices are served, while 212 carry one, is caught', async () => {
  const found = await audit({
    '/for-developers': '<p>No price is served today; the API returns identity only.</p>',
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, 'critical');
  assert.match(found[0].detail, /212 active offers carry one/);
});

test('a delivered-total ranking shown on a catalogue with none is caught', async () => {
  const found = await audit({
    '/how-we-rank': '<p>Sort by delivered_total_asc to see the lowest delivered price.</p>',
  });
  assert.ok(found.length >= 1);
  assert.match(found[0].detail, /not one active offer has both shipping and fees verified/);
});

test('ALL FOUR OF THE 2026-12-20 CLAIMS ARE CAUGHT TOGETHER', async () => {
  const found = await audit({
    '/faq': '<p>215 products</p>',
    '/how-we-rank': '<p>215 products, ranked by delivered_total_asc.</p>',
    '/products': '<p>brands 1</p>',
    '/for-developers': '<p>No price is served today.</p>',
  });
  const kinds = found.map((condition) => condition.key.split(':')[1]);
  for (const expected of ['count', 'brand-label', 'no-price', 'delivered-total']) {
    assert.ok(kinds.includes(expected), `the ${expected} contradiction must be reported`);
  }
});

test('A PAGE THAT WILL NOT LOAD IS NOT A PAGE THAT AGREES WITH US', async () => {
  /*
   * Skipping an unreachable page quietly turns an outage into a clean
   * audit, which is the one result this module must never produce by
   * accident.
   */
  const found = await audit({ '/faq': 500 });
  assert.equal(found.length, 1);
  assert.match(found[0].detail, /HTTP 500/);
  assert.match(found[0].detail, /could not be checked/);
});

test('a fetch that throws is reported, not swallowed', async () => {
  const found = await auditPublicClaims({
    origin: 'https://honesttotal.com',
    fetcher: async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    },
    truth: TRUTH,
  });
  assert.equal(found.length, AUDITED_PATHS.length, 'every page is reported, not just the first');
  assert.match(found[0].detail, /ENOTFOUND/);
});

test('A CLAIM HIDDEN IN A SCRIPT TAG IS NOT A CLAIM A READER SEES', async () => {
  const found = await audit({
    '/faq': '<script>const copy = "215 products";</script><p>212 products</p>',
  });
  assert.deepEqual(found, [], 'structured data and page scripts are not prose');
});

test('A NUMBER THAT IS NOT A CATALOGUE COUNT IS LEFT ALONE', async () => {
  /*
   * An audit that flagged every integer would be noise, and noise is how a
   * real finding goes unread. The number has to sit next to a word the
   * catalogue is actually measured in.
   */
  assert.deepEqual(countClaims('D1 refuses more than 100 bound parameters'), []);
  assert.deepEqual(countClaims('founded in 2026, serving 1000 visitors'), []);
  assert.deepEqual(countClaims('25 categories'), [], 'categories are not the product count');
  assert.deepEqual(countClaims('212 products'), [212]);
  assert.deepEqual(countClaims('212 items'), [212]);
});

test('a clean site raises nothing at all', async () => {
  assert.deepEqual(await audit({}), []);
});

test('PER-CATEGORY COUNTS ON /categories ARE NOT CONTRADICTIONS', async () => {
  /*
   * FOUND BY RUNNING THIS AUDIT AGAINST THE LIVE SITE, not by reading the
   * code: /categories prints "Accessories 14 products", "headphone 32
   * products" — twenty-five correct figures, every one of which the first
   * version of this module reported as a lie about the catalogue total.
   *
   * An audit that cries wolf twenty-five times a page is how a real
   * finding goes unread, which is the failure this module exists to
   * prevent. The regression belongs in a test, not in a memory.
   */
  const found = await audit({
    '/categories':
      '<p>published 212 Accessories 14 products headphone 32 products speaker 26 products</p>',
  });
  assert.deepEqual(found, [], 'the breakdown agrees with itself and with the total');
});

test('but /categories stating the WRONG published total is still caught', async () => {
  const found = await audit({
    '/categories': '<p>published 217 Accessories 14 products</p>',
  });
  assert.equal(found.length, 1);
  assert.equal(found[0].severity, 'critical');
  assert.match(found[0].detail, /states 217 products published/);
  assert.match(found[0].detail, /212 are live/);
});

test('a labelled total is checked on EVERY page, not only the listing', async () => {
  const found = await audit({ '/faq': '<p>We have published 300 so far.</p>' });
  assert.equal(found.length, 1, 'the label says what the figure counts, wherever it appears');
});

test('EVERY SPELLING OF A CLOSING TAG STILL HIDES THE SCRIPT BODY', async () => {
  /*
   * CodeQL rejected two regular-expression versions of the tag filter, and
   * the second rejection is the one that mattered: `</script >` can be
   * patched, but `</script\t\n bar>` says a regular expression cannot parse
   * HTML at all. The scanner implements the spec rule instead — inside a
   * raw-text element only `</` + the name + whitespace, `/` or `>` closes
   * it — so these are not special cases to it, which is the point.
   *
   * Each body below hides a false product count. If any of them leaks, the
   * audit raises a contradiction from a string no reader ever saw.
   */
  for (const closing of [
    '</script>',
    '</script >',
    '</SCRIPT>',
    '</script\t\n bar>',
    '</script/>',
  ]) {
    const found = await audit({
      '/faq': `<script>const copy = "999 products";${closing}<p>212 products</p>`,
    });
    assert.deepEqual(found, [], `a script closed with ${JSON.stringify(closing)} must stay hidden`);
  }
});

test('MARKUP INSIDE A SCRIPT IS TEXT, NOT MARKUP', async () => {
  /*
   * The spec is explicit: nothing inside a raw-text element closes it
   * except its own end tag. A `<p>` in a JavaScript string is a string.
   */
  const found = await audit({
    '/faq': '<script>const t = "<p>999 products</p>";</script><p>212 products</p>',
  });
  assert.deepEqual(found, []);
});

test('an unterminated script hides everything after it', async () => {
  /*
   * There is no visible text after an unclosed script — a browser shows
   * none either — and inventing some would mean auditing a page nobody can
   * read.
   */
  const found = await audit({ '/faq': '<p>212 products</p><script>var x = "999 products";' });
  assert.deepEqual(found, []);
});

test('A SCRIPT CLOSED AS "</script >" STILL HIDES ITS CONTENTS', async () => {
  /*
   * HTML allows whitespace before the `>` of a closing tag, and a pattern
   * that insists on `</script>` leaves the whole script body in the
   * "visible" text — JSON-LD and inline page data arriving as prose, and a
   * false contradiction raised from a string no reader ever sees.
   *
   * CodeQL (js/bad-tag-filter) caught this on the first version of this
   * module. Noise is the failure mode it exists to avoid, so it is the one
   * bug it can least afford.
   */
  const found = await audit({
    '/faq': '<script>const copy = "215 products";</script ><p>212 products</p>',
  });
  assert.deepEqual(found, [], 'the script body is not prose, however its tag is spelled');

  const styled = await audit({
    '/faq': '<style>.x::after{content:"999 products"}</style ><p>212 products</p>',
  });
  assert.deepEqual(styled, [], 'and neither is a stylesheet');
});
