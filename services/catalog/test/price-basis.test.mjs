/*
 * The 110/45 split, as a type.
 *
 * 155 of 212 live offers claim a reduction. We recorded the higher price
 * ourselves on 110 of them and never saw it on the other 45. Publishing
 * all 155 the same way would repeat a merchant's claim as our finding;
 * publishing none of them throws away work we did on 110.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { priceBasis, CONDITIONS_UNKNOWN } from '../dist/public/price-basis.js';

const SEEN = { minor: 24999, at: '2026-12-01T02:17:00.000Z' };

test('equal list and sale is unconditional, not a reduction of zero', () => {
  assert.deepEqual(priceBasis(9999, 9999, null), { kind: 'unconditional', minor: 9999 });
});

test('no list price is unconditional — we claim no reduction, not an unknown price', () => {
  assert.deepEqual(priceBasis(null, 9999, null), { kind: 'unconditional', minor: 9999 });
});

test('A REDUCTION WE RECORDED NAMES THE PRICE AND THE DATE', () => {
  assert.deepEqual(priceBasis(24999, 19999, SEEN), {
    kind: 'recorded_reduction',
    minor: 19999,
    fromMinor: 24999,
    observedAt: '2026-12-01T02:17:00.000Z',
  });
});

test("A REDUCTION WE NEVER SAW IS THE MERCHANT'S CLAIM, NOT OURS", () => {
  /*
   * 45 of the 155. The claim may be perfectly true. It is just not ours,
   * and the type refuses to let a caller render it as though it were.
   */
  const basis = priceBasis(24999, 19999, null);
  assert.equal(basis.kind, 'claimed_reduction');
  assert.equal(basis.claimedMinor, 24999);
  assert.ok(!('fromMinor' in basis), 'a claimed reduction has no price WE observed');
  assert.ok(!('observedAt' in basis), 'and therefore no date to show');
});

test('AN OBSERVATION THAT IS NOT ABOVE THE CURRENT PRICE PROVES NOTHING', () => {
  /*
   * The subtle failure: history exists, so a careless implementation
   * reports "recorded", but every snapshot in it is at or below what you
   * pay today. That is evidence of no reduction at all.
   */
  assert.equal(priceBasis(24999, 19999, { minor: 19999, at: SEEN.at }).kind, 'claimed_reduction');
  assert.equal(priceBasis(24999, 19999, { minor: 15000, at: SEEN.at }).kind, 'claimed_reduction');
});

test('a list price BELOW the sale price is a feed fault, not a negative discount', () => {
  assert.deepEqual(priceBasis(9999, 19999, null), { kind: 'unconditional', minor: 19999 });
});

test('a missing price is unknown — never zero, never free', () => {
  for (const bad of [null, Number.NaN, -1]) {
    assert.deepEqual(priceBasis(9999, bad, null), { kind: 'unknown' }, `sale ${String(bad)}`);
  }
});

test('ZERO IS A PRICE, AND MUST NOT BE TREATED AS MISSING', () => {
  assert.deepEqual(priceBasis(null, 0, null), { kind: 'unconditional', minor: 0 });
});

test('COUPON AND MEMBERSHIP ARE UNKNOWN, AND SAY SO IN WORDS', () => {
  /*
   * The feed carries price, salePrice, shippingPrice and availability. It
   * has no coupon field and no membership field. Silence is not "none",
   * and the sentence the site shows has to say which of the two it means.
   */
  assert.match(CONDITIONS_UNKNOWN, /do not know/);
  assert.match(CONDITIONS_UNKNOWN, /will not guess/);
  assert.ok(
    !/no (coupon|code|membership)/i.test(CONDITIONS_UNKNOWN),
    'it must never read as "no coupon required"',
  );
});
