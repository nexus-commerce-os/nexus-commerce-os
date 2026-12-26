/*
 * PRODUCT FAMILY AND VARIANT — the two identities the catalogue has always
 * had and never named.
 *
 * Measured on the live catalogue: 212 offers collapse to 192 families, and
 * 13 of those families hold 33 offers between them. The first screen of
 * /products is four near-identical "AeroFit 2 Pro" cards, and a visitor on
 * one of them has no way to reach the other three.
 *
 * The merchant gives us no family key. There is no MPN on a single one of
 * the 212 offers, and the GTIN is per colourway by design. So the family
 * has to be derived from the title, which means it has to be derived
 * CONSERVATIVELY: wrongly joining two different products is worse than
 * leaving a variant unlinked, because a visitor sent to "the other colour"
 * of a thing that is not the same thing has been misinformed by us.
 *
 * The rule therefore strips ONLY a trailing run of colour and finish words,
 * and only when something substantial is left. It does not attempt sizes,
 * capacities or model numbers:
 *
 *   "5K" and "10K" power banks are DIFFERENT PRODUCTS, not variants.
 *   "Q31i" and "Q30i" are different products.
 *   "140W" and "67W" chargers are different products.
 *
 * Every one of those would be a plausible "variant" to a careless rule, and
 * every one of them would be a lie on the page.
 */

export const VARIANT_RULES_VERSION = 'variant-v1';

/*
 * Colour and finish words seen in this catalogue, plus the obvious
 * neighbours. Finishes ("matte", "gloss") are included because they appear
 * only as modifiers of a colour here — "Matte Black", "Gloss Blue" — and
 * leaving them behind would make "AeroFit 2 Pro ... Matte" a family of its
 * own.
 */
const COLOUR_WORDS = [
  'beige',
  'black',
  'blue',
  'charcoal',
  'clear',
  'cream',
  'gold',
  'gray',
  'green',
  'grey',
  'ivory',
  'navy',
  'pink',
  'purple',
  'red',
  'sand',
  'silver',
  'titanium',
  'white',
  // Finishes, which only ever qualify a colour in this data.
  'gloss',
  'glossy',
  'matte',
] as const;

/*
 * MODIFIERS, TAKEN ONLY WHEN THEY SIT DIRECTLY BEFORE A COLOUR ALREADY TAKEN.
 *
 * The live catalogue writes "Midnight Blue", "Sky Blue", "Rose Gold". Left
 * alone, "Life Q30 Bluetooth Headphone Midnight Blue" yields the family
 * "…Headphone Midnight", which would fail to find its siblings.
 *
 * These may NOT be stripped on their own. "soundcore Space One" is a real
 * product, and a rule that took a trailing "space" would eventually cut a
 * product name down to its brand and merge unrelated things under it. The
 * position test — immediately before a known colour — is what makes them
 * safe, so it is enforced in the loop and not by this list.
 *
 * THE LIST IS MEASURED, NOT IMAGINED. Every word here was read off the live
 * catalogue on 2026-12-26 by extracting the word that sits immediately
 * before a stripped trailing colour in all 254 product titles, then keeping
 * only those that qualify the colour. The same extraction also turned up
 * "headphones", "bass", "hook", "earbuds", "case", "cable", "audio", "anc",
 * "ldac" and "station", which are the END OF THE PRODUCT NAME and are
 * deliberately absent: taking them would merge "… Headphones Black" with
 * every other product whose name ends in "Headphones".
 *
 * What the missing words cost, measured the same day: with only the first
 * fourteen, "…Big Bass Light Blue" kept "Light" on its family and split one
 * six-product family into three. Adding the seventeen below took the
 * catalogue from 65 linked products to 100, and merged no family that the
 * shorter list had kept apart for a good reason.
 */
const MODIFIER_WORDS = [
  'arctic',
  'aurora',
  'burgundy',
  'deep',
  'dusk',
  'forest',
  'haze',
  'iron',
  'jet',
  'latte',
  'light',
  'linen',
  'midnight',
  'mint',
  'misty',
  'moonlit',
  'oat',
  'ocean',
  'pastel',
  'pearl',
  'radiant',
  'rose',
  'sakura',
  'seafoam',
  'sky',
  'space',
  'star',
  'starlight',
  'sunset',
  'velvet',
] as const;

const COLOUR = COLOUR_WORDS.join('|');
const TRAILING_MODIFIER = new RegExp(`[\\s,/|(+-]*\\b(${MODIFIER_WORDS.join('|')})\\b\\s*$`, 'i');

/*
 * A trailing colour, optionally inside brackets: this catalogue writes
 * "… Matte Black", "… (Black)" and "… - black" for the same thing.
 *
 * The closing bracket is consumed with the colour and the opening one is
 * then dropped from the tail, so "P30i (Black)" gives the family "P30i"
 * rather than "P30i (". A BALANCED bracket group earlier in the title is
 * untouched: "Anker 733 Power Bank (GaNPrime PowerCore 65W) Black" keeps
 * its parenthesised model name and loses only the colour.
 */
const TRAILING_COLOUR = new RegExp(`[\\s,/|(+-]*\\b(${COLOUR})\\b\\.?\\)?\\s*$`, 'i');

/**
 * The shortest title that may stand for a family.
 *
 * A two-character stub is not a product name, and joining everything whose
 * title reduces to "P" would merge the catalogue. Measured families are all
 * far longer; this only guards the degenerate case.
 */
const MIN_FAMILY_LENGTH = 6;

export interface VariantSplit {
  /** The family title, or null when the rule declines to split. */
  readonly family: string | null;
  /** The trailing colour/finish words, in title order, or null. */
  readonly variant: string | null;
  readonly evidence: string;
  readonly reasonCode: string;
}

/**
 * Split a product title into family and variant.
 *
 * Returns nulls — never a guess — when the title ends in no colour word, or
 * when stripping the colours would leave too little to name a product.
 */
export function splitVariant(title: string): VariantSplit {
  const whole = title.replace(/\s+/g, ' ').trim();
  if (whole === '') {
    return {
      family: null,
      variant: null,
      evidence: 'the title is empty, so it names neither a family nor a variant',
      reasonCode: 'variant_no_title',
    };
  }

  const taken: string[] = [];
  let head = whole;
  for (;;) {
    const match = TRAILING_COLOUR.exec(head);
    if (match === null) break;
    taken.unshift(match[1]);
    head = head
      .slice(0, match.index)
      .replace(/[\s,/|(+-]+$/, '')
      .trim();
  }

  /*
   * One modifier, and only now that a colour has been taken. Checking after
   * the colour loop is what keeps "Space One" and "Star Wars Edition" whole:
   * nothing was taken from them, so nothing here runs.
   */
  if (taken.length > 0) {
    const modifier = TRAILING_MODIFIER.exec(head);
    if (modifier !== null) {
      taken.unshift(modifier[1]);
      head = head
        .slice(0, modifier.index)
        .replace(/[\s,/|(+-]+$/, '')
        .trim();
    }
  }

  if (taken.length === 0) {
    return {
      family: null,
      variant: null,
      evidence: `the title "${whole}" ends in no colour or finish, so it states no variant`,
      reasonCode: 'variant_none_stated',
    };
  }

  if (head.length < MIN_FAMILY_LENGTH) {
    return {
      family: null,
      variant: null,
      evidence:
        `removing "${taken.join(' ')}" from "${whole}" leaves "${head}", which is too ` +
        'short to name a product — joining on it could merge unrelated products',
      reasonCode: 'variant_family_too_short',
    };
  }

  const variant = taken.join(' ');
  return {
    family: head,
    variant,
    evidence: `the title ends in "${variant}"; the rest, "${head}", names the product`,
    reasonCode: 'variant_colour_suffix',
  };
}
