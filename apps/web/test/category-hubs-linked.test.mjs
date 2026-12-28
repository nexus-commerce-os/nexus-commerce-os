/*
 * CAN A CRAWLER REACH A PRODUCT PAGE, AND BY WHICH ADDRESS?
 *
 * Measured in Search Console on 20 December 2026, four months after the
 * sitemap was first read: 39 pages indexed, 224 not, and of those 224 the
 * largest group by far was 210 product pages under "Discovered - currently
 * not indexed" with `Last crawled: N/A`. Google had every address from the
 * sitemap and had never fetched a single product page.
 *
 * What the site looked like from outside on that date:
 *
 *   /            → links to category pages:  0
 *   /products    → links to category pages:  0
 *   /guides/*    → links to category pages:  0
 *   /products    → products listed: 48, then ONE link: ?offset=48
 *
 * The twelve category pages each list 24 products and 13 sibling
 * categories. They were a working hub network with no door into it, and the
 * only route to products 49 onward was a five-link chain of `?offset=`
 * URLs — putting the last products six hops from the home page, through
 * addresses a crawler is entitled to treat as filter parameters.
 *
 * The chips on /products did exist. They pointed at
 * `/products?category=<slug>`, which filters correctly and, as an internal
 * link, is close to worthless: the canonical address is
 * `/products/category/<slug>`, and that is what the sitemap submits.
 *
 * These assertions are about the door, not the rooms.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = readFileSync(
  fileURLToPath(new URL('../worker/catalog.ts', import.meta.url)),
  'utf8',
);

/*
 * THE CHIPS BLOCK, FOUND BY SOMETHING THAT IS ONLY THE CHIPS BLOCK.
 *
 * These tests first sliced between `const withPages` and `const cards`, and
 * both names were unique on the day they were written. They did not stay
 * unique: adding /categories and /price-drops put a second `const withPages`
 * and two more `const cards` in this file, one of them EARLIER than the
 * chips, so indexOf picked the wrong pair and the slice came out empty or
 * backwards. Two assertions then passed over nothing, and the repair was to
 * rename variables in unrelated functions so a test would keep working —
 * which is the test dictating names to the code.
 *
 * `const chips =` is the declaration these assertions are actually about.
 * The window starts there and the test asserts the anchor exists, so the
 * failure mode is a named error rather than a silent empty haystack.
 */
function chipsBlock() {
  const start = source.indexOf('const chips =');
  assert.notEqual(start, -1, 'the chips declaration is gone from catalog.ts');
  return source.slice(start, start + 900);
}

/*
 * The href rule moved out of the chip loop into `chipHref` when the chips
 * learned to carry the other filters, so these assertions read it where it
 * now lives. What they assert is unchanged: with nothing else applied, a
 * category with a page is linked to that page.
 */
function hrefRule() {
  const start = source.indexOf('const chipHref =');
  assert.notEqual(start, -1, 'the chip href rule is gone from catalog.ts');
  return source.slice(start, source.indexOf('const allHref =', start));
}

test('a category with a page is linked to that page, not to a filter query', () => {
  assert.match(
    hrefRule(),
    /withPages\.has\(slug\)\s*\?\s*`\$\{CATEGORY_PREFIX\}/,
    'the chip href must be the canonical /products/category/<slug> when the ' +
      'category has a landing page — a query-parameter twin of an indexable ' +
      'page is a link a crawler may ignore',
  );
});

test('the set of linkable categories is the set that HAS pages', () => {
  assert.match(
    source,
    /const withPages = new Set\(eligibleCategories\(categories\)\.map/,
    'eligibleCategories is the single definition of which categories have a ' +
      'page; the chips must not keep a second, drifting copy of that rule',
  );
});

test('a category below the threshold keeps the filter URL rather than a link to a 404', () => {
  assert.match(
    hrefRule(),
    /:\s*`\/products\?category=\$\{encodeURIComponent\(slug\)\}`/,
    'a category too small for a landing page still has a working filter, and ' +
      'inventing a link to a page that 404s would be worse than a weak link',
  );
});

test('the chip href is escaped — a slug is merchant data, not ours', () => {
  const chips = chipsBlock();
  assert.match(chips, /href="\$\{escapeHtml\(chipHref\(entry\.slug\)\)\}"/);
  assert.match(chips, /href="\$\{escapeHtml\(allHref\(\)\)\}"/, 'the All chip too');
});

test('THE HUB LINK IS WHAT AN UNFILTERED CRAWL SEES', () => {
  /*
   * The chips rewrite themselves into filter URLs once another filter is
   * applied, so that a visitor can combine them. That must not reach the
   * copy of the band a crawler reads: /products with nothing applied is the
   * only indexable one, and it must still carry the canonical hub links.
   */
  const rule = hrefRule();
  assert.match(rule, /if \(carry\) \{/, 'the filter URLs are behind a filter being active');
  assert.ok(
    rule.indexOf('CATEGORY_PREFIX') > rule.indexOf('if (carry) {'),
    'and the hub link is the branch taken when nothing is applied',
  );
});
