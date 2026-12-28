/*
 * THE FAMILY HUB, AS RENDERED.
 *
 * services/catalog has its own suite for the GROUPING (public-families).
 * This one is about what the PAGE says about the grouping, which is where
 * the dishonesty would live: a count that invites the wrong reading, a
 * price range presented as a delivered cost, a row of capacities labelled
 * "colours", or a family card that quietly replaces its variants' links.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(join(webRoot, ...parts), 'utf8');
const worker = read('worker', 'catalog.ts');
const sitemap = read('src', 'app', 'sitemap.ts');

const renderer = worker.slice(
  worker.indexOf('function renderFamilies('),
  worker.indexOf('function familiesMeta('),
);
const priceFn = worker.slice(
  worker.indexOf('function familyPrice('),
  worker.indexOf('function renderFamilies('),
);

test('THE ROUTE EXISTS and is not swallowed by the 404 guard', () => {
  assert.match(worker, /const isFamilies = url\.pathname === '\/families'/);
  const guard = worker.slice(worker.indexOf('  if ('), worker.indexOf('isHome\n  )') + 12);
  assert.match(guard, /!isFamilies/, 'a route the 404 guard does not know about is a 404');
});

test('BOTH COUNTS ARE NAMED, so neither can be read as the catalogue size', () => {
  /*
   * "29 families" alone invites the reading that the shop holds 29 things.
   * It holds 217. The page prints the family count, how many products those
   * families cover, how many are not grouped, and the published total.
   */
  assert.match(renderer, /famil\$\{families\.length === 1 \? 'y' : 'ies'\}/);
  assert.match(renderer, /\$\{grouped\}<\/strong> products grouped/);
  assert.match(renderer, /\$\{ungrouped\}<\/strong> not grouped/);
  assert.match(renderer, /\$\{summary\.products\}<\/strong> published in total/);
});

test('THE UNGROUPED PRODUCTS ARE ACCOUNTED FOR ON THE PAGE, not silently absent', () => {
  assert.match(renderer, /not in a family/, 'the page says they exist');
  assert.match(renderer, /the full listing/, 'and links to where they are');
  assert.match(renderer, /href="\/products"/, 'by its real address');

  /*
   * AND THE CONDITION IS PINNED, not just the words.
   *
   * The first version of this test only asserted the sentence appears in
   * the source. Changing `ungrouped === 0` to `ungrouped >= 0` suppressed
   * the paragraph on every page while leaving the string sitting in the
   * untaken branch, and the test stayed green — it was checking that the
   * explanation had been WRITTEN, not that it is SHOWN.
   *
   * The only state in which the explanation may be withheld is the one
   * where there is nothing to explain.
   */
  assert.match(
    renderer,
    /const rest =\s*\n?\s*ungrouped === 0\s*\n?\s*\? ''/,
    'the explanation may be omitted only when every product is in a family',
  );
  /*
   * The count itself is in the stats line, which has no condition at all,
   * so even a bug in the paragraph cannot hide the number.
   */
  const stats = renderer.slice(renderer.indexOf('const stats ='), renderer.indexOf('const rest ='));
  assert.match(stats, /\$\{ungrouped\}<\/strong> not grouped/);
  assert.ok(!/\?|&&/.test(stats.split('`')[1] ?? ''), 'the count is printed unconditionally');
});

test('A PRICE RANGE IS NEVER PRESENTED AS A DELIVERED COST', () => {
  assert.match(priceFn, /item price/, 'the note names what kind of price this is');
  assert.match(priceFn, /Shipping not stated/, 'and the absence is stated, as everywhere else');
  assert.ok(
    !/delivered total/.test(priceFn),
    'no merchant in the feed states shipping, so a family range cannot be a delivered total',
  );
});

test('A RANGE THAT COVERS ONLY SOME OPTIONS SAYS SO', () => {
  /*
   * "USD 79.99 – 99.99" across four options implies the fourth sits inside
   * it. Where only three are priced, it may not.
   */
  assert.match(
    priceFn,
    /\$\{family\.pricedVariantCount\} of \$\{family\.variantCount\} options/,
    'the note must state the coverage when it is partial',
  );
  assert.match(
    priceFn,
    /Prices shown per option/,
    'and with no usable range at all it declines to state one',
  );
});

test('THE OPTIONS ARE CALLED OPTIONS, never colours', () => {
  /*
   * The splitter resolves a variant NAME. It does not know whether that
   * name is a colour, a capacity or a bundle, so a card that says "4
   * colours" over a row of capacities has invented a fact.
   */
  assert.match(renderer, /option\$\{family\.variantCount === 1 \? '' : 's'\}/);
  assert.ok(
    !/colours|colors/i.test(renderer.replace(/\/\*[\s\S]*?\*\//g, '')),
    'the rendered markup must not claim the variants are colours',
  );
});

test('EVERY VARIANT KEEPS ITS OWN LINK — the family does not absorb them', () => {
  /*
   * This is both a shopping requirement (reach the colour you want in one
   * click) and an SEO one: if a family card linked only to its hero, the
   * other product pages would lose an internal link by being grouped.
   */
  assert.match(
    renderer,
    /family\.variants[\s\S]{0,20}\.map\(/,
    'the card iterates its variants rather than only its hero',
  );
  assert.match(
    renderer,
    /href="\/products\/\$\{encodeURIComponent\(variant\.slug\)\}"/,
    'and each one is a direct link to its own product page',
  );
});

test('THE VARIANT LABEL FALLS BACK TO THE TITLE, never to an empty chip', () => {
  assert.match(
    renderer,
    /variant\.variant === null \? variant\.title : variant\.variant/,
    'an unnamed variant still needs a label somebody can click',
  );
});

test('MERCHANT DATA IS ESCAPED — a family name comes from a feed', () => {
  assert.match(renderer, /escapeHtml\(family\.family\)/);
  assert.match(renderer, /escapeHtml\(label\)/);
  assert.match(renderer, /encodeURIComponent\(family\.heroSlug\)/);
});

test('THE HUB IS INDEXABLE, canonical to itself, and in the sitemap', () => {
  const meta = worker.slice(
    worker.indexOf('function familiesMeta('),
    worker.indexOf('function familiesMeta(') + 2200,
  );
  assert.match(
    meta,
    /canonical: `\$\{ORIGIN\}\/families`/,
    'a distinct hub, not a twin of /products',
  );
  assert.ok(!/noindex: true/.test(meta), 'it is real, distinct content');
  assert.match(sitemap, /\$\{BASE\}\/families/, 'and nothing discovers a Worker route for us');
});

test('AN EMPTY FAMILY LIST IS A STATE, not a failure', () => {
  /*
   * 217 products with no resolved family is legitimate. Falling through to
   * the exported page on an empty family list would misreport it as an
   * outage — the distinction this project refuses to collapse.
   */
  const branch = worker.slice(
    worker.indexOf('if (isFamilies) {'),
    worker.indexOf('if (isCategories) {'),
  );
  assert.match(
    branch,
    /summary\.products === 0 && \(await exportedPageExists/,
    'only an EMPTY CATALOGUE falls through, never an empty family list',
  );
  assert.match(renderer, /No family has a second variant yet/, 'and the page says so plainly');
});
