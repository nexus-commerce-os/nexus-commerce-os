/**
 * THE IMAGE PROXY, AND THE FOUR THINGS IT WAS BUILT TO GUARANTEE.
 *
 * The founder approved proxying the merchant's photographs on four
 * conditions, and each one is a section below:
 *
 *   1. no unauthorised image is ever published;
 *   2. SSRF protection, a domain allowlist and a size limit;
 *   3. the free tier is not quietly exceeded;
 *   4. the merchant's permission is what decides, nothing else.
 *
 * WHAT IS NOT MOCKED: the database. These run the real importer and the real
 * publisher into the same SQLite harness services/catalog uses, then read
 * through the real `PublicCatalogue`. The gate being tested IS the SQL, so a
 * fixture that INSERTed rows resembling the publisher's output would be free
 * to disagree with the publisher — and a permission gate that agrees only
 * with its own fixture is not a gate.
 *
 * `fetch` and `caches` ARE stubs, because the thing under test is what this
 * Worker does with an origin's answer, including the answers a hostile origin
 * would give: a redirect, a lie about content-length, a text/html body.
 */

import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { handleProductImage, MAX_IMAGE_BYTES } = await import(
  pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'image.js')).href
);
const { IMAGE_HOSTS } = await import(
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
const STAMP = '2026-11-26T11:31:41.000Z';

/*
 * THE HOST COMES FROM THE PRODUCTION CONSTANT, not from a string typed here.
 * A test that hard-coded "cdn.shopify.com" would keep passing after somebody
 * narrowed IMAGE_HOSTS, and would then be asserting the allowlist of a
 * version of this code that no longer exists.
 */
const HOST = IMAGE_HOSTS[0];
const PHOTO = `https://${HOST}/s/files/1/0516/3761/6830/files/thing.png?v=1`;

/** A published catalogue with one product, whose offer carries `image`. */
async function publishedWith(image, { expectPublished = true } = {}) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,'test','approved')",
    )
    .bind('northwind', 'Northwind Trading')
    .run();

  const row = product({
    id: 'NW-1',
    title: 'Northwind Item 1',
    price: '19.99 USD',
    salePrice: '',
    gtin: gtin12('10000000001'),
    mpn: 'NW-MPN-1',
    lastUpdated: STAMP,
    productType: 'Home > Drinkware',
    imageLink: image,
  });

  const imported = await importFeedArchive(zipOf(buildFeed([row])), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:shopping:0000',
    now: new Date(STAMP),
  });
  assert.equal(imported.applied, true, `import did not apply: ${JSON.stringify(imported.run)}`);
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  assert.equal(published.ran, true, 'the publication did not run');
  /*
   * ASSERTED BOTH WAYS. A test that only ever checked "something published"
   * would silently pass if the guard started quarantining everything, and
   * every gate below would then be proving nothing.
   */
  assert.equal(
    published.counts.products,
    expectPublished ? 1 : 0,
    `expected ${expectPublished ? 'a published product' : 'nothing published'} for ${image}`,
  );
  return db;
}

/** The merchant's contract says images are permitted. */
async function permit(db, verdict = 'eligible', permitted = 1) {
  await db
    .prepare(
      `INSERT INTO catalog_source_permission (id, domain, verdict, terms_url, reason, audited_on, images_permitted)
       VALUES ('northwind', 'northwind.example', ?, 'https://terms.example', 'test', ?, ?)`,
    )
    .bind(verdict, STAMP, permitted)
    .run();
}

async function slugOf(db) {
  const row = await db.prepare('SELECT slug FROM catalog_published_product LIMIT 1').first();
  return String(row.slug);
}

/** A `caches.default` that records what was stored. */
function stubCaches() {
  const store = new Map();
  globalThis.caches = {
    default: {
      /*
       * KEYED BY PATH AND QUERY, the way `caches.default` keys. Keying on the
       * path alone made this stub answer any width with whichever was fetched
       * first, which is precisely the bug a size-aware cache key exists to
       * prevent — the harness would have hidden it.
       */
      async match(key) {
        const url = new URL(key.url);
        return store.get(url.pathname + url.search);
      },
      async put(key, response) {
        const url = new URL(key.url);
        store.set(url.pathname + url.search, response);
      },
    },
  };
  return store;
}

/** A stub origin. Records every URL it was asked for. */
function stubFetch(reply) {
  const asked = [];
  globalThis.fetch = async (url, init) => {
    asked.push({ url: String(url), init });
    return reply(String(url), init);
  };
  return asked;
}

const png = (bytes = 64) =>
  new Response(new Uint8Array(bytes), { status: 200, headers: { 'content-type': 'image/png' } });

const get = (path) => new Request(`https://honesttotal.com${path}`);

/* ─────────────────── 1. no unauthorised image is published ─────────────────── */

test('WITH NO PERMISSION ROW, THERE IS NO IMAGE — and no request is made', async () => {
  const db = await publishedWith(PHOTO);
  stubCaches();
  const asked = stubFetch(() => png());

  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });

  assert.equal(response.status, 404, 'an unaudited merchant has not granted anything');
  assert.equal(
    asked.length,
    0,
    'and the merchant CDN must not even be contacted — the refusal is ours, before the network',
  );
});

test('`unread` IS NOT PERMISSIVE, which is the sentence in the migration', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db, 'unread', 0);
  stubCaches();
  stubFetch(() => png());
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 404);
});

test('`quarantined` IS NOT PERMISSIVE EITHER, even with images_permitted = 1', async () => {
  /*
   * The two columns disagreeing is the state a half-finished hand edit
   * leaves behind. The verdict is the decision; the flag is a detail of it,
   * and either one withholding is enough.
   */
  const db = await publishedWith(PHOTO);
  await permit(db, 'quarantined', 1);
  stubCaches();
  stubFetch(() => png());
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 404, 'a quarantined source is a referral to a human, not a yes');
});

test('`eligible` WITH images_permitted = 0 IS STILL NO', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db, 'eligible', 0);
  stubCaches();
  stubFetch(() => png());
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 404);
});

test('ONLY eligible + 1 SERVES THE PHOTOGRAPH', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  const asked = stubFetch(() => png(128));

  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });

  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  assert.equal(asked.length, 1, 'exactly one request to the origin');
  /*
   * THE DESTINATION IS STILL THE FEED'S, and the only thing added to it is a
   * width. This used to read `asked[0].url === PHOTO`. A rendition parameter
   * made that literally false while the guarantee behind it — the proxy
   * fetches where the importer said and nowhere else — is unchanged, so the
   * assertion is now written to say that, in a form a width cannot satisfy by
   * accident.
   */
  const sent = new URL(asked[0].url);
  const feed = new URL(PHOTO);
  assert.equal(sent.origin, feed.origin, 'the origin is the feed’s');
  assert.equal(sent.pathname, feed.pathname, 'the path is the feed’s');
  for (const [name, value] of feed.searchParams) {
    assert.equal(sent.searchParams.get(name), value, `the feed’s ${name} must survive`);
  }
  const added = [...sent.searchParams.keys()].filter((name) => !feed.searchParams.has(name));
  assert.deepEqual(added, ['width'], 'a width is the only thing this proxy may add');
});

test('AN UNPUBLISHED SLUG HAS NO IMAGE, however well-permitted the merchant', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  const asked = stubFetch(() => png());
  const response = await handleProductImage(get('/img/not-a-published-slug'), { CATALOG: db });
  assert.equal(response.status, 404);
  assert.equal(asked.length, 0);
});

/* ───────────────────── 2. SSRF, allowlist and size limit ───────────────────── */

test('THE ROUTE TAKES NO URL — a visitor cannot name a destination', async () => {
  /*
   * This is the SSRF defence and it is structural, not a filter. Every
   * classic payload below is read as a SLUG, looked up, found to be no
   * published product, and answered 404 without a single fetch. There is no
   * blocklist to get wrong because there is no attacker-supplied address.
   */
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  const asked = stubFetch(() => png());

  for (const payload of [
    'http://169.254.169.254/latest/meta-data/',
    'https://honesttotal.com@evil.example/',
    'file:///etc/passwd',
    'http://localhost:8080/admin',
    'http://[::1]/',
    '../../etc/passwd',
  ]) {
    const response = await handleProductImage(get(`/img/${encodeURIComponent(payload)}`), {
      CATALOG: db,
    });
    assert.equal(response.status, 404, `${payload} must be a missing slug, not a destination`);
  }
  assert.equal(asked.length, 0, 'NOTHING was fetched for any of them');
});

test('AN INSECURE IMAGE URL NEVER REACHES THE DATABASE AT ALL', async () => {
  /*
   * MEASURED, NOT ASSUMED. This test was first written expecting the proxy
   * to be what refuses `http://`, and it failed — because the import guard
   * had already quarantined the entire feed row, so there was no published
   * product to ask for. `urlDefect` in catalog-guard.ts refuses a non-https
   * scheme, whitespace, a control character and an unparseable authority,
   * and a row with a defective image link is quarantined whole.
   *
   * That is a stronger position than the one being tested below, and it is
   * asserted here so that relaxing the import guard cannot pass unnoticed by
   * leaving the proxy as the only thing standing between a feed and a
   * fetch().
   */
  for (const insecure of [
    'http://cdn.shopify.com/photo.png',
    'ftp://cdn.shopify.com/photo.png',
    'https://cdn.shopify.com/a b.png',
  ]) {
    const db = await publishedWith(insecure, { expectPublished: false });
    const offers = await db.prepare('SELECT COUNT(*) AS n FROM catalog_merchant_offer').first();
    assert.equal(Number(offers.n), 0, `${insecure} must leave no offer behind`);
  }
});

test('A POISONED FEED CANNOT LEAVE THE ALLOWLIST', async () => {
  /*
   * These ARE stored: they are well-formed https URLs, so the import guard
   * has nothing to object to. The host allowlist is the layer that catches
   * them — including the two that are built to read as permitted at a glance,
   * a subdomain of the allowed host and the allowed host in a query string.
   */
  for (const hostile of [
    'https://evil.example/photo.png',
    'https://169.254.169.254/photo.png',
    `https://${HOST}.evil.example/photo.png`,
    `https://evil.example/?x=${HOST}`,
  ]) {
    const db = await publishedWith(hostile);
    await permit(db);
    stubCaches();
    const asked = stubFetch(() => png());
    const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
    assert.equal(response.status, 404, `${hostile} must be refused`);
    assert.equal(asked.length, 0, `${hostile} must not be fetched`);
  }
});

test('A REDIRECT IS NOT FOLLOWED — the one way an allowlist is defeated', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  const asked = stubFetch(
    () => new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/' } }),
  );

  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });

  assert.equal(response.status, 404, 'a 302 is not an image');
  assert.equal(asked.length, 1, 'and the redirect target was never requested');
  assert.equal(asked[0].init.redirect, 'manual', 'stated explicitly, not left to the default');
});

test('A DECLARED SIZE OVER THE CAP IS REFUSED BEFORE THE BODY IS READ', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  stubFetch(
    () =>
      new Response(new Uint8Array(8), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': String(MAX_IMAGE_BYTES + 1) },
      }),
  );
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 413);
});

test('AN ORIGIN THAT LIES ABOUT ITS SIZE IS STILL CAPPED', async () => {
  /*
   * content-length is a claim. This origin says 10 bytes and sends four
   * megabytes, which is what a header-only check would wave through, and is
   * how a proxy becomes somebody else's bandwidth.
   */
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  stubFetch(
    () =>
      new Response(new Uint8Array(MAX_IMAGE_BYTES + 1024), {
        status: 200,
        headers: { 'content-type': 'image/png', 'content-length': '10' },
      }),
  );
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 413, 'the bytes are counted, not trusted');
});

test('A BODY THAT IS NOT AN IMAGE IS NOT SERVED UNDER OUR ORIGIN', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  stubFetch(
    () =>
      new Response('<script>alert(1)</script>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
  );
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 404, 'serving this as ours would host their document on our name');
});

test('THE OUTGOING REQUEST CARRIES NOTHING ABOUT US OR THE READER', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  const asked = stubFetch(() => png());
  await handleProductImage(
    new Request(`https://honesttotal.com/img/${await slugOf(db)}`, {
      headers: { cookie: 'session=secret', referer: 'https://honesttotal.com/products/thing' },
    }),
    { CATALOG: db },
  );
  const sent = JSON.stringify(asked[0].init.headers);
  assert.doesNotMatch(sent, /cookie/i, 'no cookie is forwarded');
  assert.doesNotMatch(sent, /referer|referrer/i, 'and no referer tells them what is being read');
  assert.doesNotMatch(sent, /secret/, 'nothing of the reader goes upstream');
});

test('A METHOD WE DO NOT IMPLEMENT IS 405, NOT A SILENT 404', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  stubFetch(() => png());
  const response = await handleProductImage(
    new Request(`https://honesttotal.com/img/${await slugOf(db)}`, { method: 'DELETE' }),
    { CATALOG: db },
  );
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET, HEAD');
});

/* ───────────────────────── 3. staying inside the free tier ──────────────────── */

test('A SERVED IMAGE IS CACHED, AND A CACHE HIT MAKES NO SUBREQUEST', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  const stored = stubCaches();
  const asked = stubFetch(() => png(128));
  const path = `/img/${await slugOf(db)}`;

  const first = await handleProductImage(get(path), { CATALOG: db });
  assert.equal(first.status, 200);
  assert.equal(stored.size, 1, 'the response was put in the cache');

  const second = await handleProductImage(get(path), { CATALOG: db });
  assert.equal(second.status, 200);
  assert.equal(asked.length, 1, 'the second read came from the cache, not from the merchant');
});

test('THE IMAGE IS CACHED, BUT NOT FOR LONGER THAN THE LICENCE', async () => {
  /*
   * Caching is the free-tier arithmetic, not a performance nicety: every
   * proxied image is one Worker request against an account-wide 100,000 a
   * day, so a returning visitor who re-requests every picture costs as much
   * as a new one.
   *
   * BUT IT USED TO BE A YEAR, AND `immutable`. The permission that makes
   * these bytes publishable is a contract, and a contract can be withdrawn.
   * The HTML reacts at once — `licensedImages` gates every page render — so
   * what a year of `immutable` kept alive was the direct /img/<slug> address:
   * a copy already in a reader's browser, told never to revalidate. A day
   * bounds that to a day.
   */
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  stubFetch(() => png());
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  const control = response.headers.get('cache-control') ?? '';

  assert.doesNotMatch(control, /immutable/, 'immutable outlives the permission that justified it');
  const maxAge = Number(/max-age=(\d+)/.exec(control)?.[1]);
  assert.ok(Number.isFinite(maxAge), 'the response must still say how long it may be kept');
  assert.ok(maxAge > 0, 'and it must still be cached — the quota depends on it');
  assert.ok(maxAge <= 86400, `a licensed image may not be cached for ${maxAge}s`);
});

test('THE WIDTH THE PAGE ASKS FOR IS THE WIDTH THE MERCHANT IS ASKED FOR', async () => {
  /*
   * Measured on a real catalogue image: 313,853 bytes at full size, 27,976 at
   * width=400, 9,124 at width=200. A card tile is about 200 CSS pixels, so a
   * listing of 48 cards was shipping roughly fifteen megabytes of photograph
   * to fill thumbnails.
   */
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  const asked = stubFetch(() => png());
  const slug = await slugOf(db);

  const response = await handleProductImage(get(`/img/${slug}?w=240`), { CATALOG: db });
  assert.equal(response.status, 200);
  assert.equal(new URL(asked[0].url).searchParams.get('width'), '240');
  /*
   * The merchant's own `?v=` cache-buster must survive. An earlier attempt
   * appended `?width=` to a URL that already had a query, producing an
   * address the CDN ignored while appearing to ask for a thumbnail — it
   * returned the full 313,853 bytes.
   */
  assert.equal(new URL(asked[0].url).searchParams.get('v'), new URL(PHOTO).searchParams.get('v'));
});

test('A WIDTH THIS SITE DOES NOT USE IS REFUSED, NOT ROUNDED', async () => {
  /*
   * Rounding an arbitrary width to the nearest allowed one would make this an
   * open resizing service, and every distinct width is a cache entry — so it
   * would also be a free way to evict ours.
   */
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  const asked = stubFetch(() => png());
  const slug = await slugOf(db);

  for (const w of ['1', '4000', '481', 'abc', '-480', '480.5', '']) {
    const response = await handleProductImage(get(`/img/${slug}?w=${encodeURIComponent(w)}`), {
      CATALOG: db,
    });
    assert.equal(response.status, 404, `w=${w} must be refused`);
  }
  assert.equal(asked.length, 0, 'a refused width must never reach the merchant');
});

test('NO WIDTH MEANS THE DEFAULT, so a hand-typed address still works', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  const asked = stubFetch(() => png());
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 200);
  assert.equal(new URL(asked[0].url).searchParams.get('width'), '480');
});

test('ONE SIZE IS NEVER SERVED IN PLACE OF ANOTHER', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  const store = stubCaches();
  const asked = stubFetch(() => png());
  const slug = await slugOf(db);

  await handleProductImage(get(`/img/${slug}?w=240`), { CATALOG: db });
  await handleProductImage(get(`/img/${slug}?w=960`), { CATALOG: db });

  assert.equal(
    asked.length,
    2,
    'the second size must be fetched, not taken from the first’s cache',
  );
  assert.equal(store.size, 2, 'each size is its own cache entry');
  assert.deepEqual(asked.map((call) => new URL(call.url).searchParams.get('width')).sort(), [
    '240',
    '960',
  ]);
});

test('A 404 IS CACHED FOR MINUTES, NOT FOR A YEAR', async () => {
  /*
   * A product whose permission arrives tomorrow must show its picture
   * tomorrow. Caching the refusal as long as the image would make turning
   * images on a cache-busting exercise.
   */
  const db = await publishedWith(PHOTO);
  stubCaches();
  stubFetch(() => png());
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 404);
  assert.match(response.headers.get('cache-control') ?? '', /max-age=300/);
});

/* ─────────────────── 4. a failure is not an absence ─────────────────── */

test('AN UNREADABLE DATABASE IS 503 AND IS NEVER CACHED', async () => {
  /*
   * The standing rule of this codebase, applied to an <img>: a transient D1
   * outage must not teach every browser and every CDN that this product has
   * no photograph for a year.
   */
  stubCaches();
  stubFetch(() => png());
  const broken = {
    prepare() {
      throw new Error('D1 is unreachable');
    },
  };
  const response = await handleProductImage(get('/img/anything'), { CATALOG: broken });
  assert.equal(response.status, 503);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
});

test('AN ORIGIN THAT IS DOWN IS 502, NOT A MISSING IMAGE', async () => {
  const db = await publishedWith(PHOTO);
  await permit(db);
  stubCaches();
  globalThis.fetch = async () => {
    throw new Error('connection refused');
  };
  const response = await handleProductImage(get(`/img/${await slugOf(db)}`), { CATALOG: db });
  assert.equal(response.status, 502);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
});

test('THE ROUTE STEPS ASIDE FOR EVERY PATH THAT IS NOT ITS OWN', async () => {
  for (const path of ['/products', '/img', '/imgx/thing', '/', '/api/catalog/summary']) {
    assert.equal(
      await handleProductImage(get(path), { CATALOG: {} }),
      null,
      `${path} is not an image path and must fall through`,
    );
  }
});
