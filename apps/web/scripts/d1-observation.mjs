#!/usr/bin/env node
/*
 * THE 24-HOUR OBSERVATION WINDOW, MEASURED RATHER THAN ESTIMATED.
 *
 * The free tier allows 5,000,000 D1 rows read a day and this project's internal
 * target is under 2,000,000, with headroom. Deciding whether we are under it
 * needs a number that came from production, not a number derived from
 * per-request costs multiplied by a guess at traffic.
 *
 * WHY NOT THE OBVIOUS METHOD. The rolling `rows_read_24h` counter looks like
 * the right thing to difference: read it, wait, read it again, subtract. It is
 * not. Differencing it once produced MINUS 181,886 rows for ten page views,
 * because the window slides — the old end of it falls away while you wait, so
 * the difference measures the traffic that aged out, not the traffic that
 * arrived. A negative row count is the only reason that error was ever caught.
 *
 * WHAT THIS DOES INSTEAD. `d1 insights` reports, per distinct query shape,
 * `totalRowsRead` and `numberOfTimesRun` over a stated period. Summed across
 * every shape over one day, that IS the day's rows read — an aggregate D1
 * computed, not one we inferred. It also survives the session dying halfway,
 * because each run appends one self-contained row.
 *
 * Usage:
 *   node scripts/d1-observation.mjs --note "pre-deploy baseline"
 *   node scripts/d1-observation.mjs --period 1d --note "window hour 6"
 *
 * The ledger is append-only. A run NEVER edits or removes an earlier row:
 * a measurement that can be revised is not evidence.
 */
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const LEDGER = join(packageRoot, 'docs', 'd1-observation.jsonl');
const DATABASE = 'honesttotal-catalog-prod';
const DAILY_LIMIT = 5_000_000;
const DAILY_TARGET = 2_000_000;

const args = process.argv.slice(2);
const readArg = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
};
const period = readArg('period', '1d');
const note = readArg('note', '');
const dryRun = args.includes('--dry-run');

/* Enough shapes that the tail is not silently dropped; the sum is only the
 * day's total if every shape is in it. */
const SHAPE_LIMIT = 200;

/*
 * This network drops Cloudflare API calls often enough that a single-shot
 * measurement is not a measurement. A timeout is transient and worth retrying;
 * an expired token or a rejected query is not, and must surface rather than be
 * retried into a confusing timeout. The distinction matters because a
 * Cloudflare API ERROR is itself valid JSON, so "it returned something" is not
 * the same as "it worked".
 */
const TRANSIENT = /timed out|could not be reached|fetch failed|ECONNRESET|ETIMEDOUT|socket hang up/i;

function insightsOnce() {
  const raw = execFileSync(
    process.execPath,
    [
      join(packageRoot, '..', '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
      'd1',
      'insights',
      DATABASE,
      '--json',
      '--sort-by',
      'reads',
      '--count',
      String(SHAPE_LIMIT),
      '--timePeriod',
      period,
    ],
    { cwd: packageRoot, encoding: 'utf8', env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' } },
  );
  /* Wrangler prints a progress indicator before the JSON. */
  const start = raw.indexOf('[');
  if (start === -1) throw new Error(`no JSON in wrangler output: ${raw.slice(0, 200)}`);
  return JSON.parse(raw.slice(start));
}

function insights() {
  let last;
  for (let attempt = 1; attempt <= 8; attempt += 1) {
    try {
      return insightsOnce();
    } catch (error) {
      const text = `${error.stdout ?? ''}${error.stderr ?? ''}${error.message ?? ''}`;
      if (!TRANSIENT.test(text)) throw error;
      last = error;
      const waitMs = 5000 * attempt;
      console.error(`attempt ${attempt} timed out; retrying in ${waitMs / 1000}s`);
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, waitMs);
    }
  }
  throw new Error(`d1 insights unreachable after 8 attempts: ${last?.message ?? 'unknown'}`);
}

const shapes = insights();
if (shapes.length >= SHAPE_LIMIT) {
  /* Refuse to report a total that is really a truncation. */
  throw new Error(
    `${shapes.length} query shapes returned, which is the limit — the sum would be a floor, not a total. Raise SHAPE_LIMIT.`,
  );
}

const rowsRead = shapes.reduce((n, s) => n + (s.totalRowsRead ?? 0), 0);
const rowsWritten = shapes.reduce((n, s) => n + (s.totalRowsWritten ?? 0), 0);
const runs = shapes.reduce((n, s) => n + (s.numberOfTimesRun ?? 0), 0);

const worst = [...shapes]
  .sort((a, b) => (b.totalRowsRead ?? 0) - (a.totalRowsRead ?? 0))
  .slice(0, 5)
  .map((s) => ({
    rows_read: s.totalRowsRead,
    runs: s.numberOfTimesRun,
    rows_per_run: s.numberOfTimesRun ? Math.round(s.totalRowsRead / s.numberOfTimesRun) : null,
    query: String(s.query ?? '').replace(/\s+/g, ' ').slice(0, 160),
  }));

const row = {
  measured_at: new Date().toISOString(),
  period,
  database: DATABASE,
  query_shapes: shapes.length,
  rows_read: rowsRead,
  rows_written: rowsWritten,
  statement_runs: runs,
  pct_of_free_limit: Number(((rowsRead / DAILY_LIMIT) * 100).toFixed(2)),
  pct_of_internal_target: Number(((rowsRead / DAILY_TARGET) * 100).toFixed(2)),
  under_target: rowsRead < DAILY_TARGET,
  source: 'wrangler d1 insights (aggregated by D1, not differenced from a rolling counter)',
  note,
  top_consumers: worst,
};

const banner = row.under_target ? 'UNDER' : 'OVER';
console.log(`${banner} target: ${rowsRead.toLocaleString()} rows read over ${period}`);
console.log(
  `  ${row.pct_of_internal_target}% of the 2,000,000 internal target · ${row.pct_of_free_limit}% of the 5,000,000 free limit`,
);
console.log(`  ${runs.toLocaleString()} statement runs across ${shapes.length} query shapes`);
for (const w of worst) {
  console.log(`  ${String(w.rows_read).padStart(9)}  ${String(w.runs).padStart(5)}x  ${w.query}`);
}

if (dryRun) {
  console.log('\n--dry-run: nothing appended');
} else {
  appendFileSync(LEDGER, `${JSON.stringify(row)}\n`, 'utf8');
  const lines = existsSync(LEDGER)
    ? readFileSync(LEDGER, 'utf8').split('\n').filter(Boolean).length
    : 0;
  console.log(`\nappended to docs/d1-observation.jsonl (${lines} measurement${lines === 1 ? '' : 's'})`);
}
