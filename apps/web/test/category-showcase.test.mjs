/*
 * THE CATEGORY HUB'S OWN QUERY.
 *
 * categoryShowcase() returns, for every live category, its real count and one
 * licensed photograph to put on its tile. The photograph and the product it
 * links to have to come from THE SAME ROW — two independent MIN() aggregates
 * can each pick a different product, and the tile would then carry one
 * product's picture under another product's link. That is what these tests
 * are mainly here to pin.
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

const SCHEMA = await d1Schema();
const HOST = 'cdn.shopify.com';
const SHOT = (n) => `https://${HOST}/s/files/1/0001/${n}.png?v=9`;

/**
 * Two products in one category and one in another. The two share a category
 * so that a MIN() has something to choose between — with one product each,
 * picking the wrong row and picking the right row look identical.
 */
async function catalogue({ permitted = true, verdict = 'eligible', imagesOn = ['a', 'b', 'c'] }) {
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
    .bind('seller', 'Seller', 'test', 'approved')
    .run();
  const store = new D1OfferStore(db);

  const make = (key, n, title, type) =>
    product({
      id: `SKU-${key.toUpperCase()}`,
      title,
      price: '10.00 USD',
      salePrice: '',
      gtin: gtin12(`1000000000${n}`),
      mpn: `MPN-${key}`,
      lastUpdated: '2026-11-26T09:00:00.000Z',
      productType: type,
      imageLink: imagesOn.includes(key) ? SHOT(key) : '',
    });

  await importFeedArchive(
    zipOf(
      buildFeed([
        /* Alphabetically, "a-thing" sorts before "b-thing". */
        make('a', 1, 'A Thing', 'Home > Speakers'),
        make('b', 2, 'B Thing', 'Home > Speakers'),
        make('c', 3, 'C Thing', 'Home > Cables'),
      ]),
    ),
    store,
    { merchantId: 'seller', sourceFeed: 'test:a', now: new Date('2026-11-26T09:00:00.000Z') },
  );
  await publishCatalogue(db, { now: new Date('2026-11-26T10:00:00.000Z') });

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
        'fixture: a contract that permits imagery',
        '2026-11-26T10:00:00.000Z',
      )
      .run();
  }
  return db;
}

const bySlug = (rows) => new Map(rows.map((row) => [row.slug, row]));

test('EVERY CATEGORY COMES BACK WITH ITS REAL COUNT', async () => {
  const rows = await new PublicCatalogue(await catalogue({})).categoryShowcase();
  const map = bySlug(rows);
  assert.equal(map.size, rows.length, 'a category must not appear twice');
  const total = rows.reduce((sum, row) => sum + row.count, 0);
  assert.equal(total, 3, 'the counts add up to the catalogue');
  const biggest = rows[0];
  assert.equal(biggest.count, 2, 'ordered by size, the two-product category leads');
});

test('THE PHOTOGRAPH AND THE LINK ARE THE SAME PRODUCT, not two minima', async () => {
  /*
   * "a-thing" is the alphabetically first product in the Speakers category
   * and it has NO licensed image; "b-thing" does. A query that took MIN(slug)
   * and MIN(image_url) separately would answer a-thing's slug with b-thing's
   * photograph — a tile showing one product and linking to another.
   */
  const db = await catalogue({ imagesOn: ['b', 'c'] });
  const rows = await new PublicCatalogue(db).categoryShowcase();
  const speakers = rows.find((row) => row.count === 2);
  assert.notEqual(speakers, undefined);
  assert.notEqual(speakers.heroSlug, null, 'the category does have a licensed photograph');
  assert.match(speakers.heroSlug, /b-thing/, 'the slug is the product that HAS the image');
  assert.equal(speakers.heroImage, SHOT('b'), 'and the image is that same product’s');

  /* Whatever row it picked, the pair must be consistent. */
  for (const row of rows) {
    if (row.heroSlug === null) {
      assert.equal(row.heroImage, null, 'no slug means no image');
      continue;
    }
    const letter = row.heroSlug.slice(0, 1);
    assert.equal(row.heroImage, SHOT(letter), `${row.slug}: image belongs to ${row.heroSlug}`);
  }
});

test('A CATEGORY WITH NO LICENSED PHOTOGRAPH IS STILL RETURNED', async () => {
  /*
   * Dropping it would be the tidier grid and the wrong answer: the products
   * are published, so the category is real, and a shopper who cannot reach it
   * from the hub cannot reach them.
   */
  const rows = await new PublicCatalogue(
    await catalogue({ imagesOn: ['a', 'b'] }),
  ).categoryShowcase();
  const cables = rows.find((row) => row.count === 1);
  assert.notEqual(cables, undefined, 'the image-less category is still listed');
  assert.equal(cables.heroSlug, null);
  assert.equal(cables.heroImage, null);
  assert.equal(cables.count, 1, 'and it still counts its products');
});

test('AN UNAUDITED MERCHANT LENDS NO PHOTOGRAPH TO A TILE', async () => {
  const rows = await new PublicCatalogue(await catalogue({ permitted: false })).categoryShowcase();
  assert.ok(rows.length > 0, 'the categories themselves still exist');
  for (const row of rows) {
    assert.equal(row.heroImage, null, `${row.slug} must have no image without a permission row`);
  }
});

test('A PERMISSION ROW THAT SAYS NO IS OBEYED HERE TOO', async () => {
  const rows = await new PublicCatalogue(
    await catalogue({ verdict: 'quarantined' }),
  ).categoryShowcase();
  for (const row of rows) {
    assert.equal(row.heroImage, null, `${row.slug}: a quarantined verdict permits nothing`);
  }
});
