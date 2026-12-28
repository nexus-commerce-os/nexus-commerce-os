/**
 * THE ONE BADGE THIS SITE MAY SHOW, AND THE ONE IT MAY NOT.
 *
 * Every other comparison site puts a struck-through "was $249" on its cards,
 * taken straight from the merchant's own list price. This site may not: a
 * list price above a sale price is a CLAIM, and `priceBasis` already labels
 * it in full on the detail page — "the merchant states $249; we have not
 * recorded that price being charged".
 *
 * A card has no room for that sentence. So the card shows a badge only for
 * the kind of reduction this pipeline WATCHED HAPPEN: a price observed for a
 * live offer, and a lower one observed later, both rows in
 * catalog_offer_price_history.
 *
 * THE TEST THAT MATTERS IS THE NEGATIVE ONE. A product with a merchant
 * discount and no observation history must render no badge — and the real
 * feed is full of exactly those: 110 of 155 offers claiming a reduction have
 * an observation, so 45 do not.
 */

import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { handleCatalogPage } = await import(
  pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'catalog.js')).href
);

const catalogDist = pathToFileURL(resolve(packageRoot, '../../services/catalog/dist/index.js'));
const { D1OfferStore, importFeedArchive, publishCatalogue } = await import(catalogDist.href);
const { buildFeed, gtin12, product, zipOf } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/fixtures/synthetic-feed.mjs'))
    .href
);
const { createSqliteD1, d1Schema } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/helpers/sqlite-d1.mjs')).href
);

const SCHEMA = await d1Schema();
const assets = () => ({ fetch: async () => new Response('x', { status: 404 }) });
const get = (path = '/products') => new Request(`https://honesttotal.com${path}`);

/*
 * THE MARKUP, NOT THE CLASS NAME.
 *
 * `.ht-drop` is a rule in the stylesheet, and this Worker inlines its whole
 * stylesheet into every page — so `/ht-drop/` matches the HTML of a page with
 * no badge on it whatsoever. The first version of these tests asserted that
 * and three of them failed against CORRECT code, which is the more dangerous
 * direction for this particular assertion: had the test been written the
 * other way round it would have passed forever while publishing a claim.
 */
const BADGE = /<span class="ht-drop"/;

/**
 * Import one feed, optionally twice at different prices.
 *
 * TWO IMPORTS IS WHAT MAKES AN OBSERVATION. The price-history rows this badge
 * reads are written by the importer when a price MOVES, not when a product is
 * seen — so a single import, however large its claimed discount, leaves
 * nothing for the badge to stand on. That is the whole distinction.
 */
async function catalogueWith(prices) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('nw','Northwind','test','approved')",
    )
    .run();
  const store = new D1OfferStore(db);
  /*
   * THE OBSERVATIONS HAVE TO BE RECENT. The publisher withholds a product
   * whose feed data is stale — the first version of this fixture dated its
   * imports five days before the publish and every test failed with
   * `reason_code: stale_data` and `eligible: 0`, which is the publisher being
   * right. Hours apart on the same day is what a real twice-daily cycle looks
   * like anyway.
   */
  const HOURS = ['08', '10'];
  let at = 0;
  for (const { price, salePrice } of prices) {
    const row = product({
      id: 'NW-1',
      title: 'Northwind Item 1',
      price,
      salePrice,
      gtin: gtin12('10000000001'),
      mpn: 'NW-MPN-1',
      lastUpdated: `2026-11-26T${HOURS[at]}:00:00.000Z`,
      productType: 'Home > Drinkware',
    });
    const imported = await importFeedArchive(zipOf(buildFeed([row])), store, {
      merchantId: 'nw',
      sourceFeed: 'test:shopping:0000',
      now: new Date(`2026-11-26T${HOURS[at]}:00:00.000Z`),
    });
    assert.equal(imported.applied, true, `import ${at} did not apply`);
    at += 1;
  }
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  /*
   * ELIGIBLE, not just counted. `counts.products` counts what was considered;
   * a withheld product counts there too, and asserting it alone is how the
   * first version of this fixture passed its own precondition while
   * publishing nothing.
   */
  assert.equal(
    published.counts.eligible,
    1,
    `the fixture published nothing: ${JSON.stringify(published.rejected ?? published.counts)}`,
  );
  return db;
}

async function listing(db) {
  const response = await handleCatalogPage(get(), { CATALOG: db, ASSETS: assets() }, 'n');
  assert.notEqual(response, null, 'the database must own the page');
  assert.equal(response.status, 200);
  return response.text();
}

test('A MERCHANT-CLAIMED DISCOUNT EARNS NO BADGE', async () => {
  /*
   * One import. The merchant says the item lists at 49.99 and sells at 19.99
   * — a 60% "discount" by every other site's arithmetic. We have never seen
   * 49.99 charged, so we say nothing about it here.
   */
  const db = await catalogueWith([{ price: '49.99 USD', salePrice: '19.99 USD' }]);
  const body = await listing(db);

  assert.match(body, /Northwind Item 1/, 'the product is on the page');
  assert.doesNotMatch(body, BADGE, 'and it carries no drop badge');
  assert.doesNotMatch(body, /since we started watching/);
  assert.doesNotMatch(body, /49\.99/, 'the claimed list price is not printed on the card at all');
});

test('A PRICE WE WATCHED FALL EARNS IT', async () => {
  /* Two imports: 49.99 charged, then 19.99 charged. We saw both. */
  const db = await catalogueWith([
    { price: '49.99 USD', salePrice: '' },
    { price: '49.99 USD', salePrice: '19.99 USD' },
  ]);
  const body = await listing(db);

  assert.match(body, BADGE, 'this one we watched happen');
  assert.match(body, /since we started watching/);
  assert.match(body, /60%/, 'and the figure is computed from OUR two observations');
});

test('THE BADGE NAMES OUR OBSERVATIONS, NOT THE MERCHANT’S CLAIM', async () => {
  /*
   * The merchant claims a list price of 99.99 the whole time. We observed
   * 49.99 and then 19.99. The badge must describe the fall WE saw — 60% — and
   * never the 80% the merchant's own number would produce.
   */
  const db = await catalogueWith([
    { price: '99.99 USD', salePrice: '49.99 USD' },
    { price: '99.99 USD', salePrice: '19.99 USD' },
  ]);
  const body = await listing(db);

  assert.match(body, /60%/, 'our observations, 49.99 → 19.99');
  assert.doesNotMatch(body, /80%/, "never the merchant's 99.99 → 19.99");
});

test('A PRICE THAT ROSE IS NOT A DROP', async () => {
  const db = await catalogueWith([
    { price: '19.99 USD', salePrice: '' },
    { price: '49.99 USD', salePrice: '' },
  ]);
  const body = await listing(db);
  assert.doesNotMatch(body, BADGE);
});

test('A BADGE IS NOT WORTH A PAGE', async () => {
  /*
   * The drop query is decoration over a listing that is already read and
   * correct. If it fails, the cards render without badges — a missing
   * ornament, not a 500. Simulated by letting the listing read succeed and
   * then breaking the connection the badge query would use.
   */
  const db = await catalogueWith([
    { price: '49.99 USD', salePrice: '' },
    { price: '49.99 USD', salePrice: '19.99 USD' },
  ]);
  let calls = 0;
  const flaky = {
    prepare(sql) {
      /* The drops query is the one with the `eff` CTE in it. */
      if (sql.includes('WITH eff AS')) {
        calls += 1;
        throw new Error('the ornament query failed');
      }
      return db.prepare(sql);
    },
    batch: (...args) => db.batch(...args),
    exec: (...args) => db.exec(...args),
  };

  const response = await handleCatalogPage(get(), { CATALOG: flaky, ASSETS: assets() }, 'n');
  assert.equal(response.status, 200, 'the page still renders');
  const body = await response.text();
  /*
   * TWO CONSUMERS NOW, AND BOTH MUST DEGRADE.
   *
   * This asserted exactly one attempt, which was true when the badge was the
   * only thing that asked whether a price had fallen. The filter sidebar
   * asks too, to count "price we watched fall" under the active filters —
   * and it must obey those filters, or it would be the one number on the
   * page that ignored them.
   *
   * The guarantee under test is unchanged and is now checked across both:
   * every caller of the drop rule fails independently and none of them is
   * allowed to take the response with it. The exact call count was never the
   * point; that the page is still 200 is.
   */
  assert.ok(calls >= 1, 'the drop query really was attempted and really did fail');
  assert.match(body, /Northwind Item 1/, 'and the listing itself is intact');
  assert.doesNotMatch(body, BADGE, 'with no badge, which is what cards did before this');
});
/* ───────────── the feed's word, written the way a shopper writes it ───────── */

test('THE AVAILABILITY BADGE IS NOT A MACHINE TOKEN', async () => {
  /*
   * All 217 live offers say `in_stock`, and the page printed exactly that —
   * underscore and all — in the one badge a shopper reads before deciding
   * whether a thing is purchasable.
   */
  const db = await catalogueWith([{ price: '19.99 USD', salePrice: '' }]);
  const slug = String(
    (await db.prepare('SELECT slug FROM catalog_published_product LIMIT 1').first()).slug,
  );
  const response = await handleCatalogPage(
    get(`/products/${slug}`),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  const body = await response.text();

  assert.match(body, />In stock</, 'the badge reads as English');
  assert.doesNotMatch(body, />in_stock</, 'and never as the raw token');
});

test('AN AVAILABILITY WE HAVE NO WORDING FOR IS SHOWN VERBATIM', async () => {
  /*
   * NOT HIDDEN AND NOT GUESSED AT. A merchant who invents a token is still
   * telling us something about whether this is purchasable, and the honest
   * response is to pass their word on rather than to drop it or to decide it
   * probably means in stock.
   */
  const db = await catalogueWith([{ price: '19.99 USD', salePrice: '' }]);
  await db.prepare("UPDATE catalog_merchant_offer SET availability = 'limited_release'").run();
  const slug = String(
    (await db.prepare('SELECT slug FROM catalog_published_product LIMIT 1').first()).slug,
  );
  const response = await handleCatalogPage(
    get(`/products/${slug}`),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  const body = await response.text();
  assert.match(body, /limited_release/, "the merchant's own word survives");
});
