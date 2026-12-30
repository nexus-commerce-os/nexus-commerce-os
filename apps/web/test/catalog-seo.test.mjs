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
  /*
   * The condition widened when pagination joined it: page two carries the
   * same risk for a different reason — its ItemList would describe products
   * 49 to 60 under a canonical naming the page that shows 1 to 48 — and an
   * empty listing should describe nothing at all. `filtered` is still the
   * first term and still does this test's original job.
   */
  assert.match(
    meta,
    /const structuredData =\s*\n?\s*filtered \|\| paged \|\| empty\s*\n?\s*\?\s*\[\]/,
    'a filtered or searched view must emit no structured data',
  );
});

test('A CATEGORY IS SHOWN BY ITS NAME, NOT ITS URL SLUG', () => {
  /*
   * The detail page printed the slug: a visitor read "series-7" and
   * "ttshop-headphone" where the category hub, one click away, said
   * "Series 7" and "TTshop headphone". A slug is a URL component. It was
   * never meant to be read, and showing it is the detail page quietly
   * looking less finished than the hub it links to.
   */
  assert.match(
    source,
    /categories\.find\(\(entry\) => entry\.slug === shownCategory\)\?\.name \?\? shownCategory/,
    'the label must resolve the slug to the catalogue name, falling back only ' +
      'when the catalogue has no name for it',
  );
  const detail = between('const categoryLabel =', 'THE SEPARATOR BELONGS TO THE JOIN', source);
  assert.ok(
    !/escapeHtml\(shownCategory\)/.test(detail),
    'the slug must not be printed as the label text',
  );
});

test('AN ABSENT BRAND IS ABSENT, NOT A DASH', () => {
  /*
   * One card in five: 21 of a 100-product sample state no brand their own
   * title can be trusted for, and each printed "—". A column of em-dashes
   * reads as broken data. It is not broken data — it is the absence of a
   * claim we are not entitled to make, and that should not look like a
   * fault.
   */
  const meta = between('function cardMeta(', 'No decisions loaded', source);
  /* Prettier may break the chain across lines; the shape is what matters. */
  assert.match(
    meta,
    /\.filter\(\(part\) => part !== ''\)\s*\.join\(' · '\)/,
    'the parts must be filtered and joined once, not concatenated with a separator',
  );
  assert.ok(!/'—'/.test(meta), 'no dash placeholder may be reintroduced');
  assert.match(
    meta,
    /brand === null \? '' :/,
    'an unknown brand contributes nothing, not a glyph standing in for it',
  );
});

test('NO SURFACE LABELS THE MERCHANT COUNT "BRANDS"', () => {
  /*
   * summary.brands is COUNT(DISTINCT brand) over
   * catalog_published_product, and that column carries the SOURCE feed's
   * brand — which holds the affiliate ADVERTISER, "Soundcore" on all 251
   * offers. So the figure is the merchant count wearing the wrong name.
   *
   * The hero panel was corrected when it was built. The catalogue's own
   * stats strip was not, and printed "brands 1" directly above a grid of
   * Anker, soundcore, eufy and Nebula cards: a contradiction a visitor
   * can see without scrolling, on the one page whose argument is that we
   * do not state what we cannot defend.
   *
   * The field keeps its column's name. Every surface that shows it to a
   * person must not.
   */
  /* The label sits outside the <b>, so the span is not tag-free. */
  const shown =
    source.match(/<span>(?:(?!<\/span>).)*\$\{summary\.brands\}(?:(?!<\/span>).)*<\/span>/g) ?? [];
  assert.notEqual(shown.length, 0, 'the stats strip must still show the figure');
  for (const span of shown) {
    assert.ok(
      !/brands?\s*</i.test(span.replace('${summary.brands}', '')),
      `a surface labelled the merchant count as brands: ${span}`,
    );
    assert.match(span, /merchants?/, 'it must be labelled as merchants');
  }
});

test('A MERCHANT PRICE CLAIM IS NEVER STRUCK THROUGH OR SHOWN AS A SAVING', () => {
  /*
   * 155 of 212 live offers state a list price above what you pay. We
   * recorded the higher price ourselves on 110 and never saw it on 45.
   *
   * A strikethrough IS the claim, made in our voice and without a source.
   * So the merchant's figure appears only in a sentence that names whose
   * figure it is — and only the reduction WE recorded gets the accent
   * colour, because colour is emphasis and emphasis on someone else's
   * claim reads as agreement.
   */
  const basis = between('function basisLine(', 'How many related products', source);
  assert.match(basis, /we recorded/, 'our own observation is stated as ours');
  assert.match(basis, /the merchant states/, "and the merchant's as theirs");
  assert.match(basis, /we have not recorded that price being charged/);
  assert.ok(!/<s>|<del>|line-through/.test(basis), 'no strikethrough anywhere in the basis line');
  assert.ok(
    !/\bsave\b|\bsaving\b|\boff\b|%/i.test(basis),
    'and no saving, discount or percentage computed from a claim we did not verify',
  );
  assert.ok(
    !/ht-basis-ours/.test(basis.slice(basis.indexOf('the merchant states'))),
    'the accent class may not reach the merchant-claim branch',
  );
});

test('COUPON AND MEMBERSHIP CONDITIONS ARE STATED AS UNKNOWN ON THE PAGE', () => {
  /*
   * The feed carries price, salePrice, shippingPrice and availability —
   * no coupon field, no membership field, no promotion window. Printing
   * nothing lets a reader assume the price is unconditional, which is a
   * commercial claim we have no basis for.
   */
  assert.match(source, /escapeHtml\(CONDITIONS_UNKNOWN\)/, 'the sentence must reach the page');
});

test('THE OTHER-COLOUR LINKS CARRY NO PRICE AND NO AVAILABILITY', () => {
  /*
   * A price beside a colour name reads as the price FOR that colour. Each
   * colourway is a separate offer with its own price and its own stock, so
   * a figure borrowed from this page would be wrong on the next one.
   *
   * They are links for that reason, not cards.
   */
  const also = between('const alsoIn =', 'const offers =', source);
  assert.match(also, /The same product in another colour/);
  /*
   * The English words "price" and "availability" DO appear here, in the
   * sentence explaining why the links carry neither. What may not appear
   * is a rendered value: an expression that puts this page's figures next
   * to another colour's name.
   */
  assert.ok(
    !/money\(|ht-offer-price|deliveredTotal|sibling\.(price|availability|stock)/.test(also),
    'no price or stock VALUE is rendered beside a colour',
  );
  assert.match(also, /sold as its own item/, 'and the page says why');
  assert.match(
    also,
    /encodeURIComponent\(sibling\.slug\)/,
    'a slug reaches the page through encodeURIComponent, not raw',
  );
  assert.match(also, /escapeHtml\(sibling\.variant\)/, 'and the colour name is escaped');
});

test('NO SIBLINGS MEANS NO SECTION, NOT AN EMPTY ONE', () => {
  /*
   * 128 of the 212 live products state no colour at the end of their
   * title, so the rule declines to guess a family for them. An empty
   * "also available in" heading on two thirds of the catalogue would
   * read as "we could not find any", which is a different claim from
   * "this product has no other colour".
   */
  const also = between('const alsoIn =', 'const offers =', source);
  assert.match(also, /siblings\.length === 0\s*\n?\s*\?\s*''/, 'empty renders nothing at all');
});
