/**
 * THE RULES THAT SPEAK ONLY WHERE THE FEED SAID NOTHING.
 *
 * 61 of 217 published products arrive with an empty product_type. The
 * classifier refuses to read a category off a title in general — "Monitor
 * Stand" under Monitors is the silent error nobody finds — so these rules are
 * narrow: a title may name its own kind, and may not name what it is
 * compatible with.
 *
 * The dangerous failure is not a missed classification. It is a rule reaching
 * past the silent feeds and rewriting one of the 179 categories a merchant
 * DID state, so that is what most of this file is about.
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyCategory } from '../dist/public/classify.js';

/** The 25 categories the live catalogue actually has. */
const KNOWN = [
  'accessories',
  'alarm-system',
  'baby-monitor',
  'battery-camera',
  'clip-earbuds',
  'headphone',
  'home-theater-projectors',
  'open-ear-earbuds',
  'poe-cameras',
  'portable-projector',
  'powerstrip-and-outlet-extender',
  'robovac',
  'series-7',
  'sleep-headphones',
  'smart-floodlight',
  'smart-lighting',
  'smart-lock',
  'speaker',
  'translation-earbuds',
  'true-wireless-earbuds',
  'ttshop-earbuds',
  'ttshop-headphone',
  'video-doorbell',
  'voice-recorder',
  'wireless-charger',
];

const silent = (title) => classifyCategory(title, null, KNOWN);

test('A TITLE THAT NAMES ITS OWN KIND IS CLASSIFIED — these are real catalogue titles', () => {
  const cases = [
    ['soundcore Space One Pro | FlexiCurve Over-Ear Headphone Jet Black', 'headphone'],
    ['soundcore Select 4 Go | Waterproof Bluetooth Shower Speaker by Anker Purple / 1', 'speaker'],
    ['Anker Nano Power Strip (10-in-1, 70W, Clamp) Black', 'powerstrip-and-outlet-extender'],
    ['Anker Prime Wireless Car Charger (MagGo, AirCool, Pad)', 'wireless-charger'],
    [
      'Anker Prime Wireless Charging Station (3-in-1, MagGo, AirCool, Foldable) Gray',
      'wireless-charger',
    ],
    [
      'soundcore Nebula X1S 4K Projector | Complete Home Cinema System Nebula X1S',
      'home-theater-projectors',
    ],
  ];
  for (const [title, expected] of cases) {
    const got = silent(title);
    assert.equal(got.value, expected, title);
    assert.equal(got.basis, 'rule');
    assert.match(got.evidence, /the feed stated no category at all/);
    assert.ok(got.evidence.length > 30, 'a decision must carry its evidence');
  }
});

test('A CASE IS A CASE, NOT THE THING IT HOLDS', () => {
  /*
   * "soundcore Headphones Case Black" contains the word Headphones. Ordering
   * decides this: the case rule is listed first, so it wins. A negative
   * lookahead would have had to survive backtracking onto the singular.
   */
  for (const title of ['soundcore Headphones Case Black', 'soundcore Headphones Case white']) {
    assert.equal(silent(title).value, 'accessories', title);
  }
  assert.equal(
    silent('Nebula Projector Stand for P-Series & Universal Compatibility').value,
    'accessories',
  );
});

test('A SPEAKERPHONE IS NOT A SPEAKER', () => {
  /*
   * A conferencing speakerphone has no category here. The word boundary after
   * "speaker" is the whole guard, so this test is really about that `\b`.
   */
  const got = silent('Anker PowerConf Bluetooth Speakerphone | Zoom Certified Midnight Black');
  assert.equal(got.value, null);
  assert.equal(got.reasonCode, 'category_absent');
});

test('A TITLE THAT NAMES ONLY A MODEL IS LEFT ALONE', () => {
  /*
   * A C40i is a pair of clip earbuds, but the title does not say so, and
   * knowing it would be knowledge from outside the title — which is the
   * difference between a rule and a guess.
   */
  for (const title of [
    'soundcore C40i Desert Bronze',
    'Anker MagGo 2 Pro (Tomorrowland Editions)',
    'Special Offer',
  ]) {
    assert.equal(silent(title).value, null, title);
    assert.equal(silent(title).basis, 'unresolved');
  }
});

test('A PRODUCT WITH NO CATEGORY HERE TO GO TO WAITS, rather than being filed approximately', () => {
  for (const title of [
    'Anker Laptop Power Bank (25K, 165W, Built-In and Retractable Cables) Black',
    'Anker SOLIX C1000 Gen 2 Portable Power Station - 1,024Wh | 2,000W Go Without Solar',
    'Anker PowerConf C200 2K Webcam | AI-Noise Canceling Mics',
    'Anker Prime USB-C to USB-C Cable (240W, Upcycled-Braided, 6 ft)',
  ]) {
    assert.equal(silent(title).value, null, title);
  }
});

test('THE GAP RULES NEVER REACH A CATEGORY THE MERCHANT STATED', () => {
  /*
   * THE REGRESSION THAT MATTERS. 179 products currently read
   * `category_source_kept`. If a gap rule could fire while a source value is
   * present, a word in a product name would silently relabel them.
   *
   * Every title below would match a gap rule if the rules were reachable.
   */
  const stated = [
    ['soundcore Space One Pro | Over-Ear Headphone Jet Black', 'true-wireless-earbuds'],
    ['soundcore Select 4 Go | Bluetooth Shower Speaker', 'baby-monitor'],
    ['Anker Nano Power Strip (10-in-1, 70W)', 'smart-lighting'],
    ['Anker Prime Wireless Car Charger (MagGo)', 'robovac'],
  ];
  for (const [title, source] of stated) {
    const got = classifyCategory(title, source, KNOWN);
    assert.equal(got.value, source, `${title} must keep "${source}"`);
    assert.equal(got.reasonCode, 'category_source_kept');
  }
});

test('A CONTRADICTION RULE STILL OUTRANKS A STATED CATEGORY', () => {
  /*
   * The older rules exist to overrule a merchant, and must keep doing so —
   * a travel case filed under projectors is still a travel case.
   */
  const got = classifyCategory(
    'Anker soundcore Official Travel Case for soundcore 2 Speaker',
    'home-theater-projectors',
    KNOWN,
  );
  assert.equal(got.value, 'accessories');
  assert.equal(got.reasonCode, 'category_accessory_misfiled');
});

test('A RULE MAY NOT CONJURE A CATEGORY THE CATALOGUE DOES NOT HAVE', () => {
  /*
   * `to` is checked against the live category list, so a rule change can
   * never produce an empty hub page — the thin page in its purest form.
   */
  const without = KNOWN.filter((slug) => slug !== 'speaker');
  const got = classifyCategory('Waterproof Bluetooth Shower Speaker', null, without);
  assert.equal(got.value, null);
  assert.equal(got.reasonCode, 'category_absent');
});
