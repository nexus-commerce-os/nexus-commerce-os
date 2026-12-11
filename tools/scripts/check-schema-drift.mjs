/*
 * IS THE DATABASE THE ONE THE CODE EXPECTS?
 *
 * On 11 Dec 2026 `config_fingerprint` shipped in the code and the migration
 * that adds the column was never applied to production. Every feed retrieval
 * failed from that moment with `D1_ERROR: no such column:
 * config_fingerprint`, eight times in a row, and NOTHING SAID SO. The cycles
 * ran. The cycles were recorded as `ran`. Publication reported
 * "catalogue_unchanged" — which was true, and true for the worst reason: the
 * feed could not be read at all, so nothing could change.
 *
 * Every gate was green again, for the same reason as INC-0001: the tests run
 * against a SQLite database built by replaying the whole migrations
 * directory, so the schema under test is always the newest one. The schema in
 * production is whatever somebody remembered to apply.
 *
 * This reads the migrations on disk, extracts every table and every added
 * column, and asks the live database whether it has them. It writes nothing.
 *
 *   node tools/scripts/check-schema-drift.mjs <wrangler.toml> <database-name>
 *
 * It needs `wrangler` on PATH and an authenticated session, so it belongs in
 * a deploy step rather than in CI, which has neither.
 */
import { execSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const argv = process.argv.slice(2);
const cwdFlag = argv.indexOf('--cwd');
/*
 * WHERE TO RUN WRANGLER. It is not a dependency of this repository's root —
 * only `apps/web` on the release lineage installs it — so `npx wrangler` from
 * anywhere else downloads it first and can fail outright behind a slow link.
 * Point this at a directory that already has it.
 */
const wranglerCwd = cwdFlag === -1 ? process.cwd() : argv[cwdFlag + 1];
const [configPath, databaseName] = argv.filter(
  (_, i) => i !== cwdFlag && i !== cwdFlag + 1,
);
if (configPath === undefined || databaseName === undefined) {
  console.error(
    'usage: check-schema-drift.mjs <wrangler.toml> <database-name> [--cwd <dir-with-wrangler>]',
  );
  process.exit(2);
}

/*
 * The migrations directory, relative to this script rather than to the
 * caller's working directory — a drift check that silently examines nothing
 * because it was run from the wrong folder is worse than no check.
 */
const here = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const migrationsDir = resolve(here, '..', '..', 'services', 'catalog', 'migrations-d1');

const files = readdirSync(migrationsDir)
  .filter((name) => name.endsWith('.sql'))
  .sort();

if (files.length === 0) {
  console.error(`check-schema-drift: no migrations found in ${migrationsDir}`);
  process.exit(1);
}

/*
 * What the migrations say should exist. Tables that a later migration DROPS
 * are removed again, so a rebuild-and-rename (0010 does exactly that) does
 * not leave a phantom `catalog_alert_new` in the expectations.
 */
const tables = new Set();
const columns = new Map(); // table -> Set<column>

const addColumn = (table, column) => {
  if (!columns.has(table)) columns.set(table, new Set());
  columns.get(table).add(column);
};

for (const file of files) {
  const sql = readFileSync(join(migrationsDir, file), 'utf8')
    // Comments first: these files carry a great deal of prose, and prose
    // mentioning `CREATE TABLE` would otherwise become an expectation.
    .replace(/--[^\n]*/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  for (const match of sql.matchAll(/CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?([A-Za-z0-9_]+)/gi)) {
    tables.add(match[1]);
  }
  for (const match of sql.matchAll(/DROP\s+TABLE\s+(?:IF\s+EXISTS\s+)?([A-Za-z0-9_]+)/gi)) {
    tables.delete(match[1]);
    columns.delete(match[1]);
  }
  for (const match of sql.matchAll(
    /ALTER\s+TABLE\s+([A-Za-z0-9_]+)\s+RENAME\s+TO\s+([A-Za-z0-9_]+)/gi,
  )) {
    const [, from, to] = match;
    tables.delete(from);
    tables.add(to);
    if (columns.has(from)) {
      columns.set(to, new Set([...(columns.get(to) ?? []), ...columns.get(from)]));
      columns.delete(from);
    }
  }
  for (const match of sql.matchAll(
    /ALTER\s+TABLE\s+([A-Za-z0-9_]+)\s+ADD\s+COLUMN\s+([A-Za-z0-9_]+)/gi,
  )) {
    addColumn(match[1], match[2]);
  }
}

/*
 * `execSync` with a shell, not `execFileSync`: wrangler is a `.cmd` shim on
 * Windows and spawning one without a shell fails with EINVAL. The SQL is
 * written by this file and contains no interpolated input beyond table names
 * that came out of the migrations, so double-quoting it is sufficient.
 */
const query = (sql) => {
  const raw = execSync(
    `npx wrangler d1 execute ${databaseName} --remote --config "${configPath}" --json ` +
      `--command "${sql.replace(/"/g, '\\"')}"`,
    {
      cwd: wranglerCwd,
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  const start = raw.indexOf('[');
  if (start === -1) {
    throw new Error(`wrangler printed no JSON: ${raw.trim().slice(0, 200)}`);
  }
  const parsed = JSON.parse(raw.slice(start));
  return parsed[0].results;
};


let live;
try {
  live = query("SELECT name FROM sqlite_master WHERE type = 'table'").map((row) => row.name);
} catch (error) {
  console.error(`check-schema-drift: could not read the database: ${error.message}`);
  process.exit(1);
}

const missingTables = [...tables].filter((name) => !live.includes(name)).sort();
const missingColumns = [];

for (const [table, expected] of columns) {
  if (!live.includes(table)) continue; // already reported as a missing table
  const present = new Set(query(`SELECT name FROM pragma_table_info('${table}')`).map((r) => r.name));
  for (const column of expected) {
    if (!present.has(column)) missingColumns.push(`${table}.${column}`);
  }
}

if (missingTables.length > 0 || missingColumns.length > 0) {
  console.error('check-schema-drift: FAILED — the database is older than the code');
  for (const name of missingTables) console.error(`  missing table:  ${name}`);
  for (const name of missingColumns.sort()) console.error(`  missing column: ${name}`);
  console.error('');
  console.error('  Apply the migrations before deploying. A Worker that queries a column the');
  console.error('  database does not have fails on EVERY row, and the failure is recorded');
  console.error('  per source rather than raised — which is how this went eight cycles unseen.');
  process.exit(1);
}

console.log(
  `check-schema-drift: OK — ${tables.size} table(s) and ` +
    `${[...columns.values()].reduce((n, set) => n + set.size, 0)} added column(s) ` +
    `from ${files.length} migration(s) are all present in ${databaseName}.`,
);
