/*
 * Joining two different products is worse than leaving a variant
 * unlinked. A visitor sent to "the other colour" of a thing that is not
 * the same thing has been misinformed BY US, which is the one failure
 * this catalogue cannot absorb.
 *
 * So most of these tests are about what the rule must REFUSE to do.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { splitVariant, VARIANT_RULES_VERSION } from '../dist/public/variant.js';

test('a trailing colour splits into family and variant', () => {
  const split = splitVariant('AeroFit 2 Pro | 2-in-1 Earbuds Gloss Blue');
  assert.equal(split.family, 'AeroFit 2 Pro | 2-in-1 Earbuds');
  assert.equal(split.variant, 'Gloss Blue');
  assert.match(split.evidence, /ends in "Gloss Blue"/);
});

test('the four AeroFit colourways reduce to ONE family', () => {
  const titles = [
    'AeroFit 2 Pro | 2-in-1 Earbuds Gloss Blue',
    'AeroFit 2 Pro | 2-in-1 Earbuds Gloss White',
    'AeroFit 2 Pro | 2-in-1 Earbuds Matte Black',
    'AeroFit 2 Pro | 2-in-1 Earbuds Matte Purple',
  ];
  const families = new Set(titles.map((t) => splitVariant(t).family));
  assert.equal(families.size, 1, 'these are one product in four colours');
  assert.equal(
    new Set(titles.map((t) => splitVariant(t).variant)).size,
    4,
    'four distinct colours',
  );
});

test('CAPACITY IS NOT A COLOUR — 5K and 10K are different products', () => {
  /*
   * The dangerous false positive. A rule that stripped "5K" would tell a
   * visitor the 5,000mAh and 10,000mAh batteries are the same product in
   * two finishes, which is a lie about what they would receive.
   */
  const five = splitVariant('Anker Nano Power Bank (5K, MagGo, Slim)');
  const ten = splitVariant('Anker Nano Power Bank (10K, MagGo, Slim)');
  assert.equal(five.family, null, 'no colour word, so no split at all');
  assert.equal(ten.family, null);
  assert.equal(five.reasonCode, 'variant_none_stated');
});

test('WATTAGE AND MODEL NUMBER ARE NOT COLOURS', () => {
  for (const title of [
    'Anker Charger (140W, 4-Port, PD 3.1)',
    'Anker Charger (67W, 3-Port)',
    'Anker soundcore Q31i | Active Noise Cancelling Headphones',
    'Anker soundcore Q30i | Active Noise Cancelling Headphones',
  ]) {
    assert.equal(splitVariant(title).family, null, `${title} must not be split`);
  }
});

test('A COLOUR IN THE MIDDLE IS PART OF THE NAME, NOT A VARIANT', () => {
  /*
   * Only a TRAILING run counts. "Black Friday Bundle" or "Blue Light
   * Filter Lamp" name the product; stripping them would invent families.
   */
  const split = splitVariant('Blue Light Filter Desk Lamp with Dimmer');
  assert.equal(split.family, null);
  assert.equal(split.variant, null);
});

test('several trailing colour words are taken together, in order', () => {
  const split = splitVariant('soundcore Space One | Headphones Matte Black');
  assert.equal(split.variant, 'Matte Black', 'not just "Black"');
  assert.equal(split.family, 'soundcore Space One | Headphones');
});

test('A TITLE THAT IS ALL COLOUR YIELDS NO FAMILY', () => {
  /*
   * The degenerate merge: if "Black" reduced to "", every colour-named
   * product in the catalogue would become one family.
   */
  for (const title of ['Black', 'Matte Black', 'Blue', '  White  ']) {
    const split = splitVariant(title);
    assert.equal(split.family, null, `${title} must not produce a family`);
    assert.equal(split.reasonCode, 'variant_family_too_short');
  }
});

test('an empty title is refused in its own right', () => {
  const split = splitVariant('   ');
  assert.equal(split.family, null);
  assert.equal(split.reasonCode, 'variant_no_title');
});

test('separators and case do not change the answer', () => {
  for (const title of [
    'soundcore P30i - black',
    'soundcore P30i, Black',
    'soundcore P30i | BLACK',
    'soundcore P30i (Black)',
  ]) {
    const split = splitVariant(title);
    assert.equal(split.family, 'soundcore P30i', title);
    assert.match(split.variant.toLowerCase(), /black/);
  }
});

test('the rules version is stated, so a stored decision can be re-judged', () => {
  assert.equal(VARIANT_RULES_VERSION, 'variant-v1');
});

test('a colour modifier is taken WITH its colour, never on its own', () => {
  /*
   * The live catalogue writes "Midnight Blue". Left alone, the family
   * becomes "…Headphone Midnight" and never finds its siblings.
   *
   * But "soundcore Space One" is a real product, and "soundcore Space"
   * would be a real family if "space" could be stripped alone — which is
   * how a rule like this eventually cuts a product down to its brand and
   * merges unrelated things under it. The modifier is taken ONLY when a
   * colour has already been taken from the end.
   */
  const midnight = splitVariant('Life Q30 Bluetooth Headphone Midnight Blue');
  assert.equal(midnight.family, 'Life Q30 Bluetooth Headphone');
  assert.equal(midnight.variant, 'Midnight Blue', 'not just "Blue"');

  for (const whole of [
    'soundcore Space One | Headphones',
    'soundcore Space',
    'Anker Star Edition',
  ]) {
    assert.equal(splitVariant(whole).family, null, `${whole} must survive untouched`);
  }
});

test('A MODIFIER IN THE MIDDLE OF A NAME IS PART OF THE NAME', () => {
  assert.equal(splitVariant('Anker Rose Gold Charger').family, null, 'the colour is not trailing');
  assert.equal(splitVariant('MagGo Power Bank Rose Gold').variant, 'Rose Gold', 'here it is');
});

test('ONLY ONE MODIFIER IS TAKEN, so a name cannot be eaten word by word', () => {
  /*
   * Two modifiers in a row is not a colour name in this catalogue; it is
   * a sign the rule is walking backwards through a product name.
   */
  const split = splitVariant('Anker Deep Space Black');
  assert.equal(split.variant, 'Space Black');
  assert.equal(split.family, 'Anker Deep', 'the second modifier stays with the product');
});

/*
 * THE WORDS THE FIRST VERSION OF THIS RULE DID NOT KNOW.
 *
 * Measured against the live catalogue on 2026-12-26. The first fourteen
 * modifiers left "Light", "Oat" and "Pearl" sitting on the family name,
 * which is not a cosmetic fault: it SPLITS A FAMILY. Two "Light Blue"
 * P20i earbuds formed their own family and never found the other four.
 */
test('EVERY MEASURED COLOUR MODIFIER IS TAKEN WITH ITS COLOUR', () => {
  const cases = [
    ['Light Blue', 'blue'],
    ['Oat White', 'white'],
    ['Pearl White', 'white'],
    ['Radiant White', 'white'],
    ['Linen White', 'white'],
    ['Iron Gray', 'gray'],
    ['Sakura Pink', 'pink'],
    ['Velvet Black', 'black'],
    ['Pastel Pink', 'pink'],
    ['Latte Cream', 'cream'],
    ['Seafoam Green', 'green'],
    ['Starlight Silver', 'silver'],
    ['Moonlit White', 'white'],
    ['Haze Blue', 'blue'],
    ['Aurora White', 'white'],
    ['Misty Blue', 'blue'],
    ['Burgundy Red', 'red'],
  ];
  for (const [colourway] of cases) {
    const split = splitVariant(`soundcore Liberty 4 NC Earbuds ${colourway}`);
    assert.equal(split.variant, colourway, `${colourway} must be read whole`);
    assert.equal(
      split.family,
      'soundcore Liberty 4 NC Earbuds',
      `${colourway} must leave nothing of itself behind on the family`,
    );
  }
});

/*
 * THE NEGATIVE CONTROL, and the reason this list is not simply "every word
 * that precedes a colour". The same extraction that found the seventeen
 * above also found these, which END THE PRODUCT NAME. Taking one would
 * merge every product whose name ends the same way — "Headphones Black"
 * and "Headphones White" are siblings, but so would be two unrelated
 * products that both happen to end in "Headphones".
 */
test('A PRODUCT NOUN BEFORE A COLOUR IS NOT A MODIFIER', () => {
  for (const noun of [
    'Headphones',
    'Bass',
    'Hook',
    'Earbuds',
    'Case',
    'Cable',
    'Audio',
    'ANC',
    'LDAC',
    'Station',
    'Speaker',
  ]) {
    const split = splitVariant(`soundcore Something ${noun} Black`);
    assert.equal(split.variant, 'Black', `${noun} is not part of the colourway`);
    assert.equal(
      split.family,
      `soundcore Something ${noun}`,
      `${noun} must stay on the product name`,
    );
  }
});

/*
 * THE REGRESSION ITSELF, in the exact titles that exposed it. Six listings
 * of one product; before the measured list they were a 3, a 2 and a 1.
 */
test('THE SIX P20i LISTINGS RESOLVE TO ONE FAMILY', () => {
  const titles = [
    'soundcore P20i True Wireless Earbuds, 10mm Drivers with Big Bass Light Blue',
    'soundcore P20i True Wireless Earbuds, 10mm Drivers with Big Bass Pink',
    'soundcore P20i True Wireless Earbuds, 10mm Drivers with Big Bass Oat White',
    'soundcore P20i True Wireless Earbuds, 10mm Drivers with Big Bass Black',
    'soundcore P20i True Wireless Earbuds, 10mm Drivers with Big Bass Navy Blue',
    'soundcore P20i True Wireless Earbuds, 10mm Drivers with Big Bass Light Blue',
  ];
  const families = new Set(titles.map((t) => splitVariant(t).family));
  assert.deepEqual(
    [...families],
    ['soundcore P20i True Wireless Earbuds, 10mm Drivers with Big Bass'],
    'one family, and "Big Bass" is not mistaken for a colourway',
  );
  assert.deepEqual(
    titles.map((t) => splitVariant(t).variant),
    ['Light Blue', 'Pink', 'Oat White', 'Black', 'Navy Blue', 'Light Blue'],
    'and each listing keeps the colourway the merchant stated',
  );
});
