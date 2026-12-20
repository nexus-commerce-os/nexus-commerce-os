/*
 * THE 68 PRODUCT PAGES THAT OFFERED NO WAY ONWARD.
 *
 * Measured against the live catalogue on 20 December 2026, 215 published
 * products:
 *
 *   has peers in its category   147   → already showed up to 6 links
 *   no category at all           60   → showed nothing
 *   alone in its category         8   → showed nothing
 *
 * So 68 pages, just under a third, were dead ends — on a site where every
 * product page sat in Search Console as "Discovered - currently not indexed"
 * with `Last crawled: N/A`.
 *
 * All 68 carry a BRAND that other published products share. A brand is not a
 * guess: it is a field the merchant stated, exactly as the category is. So
 * "more from Anker" is as true a sentence as "more open-ear earbuds".
 *
 * What these assertions protect is not the links. It is the HEADING. A brand
 * sibling and a category sibling are different claims, and the page must say
 * which one it is showing — the easy version of this change would have
 * quietly widened the query and left the words "More in this category" above
 * a row of products from a different category.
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
 * A window that starts AT the anchor.
 *
 * The first draft sliced between two indexOf calls and two of the three
 * closing anchors — "return page(" and "return `<nav" — occur earlier in this
 * file than the code being examined, so the slice came out empty and the
 * assertions passed over nothing. An empty haystack is the quietest way for a
 * source-reading test to assert nothing at all.
 */
function from(anchor, length = 600) {
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, `anchor not found in catalog.ts: ${anchor}`);
  return source.slice(start, start + length);
}

test('the basis travels with the items, so the heading cannot drift from the data', () => {
  assert.match(
    source,
    /interface RelatedProducts \{\s*readonly basis: 'category' \| 'brand';\s*readonly items:/,
    'the block must carry WHICH FACT it is based on, not leave the caller to ' + 'remember',
  );
});

test('a category heading is only used for category siblings', () => {
  const heading = from('const alsoHere');
  assert.match(
    heading,
    /related\.basis === 'category'\s*\?\s*'More in this category'/,
    'the words "More in this category" must be conditional on the basis ' +
      'actually being the category',
  );
  assert.match(
    heading,
    /More from \$\{escapeHtml\(detail\.brand/,
    'and brand siblings must say so, naming the brand — escaped, because a ' +
      'brand is merchant data',
  );
});

test('the category is tried FIRST — the brand is a fallback, not a replacement', () => {
  const block = from('const byCategory', 320);
  assert.match(
    block,
    /byCategory\.length > 0\s*\?\s*\{ basis: 'category'/,
    'a product with category peers must keep getting category peers; the ' +
      'brand must never displace the more specific fact',
  );
});

test('a product with neither category nor brand peers still gets nothing', () => {
  const block = from('const siblings', 560);
  assert.match(
    block,
    /if \(key === null \|\| key === ''\) return \[\];/,
    'an empty block is better than a dishonest one — that was the original ' +
      'rule, and widening the bases must not quietly drop it',
  );
});

test('neither basis invents a similarity score', () => {
  const block = from('const siblings', 900);
  for (const invented of ['score', 'similar', 'recommend', 'alsoViewed', 'also_viewed']) {
    assert.ok(
      !block.toLowerCase().includes(invented.toLowerCase()),
      `"${invented}" has no place here: both bases are facts a merchant ` +
        `stated, and there are no customers whose behaviour could be read`,
    );
  }
});
