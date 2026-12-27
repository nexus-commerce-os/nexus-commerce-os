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
const pg = require("pg");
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
