/*
 * THE PHOTOGRAPHS, AT THE SIZE THEY ARE ACTUALLY DRAWN.
 *
 * Measured on production 2026-12-30 03:30Z (PREMIUM-4.5-AUDIT.md §2):
 *
 *   * `srcset` appeared zero times on the home page and zero times on a
 *     product page. Every device downloaded the one width the markup named.
 *   * The product page's hero — the element that decides that page's Largest
 *     Contentful Paint, on the page a visitor arrives at from a search result
 *     — carried `loading="lazy"` and asked for `?w=960` to fill a 340px
 *     column. The home page had carried the correct treatment for weeks, so
 *     this was a seam between two renderers rather than an open problem.
 *
 * These tests render real pages through the Worker against a SQLite-backed D1
 * and read the markup that comes out, rather than scanning source for the
 * strings the source was written to contain.
 */
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogDist = pathToFileURL(resolve(packageRoot, '../../services/catalog/dist/index.js'));
const { D1OfferStore, importFeedArchive, publishCatalogue } = await import(catalogDist.href);
const { buildFeed, gtin12, product, zipOf } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/fixtures/synthetic-feed.mjs'))
    .href
);
const { createSqliteD1, d1Schema } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/helpers/sqlite-d1.mjs')).href
);
const { handleCatalogPage } = await import(
  pathToFileURL(resolve(packageRoot, '.worker-test', 'worker', 'catalog.js')).href
);

const SCHEMA = await d1Schema();
const PHOTO = (n) => `https://cdn.shopify.com/s/files/1/0001/thing-${n}.png?v=9`;
const AT = '2026-11-27T10:00:00.000Z';

/** A published catalogue with photographs, large enough to fill a grid. */
async function catalogue() {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
    .bind('seller', 'Seller', 'test', 'approved')
    .run();
  await db
    .prepare(
      `INSERT INTO catalog_source_permission
         (id, domain, verdict, images_permitted, reason, audited_on)
       VALUES (?,?,?,?,?,?)`,
    )
    .bind('seller', 'seller.example', 'eligible', 1, 'fixture', AT)
    .run();

  const rows = [1, 2, 3, 4, 5, 6].map((n) =>
    product({
      id: `SKU-${n}`,
      title: `Fixture Thing ${n}`,
      price: `${90 + n}.99 USD`,
      salePrice: '',
      gtin: gtin12(`1000000000${n}`),
      mpn: `MPN-${n}`,
      lastUpdated: '2026-11-26T09:00:00.000Z',
      productType: 'Home > Things',
      imageLink: PHOTO(n),
    }),
  );
  await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'seller',
    sourceFeed: 'test:a',
    now: new Date('2026-11-26T09:00:00.000Z'),
  });
  await publishCatalogue(db, { now: new Date(AT) });
  return db;
}

const render = async (db, path) => {
  const response = await handleCatalogPage(
    new Request(`https://honesttotal.com${path}`),
    { CATALOG: db },
    'nonce',
  );
  assert.ok(response !== null, `${path} was not answered by the catalogue handler`);
  assert.equal(response.status, 200, `${path} answered ${response.status}`);
  return response.text();
};

/** Every <img> on a page, as attribute maps. */
function images(html) {
  return [...html.matchAll(/<img\b[^>]*>/g)].map((match) => {
    const attrs = {};
    for (const attr of match[0].matchAll(/([a-z-]+)(?:="([^"]*)")?/g)) {
      if (attr[1] === 'img') continue;
      attrs[attr[1]] = attr[2] ?? '';
    }
    return attrs;
  });
}

const db = await catalogue();
const listing = await render(db, '/products');
/*
 * The slug is read out of the listing rather than spelled here. It is built
 * from the product key, so hard-coding it makes this suite fail for a reason
 * that has nothing to do with images the next time that derivation changes.
 */
const firstSlug = /href="\/products\/([a-z0-9-]+)"/.exec(listing)?.[1];
assert.ok(firstSlug, 'no product link found in the listing');
const detailPath = `/products/${firstSlug}`;
const detail = await render(db, detailPath);

/* ------------------------------------------------------------- the listing - */

test('the fixture catalogue actually rendered photographs', () => {
  /*
   * The precondition, asserted rather than assumed. Every test below reads
   * <img> tags; if the fixture published nothing with an image, they would
   * all pass over an empty list and say nothing at all.
   */
  const found = images(listing);
  assert.ok(found.length >= 3, `only ${found.length} images on /products`);
  assert.ok(listing.includes('Fixture Thing 1'), 'the listing did not render the fixture products');
});

test('every photograph offers a real choice, and only widths the proxy renders', async () => {
  for (const [path, html] of [
    ['/products', listing],
    [detailPath, detail],
    /*
     * The home page, not /categories. /categories renders its hubs as a text
     * list; the image tiles live on the home page, which is also where the
     * stage lead and its three-up strip are. One page, four of the five
     * image surfaces.
     */
    ['/', await render(db, '/')],
  ]) {
    const found = images(html);
    assert.ok(found.length > 0, `${path} rendered no images`);
    for (const img of found) {
      assert.ok(img.srcset !== undefined, `${path}: an image has no srcset`);
      const widths = [...img.srcset.matchAll(/\?w=(\d+) (\d+)w/g)].map((m) => {
        assert.equal(m[1], m[2], `${path}: a candidate's width and descriptor disagree`);
        return Number(m[1]);
      });
      assert.ok(widths.length >= 2, `${path}: srcset offers no choice — ${img.srcset}`);
      for (const width of widths) {
        /*
         * The proxy renders exactly three widths and 404s on anything else
         * — measured: 160, 320, 640 and 1280 all answered 404. A candidate
         * it will not render is a broken image that the densest device,
         * the one we are trying to serve, is the most likely to pick.
         */
        assert.ok(
          [240, 480, 960].includes(width),
          `${path}: srcset offers ${width}w, which the proxy does not render`,
        );
      }
      assert.ok(img.sizes !== undefined && img.sizes !== '', `${path}: an image has no sizes`);
    }
  }
});

test('every photograph still declares its box, so nothing shifts while it loads', () => {
  for (const img of [...images(listing), ...images(detail)]) {
    assert.ok(/^\d+$/.test(img.width ?? ''), `width is not a number: ${img.width}`);
    assert.ok(/^\d+$/.test(img.height ?? ''), `height is not a number: ${img.height}`);
    assert.equal(img.decoding, 'async');
  }
});

test('a sizes list ends in a length, not a media condition', () => {
  /*
   * A `sizes` whose last entry still carries a condition has no fallback, and
   * the browser falls back to 100vw — which on a 258px card tile asks for the
   * 960 and silently undoes the point of this change.
   */
  for (const img of [...images(listing), ...images(detail)]) {
    const last = img.sizes.split(',').pop().trim();
    assert.ok(
      /^(\d+px|\d+vw|min\(.+\))$/.test(last),
      `sizes has no unconditional fallback: ${img.sizes}`,
    );
    assert.ok(!last.startsWith('('), `the last sizes entry is still a condition: ${img.sizes}`);
  }
});

test('a listing card is not offered a width far larger than its tile', () => {
  /*
   * THE WAY THIS CHANGE COULD HAVE BACKFIRED, pinned.
   *
   * A card tile is 47vw on a phone — about 194 CSS pixels on a 414px screen.
   * A 3x device multiplies that to 583 and takes the smallest candidate at
   * least that large. Offer it a 960 and it downloads a 960 for a tile under
   * two centimetres wide, where the markup this replaced asked for a flat
   * 480. "Responsive" would then have made that phone's listing page heavier.
   */
  for (const img of images(listing)) {
    assert.ok(
      !img.srcset.includes('960w'),
      `a listing card offers a 960w candidate: ${img.srcset}`,
    );
    assert.ok(img.srcset.includes('240w'), 'a listing card offers no small candidate');
  }
});

test('the hero is offered a width worth having on a dense screen', () => {
  // The opposite risk: capping the one large image too hard leaves a 3x
  // phone with a soft photograph on the page that is meant to sell.
  const [hero] = images(detail);
  assert.ok(hero.srcset.includes('960w'), `the hero offers no 960w candidate: ${hero.srcset}`);
});

/* -------------------------------------------------------------- the hero --- */

test('the product page hero is eager, prioritised, and described', () => {
  const [hero] = images(detail);
  assert.ok(hero !== undefined, 'the product page rendered no hero image');
  assert.equal(hero.loading, 'eager', 'the LCP image on a product page is still lazy');
  assert.equal(hero.fetchpriority, 'high');
  assert.ok(
    hero.alt.startsWith('Fixture Thing 1'),
    `the hero has no descriptive alt text: "${hero.alt}"`,
  );
  assert.ok(
    hero.alt.includes('photograph supplied by the merchant'),
    'the hero alt does not say whose photograph it is',
  );
});

test('the hero asks for a width that fits the column it is drawn in', () => {
  const [hero] = images(detail);
  // .ht-head-media gives the figure a 340px column, less 14px padding a side.
  assert.ok(hero.sizes.includes('312px'), `hero sizes does not match its column: ${hero.sizes}`);
  assert.ok(
    !/,\s*960px\s*$/.test(hero.sizes),
    'the hero still claims a 960px box, which is what made it expensive',
  );
});

test('only the images above the fold are eager', () => {
  /*
   * Lazy loading is not free on this site: each proxied image is one Worker
   * request against an account-wide daily allowance, so an image nobody
   * scrolls to should not be fetched. Marking everything eager would undo
   * that; marking nothing eager delays the LCP element.
   */
  const eager = images(listing).filter((img) => img.loading === 'eager');
  assert.equal(eager.length, 0, 'a listing card is eager; only a hero should be');

  const heroes = images(detail).filter((img) => img.loading === 'eager');
  assert.equal(heroes.length, 1, `${heroes.length} eager images on a product page, expected 1`);
});

/* ------------------------------------------------------ redundant alt text - */

test('a card photograph stays silent, because its link already says the name', () => {
  /*
   * This is the nuance that makes alt="" correct rather than missing. Every
   * card wraps its photograph in a link that is either aria-hidden with the
   * title repeated beside it, or carries the title as its own accessible
   * name. An alt here would read the product twice.
   */
  for (const img of images(listing)) {
    assert.equal(img.alt, '', `a listing card photograph carries alt="${img.alt}"`);
  }
  assert.ok(
    listing.includes('aria-hidden="true"'),
    'the card media link is no longer hidden from assistive technology, so alt="" now hides the product',
  );
});
