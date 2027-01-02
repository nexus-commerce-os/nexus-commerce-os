/*
 * THE PUBLIC READ PATH.
 *
 * Most of these tests are about what must NOT come back. A listing that
 * returns a withheld product is not a cosmetic bug — it publishes an
 * unapproved merchant's data, a quarantined record, or a half-built
 * generation. So the suite is built from the leaks rather than the features.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  GenerationPublisher,
  PublicCatalogue,
  D1OfferStore,
  importFeedArchive,
  publishCatalogue,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';
import { buildFeed, gtin12, product, zipOf } from './fixtures/synthetic-feed.mjs';

const SCHEMA = await d1Schema();
const MERCHANT = 'northwind';
const OTHER = 'contoso';
const STAMP = '2026-11-26T11:31:41.000Z';

const row = (i, over = {}) =>
  product({
    id: `NW-${i}`,
    title: over.title ?? `Northwind Item ${i}`,
    brand: over.brand ?? 'Northwind Trading',
    price: `${over.price ?? '19.99'} USD`,
    salePrice: '',
    gtin: gtin12(String(10000000000 + i)),
    mpn: `NW-MPN-${i}`,
    lastUpdated: STAMP,
    productType: over.productType ?? 'Home > Drinkware',
  });

/** A world with a published catalogue and one withheld merchant. */
async function world({ products = 6, approveOther = false } = {}) {
  const db = createSqliteD1(SCHEMA);
  for (const [id, name, relationship] of [
    [MERCHANT, 'Northwind Trading', 'approved'],
    [OTHER, 'Contoso Supply', approveOther ? 'approved' : 'pending'],
  ]) {
    await db
      .prepare(
        `INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)
         VALUES (?, ?, 'test', ?, ?)`,
      )
      .bind(id, name, relationship, `https://${id}.invalid/shop`)
      .run();
  }

  const store = new D1OfferStore(db);
  const imported = await importFeedArchive(
    zipOf(buildFeed(Array.from({ length: products }, (_, i) => row(i + 1)))),
    store,
    { merchantId: MERCHANT, sourceFeed: 'test:feed', now: new Date('2026-11-26T12:00:00.000Z') },
  );
  assert.equal(imported.applied, true, `import did not apply: ${JSON.stringify(imported.run)}`);

  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:05:00.000Z') });
  assert.equal(
    published.rejected,
    null,
    `publication was refused: ${JSON.stringify(published.rejected)}`,
  );

  return { db, store, catalogue: new PublicCatalogue(db), publisher: new GenerationPublisher(db) };
}

/* ─────────────────────────── the leaks ─────────────────────────── */

test('NOTHING is published before the pointer moves', async () => {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?, ?, 'test', 'approved')",
    )
    .bind(MERCHANT, 'Northwind Trading')
    .run();
  const store = new D1OfferStore(db);
  await importFeedArchive(zipOf(buildFeed([row(1)])), store, {
    merchantId: MERCHANT,
    sourceFeed: 'test:feed',
    now: new Date('2026-11-26T12:00:00.000Z'),
  });

  // Products exist, candidates are staged, the pointer has not moved.
  await publishCatalogue(db, { now: new Date('2026-11-26T12:05:00.000Z'), dryRun: true });

  const catalogue = new PublicCatalogue(db);
  const page = await catalogue.list();
  assert.deepEqual(page.items, [], 'an unpublished catalogue is an EMPTY page');
  assert.equal(page.generation, null);
  assert.equal(page.total, 0);
  assert.equal(await catalogue.bySlug('anything'), null);
  assert.deepEqual(await catalogue.categories(), []);
  assert.deepEqual(await catalogue.brands(), []);
  assert.equal((await catalogue.summary()).products, 0);
});

test('a HALF-BUILT generation is invisible while the previous one is served', async () => {
  const { db, store, catalogue } = await world({ products: 3 });
  assert.equal((await catalogue.list()).items.length, 3);

  // A generation that staged and opened its rows but never moved the pointer.
  await importFeedArchive(zipOf(buildFeed([row(1), row(2), row(3), row(4), row(5)])), store, {
    merchantId: MERCHANT,
    sourceFeed: 'test:feed',
    now: new Date('2026-11-26T13:00:00.000Z'),
  });
  const failing = {
    prepare: (sql) => db.prepare(sql),
    exec: (sql) => db.exec(sql),
    async batch(statements) {
      if (statements.length === 3) throw new Error('crashed before the commit');
      return db.batch(statements);
    },
  };
  await assert.rejects(
    () => publishCatalogue(failing, { now: new Date('2026-11-26T13:05:00.000Z') }),
    /crashed before the commit/,
  );

  const page = await catalogue.list();
  assert.equal(page.items.length, 3, 'the visitor still sees exactly the published generation');
});

test('AN UNAPPROVED MERCHANT NEVER REACHES A LISTING', async () => {
  const { db, catalogue } = await world({ products: 3 });

  // Contoso is pending. Its offers exist in the database.
  const store = new D1OfferStore(db);
  await importFeedArchive(
    zipOf(
      buildFeed([
        product({
          id: 'CT-1',
          title: 'Contoso Secret Item',
          brand: 'Contoso',
          price: '9.99 USD',
          salePrice: '',
          gtin: gtin12('09999999999'),
          mpn: 'CT-MPN-1',
          lastUpdated: STAMP,
          productType: 'Home > Drinkware',
        }),
      ]),
    ),
    store,
    { merchantId: OTHER, sourceFeed: 'test:feed-2', now: new Date('2026-11-26T13:00:00.000Z') },
  );
  await publishCatalogue(db, { now: new Date('2026-11-26T13:05:00.000Z') });

  const page = await catalogue.list({ limit: 100 });
  assert.ok(
    page.items.every((item) => item.brand !== 'Contoso'),
    'a pending merchant is in the database and not in the catalogue',
  );
  const search = await catalogue.list({ q: 'contoso secret' });
  assert.deepEqual(search.items, [], 'and cannot be found by searching for it either');
});

test('a product page does not link an offer whose merchant approval was withdrawn', async () => {
  const { db, catalogue } = await world({ products: 2, approveOther: true });
  const first = (await catalogue.list()).items[0];
  const before = await catalogue.bySlug(first.slug);
  assert.ok(before.offers.length >= 1);

  // Approval withdrawn AFTER publication. The published row is untouched.
  await db
    .prepare("UPDATE catalog_merchant SET relationship = 'suspended' WHERE id = ?")
    .bind(MERCHANT)
    .run();

  const after = await catalogue.bySlug(first.slug);
  assert.equal(
    after.offers.length,
    0,
    'an offer row outlives the publication that included it; the approval gate is re-checked on read',
  );
});

test('an inactive offer disappears from a product page without the page disappearing', async () => {
  const { db, catalogue } = await world({ products: 2 });
  const first = (await catalogue.list()).items[0];
  await db
    .prepare("UPDATE catalog_merchant_offer SET state = 'inactive', inactive_since = ?")
    .bind('2026-11-26T14:00:00.000Z')
    .run();

  const detail = await catalogue.bySlug(first.slug);
  assert.ok(detail, 'the published product is still published');
  assert.equal(detail.offers.length, 0, 'but it has nothing to buy right now');
});

/* ──────────────────────── listing behaviour ──────────────────────── */

test('a listing is paginated and totals the whole match, not the page', async () => {
  const { catalogue } = await world({ products: 10 });
  const page = await catalogue.list({ limit: 4, offset: 0 });
  assert.equal(page.items.length, 4);
  assert.equal(page.total, 10);
  assert.equal(page.limit, 4);

  const second = await catalogue.list({ limit: 4, offset: 4 });
  assert.equal(second.items.length, 4);
  const ids = new Set([...page.items, ...second.items].map((i) => i.productId));
  assert.equal(ids.size, 8, 'pages do not overlap');
});

test('a limit is clamped rather than obeyed', async () => {
  const { catalogue } = await world({ products: 3 });
  assert.equal((await catalogue.list({ limit: 100000 })).limit, 100);
  assert.equal((await catalogue.list({ limit: 0 })).limit, 1);
  assert.equal((await catalogue.list({ limit: Number.NaN })).limit, 48);
  assert.equal((await catalogue.list({ offset: -5 })).offset, 0);
});

test('a category filter matches descendants but not merely similar names', async () => {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?, ?, 'test', 'approved')",
    )
    .bind(MERCHANT, 'Northwind Trading')
    .run();
  const store = new D1OfferStore(db);
  await importFeedArchive(
    zipOf(
      buildFeed([
        row(1, { productType: 'Home > Drinkware' }),
        row(2, { productType: 'Home > Drinkware > Travel Mugs' }),
        row(3, { productType: 'Homeware > Other' }),
      ]),
    ),
    store,
    { merchantId: MERCHANT, sourceFeed: 'test:feed', now: new Date('2026-11-26T12:00:00.000Z') },
  );
  await publishCatalogue(db, { now: new Date('2026-11-26T12:05:00.000Z') });
  const catalogue = new PublicCatalogue(db);

  const home = await catalogue.list({ category: 'home' });
  assert.equal(home.total, 2, 'home and its descendant, and NOT homeware');

  const exact = await catalogue.list({ category: 'home/drinkware/travel-mugs' });
  assert.equal(exact.total, 1);
});

test('search folds the query the same way the stored text was folded', async () => {
  const { catalogue } = await world({ products: 4 });
  const found = await catalogue.list({ q: '  NORTHWIND   Item 2 ' });
  assert.equal(found.total, 1, 'case, spacing and punctuation must not matter');
  assert.equal(found.items[0].title, 'Northwind Item 2');
});

test('EVERY TERM MUST MATCH, and the order does not matter', async () => {
  /*
   * A single LIKE over the whole phrase meant "northwind travel mug" found
   * nothing, because the stored text reads "northwind trading travel mug 1"
   * and those words are not contiguous. Measured on the staging site: 0
   * results for a query that should have returned five.
   */
  const { catalogue } = await world({ products: 4 });
  const exact = await catalogue.list({ q: 'Northwind Item 2' });
  assert.equal(exact.total, 1);

  // Words the title separates, and in the wrong order.
  assert.equal((await catalogue.list({ q: 'item northwind' })).total, 4, 'order must not matter');
  assert.equal((await catalogue.list({ q: '2 northwind' })).total, 1, 'gaps must not matter');

  // A term that is absent still excludes.
  assert.equal(
    (await catalogue.list({ q: 'northwind contoso' })).total,
    0,
    'every term must match',
  );
});

test('a search for a LIKE wildcard searches for the characters, not for everything', async () => {
  const { catalogue } = await world({ products: 5 });
  const page = await catalogue.list({ q: '%' });
  assert.equal(page.total, 0, 'an unescaped % would have matched the entire catalogue');
  const underscore = await catalogue.list({ q: '_' });
  assert.equal(underscore.total, 0);
});

test('CHEAPEST SORT DOES NOT LEAD WITH PRODUCTS THAT HAVE NO PRICE', async () => {
  /*
   * Most products have no verified delivered cost, and SQLite sorts NULL
   * first — so "cheapest" would otherwise open with every product whose price
   * is unknown, which reads as a list of free things.
   */
  const { db, catalogue } = await world({ products: 4 });
  const live = await catalogue.liveGeneration();
  await db
    .prepare(
      `UPDATE catalog_published_product SET from_price_minor = 2500, from_currency = 'USD'
        WHERE slug = (SELECT slug FROM catalog_published_product
                       WHERE last_generation IS NULL ORDER BY slug LIMIT 1)`,
    )
    .run();
  assert.ok(live !== null);

  const page = await catalogue.list({ sort: 'cheapest' });
  assert.equal(page.items[0].fromPrice.amountMinor, 2500, 'the only priced product leads');
  assert.equal(page.items[1].fromPrice, null);
});

test('freshest sort leads with the most recently verified product', async () => {
  const { db, catalogue } = await world({ products: 3 });
  await db
    .prepare(
      `UPDATE catalog_published_product SET data_verified_at = '2026-11-27T00:00:00.000Z'
        WHERE slug = (SELECT slug FROM catalog_published_product
                       WHERE last_generation IS NULL ORDER BY slug DESC LIMIT 1)`,
    )
    .run();
  const page = await catalogue.list({ sort: 'freshest' });
  assert.equal(page.items[0].dataVerifiedAt, '2026-11-27T00:00:00.000Z');
});

/* ──────────────────────── product detail ──────────────────────── */

test('a product page carries its offers, freshness and price history', async () => {
  const { catalogue } = await world({ products: 3 });
  const first = (await catalogue.list()).items[0];
  const detail = await catalogue.bySlug(first.slug);

  assert.equal(detail.slug, first.slug);
  assert.equal(detail.offers.length, 1);
  assert.equal(detail.offers[0].merchantName, 'Northwind Trading');
  assert.equal(detail.offers[0].itemPrice.amountMinor, 1999);
  assert.ok(detail.dataVerifiedAt, 'freshness is shown, not inferred');
  assert.equal(detail.priceHistory.length, 1, 'the opening entry from the first import');
});

test('a DELIVERED TOTAL appears only when every component is verified', async () => {
  const { db, catalogue } = await world({ products: 2 });
  const first = (await catalogue.list()).items[0];

  const unverified = await catalogue.bySlug(first.slug);
  assert.equal(
    unverified.offers[0].deliveredTotal,
    null,
    'no partial sums: an estimated total is the failure this project exists to avoid',
  );
  assert.equal(unverified.offers[0].shippingVerified, false);

  // Shipping AND fees stated. Only then is there a total.
  await db
    .prepare(
      `UPDATE catalog_merchant_offer
          SET shipping_verified = 1, shipping_cost_minor = 499, shipping_destination = 'US',
              fees_verified = 1, fees_total_minor = 120`,
    )
    .run();
  const verified = await catalogue.bySlug(first.slug);
  assert.equal(verified.offers[0].deliveredTotal.amountMinor, 1999 + 499 + 120);
  assert.equal(verified.offers[0].deliveredTotal.currency, 'USD');
});

test('a destination falls back to the plain product URL when no affiliate link exists', async () => {
  const { catalogue } = await world({ products: 2 });
  const first = (await catalogue.list()).items[0];
  const detail = await catalogue.bySlug(first.slug);
  /*
   * THE PRODUCT'S OWN URL, which is what this test's name always said.
   *
   * It used to assert the merchant-level `destination_url` instead. That is
   * one url for a whole programme and cannot name a product, so preferring it
   * sent every product to a front page. The merchant-level fields remain a
   * fallback for a feed carrying no product link at all, and `affiliate_url`
   * stays impossible to store for an unapproved relationship — the CHECK sees
   * to that.
   */
  assert.equal(
    detail.offers[0].destinationUrl,
    'https://example.invalid/products/travel-mug',
    'the offer links to the product it is about',
  );
  assert.notEqual(
    detail.offers[0].destinationUrl,
    'https://northwind.invalid/shop',
    'not the one url that stands for the whole programme',
  );
});

test('an unknown slug is null, not an error and not another product', async () => {
  const { catalogue } = await world({ products: 2 });
  assert.equal(await catalogue.bySlug('no-such-product'), null);
  assert.equal(await catalogue.bySlug(''), null);
  assert.equal(await catalogue.bySlug("' OR 1=1 --"), null);
});

/* ──────────────────────── facets and summary ──────────────────────── */

test('facets count only what is actually published', async () => {
  const { catalogue } = await world({ products: 5 });
  const categories = await catalogue.categories();
  assert.equal(categories.length, 1);
  assert.equal(categories[0].slug, 'home/drinkware');
  assert.equal(categories[0].name, 'Drinkware', 'the name the merchant stated, not the slug');
  assert.equal(categories[0].count, 5);

  const brands = await catalogue.brands();
  assert.deepEqual(brands, [{ brand: 'Northwind Trading', count: 5 }]);
});

test('the summary reports the live generation, so a caller can see it move', async () => {
  const { db, catalogue } = await world({ products: 4 });
  const before = await catalogue.summary();
  assert.equal(before.products, 4);
  assert.equal(before.categories, 1);
  assert.ok(before.generation !== null);
  assert.ok(before.newestVerifiedAt);

  const store = new D1OfferStore(db);
  await importFeedArchive(
    zipOf(buildFeed(Array.from({ length: 5 }, (_, i) => row(i + 1)))),
    store,
    { merchantId: MERCHANT, sourceFeed: 'test:feed', now: new Date('2026-11-27T12:00:00.000Z') },
  );
  await publishCatalogue(db, { now: new Date('2026-11-27T12:05:00.000Z') });

  const after = await catalogue.summary();
  assert.equal(after.products, 5);
  assert.ok(after.generation > before.generation, 'and the generation advanced');
});

test('a rollback is immediately visible to the read path', async () => {
  const { db, store, catalogue, publisher } = await world({ products: 2 });
  const firstGeneration = await catalogue.liveGeneration();

  await importFeedArchive(
    zipOf(buildFeed(Array.from({ length: 4 }, (_, i) => row(i + 1)))),
    store,
    { merchantId: MERCHANT, sourceFeed: 'test:feed', now: new Date('2026-11-27T12:00:00.000Z') },
  );
  await publishCatalogue(db, { now: new Date('2026-11-27T12:05:00.000Z') });
  assert.equal((await catalogue.list()).total, 4);

  await publisher.rollbackTo(firstGeneration, {
    at: '2026-11-27T13:00:00.000Z',
    decidedBy: 'operator:owner',
  });
  const page = await catalogue.list();
  assert.equal(page.total, 2, 'the read path follows the pointer, with no cache to invalidate');
  assert.equal(page.generation, firstGeneration);
});

/* ───────────────── the watchdog's pulse, published ───────────────── */

/*
 * WHY THESE LIVE IN THE PUBLIC READ SUITE.
 *
 * The watchdog alerts on faults, so a healthy one writes nothing, so silence
 * cannot be told apart from a Worker that stopped running weeks ago. Nothing
 * inside our own infrastructure can settle that question — a monitor cannot
 * report its own death. The one thing an outside observer can read is this
 * endpoint, which is why the pulse is published here and tested here.
 */

const pulse = async (db, at, outcome = 'checked') =>
  db
    .prepare(
      `INSERT INTO catalog_watchdog_run (id, last_checked_at, conditions_open, outcome)
       VALUES (1, ?, 0, ?)
       ON CONFLICT(id) DO UPDATE SET last_checked_at = excluded.last_checked_at,
                                     outcome = excluded.outcome`,
    )
    .bind(at, outcome)
    .run();

test('the summary carries the watchdog last check', async () => {
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-12T03:41:11.000Z');

  const summary = await catalogue.summary();
  assert.equal(summary.watchdogCheckedAt, '2026-12-12T03:41:11.000Z');
  assert.equal(summary.watchdogOutcome, 'checked');
});

test('A WATCHDOG THAT HAS NEVER RUN IS NULL, NOT ABSENT', async () => {
  const { catalogue } = await world({ products: 2 });

  const summary = await catalogue.summary();
  // The KEY is present and the VALUE is null. An outside observer must be able
  // to tell "this deployment publishes no pulse" (key missing — an old build)
  // from "nothing has ever checked" (key present, null — alarming). Collapsing
  // those two is how a dead watchdog stays quiet.
  assert.ok('watchdogCheckedAt' in summary, 'the field exists even with no row');
  assert.equal(summary.watchdogCheckedAt, null);
  assert.equal(summary.watchdogOutcome, null);
});

test('a refusal is reported as a refusal, not as a check', async () => {
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-12T03:41:11.000Z', 'refused');

  // A Worker that woke, declined to run and said so is alive but not
  // watching. Reporting that as `checked` would be a lie of exactly the kind
  // this field exists to prevent.
  assert.equal((await catalogue.summary()).watchdogOutcome, 'refused');
});

test('an empty catalogue still reports the pulse', async () => {
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-12T03:41:11.000Z');
  await db.prepare('UPDATE catalog_publication_pointer SET live_generation = NULL').run();

  // No live generation is a legitimate state. It must not also silence the
  // monitor: that would turn one problem into an unmonitored one.
  const summary = await catalogue.summary();
  assert.equal(summary.generation, null);
  assert.equal(summary.products, 0);
  assert.equal(summary.watchdogCheckedAt, '2026-12-12T03:41:11.000Z');
});

test('the page that does not show the pulse can decline to read it', async () => {
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-12T03:41:11.000Z');

  const lean = await catalogue.summary({ withWatchdog: false });
  assert.equal(lean.products, 2, 'the counts are unaffected');
  assert.equal(lean.watchdogCheckedAt, null, 'and the row was not read');
  // Only an EXPLICIT false declines. Anything else reads the pulse, so a
  // caller that forgets wastes one row read instead of blinding the monitor.
  assert.equal((await catalogue.summary({})).watchdogCheckedAt, '2026-12-12T03:41:11.000Z');
  assert.equal((await catalogue.summary()).watchdogCheckedAt, '2026-12-12T03:41:11.000Z');
});

test('A COMPOUND TYPED AS ONE WORD FINDS THE SPACED TITLE', async () => {
  /*
   * Measured on production: "power bank" returned 10 products and
   * "powerbank" returned 0, while the catalogue held "Anker 733 Power Bank
   * (GaNPrime PowerCore 65W)".
   *
   * One word is how most people type it, and the compound/spaced split is a
   * coin toss the shopper is not party to — powerbank, soundbar, earbuds,
   * webcam, keycap are each written both ways by the merchants themselves.
   * A search box that returns nothing for the commonest spelling of a
   * product it stocks is the decorative control this project refuses to
   * ship, just slower to notice than an empty one.
   */
  const { catalogue } = await world({ products: 4 });

  // The fixture's titles read "Northwind Item N" — two words, like
  // "Power Bank" is two words on the live catalogue.
  const spaced = await catalogue.list({ q: 'northwind item' });
  assert.ok(spaced.total > 0, 'the spaced spelling must work, as it always did');
  assert.equal(
    (await catalogue.list({ q: 'northwinditem' })).total,
    spaced.total,
    'and the compound spelling must find exactly the same products',
  );

  // De-spacing joins words that were adjacent. It may not become a prefix
  // match, so a word that is merely similar still finds nothing.
  assert.equal((await catalogue.list({ q: 'northwinditemz' })).total, 0);
});

test('OBSERVED HIGHS COME FROM WHAT WAS PAYABLE, NEVER FROM THE LIST PRICE', async () => {
  /*
   * This is the hinge of the whole price-basis distinction. If the
   * merchant's own list price could satisfy it, every claimed reduction
   * would validate itself and the 110/45 split would be decoration.
   *
   * So the fixture states a list price well above anything ever charged,
   * and the reader must ignore it completely.
   */
  const { db, catalogue } = await world({ products: 2 });
  const first = (await catalogue.list()).items[0];

  await db.prepare(`UPDATE catalog_merchant_offer SET list_price_minor = 99999`).run();

  const only = await catalogue.observedHighs([first.productId]);
  const seen = only.get(first.productId);
  assert.ok(seen, 'the opening import is history, so there is something to read');
  assert.equal(seen.minor, 1999, 'the payable price, not the 99999 the merchant asserts');
  assert.ok(seen.at, 'and the date it was payable');
});

test('the highest payable price wins, with the date that price was seen', async () => {
  const { db, catalogue } = await world({ products: 2 });
  const first = (await catalogue.list()).items[0];
  const offer = await db
    .prepare(
      `SELECT o.id AS id FROM catalog_merchant_offer o
         JOIN catalog_product_offer po ON po.offer_id = o.id
        WHERE po.product_id = ?`,
    )
    .bind(first.productId)
    .first();

  /*
   * History is UNIQUE (offer_id, import_run_id) — one snapshot per offer
   * per import, which is the right constraint and means a test cannot fake
   * two observations under one run. So each price gets its own run, as it
   * would in life.
   */
  for (const [price, at, runId] of [
    [2999, '2026-11-01T00:00:00.000Z', 'run-nov-01'],
    [2499, '2026-11-15T00:00:00.000Z', 'run-nov-15'],
  ]) {
    await db
      .prepare(
        `INSERT INTO catalog_import_run
           (id, merchant_id, source_feed, content_sha256, started_at, status)
         VALUES (?, ?, 'test:feed', ?, ?, 'applied')`,
      )
      .bind(runId, MERCHANT, runId.padEnd(64, '0'), at)
      .run();
    await db
      .prepare(
        `INSERT INTO catalog_offer_price_history
           (offer_id, import_run_id, observed_at, list_price_minor, sale_price_minor, currency, availability)
         VALUES (?, ?, ?, 3499, ?, 'USD', 'in_stock')`,
      )
      .bind(offer.id, runId, at, price)
      .run();
  }

  const seen = (await catalogue.observedHighs([first.productId])).get(first.productId);
  assert.equal(seen.minor, 2999, 'the highest payable price we recorded');
  assert.equal(seen.at, '2026-11-01T00:00:00.000Z', 'and when we recorded it');
});

test('a product with no history yields no observation, rather than a zero', async () => {
  const { catalogue } = await world({ products: 2 });
  const none = await catalogue.observedHighs(['gtin:does-not-exist']);
  assert.equal(none.size, 0, 'absent, not an entry claiming 0');
  assert.equal((await catalogue.observedHighs([])).size, 0);
});

/*
 * Siblings are offered from the family DECISION, never from a title match
 * at read time, so a reviewer's correction decides what a visitor is shown.
 */
async function withFamily(db, rows) {
  for (const [productId, subject, value] of rows) {
    await db
      .prepare(
        `INSERT INTO catalog_classification_override
           (id, subject, product_id, source_value, normalised_value, basis, evidence,
            rules_version, reason_code, review_state, decided_by, decided_at)
         VALUES (?,?,?,?,?,?, 'fixture', 'variant-v1', 'variant_colour_suffix',
                 'automatic', 'rule:variant-v1', '2026-12-21T00:00:00.000Z')`,
      )
      .bind(
        `${subject}:${productId}`,
        subject,
        productId,
        'fixture title',
        value,
        value === null ? 'unresolved' : 'rule',
      )
      .run();
  }
}

async function publishedIds(db) {
  const rows = await db
    .prepare(`SELECT product_id FROM catalog_published_product ORDER BY slug`)
    .all();
  return rows.results.map((row) => row.product_id);
}

test('the same product in another colour is offered, with the colour named', async () => {
  const { db, catalogue } = await world({ products: 3 });
  const [first, second, third] = await publishedIds(db);
  await withFamily(db, [
    [first, 'family', 'Shared Family'],
    [first, 'variant', 'Gloss Blue'],
    [second, 'family', 'Shared Family'],
    [second, 'variant', 'Matte Black'],
    [third, 'family', 'A Different Family'],
    [third, 'variant', 'Gloss White'],
  ]);

  const siblings = await catalogue.variantSiblings(first);
  assert.deepEqual(
    siblings.map((entry) => entry.variant),
    ['Matte Black'],
    'the other colour of the SAME family, and nothing from another family',
  );
  assert.equal(siblings[0].productId, second);
  assert.ok(siblings[0].slug.length > 0, 'a link needs somewhere to go');
});

test('A PRODUCT IS NEVER ITS OWN SIBLING', async () => {
  const { db, catalogue } = await world({ products: 2 });
  const [first] = await publishedIds(db);
  await withFamily(db, [
    [first, 'family', 'Lonely Family'],
    [first, 'variant', 'Gloss Blue'],
  ]);
  assert.deepEqual(await catalogue.variantSiblings(first), []);
});

test('AN UNRESOLVED FAMILY OFFERS NOTHING, RATHER THAN GUESSING', async () => {
  /*
   * 128 of the 212 live products state no colour at the end of their
   * title. Falling back to a title match for those is how "5K" and "10K"
   * power banks become the same product in two finishes — a lie about
   * what the visitor would receive.
   */
  const { db, catalogue } = await world({ products: 3 });
  const ids = await publishedIds(db);
  await withFamily(db, [
    [ids[0], 'family', null],
    [ids[1], 'family', null],
  ]);
  assert.deepEqual(await catalogue.variantSiblings(ids[0]), []);
});

test('THE SCHEMA FORBIDS A REJECTED DECISION FROM CARRYING A VALUE', async () => {
  /*
   * THIS IS THE GUARANTEE THE SIBLING READER ACTUALLY RESTS ON, and a
   * mutation control is what found that out: deleting the reader's own
   * `review_state <> 'rejected'` filter broke no test, because a rejected
   * row can hold no value to match against in the first place.
   *
   * So the filter is a second line of defence, not the first, and the
   * first one belongs here where it can be seen. If this CHECK is ever
   * relaxed, the reader's filter becomes load-bearing and this test is
   * the thing that says so.
   */
  const { db } = await world({ products: 2 });
  const [first] = await publishedIds(db);
  await assert.rejects(
    db
      .prepare(
        `INSERT INTO catalog_classification_override
           (id, subject, product_id, source_value, normalised_value, basis, evidence,
            rules_version, reason_code, review_state, decided_by, decided_at)
         VALUES ('family:x', 'family', ?, 't', 'Smuggled Family', 'review', 'e',
                 'variant-v1', 'r', 'rejected', 'reviewer', '2026-12-21T00:00:00.000Z')`,
      )
      .bind(first)
      .run(),
    'a rejected decision with a value must be refused by the database itself',
  );
});

test("A REVIEWER'S REJECTION REMOVES A SIBLING FROM THE PAGE", async () => {
  const { db, catalogue } = await world({ products: 3 });
  const [first, second] = await publishedIds(db);
  await withFamily(db, [
    [first, 'family', 'Shared Family'],
    [first, 'variant', 'Gloss Blue'],
    [second, 'family', 'Shared Family'],
    [second, 'variant', 'Matte Black'],
  ]);
  assert.equal((await catalogue.variantSiblings(first)).length, 1, 'offered before the rejection');

  await db
    .prepare(
      `UPDATE catalog_classification_override SET review_state='rejected', normalised_value=NULL
        WHERE subject='family' AND product_id=?`,
    )
    .bind(second)
    .run();
  assert.deepEqual(
    await catalogue.variantSiblings(first),
    [],
    'a rejected family decision may not put a link on the page',
  );
});

test('A SIBLING WITH NO COLOUR NAME IS DROPPED, because the name is the link', async () => {
  const { db, catalogue } = await world({ products: 3 });
  const [first, second] = await publishedIds(db);
  await withFamily(db, [
    [first, 'family', 'Shared Family'],
    [first, 'variant', 'Gloss Blue'],
    [second, 'family', 'Shared Family'],
    [second, 'variant', null],
  ]);
  assert.deepEqual(
    await catalogue.variantSiblings(first),
    [],
    '"also available in —" is not a link anybody can act on',
  );
});

/* ───────────── the correction layer reaches the listings ───────────── */

/*
 * A LISTING THAT IGNORES THE CORRECTION CONTRADICTS THE PRODUCT'S OWN PAGE.
 *
 * Measured on production, 2026-12-27: the bracelet
 * gtin:00194644364342 carried an override moving it from the feed's
 * "home-theater-projectors" to "accessories" with reason
 * category_accessory_misfiled. Its detail page said
 * "Products > Accessories" and linked /products/category/accessories —
 * and that listing did not contain it, while the projector listing did.
 */
async function setCategory(db, productId, value, reviewState = 'automatic') {
  await db
    .prepare(
      `INSERT INTO catalog_classification_override
         (id, subject, product_id, source_value, normalised_value, basis, evidence,
          rules_version, reason_code, review_state, decided_by, decided_at)
       VALUES (?, 'category', ?, 'from-the-feed', ?, ?, 'fixture', 'classify-v1',
               'category_accessory_misfiled', ?, 'rule:classify-v1',
               '2026-12-27T00:00:00.000Z')
       ON CONFLICT (subject, product_id) DO UPDATE SET
         normalised_value = excluded.normalised_value,
         basis = excluded.basis,
         review_state = excluded.review_state`,
    )
    .bind(
      `category:${productId}`,
      productId,
      value,
      value === null ? 'unresolved' : 'rule',
      reviewState,
    )
    .run();
}

async function clearCategory(db, productId) {
  await db
    .prepare(
      `DELETE FROM catalog_classification_override
        WHERE subject = 'category' AND product_id = ?`,
    )
    .bind(productId)
    .run();
}

/** The feed's own slug for every fixture row, before any correction. */
async function feedCategory(db, productId) {
  const row = await db
    .prepare(`SELECT category_slug FROM catalog_published_product WHERE product_id = ?`)
    .bind(productId)
    .first();
  return row?.category_slug ?? null;
}

test('A CORRECTED PRODUCT IS LISTED UNDER THE CORRECTION, NOT THE FEED', async () => {
  const { db, catalogue } = await world({ products: 4 });
  const ids = await publishedIds(db);
  const moved = ids[0];
  const from = await feedCategory(db, moved);
  assert.notEqual(from, null, 'the fixture must start in a category for this to mean anything');

  await setCategory(db, moved, 'accessories');

  const corrected = await catalogue.list({ category: 'accessories' });
  assert.deepEqual(
    corrected.items.map((item) => item.productId),
    [moved],
    'the corrected listing holds it',
  );

  const original = await catalogue.list({ category: from });
  assert.ok(
    !original.items.some((item) => item.productId === moved),
    'and the feed\u2019s listing no longer does',
  );

  const detail = await catalogue.bySlug(corrected.items[0].slug);
  assert.equal(
    detail.categorySlug,
    'accessories',
    'the page and the listing must name the same category \u2014 that is the whole bug',
  );
});

test('AN UNRESOLVED DECISION PUBLISHES NOTHING, it does not fall back to the feed', async () => {
  /*
   * The override table's own rule. A NULL normalised_value means the rules
   * reached no conclusion; answering with the value the rules declined to
   * endorse is exactly what the table exists to prevent.
   */
  const { db, catalogue } = await world({ products: 4 });
  const ids = await publishedIds(db);
  const unresolved = ids[0];
  const from = await feedCategory(db, unresolved);

  await setCategory(db, unresolved, null);

  const original = await catalogue.list({ category: from });
  assert.ok(
    !original.items.some((item) => item.productId === unresolved),
    'it is not in the feed\u2019s category',
  );
  const uncategorised = await catalogue.uncategorised();
  assert.ok(uncategorised >= 1, 'it is counted as having no category at all');
});

test('WITH NO DECISION THE FEED STANDS, because nobody has ruled yet', async () => {
  /*
   * A product published in the hours between its import and the next
   * classifier run has no override row. Treating that as "no category"
   * would empty the hubs twice a day.
   */
  const { db, catalogue } = await world({ products: 4 });
  const ids = await publishedIds(db);
  const untouched = ids[0];
  const from = await feedCategory(db, untouched);
  await clearCategory(db, untouched);

  const listed = await catalogue.list({ category: from });
  assert.ok(
    listed.items.some((item) => item.productId === untouched),
    'the feed\u2019s value is still the answer',
  );
});

test('A REJECTED DECISION RESTORES THE FEED, because the reviewer said so', async () => {
  const { db, catalogue } = await world({ products: 4 });
  const ids = await publishedIds(db);
  const product = ids[0];
  const from = await feedCategory(db, product);

  await setCategory(db, product, null, 'rejected');

  const listed = await catalogue.list({ category: from });
  assert.ok(
    listed.items.some((item) => item.productId === product),
    'a rejected correction is not a correction',
  );
});

test('THE HUB COUNTS AND THE LISTING AGREE AFTER A CORRECTION', async () => {
  /*
   * The hub prints a number beside each category. If it counted the feed's
   * value while the listing filtered on the corrected one, the hub would
   * promise products a visitor cannot find.
   */
  const { db, catalogue } = await world({ products: 4 });
  const ids = await publishedIds(db);
  await setCategory(db, ids[0], 'accessories');

  const hub = await catalogue.categories();
  for (const entry of hub) {
    const listed = await catalogue.list({ category: entry.slug, limit: 100 });
    assert.equal(typeof entry.count, 'number', 'the hub entry states a count');
    assert.equal(listed.total, entry.count, `the hub and the listing disagree for ${entry.slug}`);
  }
  const accessories = hub.find((entry) => entry.slug === 'accessories');
  assert.ok(accessories, 'the corrected category appears on the hub');
});

/*
 * ONE CATEGORY, ONE CHIP — and the day the hub printed three.
 *
 * Measured on production on 27 December 2026, hours after the correction
 * shipped: `/products` rendered "Accessories (3)", "Accessories (14)" and
 * "Accessories (1)" as three consecutive chips, all linking to the same URL.
 * They add to 18, which is the true count, so nothing was invented — the one
 * category had been split into three by the FEED value its products came
 * from: 14 already filed as accessories, 3 with no feed category at all, and
 * one bracelet corrected out of home-theater-projectors.
 *
 * The cause was a name collision in this file's own SQL. The grouped query
 * aliased the corrected expression `AS category_slug` — and `category_slug`
 * is also a real column on catalog_published_product, holding the feed's
 * value. SQLite bound GROUP BY to the column, not to the alias, so the hub
 * grouped by exactly the value the correction exists to replace.
 *
 * The test above this one did not catch it because it corrects a single
 * product: one product cannot be split into two groups. It takes two
 * products arriving at one category from DIFFERENT feed values, which is the
 * ordinary case in production and was absent from the fixtures.
 */
test('A CATEGORY APPEARS ONCE, however many feed values its products came from', async () => {
  const { db, catalogue } = await world({ products: 4 });
  const ids = await publishedIds(db);

  /*
   * Two products reaching one category from two DIFFERENT starting points.
   * The fixture gives every row the same productType, so one is moved first
   * — otherwise this test passes without exercising anything, which is how
   * the bug reached production in the first place.
   */
  await db
    .prepare(`UPDATE catalog_published_product SET category_slug = ? WHERE product_id = ?`)
    .bind('home-theater-projectors', ids[1])
    .run();

  const fromA = await feedCategory(db, ids[0]);
  const fromB = await feedCategory(db, ids[1]);
  assert.notEqual(fromA, fromB, 'the two products must start under different feed values');

  await setCategory(db, ids[0], 'accessories');
  await setCategory(db, ids[1], 'accessories');

  const hub = await catalogue.categories();
  const accessories = hub.filter((entry) => entry.slug === 'accessories');
  assert.equal(
    accessories.length,
    1,
    `accessories appears ${accessories.length} times: ${JSON.stringify(hub)}` +
      ` (the two products came from ${fromA} and ${fromB})`,
  );
  assert.equal(accessories[0].count, 2, 'and it counts both of them');

  /* No category may appear twice, whatever the feed called its members. */
  const slugs = hub.map((entry) => entry.slug);
  assert.equal(new Set(slugs).size, slugs.length, `duplicate chips: ${slugs.join(', ')}`);

  /* And every chip must still agree with the listing it links to. */
  for (const entry of hub) {
    const listed = await catalogue.list({ category: entry.slug, limit: 100 });
    assert.equal(listed.total, entry.count, `the hub and the listing disagree for ${entry.slug}`);
  }
});

/* ───────── open alerts: what survives the gap between two samples ───────── */

async function raise(db, key, severity, resolvedAt = null) {
  await db
    .prepare(
      `INSERT INTO catalog_alert
         (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail)
       VALUES (?, 'missed_cron', ?, '2026-12-27T01:00:00.000Z', '2026-12-27T01:00:00.000Z', 1, ?, 'd')`,
    )
    .bind(key, severity, resolvedAt)
    .run();
}

test('THE SUMMARY COUNTS OPEN ALERTS, which is what a late sample can still see', async () => {
  /*
   * The external observer's cron says hourly; its measured median gap on
   * 27 December 2026 was 8.3 hours. The watchdog outage of 26-27 December
   * lasted 2h05m and fell entirely between two samples, so a check reading
   * only `watchdogCheckedAt` could not have seen it and did not.
   *
   * An open alert row is different in kind: it stays open until something
   * resolves it, so a sample taken six hours late still finds it.
   */
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-27T04:41:11.000Z');
  await raise(db, 'watchdog-silent', 'critical');
  await raise(db, 'identity-swapped:a->b', 'warning');
  await raise(db, 'permission-stale-old', 'warning', '2026-12-19T00:00:00.000Z');

  const summary = await catalogue.summary();
  assert.equal(summary.openAlerts, 2, 'a resolved episode is not open');
  assert.equal(summary.openCriticalAlerts, 1);
});

test('A HEALTHY PIPELINE REPORTS ZERO, not a missing field', async () => {
  /*
   * Zero and absent must stay distinguishable for the same reason the pulse
   * does: an absent field means an older Worker is live, and the observer has
   * silently stopped being able to see this at all.
   */
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-27T04:41:11.000Z');

  const summary = await catalogue.summary();
  assert.ok('openAlerts' in summary, 'the key exists on a healthy pipeline');
  assert.equal(summary.openAlerts, 0);
  assert.equal(summary.openCriticalAlerts, 0);
});

test('THE COUNTS CARRY NO KEY, KIND OR DETAIL', async () => {
  /*
   * "Two faults are open, one critical" tells an outsider the site has a
   * problem and nothing about what it is. That is the amount an external
   * monitor needs and the most a public endpoint should give.
   */
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-27T04:41:11.000Z');
  await raise(db, 'identity-swapped:gtin:00194644296049->gtin:00194644035815', 'warning');

  const summary = await catalogue.summary();
  const serialised = JSON.stringify(summary);
  for (const leak of ['identity-swapped', 'gtin:', 'missed_cron', 'detail']) {
    assert.ok(!serialised.includes(leak), `${leak} must not reach a public response`);
  }
  assert.equal(summary.openAlerts, 1);
});

test('A CALLER THAT SKIPS THE PULSE GETS ZERO COUNTS, not a second query', async () => {
  const { db, catalogue } = await world({ products: 2 });
  await raise(db, 'watchdog-silent', 'critical');

  const summary = await catalogue.summary({ withWatchdog: false });
  assert.equal(summary.openAlerts, 0);
  assert.equal(summary.watchdogCheckedAt, null);
});

test('AN INCIDENT THAT OPENED AND CLOSED BETWEEN SAMPLES IS STILL COUNTED', async () => {
  /*
   * The case the open count cannot see, and the reason this field exists.
   *
   * The watchdog outage of 26-27 December lasted 2h05m. The external
   * observer's measured median gap is 8.3 hours, so by the time it looked
   * the fault had resolved and `openAlerts` was back to zero — the outage
   * invisible from outside for the second time.
   *
   * A resolved row is kept, so counting the last day's rows finds it anyway.
   */
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-27T04:41:11.000Z');

  const recent = new Date(Date.now() - 2 * 3600_000).toISOString();
  await db
    .prepare(
      `INSERT INTO catalog_alert
         (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail)
       VALUES ('watchdog-silent', 'missed_cron', 'critical', ?, ?, 2, ?, 'd')`,
    )
    .bind(recent, recent, recent)
    .run();

  const summary = await catalogue.summary();
  assert.equal(summary.openAlerts, 0, 'it really did resolve');
  assert.equal(summary.incidentsLastDay, 1, 'and the outage is still visible from outside');
});

test('AN OLD INCIDENT FALLS OUT OF THE WINDOW', async () => {
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-27T04:41:11.000Z');

  const old = new Date(Date.now() - 30 * 3600_000).toISOString();
  await db
    .prepare(
      `INSERT INTO catalog_alert
         (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail)
       VALUES ('ancient', 'missed_cron', 'warning', ?, ?, 1, ?, 'd')`,
    )
    .bind(old, old, old)
    .run();

  const summary = await catalogue.summary();
  assert.equal(summary.incidentsLastDay, 0, 'a day means a day, or the number never falls');
});

test('THE SUMMARY QUERY IS NOT SILENTLY TRUNCATED BY A BACKTICK', async () => {
  /*
   * The SQL lives in a template literal. A backtick anywhere inside it —
   * including inside a comment written to explain the SQL — ENDS the literal,
   * and what follows is parsed as code. That happened while writing this
   * field: the file stopped compiling, which was the lucky outcome. A
   * backtick placed where the remainder still parsed would have shipped a
   * truncated query instead.
   *
   * Asserting every field arrives is how a truncated SELECT gets caught by a
   * test rather than by a monitor that silently reports nothing.
   */
  const { db, catalogue } = await world({ products: 2 });
  await pulse(db, '2026-12-27T04:41:11.000Z');

  const summary = await catalogue.summary();
  for (const field of [
    'generation',
    'products',
    'categories',
    'brands',
    'newestVerifiedAt',
    'watchdogCheckedAt',
    'watchdogOutcome',
    'openAlerts',
    'openCriticalAlerts',
    'incidentsLastDay',
  ]) {
    assert.ok(field in summary, `${field} is missing — the SELECT may be truncated`);
  }
});

test('A HEALTHY CHECK THAT CHANGED NOTHING STILL MOVES THE CHECKED CLOCK', async () => {
  /*
   * The 24 December false alarm, as a test.
   *
   * `data_verified_at` only advances when a publication happens, and a
   * publication only happens when the merchant's feed differs. Measured over
   * 21-27 December 2026 this merchant changed about once a day while the
   * runner checked twice, and on 24 December it did not change at all: the
   * verified clock stood still for 36 HOURS while the pipeline ran four
   * times without fault. The external heartbeat's limit is 26 hours. It
   * failed, and emailed, about nothing.
   */
  const { db, catalogue } = await world({ products: 2 });

  const before = await catalogue.summary();
  const published = before.newestVerifiedAt;

  await db
    .prepare(
      `INSERT INTO catalog_sync_cycle (id, started_at, finished_at, trigger, outcome, detail)
       VALUES ('c-late', '2026-12-27T02:17:12.000Z', '2026-12-27T02:17:40.000Z',
               'scheduled', 'ran', 'publication skipped: catalogue_unchanged')`,
    )
    .run();

  const after = await catalogue.summary();
  assert.equal(after.newestVerifiedAt, published, 'nothing was republished, so this must not move');
  assert.equal(
    after.catalogueCheckedAt,
    '2026-12-27T02:17:12.000Z',
    'but the check happened, and that is what a freshness monitor needs',
  );
});

test('A FAILED CYCLE DOES NOT COUNT AS A CHECK', async () => {
  /*
   * The same bug in the opposite direction, and the worse one: a run that
   * failed advancing the clock would read as health, and the monitor would
   * go quiet exactly when it should not.
   */
  const { db, catalogue } = await world({ products: 2 });

  for (const [id, outcome] of [
    ['c-fail', 'failed'],
    ['c-pause', 'paused'],
    ['c-broke', 'budget_exhausted'],
  ]) {
    await db
      .prepare(
        `INSERT INTO catalog_sync_cycle (id, started_at, finished_at, trigger, outcome, detail)
         VALUES (?, '2026-12-27T14:17:12.000Z', '2026-12-27T14:17:20.000Z', 'scheduled', ?, 'x')`,
      )
      .bind(id, outcome)
      .run();
  }

  const summary = await catalogue.summary();
  assert.equal(summary.catalogueCheckedAt, null, 'a run that did not succeed is not a check');
});

/* ──────────────────── the watchlist read, by slug ──────────────────── */

/*
 * `bySlugs` exists so a browser-local watchlist can ask for the CURRENT price
 * of the slugs it kept, without the site ever being told who kept them. These
 * tests are about the two ways that read could go wrong: answering for a
 * product it must not publish, and costing a statement per watched item.
 */

/** Counts statements so a cost claim about this read can be measured, not asserted. */
function counting(db) {
  const seen = [];
  return {
    statements: seen,
    prepare(sql) {
      seen.push(sql);
      return db.prepare(sql);
    },
    exec: (sql) => db.exec(sql),
    batch: (statements) => db.batch(statements),
  };
}

test('bySlugs ANSWERS FOR THE SLUGS ASKED, and for no others', async () => {
  const { catalogue } = await world({ products: 5 });
  const all = await catalogue.list();
  assert.equal(all.items.length, 5);

  const wanted = [all.items[0].slug, all.items[3].slug];
  const got = await catalogue.bySlugs(wanted);

  assert.deepEqual(
    got.map((item) => item.slug).sort(),
    [...wanted].sort(),
    'the answer is exactly the set asked for',
  );
});

test('bySlugs AGREES WITH THE LISTING about price, title and verification date', async () => {
  /*
   * THE EQUIVALENCE THAT MATTERS COMMERCIALLY. A watchlist card and a product
   * card are two reads of one fact; if they drift, a shopper watching an item
   * sees one price on their list and another on the shelf, and we have no way
   * to say which is ours.
   */
  const { catalogue } = await world({ products: 4 });
  const all = await catalogue.list();
  const byListing = new Map(all.items.map((item) => [item.slug, item]));

  /* Discriminating precondition: an equivalence over rows with nothing in
   * them proves nothing, so require the figures to exist first. */
  assert.ok(
    all.items.every((item) => item.fromItemPrice !== null),
    'the fixture must price every product, or this comparison is vacuous',
  );

  for (const watched of await catalogue.bySlugs([...byListing.keys()])) {
    const listed = byListing.get(watched.slug);
    assert.ok(listed !== undefined);
    assert.deepEqual(watched.fromItemPrice, listed.fromItemPrice, watched.slug);
    assert.equal(watched.title, listed.title, watched.slug);
    assert.equal(watched.dataVerifiedAt, listed.dataVerifiedAt, watched.slug);
    assert.equal(watched.categorySlug, listed.categorySlug, watched.slug);
    assert.equal(watched.offerCount, listed.offerCount, watched.slug);
  }
});

test('bySlugs OMITS a slug it may not publish, rather than inventing a row', async () => {
  const { catalogue } = await world({ products: 3 });
  const all = await catalogue.list();

  const got = await catalogue.bySlugs([all.items[0].slug, 'never-published-anything', '']);
  assert.deepEqual(
    got.map((item) => item.slug),
    [all.items[0].slug],
    'an unknown slug has no row here; the caller must say so itself',
  );
});

test('bySlugs OMITS a product that was published and then withdrawn', async () => {
  /*
   * The case the watchlist is actually for: a shopper saved something, and
   * the merchant stopped offering it. It must leave the answer, so the page
   * can tell them — not stay in it with a stale price.
   */
  /*
   * TWELVE, NOT THREE. Publication refuses a generation that would remove
   * more than 20% of the catalogue - a real guard against a feed that failed
   * arriving as a feed that emptied - so removing ONE product needs a
   * catalogue big enough that one is a small share of it.
   */
  const { db, store, catalogue } = await world({ products: 12 });
  const before = await catalogue.list();
  const kept = before.items[0].slug;
  const dropped = before.items[1].slug;
  const survivors = before.items.filter((item) => item.slug !== dropped);

  await importFeedArchive(
    zipOf(
      buildFeed(
        Array.from({ length: 12 }, (_, i) => i + 1)
          .filter((n) => `Northwind Item ${n}` !== before.items[1].title)
          .map((n) => row(n)),
      ),
    ),
    store,
    {
      merchantId: MERCHANT,
      sourceFeed: 'test:feed',
      now: new Date('2026-11-27T12:00:00.000Z'),
    },
  );
  const republished = await publishCatalogue(db, { now: new Date('2026-11-27T12:05:00.000Z') });
  assert.equal(republished.rejected, null, JSON.stringify(republished.rejected));

  const after = await catalogue.list();
  assert.equal(
    after.items.length,
    survivors.length,
    'the precondition: the catalogue really did shrink by exactly one',
  );

  const got = await catalogue.bySlugs([kept, dropped]);
  assert.deepEqual(
    got.map((item) => item.slug),
    [kept],
    'the withdrawn product is gone from the answer',
  );
});

test('bySlugs on an UNPUBLISHED catalogue is empty, and asks nothing of the offers', async () => {
  const db = createSqliteD1(SCHEMA);
  const spy = counting(db);
  const catalogue = new PublicCatalogue(spy);

  assert.deepEqual(await catalogue.bySlugs(['anything']), []);
  assert.ok(
    spy.statements.every((sql) => !sql.includes('catalog_merchant_offer')),
    `no generation means no offer read; saw ${JSON.stringify(spy.statements)}`,
  );
});

test('bySlugs with NO SLUGS reads nothing at all', async () => {
  const { db } = await world({ products: 2 });
  const spy = counting(db);
  const catalogue = new PublicCatalogue(spy);

  assert.deepEqual(await catalogue.bySlugs([]), []);
  assert.deepEqual(spy.statements, [], 'an empty watchlist must not touch the database');
});

test('bySlugs COSTS A BOUNDED NUMBER OF STATEMENTS, not one per watched item', async () => {
  /*
   * The reason this method exists instead of a loop over `bySlug`. D1 bills
   * rows read and this database has been exhausted once; a watchlist that
   * cost a statement per item would make the feature's cost the visitor's
   * choice rather than ours.
   */
  const { db, catalogue } = await world({ products: 8 });
  const all = await catalogue.list();
  const slugs = all.items.map((item) => item.slug);
  assert.equal(slugs.length, 8, 'the precondition: eight real slugs to ask about');

  const spy = counting(db);
  const watched = await new PublicCatalogue(spy).bySlugs([...slugs, ...slugs]);

  assert.equal(watched.length, 8, 'a repeated slug is one row, not two');
  /*
   * AND IT WAS ASKED ABOUT ONCE. The row count alone does not prove this:
   * `slug IN (?, ?)` bound to the same slug twice returns one row either
   * way, so a lost de-duplication would be invisible in the answer and
   * visible only here, in what the statement actually binds.
   */
  const lookup = spy.statements.find((sql) => sql.includes('FROM catalog_published_product'));
  assert.ok(lookup !== undefined, 'the products were looked up at all');
  assert.equal(
    (lookup.match(/\?/g) ?? []).length,
    8 + 2,
    'eight distinct slugs plus the two generation bounds, not sixteen plus two',
  );
  assert.ok(
    spy.statements.length <= 5,
    `eight watched items cost ${spy.statements.length} statements: ${JSON.stringify(spy.statements.map((s) => s.slice(0, 40)))}`,
  );
  assert.ok(
    spy.statements.length < slugs.length,
    'the whole point is that the cost does not scale with the list',
  );
});
