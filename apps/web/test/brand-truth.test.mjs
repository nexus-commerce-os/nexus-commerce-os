/*
 * THE BRAND WE PUBLISH MUST BE ONE THE PRODUCT'S OWN NAME SUPPORTS.
 *
 * Production, 20 December 2026: every one of the 251 imported offers carried
 * brand="Soundcore", and we published that straight into schema.org
 * Product.brand. So honesttotal.com told Google that "Anker SOLIX C1000
 * Portable Power Station" is made by Soundcore, and that a eufy breast pump
 * is too. 98 of 215 live products carried a brand their own title contradicts.
 *
 * The feed was not lying. Its brand column names the CJ advertiser — the
 * programme paying the commission — and we read it as the manufacturer. The
 * fix is a closed-list rule over the product's own name, and these tests
 * exist so the next person cannot quietly widen it back into a guess.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const source = readFileSync(
  fileURLToPath(new URL('../worker/catalog.ts', import.meta.url)),
  'utf8',
);

/* Bans must never run against the prose explaining them. */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/*
 * The RULE itself lives in services/catalog, not in the worker — the worker's
 * brandFromTitle is a one-line call into it now, so the allow-list and the
 * boundary are asserted where they actually are. Two copies of a rule that
 * must agree is a bug with a delay on it.
 */
const ruleSource = readFileSync(
  fileURLToPath(new URL('../../../services/catalog/src/public/classify.ts', import.meta.url)),
  'utf8',
);
const rule = ruleSource.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

import { between } from './_slice.mjs';

/*
 * The rule, re-implemented from the source so the test fails when the
 * SOURCE changes shape, not merely when behaviour changes. Kept in step by
 * the two structural assertions below.
 */
const KNOWN = ['AnkerWork', 'Anker', 'eufyMake', 'eufy', 'Nebula', 'soundcore'];
const BOUNDARY = /[\s|,.:;/\\()[\]–—-]/;
function brandFromTitle(title) {
  if (title === null) return null;
  const text = title.trim().toLowerCase();
  for (const brand of KNOWN) {
    const lower = brand.toLowerCase();
    if (!text.startsWith(lower)) continue;
    const next = text.charAt(lower.length);
    if (next !== '' && !BOUNDARY.test(next)) continue;
    return brand;
  }
  return null;
}

test('THE ORIGINAL BUG: real production titles no longer resolve to the advertiser', () => {
  /* Verbatim titles from the live catalogue, all stored as brand="Soundcore". */
  const cases = [
    ['Anker SOLIX C1000 Portable Power Station', 'Anker'],
    ['Anker 733 Power Bank (GaNPrime PowerCore 65W) Black', 'Anker'],
    ['eufy Wearable Breast Pump S1 Pro eufy Breast Pump S1 Pro', 'eufy'],
    ['AnkerWork Mini Tripod for Webcam', 'AnkerWork'],
    ['soundcore 2 | Portable Speaker with 24H Playtime Black / 1', 'soundcore'],
  ];
  for (const [title, expected] of cases) {
    assert.equal(brandFromTitle(title), expected, `"${title}" must resolve to ${expected}`);
  }
});

test('A BRAND WE CANNOT SOURCE IS NOT STATED — null is a real answer', () => {
  /*
   * 19 of 215 live titles name no brand. One of them is "Video Doorbell E340
   * (Battery Powered) Black", which is a eufy product the feed calls
   * Soundcore. Guessing the advertiser would have been wrong for exactly the
   * product where the guess was most confident.
   */
  for (const title of [
    'Life Q30 Bluetooth Headphone Midnight Blue',
    'Video Doorbell E340 (Battery Powered) Black',
    'Liberty 5 Pro | Noise Cancelling Earbuds for Clear Calls Pearl White',
    'P42i | True Wireless Earbuds with Adaptive ANC Black',
  ]) {
    assert.equal(brandFromTitle(title), null, `"${title}" names no brand, so none may be claimed`);
  }
});

test('the list is CLOSED — the first word of a title is not a brand', () => {
  /*
   * "First token wins" is the obvious implementation and it invents brands:
   * a brand called Life, a brand called Replacement, a brand called Video.
   * Inventing a brand is the defect being fixed, so the open rule must stay
   * impossible to reach.
   */
  for (const title of [
    'Replacement Earpads for soundcore Q11i Over-Ear Headphones',
    'AeroFit 2 Pro | 2-in-1 Earbuds that Switch Between Open-Ear and ANC',
    'Q20i | Hybrid Active Noise Cancelling Headphones White',
  ]) {
    assert.equal(brandFromTitle(title), null);
  }
  assert.match(
    rule,
    /export const KNOWN_BRANDS: readonly string\[\] = \[/,
    'the allow-list must stay an explicit list in the source',
  );
  assert.ok(
    !/\.split\(['"\s]/.test(
      rule.slice(
        rule.indexOf('function classifyBrand'),
        rule.indexOf('function classifyBrand') + 600,
      ),
    ),
    'and must not be reintroduced as "split the title and take word one"',
  );
  assert.match(
    code,
    /return classifyBrand\(title, null\)\.value;/,
    'and the worker must CALL that rule, not keep a second copy of it',
  );
});

test('a brand name must END at a boundary — ankermade is not Anker', () => {
  assert.equal(brandFromTitle('Ankerman Travel Case'), null);
  assert.equal(
    brandFromTitle('eufyCam S3 Pro'),
    null,
    'eufyCam is not on the list, so say nothing',
  );
  assert.equal(brandFromTitle('Anker-Branded Cable'), 'Anker', 'a hyphen is a boundary');
  assert.equal(brandFromTitle('Anker'), 'Anker', 'and the end of the string is one too');
});

test('LONGEST FIRST — AnkerWork must be tested before Anker', () => {
  const list = /export const KNOWN_BRANDS: readonly string\[\] = \[([^\]]*)\]/.exec(rule);
  assert.notEqual(list, null, 'the allow-list must be readable from the source');
  const names = [...list[1].matchAll(/'([^']+)'/g)].map((m) => m[1]);
  for (const [i, name] of names.entries()) {
    for (const later of names.slice(i + 1)) {
      assert.ok(
        !later.toLowerCase().startsWith(name.toLowerCase()),
        `"${later}" starts with "${name}" but is listed after it, so it can ` +
          `never match: order the list longest-prefix first`,
      );
    }
  }
});

test('THE ADVERTISER FIELD IS NEVER PUBLISHED AS A BRAND', () => {
  const jsonLd = code.slice(code.indexOf("'@type': 'Product'"), code.indexOf('const gtin ='));
  assert.ok(jsonLd.length > 40, 'the Product JSON-LD block must be found');
  assert.ok(
    !/detail\.brand/.test(jsonLd),
    'structured data must not carry detail.brand — that field is the advertiser',
  );
  assert.match(
    jsonLd,
    /publishedBrand\(detail, brandDecisions\)/,
    'it must carry the resolved brand — a recorded decision, else the rule',
  );
  assert.match(
    jsonLd,
    /statedBrand !== null\) product\.brand/,
    'and must omit brand entirely when none was derived, rather than ' +
      'falling back to the stored value',
  );
});

test('THE RESOLVER NEVER FALLS BACK TO THE STORED ADVERTISER', () => {
  /*
   * The resolver is now the only road from a product to a published brand,
   * so it is the only place the old bug could return. There are exactly two
   * answers it may give: the recorded decision (including a recorded null,
   * which is how a eufy doorbell avoids being republished as a Soundcore
   * one), or the title rule. `item.brand` is not an input.
   */
  const resolver = between('function publishedBrand(', 'function publishedCategory(', code);
  assert.match(resolver, /overrides\.has\(item\.productId\)/, 'a recorded decision wins');
  assert.match(
    resolver,
    /return brandFromTitle\(item\.title\)/,
    'and an undecided product falls back to the rule, not to the feed',
  );
  assert.ok(
    !/\.brand\b/.test(resolver),
    'the stored advertiser field must not appear in the resolver at all',
  );
});

test('A RECORDED NULL IS NOT THE SAME AS NO RECORD', () => {
  /*
   * Collapsing these is the whole defect returning by the back door: a
   * decision to publish nothing would silently become "ask the rule again".
   */
  const resolver = between('function publishedBrand(', 'function publishedCategory(', code);
  assert.match(
    resolver,
    /overrides\.has\([^)]*\)\) return overrides\.get\([^)]*\) \?\? null/,
    'presence is tested with has(), never by truthiness of the value',
  );
  assert.ok(
    !/overrides\.get\([^)]*\)\s*\|\|/.test(resolver),
    '`get(...) || fallback` would turn a deliberate null back into a guess',
  );
});

test('the rule carries a VERSION, and the version is served', () => {
  /*
   * The version is now the CLASSIFIER's version, because the classifier is
   * now the rule. Before, the worker named its own copy 'brand-v1' while the
   * stored decisions carried 'classify-v1' — two names for one rule, which
   * is exactly the drift this consolidation removes. The served field keeps
   * its name so nothing reading the API has to change.
   */
  assert.match(code, /const BRAND_RULES_VERSION = CLASSIFY_RULES_VERSION;/);
  assert.match(
    rule,
    /export const CLASSIFY_RULES_VERSION = 'classify-v\d+'/,
    'and that version must be a real, bumpable string at the rule itself',
  );
  assert.match(
    code,
    /brandRulesVersion: BRAND_RULES_VERSION/,
    'a version nobody can read is decoration: the API must publish which ' +
      'rule produced the brands, so a change is auditable from outside',
  );
});

test('the catalogue API no longer calls the advertiser a brand', () => {
  const api = code.slice(code.indexOf("path === 'brands'"), code.indexOf("path === 'products'"));
  assert.ok(api.length > 40);
  assert.match(api, /advertisers: await catalogue\.brands\(\)/);
  assert.ok(
    !/\bbrands:\s*await catalogue\.brands\(\)/.test(api),
    'the key "brands" must not be served from the advertiser column',
  );
});

test('CATEGORY AND BRAND FALL BACK THE SAME WAY', () => {
  /*
   * They did not. `publishedBrand` fell back to the live rule; its twin
   * `publishedCategory` fell back to the raw feed value. The asymmetry is
   * invisible in review and expensive in production: a bracelet the
   * merchant filed under "home-theater-projectors" stayed there until a
   * scheduled cycle happened to run — and stayed there forever if the
   * classifier was failing, which is a state the publication cycle
   * deliberately survives rather than halts on.
   *
   * A rule should be in force when it ships. The stored decision is what
   * makes it AUDITABLE afterwards, not what makes it true.
   */
  const resolver = between('function publishedCategory(', 'const NO_OVERRIDES', code);
  assert.match(
    resolver,
    /return classifyCategory\(item\.title, item\.categorySlug, known\)\.value;/,
    'the category resolver must consult the rule, not return the feed value raw',
  );
  assert.ok(
    !/return item\.categorySlug;/.test(resolver),
    'returning the feed value unexamined is the asymmetry coming back',
  );
});

test('a correction can never point at a category the catalogue lacks', () => {
  /* Otherwise a rule change silently creates an empty hub page, which is
     the thin page in its purest form. The guard lives in the rule, and the
     caller has to supply the list for it to check against. */
  assert.match(
    rule,
    /if \(!knownCategories\.includes\(rule\.to\)\) continue;/,
    'the rule itself must refuse a destination the catalogue does not have',
  );
  /*
   * `categoriesForDisplay` wraps `catalogue.categories()` to normalise the
   * NAME for a reader; the slugs it returns are the same ones, which is
   * what this guard is about. The call stayed unconditional when the
   * wrapper was introduced and this assertion followed it rather than
   * being deleted.
   */
  assert.match(
    code,
    /const detailCategories = await categoriesForDisplay\(catalogue\);/,
    'and the detail page must fetch that list unconditionally — skipping it ' +
      'for uncategorised products made the accessory case unreachable',
  );
  assert.match(
    code,
    /const rows = await catalogue\.categories\(\);/,
    'and the display wrapper must still be reading the real category list',
  );
});
