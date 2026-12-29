/*
 * THE IDENTITY EVIDENCE RULES, TESTED ON WHAT PRODUCTION ACTUALLY DID.
 *
 * The sequences below are not invented. They are the publication history read
 * from `catalog_publication_candidate` on 2026-12-29, and the merchant SKUs
 * are the ones measured in the same session. A detector for a real flap
 * should be tested against the real flap.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  analyseIdentityPairs,
  describeIdentityPair,
  identityPairKey,
  orderPair,
} from '../dist/automation/identity-evidence.js';

const LIGHT_BLUE_A = 'gtin:00194644035815';
const LIGHT_BLUE_B = 'gtin:00194644296049';
const PINK_A = 'gtin:00194644035822';
const PINK_B = 'gtin:00194644295936';

const pub = (generation, productId) => ({ generation, productId });

/* P20i Light Blue: b(45) a(46) a(47) b(48) a(49) — changed four times, twice back. */
const LIGHT_BLUE_HISTORY = [
  pub(45, LIGHT_BLUE_B),
  pub(46, LIGHT_BLUE_A),
  pub(47, LIGHT_BLUE_A),
  pub(48, LIGHT_BLUE_B),
  pub(49, LIGHT_BLUE_A),
];

const lightBluePair = {
  a: LIGHT_BLUE_A,
  b: LIGHT_BLUE_B,
  sharedSkus: [{ merchant: 'soundcore', sku: 'A3949062' }],
  titleA: 'soundcore P20i True Wireless Earbuds, Light Blue',
  titleB: 'soundcore P20i True Wireless Earbuds, Light Blue',
};

test('A PAIR HAS ONE KEY, whichever way round it is read', () => {
  assert.equal(
    identityPairKey(LIGHT_BLUE_A, LIGHT_BLUE_B),
    identityPairKey(LIGHT_BLUE_B, LIGHT_BLUE_A),
    'the same two identities produced two different alert keys, which is how ' +
      'one flapping pair became an alert list that never settles',
  );
  assert.deepEqual(orderPair(LIGHT_BLUE_B, LIGHT_BLUE_A), {
    a: LIGHT_BLUE_A,
    b: LIGHT_BLUE_B,
  });
});

test('THE PRODUCTION FLAP IS READ AS ONE FLAP, not four migrations', () => {
  const [found] = analyseIdentityPairs([lightBluePair], LIGHT_BLUE_HISTORY);

  assert.equal(found.swaps, 3, 'the number of times the published identity changed');
  assert.equal(found.oscillating, true, 'it changed and changed back, so it is a flap');
  assert.equal(found.confidence, 'confirmed', 'the merchant lists both under SKU A3949062');
  assert.equal(found.currentlyPublished, 'a', 'generation 49 published the ...035815 identity');
  assert.deepEqual(found.doublePublished, [], 'the two were never published together');

  const said = describeIdentityPair(found);
  assert.match(said, /changed 3 times and has changed BACK/);
  assert.match(said, /A3949062/, 'the alert must name the evidence it relied on');
});

test('A ONE-WAY MIGRATION IS NOT CALLED A FLAP', () => {
  /*
   * A product whose identifier changed once and stayed changed is a genuine
   * migration. Calling it oscillating would be the same error in reverse:
   * reporting instability where a merchant simply corrected a barcode.
   */
  const [found] = analyseIdentityPairs(
    [lightBluePair],
    [pub(45, LIGHT_BLUE_B), pub(46, LIGHT_BLUE_B), pub(47, LIGHT_BLUE_A), pub(48, LIGHT_BLUE_A)],
  );
  assert.equal(found.swaps, 1);
  assert.equal(found.oscillating, false, 'one change in one direction is a migration, not a flap');
  assert.match(describeIdentityPair(found), /changed 1 time\(s\) in one direction/);
});

test('A TITLE MATCH ALONE IS AMBIGUOUS, and says so', () => {
  /*
   * The requirement this encodes, stated in the approved plan: "Identical
   * titles alone are insufficient evidence that two GTINs identify the same
   * physical product." The old detector had nothing but the title.
   */
  const [found] = analyseIdentityPairs([{ ...lightBluePair, sharedSkus: [] }], LIGHT_BLUE_HISTORY);
  assert.equal(found.confidence, 'ambiguous');
  assert.match(describeIdentityPair(found), /must not be merged on this evidence/);
  assert.ok(
    found.evidence.some((e) => e.includes('no merchant SKU is shared')),
    'an ambiguous pair must state WHY it is ambiguous, not merely be labelled',
  );
});

test('TWO IDENTITIES PUBLISHED AT ONCE IS WORSE THAN A SWAP, and is reported', () => {
  const [found] = analyseIdentityPairs(
    [lightBluePair],
    [pub(47, LIGHT_BLUE_A), pub(48, LIGHT_BLUE_A), pub(48, LIGHT_BLUE_B), pub(49, LIGHT_BLUE_A)],
  );
  assert.deepEqual(found.doublePublished, [48]);
  assert.ok(
    found.evidence.some((e) => e.includes('appeared in the catalogue twice')),
    'one physical product listed twice must be said plainly',
  );
});

test('A GENERATION THAT PUBLISHED NEITHER IS NOT TWO SWAPS', () => {
  /*
   * THE TRAP THIS EXISTS FOR. A product withheld for one cycle and restored
   * unchanged would read as a->neither->a, and counting `neither` as a change
   * would score two swaps and declare a flap that never happened. Every count
   * in this file would then be inflated and the oscillation signal would mean
   * nothing.
   *
   * SOLIX C1000 is the real case: published in generation 48, absent in 49.
   */
  const [found] = analyseIdentityPairs(
    [lightBluePair],
    [pub(46, LIGHT_BLUE_A), pub(47, 'gtin:00000000000000-unrelated'), pub(48, LIGHT_BLUE_A)],
  );
  assert.equal(found.swaps, 0, 'an absence between two identical answers is not a change');
  assert.equal(found.oscillating, false);
  const gap = found.sequence.find((s) => s.generation === 47);
  assert.equal(gap.side, 'neither', 'the gap must still be VISIBLE in the sequence');
});

test('THE ANALYSER ACTUALLY LOOKS — a negative control', () => {
  /*
   * Every assertion above would also pass against a function that returned a
   * fixed optimistic answer. This one fails unless the publication history is
   * really being read: the same pair, two different histories, must not give
   * the same verdict.
   */
  const flapping = analyseIdentityPairs([lightBluePair], LIGHT_BLUE_HISTORY)[0];
  const settled = analyseIdentityPairs(
    [lightBluePair],
    [pub(48, LIGHT_BLUE_A), pub(49, LIGHT_BLUE_A)],
  )[0];
  assert.notDeepEqual(
    { swaps: flapping.swaps, oscillating: flapping.oscillating },
    { swaps: settled.swaps, oscillating: settled.oscillating },
    'a flapping history and a settled one produced the same verdict, so the ' +
      'history is not being read at all',
  );
  assert.equal(settled.swaps, 0);
  assert.equal(settled.oscillating, false);
});

test('PAIRS COME BACK WORST FIRST', () => {
  const pink = {
    a: PINK_A,
    b: PINK_B,
    sharedSkus: [{ merchant: 'soundcore', sku: 'A3949052' }],
    titleA: 'soundcore P20i True Wireless Earbuds, Pink',
    titleB: 'soundcore P20i True Wireless Earbuds, Pink',
  };
  const found = analyseIdentityPairs(
    [pink, lightBluePair],
    [
      ...LIGHT_BLUE_HISTORY,
      /* Pink changed once and back: fewer swaps than Light Blue's three. */
      pub(47, PINK_A),
      pub(48, PINK_B),
      pub(49, PINK_A),
    ],
  );
  assert.equal(found[0].a, LIGHT_BLUE_A, 'the pair that has flapped most must be reported first');
  assert.ok(found[0].swaps >= found[1].swaps);
});
