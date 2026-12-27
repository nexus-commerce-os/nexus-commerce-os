/*
 * WHAT WE PUBLISH ABOUT A PRODUCT, AS OPPOSED TO WHAT THE FEED SAID.
 *
 * A merchant feed states a brand and a category. Neither is a fact about the
 * product; both are fields in somebody else's system, filled in for somebody
 * else's purpose. Measured on production, 20 December 2026:
 *
 *   brand     all 251 offers say "Soundcore" — the CJ ADVERTISER, programme
 *             7382109 — including "Anker SOLIX C1000 Portable Power Station"
 *             and "eufy Wearable Breast Pump S1 Pro". 98 of 215 published
 *             products carried a manufacturer claim their own title denies.
 *   category  the merchant's shelf label, so a wearable bracelet accessory
 *             sits under "home-theater-projectors".
 *
 * These rules turn those fields into something defensible, and every decision
 * they make is written to `catalog_classification_override` with the source
 * value, the evidence, this version and a review state. The source row is
 * never touched.
 *
 * THREE OUTCOMES, AND THE THIRD IS NOT A FAILURE:
 *
 *   resolved     a rule matched; publish the normalised value
 *   unresolved   nothing matched; PUBLISH NOTHING
 *   unchanged    the source already agreed with the rule
 *
 * "Publish nothing" has to stay a first-class answer, because the single
 * clearest demonstration that guessing is wrong lives in this data: of the 19
 * titles naming no brand, one is "Video Doorbell E340", a eufy product the
 * feed calls Soundcore. A rule that fell back to the source would be wrong
 * exactly where falling back felt safest.
 */

/** Bump when any rule below changes. Old decisions keep their old version. */
export const CLASSIFY_RULES_VERSION = 'classify-v1';

/*
 * A CLOSED LIST, NOT A HEURISTIC.
 *
 * "First word of the title" is the obvious implementation and it invents
 * brands: a brand called Life out of "Life Q30 Bluetooth Headphone", a brand
 * called Replacement out of "Replacement Earpads for soundcore Q11i".
 * Inventing a brand is the defect being fixed, so the open rule must stay
 * unreachable — there is a test whose only job is to keep it so.
 *
 * Longest prefix FIRST: "AnkerWork" must be tried before "Anker". The
 * boundary check enforces the same thing a second time, so neither the
 * ordering nor the spelling is load-bearing alone.
 *
 * Spelling is the brand's own: soundcore and eufy style themselves lower
 * case. We are quoting a name, not formatting a word.
 */
export const KNOWN_BRANDS: readonly string[] = [
  'AnkerWork',
  'Anker',
  'eufyMake',
  'eufy',
  'Nebula',
  'soundcore',
];

/** Where a brand name has to end for the title to be naming that brand. */
const BRAND_BOUNDARY = /[\s|,.:;/\\()[\]–—-]/;

export interface Classification {
  /** What we publish. NULL means publish nothing — never the source value. */
  readonly value: string | null;
  readonly basis: 'rule' | 'unresolved';
  readonly evidence: string;
  readonly reasonCode: string;
}

/**
 * The brand a product's own title states.
 *
 * The title is source data — the merchant wrote it — so this is a reading of
 * the record, not an inference about the world. Where it reads nothing, it
 * says so.
 */
export function classifyBrand(title: string | null, sourceValue: string | null): Classification {
  const text = (title ?? '').trim().toLowerCase();
  for (const brand of KNOWN_BRANDS) {
    const lower = brand.toLowerCase();
    if (!text.startsWith(lower)) continue;
    const next = text.charAt(lower.length);
    if (next !== '' && !BRAND_BOUNDARY.test(next)) continue;
    return {
      value: brand,
      basis: 'rule',
      evidence: `the product's own title begins with "${brand}"`,
      reasonCode: sourceValue === brand ? 'brand_title_confirms_source' : 'brand_from_title_prefix',
    };
  }
  return {
    value: null,
    basis: 'unresolved',
    evidence:
      `the title names no brand on the known list, and the source value ` +
      `${sourceValue === null ? 'is absent' : `"${sourceValue}"`} is the advertiser's ` +
      `programme name, which is not a manufacturer`,
    reasonCode: 'brand_not_stated_by_title',
  };
}

/*
 * CATEGORY RULES.
 *
 * Far weaker than the brand rule, and deliberately so. A category cannot be
 * read off a title the way a brand prefix can, so these rules only fire where
 * the merchant's own label is CONTRADICTED by the product's name — a bracelet
 * under "home-theater-projectors" — and leave everything else alone.
 *
 * Each entry: if the title matches `when` and the source category is NOT in
 * `unless`, the category is wrong and `to` is what it should be. `to` must be
 * a category that already exists in the catalogue, so a correction can never
 * conjure a hub page out of nothing.
 */
interface CategoryRule {
  readonly when: RegExp;
  readonly to: string;
  readonly unless: readonly string[];
  readonly reasonCode: string;
  readonly because: string;
}

export const CATEGORY_RULES: readonly CategoryRule[] = [
  {
    when: /\b(bracelet|wrist ?strap|lanyard|carrying case|travel case|ear ?pads?|ear ?tips?|replacement|mount|tripod|adapter cable)\b/i,
    to: 'accessories',
    unless: ['accessories'],
    reasonCode: 'category_accessory_misfiled',
    because: 'the title names an accessory, which is not the thing it accessorises',
  },
];

/*
 * GAP-FILLING RULES — a SEPARATE list, and separate for a reason.
 *
 * The rules above CONTRADICT a merchant's label: the feed said projectors, the
 * title says bracelet, so the feed is wrong. These ones speak only where the
 * feed said NOTHING AT ALL. 61 of 217 published products reach us with an
 * empty product_type, and for those the title is the only evidence there is.
 *
 * They run after the contradiction rules and ONLY when the source is silent,
 * so not one of the 179 decisions that currently read `category_source_kept`
 * can change meaning because a word appeared in a product name.
 *
 * `classifyFromProductType` refuses title inference outright, and is right to:
 * putting "Monitor Stand" under Monitors is the silent error nobody finds. The
 * difference here is what the title is allowed to say. "Over-Ear Headphone" is
 * the product naming its own kind, not a word that happens to appear in it, so
 * each `when` below matches a type word and not a compatibility phrase. Where a
 * title names only a model — `soundcore C40i Desert Bronze` — nothing fires,
 * because knowing what a C40i is would be knowledge from outside the title.
 *
 * Most of the 61 stay unresolved on purpose. A laptop power bank, a 1,024Wh
 * power station and a webcam have no category in this catalogue to go to, and
 * `to` may only name one that exists, so they wait for a real category rather
 * than being filed somewhere approximate.
 */
const CATEGORY_WHEN_THE_FEED_IS_SILENT: readonly CategoryRule[] = [
  /*
   * The two case rules come first so that "Headphones Case" is a case, not a
   * headphone. Order is the guard here; a lookahead would have to survive
   * backtracking, and this does not.
   */
  {
    when: /\b(?:headphones?|earbuds?|speakers?) case\b/i,
    to: 'accessories',
    unless: [],
    reasonCode: 'category_accessory_named_by_title',
    because: 'the title names a case, which is not the thing it holds',
  },
  {
    when: /\b(?:projector|speaker|phone|laptop) stand\b/i,
    to: 'accessories',
    unless: [],
    reasonCode: 'category_accessory_named_by_title',
    because: 'the title names a stand, which is not the thing it stands under',
  },
  {
    when: /\bpower strip\b/i,
    to: 'powerstrip-and-outlet-extender',
    unless: [],
    reasonCode: 'category_type_named_by_title',
    because: 'the title names the product type outright',
  },
  {
    /*
     * "Wireless" has to be present. A MagGo power bank charges by induction
     * too, but it is sold as a power bank and its title says so.
     */
    when: /\bwireless (?:car )?charg(?:er|ing station)\b/i,
    to: 'wireless-charger',
    unless: [],
    reasonCode: 'category_type_named_by_title',
    because: 'the title names the product type outright',
  },
  {
    when: /\b(?:over[- ]ear |on[- ]ear )?headphones?\b/i,
    to: 'headphone',
    unless: [],
    reasonCode: 'category_type_named_by_title',
    because: 'the title names the product type outright',
  },
  {
    /*
     * `\b` after "speaker" is what keeps "Speakerphone" out: a speakerphone is
     * a conferencing device, and this catalogue has no category for one.
     */
    when: /\bspeakers?\b/i,
    to: 'speaker',
    unless: [],
    reasonCode: 'category_type_named_by_title',
    because: 'the title names the product type outright',
  },
  {
    when: /\bhome cinema\b/i,
    to: 'home-theater-projectors',
    unless: [],
    reasonCode: 'category_type_named_by_title',
    because: 'the title calls it a home cinema system',
  },
];

/**
 * The category to publish for a product.
 *
 * Returns `unresolved` ONLY where the source is absent — a category we have
 * no opinion about keeps the merchant's own, because unlike the brand field
 * the merchant's shelf label is usually the best information anyone has.
 */
export function classifyCategory(
  title: string | null,
  sourceValue: string | null,
  knownCategories: readonly string[],
): Classification {
  const text = (title ?? '').trim();
  for (const rule of CATEGORY_RULES) {
    if (!rule.when.test(text)) continue;
    if (sourceValue !== null && rule.unless.includes(sourceValue)) continue;
    /*
     * A correction may only point at a category the catalogue already has.
     * Otherwise a rule change would silently create an empty hub, and an
     * empty landing page is the thin page in its purest form.
     */
    if (!knownCategories.includes(rule.to)) continue;
    const matched = rule.when.exec(text);
    return {
      value: rule.to,
      basis: 'rule',
      evidence:
        `the title says "${matched?.[0] ?? ''}" — ${rule.because}; ` +
        `the feed filed it under "${sourceValue ?? 'nothing'}"`,
      reasonCode: rule.reasonCode,
    };
  }
  if (sourceValue === null || sourceValue === '') {
    for (const rule of CATEGORY_WHEN_THE_FEED_IS_SILENT) {
      if (!rule.when.test(text)) continue;
      if (!knownCategories.includes(rule.to)) continue;
      const matched = rule.when.exec(text);
      return {
        value: rule.to,
        basis: 'rule',
        evidence:
          `the title says "${matched?.[0] ?? ''}" — ${rule.because}; ` +
          `the feed stated no category at all`,
        reasonCode: rule.reasonCode,
      };
    }
    return {
      value: null,
      basis: 'unresolved',
      evidence: 'the feed states no category and no rule matched the title',
      reasonCode: 'category_absent',
    };
  }
  return {
    value: sourceValue,
    basis: 'rule',
    evidence: "no rule contradicts the merchant's own category",
    reasonCode: 'category_source_kept',
  };
}
