/**
 * Put PRODUCTS into the LOCAL D1 that `wrangler dev --local` serves from, so
 * the real Worker can be looked at with a real catalogue behind it.
 *
 * WHY THIS EXISTS. `seed-local-d1.mjs` applies the migrations, so the local
 * database has every table and not one row. The Worker then renders a
 * catalogue of nothing: no cards, no hero, no category tiles, no price
 * history — which is to say, none of the surfaces anybody wants to look at
 * before approving a visual change. Every responsive and visual claim so far
 * has therefore been made from source, from unit-test HTML, or from the live
 * site, and none of those is the thing being changed.
 *
 * TWO SOURCES, AND THE DIFFERENCE MATTERS.
 *
 *   --fixture     The synthetic feed the unit tests use. Costs nothing,
 *                 reaches no network, and is right for iterating on layout.
 *                 Its image URLs point nowhere, so every photograph renders
 *                 as a broken tile: useful for checking that a missing image
 *                 does not wreck the grid, useless for judging one.
 *
 *   --production  A bounded, READ-ONLY copy of the live published catalogue:
 *                 real titles, real prices, real categories and real merchant
 *                 image URLs, so the image proxy serves the actual licensed
 *                 photographs. This is the mode to use before asking anybody
 *                 to approve how the site LOOKS.
 *
 * WHAT IT WILL NOT DO. It writes to `.wrangler/state` and refuses to run
 * against anything else — the path is checked, not assumed. Production is
 * only ever read from, with SELECT statements this file contains in full.
 * No row is written to production by any path through this script.
 *
 * ON COST. The production read is bounded and reported. The tables the public
 * read path touches are small — a couple of hundred products, twenty-five
 * categories, one merchant — and the only one that is not, the price history,
 * is capped. Expect low thousands of rows read against a five-million-row
 * daily free-tier budget, which is a rounding error; the exact figure is
 * printed so it never has to be guessed at.
 */
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath, pathToFileURL } from 'node:url';

const DB = 'honesttotal-catalog-prod';
const PACKAGE_ROOT = fileURLToPath(new URL('..', import.meta.url));

/* Resolved exactly as seed-local-d1.mjs does, and for the reason recorded
 * there: `npx.cmd` returns status null on Windows and the failure then looks
 * like a bad query. */
const WRANGLER = (() => {
  for (const from of ['../package.json', '../../../package.json']) {
    try {
      const require_ = createRequire(new URL(from, import.meta.url));
      return fileURLToPath(
        new URL('bin/wrangler.js', pathToFileURL(require_.resolve('wrangler/package.json'))),
      );
    } catch {
      /* try the next one */
    }
  }
  throw new Error('seed-preview-data: wrangler is not installed — run pnpm install');
})();

/* ─────────────────────────────── the local database ─────────────────────── */

/**
 * The miniflare-managed SQLite file behind the local D1 binding.
 *
 * It is found rather than constructed: the filename is a hash miniflare
 * chooses, and hardcoding one would break the first time the binding changed.
 * The directory is asserted to be inside .wrangler/state, which is what makes
 * "this script cannot touch production" a check rather than a claim.
 */
function localDatabaseFile() {
  const dir = `${PACKAGE_ROOT}.wrangler/state/v3/d1/miniflare-D1DatabaseObject`;
  if (!dir.includes('.wrangler/state/') && !dir.includes('.wrangler\\state\\')) {
    throw new Error(`seed-preview-data: refusing to write outside .wrangler/state: ${dir}`);
  }
  if (!existsSync(dir)) {
    throw new Error(
      'seed-preview-data: there is no local D1 yet — run `node scripts/seed-local-d1.mjs` first',
    );
  }
  const files = readdirSync(dir).filter((n) => n.endsWith('.sqlite') && n !== 'metadata.sqlite');
  if (files.length !== 1) {
    throw new Error(
      `seed-preview-data: expected exactly one local D1 file in ${dir}, found ${files.length}`,
    );
  }
  return `${dir}/${files[0]}`;
}

/**
 * The same D1-shaped wrapper the contract suite uses, over a FILE rather than
 * memory. Duplicated from services/catalog/test/helpers/sqlite-d1.mjs on
 * purpose: that helper is test infrastructure for 36 suites and widening its
 * signature for a developer tool would put this script's requirements inside
 * their blast radius.
 */
function fileBackedD1(path) {
  const db = new DatabaseSync(path);
  db.exec('PRAGMA foreign_keys = ON');
  const statement = (sql, bound = []) => ({
    bind: (...values) => statement(sql, values),
    async all() {
      const results = db.prepare(sql).all(...bound);
      return { results, success: true, meta: { rows_read: results.length } };
    },
    async first() {
      return db.prepare(sql).get(...bound) ?? null;
    },
    async run() {
      const info = db.prepare(sql).run(...bound);
      return { results: [], success: true, meta: { changes: Number(info.changes ?? 0) } };
    },
    __exec() {
      return db.prepare(sql).run(...bound);
    },
  });
  return {
    raw: db,
    prepare: (sql) => statement(sql),
    async exec(sql) {
      db.exec(sql);
    },
    async batch(statements) {
      db.exec('BEGIN');
      try {
        const out = statements.map((one) => {
          const info = one.__exec();
          return { results: [], success: true, meta: { changes: Number(info.changes ?? 0) } };
        });
        db.exec('COMMIT');
        return out;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
  };
}

/**
 * Drop every catalogue table and re-apply the real migrations, without
 * wrangler.
 *
 * WHY NOT `seed-local-d1.mjs`. That script shells out to `wrangler d1 execute`
 * to ask which tables exist, and a wrangler that cannot START — this machine
 * had 0.5 GB of 7.9 GB free and node died with "Zone Allocation failed" — gets
 * the same answer as a database with no tables. It then tried to apply 0001
 * over a complete schema. The schema survived, but the diagnosis was wrong in
 * a way that could have cost a working local database.
 *
 * The migration FILES are the schema, so they can be applied straight to the
 * SQLite file. Same source as d1Schema() in the contract-test helpers, same
 * reason: reading the real migrations rather than a copy is the whole point.
 */
async function rebuildSchema(db) {
  const { readdir, readFile } = await import('node:fs/promises');
  const dir = `${PACKAGE_ROOT}../../services/catalog/migrations-d1/`;
  const names = (await readdir(dir)).filter((n) => n.endsWith('.sql')).sort();
  if (names.length === 0) throw new Error(`seed-preview-data: no migrations in ${dir}`);

  /*
   * Foreign keys are off for the DROP only. Dropping in dependency order
   * would work too, but the order is a second place for the schema to be
   * described, and it would go stale. D1 itself cannot turn them off, which
   * is exactly why this is a local-only tool and says so.
   */
  db.raw.exec('PRAGMA foreign_keys = OFF');
  const tables = db.raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'catalog_%'")
    .all();
  for (const { name } of tables) db.raw.exec(`DROP TABLE IF EXISTS "${name}"`);
  for (const name of names) db.raw.exec(await readFile(`${dir}${name}`, 'utf8'));
  db.raw.exec('PRAGMA foreign_keys = ON');
  process.stdout.write(
    `seed-preview-data: dropped ${tables.length} tables, applied ${names.length} migrations\n`,
  );
}

/* ───────────────────────────────── production, read-only ────────────────── */

/**
 * The tables the public read path touches, in an order that satisfies every
 * foreign key, with the one unbounded table capped.
 *
 * Derived from `grep -oE 'FROM catalog_[a-z_]+|JOIN catalog_[a-z_]+'` over
 * services/catalog/src/public/read.ts, so it is the reader's own list rather
 * than a guess at it. Tables the reader only consults for operational status
 * (alerts, sync cycles, watchdog runs) are left out: they drive a status page,
 * not a product page, and copying live alert rows into a preview would put
 * production incident text on a developer's screen as though it were local.
 */
const TABLES = [
  { name: 'catalog_merchant' },
  { name: 'catalog_source_permission' },
  /*
   * NOT CAPPED, AND THE CAP IS WHY. This was `LIMIT 20 ORDER BY started_at
   * DESC` and the copy failed on a foreign key at the very next table:
   * catalog_merchant_offer references the import run that produced it, and
   * the twenty newest runs do not account for every live offer. A limit is
   * only ever safe on a table nothing references — capping a PARENT silently
   * removes rows its children need, and the error arrives one table later.
   */
  { name: 'catalog_import_run' },
  { name: 'catalog_category' },
  { name: 'catalog_merchant_offer' },
  /*
   * catalog_product is not in the reader's own FROM/JOIN list — the published
   * row is denormalised precisely so a listing needs no join to it — but
   * catalog_published_product.product_id REFERENCES it, so the copy fails on
   * a foreign key without it. The reader's list says what is READ; the
   * foreign keys say what must EXIST.
   */
  { name: 'catalog_product' },
  { name: 'catalog_product_offer' },
  /* Leaves: nothing references either, so a cap here loses only history. */
  { name: 'catalog_offer_price_history', limit: 5000, order: 'observed_at DESC' },
  { name: 'catalog_specification', limit: 5000 },
  { name: 'catalog_classification_override' },
  { name: 'catalog_publication_generation' },
  { name: 'catalog_published_product' },
  { name: 'catalog_publication_pointer' },
];

function readProduction(sql) {
  const run = spawnSync(
    process.execPath,
    [WRANGLER, 'd1', 'execute', DB, '--remote', '--json', '--command', sql],
    {
      cwd: PACKAGE_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
    },
  );
  if (run.status !== 0) {
    throw new Error(`seed-preview-data: production read failed\n${sql}\n${run.stderr ?? ''}`);
  }
  const parsed = JSON.parse(run.stdout);
  const first = Array.isArray(parsed) ? parsed[0] : parsed;
  return { rows: first?.results ?? [], rowsRead: Number(first?.meta?.rows_read ?? 0) };
}

/* ─────────────────────────────────── writing ────────────────────────────── */

function insertAll(db, table, rows) {
  if (rows.length === 0) return 0;
  const columns = Object.keys(rows[0]);
  const sql =
    `INSERT OR REPLACE INTO ${table} (${columns.join(', ')}) ` +
    `VALUES (${columns.map(() => '?').join(', ')})`;
  const statement = db.raw.prepare(sql);
  db.raw.exec('BEGIN');
  try {
    for (const row of rows) statement.run(...columns.map((c) => row[c] ?? null));
    db.raw.exec('COMMIT');
  } catch (error) {
    db.raw.exec('ROLLBACK');
    throw error;
  }
  return rows.length;
}

/* ────────────────────────────────── the modes ───────────────────────────── */

async function seedFromFixture(db) {
  const catalogDist = pathToFileURL(`${PACKAGE_ROOT}../../services/catalog/dist/index.js`);
  const { D1OfferStore, importFeedArchive, publishCatalogue } = await import(catalogDist.href);
  const fixtures = pathToFileURL(
    `${PACKAGE_ROOT}../../services/catalog/test/fixtures/synthetic-feed.mjs`,
  );
  const { buildFeed, gtin12, product, zipOf } = await import(fixtures.href);

  const CATEGORIES = [
    'Charging',
    'Earbuds',
    'Security Cameras',
    'Robot Vacuums',
    'Power Stations',
    'Headphones',
  ];
  const rows = Array.from({ length: 72 }, (_unused, n) =>
    product({
      id: `PREVIEW-${n}`,
      title: `${CATEGORIES[n % CATEGORIES.length]} Preview Product ${n}`,
      price: `${19 + n * 3}.99 USD`,
      salePrice: n % 4 === 0 ? `${15 + n * 3}.99 USD` : '',
      gtin: gtin12(`2000000${String(n).padStart(4, '0')}`),
      mpn: `PREVIEW-MPN-${n}`,
      lastUpdated: '2026-12-29T09:00:00.000Z',
      productType: `Home > ${CATEGORIES[n % CATEGORIES.length]}`,
    }),
  );

  await db
    .prepare(
      'INSERT OR REPLACE INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)',
    )
    .bind('preview', 'Preview Merchant', 'test', 'approved')
    .run();
  await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'preview',
    sourceFeed: 'preview:fixture',
    now: new Date('2026-12-29T09:00:00.000Z'),
  });
  await publishCatalogue(db, { now: new Date('2026-12-29T10:00:00.000Z') });
  return { products: rows.length, rowsRead: 0 };
}

function seedFromProduction(db) {
  let rowsRead = 0;
  let products = 0;
  for (const table of TABLES) {
    const order = table.order === undefined ? '' : ` ORDER BY ${table.order}`;
    const limit = table.limit === undefined ? '' : ` LIMIT ${table.limit}`;
    const { rows, rowsRead: read } = readProduction(`SELECT * FROM ${table.name}${order}${limit}`);
    rowsRead += read;
    const written = insertAll(db, table.name, rows);
    if (table.name === 'catalog_published_product') products = written;
    process.stdout.write(`  ${table.name.padEnd(34)} read ${read}\twrote ${written}\n`);
  }
  return { products, rowsRead };
}

/* ────────────────────────────────────── run ─────────────────────────────── */

const mode = process.argv.includes('--production') ? 'production' : 'fixture';
const file = localDatabaseFile();
const db = fileBackedD1(file);

if (process.argv.includes('--fresh')) {
  await rebuildSchema(db);
} else {
  const existing = db.raw.prepare('SELECT COUNT(*) AS n FROM catalog_published_product').get().n;
  if (existing > 0) {
    process.stdout.write(
      `seed-preview-data: the local catalogue already holds ${existing} published products. ` +
        'Pass --fresh to rebuild the schema and start over.\n',
    );
    process.exit(0);
  }
}

process.stdout.write(`seed-preview-data: ${mode} -> ${file}\n`);
const result = mode === 'production' ? seedFromProduction(db) : await seedFromFixture(db);

const published = db.raw.prepare('SELECT COUNT(*) AS n FROM catalog_published_product').get().n;
const withImages = db.raw
  .prepare(
    /*
     * The photograph lives on the OFFER, not the published product — the
     * published row is denormalised for the list page and carries no image
     * at all. Counting the wrong table is how you report "72 with an image"
     * about a catalogue that renders 72 empty tiles.
     */
    `SELECT COUNT(DISTINCT p.product_id) AS n
       FROM catalog_published_product p
       JOIN catalog_product_offer o ON o.product_id = p.product_id
       JOIN catalog_merchant_offer m ON m.id = o.offer_id
      WHERE p.last_generation IS NULL
        AND m.image_url IS NOT NULL AND m.image_url <> ''`,
  )
  .get().n;
process.stdout.write(
  `seed-preview-data: ${published} published products (${withImages} with an image URL), ` +
    `${result.rowsRead} rows read from production.\n`,
);
/*
 * PRESENCE IS NOT USABILITY. The fixture's offers all carry an image_url, so
 * a count of non-empty URLs reports 72 of 72 and says nothing — the host is
 * cdn.example.invalid, and the proxy refuses every host but the ones in
 * IMAGE_HOSTS. The allowlist is read out of the worker rather than copied,
 * so this advisory cannot go stale when a second merchant is authorised.
 */
const allowed = [
  ...(await readFile(`${PACKAGE_ROOT}worker/catalog.ts`, 'utf8'))
    .match(/const IMAGE_HOSTS[^=]*=\s*\[([^\]]*)\]/s)?.[1]
    .matchAll(/'([^']+)'/g),
].map((match) => match[1]);
const servable = db.raw
  .prepare(
    `SELECT COUNT(DISTINCT p.product_id) AS n
       FROM catalog_published_product p
       JOIN catalog_product_offer o ON o.product_id = p.product_id
       JOIN catalog_merchant_offer m ON m.id = o.offer_id
      WHERE p.last_generation IS NULL
        AND (${allowed.map(() => 'm.image_url LIKE ?').join(' OR ') || '0'})`,
  )
  .get(...allowed.map((host) => `https://${host}/%`)).n;
process.stdout.write(
  `seed-preview-data: ${servable} of ${published} products have a photograph the image proxy ` +
    `will serve (hosts: ${allowed.join(', ')}).\n`,
);
if (servable < published) {
  process.stdout.write(
    `seed-preview-data: the other ${published - servable} render as empty tiles. ` +
      (mode === 'production'
        ? 'That is what production shows too, so it is worth looking at rather than hiding.\n'
        : 'Use --production before asking anybody to approve how the site LOOKS.\n'),
  );
}
