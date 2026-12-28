/**
 * Apply the real migrations to the LOCAL D1 that `wrangler dev --local` uses.
 *
 * WHY THIS EXISTS. The browser suite starts `wrangler dev --local`, whose D1
 * had no schema at all: every catalogue query failed with "no such table:
 * catalog_publication_pointer". That was invisible, because a failed read
 * fell through to the exported static page and answered 200 — so the suite
 * went green while screenshotting a two-product static export instead of the
 * catalogue it was written to check. INC-0015 made a failed read answer 503,
 * and Playwright's readiness probe stopped getting a 200, which is how the
 * missing schema finally showed up.
 *
 * The migrations are read from the directory, never a hardcoded list, for the
 * same reason `d1Schema()` in the test helpers does: a hardcoded list drifts
 * the moment a new migration lands.
 *
 * This touches LOCAL state only. `--local` means wrangler keeps everything in
 * .wrangler/state and asks Cloudflare for nothing — no credential, no
 * production read. Reading production here is what caused INC-0015.
 */
import { readdir } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';

/*
 * Resolve wrangler's own entry rather than shelling out to `npx`. On Windows
 * spawnSync('npx.cmd', ...) returned status null — it never ran — and the
 * failure looked like a bad migration, which cost a round of debugging.
 */
const WRANGLER = (() => {
  /* `require.resolve('wrangler/bin/wrangler.js')` is ERR_PACKAGE_PATH_NOT_EXPORTED
   * — wrangler does not export its bin as a subpath — so resolve the package
   * directory from its manifest and go to the bin from there. Both the
   * workspace copy and the hoisted root copy are tried, because pnpm puts it
   * in either depending on how the workspace was installed. */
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
  throw new Error('seed-local-d1: wrangler is not installed — run pnpm install');
})();

const DIR = fileURLToPath(new URL('../../../services/catalog/migrations-d1/', import.meta.url));
const DB = 'honesttotal-catalog-prod';

const names = (await readdir(DIR)).filter((n) => n.endsWith('.sql')).sort();
if (names.length === 0) throw new Error(`no migrations found in ${DIR}`);

/*
 * APPLY ONCE, NEVER TOP UP. The migrations are not idempotent — 0004 adds a
 * column and fails on a second run — so this asks the database what it
 * already has and does nothing when the schema is complete.
 *
 * It deliberately does NOT delete the local state to force a rebuild. On
 * Windows the running dev server holds the SQLite file open and the removal
 * fails with EBUSY, and deleting a developer's state out from under them is
 * not this script's business anyway. A PARTIAL schema is reported with the
 * path to remove, for a person to decide about.
 *
 * `catalog_classification_override_subject` comes from the LAST migration, so
 * its presence means every migration has run; `catalog_import_run` comes from
 * the first, so its presence without the other means a partial schema.
 */
const query = (sql) =>
  spawnSync(process.execPath, [WRANGLER, 'd1', 'execute', DB, '--local', '--json', '--command', sql], {
    stdio: ['ignore', 'pipe', 'pipe'],
    encoding: 'utf8',
    env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
  });

const has = (name) => {
  const run = query(
    `SELECT COUNT(*) AS n FROM sqlite_master WHERE name = '${name}'`,
  );
  if (run.status !== 0) return false; /* no database at all yet */
  try {
    const parsed = JSON.parse(run.stdout);
    return Number(parsed?.[0]?.results?.[0]?.n ?? 0) > 0;
  } catch {
    return false;
  }
};

const complete = has('catalog_classification_override_subject');
if (complete) {
  process.stdout.write('seed-local-d1: the LOCAL schema is already complete — nothing to do\n');
  process.exit(0);
}
if (has('catalog_import_run')) {
  const state = fileURLToPath(new URL('../.wrangler/state/v3/d1', import.meta.url));
  throw new Error(
    `seed-local-d1: the LOCAL schema is PARTIAL — the migrations are not idempotent, so they ` +
      `cannot be re-applied over it. Stop any running dev server and delete ${state}, then run this again.`,
  );
}

for (const name of names) {
  const run = spawnSync(
    process.execPath,
    [WRANGLER, 'd1', 'execute', DB, '--local', '--file', `${DIR}${name}`],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
    },
  );
  if (run.status !== 0) {
    process.stderr.write(`${run.stdout ?? ''}${run.stderr ?? ''}`);
    throw new Error(
      `seed-local-d1: ${name} failed with status ${run.status}${run.error === undefined ? '' : ` (${run.error.message})`}`,
    );
  }
  process.stdout.write(`seed-local-d1: applied ${name}\n`);
}
process.stdout.write(`seed-local-d1: ${names.length} migrations applied to the LOCAL database\n`);
