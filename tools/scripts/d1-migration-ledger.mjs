/*
 * WHAT HAS ACTUALLY BEEN APPLIED TO D1, AND IS THE TREE STILL TELLING THE TRUTH?
 *
 * `migrations-d1` is applied BY HAND. `wrangler deploy` does not apply a
 * migration, so "which migrations have run" is a fact about the database that
 * lived nowhere. INC-0002 is the bill for that: `config_fingerprint` shipped,
 * its migration had not been applied, every feed read failed for 19 hours, and
 * the failure was written to a per-source field that nothing raises. Migration
 * 0018 was applied by hand on 2026-12-26 and nothing in the repository said so.
 *
 * THREE MODES, AND THE SEAM BETWEEN THEM IS THE POINT.
 *
 *   check    OFFLINE. Compares the files on disk against the committed ledger
 *            snapshot. No network, no credentials, no wrangler — which is why
 *            this one can run in CI, where check-schema-drift.mjs cannot.
 *
 *   status   ONLINE. Reads the ledger out of the database, prints the same
 *            report against live truth, and with --write refreshes the
 *            snapshot that `check` reads.
 *
 *   apply    ONLINE. Applies every pending migration and records each one in
 *            the ledger as it goes, then refreshes the snapshot. This is the
 *            mode that exists so that applying a migration stops being a
 *            manual step somebody has to remember to write down.
 *
 * `check` proves disk-against-snapshot. `status --verify` proves
 * snapshot-against-database. Neither alone is enough and the pair is: a
 * snapshot somebody hand-edited fails the second, and a file somebody edited
 * after it ran fails the first.
 *
 *   node tools/scripts/d1-migration-ledger.mjs check
 *   node tools/scripts/d1-migration-ledger.mjs status --database <db> [--write]
 *   node tools/scripts/d1-migration-ledger.mjs apply  --database <db> [--dry-run]
 */
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LEDGER_TABLE,
  classify,
  fileHash,
  insertStatement,
  statementHash,
  structuralProblems,
  verdict,
} from './lib/migration-ledger.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '..', '..');
const MIGRATIONS_DIR = join(REPO_ROOT, 'services', 'catalog', 'migrations-d1');
const SNAPSHOT = join(MIGRATIONS_DIR, 'applied.json');

const argv = process.argv.slice(2);
const mode = argv[0];
const flag = (name) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? null : argv[i + 1];
};
const has = (name) => argv.includes(`--${name}`);

function usage(code) {
  console.error(
    'usage: d1-migration-ledger.mjs <check|status|apply> [options]\n' +
      '\n' +
      '  check                       offline: disk vs the committed snapshot\n' +
      '    --allow-pending           report an unapplied migration without failing\n' +
      '    --strict-absent           fail when the ledger holds a migration this tree lacks\n' +
      '\n' +
      '  status --database <name>    online: read the ledger out of D1\n' +
      '    --write                   refresh the committed snapshot from the database\n' +
      '    --verify                  fail if the snapshot and the database disagree\n' +
      '\n' +
      '  apply  --database <name>    online: apply every pending migration and record it\n' +
      '    --only <file>             apply just this one (how the ledger is bootstrapped)\n' +
      '    --dry-run                 print what it would do, touch nothing\n' +
      '    --by <who>                applied_by (default: ledger-apply@<user>)\n' +
      '\n' +
      '  --cwd <dir>                 a directory with wrangler installed (default apps/web)\n' +
      '  --wrangler <path>           wrangler.js outright\n' +
      '  --config <wrangler.toml>    passed through to wrangler\n',
  );
  process.exit(code);
}

/* ---------------------------------------------------------------- the disk */

function readMigrations() {
  const names = readdirSync(MIGRATIONS_DIR)
    .filter((n) => n.endsWith('.sql'))
    .sort();
  if (names.length === 0) {
    console.error(`d1-migration-ledger: no migrations in ${MIGRATIONS_DIR}`);
    process.exit(2);
  }
  return names.map((filename) => {
    const bytes = readFileSync(join(MIGRATIONS_DIR, filename));
    return {
      filename,
      bytes,
      sql: bytes.toString('utf8'),
      fileSha256: fileHash(bytes),
      statementSha256: statementHash(bytes.toString('utf8')),
    };
  });
}

function readSnapshot() {
  if (!existsSync(SNAPSHOT)) {
    console.error(
      `d1-migration-ledger: ${SNAPSHOT} does not exist.\n` +
        '  It is written by `status --write` against the real database. Until it\n' +
        '  exists there is nothing to check against, and a check with nothing to\n' +
        '  check against must not report success.',
    );
    process.exit(2);
  }
  const parsed = JSON.parse(readFileSync(SNAPSHOT, 'utf8'));
  return parsed.applied ?? [];
}

/*
 * The snapshot is sorted and 2-space printed so that prettier is happy with it
 * and a diff of it is readable: this file is reviewed by people, and a
 * re-ordered dump would hide the one line that changed.
 */
function writeSnapshot(rows, databaseName) {
  const body = {
    comment:
      'Generated by tools/scripts/d1-migration-ledger.mjs from the live ledger table. ' +
      'Do not hand-edit: `status --verify` compares it against the database and will say so.',
    database: databaseName,
    generated_at: new Date().toISOString(),
    applied: [...rows]
      .sort((a, b) => a.filename.localeCompare(b.filename))
      .map((r) => ({
        filename: r.filename,
        statement_sha256: r.statement_sha256,
        file_sha256: r.file_sha256,
        applied_at: r.applied_at,
        applied_by: r.applied_by,
        note: r.note ?? null,
      })),
  };
  writeFileSync(SNAPSHOT, `${JSON.stringify(body, null, 2)}\n`, 'utf8');
}

/* -------------------------------------------------------------- the report */

const STATE_LABEL = {
  applied: 'applied  ',
  annotated: 'annotated',
  drift: 'DRIFT    ',
  pending: 'PENDING  ',
  absent: 'absent   ',
};

function report(entries, { warnings }) {
  for (const e of entries) {
    const when = e.appliedAt ? ` ${e.appliedAt} by ${e.appliedBy}` : '';
    console.log(`  ${STATE_LABEL[e.state]} ${e.filename}${when}`);
    if (e.state === 'drift') {
      console.log(`             recorded statements: ${e.recordedStatementSha256}`);
      console.log(`             on disk now:         ${e.actualStatementSha256}`);
    }
  }
  const count = (s) => entries.filter((e) => e.state === s).length;
  console.log('');
  console.log(
    `  ${count('applied')} applied, ${count('annotated')} annotated, ` +
      `${count('pending')} pending, ${count('drift')} drifted, ${count('absent')} absent`,
  );
  for (const w of warnings) console.log(`  note: ${w}`);
}

function explain(entries) {
  const drift = entries.filter((e) => e.state === 'drift');
  const pending = entries.filter((e) => e.state === 'pending');
  if (drift.length > 0) {
    console.error('');
    console.error('DRIFT — a migration file no longer matches the SQL that was applied.');
    console.error('  The file in the tree is not the file the database ran, so the tree no');
    console.error('  longer describes the database and neither does the test suite, which');
    console.error('  replays this directory. Either restore the file, or write a NEW');
    console.error('  numbered migration for the change — never edit one that has run.');
  }
  if (pending.length > 0) {
    console.error('');
    console.error('PENDING — the database is older than the code. This is INC-0002.');
    console.error('  `wrangler deploy` does not apply migrations. Apply them first:');
    console.error('');
    console.error(
      '    node tools/scripts/d1-migration-ledger.mjs apply --database honesttotal-catalog-prod \\',
    );
    console.error('      --cwd apps/web');
    console.error('');
    console.error('  then commit the refreshed services/catalog/migrations-d1/applied.json.');
  }
}

/* ------------------------------------------------------------------ online */

const wranglerEntry = () => {
  const given = flag('wrangler');
  if (given !== null) {
    const p = resolve(given);
    if (!existsSync(p)) {
      console.error(`d1-migration-ledger: --wrangler ${p} does not exist.`);
      process.exit(2);
    }
    return p;
  }
  // Same walk as check-schema-drift.mjs, and for the same reason: wrangler is
  // not a dependency of this repository root, only of apps/web on the release
  // lineage, and `npx wrangler` resolves through a .cmd shim on Windows that
  // cannot be spawned without a shell.
  let dir = resolve(flag('cwd') ?? join(REPO_ROOT, 'apps', 'web'));
  for (;;) {
    const candidate = join(dir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      console.error(
        'd1-migration-ledger: no wrangler installed at or above ' +
          `${resolve(flag('cwd') ?? join(REPO_ROOT, 'apps', 'web'))}.\n` +
          '  Pass --cwd apps/web, or any directory that has it.',
      );
      process.exit(2);
    }
    dir = parent;
  }
};

/*
 * ONE QUERY, UP TO FIVE ATTEMPTS, AND THE EXIT CODE IS NOT THE ANSWER.
 *
 * Two things learned the hard way on this machine, both of which make the
 * obvious spelling wrong:
 *
 *   · wrangler can crash inside libuv AFTER printing a correct answer, so a
 *     non-zero exit does not mean the query failed;
 *   · a Cloudflare error is itself valid JSON, so "it parsed" does not mean it
 *     worked. A `SQLITE_AUTH` refusal parsed cleanly and was very nearly
 *     believed as an empty result.
 *
 * So success is: parses, is an array, and the first element does not say
 * `success: false`. An API error is NOT retried — the API understood the
 * question and refused it, and asking again just takes longer to fail.
 *
 * execFileSync with no shell: the SQL below is built from this repository's own
 * migrations, but the shell-free spelling is what keeps it from being one
 * careless caller away from a command injection. CodeQL flagged exactly this on
 * check-schema-drift.mjs's first push.
 */
function makeQuery(databaseName) {
  const entry = wranglerEntry();
  const cwd = resolve(flag('cwd') ?? join(REPO_ROOT, 'apps', 'web'));
  const config = flag('config');
  const attempts = 5;

  /*
   * `tolerateMissingTable` is the bootstrap, and only the bootstrap. Before
   * 0020 has ever run there is no ledger to read, and an absent ledger is not
   * the same answer as an unreachable database: one is "nothing has been
   * recorded yet", the other is "I do not know". Everything else still fails
   * closed.
   */
  return (sql, { tolerateMissingTable = false, fromFile = null } = {}) => {
    let last = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      let raw = '';
      try {
        raw = execFileSync(
          process.execPath,
          [
            entry,
            'd1',
            'execute',
            databaseName,
            '--remote',
            '--json',
            ...(config === null ? [] : ['--config', resolve(config)]),
            /*
             * `--command=<sql>`, joined, NOT `--command <sql>` as two tokens.
             * Every migration in this directory opens with a `--` comment, and
             * as a separate token that value is read as a FLAG: the first real
             * attempt to bootstrap this ledger died on
             * `Unknown argument: WHICH MIGRATIONS HAVE ACTUALLY RUN` and
             * applied nothing. A migration goes through `--file` instead,
             * which is what it is for and which has no such problem.
             */
            ...(fromFile === null
              ? [`--command=${sql}`]
              : ['--file', resolve(fromFile)]),
          ],
          { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
        );
      } catch (error) {
        raw = String(error.stdout ?? '');
        last = new Error(
          [error.stderr, error.message]
            .map((p) => String(p ?? '').trim())
            .filter(Boolean)
            .join('\n')
            .slice(-600) || 'no output at all',
        );
      }
      const start = raw.search(/[[{]/);
      if (start !== -1) {
        let parsed = null;
        try {
          parsed = JSON.parse(raw.slice(start));
        } catch {
          /* fall through to the retry */
        }
        if (parsed !== null) {
          if (!Array.isArray(parsed)) {
            const detail = JSON.stringify(parsed.error ?? parsed).slice(0, 400);
            if (tolerateMissingTable && /no such table/i.test(detail)) return null;
            console.error(`d1-migration-ledger: the API refused the query — ${detail}`);
            process.exit(1);
          }
          if (parsed[0]?.success === false) {
            console.error(`d1-migration-ledger: the query failed — ${JSON.stringify(parsed[0])}`);
            process.exit(1);
          }
          return parsed[0]?.results ?? [];
        }
      }
      if (tolerateMissingTable && /no such table/i.test(String(last?.message ?? ''))) return null;
      if (attempt < attempts) {
        console.error(
          `d1-migration-ledger: attempt ${attempt} failed, retrying — ` +
            `${String(last?.message ?? '').slice(-200)}`,
        );
        try {
          execFileSync(process.execPath, ['-e', `setTimeout(() => {}, ${attempt * 3000})`], {
            stdio: 'ignore',
          });
        } catch {
          /* a failed sleep must not become the reported failure */
        }
      }
    }
    console.error(`d1-migration-ledger: could not reach the database — ${last?.message}`);
    process.exit(1);
  };
}

function readLedger(query, { tolerateMissingTable = false } = {}) {
  const rows = query(
    `SELECT filename, statement_sha256, file_sha256, applied_at, applied_by, note ` +
      `FROM ${LEDGER_TABLE} ORDER BY filename`,
    { tolerateMissingTable },
  );
  if (rows === null) return { bootstrapped: false, rows: [] };
  return { bootstrapped: true, rows: rows.map((r) => ({ ...r, note: r.note ?? null })) };
}

const sameLedger = (a, b) =>
  JSON.stringify(
    [...a]
      .sort((x, y) => x.filename.localeCompare(y.filename))
      .map((r) => [r.filename, r.statement_sha256, r.file_sha256, r.applied_at, r.applied_by]),
  ) ===
  JSON.stringify(
    [...b]
      .sort((x, y) => x.filename.localeCompare(y.filename))
      .map((r) => [r.filename, r.statement_sha256, r.file_sha256, r.applied_at, r.applied_by]),
  );

/* ------------------------------------------------------------------- modes */

const files = readMigrations();
const structural = structuralProblems(files.map((f) => f.filename));
if (structural.fatal.length > 0) {
  console.error('d1-migration-ledger: the migrations directory itself is wrong');
  for (const p of structural.fatal) console.error(`  ${p}`);
  process.exit(1);
}

if (mode === 'check') {
  const entries = classify(files, readSnapshot());
  console.log(`d1-migration-ledger: ${files.length} migration(s) on disk, snapshot ${SNAPSHOT}`);
  report(entries, { warnings: structural.warnings });
  const { ok } = verdict(entries, { allowPending: has('allow-pending') });
  const absent = entries.filter((e) => e.state === 'absent');
  const absentFatal = has('strict-absent') && absent.length > 0;
  if (ok && !absentFatal) {
    console.log('  OK');
    process.exit(0);
  }
  explain(entries);
  if (absentFatal) {
    console.error('');
    console.error('ABSENT — the ledger holds a migration this tree does not carry (--strict-absent).');
  }
  process.exit(1);
}

if (mode === 'status' || mode === 'apply') {
  const databaseName = flag('database');
  if (databaseName === null) usage(2);
  const query = makeQuery(databaseName);
  const only = flag('only');
  let { bootstrapped, rows: ledger } = readLedger(query, { tolerateMissingTable: true });

  if (!bootstrapped) {
    console.log(`d1-migration-ledger: ${databaseName} has no ${LEDGER_TABLE} table yet.`);
    if (mode === 'status') {
      console.log('  Nothing has been recorded. Bootstrap it with:');
      console.log(
        `    node tools/scripts/d1-migration-ledger.mjs apply --database ${databaseName} \\`,
      );
      console.log('      --cwd apps/web --only 0020_schema_migration_ledger.sql');
      process.exit(1);
    }
    /*
     * THE BOOTSTRAP MUST BE `--only`, and the script says so rather than
     * working it out. With an empty ledger every migration on disk is pending,
     * and "apply everything pending" would replay 0001 onwards against a
     * database that already has all of it. The CREATE TABLEs would no-op and
     * the ALTER TABLE ADD COLUMNs would not: the first one would fail on a
     * duplicate column, halfway through, with 0020 still unapplied. 0020
     * carries the back-fill for 0001-0019 itself, so applying that one file is
     * the whole bootstrap.
     */
    if (only === null) {
      console.error('  Refusing to apply 20 migrations to a database that already has 19 of them.');
      console.error('  0020 back-fills the other nineteen itself. Bootstrap with:');
      console.error(
        `    node tools/scripts/d1-migration-ledger.mjs apply --database ${databaseName} \\`,
      );
      console.error('      --cwd apps/web --only 0020_schema_migration_ledger.sql');
      process.exit(2);
    }
  }

  if (mode === 'status') {
    const entries = classify(files, ledger);
    console.log(`d1-migration-ledger: ${databaseName} — ${ledger.length} row(s) in ${LEDGER_TABLE}`);
    report(entries, { warnings: structural.warnings });
    if (has('verify')) {
      if (!existsSync(SNAPSHOT)) {
        console.error('d1-migration-ledger: --verify, but there is no snapshot to verify.');
        process.exit(1);
      }
      if (!sameLedger(ledger, readSnapshot())) {
        console.error('');
        console.error('d1-migration-ledger: the committed snapshot does not match the database.');
        console.error('  Run `status --write` and commit the result. Until then CI is checking');
        console.error('  the tree against a claim nobody has confirmed.');
        process.exit(1);
      }
      console.log('  snapshot matches the database');
    }
    if (has('write')) {
      writeSnapshot(ledger, databaseName);
      console.log(`  wrote ${SNAPSHOT}`);
    }
    process.exit(0);
  }

  // apply
  const by = flag('by') ?? `ledger-apply@${process.env.USERNAME ?? process.env.USER ?? 'unknown'}`;
  const classified = classify(files, ledger);
  const drift = classified.filter((e) => e.state === 'drift');
  if (drift.length > 0) {
    console.error('d1-migration-ledger: refusing to apply anything while a migration has drifted:');
    for (const d of drift) console.error(`  ${d.filename}`);
    console.error('  Resolve the drift first — applying on top of it would bury it.');
    process.exit(1);
  }

  let pending = classified.filter((e) => e.state === 'pending');
  if (only !== null) {
    if (!pending.some((p) => p.filename === only)) {
      console.error(
        `d1-migration-ledger: --only ${only} is not pending. On disk and pending right now: ` +
          `${pending.map((p) => p.filename).join(', ') || 'nothing'}.`,
      );
      process.exit(2);
    }
    pending = pending.filter((p) => p.filename === only);
  }

  if (pending.length === 0) {
    console.log(`d1-migration-ledger: ${databaseName} is up to date, nothing to apply.`);
    if (has('write')) {
      writeSnapshot(ledger, databaseName);
      console.log(`  wrote ${SNAPSHOT}`);
    }
    process.exit(0);
  }

  console.log(`d1-migration-ledger: ${pending.length} migration(s) to apply to ${databaseName}`);
  for (const p of pending) {
    const file = files.find((f) => f.filename === p.filename);
    const row = {
      filename: file.filename,
      statementSha256: file.statementSha256,
      fileSha256: file.fileSha256,
      appliedAt: new Date().toISOString(),
      appliedBy: by,
      note: null,
    };
    if (has('dry-run')) {
      console.log(`  would apply ${file.filename} and record ${file.statementSha256.slice(0, 12)}…`);
      continue;
    }
    console.log(`  applying ${file.filename}`);
    /*
     * The migration first, then its ledger row, as two calls. D1 has no
     * cross-request transaction, so a crash between them is possible and the
     * ORDER decides which way it lands: applied-but-unrecorded reads as
     * `pending`, which fails the build and is fixed by running this again.
     * Recorded-but-unapplied would read as `applied` — a ledger that lies, and
     * exactly the silence INC-0002 was made of.
     */
    query(null, { fromFile: join(MIGRATIONS_DIR, file.filename) });
    query(insertStatement(row));
    console.log(`  recorded ${file.filename}`);
  }

  if (!has('dry-run')) {
    ledger = readLedger(query).rows;
    writeSnapshot(ledger, databaseName);
    console.log(`  wrote ${SNAPSHOT} — commit it with the migration.`);
  }
  process.exit(0);
}

usage(mode === undefined || mode === '--help' || mode === '-h' ? 0 : 2);
