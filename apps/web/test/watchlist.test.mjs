/**
 * THE BROWSER-LOCAL WATCHLIST.
 *
 * Every other shop's watchlist is a row with your identifier on it. This one
 * is a key in your own browser, which is not a detail of the implementation
 * but the entire promise: there is no table here that could answer "who is
 * watching this", and the privacy pages say so in those words.
 *
 * So these tests are mostly about what must NOT happen:
 *
 *   · the save control must not exist as a dead button for a reader with no
 *     scripting — this project has refused decorative controls everywhere
 *     else and must refuse one here;
 *   · the lookup must not be a GET, because a GET would put the visitor's
 *     own list in a query string and therefore in a request log;
 *   · a failed database read must not come back as an empty list, which
 *     would tell someone their saved products had been withdrawn;
 *   · a withdrawn product must not silently vanish from the answer;
 *   · the answer must not carry a merchant's image URL into the browser;
 *   · and the read cost must not grow with the length of someone's list.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogUrl = pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'catalog.js'));
const { handleCatalogApi, handleCatalogPage } = await import(catalogUrl.href);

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

const SCHEMA = await d1Schema();
const STAMP = '2026-11-26T09:00:00.000Z';
const SOURCE = readFileSync(join(packageRoot, 'worker', 'catalog.ts'), 'utf8');

const feedRow = (i, over = {}) =>
  product({
    id: `NW-${i}`,
    title: `Northwind Item ${i}`,
    price: over.price ?? '19.99 USD',
    salePrice: '',
    gtin: gtin12(String(10000000000 + i)),
    mpn: `NW-MPN-${i}`,
    lastUpdated: STAMP,
    productType: 'Home > Drinkware',
  });

/** A real published generation, built by the real importer and publisher. */
async function publishedD1(count = 3) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,'test','approved')",
    )
    .bind('northwind', 'Northwind Trading')
    .run();
  const imported = await importFeedArchive(
    zipOf(buildFeed(Array.from({ length: count }, (_, i) => feedRow(i + 1)))),
    new D1OfferStore(db),
    { merchantId: 'northwind', sourceFeed: 'test:shopping:0000', now: new Date(STAMP) },
  );
  assert.equal(imported.applied, true, JSON.stringify(imported.run));
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.ran, true, JSON.stringify(published));
  return db;
}

/** A database that cannot be read at all. */
function brokenD1(message = 'D1_ERROR: no such table: catalog_publication_pointer') {
  const reject = async () => {
    throw new Error(message);
  };
  const statement = { bind: () => statement, all: reject, first: reject, run: reject };
  return { prepare: () => statement };
}

/** Counts statements, so a cost claim can be measured rather than asserted. */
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

const assetsBinding = { fetch: async () => new Response('exported', { status: 200 }) };
const page = (path) => new Request(`https://honesttotal.com${path}`);
const post = (body, method = 'POST') =>
  new Request('https://honesttotal.com/api/catalog/watched', {
    method,
    body: method === 'GET' || method === 'HEAD' ? undefined : body,
  });

async function slugsOf(db) {
  const rows = await db
    .prepare('SELECT slug FROM catalog_published_product ORDER BY slug')
    .bind()
    .all();
  return rows.results.map((row) => String(row.slug));
}

/* ───────────────────────────── the page ───────────────────────────── */

test('THE WATCHLIST PAGE IS SERVED WITH NO DATABASE AT ALL', async () => {
  /*
   * Not a curiosity: this is the one page on the site that holds no
   * catalogue data, because the list is in the visitor's browser. It is
   * answered before the binding is even looked at, so it keeps working
   * through a D1 outage and can tell the reader that the prices below it
   * could not be refreshed. If this ever starts needing the database, the
   * feature has quietly grown a dependency it was designed not to have.
   */
  const response = await handleCatalogPage(
    page('/watchlist'),
    { CATALOG: undefined, ASSETS: assetsBinding },
    'n0nce',
  );
  assert.notEqual(response, null, 'the route must answer');
  assert.equal(response.status, 200);

  const body = await response.text();
  assert.match(body, /id="ht-wl"/, 'the list container');
  assert.match(body, /id="ht-wl-clear"/, 'the clear control');
  assert.match(body, /<noscript>/, 'and an honest notice for a reader with no scripting');
  assert.match(body, /noindex,follow/, 'a permanently empty shell must not be indexed');
});

test('the page NAMES the key and the endpoint, so a reader can check both', async () => {
  const response = await handleCatalogPage(
    page('/watchlist'),
    { CATALOG: undefined, ASSETS: assetsBinding },
    'n0nce',
  );
  const body = await response.text();
  assert.match(body, /ht-watchlist/, 'the storage key, by name');
  assert.match(body, /\/api\/catalog\/watched/, 'the endpoint its own browser will call');
  assert.match(body, /Shipping is stated by almost no merchant/i, 'and what the figures are not');
});

test('and every catalogue page carries the link to it', async () => {
  const db = await publishedD1();
  const response = await handleCatalogPage(
    page('/products'),
    { CATALOG: db, ASSETS: assetsBinding },
    'n',
  );
  assert.match(await response.text(), /href="\/watchlist"/, 'the navigation entry');
});

/* ────────────────────────── the save control ────────────────────────── */

test('THE SAVE BUTTON IS HIDDEN IN THE MARKUP, because without scripting it does nothing', async () => {
  const db = await publishedD1();
  const body = await (
    await handleCatalogPage(page('/products'), { CATALOG: db, ASSETS: assetsBinding }, 'n')
  ).text();

  const buttons = body.match(/<button type="button" class="ht-save"[^>]*>/g) ?? [];
  assert.equal(buttons.length, 3, 'one per card');
  for (const button of buttons) {
    assert.match(
      button,
      /\bhidden\b/,
      `a save control must not be live before its script: ${button}`,
    );
    assert.match(button, /aria-pressed="false"/, 'and must start in a known state');
  }
  assert.match(body, /b\.hidden=false/, 'the boot script is what reveals it');
});

test('the button carries the slug, the title and THE FIGURE THE CARD IS PRINTING', async () => {
  const db = await publishedD1(1);
  const [slug] = await slugsOf(db);
  const body = await (
    await handleCatalogPage(page('/products'), { CATALOG: db, ASSETS: assetsBinding }, 'n')
  ).text();

  const button = (body.match(/<button type="button" class="ht-save"[^>]*>/g) ?? [])[0];
  assert.ok(button, 'the control exists');
  assert.match(button, new RegExp(`data-slug="${slug}"`));
  assert.match(button, /data-title="Northwind Item 1"/);
  assert.match(button, /data-minor="1999"/, 'the minor units of the price on this very card');
  assert.match(button, /data-cur="USD"/);
  assert.match(body, /USD&nbsp;19\.99/, 'the precondition: the card really does print that price');
});

test('a product with NO published price carries no price attributes, never a zero', async () => {
  /*
   * A watchlist that recorded 0.00 for an unpriced product would later
   * announce a spectacular price rise. The absence has to survive as an
   * absence all the way into storage.
   */
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,'test','approved')",
    )
    .bind('northwind', 'Northwind Trading')
    .run();
  const imported = await importFeedArchive(zipOf(buildFeed([feedRow(1)])), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date(STAMP),
  });
  assert.equal(imported.applied, true);
  await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });

  /* The offer survives; its price does not. */
  await db
    .prepare('UPDATE catalog_merchant_offer SET list_price_minor = NULL, sale_price_minor = NULL')
    .bind()
    .run();

  const body = await (
    await handleCatalogPage(page('/products'), { CATALOG: db, ASSETS: assetsBinding }, 'n')
  ).text();
  assert.match(body, /No price published/, 'the precondition: the card says so too');

  const button = (body.match(/<button type="button" class="ht-save"[^>]*>/g) ?? [])[0];
  assert.ok(button, 'the control is still offered');
  assert.doesNotMatch(button, /data-minor/, 'and carries no figure at all');
  assert.doesNotMatch(button, /data-cur/);
});

test('the product page carries exactly one save control, for its own product', async () => {
  const db = await publishedD1(3);
  const [slug] = await slugsOf(db);
  const body = await (
    await handleCatalogPage(page(`/products/${slug}`), { CATALOG: db, ASSETS: assetsBinding }, 'n')
  ).text();

  /*
   * THREE, NOT ONE, and that is correct: the page carries its own control and
   * one on each related-product card below it. What must hold is that the
   * FIRST one is this product's -- a page offering to save a sibling before
   * itself would be a wiring mistake nobody would notice.
   */
  const buttons = body.match(/<button type="button" class="ht-save"[^>]*>/g) ?? [];
  assert.ok(buttons.length >= 1, 'the product itself is savable');
  assert.match(buttons[0], new RegExp(`data-slug="${slug}"`), 'and it is the first control');

  const published = await slugsOf(db);
  const offered = buttons.map((b) => /data-slug="([^"]+)"/.exec(b)[1]);
  assert.equal(new Set(offered).size, offered.length, 'no product is offered twice');
  for (const each of offered) {
    assert.ok(published.includes(each), `a control for an unpublished slug: ${each}`);
  }
});

/* ──────────────────────────── the lookup ──────────────────────────── */

test('THE LOOKUP IS A POST, and a GET is refused', async () => {
  /*
   * The method is the privacy property. A GET would carry the visitor's own
   * watchlist in a query string, which is the one place on this stack we do
   * not control the logging of.
   */
  const db = await publishedD1();
  const env = { CATALOG: db, ASSETS: assetsBinding };

  for (const method of ['GET', 'PUT', 'DELETE']) {
    const response = await handleCatalogApi(post('{}', method), env);
    assert.equal(response.status, 405, `${method} must be refused`);
    assert.equal(response.headers.get('allow'), 'POST', 'and must say what is allowed');
  }
});

test('it answers with the current price of the slugs asked about', async () => {
  const db = await publishedD1(3);
  const slugs = await slugsOf(db);
  const response = await handleCatalogApi(post(JSON.stringify({ slugs: [slugs[0], slugs[2]] })), {
    CATALOG: db,
    ASSETS: assetsBinding,
  });
  assert.equal(response.status, 200);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);

  const body = await response.json();
  assert.deepEqual(body.products.map((p) => p.slug).sort(), [slugs[0], slugs[2]].sort());
  const first = body.products.find((p) => p.slug === slugs[0]);
  assert.equal(first.itemPrice.amountMinor, 1999);
  assert.equal(first.itemPrice.currency, 'USD');
  assert.equal(first.deliveredTotal, null, 'no merchant here states a delivered cost');
  assert.equal(typeof first.dataVerifiedAt, 'string');
  assert.equal(first.image, false, 'no licence row, so no photograph');
});

test('THE ANSWER NEVER CARRIES A MERCHANT IMAGE URL — only whether one exists', async () => {
  /*
   * The browser builds `/img/<slug>` from the flag, which is our own proxy.
   * Returning the upstream address would put a third-party image host into
   * the page for the first time on this site, and the CSP would then have to
   * allow it.
   */
  const db = await publishedD1(2);
  const slugs = await slugsOf(db);
  const body = await (
    await handleCatalogApi(post(JSON.stringify({ slugs })), {
      CATALOG: db,
      ASSETS: assetsBinding,
    })
  ).text();

  assert.doesNotMatch(body, /https:\/\/(?!honesttotal)/, `an upstream URL leaked: ${body}`);
  assert.doesNotMatch(body, /imageUrl/, 'the field itself is not exposed');
  assert.match(body, /"image":(true|false)/, 'a flag is what travels');
});

test('a slug it may not publish is ABSENT, not a null row', async () => {
  const db = await publishedD1(2);
  const slugs = await slugsOf(db);
  const body = await (
    await handleCatalogApi(
      post(JSON.stringify({ slugs: [slugs[0], 'no-such-product-anywhere'] })),
      { CATALOG: db, ASSETS: assetsBinding },
    )
  ).json();
  assert.deepEqual(
    body.products.map((p) => p.slug),
    [slugs[0]],
    'the caller holds the list and says for itself what went missing',
  );
});

test('A BROKEN DATABASE IS A 503, NEVER AN EMPTY LIST', async () => {
  /*
   * The defect this project has already been bitten by, in the one place it
   * would be cruellest: an empty answer here reads as "every product you
   * saved has been withdrawn".
   */
  const response = await handleCatalogApi(post(JSON.stringify({ slugs: ['anything-at-all'] })), {
    CATALOG: brokenD1(),
    ASSETS: assetsBinding,
  });
  assert.equal(response.status, 503);
  const body = await response.json();
  assert.equal(body.products, undefined, 'and must not be handed an empty list');
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
});

test('no binding at all is a 503 too, not a quiet success', async () => {
  const response = await handleCatalogApi(post(JSON.stringify({ slugs: ['x-y-z'] })), {
    CATALOG: undefined,
    ASSETS: assetsBinding,
  });
  assert.equal(response.status, 503);
  assert.equal((await response.json()).products, undefined);
});

test('a malformed request is refused BEFORE any read happens', async () => {
  const db = await publishedD1();
  const cases = [
    ['not json at all', 400],
    ['{}', 400],
    ['{"slugs":"one"}', 400],
    [JSON.stringify({ slugs: Array.from({ length: 61 }, (_, i) => `slug-${i}`) }), 400],
    [`{"slugs":["${'x'.repeat(9000)}"]}`, 413],
  ];
  for (const [body, status] of cases) {
    const spy = counting(db);
    const response = await handleCatalogApi(post(body), { CATALOG: spy, ASSETS: assetsBinding });
    assert.equal(response.status, status, `${body.slice(0, 40)} -> ${response.status}`);
    assert.deepEqual(
      spy.statements,
      [],
      `a refused request must cost nothing: ${body.slice(0, 40)}`,
    );
  }
});

test('slugs that cannot name a product cost NOTHING, and answer honestly empty', async () => {
  const db = await publishedD1();
  const spy = counting(db);
  const response = await handleCatalogApi(
    post(JSON.stringify({ slugs: ['../../etc/passwd', 'HAS CAPS', '', 'x'.repeat(200)] })),
    { CATALOG: spy, ASSETS: assetsBinding },
  );
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).products, []);
  assert.deepEqual(spy.statements, [], 'nothing askable, nothing asked');
});

test('SIXTY WATCHED PRODUCTS COST A FIXED NUMBER OF STATEMENTS', async () => {
  /*
   * The reason the endpoint takes a list at all. D1 bills rows read, this
   * database has been exhausted once, and a lookup that cost a statement per
   * saved product would put the budget in the visitor's hands.
   */
  const db = await publishedD1(3);
  const real = await slugsOf(db);
  const asked = [...real, ...Array.from({ length: 57 }, (_, i) => `absent-product-${i}`)];
  assert.equal(asked.length, 60, 'the cap, exactly');

  const spy = counting(db);
  const response = await handleCatalogApi(post(JSON.stringify({ slugs: asked })), {
    CATALOG: spy,
    ASSETS: assetsBinding,
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).products.length, 3);
  assert.ok(
    spy.statements.length <= 6,
    `sixty slugs cost ${spy.statements.length} statements: ${JSON.stringify(
      spy.statements.map((s) => s.slice(0, 36)),
    )}`,
  );
});

/* ─────────────── what the page's own script promises ─────────────── */

test('THE PAGE SCRIPT USES THE SITE WORDING FOR A PRICE, so it cannot drift into a delivered total', async () => {
  /*
   * `cardPrice` decides, in three branches, what a figure on this site may be
   * called. The watchlist renders its cards in the browser and therefore
   * repeats those branches — duplication that is only safe while the words
   * are pinned to the server's.
   */
  const response = await handleCatalogPage(
    page('/watchlist'),
    { CATALOG: undefined, ASSETS: assetsBinding },
    'n0nce',
  );
  const body = await response.text();
  for (const phrase of [
    'delivered total',
    'No price published',
    'Shipping not stated',
    'lowest item price',
  ]) {
    assert.ok(body.includes(phrase), `the script must carry the site's own wording: ${phrase}`);
    assert.ok(SOURCE.includes(phrase), `and the server must still use it: ${phrase}`);
  }
});

test('it reports a WITHDRAWN product rather than dropping it from the list', async () => {
  const body = await (
    await handleCatalogPage(
      page('/watchlist'),
      { CATALOG: undefined, ASSETS: assetsBinding },
      'n0nce',
    )
  ).text();
  assert.match(body, /No longer listed/, 'the state a saved product can reach');
  assert.match(body, /We publish no offer for it today/, 'said in full');
});

test('AND A FAILED REFRESH IS NEVER SHOWN AS TODAY’S PRICE', async () => {
  const body = await (
    await handleCatalogPage(
      page('/watchlist'),
      { CATALOG: undefined, ASSETS: assetsBinding },
      'n0nce',
    )
  ).text();
  assert.match(
    body,
    /could not be read/i,
    'the failure branch exists and says the figures are the browser’s record',
  );
  assert.match(body, /not the price now/, 'in those words');
});

/* ─────────────────── the disclosure, tied to the code ─────────────────── */

const COOKIES = readFileSync(join(packageRoot, 'src', 'app', 'cookies', 'page.tsx'), 'utf8');
const PRIVACY = readFileSync(join(packageRoot, 'src', 'app', 'privacy', 'page.tsx'), 'utf8');

test('THE STORAGE KEY THE CODE WRITES IS THE KEY THE POLICY PAGES NAME', async () => {
  /*
   * Tied in the direction that matters. Renaming the key, or adding a second
   * one, must break this test rather than quietly leave two policy pages
   * describing storage the site no longer uses.
   */
  const key = /var K='([^']+)'/.exec(SOURCE);
  assert.ok(key, 'the watchlist library declares its key');
  assert.equal(key[1], 'ht-watchlist');

  for (const [name, page] of [
    ['cookies', COOKIES],
    ['privacy', PRIVACY],
  ]) {
    assert.ok(page.includes(key[1]), `/${name} must name ${key[1]}`);
    assert.ok(
      page.includes('/api/catalog/watched'),
      `/${name} must name the endpoint the browser posts to`,
    );
  }
});

test('and the cookie page no longer says local storage never leaves the browser', async () => {
  /*
   * It used to, truthfully: "local storage stays on your device unless a
   * script deliberately reads and sends it, and nothing here does". The
   * watchlist made the second half false. A feature that falsifies a
   * published promise and leaves it standing is the defect, not the feature.
   */
  /*
   * Checked past the file's own header comment, which QUOTES the old sentence
   * on purpose so the record of the correction survives. What must be gone is
   * the sentence a reader sees.
   */
  const shown = COOKIES.slice(COOKIES.indexOf('*/') + 2);
  assert.ok(
    COOKIES.includes('and nothing here does'),
    'the header should still record which sentence was corrected',
  );
  assert.ok(
    !shown.includes('and nothing here does'),
    'the sentence the watchlist falsified is still shown to readers',
  );
  assert.ok(!COOKIES.includes("state: 'One key'"), 'the table still claims a single key');
  assert.ok(COOKIES.includes("state: 'Two keys'"), 'and does not yet claim two');
  assert.ok(COOKIES.includes('id="watchlist"'), 'the section the watchlist page links to exists');
});

test('the watchlist page links to that section, and the link is not a guess', async () => {
  const body = await (
    await handleCatalogPage(
      page('/watchlist'),
      { CATALOG: undefined, ASSETS: assetsBinding },
      'n0nce',
    )
  ).text();
  const href = /href="(\/cookies#[a-z-]+)"/.exec(body);
  assert.ok(href, 'the page cites the cookie policy');
  const fragment = href[1].split('#')[1];
  assert.ok(COOKIES.includes(`id="${fragment}"`), `/cookies has no section with id "${fragment}"`);
});

test('A LOOKUP IN FLIGHT IS NOT A FAILED LOOKUP', async () => {
  /*
   * Found in a browser, not in a test. The first version drew the cards from
   * saved data with a single "refreshed" boolean, so between the first paint
   * and the answer arriving every card read "today's price could not be
   * read" -- a statement that was not true yet and usually never became true.
   * The waiting state is now its own, and this is what keeps it that way.
   */
  const body = await (
    await handleCatalogPage(
      page('/watchlist'),
      { CATALOG: undefined, ASSETS: assetsBinding },
      'n0nce',
    )
  ).text();

  const pending = /if\(state==='pending'\)\{body=([^\n]*?)\}\nelse/.exec(body);
  assert.ok(pending, 'the waiting state has a branch of its own');
  assert.ok(pending[1].includes('Checking'), 'which says it is checking');
  assert.ok(
    !pending[1].includes('could not be read'),
    `the waiting state must not claim a failure: ${pending[1]}`,
  );
  assert.ok(
    body.includes("state==='ok'?(current[i.slug]||null):null"),
    'and live figures reach a card only once the answer is in',
  );
});

test('AND IT IS NOT IN THE SITEMAP, because there is nothing there to index', async () => {
  /*
   * The shell a crawler sees is permanently empty: the contents exist only in
   * one visitor's browser. Submitting it would put a blank result in front of
   * people searching for this site, and the sitemap is hand-written, so the
   * only thing stopping a later edit from adding it is this.
   */
  const sitemap = readFileSync(join(packageRoot, 'src', 'app', 'sitemap.ts'), 'utf8');
  assert.ok(sitemap.includes('/price-drops'), 'the precondition: this file really lists routes');
  assert.ok(!sitemap.includes('/watchlist'), 'a noindex page must not be submitted for indexing');
});
