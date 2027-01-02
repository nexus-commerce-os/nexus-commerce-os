/*
 * WHAT A PRECOMPUTED CATALOGUE COSTS AS IT GROWS.
 *
 * SIMULATION, NOT PRODUCTION. Every figure here comes from an in-process
 * SQLite database standing in for D1, so the statement counts are real and the
 * ROW counts are this engine's, not Cloudflare's billed `rows_read`. Anything
 * that says "rows read" about production has to come from `wrangler d1 info`
 * or `d1 insights`, never from here. What this CAN answer is how the shape
 * scales: whether a ten-thousand-product catalogue costs ten times a
 * thousand-product one, or the same.
 *
 *   node apps/web/scripts/lab/read-model-scale.mjs [sizes...]
 */
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const webRoot = resolve(here, '../..');
const load = (p) => import(pathToFileURL(resolve(webRoot, p)).href);

const { handleCatalogPage } = await load('.worker-test/worker/catalog.js');
const { createSqliteD1, d1Schema } = await load(
  '../../services/catalog/test/helpers/sqlite-d1.mjs',
);
const catalog = await load('../../services/catalog/dist/index.js');
const feed = await load('../../services/catalog/test/fixtures/synthetic-feed.mjs');

const SCHEMA = await d1Schema();
const SIZES = process.argv.slice(2).length
  ? process.argv.slice(2).map(Number)
  : [218, 1000, 5000, 10000];

/** Counts statements, so a cost is measured rather than reasoned about. */
function counting(db) {
  const log = [];
  /*
   * `__inner` exists because `batch()` is handed the prepared statements
   * themselves and the fixture's SQLite stand-in reaches into them. A wrapper
   * that only pretends to be a statement works for `first`/`all`/`run` and
   * breaks the moment a publication batches -- which is the measurement this
   * script was written for. So the wrapper carries the real statement, and
   * `batch` unwraps and counts.
   */
  const wrap = (sql, st) => ({
    __inner: st,
    __sql: sql,
    bind: (...v) => wrap(sql, st.bind(...v)),
    all: async () => (log.push(sql), st.all()),
    first: async (...a) => (log.push(sql), st.first(...a)),
    run: async () => (log.push(sql), st.run()),
  });
  return {
    db: {
      raw: db.raw,
      prepare: (sql) => wrap(sql, db.prepare(sql)),
      exec: (...a) => db.exec(...a),
      batch: (statements) => {
        for (const statement of statements) log.push(statement.__sql ?? '(batched)');
        return db.batch(statements.map((statement) => statement.__inner ?? statement));
      },
    },
    log,
  };
}

function freshCache() {
  const store = new Map();
  globalThis.caches = {
    default: {
      match: async (k) => store.get(k.url),
      put: async (k, v) => {
        store.set(k.url, v.clone());
      },
    },
  };
}

const assets = () => ({ fetch: async () => new Response('x', { status: 404 }) });

async function build(n) {
  const now = new Date();
  const at = now.toISOString();
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      "INSERT INTO catalog_merchant (id, name, network, relationship) VALUES ('nw','Northwind','test','approved')",
    )
    .run();
  const rows = [];
  for (let i = 0; i < n; i += 1) {
    rows.push(
      feed.product({
        id: `NW-${i + 1}`,
        title: `Northwind Item ${i + 1}`,
        price: `${(19 + (i % 400)).toFixed(2)} USD`,
        salePrice: '',
        gtin: feed.gtin12(String(10000000000 + i)),
        mpn: `NW-MPN-${i + 1}`,
        lastUpdated: at,
        productType: i % 2 === 0 ? 'Home > Drinkware' : 'Home > Lighting',
      }),
    );
  }
  await catalog.importFeedArchive(
    feed.zipOf(feed.buildFeed(rows)),
    new catalog.D1OfferStore(db),
    { merchantId: 'nw', sourceFeed: 'test:shopping:0000', now },
  );
  return { db, now };
}

async function render(db, path) {
  const response = await handleCatalogPage(
    new Request(`https://honesttotal.com${path}`),
    { CATALOG: db, ASSETS: assets() },
    'n',
  );
  if (response === null) throw new Error(`${path} fell through to the static export`);
  if (response.status !== 200) throw new Error(`${path} returned ${response.status}`);
  return await response.text();
}

console.log(
  'products | publish ms | pub stmt/rm | cold / | cold /products | warm | 6-burst |    stored | rollback',
);
for (const n of SIZES) {
  const { db, now } = await build(n);

  /* PUBLICATION, including what the read models add to it. */
  const pub = counting(db);
  const t0 = Date.now();
  const published = await catalog.publishCatalogue(pub.db, { now });
  const publishMs = Date.now() - t0;
  if (published.counts.eligible !== n) {
    throw new Error(`published ${published.counts.eligible} of ${n}`);
  }
  const rmWritten = published.readModels?.written ?? 0;
  const publishStatements = pub.log.length;

  /* COLD, with the precomputed rows in place. */
  freshCache();
  catalog.resetReadModelAvailability();
  const coldHome = counting(db);
  await render(coldHome.db, '/');
  freshCache();
  catalog.resetReadModelAvailability();
  const coldList = counting(db);
  await render(coldList.db, '/products');

  /* WARM: the second view in the same colo. */
  freshCache();
  catalog.resetReadModelAvailability();
  await render(db, '/products');
  const warm = counting(db);
  await render(warm.db, '/products');

  /* SIX AT ONCE onto a cold cache. */
  freshCache();
  catalog.resetReadModelAvailability();
  const burst = counting(db);
  await Promise.all(Array.from({ length: 6 }, () => render(burst.db, '/products')));

  /*
   * ROLLBACK: the pointer moves back, which changes the live generation and
   * therefore the epoch, so the precomputed rows for the newer epoch become
   * unreachable rather than wrong. The page must still render.
   */
  /*
   * ROLLBACK, and the pointer is CHECKED rather than assumed.
   *
   * The first version of this script rolled back to `generation - 1` after a
   * publication that had not gone live, so it rolled back from 1 to 1 and the
   * "renders" in this column meant nothing. `publishCatalogue` returns a
   * non-null `generation` for a generation it BUILT: a shrinking catalogue is
   * refused with `outcome: null`, `rejected: null` and `skipped: null`
   * together. So the second generation GROWS, and `outcome` is what says the
   * pointer moved.
   */
  let rollback = 'n/a';
  let readModelBytes = 0;
  let epochRows = 0;
  try {
    const grown = [];
    for (let i = 0; i < Math.ceil(n * 1.2); i += 1) {
      grown.push(
        feed.product({
          id: `NW-${i + 1}`,
          title: `Northwind Item ${i + 1}`,
          price: `${(19 + (i % 400)).toFixed(2)} USD`,
          salePrice: '',
          gtin: feed.gtin12(String(10000000000 + i)),
          mpn: `NW-MPN-${i + 1}`,
          lastUpdated: new Date().toISOString(),
          productType: i % 2 === 0 ? 'Home > Drinkware' : 'Home > Lighting',
        }),
      );
    }
    await catalog.importFeedArchive(
      feed.zipOf(feed.buildFeed(grown)),
      new catalog.D1OfferStore(db),
      { merchantId: 'nw', sourceFeed: 'test:shopping:0000', now: new Date() },
    );
    const second = await catalog.publishCatalogue(db, { now: new Date() });
    if (second.outcome === null) {
      rollback = `no-2nd:${second.skipped ?? JSON.stringify(second.rejected) ?? 'not live'}`;
    } else {
      await catalog.refreshReadModels(db, new catalog.PublicCatalogue(db), new Date(), {
        maxDeletes: 500,
      });
      const before = (
        await db.prepare('SELECT live_generation AS g FROM catalog_publication_pointer').first()
      ).g;
      await new catalog.GenerationPublisher(db).rollbackTo(second.outcome.previousGeneration, {
        at: new Date().toISOString(),
        decidedBy: 'lab',
        detail: 'read-model scale lab',
      });
      const after = (
        await db.prepare('SELECT live_generation AS g FROM catalog_publication_pointer').first()
      ).g;
      if (after === before) {
        rollback = 'POINTER DID NOT MOVE';
      } else {
        freshCache();
        catalog.resetReadModelAvailability();
        const html = await render(db, '/products');
        rollback = html.includes('Northwind Item') ? `renders ${before}->${after}` : 'EMPTY';
      }
    }

    /* STORAGE: what one epoch's answers actually occupy, and how many rows. */
    const size = await db
      .prepare(
        `SELECT COUNT(*) AS rows, COALESCE(SUM(LENGTH(payload)), 0) AS bytes
           FROM catalog_generation_read_model`,
      )
      .first();
    epochRows = Number(size.rows);
    readModelBytes = Number(size.bytes);
  } catch (error) {
    rollback = `error:${error instanceof Error ? error.message.slice(0, 34) : 'unknown'}`;
  }

  console.log(
    [
      String(n).padStart(8),
      String(publishMs).padStart(10),
      `${publishStatements}/${rmWritten}`.padStart(8),
      String(coldHome.log.length).padStart(7),
      String(coldList.log.length).padStart(14),
      String(warm.log.length).padStart(4),
      String(burst.log.length).padStart(7),
      `${epochRows}r/${(readModelBytes / 1024).toFixed(1)}K`.padStart(11),
      rollback,
    ].join(' | '),
  );
}
