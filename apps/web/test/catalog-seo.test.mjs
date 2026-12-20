/*
 * HOW THE CATALOGUE DESCRIBES ITSELF TO MACHINES.
 *
 * Separate from catalog-worker.test.mjs because the questions are
 * different: that file asks whether a page is correct, this one asks
 * whether what a crawler is told about it matches what a visitor sees.
 * The two can drift apart silently, and only one of them is visible.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import { between } from './_slice.mjs';

const source = readFileSync(
  fileURLToPath(new URL('../worker/catalog.ts', import.meta.url)),
  'utf8',
);

test('ONE WORDMARK — the Worker and the Next pages name the same site', () => {
  /*
   * The Worker said "Honest Total"; every Next-rendered page, the OpenGraph
   * siteName, the applicationName and the WebSite JSON-LD said
   * "HonestTotal". So a visitor crossing from the home page to the
   * catalogue crossed a brand boundary as well as a rendering one, and a
   * search engine was handed two names for one domain.
   *
   * The domain settles which is the outlier, and this keeps them joined:
   * the two lineages render different pages of one site, and nothing else
   * in the build makes them agree about what it is called.
   */
  const layout = readFileSync(
    fileURLToPath(new URL('../src/app/layout.tsx', import.meta.url)),
    'utf8',
  );
  const declared = /siteName: '([^']+)'/.exec(layout);
  assert.notEqual(declared, null, 'the Next layout must declare a siteName');
  assert.match(
    source,
    new RegExp(`const SITE_NAME = '${declared[1]}';`),
    `the Worker must use the same wordmark the layout declares (${declared?.[1]})`,
  );
});

test('the catalogue front door describes itself in structured data', () => {
  /*
   * Product pages carried Product and BreadcrumbList, category pages
   * carried BreadcrumbList, and /products — the page the sitemap gives
   * priority 1, and the only route that reaches every other one — emitted
   * nothing at all.
   *
   * The ItemList carries URLs, not copies of each row's data. A copy is a
   * second place for a price to be wrong, and the page it points at
   * already states the price with its verification time beside it.
   */
  const meta = between('function listMeta(', 'A product page, described by', source);
  assert.match(meta, /'@type': 'ItemList'/, '/products must publish an ItemList');
  assert.match(meta, /'@type': 'BreadcrumbList'/, 'and a breadcrumb');
  assert.match(
    meta,
    /url: `\$\{ORIGIN\}\/products\/\$\{item\.slug\}`/,
    'listing entries must be URLs, not inlined product data',
  );
  /*
   * Sliced to the ItemList itself, NOT to the end of listMeta: the
   * description sentence after it contains the word "price" legitimately,
   * and a ban that matches its own page's prose is a guard that will be
   * deleted by the next person who trips it.
   */
  const list = between("'@type': 'ItemList'", 'return {', meta);
  assert.ok(
    !/price|offer|availability/i.test(list),
    'the ItemList must carry no price, offer or availability — each would be ' +
      'a second place for a fact to be wrong, and the page it links to ' +
      'already states all three with the time they were read',
  );
});

test('A FILTERED VIEW PUBLISHES NO ITEMLIST', () => {
  /*
   * It is already noindex. Structured data describing a search result as
   * though it were a catalogue section is the kind that earns a manual
   * action, and noindex is not a reason to stop being careful.
   */
  const meta = between('function listMeta(', 'A product page, described by', source);
  assert.match(
    meta,
    /const structuredData = filtered\s*\?\s*\[\]/,
    'a filtered or searched view must emit no structured data',
  );
});
