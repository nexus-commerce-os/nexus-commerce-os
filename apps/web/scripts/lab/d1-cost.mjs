/*
 * WHAT ONE PAGE VIEW COSTS IN D1 ROW READS.
 *
 * Written after the free tier's daily row-read limit was exhausted and
 * /families, /price-drops and /categories started answering 503 while
 * /products fell back to a two-product static export. The cause was never
 * measured before it was shipped: the filter facets added statements that
 * each scan the published table joined with offers, and nobody had asked
 * what a single view costs.
 *
 * D1 bills rows READ, which is rows SCANNED and not rows returned — a
 * `COUNT(*)` over 226 products returns one row and reads all of them. So
 * this records every statement a real page render issues, asks SQLite for
 * each one's query plan, and charges every SCAN at the table's full height.
 *
 * ──────────────────────────────────────────────────────────────────────────
 * DO NOT TRUST THE ROW NUMBER. TRUST THE STATEMENT COUNT.
 *
 * This was measured against reality afterwards and the row estimate was wrong
 * by two orders of magnitude. For the same day this file was written,
 * Cloudflare reported 8,859,244 rows read across 12,230 queries — an average
 * of 724 rows PER QUERY. This harness, run on a 226-product fixture,
 * estimated roughly 5. SQLite's planner on a small local fixture picks index
 * searches where D1 on the real database evidently does not, and D1's own
 * accounting is not SQLite's.
 *
 * The STATEMENT COUNT is exact: it is a tally of calls, not a model of
 * anything, and it is the number that mattered — 27 per /products view, eight
 * of them five-table joins. Use `--json` and the statement count. Read the
 * row figure as "which statements are shaped expensively", never as a bill.
 *
 * `wrangler d1 info <db>` gives the real figures. It costs nothing and it is
 * the only honest source for rows read.
 * ──────────────────────────────────────────────────────────────────────────
 *
 * It is an ESTIMATE and is labelled one. SQLite's planner is not D1's, and
 * the figure here is a lower bound on a join's true cost because a scan
 * inside a loop is counted once. What it measures exactly, and what the
 * decisions rest on, is the STATEMENT COUNT and WHICH statements scan.
 *
 *   node scripts/lab/d1-cost.mjs            # measure
 *   node scripts/lab/d1-cost.mjs --json     # machine-readable
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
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

const AT = '2026-11-26T08:00:00.000Z';
const COUNT = Number(process.env.PRODUCTS ?? 226);
const CATEGORIES = ['Audio > Headphones', 'Audio > Speakers', 'Home > Lighting', 'Home > Cameras'];
const BRANDS = ['Alpha', 'Beta', 'Gamma', null];

/** A catalogue the size of the live one, so the scans cost what they cost. */
async function catalogue() {
  const db = createSqliteD1(await d1Schema());
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('nw','Northwind','test','approved')",
    )
    .run();
  const rows = [];
  for (let i = 0; i < COUNT; i += 1) {
    rows.push(
      product({
        id: `NW-${i + 1}`,
        title: `Northwind Item ${i + 1}`,
        price: `${(9 + (i % 400)).toFixed(2)} USD`,
        salePrice: i % 3 === 0 ? `${(8 + (i % 400)).toFixed(2)} USD` : '',
        gtin: gtin12(String(10000000000 + i)),
        mpn: `NW-MPN-${i + 1}`,
        lastUpdated: AT,
        productType: CATEGORIES[i % CATEGORIES.length],
      }),
    );
  }
  const imported = await importFeedArchive(zipOf(buildFeed(rows)), new D1OfferStore(db), {
    merchantId: 'nw',
    sourceFeed: 'test:shopping:0000',
    now: new Date(AT),
  });
  if (imported.applied !== true) throw new Error('the fixture feed did not import');
  const published = await publishCatalogue(db, { now: new Date('2026-11-26T12:00:00.000Z') });
  if (published.counts.eligible === 0) throw new Error('the fixture published nothing');

  /* Brand decisions on three quarters of them, as the live catalogue has. */
  const ids = db.raw.prepare('SELECT product_id, title FROM catalog_published_product').all();
  for (const [i, row] of ids.entries()) {
    const brand = BRANDS[i % BRANDS.length];
    if (brand === null) continue;
    await db
      .prepare(
        `INSERT INTO catalog_classification_override
           (id, subject, product_id, source_value, normalised_value, basis, evidence,
            rules_version, reason_code, review_state, decided_by, decided_at)
         VALUES (?, 'brand', ?, ?, ?, 'rule', 'fixture', 'test', 'fixture', 'accepted',
                 'fixture', ?)`,
      )
      .bind(`ov-${row.product_id}`, row.product_id, brand, brand, AT)
      .run();
  }
  return { db, published: published.counts.eligible };
}

/** Table heights, so a SCAN can be charged at what it really walks. */
function heights(db) {
  const out = new Map();
  for (const { name } of db.raw
    .prepare("SELECT name FROM sqlite_master WHERE type='table'")
    .all()) {
    try {
      out.set(name, db.raw.prepare(`SELECT COUNT(*) AS n FROM "${name}"`).get().n);
    } catch {
      /* a virtual or shadow table we cannot count is charged as one row */
      out.set(name, 1);
    }
  }
  return out;
}

/**
 * Charge a statement by its plan: every SCAN walks its table, every SEARCH
 * is an index lookup. Deliberately conservative — a scan nested in a loop is
 * counted once, so the real figure is higher, never lower.
 */
function estimate(db, sql, tall) {
  let plan;
  try {
    plan = db.raw.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
  } catch {
    return { rows: 0, scans: [], unplannable: true };
  }
  let rows = 0;
  const scans = [];
  for (const step of plan) {
    const detail = String(step.detail ?? '');
    const m = /SCAN (?:TABLE )?([A-Za-z0-9_]+)/.exec(detail);
    if (m !== null) {
      const n = tall.get(m[1]) ?? 1;
      rows += n;
      scans.push(`${m[1]}:${n}`);
    } else if (/SEARCH/.test(detail)) {
      rows += 1;
    }
  }
  return { rows, scans, unplannable: false };
}

/** Wraps a D1 so every statement a render issues is recorded. */
function recording(db, log) {
  const wrap = (sql, stmt) => ({
    bind: (...v) => wrap(sql, stmt.bind(...v)),
    all: async () => {
      log.push(sql);
      return stmt.all();
    },
    first: async (...a) => {
      log.push(sql);
      return stmt.first(...a);
    },
    run: async () => {
      log.push(sql);
      return stmt.run();
    },
  });
  return {
    raw: db.raw,
    prepare: (sql) => wrap(sql, db.prepare(sql)),
    exec: (...a) => db.exec(...a),
    batch: (...a) => db.batch(...a),
  };
}

const assets = () => ({ fetch: async () => new Response('x', { status: 404 }) });

async function measure(db, tall, path) {
  const log = [];
  const response = await handleCatalogPage(
    new Request(`https://honesttotal.com${path}`),
    { CATALOG: recording(db, log), ASSETS: assets() },
    'n',
  );
  const status = response === null ? 'static' : response.status;
  let rows = 0;
  let unplannable = 0;
  const scanning = [];
  for (const sql of log) {
    const e = estimate(db, sql, tall);
    if (e.unplannable) unplannable += 1;
    rows += e.rows;
    if (e.scans.length > 0) scanning.push({ sql: sql.replace(/\s+/g, ' ').trim(), scans: e.scans });
  }
  return { path, status, statements: log.length, estimatedRows: rows, unplannable, scanning, log };
}

const { db, published } = await catalogue();
const tall = heights(db);
if (process.env.DEBUG_HEIGHTS) {
  console.log(
    'published:',
    tall.get('catalog_published_product'),
    'offer:',
    tall.get('catalog_merchant_offer'),
  );
  const sample = 'SELECT COUNT(*) AS n FROM catalog_published_product';
  console.log('sample estimate:', JSON.stringify(estimate(db, sample, tall)));
}
const PAGES = [
  '/products',
  '/products?brand=Alpha&min=20&max=200&currency=USD',
  /*
   * THE UNBOUNDED ONES. A free-text search and an unknown brand are keys
   * nobody can enumerate in advance, so each one is a cache MISS and pays
   * full price. If a miss is expensive, a crawler walking a search box is a
   * quota bill.
   */
  '/products?q=zzqqxx',
  '/products?brand=NoSuchBrandAtAll',
  '/products?category=no-such-category',
  '/families',
];
const results = [];
for (const path of PAGES) results.push(await measure(db, tall, path));

const report = {
  measuredAt: new Date().toISOString(),
  method:
    'every statement one real page render issues, charged by SQLite EXPLAIN QUERY PLAN: ' +
    'each SCAN at its table height, each SEARCH at one row. An estimate, and a lower bound.',
  fixtureProducts: published,
  dailyFreeTierRows: 5_000_000,
  pages: results,
};

if (process.env.DUMP_SQL) {
  const r = results.find((x) => x.path === process.env.DUMP_SQL) ?? results[0];
  const seen = new Map();
  for (const sql of r.log) {
    const k = sql.replace(/\s+/g, ' ').trim();
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  let i = 0;
  for (const [sql, n] of seen) {
    i += 1;
    const tables = [
      ...new Set((sql.match(/(?:FROM|JOIN)\s+([a-z_]+)/g) ?? []).map((x) => x.split(/\s+/)[1])),
    ];
    console.log(`${String(i).padStart(2)}. x${n}  [${tables.join(', ')}]`);
    console.log(`    ${sql.slice(0, 135)}`);
  }
  console.log(`\nTOTAL ${r.log.length} statements, ${seen.size} distinct, on ${r.path}`);
  process.exit(0);
}

if (process.argv.includes('--json')) {
  writeFileSync('scripts/lab/d1-cost.json', JSON.stringify(report, null, 2));
}
console.log(`fixture: ${published} published products\n`);
for (const r of results) {
  const views = Math.floor(5_000_000 / Math.max(r.estimatedRows, 1));
  console.log(
    `${r.path}\n  status ${r.status}  statements ${r.statements}  unplannable ${r.unplannable}  ` +
      `est. rows/view ~${r.estimatedRows.toLocaleString()}  ` +
      `=> ~${views.toLocaleString()} views/day on the free tier`,
  );
  const worst = r.scanning
    .map((s) => ({ ...s, n: s.scans.reduce((a, x) => a + Number(x.split(':')[1]), 0) }))
    .sort((a, b) => b.n - a.n)
    .slice(0, 3);
  for (const w of worst) console.log(`    ~${w.n} rows  ${w.sql.slice(0, 92)}`);
  console.log();
}
