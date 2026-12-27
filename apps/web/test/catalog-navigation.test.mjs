/*
 * THE NAVIGATION, AND THE PAGES IT PROMISES.
 *
 * A nav link to a page that does not exist is worse than no nav link: it is
 * a claim the site makes about itself and then fails. These assertions tie
 * the two together — every destination the nav names must be a path this
 * Worker actually routes, and every destination must be reachable from the
 * mobile bar as well, because a phone visitor who cannot reach a section has
 * no section.
 */
import assert from 'node:assert/strict';
import { between as sliceBetween } from './_slice.mjs';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = readFileSync(
  fileURLToPath(new URL('../worker/catalog.ts', import.meta.url)),
  'utf8',
);
const sitemap = readFileSync(
  fileURLToPath(new URL('../src/app/sitemap.ts', import.meta.url)),
  'utf8',
);

/*
 * THE SOURCE WITH ITS COMMENTS REMOVED.
 *
 * A test that bans a pattern over raw source will match THE COMMENT THAT
 * EXPLAINS WHY THE PATTERN IS BANNED. This has now happened twice in this
 * directory: once on "recommended retail", which matched the page's own
 * disclaimer, and once here on `canonical.startsWith(ORIGIN)`, which matched
 * the paragraph documenting why it was replaced. Both times the honest fix is
 * scoping, not deleting the explanation — a codebase that cannot describe its
 * own history to pass its own tests is worse off than one with a looser test.
 */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

/** Every href the two navigation functions name. */
function navHrefs(fn) {
  const start = source.indexOf(`function ${fn}(`);
  assert.notEqual(start, -1, `${fn} is gone`);
  const block = source.slice(start, source.indexOf('\n}', start));
  return [...block.matchAll(/href: '([^']+)'/g)].map((m) => m[1]);
}

test('EVERY PAGE THE NAV NAMES IS ONE THIS WORKER ROUTES OR THE SITE EXPORTS', () => {
  /*
   * '/' and '/how-we-rank' are Next pages: the Worker returns null for them
   * and the static asset answers. The rest must be routed here, because
   * nothing else serves them.
   */
  const servedByNext = new Set(['/', '/how-we-rank']);
  for (const href of navHrefs('navLinks')) {
    if (servedByNext.has(href)) continue;
    assert.ok(
      source.includes(`url.pathname === '${href}'`) || source.includes(`'${href}/'`),
      `the nav links to ${href} and this Worker does not route it — a nav ` +
        `link to a 404 is a promise the site breaks`,
    );
  }
});

test('the mobile bar reaches the same sections, not a different set', () => {
  const top = new Set(navHrefs('navLinks'));
  for (const href of navHrefs('bottomNav')) {
    assert.ok(
      top.has(href),
      `${href} is in the mobile bar but not the top nav: a visitor who learns ` +
        `one should have learned the other`,
    );
  }
});

test('both new pages are in the sitemap, because nothing else would add them', () => {
  for (const path of ['/categories', '/price-drops']) {
    assert.ok(
      sitemap.includes(`\${BASE}${path}`),
      `${path} is rendered by the Worker, so next build cannot discover it; ` +
        `an unlisted page is one Google learns about only by accident`,
    );
  }
});

test('the current section is derived from the canonical URL, not re-parsed', () => {
  for (const fn of ['navLinks', 'bottomNav']) {
    const start = source.indexOf(`function ${fn}(`);
    const block = source.slice(start, source.indexOf('\n}', start));
    assert.match(
      block,
      /pathOfCanonical\(canonical\)/,
      `${fn} must mark the current page from the canonical the page already ` +
        `carries — deriving it from anything else is how a nav ends up ` +
        `disagreeing with the page it sits on`,
    );
  }
});

test('the theme control honours a choice made anywhere on the site', () => {
  assert.match(
    source,
    /localStorage\.getItem\('nexus-theme'\)/,
    'the same key the Next pages write, or the catalogue flips the theme back ' +
      'the moment a visitor clicks Products',
  );
  assert.match(
    source,
    /prefers-color-scheme:dark\)'\)\.matches/,
    'a visitor who has chosen nothing is on their system preference, so the ' +
      'first toggle must move away from what they can SEE, not from a default',
  );
  assert.ok(
    /const THEME_BOOT[\s\S]{0,400}try\{/.test(source),
    'the head script must be wrapped: a throw in <head> takes the document ' +
      'down, and a colour preference is never worth that',
  );
});

test('price drops are priced ONLY from what this pipeline recorded', () => {
  /*
   * ANCHORED ON `dropGrid`, which is where the money now comes from. It was
   * `renderDrops`, until the grid was split out of it so the home page could
   * show four drops under its own heading instead of a second <h1>. The
   * assertion below is unchanged; only the name of the function that renders
   * a price has moved.
   */
  const start = source.indexOf('function dropGrid(');
  assert.notEqual(start, -1, 'dropGrid is where a drop price is rendered');
  const block = source.slice(start, source.indexOf('const MISSING_META'));

  /*
   * A SUBSTRING BAN CANNOT TELL A CLAIM FROM ITS DENIAL.
   *
   * The first version of this test banned the words "recommended retail" in
   * this block, and failed — on the page's own disclaimer, which reads "they
   * are not compared against any recommended retail price". That is the exact
   * sentence the rule wants. Banning the vocabulary would have forced the
   * page to stop explaining itself in order to pass.
   *
   * So the assertions are structural instead: every money value on the page
   * comes from a field the price-history table filled, and the page states
   * whose observation it is reporting.
   */
  const monies = [...block.matchAll(/money\(\{\s*amountMinor:\s*([a-zA-Z.]+)/g)].map((m) => m[1]);
  assert.ok(monies.length >= 2, 'the page should render both the old and the current price');
  for (const field of monies) {
    assert.match(
      field,
      /^drop\.(previousMinor|currentMinor)$/,
      `${field} is not one of this pipeline's own recorded prices`,
    );
  }

  assert.match(
    block,
    /watched fall/,
    'the page must say whose observation this is: ours, not the merchant\u2019s',
  );
  assert.match(
    block,
    /not .{0,40}recommended retail/i,
    'and must deny the comparison a reader would otherwise assume — a "−59%" ' +
      'next to a price looks like a discount unless the page says what the ' +
      'percentage is actually measured against',
  );
});

test('A PREFIX TEST ON AN ORIGIN IS NOT AN ORIGIN TEST', () => {
  const fn = source.slice(
    source.indexOf('function pathOfCanonical('),
    source.indexOf('\n}', source.indexOf('function pathOfCanonical(')),
  );
  assert.match(
    fn,
    /url\.origin === ORIGIN/,
    'origins are compared whole. `canonical.startsWith(ORIGIN)` matches any ' +
      'host that merely BEGINS with ours — https://honesttotal.com.example.net ' +
      'passes, and so does the real domain honesttotal.community, whose path ' +
      'the navigation would then have highlighted as if it were ours.',
  );
  assert.match(fn, /catch \{/, 'and the parse is wrapped: a nav highlight is never worth a throw');
  assert.ok(
    !code.includes('canonical.startsWith(ORIGIN)'),
    'the prefix test must not come back — checked against the source with ' +
      'comments stripped, because the paragraph above explains the very ' +
      'pattern it forbids',
  );
});

/*
 * DEFECTS FOUND BY AN INDEPENDENT BROWSER AUDIT OF THE LIVE SITE,
 * 20 December 2026. Each one was verified against production before it was
 * fixed, and each assertion below names the measurement.
 */

test('THE CATALOGUE ITSELF IS IN THE SITEMAP', () => {
  /*
   * Measured: sitemap-products-1.xml carried all 215 product URLs and
   * sitemap-static.xml carried 27 pages, and /products was in neither. The
   * page every product hangs off, and the only one that changes with every
   * import, was the one never submitted.
   */
  const sitemap = readFileSync(
    fileURLToPath(new URL('../src/app/sitemap.ts', import.meta.url)),
    'utf8',
  );
  assert.match(
    sitemap,
    /\{ url: `\$\{BASE\}\/products`,/,
    '/products must be listed: it is Worker-rendered, so nothing discovers it',
  );
});

test('A CATEGORY WITHOUT A PAGE IS NOT LINKED TO ONE', () => {
  /*
   * Measured: series-7 and smart-lighting hold one product each, below
   * MIN_PRODUCTS_FOR_CATEGORY_PAGE, so their hub pages 404 — and the product
   * detail page linked to them anyway. The comment above that code already
   * claimed "the category is a LINK when it has a page, and plain text when
   * it does not". The comment was right; the code never did it.
   */
  /*
   * Anchored on the whole function, not on `const gap =`: the pager declares
   * a `gap` of its own HUNDREDS OF LINES EARLIER, so the short anchor sliced
   * the wrong block and the assertion ran against pagination code. Fifth
   * anchor collision in this suite — prefer a declaration that can occur
   * once.
   */
  const block = sliceBetween('const hasPage =', 'const alsoHere', source);
  assert.match(
    block,
    /eligibleCategories\(categories\)\.some\(/,
    'the detail page must decide with the SAME eligibility rule the hubs use',
  );
  assert.match(
    block,
    /\/products\?category=\$\{encodeURIComponent\(/,
    'and must fall back to the filter, which always exists, not to a 404',
  );
  assert.ok(
    !/hasPage[\s\S]{0,80}\?\s*''/.test(block),
    'the category must still be REACHABLE when it has no hub — dropping the ' +
      'link entirely would orphan the small categories instead of the hubs',
  );
});

test('A SORT NOTHING CAN SATISFY IS NOT OFFERED', () => {
  /*
   * Measured: all 251 live offers have shipping_verified = 0, so no product
   * has a verified delivered total, so "lowest verified delivered total"
   * could not reorder one row. sort.ts already said a control that appears
   * to rank and does not is one this project refuses to ship.
   */
  assert.match(
    code,
    /option\.key !== 'delivered_total_asc' \|\|\s*deliveredTotals > 0 \|\|/,
    'the option must be gated on there being something it could order',
  );
  assert.match(
    code,
    /deliveredTotals > 0 \|\|\s*option\.key === sort/,
    'but it must still be shown when it IS the active order — a legacy ' +
      '?sort=cheapest ordered by it while the menu showed nothing selected, ' +
      'which is the same lie as the decorative option, inverted',
  );
  assert.match(
    code,
    /catalogue\.deliveredTotals\(\)/,
    'and the gate must read the live count, not a constant — the option has ' +
      'to come back by itself when a merchant states shipping',
  );
});

test('THE CATEGORY HUB ADMITS WHAT IT CANNOT SHOW', () => {
  /*
   * Measured: the hub totalled 155 products while the catalogue held 215.
   * 60 live products have no category, and categories() groups by
   * category_slug so it cannot see them. The page looked complete.
   */
  const block = sliceBetween('function renderCategories(', 'Verified price drops', source);
  assert.match(block, /uncategorised === 0\s*\?\s*''/, 'nothing is said when there is no gap');
  assert.match(
    block,
    /published without a category/,
    'and the gap is stated in words when there is one',
  );
  assert.ok(
    !/products <b>\$\{total\}<\/b>/.test(code),
    'the stat may no longer label the categorised subtotal "products", ' +
      'which is how 155 read as the whole catalogue',
  );
});

test('AN ABSENT PART OF THE LEDE IS ABSENT, NOT A DANGLING SEPARATOR', () => {
  /*
   * Measured on the live site straight after deploying the brand fix:
   * /products/life-q30-… rendered " · ttshop-headphone · Data verified …".
   * The brand is legitimately empty for 19 of 215 products, and each piece
   * was carrying its own leading separator — which works only while every
   * piece is present. A rule that makes a field optional has to make its
   * punctuation optional too.
   */
  const block = sliceBetween('const lede = [', '<p class="ht-lede">', source);
  assert.match(block, /\.filter\(\(part\) => part !== ''\)/, 'empty parts are dropped');
  assert.match(block, /\.join\(' · '\)/, 'and the separator is applied by the join');
  assert.ok(
    !/` · \$\{/.test(code) && !/\$\{categoryLabel\} · /.test(code),
    'no part may carry its own leading separator again',
  );
});
