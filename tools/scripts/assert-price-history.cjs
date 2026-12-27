#!/usr/bin/env node
/*
 * PRICE HISTORY, READ FROM THE DATABASE and not from a log line the job wrote.
 *
 * A file for the same reason as assert-feed-cycle.cjs: an inline script in a
 * workflow is a program no formatter formats and no parser parses, and one
 * apostrophe inside it is a silent truncation. INC-0017.
 *
 * The table is `merchant_offer`. The first version of this queried
 * `catalog.offer`, which does not exist, and failed the job AFTER the
 * pipeline had already succeeded.
 */
/*
 * `pg` IS RESOLVED FROM THE WORKING DIRECTORY, NOT FROM THIS FILE.
 *
 * THIS IS THE BUG THAT MOVING THE SCRIPT INTRODUCED. Inline in the workflow,
 * `node -e` resolved `pg` from the step's cwd — services/catalog, where pnpm
 * installs it. As a file under tools/scripts/, CommonJS resolves from THIS
 * directory upward and never looks in services/catalog/node_modules, so the
 * extracted script died with MODULE_NOT_FOUND on the 10:22 UTC run of
 * 27 Dec 2026 — a fix for INC-0017 that broke the job it was fixing.
 *
 * pnpm does not hoist, so there is no root node_modules to fall back on.
 * Resolving from process.cwd() is what the inline version did, stated
 * explicitly instead of inherited from how the script happened to be invoked.
 */
const { createRequire } = require("node:module");
const { join } = require("node:path");
const fromCwd = createRequire(join(process.cwd(), "package.json"));
let pg;
try {
  pg = fromCwd("pg");
} catch (error) {
  /* A clear sentence beats a raw MODULE_NOT_FOUND, because the next person
   * to see this will be reading a workflow log and not this file. */
  console.error(
    "::error::cannot load 'pg' from " +
      process.cwd() +
      " — this script must run with a working directory that has pg installed " +
      "(services/catalog). Original: " +
      String(error && error.message),
  );
  process.exit(1);
}
(async () => {
  const pool = new pg.Pool({ connectionString: process.env.HONESTTOTAL_PG_DSN });
  const offers = await pool.query("select count(*)::int n from catalog.merchant_offer");
  const history = await pool.query("select count(*)::int n from catalog.offer_price_history");
  const runs = await pool.query("select status, count(*)::int n from catalog.import_run group by status order by status");
  console.log("offers:", offers.rows[0].n, "price history rows:", history.rows[0].n);
  console.table(runs.rows);
  await pool.end();
  if (offers.rows[0].n !== 26) { console.error("::error::expected 26 offers, got " + offers.rows[0].n); process.exit(1); }
  if (history.rows[0].n < 26) { console.error("::error::price history did not accumulate"); process.exit(1); }
})().catch((e) => { console.error(e); process.exit(1); });
