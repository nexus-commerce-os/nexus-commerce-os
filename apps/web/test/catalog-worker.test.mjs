/**
 * THE THREE STATES OF THE CATALOGUE ROUTES, AND WHAT EACH ONE SERVES.
 *
 * These routes run in FRONT of the asset service, which makes them capable of
 * a specific and serious mistake: shadowing a page that works. honesttotal.com
 * already serves a catalogue at /products — the specification-only records
 * that survived the source-terms audit, exported at build time — and the first
 * version of this code replaced those two genuine records with "no products
 * are published yet", because the production database has nothing published
 * in it. Both pages return 200. Only one of them is true.
 *
 * So what is asserted here is not "the page loaded" but WHICH page, for each
 * state the database can be in:
 *
 *   1. unreadable, exported page present    → step aside, and 503 on the API;
 *   2. unreadable, nothing exported         → a LOUD 503, never "nothing yet";
 *   3. migrated and empty, page present     → step aside;
 *   4. migrated and empty, nothing exported → the honest empty state, at 200;
 *   5. no binding at all, nothing exported  → a loud 503.
 *
 * 2 and 4 are the pair worth protecting: a database that has lost its schema
 * and a database with nothing published must not render the same.
 *
 * The POPULATED state is here too, and it is not mocked: the feed is imported
 * and published by the real pipeline into the same SQLite, because the claim
 * being made about this deployment — that an authorised merchant's products
 * reach honesttotal.com with no rebuild and no redeploy — rests entirely on
 * this Worker preferring the database the moment a generation goes live.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogUrl = pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'catalog.js'));
const { handleCatalogApi, handleCatalogPage, handleOutboundClick } = await import(catalogUrl.href);

/*
 * The real pipeline, imported from the compiled catalogue rather than
 * reimplemented. `scripts/build-catalog.mjs` has already run by the time the
 * suite starts — it is the first thing `pnpm test` does in this package.
 */
const catalogDist = pathToFileURL(resolve(packageRoot, '../../services/catalog/dist/index.js'));
const { D1OfferStore, importFeedArchive, publishCatalogue } = await import(catalogDist.href);
const feedFixtures = pathToFileURL(
  resolve(packageRoot, '../../services/catalog/test/fixtures/synthetic-feed.mjs'),
);
const { buildFeed, gtin12, product, zipOf } = await import(feedFixtures.href);
const sqliteHelper = pathToFileURL(
  resolve(packageRoot, '../../services/catalog/test/helpers/sqlite-d1.mjs'),
);
const { createSqliteD1, d1Schema } = await import(sqliteHelper.href);

/*
 * A migrated, EMPTY database — the shape production is in today.
 *
 * `createSqliteD1` is the SAME harness services/catalog runs its contract
 * suite on: node:sqlite behind the real `D1Like` surface, including `batch()`
 * and `exec()`. A second hand-written fake of `prepare().bind().all()` lived
 * here for one commit and was already wrong — it had no `batch`, so the
 * importer threw the moment this file tried to publish anything. The code
 * under test is the real `PublicCatalogue`; the one thing that must not be
 * mocked is the query.
 */
const SCHEMA = await d1Schema();
const migratedEmptyD1 = () => createSqliteD1(SCHEMA);

/** A database that cannot be read at all — the state `wrangler dev --local` is in. */
function brokenD1(message = 'D1_ERROR: no such table: catalog_publication_pointer') {
  const reject = async () => {
    throw new Error(message);
  };
  const statement = { bind: () => statement, all: reject, first: reject, run: reject };
  return { prepare: () => statement };
}

/** An asset service that either has the page or does not. */
function assets(present, body = '<article data-product-slug="sennheiser-hd-600">real</article>') {
  let calls = 0;
  return {
    calls: () => calls,
    binding: {
      fetch: async () => {
        calls += 1;
        return present
          ? new Response(body, { status: 200, headers: { 'content-type': 'text/html' } })
          : new Response('not found', { status: 404 });
      },
    },
  };
}

const get = (path = '/products') => new Request(`https://honesttotal.com${path}`);
const text = async (response) => (await response.text()).toLowerCase();

/* ──────────────────── 1 and 2: the database is unreadable ──────────────────── */

test('AN UNREADABLE DATABASE SAYS SO — it does not serve the exported catalogue', async () => {
  /*
   * THIS TEST USED TO REQUIRE THE OPPOSITE, and it was not wrong to.
   *
   * The original rule was that keeping a page up beats showing an error:
   * the exported page holds two genuine records that survived the
   * source-terms audit, so a visitor saw a real catalogue while the database
   * was down, and `/api/catalog/*` answered 503 so the failure was never
   * silent to a machine.
   *
   * What that missed is that it was silent to a PERSON. On 2026-12-28 D1
   * refused reads for hours and this path served "Catalog · 2 products" with
   * a 200 while 226 products were live and merely unreadable. Every other
   * route answered 503. A shop that misrepresents its own size is a worse
   * outcome than one that admits it is broken, and a 200 is what gets
   * believed and indexed.
   *
   * Changed on the owner's instruction after that incident: "During D1
   * exhaustion, return an honest temporary-unavailability response where
   * live data cannot be retrieved."
   *
   * The GENUINELY-EMPTY case is not this case and still falls through — see
   * the test below it.
   */
  const exported = assets(true);
  const response = await handleCatalogPage(
    get(),
    { CATALOG: brokenD1(), ASSETS: exported.binding },
    'nonce',
  );
  assert.notEqual(response, null, 'a failed read must not be answered with the exported page');
  assert.equal(response.status, 503, 'a failed read must say so');
  const body = await text(response);
  assert.match(body, /temporarily unavailable/i, 'and must say what is wrong');
});

test('but the API says 503, so the failure is never silent', async () => {
  const response = await handleCatalogApi(get('/api/catalog/products'), {
    CATALOG: brokenD1(),
    ASSETS: assets(true).binding,
  });
  assert.equal(response.status, 503, 'a machine consumer must be told the read failed');
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
  const body = await response.json();
  assert.equal(body.items, undefined, 'and must not be handed an empty list');
});

test('WITH NOTHING EXPORTED, AN UNREADABLE DATABASE IS A LOUD 503', async () => {
  const response = await handleCatalogPage(
    get(),
    { CATALOG: brokenD1(), ASSETS: assets(false).binding },
    'nonce',
  );
  assert.equal(response.status, 503);
  const body = await text(response);
  assert.match(body, /could not be read/, 'it must say the read failed');
  assert.doesNotMatch(
    body,
    /no products are published yet/,
    'a broken database must never render as an empty shop',
  );
});

/* ───────────────── 3 and 4: migrated, with nothing published ───────────────── */

test('a migrated, empty database also steps aside for the exported catalogue', async () => {
  const exported = assets(true);
  const response = await handleCatalogPage(
    get(),
    { CATALOG: migratedEmptyD1(), ASSETS: exported.binding },
    'nonce',
  );
  assert.equal(response, null);
  assert.ok(exported.calls() > 0);
});

test('AND WITH NOTHING EXPORTED IT SAYS SO, at 200, inventing no product', async () => {
  const response = await handleCatalogPage(
    get(),
    { CATALOG: migratedEmptyD1(), ASSETS: assets(false).binding },
    'nonce',
  );
  assert.equal(response.status, 200, 'an empty catalogue is not an error');
  const body = await text(response);
  assert.match(body, /no products are published yet/);
  assert.doesNotMatch(body, /could not be read/, 'empty and broken must not render the same');
  for (const forbidden of ['coming soon', 'placeholder', 'sample product', 'lorem ipsum']) {
    assert.doesNotMatch(body, new RegExp(forbidden), `must not contain "${forbidden}"`);
  }
  assert.doesNotMatch(body, /[$£€]\s?\d/, 'a currency amount on a page with no products');
});

/* ──────────────────────── 5: the binding is missing ──────────────────────── */

test('a deploy with no binding falls through, or fails loudly with nothing to fall to', async () => {
  const withPage = await handleCatalogPage(get(), { ASSETS: assets(true).binding }, 'nonce');
  assert.equal(withPage, null, 'the exported catalogue still works without a database');

  const without = await handleCatalogPage(get(), { ASSETS: assets(false).binding }, 'nonce');
  assert.equal(without.status, 503);
  assert.match(await text(without), /not connected/);
});

/* ───────────────────────────── the boundaries ───────────────────────────── */

test('a path that is not ours is not touched, and the asset service is not probed', async () => {
  /*
   * `/` USED TO BE ON THIS LIST, and is not any more: the home page is
   * rendered here now, from the database, because a build-time file could
   * neither carry the catalogue's navigation nor state its counts. The
   * remaining paths are the ones that genuinely belong to the exported site,
   * and the point of the test is unchanged — the Worker must not reach for
   * the asset service to decide about a path it was never going to answer.
   */
  const probe = assets(true);
  for (const path of ['/how-we-rank', '/api/waitlist', '/products-and-more']) {
    const response = await handleCatalogPage(
      get(path),
      { CATALOG: brokenD1(), ASSETS: probe.binding },
      'nonce',
    );
    assert.equal(response, null, `${path} must fall through untouched`);
  }
  assert.equal(probe.calls(), 0, 'no asset probe should have been made for these paths');
});

test('A BROKEN DATABASE REPORTS THE FAILURE ON THE HOME PAGE TOO', async () => {
  /*
   * The home page reads the database, so it inherits the listing's rule: a
   * read that failed is not a catalogue with nothing in it — and since the
   * 2026-12-28 incident it is not the exported page either. It reports the
   * failure, like every other route always did.
   */
  const probe = assets(true);
  const response = await handleCatalogPage(
    get('/'),
    { CATALOG: brokenD1(), ASSETS: probe.binding },
    'nonce',
  );
  assert.notEqual(response, null, 'a failed read must not be answered with the exported page');
  assert.equal(
    response.status,
    503,
    'the home page must report the failure like every other route',
  );
  const body = await text(response);
  assert.match(body, /temporarily unavailable/i, 'and must say what is wrong');
});

test('WITH NO EXPORTED PAGE, A BROKEN DATABASE IS 503 — never a home page with no products', async () => {
  const response = await handleCatalogPage(
    get('/'),
    { CATALOG: brokenD1(), ASSETS: assets(false).binding },
    'nonce',
  );
  assert.equal(response.status, 503);
  const body = await text(response);
  assert.doesNotMatch(body, /\b0 products\b/, 'a failed read must never be reported as zero');
});

test('AN UNKNOWN SLUG IS 404 AND NEVER ANOTHER PRODUCT', async () => {
  const response = await handleCatalogPage(
    get('/products/no-such-product'),
    { CATALOG: migratedEmptyD1(), ASSETS: assets(false).binding },
    'nonce',
  );
  assert.equal(response.status, 404);
  const body = await text(response);
  assert.match(body, /not published/);
  assert.doesNotMatch(body, /data-product-slug/, 'no product markup on a 404');
});

/* ────────────── the populated state: a generation is live in D1 ────────────── */

const STAMP = '2026-11-26T11:31:41.000Z';

/** One synthetic feed row, shared by the publish and the retire. */
const feedRow = (i) =>
  product({
    id: `NW-${i}`,
    title: `Northwind Item ${i}`,
    price: '19.99 USD',
    salePrice: '',
    gtin: gtin12(String(10000000000 + i)),
    mpn: `NW-MPN-${i}`,
    lastUpdated: STAMP,
    productType: 'Home > Drinkware',
  });

/**
 * A database with a real published generation in it.
 *
 * Built by running the actual import and the actual publisher — not by
 * INSERTing rows that look like their output. The interval filter, the
 * pointer and the eligibility decision are the things being relied on, and a
 * hand-written fixture would be free to disagree with all three.
 *
 * The merchant is `approved` because that is the gate: with anything else the
 * publisher records `merchant_not_approved` and publishes nothing, which is a
 * different test (and one services/catalog already has).
 */
async function publishedD1(count = 3) {
  const db = migratedEmptyD1();
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,'test','approved')",
    )
    .bind('northwind', 'Northwind Trading')
    .run();

  const rows = Array.from({ length: count }, (_, i) => feedRow(i + 1));

  const imported = await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date(STAMP),
  });
  assert.equal(imported.applied, true, `the import did not apply: ${JSON.stringify(imported.run)}`);

  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.ran, true, `the publication did not run: ${JSON.stringify(published)}`);
  assert.equal(published.counts.products, count);
  return db;
}

test('A LIVE GENERATION TAKES THE PAGE OVER — no rebuild, no redeploy', async () => {
  const db = await publishedD1();
  const exported = assets(true);

  const response = await handleCatalogPage(get(), { CATALOG: db, ASSETS: exported.binding }, 'n');
  assert.notEqual(response, null, 'with products published, this Worker must answer');
  assert.equal(response.status, 200);
  assert.equal(
    exported.calls(),
    0,
    'and must not even ask the asset service — the database is the catalogue now',
  );

  const body = await response.text();
  assert.match(body, /Northwind Item 1/, 'the published product must be on the page');
  assert.match(body, /Northwind Item 3/);
  assert.doesNotMatch(body, /no products are published yet/i);
});

test('and the API serves the same generation, with search that narrows', async () => {
  const db = await publishedD1();
  const env = { CATALOG: db, ASSETS: assets(true).binding };

  const summary = await (await handleCatalogApi(get('/api/catalog/summary'), env)).json();
  assert.equal(summary.products, 3);
  assert.equal(typeof summary.generation, 'number', 'a live generation must be reported');

  const all = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  assert.equal(all.total, 3);

  // Two terms that are not adjacent in the stored text: the case that
  // returned nothing before search was split per term.
  const narrowed = await (
    await handleCatalogApi(get('/api/catalog/products?q=northwind%20item%202'), env)
  ).json();
  assert.equal(narrowed.total, 1, 'a reasonable multi-word query must find the product');
  assert.match(narrowed.items[0].title, /Northwind Item 2/);

  const nothing = await (
    await handleCatalogApi(get('/api/catalog/products?q=zzzzznothing'), env)
  ).json();
  assert.equal(nothing.total, 0, 'and a nonsense query must return nothing, not everything');
});

/** Every card's price block, in document order. */
const priceBlocks = (body) =>
  [...body.matchAll(/<div class="ht-price">([\s\S]*?)<\/div>/g)].map((match) => match[1]);

test('A CARD SHOWS THE PRICE THE MERCHANT PUBLISHED, AND STILL MARKS SHIPPING UNKNOWN', async () => {
  /*
   * MEASURED ON PRODUCTION, 11 Dec 2026: all 48 cards on /products and all 14
   * on /products/category/accessories rendered
   *
   *     <div class="ht-price"><span class="ht-unknown">Shipping not stated</span></div>
   *
   * and no figure — while the same product's page stated "Soundcore lists it
   * at USD 109.99", and the listing's own lede promised "every price here is
   * one a merchant has published". The listing was the only surface that kept
   * neither half of that promise.
   *
   * The cause was not the renderer being shy: `fromPrice` is the cheapest
   * VERIFIED DELIVERED cost, which is null for every product on the live site
   * because no authorised feed states shipping yet, and the list query asked
   * for nothing else. There was no published item price in scope to show.
   *
   * Both halves are asserted together on purpose. A card that shows the price
   * and drops "Shipping not stated" would be the lie this site exists to
   * refuse; a card that keeps the note and shows no price was the one it was
   * actually telling.
   */
  const db = await publishedD1(3);
  const env = { CATALOG: db, ASSETS: assets(false).binding };
  const body = await (await handleCatalogPage(get(), env, 'n')).text();

  const blocks = priceBlocks(body);
  assert.equal(blocks.length, 3, 'every card still has exactly one price block');

  for (const block of blocks) {
    assert.match(block, /USD&nbsp;19\.99/, "the merchant's own published price is ON the card");
    assert.match(block, /item price/, 'said to be an item price, never left to read as a total');
    assert.match(
      block,
      /<span class="ht-unknown">Shipping not stated<\/span>/,
      'and the unknown shipping is still stated, in the same breath',
    );
    assert.doesNotMatch(
      block,
      /delivered total|free/i,
      'no delivered total is claimed or implied where shipping is unknown',
    );
  }

  /*
   * THE CARD AND THE PAGE IT LINKS TO MUST AGREE. This is why the figure is
   * read from the live offers rather than denormalised into the published
   * row: a snapshot would have been free to drift from the price the product
   * page quotes, and two of our own pages disagreeing about a price is worse
   * than one of them being quiet.
   */
  const slug = /href="\/products\/([a-z0-9-]+)"/.exec(body)[1];
  const detail = await (await handleCatalogPage(get(`/products/${slug}`), env, 'n')).text();
  assert.match(detail, /USD&nbsp;19\.99/, 'the detail page quotes the same figure');

  /*
   * And the category pages, which share `renderCards`. These were measured
   * broken too, and a second renderer is how they would come apart again.
   */
  const category = await handleCatalogPage(get('/products/category/home/drinkware'), env, 'n');
  assert.equal(category.status, 200);
  const categoryBlocks = priceBlocks(await category.text());
  assert.equal(categoryBlocks.length, 3);
  for (const block of categoryBlocks) {
    assert.match(block, /USD&nbsp;19\.99/, 'the category card carries the price as well');
    assert.match(block, /Shipping not stated/, 'and the same honest note about shipping');
  }
});

test('and where a delivered total IS verified, the card says THAT, with no unknown note', async () => {
  const db = await publishedD1(1);
  /*
   * Set directly, as services/catalog does for the same branch: no authorised
   * feed states shipping yet, so the publisher cannot produce this state from
   * a fixture — but the renderer must be ready for the day one does, and must
   * not then bury the all-in figure under an item price.
   */
  await db
    .prepare(
      `UPDATE catalog_published_product SET from_price_minor = 2450, from_currency = 'USD'
        WHERE last_generation IS NULL`,
    )
    .run();

  const body = await (
    await handleCatalogPage(get(), { CATALOG: db, ASSETS: assets(false).binding }, 'n')
  ).text();
  const [block] = priceBlocks(body);

  assert.match(block, /USD&nbsp;24\.50/, 'the verified delivered cost leads');
  assert.match(block, /delivered total/, 'and is named as the all-in figure it is');
  assert.doesNotMatch(block, /Shipping not stated/, 'nothing about shipping is unknown here');
  assert.doesNotMatch(block, /item price/, 'and the item price does not compete with it');
});

test('A PUBLISHED PRODUCT HAS A DETAIL PAGE, and an unpublished slug still does not', async () => {
  const db = await publishedD1();
  const env = { CATALOG: db, ASSETS: assets(false).binding };

  const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  const slug = listed.items[0].slug;

  const detail = await handleCatalogPage(get(`/products/${slug}`), env, 'n');
  assert.equal(detail.status, 200);
  assert.match(await detail.text(), /Northwind Item/);

  const missing = await handleCatalogPage(get('/products/not-in-this-generation'), env, 'n');
  assert.equal(missing.status, 404, 'a live generation makes "not published" a fact, so 404');
});

test('A LIVE GENERATION MUST NOT 404 THE EXPORTED DETAIL PAGES', async () => {
  /*
   * THE EXPORT NO LONGER CONTAINS ANY DETAIL PAGE, and this test is still
   * about the Worker rather than about the export.
   *
   * It was written when honesttotal.com served two exported detail pages —
   * /products/sennheiser-hd-600 and /products/das-keyboard-4-professional,
   * the specification-only records that passed the source-terms audit. An
   * unrelated merchant's first generation going live started answering 404
   * for both, because the fallback asked only whether anything was published
   * at all. Those two pages have since been withdrawn: a specification sheet
   * with no price and nothing to buy stopped being honest the moment it stood
   * beside a real merchant catalogue.
   *
   * The RULE it pins is not about those two slugs. It is that a slug this
   * pipeline has never published is not thereby proven absent — the Worker
   * must step aside and let the asset handler answer, whatever the export
   * happens to hold. Today the asset handler will 404, which is correct and
   * is asserted by the build gate rather than here. If the Worker ever
   * decides for itself that an unknown slug cannot exist, every future
   * exported page breaks at once and this test is what says so.
   */
  const db = await publishedD1();
  const exported = assets(true);

  const response = await handleCatalogPage(
    get('/products/sennheiser-hd-600'),
    { CATALOG: db, ASSETS: exported.binding },
    'n',
  );
  assert.equal(response, null, 'a slug this pipeline has never published may still be exported');
  assert.ok(exported.calls() > 0);
});

test('BUT A WITHHELD RECORD DOES NOT COME BACK AS AN EXPORTED PAGE', async () => {
  /*
   * The case the check exists to refuse, built the way it really happens: a
   * product the feed stops listing is retired, its published row's interval
   * closes, and the next generation does not contain it. Serving its old
   * exported page then would publish exactly what the eligibility rules
   * withheld.
   */
  /*
   * TWENTY, not three. A publication that would retire a third of the
   * catalogue is refused by the cliff guard and the pointer does not move —
   * which is the guard working, and makes three products the wrong fixture
   * for testing an ordinary retirement.
   */
  const db = await publishedD1(20);
  const store = new D1OfferStore(db);

  const remaining = Array.from({ length: 19 }, (_, i) => feedRow(i + 1));
  const second = await importFeedArchive(zipOf(buildFeed(remaining)), store, {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date('2026-11-26T13:00:00.000Z'),
  });
  assert.equal(
    second.applied,
    true,
    `the second import did not apply: ${JSON.stringify(second.run)}`,
  );
  assert.equal(second.reconciliation.removed.length, 1, 'one product left the feed');

  const republished = await publishCatalogue(db, { now: new Date('2026-11-26T14:00:00.000Z') });
  assert.equal(republished.ran, true);
  // The product record survives; what it loses is its active offer, so it is
  // withheld rather than deleted. Eligibility is the figure that moves.
  assert.equal(republished.counts.eligible, 19, 'the retired product is no longer eligible');

  const closed = await db
    .prepare(
      'SELECT slug FROM catalog_published_product WHERE last_generation IS NOT NULL ORDER BY slug LIMIT 1',
    )
    .first();
  assert.ok(closed, 'a row should have been closed');

  const exported = assets(true);
  const response = await handleCatalogPage(
    get(`/products/${closed.slug}`),
    { CATALOG: db, ASSETS: exported.binding },
    'n',
  );
  assert.equal(response.status, 404, 'withheld means withheld');
  assert.equal(exported.calls(), 0, 'and the asset service is not even asked');
});

/* ───────────── the first link on this site that earns money ───────────── */

/** Publishes one product whose offer carries the url given. */
async function publishedWithLink(productUrl, merchantOver = {}) {
  const db = createSqliteD1(SCHEMA);
  const columns = Object.keys(merchantOver);
  await db
    .prepare(
      `INSERT INTO catalog_merchant (id, name, network, relationship${columns.map((c) => `, ${c}`).join('')})
       VALUES (?,?,'test','approved'${columns.map(() => ', ?').join('')})`,
    )
    .bind('northwind', 'Northwind Trading', ...columns.map((c) => merchantOver[c]))
    .run();

  const row = feedRow(1);
  row.link = productUrl;
  const imported = await importFeedArchive(zipOf(buildFeed([row])), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date(STAMP),
  });
  assert.equal(imported.applied, true, JSON.stringify(imported.run));
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.ran, true, JSON.stringify(published));
  return db;
}

test('THE LINK GOES TO THE PRODUCT, not to the merchant front page', async () => {
  /*
   * `affiliate_url` and `destination_url` are one url for a whole programme.
   * Preferring them sent all 218 Soundcore products to soundcore.com's front
   * page — not where somebody who clicked a named product expects to land,
   * and not a click that would be credited.
   */
  // A tracking-SHAPED url on an invalid host, never a real CJ one:
  // `verify-merchants.mjs` scans the source for CJ's tracking domains so
  // nobody can invent a link the network never issued, and it caught the
  // first version of this fixture. That is the guard working.
  const tracked =
    'https://track.example.invalid/click-9999999-00000000?url=https%3A%2F%2Fex.invalid%2Fq30';
  const db = await publishedWithLink(tracked, { destination_url: 'https://merchant.invalid/' });
  const env = { CATALOG: db, ASSETS: assets(false).binding };

  const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  const detail = await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n');
  const body = await detail.text();

  /*
   * DEFAULT OFF: the href is the merchant's own per-product tracking link,
   * exactly as it was before the counter existed. This is the path that runs
   * in production through the recovery window, so it is asserted first.
   */
  assert.match(
    body,
    /track\.example\.invalid\/click-9999999/,
    'with the redirect off, the per-product tracking link must be the href',
  );
  assert.doesNotMatch(body, /href="\/go\//, 'nothing should route through /go/ when it is off');

  /*
   * FLAG ON: THE PROPERTY IS CHECKED WHERE IT THEN LIVES.
   *
   * The thing this test has always protected is that a reader who clicks a
   * named product ARRIVES at that product's own tracking link, not at the
   * programme's front page. That is still exactly what is asserted; only the
   * hop in between is new, so the assertion follows the hop rather than being
   * relaxed to fit it. Weakening it to "the href contains /go/" would have
   * left the front-page regression completely unguarded while still passing.
   */
  const onEnv = { ...env, OUTBOUND_REDIRECT: '1' };
  const onBody = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), onEnv, 'n')
  ).text();
  const href = /href="(\/go\/[^"]+)"/.exec(onBody);
  assert.ok(href, 'with the redirect on, the offer must route through /go/');

  const hop = await handleOutboundClick(get(href[1]), onEnv);
  assert.equal(hop.status, 302, 'the hop must redirect rather than render');
  assert.match(
    hop.headers.get('location') ?? '',
    /track\.example\.invalid\/click-9999999/,
    'the per-product tracking link must be where the click lands',
  );
  assert.doesNotMatch(
    hop.headers.get('location') ?? '',
    /^https:\/\/merchant\.invalid/,
    'not the programme-wide url',
  );
  assert.doesNotMatch(body, /href="https:\/\/merchant\.invalid/, 'nor in the page');
});

test('and it carries rel="sponsored nofollow noopener", with the disclosure beside it', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  const env = { CATALOG: db, ASSETS: assets(false).binding };
  const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();

  assert.match(body, /rel="sponsored nofollow noopener"/, 'a paid link says so to crawlers');
  assert.match(body, /target="_blank"/);
  assert.match(body, /How we are paid/, 'and says so to the reader, next to the link');
  assert.match(body, /at no extra cost to you/);
  assert.match(
    body.replace(/\s+/g, ' '),
    /does not change what is listed or in what order/,
    'the ranking claim the site rests on must survive its first paid link',
  );
});

test('A FEED CANNOT PUT A SCRIPT URL IN AN HREF', async () => {
  /*
   * Two defences, and the test asserts whichever one fires.
   *
   * The pipeline refuses a row whose LINK is not a usable https url long
   * before rendering — measured here: a `javascript:` link produces no
   * published product at all. The renderer still checks, because a guard
   * that only exists upstream is a guard one refactor away from not
   * existing, and `javascript:` in an href would be the feed scripting our
   * page.
   */
  for (const hostile of [
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'http://insecure.invalid/q30',
  ]) {
    const db = await publishedWithLink(hostile);
    const env = { CATALOG: db, ASSETS: assets(false).binding };
    const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();

    if (listed.items.length === 0) continue; // refused upstream, which is better

    const body = await (
      await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
    ).text();
    assert.doesNotMatch(body, /href="javascript:/i, hostile);
    assert.doesNotMatch(body, /href="data:/i, hostile);
    assert.doesNotMatch(body, /href="http:\/\//i, hostile);
    assert.match(body, /no link/, `${hostile} must render as plain text, not as a link`);
  }
});

test('AND THE PIPELINE REFUSES ONE BEFORE IT EVER REACHES A PAGE', async () => {
  // Stated separately so the upstream refusal cannot quietly disappear
  // behind the renderer's check.
  const db = await publishedWithLink('javascript:alert(1)');
  const listed = await (
    await handleCatalogApi(get('/api/catalog/products'), {
      CATALOG: db,
      ASSETS: assets(false).binding,
    })
  ).json();
  assert.equal(listed.total, 0, 'a row with a script url must never become a published product');
});

/* ─────────── what each page says about itself, and what it never says ─────────── */

/** The one product page, parsed enough to assert on. */
async function detailHead(db) {
  const env = { CATALOG: db, ASSETS: assets(false).binding };
  const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();
  const pick = (re) => {
    const m = re.exec(body);
    return m === null ? null : m[1];
  };
  return {
    body,
    title: pick(/<title>([^<]*)<\/title>/),
    description: pick(/<meta name="description" content="([^"]*)"/),
    canonical: pick(/<link rel="canonical" href="([^"]*)"/),
    ogTitle: pick(/<meta property="og:title" content="([^"]*)"/),
    robots: pick(/<meta name="robots" content="([^"]*)"/),
    ld: [...body.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].map((m) =>
      JSON.parse(m[1]),
    ),
    slug: listed.items[0].slug,
  };
}

test('A PRODUCT PAGE IS NOT 218 COPIES OF THE SAME PAGE', async () => {
  /*
   * Every catalogue page shipped as `<title>Products — HonestTotal</title>`
   * with one shared description, no canonical and no structured data: 218
   * pages that, to a search engine, were one page repeated.
   */
  const head = await detailHead(await publishedD1(3));

  assert.match(head.title, /Northwind Item/, 'the product names itself');
  assert.doesNotMatch(head.title, /^Products —/);
  assert.match(head.title, /HonestTotal$/, 'and still says whose site it is');
  assert.equal(head.canonical, `https://honesttotal.com/products/${head.slug}`);
  assert.equal(head.ogTitle, head.title, 'Open Graph agrees with the title');
  assert.equal(head.robots, null, 'a product page is indexable');
});

test('the description states the real price, and the real absence of shipping', async () => {
  const head = await detailHead(await publishedD1(1));
  assert.match(head.description, /USD 19\.99/, "the merchant's own price");
  assert.match(head.description, /has not stated shipping/, 'and the truth about the rest');
  assert.ok(head.description.length <= 160, `${head.description.length} chars is too long`);
});

test('STRUCTURED DATA CARRIES NO REVIEW, NO RATING AND NO SHIPPING', async () => {
  /*
   * The three fields that would win a richer result and would all be
   * invented. An omitted `shippingDetails` means unknown; a zero would mean
   * free, and keeping those apart is the whole point of this site.
   */
  const head = await detailHead(await publishedD1(2));
  const product = head.ld.find((block) => block['@type'] === 'Product');
  assert.ok(product, 'a Product block is present');

  for (const invented of ['aggregateRating', 'review', 'reviews', 'shippingDetails']) {
    assert.equal(product[invented], undefined, `${invented} must never be published`);
  }
  assert.doesNotMatch(head.body, /aggregateRating|ratingValue|reviewCount/i);

  assert.equal(product.name, 'Northwind Item 1');

  /*
   * NO BRAND IS PUBLISHED HERE, AND THAT IS THE FIX.
   *
   * This fixture's merchant is "Northwind Trading" and its products are
   * "Northwind Item N" — a merchant name on a product whose own title does
   * not carry it. That is precisely the shape that broke production: the CJ
   * feed put the ADVERTISER "Soundcore" in the brand column of all 215
   * products, so an Anker SOLIX power station was published to Google as a
   * Soundcore one. 98 of 215 were wrong.
   *
   * The brand now comes from the product's own name against a closed list,
   * so a title that names no brand yields no brand claim at all. The
   * assertion is the absence: `brand` must be missing, not empty, not the
   * merchant's name.
   */
  assert.equal(
    product.brand,
    undefined,
    'a brand the title does not carry must not be published from the merchant field',
  );
  /*
   * The merchant may still appear as the SELLER — it is the seller, and that
   * is a true claim. What it may not be is the brand. The two were the same
   * string on production and only one of them was correct.
   */
  assert.equal(product.offers[0].seller.name, 'Northwind Trading', 'the seller is still named');
  assert.ok(
    !('brand' in product),
    'but the brand key must be absent entirely, not present and empty',
  );
  assert.match(product.gtin, /^\d{8,14}$/, 'the GTIN the importer verified');

  const offer = product.offers[0];
  assert.equal(offer['@type'], 'Offer');
  assert.equal(offer.price, '19.99', 'minor units rendered exactly, not floated');
  assert.equal(offer.priceCurrency, 'USD');
  assert.equal(offer.availability, 'https://schema.org/InStock');
  assert.equal(offer.seller.name, 'Northwind Trading');
});

test('and a breadcrumb that matches the page it is on', async () => {
  const head = await detailHead(await publishedD1(1));
  const crumbs = head.ld.find((block) => block['@type'] === 'BreadcrumbList');
  assert.ok(crumbs);
  assert.equal(crumbs.itemListElement[0].item, 'https://honesttotal.com/products');
  assert.equal(crumbs.itemListElement[1].item, head.canonical);
});

test('A FILTERED LISTING IS noindex AND CANONICALISES TO THE REAL ONE', async () => {
  /*
   * `?q=` and `?category=` produce an unbounded number of near-identical
   * pages. They are real content and a visitor may link to one, so `follow`
   * — but the crawl budget belongs to the listing itself.
   */
  const env = { CATALOG: await publishedD1(3), ASSETS: assets(false).binding };

  const plain = await (await handleCatalogPage(get('/products'), env, 'n')).text();
  assert.doesNotMatch(plain, /<meta name="robots"/, 'the listing itself is indexable');
  assert.match(plain, /<link rel="canonical" href="https:\/\/honesttotal\.com\/products">/);

  for (const path of ['/products?q=northwind', '/products?category=home%2Fdrinkware']) {
    const filtered = await (await handleCatalogPage(get(path), env, 'n')).text();
    assert.match(filtered, /<meta name="robots" content="noindex,follow">/, path);
    assert.match(
      filtered,
      /<link rel="canonical" href="https:\/\/honesttotal\.com\/products">/,
      path,
    );
  }
});

test('a 404 and a 503 are never indexable', async () => {
  const env = { CATALOG: await publishedD1(1), ASSETS: assets(false).binding };
  const missing = await handleCatalogPage(get('/products/no-such-thing'), env, 'n');
  assert.equal(missing.status, 404);
  assert.match(await missing.text(), /<meta name="robots" content="noindex,follow">/);

  const broken = await handleCatalogPage(
    get('/products'),
    { CATALOG: brokenD1(), ASSETS: assets(false).binding },
    'n',
  );
  assert.equal(broken.status, 503);
  assert.match(await broken.text(), /<meta name="robots" content="noindex,follow">/);
});

test('A TITLE FROM A FEED CANNOT BREAK OUT OF THE TAG IT IS PRINTED IN', async () => {
  /*
   * Titles come from a merchant feed, and a feed is not trusted input. Two
   * defences, and the test accepts whichever fires: the importer may
   * quarantine the row outright, and if it does not, every value printed into
   * an attribute must be escaped.
   */
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('northwind','Northwind & Co','test','approved')",
    )
    .run();
  const row = feedRow(1);
  row.title = 'Mug & "Travel" 12" <Large>';
  await importFeedArchive(zipOf(buildFeed([row])), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date(STAMP),
  });
  await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });

  const env = { CATALOG: db, ASSETS: assets(false).binding };
  const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  if (listed.items.length === 0) return; // refused upstream, which is better

  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();

  // The <title> and every content="" must still be one tag each.
  const title = /<title>([^<]*)<\/title>/.exec(body);
  assert.ok(title, 'the title element survived intact');
  assert.doesNotMatch(body, /content="[^"]*"[^">]*"/, 'no attribute ended early');
  assert.match(body, /&amp;|&quot;|&lt;/, 'the dangerous characters are escaped');

  // And the JSON-LD is still parseable, which a raw quote would prevent.
  for (const [, json] of body.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)) {
    JSON.parse(json);
  }
});

/* ──────────────── category pages, and the ones not worth having ──────────────── */

/** `count` products, spread across `categories` categories. */
async function categorisedD1(perCategory) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('northwind','Northwind','test','approved')",
    )
    .run();
  const rows = [];
  let n = 0;
  for (const [path, many] of Object.entries(perCategory)) {
    for (let i = 0; i < many; i += 1) {
      n += 1;
      const row = feedRow(n);
      row.productType = path;
      rows.push(row);
    }
  }
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date(STAMP),
  });
  assert.equal(imported.applied, true, JSON.stringify(imported.run));
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.ran, true, JSON.stringify(published));
  return db;
}

const CATEGORIES = { 'Home > Drinkware': 5, 'Home > Lighting': 1 };

test('A CATEGORY WITH ONE PRODUCT GETS NO PAGE', async () => {
  /*
   * A landing page whose entire content is a link to one product page is the
   * thin page this project refuses to generate, and it competes with the
   * page it links to. Live, ten of twenty-two categories held one or two.
   */
  const env = { CATALOG: await categorisedD1(CATEGORIES), ASSETS: assets(false).binding };

  const big = await handleCatalogPage(get('/products/category/home/drinkware'), env, 'n');
  assert.equal(big.status, 200, 'five products earns a page');

  const small = await handleCatalogPage(get('/products/category/home/lighting'), env, 'n');
  assert.equal(small.status, 404, 'one product does not');
  const body = await small.text();
  assert.match(body.replace(/\s+/g, ' '), /at least 3 published products/, 'and the page says why');
  assert.match(body, /<meta name="robots" content="noindex,follow">/);

  // It still filters, which is the point: no page is not the same as no access.
  const filtered = await handleCatalogApi(
    get('/api/catalog/products?category=home%2Flighting'),
    env,
  );
  assert.equal((await filtered.json()).total, 1);
});

test('a category page is unique, indexable and self-describing', async () => {
  const env = { CATALOG: await categorisedD1(CATEGORIES), ASSETS: assets(false).binding };
  const body = await (
    await handleCatalogPage(get('/products/category/home/drinkware'), env, 'n')
  ).text();

  assert.match(body, /<title>Drinkware — HonestTotal<\/title>/);
  assert.match(
    body,
    /<link rel="canonical" href="https:\/\/honesttotal\.com\/products\/category\/home\/drinkware">/,
  );
  assert.doesNotMatch(body, /<meta name="robots"/, 'a real category page is indexable');
  assert.match(body, /5 products in this category/, 'the count is the real one');

  const crumbs = JSON.parse(/<script type="application\/ld\+json">(.*?)<\/script>/.exec(body)[1]);
  assert.equal(crumbs['@type'], 'BreadcrumbList');
  assert.equal(crumbs.itemListElement[1].name, 'Drinkware');
});

test('PAGINATION: each page is its own canonical, with prev and next', async () => {
  /*
   * Pointing page 2 at page 1 tells a crawler the products on page 2 exist
   * nowhere — the opposite of what listing them is for.
   */
  const env = {
    CATALOG: await categorisedD1({ 'Home > Drinkware': 30 }),
    ASSETS: assets(false).binding,
  };

  const first = await (
    await handleCatalogPage(get('/products/category/home/drinkware'), env, 'n')
  ).text();
  assert.match(first, /Page 1 of 2/);

  /*
   * AN ORDINARY LINK, not a rel hint. Google stopped treating rel=prev/next
   * as an indexing signal in 2019, so page 2 has to be reachable by a plain
   * anchor a crawler that ignores rel will still follow.
   */
  assert.match(first, /<a[^>]*href="\/products\/category\/home\/drinkware\?page=2"[^>]*>2<\/a>/);
  assert.match(first, /rel="next"/, 'the sequence is still described');
  assert.match(first, /aria-current="page"/, 'and the current page is marked');

  const second = await (
    await handleCatalogPage(get('/products/category/home/drinkware?page=2'), env, 'n')
  ).text();
  assert.match(
    second,
    /<link rel="canonical" href="https:\/\/honesttotal\.com\/products\/category\/home\/drinkware\?page=2">/,
  );
  assert.match(second, /rel="prev"/);

  // A page beyond the end falls back to the first rather than showing nothing.
  const beyond = await (
    await handleCatalogPage(get('/products/category/home/drinkware?page=99'), env, 'n')
  ).text();
  assert.match(beyond, /Page 1 of 2/);
});

test('a product page links its category only when that category has a page', async () => {
  const env = { CATALOG: await categorisedD1(CATEGORIES), ASSETS: assets(false).binding };
  const listed = await (
    await handleCatalogApi(get('/api/catalog/products?category=home%2Fdrinkware'), env)
  ).json();
  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();

  assert.match(body, /href="\/products\/category\/home\/drinkware"/, 'the category is a link');
  assert.match(body, /aria-label="Breadcrumb"/);
  assert.match(body, /More in this category/, 'and its siblings are shown');
});

test('RELATED PRODUCTS ARE THE SAME CATEGORY, NEVER THE PRODUCT ITSELF', async () => {
  const env = {
    CATALOG: await categorisedD1({ 'Home > Drinkware': 9 }),
    ASSETS: assets(false).binding,
  };
  const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  const slug = listed.items[0].slug;
  const body = await (await handleCatalogPage(get(`/products/${slug}`), env, 'n')).text();

  const linked = [...body.matchAll(/href="\/products\/([a-z0-9-]+)"/g)].map((m) => m[1]);
  assert.ok(linked.length >= 6, `expected related links, got ${linked.length}`);
  assert.ok(!linked.includes(slug), 'a product is never related to itself');
  assert.ok(linked.length <= 6 + 1, 'one row, not a wall');
});

test('a category with no page is never advertised in the sitemap', async () => {
  const { handleSitemap } = await import(
    pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'sitemap.js')).href
  );
  const env = { CATALOG: await categorisedD1(CATEGORIES), ASSETS: assets(true).binding };

  const index = await (await handleSitemap(get('/sitemap.xml'), env)).text();
  assert.match(index, /sitemap-categories\.xml/);

  const categories = await handleSitemap(get('/sitemap-categories.xml'), env);
  assert.equal(categories.status, 200);
  const body = await categories.text();
  assert.match(body, /\/products\/category\/home\/drinkware/);
  assert.doesNotMatch(body, /home\/lighting/, 'the one-product category is absent');
  assert.doesNotMatch(body, /page=/, 'and page 2 of anything is not a landing page');
});

/* ───────────── variant families, which share everything but the end ───────────── */

/** Publishes products whose titles differ only in their last words. */
async function variantsD1(titles) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('northwind','Soundcore','test','approved')",
    )
    .run();
  const rows = titles.map((title, i) => {
    const row = feedRow(i + 1);
    row.title = title;
    row.brand = 'Soundcore';
    return row;
  });
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date(STAMP),
  });
  assert.equal(imported.applied, true, JSON.stringify(imported.run));
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.ran, true, JSON.stringify(published));
  return db;
}

/* The real ones, from the live site. */
const AEROFIT = [
  'AeroFit 2 Pro | 2-in-1 Earbuds that Switch Between Open-Ear and ANC Modes Gloss Blue',
  'AeroFit 2 Pro | 2-in-1 Earbuds that Switch Between Open-Ear and ANC Modes Gloss White',
  'AeroFit 2 Pro | 2-in-1 Earbuds that Switch Between Open-Ear and ANC Modes Matte Black',
];

test('THREE COLOUR VARIANTS GET THREE DIFFERENT TITLES', async () => {
  /*
   * Measured on the live site after per-page titles shipped: the first three
   * products returned ONE distinct title between them. The colour is the last
   * thing in the name and trimming to 70 characters cut exactly there, so the
   * duplicate-title problem had moved to the variant families rather than
   * being solved.
   */
  const env = { CATALOG: await variantsD1(AEROFIT), ASSETS: assets(false).binding };
  const listed = await (await handleCatalogApi(get('/api/catalog/products?limit=10'), env)).json();
  assert.equal(listed.items.length, 3);

  const titles = [];
  for (const item of listed.items) {
    const body = await (await handleCatalogPage(get(`/products/${item.slug}`), env, 'n')).text();
    titles.push(/<title>([^<]*)<\/title>/.exec(body)[1]);
  }

  assert.equal(new Set(titles).size, 3, `all three must differ:\n${titles.join('\n')}`);
  for (const colour of ['Gloss Blue', 'Gloss White', 'Matte Black']) {
    assert.ok(
      titles.some((title) => title.includes(colour)),
      `${colour} must survive the trim: ${titles.join(' | ')}`,
    );
  }
});

test('and each one still opens with the product and ends with the site', async () => {
  const env = { CATALOG: await variantsD1(AEROFIT), ASSETS: assets(false).binding };
  const listed = await (await handleCatalogApi(get('/api/catalog/products?limit=1'), env)).json();
  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();
  const title = /<title>([^<]*)<\/title>/.exec(body)[1];

  assert.match(title, /^AeroFit 2 Pro/, 'the head names the product');
  assert.match(title, / — HonestTotal$/, 'and the site is still named');
  assert.ok(title.length <= 70, `${title.length} characters is too long: ${title}`);
  assert.match(title, /…/, 'the elision is visible rather than a silent cut');
});

test('a brand already in the title is not repeated after it', async () => {
  // "Anker soundcore Space 2 Pro — Soundcore" spends the characters that tell
  // one variant from another on saying the brand twice.
  const env = {
    CATALOG: await variantsD1(['Anker soundcore Space 2 Pro Over-Ear Headphones Jet Black']),
    ASSETS: assets(false).binding,
  };
  const listed = await (await handleCatalogApi(get('/api/catalog/products?limit=1'), env)).json();
  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();
  const title = /<title>([^<]*)<\/title>/.exec(body)[1];

  assert.equal(
    (title.match(/soundcore/gi) ?? []).length,
    1,
    `the brand should appear once: ${title}`,
  );
});

test('a short title is left exactly as it is', async () => {
  // Branded, because the fixture's brand is Soundcore and a title that does
  // not already name it gets it appended.
  const env = {
    CATALOG: await variantsD1(['Soundcore Travel Mug']),
    ASSETS: assets(false).binding,
  };
  const listed = await (await handleCatalogApi(get('/api/catalog/products?limit=1'), env)).json();
  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();
  assert.match(body, /<title>Soundcore Travel Mug — HonestTotal<\/title>/);
});

/*
 * THE SORT MENU, AND THE PRICE A CARD IS ALLOWED TO PRINT.
 *
 * The menu used to offer "Cheapest delivered" — the one figure this catalogue
 * almost never has, so the control looked like a price sort and did nothing
 * visible. These two tests are about the control telling the truth: that every
 * option it offers is an order the database actually performs, that the option
 * shown as selected is the one the rows came back in, and that the figure on a
 * card is the same figure the product's own page shows.
 */
test('THE SORT MENU OFFERS ONLY ORDERS THE DATABASE IMPLEMENTS', async () => {
  const db = await publishedD1();
  const env = { CATALOG: db, ASSETS: assets(false).binding };
  const body = await (await handleCatalogPage(get('/products'), env, 'n')).text();

  for (const [value, label] of [
    ['item_price_asc', 'Lowest item price'],
    ['item_price_desc', 'Highest item price'],
    ['price_drop', 'Biggest verified price drop'],
    ['newest', 'Newest products'],
    ['freshest', 'Most recently verified'],
    ['title', 'Name A–Z'],
  ]) {
    assert.match(body, new RegExp(`value="${value}"[^>]*>${label}<`), `missing option ${value}`);
  }
  // Relevance is not offered with nothing typed: it would order by nothing.
  assert.ok(!body.includes('Search relevance'), 'relevance must not be offered without a search');
  assert.ok(!body.includes('Cheapest delivered'), 'the ambiguous option is gone');

  /*
   * AND "lowest verified delivered total" IS NOT OFFERED EITHER, because
   * this fixture — like production, where all 251 offers carry
   * shipping_verified = 0 — has no product that could be ordered by one. An
   * option that cannot reorder a single row is a decorative control, and
   * this listing used to show it on every page.
   */
  assert.ok(
    !body.includes('value="delivered_total_asc"'),
    'a sort nothing can satisfy must not be offered',
  );
  assert.ok(
    !body.includes('Lowest verified delivered total'),
    'and its label must not appear either',
  );
});

test('the option shown as selected is the one the rows were ordered by', async () => {
  const db = await publishedD1();
  const env = { CATALOG: db, ASSETS: assets(false).binding };

  // `?sort=cheapest` is in the wild. It MEANT lowest verified delivered total,
  // so it still does — and the menu says which option that is rather than
  // silently showing A-Z selected while ordering by something else.
  const legacy = await (await handleCatalogPage(get('/products?sort=cheapest'), env, 'n')).text();
  assert.match(legacy, /value="delivered_total_asc" selected>/);

  const typo = await (await handleCatalogPage(get('/products?sort=nonsense'), env, 'n')).text();
  assert.match(typo, /value="title" selected>/, 'an unknown sort falls back, visibly');

  const searched = await (await handleCatalogPage(get('/products?q=northwind'), env, 'n')).text();
  assert.match(searched, /value="relevance" selected>/, 'a search defaults to relevance');
});

test('A CARD AND THE PRODUCT PAGE QUOTE THE SAME FIGURE', async () => {
  const db = await publishedD1(1);
  const env = { CATALOG: db, ASSETS: assets(false).binding };

  const listing = await (await handleCatalogPage(get('/products'), env, 'n')).text();
  const slug = /href="\/products\/([^"]+)"/.exec(listing)?.[1];
  assert.ok(slug, 'the listing must link to a product');
  const detail = await (await handleCatalogPage(get(`/products/${slug}`), env, 'n')).text();

  // The fixture's only offer is 19.99 USD with no stated shipping, so BOTH
  // surfaces must show that figure, and the card must keep saying what it is
  // and is not.
  // Rendered as the ISO code and a non-breaking space — never a bare `$`,
  // which would claim a currency the feed did not state.
  assert.ok(listing.includes('USD&nbsp;19.99'), 'the card shows the published item price');
  assert.ok(detail.includes('USD&nbsp;19.99'), 'and so does the product page');
  assert.match(listing, />item price</, 'labelled as an item price, not a total');
  assert.match(listing, /Shipping not stated/, 'with the unknown shipping still stated');
  // Scoped to the price lines: the words "delivered total" also appear in the
  // sort menu, where they name an option rather than claim a figure.
  const priceLines = [...listing.matchAll(/<div class="ht-price">([\s\S]*?)<\/div>/g)].map(
    (m) => m[1],
  );
  assert.ok(priceLines.length > 0, 'the listing must render price lines');
  assert.ok(
    priceLines.every((line) => !line.includes('delivered total')),
    'and NO card claims a delivered total, because no merchant stated one',
  );
});

/*
 * THE ONE FIELD AN OUTSIDE OBSERVER CAN SEE.
 *
 * The watchdog writes alerts, so a healthy run leaves no row, so from inside
 * the system "all well" and "this Worker has not fired since November" look
 * identical. A monitor cannot report its own death. The external heartbeat
 * reads this endpoint, over the public internet, on a schedule that lives in
 * a different provider's infrastructure — and it can only do its job if the
 * pulse actually reaches the JSON.
 *
 * So this test is not about a field being populated. It is about the field
 * being THERE: if the key disappears, the heartbeat silently loses the only
 * evidence it has, and the loss is invisible until the day it matters.
 */
test('the summary API publishes the watchdog pulse for an outside observer', async () => {
  const db = await publishedD1();
  await db
    .prepare(
      `INSERT INTO catalog_watchdog_run (id, last_checked_at, conditions_open, outcome)
       VALUES (1, '2026-12-12T03:41:11.000Z', 0, 'checked')`,
    )
    .run();
  const env = { CATALOG: db, ASSETS: assets(true).binding };

  const summary = await (await handleCatalogApi(get('/api/catalog/summary'), env)).json();
  assert.equal(summary.watchdogCheckedAt, '2026-12-12T03:41:11.000Z');
  assert.equal(summary.watchdogOutcome, 'checked');
  assert.equal(
    Object.hasOwn(summary, 'conditionsOpen'),
    false,
    'what the monitor FOUND is not published — only that it ran',
  );
});

test('and publishes it as null when nothing has ever checked', async () => {
  const db = await publishedD1();
  const env = { CATALOG: db, ASSETS: assets(true).binding };

  const summary = await (await handleCatalogApi(get('/api/catalog/summary'), env)).json();
  // Present and null. A missing key means an older build; null means nothing
  // is watching. The heartbeat treats those differently, so the API must too.
  assert.ok(Object.hasOwn(summary, 'watchdogCheckedAt'));
  assert.equal(summary.watchdogCheckedAt, null);
});

test('THE HOME PAGE STATES ITS COUNTS IN THE HTML, and makes no claim it cannot keep', async () => {
  /*
   * `/` was an exported build-time file until now, and two things a visitor
   * could see followed from that. Both are asserted here.
   *
   * The catalogue counts were fetched by a script, so anything that did not
   * run one — a crawler, most of all — read a placeholder where a number
   * belongs. And the ranking rules claimed price and shipping were
   * normalised, while all 217 published products render "Shipping not
   * stated", because not one offer in the feed carries a delivered total.
   */
  const db = await publishedD1(4);
  const response = await handleCatalogPage(get('/'), { CATALOG: db }, 'nonce');
  assert.notEqual(response, null, 'the home page is rendered here now');
  assert.equal(response.status, 200);
  const body = await response.text();

  assert.doesNotMatch(body, /Loading the catalogue/, 'a count must not be a placeholder');
  assert.doesNotMatch(
    body,
    /shipping normalised/i,
    'shipping is not normalised while every offer renders "not stated"',
  );
  assert.match(body, /class="ht-stats"/, 'the counts are in the markup');
  assert.match(body, /<strong>\d+<\/strong>\s*products/, 'and one of them is a real number');

  /* The same navigation as every other page, rather than a second one. */
  for (const href of ['/products', '/categories', '/price-drops']) {
    assert.ok(body.includes(`href="${href}"`), `the home page links to ${href}`);
  }
  /* Exactly one <h1>: the drops grid used to carry a second. */
  assert.equal((body.match(/<h1[\s>]/g) ?? []).length, 1, 'exactly one h1');
});

test('THE FEATURED ROWS SHOW ONE OF EACH FAMILY, not six colours of one speaker', async () => {
  /*
   * Collapsing is driven by the family the classifier RESOLVED. Where it
   * resolved nothing the product is its own family, so "we could not tell"
   * never quietly becomes "these are the same thing" — which would hide real
   * products from the home page.
   */
  const source = readFileSync(join(packageRoot, 'worker', 'catalog.ts'), 'utf8');
  /*
   * No open paren in the anchor: the function took a type parameter when the
   * drops page began reusing it, and an anchor that includes the punctuation
   * fails on a signature change rather than on a behaviour change.
   */
  const start = source.indexOf('function oneOfEachFamily');
  assert.notEqual(start, -1, 'oneOfEachFamily has been renamed or removed');
  const block = source.slice(start, source.indexOf('\n}', start));
  assert.match(block, /families\.get\(item\.productId\)/, 'the key comes from the override table');
  assert.match(block, /product:\$\{item\.productId\}/, 'an unresolved family is its own group');
  assert.doesNotMatch(block, /replace\(|\.split\(|toLowerCase\(/, 'no title is parsed here');
});

/* ───────────────────── the outbound redirect and its count ──────────────── */

/*
 * These exist because /go/ is the one route on this site that sends a reader
 * somewhere else, and because it writes to the database on a public request.
 * Both of those are worth guarding closely.
 */

/*
 * Every test below drives the route DELIBERATELY ENABLED. The disabled
 * behaviour is not an afterthought here — it has its own file,
 * `outbound-flag.test.mjs`, which counts D1 statements to prove that off
 * really means off.
 */
const enabled = (env) => ({ ...env, OUTBOUND_REDIRECT: '1' });

async function goLink(db, env) {
  const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();
  const href = /href="(\/go\/[^"]+)"/.exec(body);
  assert.ok(href, 'precondition: the fixture must render an offer link');
  return href[1];
}

test('A CLICK IS COUNTED, AND NOTHING ABOUT WHO CLICKED', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  // The table is NOT created here: createSqliteD1 reads the real migrations
  // directory, so 0026 has already made it. Creating it again would throw,
  // which is how this was found.
  const env = enabled({ CATALOG: db, ASSETS: assets(false).binding });
  const link = await goLink(db, env);

  await handleOutboundClick(get(link), env);
  await handleOutboundClick(get(link), env);

  const rows = await db.prepare('SELECT * FROM catalog_outbound_click').all();
  assert.equal(rows.results.length, 1, 'two clicks on one offer are one row, not two');
  assert.equal(rows.results[0].clicks, 2, 'the second click must increment, not overwrite');

  /*
   * THE SHAPE IS THE PRIVACY PROMISE. /cookies and /faq say in public that no
   * reader is distinguishable from any other. If a column ever appears here
   * that could tell two people apart, those pages have become false — so the
   * assertion is on the column list itself, not on today's values.
   */
  assert.deepEqual(
    Object.keys(rows.results[0]).sort(),
    ['clicks', 'day', 'offer_id'],
    'no column may exist here that could distinguish one reader from another',
  );
});

test('THE COUNT IS NEVER WORTH A LOST SALE', async () => {
  /*
   * PRODUCTION BETWEEN A DEPLOY AND ITS MIGRATION, which is a real state —
   * INC-0002 was exactly that gap.
   *
   * The drop is the whole test. Without it the fixture schema already holds
   * the table, the write succeeds, and this passes while proving nothing —
   * which is what it did when first written.
   */
  const db = await publishedWithLink('https://shop.invalid/q30');
  const env = enabled({ CATALOG: db, ASSETS: assets(false).binding });
  const link = await goLink(db, env);

  await db.prepare('DROP TABLE catalog_outbound_click').run();
  await assert.rejects(
    () => db.prepare('SELECT 1 FROM catalog_outbound_click').all(),
    'precondition: the table must really be gone, or this test proves nothing',
  );

  const hop = await handleOutboundClick(get(link), env);
  assert.equal(hop.status, 302, 'an uncountable click must still travel');
  assert.match(hop.headers.get('location') ?? '', /shop\.invalid/);
});

test('A DATABASE FAILURE IS NOT REPORTED AS A MISSING OFFER', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  const env = enabled({ CATALOG: db, ASSETS: assets(false).binding });
  const link = await goLink(db, env);

  const broken = {
    prepare() {
      throw new Error('D1_ERROR: storage is unreachable');
    },
  };
  const hop = await handleOutboundClick(get(link), { ...env, CATALOG: broken });

  assert.equal(hop.status, 503, 'an unreachable database is 503, never 404');
  const said = await hop.text();
  assert.match(said, /unreachable/i);
  assert.doesNotMatch(
    said,
    /no longer listed|withdrawn/i,
    'telling a shopper the offer is gone, when we simply could not look, is a lie',
  );
});

test('/go/ CANNOT BE TALKED INTO REDIRECTING SOMEWHERE ELSE', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  const env = enabled({ CATALOG: db, ASSETS: assets(false).binding });

  /*
   * THE DISCRIMINATING CASE FIRST: a VALID offer id carrying a url parameter.
   *
   * The list below all fail the empty-id guard before any lookup happens, so
   * on their own they never exercise the destination at all — a mutation that
   * made this route honour `?url=` passed every one of them. This case has a
   * real id, so the only thing that can decide where it lands is whether the
   * parameter is consulted.
   */
  const real = await goLink(db, env);
  const smuggled = await handleOutboundClick(get(`${real}?url=https%3A%2F%2Fevil.invalid`), env);
  assert.equal(smuggled.status, 302, 'precondition: a real offer still travels');
  assert.match(
    smuggled.headers.get('location') ?? '',
    /shop\.invalid/,
    'the destination must come from the database, never from the request',
  );
  assert.doesNotMatch(smuggled.headers.get('location') ?? '', /evil\.invalid/);

  for (const attempt of [
    '/go/?url=https://evil.invalid',
    '/go/https://evil.invalid',
    '/go/' + encodeURIComponent('https://evil.invalid'),
    '/go/../evil',
    '/go/',
  ]) {
    const hop = await handleOutboundClick(get(attempt), env);
    /*
     * null is a SAFE answer, not a missing one: `/go/../evil` is normalised
     * by the URL parser to `/evil`, which this route correctly declines to
     * own. What matters is only that nothing here ever redirects.
     */
    if (hop === null) continue;
    assert.notEqual(hop.status, 302, `${attempt} must not redirect`);
    assert.equal(hop.headers.get('location'), null, `${attempt} must name no destination`);
  }
});

test('a withdrawn offer stops sending people, without anyone editing a page', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  const env = enabled({ CATALOG: db, ASSETS: assets(false).binding });
  const link = await goLink(db, env);
  assert.equal((await handleOutboundClick(get(link), env)).status, 302, 'precondition: it travels');

  await db.prepare(`UPDATE catalog_merchant SET relationship = 'pending'`).run();
  const hop = await handleOutboundClick(get(link), env);
  assert.equal(hop.status, 404, 'a merchant no longer approved must stop receiving clicks');
});

test('the redirect is never cached, or the count is a fiction', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  const env = enabled({ CATALOG: db, ASSETS: assets(false).binding });
  const hop = await handleOutboundClick(get(await goLink(db, env)), env);
  assert.match(hop.headers.get('cache-control') ?? '', /no-store/);
});

/* ──────────────── off means off: the flag and the revenue path ──────────── */

/*
 * THE RISK THIS GUARDS. Before `/go/` existed, clicking through to a merchant
 * was a plain href that worked whatever the database was doing. Routing it
 * through our own Worker puts a D1 read between a buyer and the shop — and
 * INC-0015 was D1 read exhaustion, so the one failure this site has actually
 * suffered is precisely the one that would now break every affiliate click.
 *
 * Hence a flag, default off, and hence these tests: "off" has to mean no
 * extra statement, not merely a different-looking page.
 */

/** Wraps a db so every prepared statement is counted. */
function counting(db) {
  const sql = [];
  return { db: { prepare: (q) => (sql.push(q), db.prepare(q)) }, sql };
}

test('OFF, A CLICK COSTS THE DATABASE NOTHING AT ALL', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  const base = { CATALOG: db, ASSETS: assets(false).binding };

  // Get a real /go/ path by asking with the flag ON, then spend it with it OFF.
  const link = await goLink(db, enabled(base));

  const { db: watched, sql } = counting(db);
  const off = await handleOutboundClick(get(link), { ...base, CATALOG: watched });

  assert.equal(off, null, 'disabled, the route must decline rather than answer');
  assert.deepEqual(sql, [], 'disabled, it must issue no statement of any kind');
});

test('and the rendered link is the merchant, not us', async () => {
  const tracked = 'https://track.example.invalid/click-1-2?url=x';
  const db = await publishedWithLink(tracked);
  const env = { CATALOG: db, ASSETS: assets(false).binding };

  const listed = await (await handleCatalogApi(get('/api/catalog/products'), env)).json();
  const body = await (
    await handleCatalogPage(get(`/products/${listed.items[0].slug}`), env, 'n')
  ).text();

  assert.match(body, /href="https:\/\/track\.example\.invalid/, 'the direct link must be back');
  assert.doesNotMatch(body, /href="\/go\//);
});

test('RENDERING A PRODUCT PAGE COSTS NO MORE WITH THE FLAG OFF THAN IT EVER DID', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  const base = { CATALOG: db, ASSETS: assets(false).binding };
  const listed = await (await handleCatalogApi(get('/api/catalog/products'), base)).json();
  const path = `/products/${listed.items[0].slug}`;

  const a = counting(db);
  await handleCatalogPage(get(path), { ...base, CATALOG: a.db }, 'n');
  const b = counting(db);
  await handleCatalogPage(get(path), enabled({ ...base, CATALOG: b.db }), 'n');

  assert.ok(
    a.sql.length > 0,
    'precondition: rendering must read something, or this proves nothing',
  );
  assert.equal(
    a.sql.length,
    b.sql.length,
    'the flag must change where the link points, not what the page reads',
  );
});

test('anything that is not exactly "1" leaves the safe path in place', async () => {
  const db = await publishedWithLink('https://shop.invalid/q30');
  const base = { CATALOG: db, ASSETS: assets(false).binding };
  const link = await goLink(db, enabled(base));

  for (const value of [undefined, '', '0', 'true', 'yes', 'ON', '1 ', 1]) {
    const answer = await handleOutboundClick(get(link), { ...base, OUTBOUND_REDIRECT: value });
    assert.equal(answer, null, `OUTBOUND_REDIRECT=${JSON.stringify(value)} must not enable it`);
  }
  assert.notEqual(
    await handleOutboundClick(get(link), { ...base, OUTBOUND_REDIRECT: '1' }),
    null,
    "precondition: '1' really does enable it, or the loop above proves nothing",
  );
});

test('A STORED DESTINATION THAT IS NOT HTTPS IS NOT A DESTINATION', async () => {
  /*
   * The rendered page already refuses these — `A FEED CANNOT PUT A SCRIPT URL
   * IN AN HREF` covers that. This is the OTHER end: the hop resolves the url
   * again at click time, from the database, so it has to make the same
   * judgement independently. A row that turned bad between publish and click
   * must not become a redirect.
   */
  for (const bad of ['javascript:alert(1)', 'http://plain.invalid/q30', '/relative', 'data:,x']) {
    const db = await publishedWithLink('https://shop.invalid/q30');
    const env = enabled({ CATALOG: db, ASSETS: assets(false).binding });
    const link = await goLink(db, env);
    assert.equal(
      (await handleOutboundClick(get(link), env)).status,
      302,
      'precondition: it travels before the destination is spoiled',
    );

    await db.prepare('UPDATE catalog_merchant_offer SET product_url = ?').bind(bad).run();
    const hop = await handleOutboundClick(get(link), env);
    assert.notEqual(hop.status, 302, `${bad} must not be redirected to`);
    assert.equal(hop.headers.get('location'), null, `${bad} must not reach a location header`);
  }
});

test('the tracking link survives the hop intact, or the click earns nothing', async () => {
  /*
   * AFFILIATE ATTRIBUTION. The network credits the click by the query string
   * it issued. A hop that dropped, re-encoded or truncated it would look
   * perfectly fine and quietly stop paying.
   */
  const tracked =
    'https://track.example.invalid/click-7-7?url=https%3A%2F%2Fex.invalid%2Fq30&sid=abc';
  const db = await publishedWithLink(tracked);
  const env = enabled({ CATALOG: db, ASSETS: assets(false).binding });

  const hop = await handleOutboundClick(get(await goLink(db, env)), env);
  assert.equal(hop.headers.get('location'), tracked, 'byte-for-byte, parameters and all');
});
