/*
 * THE FILTER PANEL, AS RENDERED.
 *
 * services/catalog has its own suite for WHICH PRODUCTS MATCH. This one is
 * about what the page says about the filtering, which is where the
 * dishonesty would live: a price box with no currency on it, three stock
 * options where every product gives one answer, a count that ignores the
 * filters beside it, a chip with no way to remove it, or a faceted URL left
 * open to a crawler.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(join(webRoot, ...parts), 'utf8');
const worker = read('worker', 'catalog.ts');

const slice = (from, to) => worker.slice(worker.indexOf(from), worker.indexOf(to));
const panel = slice('function renderFilterPanel(', 'function renderList(input: {');
const chips = slice('function selectedChips(', 'const AVAILABILITY_LABELS');
const meta = slice('function listMeta(', 'function detailMeta(');
const parser = slice('function queryFrom(', '/** What the sidebar shows');

test('THE WHOLE FILTER STATE LIVES IN THE URL — it is a GET form', () => {
  /*
   * Not a convenience. A GET form makes every filtered view shareable and
   * bookmarkable by construction, needs nothing added to script-src under
   * the nonce-CSP, and gets its keyboard and screen-reader behaviour from
   * the browser rather than from aria we remembered to write.
   */
  assert.match(panel, /<form class="ht-filters" method="get" action="\/products">/);
  assert.ok(!/addEventListener|onclick=/.test(panel), 'no script, so no script-src to widen');
});

test('A PRICE BOX NEVER APPEARS WITHOUT ITS CURRENCY', () => {
  /*
   * "25 – 80" is not a price. Where the catalogue holds one currency it is
   * a hidden input and a visible label; where it holds several it is a
   * select. There is no third branch in which the boxes stand alone.
   */
  assert.match(panel, /name="currency" value="\$\{escapeHtml\(window\.currency\)\}"/);
  assert.match(panel, /<select name="currency"/);
  assert.match(panel, /class="ht-funit"/, 'and the single-currency case still SHOWS the unit');
  assert.match(panel, /Item price, before shipping/, 'and says it is not a delivered cost');
});

test('THE CURRENCY IS NOT DEFAULTED WHEN THE URL OMITS IT', () => {
  assert.match(parser, /THE CURRENCY IS NOT DEFAULTED/);
  assert.match(
    parser,
    /currency === null \|\| currency\.trim\(\) === '' \? null : currency\.trim\(\)\.toUpperCase\(\)/,
    'an absent currency stays null, so read.ts declines to apply the bounds',
  );
});

test('A PRICE TYPED AS 25 MEANS 25 DOLLARS, and the rounding favours the visitor', () => {
  assert.match(parser, /const minor = value \* 100;/);
  assert.match(
    parser,
    /round === 'floor' \? Math\.floor\(minor\) : Math\.ceil\(minor\)/,
    'a floor rounds down and a ceiling rounds up, so a boundary product is not lost',
  );
  assert.match(parser, /major\('min', 'floor'\)/);
  assert.match(parser, /major\('max', 'ceil'\)/);
});

test('A DIMENSION WITH ONE ANSWER IS NOT DRAWN AS A CONTROL', () => {
  /*
   * On the live catalogue every one of the 217 products is in stock, so
   * three availability radios would be three controls that cannot change a
   * result — the decorative control this project already refused to ship
   * for the delivered-total sort. Withheld, not deleted: the count comes
   * from the catalogue, so a second state brings the control back with no
   * deploy.
   */
  for (const guard of [/facets\.brands\.length < 2/, /facets\.availability\.length < 2/]) {
    assert.match(panel, guard);
  }
  assert.match(panel, /facets\.drops === 0/, 'and no drop filter where nothing has dropped');
});

test('THERE IS EXACTLY ONE CATEGORY CONTROL ON THE PAGE', () => {
  /*
   * The band of category chips above the results already lists every
   * category with its count, so a Category group in the sidebar was the
   * same 25 names twice. The sidebar keeps only a hidden input, or applying
   * a brand would submit the form and drop the chosen category.
   */
  assert.ok(
    !/type="radio" name="category"/.test(panel),
    'the sidebar must not draw a second category control',
  );
  assert.match(panel, /<input type="hidden" name="category"/);
  assert.match(panel, /NOT A SECOND CATEGORY CONTROL/);
});

test('A CATEGORY CHIP KEEPS THE FILTERS ALREADY APPLIED', () => {
  /*
   * This is the capability the duplicate sidebar group existed for. With a
   * brand on, a chip adds a category to it instead of starting over.
   */
  const band = slice('const carry = filterCount(url) > 0;', 'const cards = renderCards(');
  assert.match(band, /target\.searchParams\.set\('category', slug\)/);
  assert.match(band, /target\.searchParams\.delete\('offset'\)/);
  assert.match(band, /target\.searchParams\.delete\('category'\)/, 'and All removes it');
});

test('WITH NO FILTER ON, THE CHIP BAND STILL LINKS TO THE CATEGORY HUBS', () => {
  /*
   * Those canonical hub links are how this site's category pages get
   * crawled, and /products with nothing applied is the copy of the band a
   * crawler sees. The filter-carrying form is only for pages that are
   * already noindex.
   */
  const band = slice('const carry = filterCount(url) > 0;', 'const cards = renderCards(');
  assert.match(band, /if \(carry\) \{/, 'the rewrite happens only when a filter is on');
  assert.match(band, /withPages\.has\(slug\)[\s\S]*?CATEGORY_PREFIX/, 'otherwise: the hub link');
  assert.match(band, /if \(!carry\) return '\/products';/);
});

test('PRODUCTS WITH NO BRAND DECISION ARE EXPLAINED, not silently unfindable', () => {
  assert.match(panel, /facets\.brandUndecided === 0/);
  assert.match(panel, /no brand recorded/);
  assert.match(panel, /found without this filter/, 'and the visitor is told where they are');
});

test('EVERY CHIP REMOVES THE FILTER IT NAMES, and clear-all keeps the search', () => {
  assert.match(chips, /withParam\(url, name, null\)/, 'a chip is a link that removes itself');
  assert.match(chips, /Clear all/);
  /*
   * THE LIST ITSELF IS PINNED, not a spelling of it.
   *
   * This looked for a literal `delete('q')` and missed the mutation that
   * added 'q' to the array the loop walks — the test passed while clear-all
   * threw the visitor's search away. Every place that clears filters is
   * checked here, and none of them may name `q`.
   */
  const clearLists = [...worker.matchAll(/for \(const name of \[([^\]]*)\]\)/g)].map((m) => m[1]);
  assert.ok(clearLists.length >= 2, 'both clear-all and the empty state clear filters');
  for (const list of clearLists) {
    assert.ok(
      !/'q'/.test(list),
      `clearing filters must not throw away the word the visitor typed: ${list}`,
    );
  }
  /*
   * Not every list is a clear-all: the price chip removes only its own three
   * parameters, which is right. The clear-all ones must read the shared
   * list, so a filter added to the panel is a filter clear-all clears.
   */
  assert.ok(
    clearLists.filter((list) => /FILTER_PARAMS/.test(list)).length >= 2,
    'clear-all and the empty state must both clear from FILTER_PARAMS',
  );
  assert.match(chips, /ht-sr/, 'and the × has a text label for a screen reader');
});

test('A PRICE CHIP NAMES ITS CURRENCY', () => {
  assert.match(chips, /chip NAMES THE CURRENCY/);
  assert.match(chips, /currency\.toUpperCase\(\)/);
});

test('EVERY FACETED URL IS noindex AND CANONICAL TO /products', () => {
  /*
   * Faceted navigation is the textbook way a catalogue burns its crawl
   * budget: six filters combine into an unbounded number of near-identical
   * pages. This read `has('q') || has('category')` while the panel offered
   * four more.
   */
  assert.match(meta, /FILTER_PARAMS\.some\(\(name\) => url\.searchParams\.has\(name\)\)/);
  assert.match(meta, /canonical: `\$\{ORIGIN\}\/products`/);
  assert.match(meta, /noindex: filtered \|\| empty/);
  // `filtered` is still the first term; `paged` and `empty` were added for
  // page two and for an out-of-range offset, which carry the same risk.
  assert.match(
    meta,
    /const structuredData =\s*\n?\s*filtered \|\| paged \|\| empty\s*\n?\s*\?\s*\[\]/,
    'and no ItemList on one',
  );
});

test('THE PANEL AND THE INDEXING DECISION READ THE SAME LIST OF FILTERS', () => {
  /*
   * A filter added to the panel but not to the noindex test would become a
   * crawlable duplicate page without anybody choosing that. One array.
   */
  const declared = worker.match(/const FILTER_PARAMS = \[([^\]]+)\]/)[1];
  for (const name of ['brand', 'category', 'min', 'max', 'currency', 'availability', 'drops']) {
    assert.ok(declared.includes(`'${name}'`), `${name} must be in FILTER_PARAMS`);
  }
  assert.match(worker, /FILTER_PARAMS\.filter\(/, 'the chip counter reads it');
  assert.match(worker, /\[\.\.\.FILTER_PARAMS, 'offset'\]/, 'and so does clear-all');
});

test('CHANGING A FILTER RETURNS TO PAGE ONE', () => {
  /*
   * Keeping ?offset=144 while narrowing to 3 results shows an empty page
   * for a filter that has plenty, which reads as "no results".
   */
  assert.match(worker, /next\.searchParams\.delete\('offset'\)/);
  assert.ok(
    !/name="offset"/.test(panel),
    'and the form must not carry the old page forward either',
  );
});

test('THE EMPTY STATE SAYS WHAT TO UNDO, and names the missing currency', () => {
  const empty = slice('function filteredEmptyState(', '/*\n * THE LINK OUT');
  assert.match(empty, /No product matches all of those filters/);
  assert.match(empty, /Clear the filters/, 'with a way back');
  assert.match(empty, /A price range needs a currency/, 'and the one failure that is not obvious');
  assert.match(empty, /role="status"/, 'announced, because the result changed without a reload');
});

test('THE VIEW SELECTOR NAMES BOTH COUNTS, because they count different things', () => {
  const start = worker.indexOf('const viewSelector =');
  const view = worker.slice(start, worker.indexOf('${viewSelector}', start));
  assert.match(view, /All products<\/span><b>\$\{summary\.products\}/);
  assert.match(view, /Product families<\/span><b>\$\{input\.familyCount\}/);
  assert.match(view, /href="\/families"/);
  assert.match(view, /aria-current="page"/);
});

test('THE RESULT COUNT SAYS WHAT IT IS OF, once a filter is on', () => {
  assert.match(
    worker,
    /filterCount\(url\) === 0 \? '' : ` of \$\{summary\.products\}`/,
    '"12 results" alone could be read as the whole catalogue',
  );
});

test("THE SIDEBAR IS AN ORNAMENT — its failure must not be the page's", () => {
  /*
   * Shape-agnostic on purpose. This first pinned the exact call text and
   * broke the moment the read was wrapped in a generation cache — while the
   * guarantee it is about was completely intact. The behavioural half lives
   * in product-filters-behaviour.test.mjs, which breaks the read for real.
   */
  assert.match(worker, /facets[\s\S]{0,160}?\.catch\(\s*\(\) => NO_FACETS\s*,?\s*\)/);
  /*
   * The trailing comma is optional for the same reason it already is on the
   * facets line above: adding the precomputed-read-model argument made
   * prettier break this call across lines, and a multi-line call gets a
   * trailing comma. The guarantee -- the families read cannot fail the page --
   * is untouched, and this test says in its own comment that it is meant to be
   * shape-agnostic.
   */
  assert.match(worker, /families[\s\S]{0,160}?\.catch\(\s*\(\) => \[\]\s*,?\s*\)/);
});

test('TEXT ON THE ACCENT BUTTON IS THE DARK INK, in both themes', () => {
  /*
   * MEASURED, NOT ASSUMED: the Show results button first took its text from
   * --accent-ink, which is a near-white mint in the dark theme, on an
   * --btn-primary-bg that is also light there. Contrast came out at 1.38
   * against a 4.5 requirement — the label was all but invisible, and only
   * in dark mode, which is exactly the kind of thing a light-only check
   * never sees.
   *
   * --btn-primary-bg is one colour the theme does NOT flip to a dark value,
   * so the ink on it is the literal #06281c everywhere, which is what the
   * search button and the offer CTA already do.
   */
  for (const rule of worker.match(/[^{};]*\{[^}]*var\(--btn-primary-bg\)[^}]*\}/g) ?? []) {
    assert.match(rule, /color:#06281c/, `accent button without the dark ink: ${rule.slice(0, 70)}`);
    assert.ok(
      !/color:var\(--accent-ink\)/.test(rule),
      'accent-ink is a light colour in the dark theme and must not sit on the accent',
    );
  }
});

test('THE DRAWER OPENS AND SHUTS WITHOUT SCRIPT, and keeps a 44px target', () => {
  /*
   * The one line of script on this panel sets a DEFAULT, it does not run the
   * drawer: <details> does that. With script off, the drawer is open, capped
   * and scrollable — usable, which is the point. What the script may not do
   * is disagree with the stylesheet about where the sidebar stops, or a
   * visitor gets a shut panel with its summary hidden and no way in.
   */
  const mobile = worker.match(/@media \(max-width:999px\)\{[\s\S]*?\n\}/)[0];
  assert.match(mobile, /\.ht-fdrawer>summary\{[^}]*min-height:44px/, 'WCAG 2.2 target size');
  assert.match(panel, /<details class="ht-fdrawer" open>/, 'open, so no-script desktop works');
  assert.match(panel, /<summary>/);
  assert.ok(
    !/addEventListener|onclick=/.test(panel),
    'the panel itself carries no handlers — the browser implements the opening',
  );

  const script = worker.match(/const DRAWER_DEFAULT =[\s\S]*?;\n/)[0];
  assert.match(script, /max-width:999px/, 'the script and the stylesheet must agree');
  assert.match(script, /d\.open=false/, 'and it only ever CLOSES, never opens');
  assert.match(worker, /<script nonce="\$\{nonce\}">\$\{DRAWER_DEFAULT\}<\/script>/, 'nonced');
  assert.ok(
    !/unsafe-inline|unsafe-eval/.test(worker),
    'script-src is not widened to carry this line',
  );
});

test('THE SIDEBAR WAITS FOR ROOM FOR TWO CARDS BESIDE IT', () => {
  /*
   * It first appeared at 761px, where the main column held exactly one card:
   * a tablet got filters and a single file of products. The band between
   * breakpoints is where this site has been caught before.
   */
  assert.match(worker, /@media \(min-width:1000px\)\{\n\.ht-withside\{grid-template-columns:252px/);

  /*
   * AND THE DRAWER'S BREAKPOINT IS NOT THE NAVIGATION'S.
   *
   * The drawer rules were first added to the existing 760px block, and
   * widening that block to 999px moved the mobile bottom navigation bar
   * with them — this site's navigation changed by accident, inside a change
   * about filtering. The nav keeps its own 760px block; the filter rules
   * get theirs.
   */
  const nav = worker.match(/@media \(max-width:760px\)\{[\s\S]*?\n\}/)[0];
  const drawer = worker.match(/@media \(max-width:999px\)\{[\s\S]*?\n\}/)[0];
  assert.match(nav, /\.ht-bottom\{/, 'the bottom bar still flips at 760px');
  assert.ok(!/\.ht-fdrawer/.test(nav), 'and the drawer is not in with it');
  assert.ok(!/\.ht-bottom\{/.test(drawer), 'nor the bar in with the drawer');
  assert.match(drawer, /\.ht-fdrawer>summary\{/);
});
