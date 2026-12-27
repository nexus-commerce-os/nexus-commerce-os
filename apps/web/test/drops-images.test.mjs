/**
 * THE DROPS PAGE SHOWS THE SAME PHOTOGRAPHS, UNDER THE SAME LICENCE.
 *
 * /price-drops was the only listing on the site with no pictures. It is built
 * from `priceDrops()`, whose rows carry a slug and no product id, so it could
 * not call `licensedImages` and nobody noticed until every other listing had
 * images and this one did not.
 *
 * The fix adds a SECOND reader of licensed image URLs, and a second reader is
 * a second place the licence can be let go of. These tests hold the two to the
 * same answer rather than trusting that the predicate was copied correctly.
 */

import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const catalogDist = pathToFileURL(resolve(packageRoot, '../../services/catalog/dist/index.js'));
const { D1OfferStore, PublicCatalogue, importFeedArchive, publishCatalogue } = await import(
  catalogDist.href
);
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
const HOST = 'cdn.shopify.com';
const PHOTO = `https://${HOST}/s/files/1/0001/thing.png?v=9`;

/* A product whose price we watched fall, so it appears on /price-drops. */
async function catalogueWithADrop({ permitted = true, verdict = 'eligible' } = {}) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
    .bind('seller', 'Seller', 'test', 'approved')
    .run();
  const store = new D1OfferStore(db);

  const rows = (price) => [
    product({
      id: 'SKU-1',
      title: 'A Watched Thing',
      price,
      salePrice: '',
      gtin: gtin12('10000000001'),
      mpn: 'MPN-1',
      lastUpdated: '2026-11-26T09:00:00.000Z',
      productType: 'Home > Things',
      imageLink: PHOTO,
    }),
  ];

  await importFeedArchive(zipOf(buildFeed(rows('99.99 USD'))), store, {
    merchantId: 'seller',
    sourceFeed: 'test:a',
    now: new Date('2026-11-26T09:00:00.000Z'),
  });
  await publishCatalogue(db, { now: new Date('2026-11-26T10:00:00.000Z') });

  await importFeedArchive(zipOf(buildFeed(rows('49.99 USD'))), store, {
    merchantId: 'seller',
    sourceFeed: 'test:a',
    now: new Date('2026-11-27T09:00:00.000Z'),
  });
  await publishCatalogue(db, { now: new Date('2026-11-27T10:00:00.000Z') });

  if (permitted) {
    await db
      .prepare(
        `INSERT INTO catalog_source_permission
           (id, domain, verdict, images_permitted, reason, audited_on)
         VALUES (?,?,?,?,?,?)`,
      )
      .bind(
        'seller',
        'seller.example',
        verdict,
        verdict === 'eligible' ? 1 : 0,
        'fixture: a contract that is silent on imagery',
        '2026-11-27T10:00:00.000Z',
      )
      .run();
  }
  return db;
}

test('A DROP CARRIES THE SAME LICENSED PHOTOGRAPH THE LISTING SHOWS', async () => {
  const db = await catalogueWithADrop();
  const catalogue = new PublicCatalogue(db);

  const drops = await catalogue.priceDrops();
  assert.ok(drops.length > 0, 'the fixture must actually produce a drop');

  const bySlug = await catalogue.licensedImagesForSlugs(drops.map((drop) => drop.slug));
  assert.equal(bySlug.get(drops[0].slug), PHOTO);

  /* The same product, asked for the way the listing asks. */
  const page = await catalogue.list({ limit: 10, offset: 0 });
  const listed = page.items.find((item) => item.slug === drops[0].slug);
  assert.notEqual(listed, undefined, 'the dropped product is also in the listing');
  assert.equal(
    listed.imageUrl,
    bySlug.get(drops[0].slug),
    'the two readers must agree about the same product',
  );
});

test('WITHOUT THE PERMISSION ROW, THE DROPS PAGE HAS NO PHOTOGRAPH EITHER', async () => {
  const db = await catalogueWithADrop({ permitted: false });
  const catalogue = new PublicCatalogue(db);

  const drops = await catalogue.priceDrops();
  assert.ok(drops.length > 0, 'the drop is still a drop');

  const bySlug = await catalogue.licensedImagesForSlugs(drops.map((drop) => drop.slug));
  assert.equal(
    bySlug.size,
    0,
    'no permission row means no image — the drop is shown, the picture is not',
  );

  const page = await catalogue.list({ limit: 10, offset: 0 });
  assert.equal(
    page.items.find((item) => item.slug === drops[0].slug).imageUrl,
    null,
    'and the listing withholds it too — one licence, one answer',
  );
});

test('A PERMISSION ROW THAT SAYS NO IS OBEYED, not merely a missing one', async () => {
  /*
   * THE CASE A MISSING ROW CANNOT TEST. With no row at all the inner join
   * excludes the product by itself, so a reader that had lost its verdict
   * check entirely would still look correct. This was found by mutation: the
   * predicate was deleted and every test still passed.
   *
   * A quarantined row is the real shape of the risk — a merchant whose
   * contract mentions imagery, which `assessImagePermission` records as
   * `quarantined` + 0 precisely so a human decides rather than a regex.
   */
  const db = await catalogueWithADrop({ verdict: 'quarantined' });
  const catalogue = new PublicCatalogue(db);

  const rows = await db.prepare('SELECT COUNT(*) AS n FROM catalog_source_permission').first();
  assert.equal(Number(rows.n), 1, 'the row must exist — that is the whole point of this test');

  const drops = await catalogue.priceDrops();
  assert.ok(drops.length > 0, 'the drop is still published');
  const bySlug = await catalogue.licensedImagesForSlugs(drops.map((drop) => drop.slug));
  assert.equal(bySlug.size, 0, 'quarantined means no photograph, however reachable the URL');

  const page = await catalogue.list({ limit: 10, offset: 0 });
  assert.equal(page.items.find((item) => item.slug === drops[0].slug).imageUrl, null);
});

test('AN UNAPPROVED MERCHANT’S PHOTOGRAPH IS WITHHELD FROM THE DROPS PAGE', async () => {
  const db = await catalogueWithADrop();
  await db
    .prepare("UPDATE catalog_merchant SET relationship = 'pending' WHERE id = 'seller'")
    .run();
  const catalogue = new PublicCatalogue(db);

  const bySlug = await catalogue.licensedImagesForSlugs(['a-watched-thing-100000000013']);
  assert.equal(bySlug.size, 0, 'approval gates the picture as well as the offer');
});

test('ASKING FOR NO SLUGS ASKS THE DATABASE NOTHING', async () => {
  const db = await catalogueWithADrop();
  let statements = 0;
  const counted = {
    prepare: (sql) => {
      statements += 1;
      return db.prepare(sql);
    },
  };
  const found = await new PublicCatalogue(counted).licensedImagesForSlugs([]);
  assert.equal(found.size, 0);
  assert.equal(statements, 0, 'an empty page must not cost a query');
});

/* ─────────── the page itself, not only the reader behind it ─────────── */

const TILE = /<a class="ht-shot"/;

async function dropsPage(db) {
  const response = await handleCatalogPage(
    new Request('https://honesttotal.com/price-drops'),
    { CATALOG: db },
    'test-nonce',
  );
  assert.equal(response.status, 200, 'the drops page must render');
  return response.text();
}

test('THE RENDERED DROPS PAGE CARRIES PHOTO TILES', async () => {
  const html = await dropsPage(await catalogueWithADrop());
  assert.match(html, TILE, 'a licensed drop must render a media tile');
  /*
   * Through the proxy, at a size the proxy allows — not the merchant's
   * address, and not the full-size original.
   */
  assert.match(html, /<img src="\/img\/[^"]+\?w=480"/, 'the tile asks for the card-sized copy');
  assert.doesNotMatch(
    html,
    /cdn\.shopify\.com/,
    'the merchant’s address never reaches the browser',
  );
});

test('AN UNLICENSED DROP RENDERS AS IT ALWAYS DID — no empty box', async () => {
  const html = await dropsPage(await catalogueWithADrop({ verdict: 'quarantined' }));
  assert.doesNotMatch(html, TILE, 'no licence, no tile');
  assert.doesNotMatch(html, /<img/, 'and no image element at all');
  /* The drop is still the point of the page, and it is still stated. */
  assert.match(html, /since we started watching/, 'the drop itself is unaffected');
});
