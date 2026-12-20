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
    /interface RelatedProducts \{\s*readonly basis: 'category' \| 'brand' \| 'merchant';\s*readonly items:/,
    'the block must carry WHICH FACT it is based on, not leave the caller to remember',
  );
  assert.match(
    source,
    /readonly brand: string \| null;/,
    'and the brand it may name must travel WITH it, so a heading cannot name ' +
      'a brand the items do not share',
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
    /More from \$\{escapeHtml\(related\.brand\)\}/,
    'brand siblings must name the DERIVED brand carried on the block — not ' +
      'detail.brand, which is the advertiser and put "More from Soundcore" ' +
      'on an Anker power station',
  );
  assert.ok(
    !/More from \$\{escapeHtml\(detail\.brand/.test(source),
    'the stored advertiser must never again be rendered as a brand heading',
  );
  assert.match(
    heading,
    /'More from this merchant'/,
    'and where only the merchant is shared, the heading must claim only ' +
      'that — a shared shop is not a shared brand',
  );
});

test('a brand heading is reachable only when the items were filtered to that brand', () => {
  const block = from('const pool = await merchantPool', 420);
  assert.match(
    block,
    /brandFromTitle\(item\.title\) === own/,
    'the items under "More from <brand>" must have been filtered by the ' +
      'same derived brand the heading names',
  );
  assert.match(
    block,
    /sameBrand\.length > 0\s*\?\s*\{ basis: 'brand'/,
    'and the brand basis must be unreachable when that filter kept nothing',
  );
});

test('the category is tried FIRST — the brand is a fallback, not a replacement', () => {
  const block = from('const byCategory', 900);
  assert.match(
    block,
    /if \(byCategory\.length > 0\) \{\s*related = \{ basis: 'category'/,
    'a product with category peers must keep getting category peers; the ' +
      'brand must never displace the more specific fact',
  );
});

test('a product with neither category nor brand peers still gets nothing', () => {
  const block = from('const merchantPool', 560);
  assert.match(
    block,
    /if \(key === null \|\| key === ''\) return \[\];/,
    'an empty block is better than a dishonest one — that was the original ' +
      'rule, and widening the bases must not quietly drop it',
  );
});

test('neither basis invents a similarity score', () => {
  const block = from('const merchantPool', 900);
  for (const invented of ['score', 'similar', 'recommend', 'alsoViewed', 'also_viewed']) {
    assert.ok(
      !block.toLowerCase().includes(invented.toLowerCase()),
      `"${invented}" has no place here: every basis is a fact on the record ` +
        `— the category, the product's own name, the shop it came from — and ` +
        `there are no customers whose behaviour could be read`,
    );
  }
});
