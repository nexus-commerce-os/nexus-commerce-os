#!/usr/bin/env node
/*
 * WHERE THE ROW READS ACTUALLY GO.
 *
 * Written after INC-0015, where the D1 free tier's 5,000,000 daily row reads
 * were exhausted and the site served a two-product fallback for hours.
 *
 * THE MEASUREMENT THAT DOES NOT WORK, AND WHY IT IS RECORDED HERE.
 *
 * `wrangler d1 info` reports `rows_read_24h`, and the obvious thing to do
 * with it is to read it, make a request, read it again and call the
 * difference the cost of that request. That was tried on 2026-12-29 and it
 * does not work. The figure is a ROLLING 24-hour total, so the window's
 * trailing edge moves while you measure: ten page views in a row produced a
 * delta of MINUS 181,886, an idle minute produced 0, and a search produced
 * 0. Those are not small errors, they are not noise, and averaging more
 * samples does not fix a window that slides. Do not do it. The quota itself
 * is enforced per CALENDAR day, resetting at 00:00 UTC, which the rolling
 * figure does not describe either.
 *
 * TWO THINGS THAT DO WORK, both from Cloudflare's own data:
 *
 *   insights  `wrangler d1 insights` — per-QUERY totals over a time window,
 *             from D1's analytics. Says which statement is expensive and how
 *             often it ran. With no database name it covers every D1
 *             database in the account, which is what "measure the
 *             account-wide workload" requires.
 *
 *   cost      `wrangler d1 execute --json` returns `meta.rows_read` for the
 *             statement it just ran. Exact, per statement, and the right way
 *             to compare a rewrite against the query it replaces: run both,
 *             confirm identical results, then compare the two numbers.
 *
 * Both use wrangler's own session. Neither reads, prints or asks for a
 * token.
 *
 *   node tools/scripts/d1-row-cost.mjs insights [--all] [--limit 12] [--days 1]
 *   node tools/scripts/d1-row-cost.mjs cost "SELECT ..."
 *
 * LIMITATIONS, since a measurement whose limits are unstated is a claim.
 *   · `insights` buckets by query shape, so two call sites sharing a
 *     statement are summed. Attribution to a route is inference, not data.
 *   · `--days 1` is still a rolling window. It is fine for "which statement
 *     is expensive", which is a ratio, and NOT fine for "how many rows did
 *     we use today", which is a calendar-day figure.
 *   · `cost` runs the statement against PRODUCTION. Read-only statements
 *     only. It spends the rows it measures.
 *   · A cold cache, a generation change and a cache stampede each change
 *     what runs; none of them changes what a given statement costs.
 */
import { spawnSync } from 'node:child_process';

const DB = 'honesttotal-catalog-prod';
const args = process.argv.slice(2);
const mode = args[0];

function wrangler(argv) {
  const run = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...argv], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
  });
  if (run.status !== 0) {
    process.stderr.write(run.stderr || run.stdout || '');
    process.exit(run.status ?? 1);
  }
  const text = run.stdout ?? '';
  const start = text.indexOf('[');
  const brace = text.indexOf('{');
  const from = start === -1 ? brace : brace === -1 ? start : Math.min(start, brace);
  if (from === -1) {
    process.stderr.write(`no JSON in wrangler output:\n${text}\n`);
    process.exit(1);
  }
  try {
    return JSON.parse(text.slice(from));
  } catch (error) {
    process.stderr.write(`unparseable wrangler output: ${error.message}\n`);
    process.exit(1);
  }
}

const flag = (name, fallback) => {
  const at = args.indexOf(`--${name}`);
  return at === -1 ? fallback : args[at + 1];
};

if (mode === 'insights') {
  const limit = Number(flag('limit', '12'));
  const days = Number(flag('days', '1'));
  const everyDatabase = args.includes('--all');
  const rows = wrangler([
    'd1',
    'insights',
    ...(everyDatabase ? [] : [DB]),
    '--time-period',
    `${days}d`,
    '--sort-by',
    'reads',
    '--limit',
    String(limit),
    '--json',
  ]);
  const list = Array.isArray(rows) ? rows : (rows.result ?? []);
  const total = list.reduce((sum, r) => sum + Number(r.totalRowsRead ?? 0), 0);
  const statements = list.reduce((sum, r) => sum + Number(r.numberOfTimesRun ?? 0), 0);
  console.log(
    `${everyDatabase ? 'every D1 database in the account' : DB} — rolling ${days}d, top ${limit} by rows read`,
  );
  console.log(`total in these rows: ${total.toLocaleString()} across ${statements} runs\n`);
  for (const r of list) {
    const read = Number(r.totalRowsRead ?? 0);
    const runs = Number(r.numberOfTimesRun ?? 0);
    const share = total === 0 ? 0 : (read / total) * 100;
    const sql = String(r.query ?? '').replace(/\s+/g, ' ').slice(0, 110);
    console.log(
      `${String(read).padStart(10)}  ${share.toFixed(1).padStart(5)}%  ${String(runs).padStart(5)} runs  ${Math.round(read / Math.max(runs, 1))
        .toString()
        .padStart(7)}/run  ${sql}`,
    );
  }
  console.log(
    '\nA statement whose rows/run exceeds its table size is reading the table more than once:' +
      '\nlook for a correlated subquery before looking at anything else.',
  );
} else if (mode === 'cost') {
  const sql = args[1];
  if (!sql) {
    console.error('usage: d1-row-cost.mjs cost "SELECT ..."');
    process.exit(2);
  }
  if (/^\s*(insert|update|delete|drop|alter|create|replace|pragma)\b/i.test(sql)) {
    console.error('refusing: this runs against production. Read-only statements only.');
    process.exit(2);
  }
  const out = wrangler(['d1', 'execute', DB, '--remote', '--json', '--command', sql]);
  const first = Array.isArray(out) ? out[0] : out;
  const meta = first?.meta ?? {};
  console.log(`rows_read     ${Number(meta.rows_read ?? 0).toLocaleString()}`);
  console.log(`rows_written  ${Number(meta.rows_written ?? 0).toLocaleString()}`);
  console.log(`duration_ms   ${meta.duration ?? '?'}`);
  console.log(`result_rows   ${(first?.results ?? []).length}`);
} else {
  console.error(
    'usage:\n  d1-row-cost.mjs insights [--all] [--limit N] [--days N]\n  d1-row-cost.mjs cost "SELECT ..."\n\n' +
      'Never measure per-request cost by differencing rows_read_24h: it is a rolling\n' +
      'window and the arithmetic produces negative "costs". See the header.',
  );
  process.exit(2);
}
