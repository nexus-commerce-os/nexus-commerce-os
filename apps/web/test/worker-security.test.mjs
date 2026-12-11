/*
 * SECURITY HEADERS ON THE RESPONSES THE WORKER GENERATES ITSELF.
 *
 * There was already a test called "the security headers survive the new
 * routes", and it passed while production served /products with no CSP, no
 * HSTS and no frame protection. It ran in a browser against a CI deployment
 * whose D1 has no schema, so /products fell through to the exported page —
 * through the asset service, which reads `public/_headers` and adds them. In
 * production D1 answers and the asset service is never touched.
 *
 * Measured on production, 11 December 2026, Worker 7b019b2b:
 *
 *   /                              csp=1 nosniff=1 hsts=1
 *   /how-we-rank                   csp=1 nosniff=1 hsts=1
 *   /products                      csp=0 nosniff=0 hsts=0
 *   /products/category/accessories csp=0 nosniff=0 hsts=0
 *
 * So these tests drive the WORKER'S OWN `fetch`, with a database that
 * answers, which is the path production takes and the one no test took. A
 * suite that can only see the fallback cannot see this class of bug at all.
 */
import assert from 'node:assert/strict';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const workerUrl = pathToFileURL(join(packageRoot, '.worker-test', 'worker', 'index.js'));
const worker = (await import(workerUrl.href)).default;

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

const STAMP = '2026-11-26T09:00:00.000Z';

/** A D1 with products actually published — what production looks like. */
async function publishedD1(count) {
  const db = createSqliteD1(await d1Schema());
  await db
    .prepare(
      `INSERT INTO catalog_merchant (id, name, network, relationship)
       VALUES ('northwind','Northwind','test','approved')`,
    )
    .run();
  const rows = Array.from({ length: count }, (_unused, i) =>
    product({
      id: `NW-${i + 1}`,
      title: `Northwind Item ${i + 1}`,
      price: '19.99 USD',
      salePrice: '',
      gtin: gtin12(String(10000000000 + i + 1)),
      mpn: `NW-MPN-${i + 1}`,
      lastUpdated: STAMP,
      productType: 'Home > Drinkware',
    }),
  );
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

/** An asset service that must never be reached by these requests. */
function forbiddenAssets() {
  return {
    fetch: async () => {
      throw new Error('the asset service was reached — this request did not come from D1');
    },
  };
}

const get = (path) => new Request(`https://honesttotal.com${path}`);

/* The headers that may not be missing, whatever generated the response. */
const REQUIRED = [
  'content-security-policy',
  'strict-transport-security',
  'x-content-type-options',
  'x-frame-options',
  'referrer-policy',
  'permissions-policy',
  'cross-origin-opener-policy',
  'cross-origin-resource-policy',
];

async function assertHardened(response, where) {
  for (const name of REQUIRED) {
    assert.ok(
      response.headers.get(name),
      `${where} is missing ${name} — production served this page for hours without it`,
    );
  }
}

test('A CATALOGUE PAGE RENDERED FROM D1 CARRIES THE SECURITY HEADERS', async () => {
  const env = { CATALOG: await publishedD1(4), ASSETS: forbiddenAssets() };
  const response = await worker.fetch(get('/products'), env);
  assert.equal(response.status, 200);
  await assertHardened(response, '/products');
});

test('and so does a category page, and a product detail page', async () => {
  const db = await publishedD1(5);
  const env = { CATALOG: db, ASSETS: forbiddenAssets() };

  const listed = await (await worker.fetch(get('/api/catalog/products?limit=1'), env)).json();
  for (const path of ['/products/category/home/drinkware', `/products/${listed.items[0].slug}`]) {
    const response = await worker.fetch(get(path), env);
    assert.ok([200, 404].includes(response.status), `${path} -> ${response.status}`);
    await assertHardened(response, path);
  }
});

test('the CSP grants a nonce, and a different one each time', async () => {
  const env = { CATALOG: await publishedD1(3), ASSETS: forbiddenAssets() };
  const first = await worker.fetch(get('/products'), env);
  const second = await worker.fetch(get('/products'), env);

  const nonceOf = (response) =>
    /'nonce-([A-Za-z0-9+/=]+)'/.exec(response.headers.get('content-security-policy') ?? '')?.[1];

  const a = nonceOf(first);
  const b = nonceOf(second);
  assert.ok(a, 'the document CSP must carry a nonce');
  assert.notEqual(a, b, 'a nonce that is reused is not a nonce');
});

test('THE CSP MATCHES THE POLICY public/_headers STATES, bar two nonce directives', async () => {
  /*
   * One policy, written once. The pages' policy lives in `public/_headers`
   * and is read by the asset service; this response is generated here and
   * cannot use that file, so the directives are restated in code — and if the
   * two ever disagree, a reader comparing them has no way to tell which one
   * the site actually enforces.
   *
   * TWO directives differ, both on purpose and both in the same direction:
   * `script-src` and `style-src` carry this response's nonce. The file has to
   * allow 'unsafe-inline' for styles because it covers Next's static export,
   * whose critical CSS the build inlines and no nonce can reach; a document
   * generated here emits one <style> and can carry the nonce. So the code's
   * policy is STRICTER than the file's, never looser, and the assertions
   * below name each difference rather than excusing a set of them.
   */
  const noncedDirectives = new Set(['script-src', 'style-src']);
  const { readFile } = await import('node:fs/promises');
  const stated = await readFile(join(packageRoot, 'public', '_headers'), 'utf8');
  const fromFile = /Content-Security-Policy:\s*(.+)/.exec(stated)?.[1]?.trim();
  assert.ok(fromFile, 'public/_headers must state a Content-Security-Policy');

  const env = { CATALOG: await publishedD1(3), ASSETS: forbiddenAssets() };
  const served = (await worker.fetch(get('/products'), env)).headers.get('content-security-policy');

  const directives = (policy) =>
    new Map(
      policy
        .split(';')
        .map((part) => part.trim())
        .filter((part) => part !== '')
        .map((part) => {
          const [name, ...rest] = part.split(/\s+/);
          return [name, rest.join(' ')];
        }),
    );

  const wanted = directives(fromFile);
  const actual = directives(served);
  for (const [name, value] of wanted) {
    if (noncedDirectives.has(name)) continue;
    assert.equal(actual.get(name), value, `${name} differs from public/_headers`);
  }
  for (const name of noncedDirectives) {
    assert.match(
      actual.get(name) ?? '',
      /^'self' 'nonce-/,
      `${name} must grant this response's nonce and nothing wider`,
    );
  }
  assert.match(
    wanted.get('style-src') ?? '',
    /'unsafe-inline'/,
    'if the static export stops needing unsafe-inline, drop it there and the ' +
      'two policies become identical — this assertion is the reminder',
  );
});

test('the sitemap is hardened too, and keeps its own content type and cache', async () => {
  const env = {
    CATALOG: await publishedD1(3),
    ASSETS: { fetch: async () => new Response('<urlset/>', { status: 200 }) },
  };
  const response = await worker.fetch(get('/sitemap-products-1.xml'), env);
  assert.equal(response.status, 200);
  await assertHardened(response, '/sitemap-products-1.xml');

  /*
   * Filling in the security headers must not trample what the response chose.
   * A sitemap is XML with an edge cache; a document is HTML with none.
   */
  assert.match(response.headers.get('content-type') ?? '', /application\/xml/);
  assert.match(response.headers.get('cache-control') ?? '', /s-maxage=3600/);
});

test('AN UNREADABLE CATALOGUE STILL ANSWERS WITH THE HEADERS, AND no-store', async () => {
  /*
   * The failure path matters most: a 503 is still a document a browser
   * renders, and an outage is a poor moment to drop the frame protection.
   */
  const broken = {
    prepare: () => ({
      bind: () => ({
        first: async () => {
          throw new Error('D1_ERROR: no such table');
        },
        all: async () => {
          throw new Error('D1_ERROR: no such table');
        },
      }),
      first: async () => {
        throw new Error('D1_ERROR: no such table');
      },
      all: async () => {
        throw new Error('D1_ERROR: no such table');
      },
    }),
  };
  const env = {
    CATALOG: broken,
    ASSETS: { fetch: async () => new Response('not found', { status: 404 }) },
  };
  const response = await worker.fetch(get('/products'), env);
  assert.equal(response.status, 503);
  await assertHardened(response, 'the 503');
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
});

test('THE JSON API KEEPS ITS OWN STRICTER POLICY, not the document one', async () => {
  /*
   * This test existed and PASSED while production served
   * /api/catalog/summary with `default-src 'self'` and a script nonce — the
   * policy written for documents. It asserted that a CSP was PRESENT and
   * never that it was the strict one, so a test weaker than its own name let
   * the fault through a review of its own fix. Measured on production,
   * Worker 1289169f, before this was corrected.
   *
   * `default-src 'none'` is what an endpoint returning JSON and never a
   * document should say: nothing legitimate ever loads from it. And filling
   * in only UNSET headers is the rule that lets the API keep it.
   */
  const env = { CATALOG: await publishedD1(3), ASSETS: forbiddenAssets() };
  for (const path of ['/api/catalog/summary', '/api/catalog/products?limit=1']) {
    const response = await worker.fetch(get(path), env);
    assert.equal(response.status, 200, path);
    await assertHardened(response, path);
    assert.match(response.headers.get('content-type') ?? '', /application\/json/, path);

    const csp = response.headers.get('content-security-policy') ?? '';
    assert.match(csp, /default-src 'none'/, `${path} must not take the document policy: ${csp}`);
    assert.doesNotMatch(csp, /nonce-/, `${path} serves no document, so it grants no nonce`);
  }
});

test('and a failed API read says so under the same strict policy', async () => {
  const broken = {
    prepare: () => ({
      bind: () => ({
        first: async () => {
          throw new Error('D1_ERROR');
        },
        all: async () => {
          throw new Error('D1_ERROR');
        },
      }),
      first: async () => {
        throw new Error('D1_ERROR');
      },
      all: async () => {
        throw new Error('D1_ERROR');
      },
    }),
  };
  const env = { CATALOG: broken, ASSETS: forbiddenAssets() };
  const response = await worker.fetch(get('/api/catalog/summary'), env);
  assert.equal(response.status, 503);
  assert.match(response.headers.get('content-security-policy') ?? '', /default-src 'none'/);
  assert.match(response.headers.get('cache-control') ?? '', /no-store/);
});

test('THE INLINE STYLE CARRIES THE SAME NONCE THE CSP GRANTS', async () => {
  /*
   * `public/_headers` has to allow 'unsafe-inline' for styles, because it
   * covers Next's static export, which inlines critical CSS the build
   * generates and no nonce can reach. These documents are generated here and
   * emit exactly one <style>, so it takes the nonce instead — and
   * `scripts/verify-headers.mjs` refuses 'unsafe-inline' anywhere in
   * worker/index.ts for exactly that reason.
   *
   * Which makes this test the one that matters: if the <style> tag and the
   * CSP ever disagree, the browser drops every rule on the page and the
   * catalogue renders unstyled. There is no error, no failing request and
   * nothing in a log — the page simply looks broken.
   */
  const env = { CATALOG: await publishedD1(3), ASSETS: forbiddenAssets() };
  const response = await worker.fetch(get('/products'), env);
  const html = await response.text();
  const csp = response.headers.get('content-security-policy') ?? '';

  const granted = [...csp.matchAll(/'nonce-([A-Za-z0-9+/=]+)'/g)].map((m) => m[1]);
  assert.equal(new Set(granted).size, 1, `script-src and style-src must grant ONE nonce: ${csp}`);

  assert.doesNotMatch(csp, /'unsafe-inline'/, "the nonce exists so 'unsafe-inline' is not needed");

  const onStyle = /<style nonce="([^"]+)"/.exec(html)?.[1];
  assert.ok(onStyle, 'the inline <style> must carry a nonce or the browser drops all the CSS');
  assert.equal(onStyle, granted[0], 'and it must be the nonce the CSP actually granted');
});
