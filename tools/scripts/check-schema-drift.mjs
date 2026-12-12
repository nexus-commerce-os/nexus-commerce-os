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
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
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
/*
 * Or say outright where wrangler is. `--cwd` walks UP from the directory it is
 * given, which works when that directory is under the one that installed
 * wrangler and not otherwise — and the deploy script has to run this gate with
 * `--cwd` pointed at a Worker's own directory, which is not. So the caller that
 * already knows the path can hand it over instead of making this guess again.
 */
const wranglerFlag = argv.indexOf('--wrangler');
const wranglerGiven = wranglerFlag === -1 ? null : argv[wranglerFlag + 1];
const positional = argv.filter(
  (_, i) =>
    i !== cwdFlag && i !== cwdFlag + 1 && i !== wranglerFlag && i !== wranglerFlag + 1,
);
/*
 * Resolved against the caller's cwd BEFORE wrangler is run from somewhere else.
 * A relative `--config` plus a `--cwd` elsewhere makes wrangler look for
 * `tools/catalog-watchdog/tools/catalog-watchdog/wrangler.toml` and report a
 * missing file, which reads like a broken repository rather than a bad path.
 */
const [configGiven, databaseName] = positional;
const configPath = configGiven === undefined ? undefined : resolve(configGiven);
if (configPath === undefined || databaseName === undefined) {
  console.error(
    'usage: check-schema-drift.mjs <wrangler.toml> <database-name> [--cwd <dir-with-wrangler>]\n' +
      '                            [--wrangler <path to wrangler.js>]',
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
 * WRANGLER WITHOUT A SHELL.
 *
 * The obvious spelling — build one command string and hand it to a shell — is
 * a command injection, and CodeQL said so at high severity on the first push
 * of this file. The table names below come from the repository's own
 * migrations rather than from anyone untrusted, so it was not exploitable
 * today; it was one careless caller away from being so, and the fix is
 * cheaper than the argument.
 *
 * `execFileSync` with no shell is also why the binary is resolved by hand:
 * `npx wrangler` resolves through a `.cmd` shim on Windows, which cannot be
 * spawned without one (EINVAL). Running node on wrangler's own entry point
 * sidesteps both problems.
 */
const wranglerEntry = (() => {
  if (wranglerGiven !== null) {
    const given = resolve(wranglerGiven);
    if (!existsSync(given)) {
      console.error(`check-schema-drift: --wrangler ${given} does not exist.`);
      process.exit(2);
    }
    return given;
  }
  let dir = resolve(wranglerCwd);
  for (;;) {
    const candidate = join(dir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      console.error(
        `check-schema-drift: no wrangler installed at or above ${wranglerCwd}.\n` +
          '  It is not a dependency of this repository root — pass --cwd apps/web,\n' +
          '  or any directory that has it.',
      );
      process.exit(2);
    }
    dir = parent;
  }
})();

/*
 * ONE QUERY, UP TO THREE ATTEMPTS.
 *
 * Found by using this gate in a real deploy: a single D1 request failed, the
 * gate could not read the schema, and the deploy was refused. Failing closed is
 * right — an unreadable schema is not a passed check — but a dropped
 * connection is not drift, and a gate that aborts a correct deploy on one flaky
 * request is a gate people learn to skip.
 *
 * So the network gets three chances and the SCHEMA gets none: a reply that
 * parses is believed immediately, and a reply that says the column is missing
 * is not retried in the hope of a nicer answer.
 *
 * The failure also carried no stderr, only the command line, which said nothing
 * about what went wrong. It does now.
 */
const query = (sql) => {
  const attempts = 3;
  let last = null;
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      const raw = execFileSync(
        process.execPath,
        [
          wranglerEntry,
          'd1',
          'execute',
          databaseName,
          '--remote',
          '--config',
          configPath,
          '--json',
          '--command',
          sql,
        ],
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
      return JSON.parse(raw.slice(start))[0].results;
    } catch (error) {
      // stderr is where wrangler says what actually happened; `error.message`
      // is just the command line, which is how a transient network failure
      // came to look like a broken repository.
      const detail = [error.stderr, error.stdout, error.message]
        .map((part) => String(part ?? '').trim())
        .filter(Boolean)
        .join('\n')
        .slice(-600);
      last = new Error(detail || 'no output at all');
      if (attempt < attempts) {
        console.error(`check-schema-drift: attempt ${attempt} failed, retrying — ${detail.slice(-200)}`);
        // A short, blocking pause. There is nothing else for this process to do
        // and a deploy is waiting on the answer.
        try {
          execFileSync(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], { stdio: 'ignore' });
        } catch {
          /* a failed sleep must not become the reported failure */
        }
      }
    }
  }
  throw last ?? new Error('unreachable');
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
