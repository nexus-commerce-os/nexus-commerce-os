/*
 * THE D1 MIGRATION LEDGER — the decisions, as pure functions.
 *
 * `migrations-d1/*.sql` is applied BY HAND. `wrangler deploy` never applies a
 * migration and never will, so the set of migrations that have run is a fact
 * about the database that nothing in this repository used to record. INC-0002
 * is what that costs: code shipped for a column whose migration had not been
 * applied, every feed read failed for 19 hours, and the failure was written to
 * a per-source field nothing raises.
 *
 * The CLI around this file does the talking to Cloudflare. Everything that
 * DECIDES anything lives here, with no I/O, so the tests can ask it directly —
 * the same arrangement as deploy-ledger.mjs next door, and for the same
 * reason: the SQL the tests execute is character-for-character the SQL that
 * runs.
 */
import { createHash } from 'node:crypto';

/** `0007_sync_requests.sql` -> { number: 7, slug: 'sync_requests' } */
const FILENAME = /^(\d{4})_([a-z0-9_]+)\.sql$/;

export const LEDGER_TABLE = 'catalog_schema_migration';

/**
 * Strip SQL comments WITHOUT damaging string literals.
 *
 * The naive "delete from a double dash to end of line" — which
 * scripts/migration_boundary_lint.py uses, and gets away with because it only
 * greps for identifiers — would corrupt any migration holding a double dash,
 * or a block-comment opener, inside a string literal. This hash decides whether
 * a build merges, so it tokenises properly instead: a quote opens a literal
 * and only a quote closes it, and inside one, comment markers are text.
 */
export function stripComments(sql) {
  let out = '';
  let i = 0;
  while (i < sql.length) {
    const c = sql[i];
    if (c === "'" || c === '"') {
      // A literal, copied through verbatim. SQLite escapes the delimiter by
      // doubling it, which this handles by simply not treating the second one
      // as a close — it copies both and carries on.
      const quote = c;
      out += c;
      i += 1;
      while (i < sql.length) {
        out += sql[i];
        if (sql[i] === quote) {
          if (sql[i + 1] === quote) {
            out += sql[i + 1];
            i += 2;
            continue;
          }
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }
    if (c === '-' && sql[i + 1] === '-') {
      while (i < sql.length && sql[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && sql[i + 1] === '*') {
      i += 2;
      while (i < sql.length && !(sql[i] === '*' && sql[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/**
 * The executable statements, normalised: comments gone, runs of whitespace
 * collapsed to one space, each statement trimmed, empties dropped.
 *
 * Case is NOT folded. `CHECK (state IN ('known'))` carries a string literal
 * whose case is part of the data, and a hash that lowercased it would call a
 * genuine change to that literal "the same SQL".
 */
export function statements(sql) {
  return stripComments(sql)
    .split(';')
    .map((part) => part.replace(/\s+/g, ' ').trim())
    .filter((part) => part.length > 0);
}

export const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

/** The authoritative identity: what would actually run. */
export const statementHash = (sql) => sha256(statements(sql).join(';\n') + ';');

/** The raw bytes. Differs from statementHash's input by comments alone. */
export const fileHash = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function parseFilename(name) {
  const m = FILENAME.exec(name);
  if (m === null) return null;
  return { number: Number(m[1]), slug: m[2] };
}

/**
 * WHAT STATE IS EACH MIGRATION IN?
 *
 * `files`  : [{ filename, statementSha256, fileSha256 }] from disk, sorted.
 * `ledger` : [{ filename, statement_sha256, file_sha256, applied_at, applied_by }]
 *
 * Returns one entry per filename across both sides. The five states, and why
 * each is or is not fatal, are the whole design:
 *
 *   applied    on disk, in the ledger, both hashes agree. Nothing to say.
 *
 *   annotated  statements agree, bytes do not. A COMMENT changed after the
 *              migration ran. Reported, never fatal — see 0018, which existed
 *              in two lineages with identical SQL and re-dated prose.
 *
 *   drift      statements disagree. The SQL on disk is not the SQL that ran,
 *              so the file no longer describes the database. FATAL.
 *
 *   pending    on disk, not in the ledger. The database is older than the
 *              code. This is INC-0002 exactly, caught before it ships. FATAL
 *              by default.
 *
 *   absent     in the ledger, not on disk. NOT fatal, and this is deliberate:
 *              the two lineages each carry their own copy of migrations-d1 and
 *              the release lineage genuinely lacks three migrations that are
 *              applied to the shared production database. A migration that ran
 *              need not exist in every tree. It is still printed, because a
 *              DELETED migration looks exactly the same and a reader should
 *              see it.
 */
export function classify(files, ledger) {
  const byName = new Map(ledger.map((row) => [row.filename, row]));
  const seen = new Set();
  const out = [];

  for (const file of files) {
    const row = byName.get(file.filename);
    seen.add(file.filename);
    if (row === undefined) {
      out.push({ filename: file.filename, state: 'pending' });
      continue;
    }
    const base = {
      filename: file.filename,
      appliedAt: row.applied_at,
      appliedBy: row.applied_by,
    };
    if (row.statement_sha256 !== file.statementSha256) {
      out.push({
        ...base,
        state: 'drift',
        recordedStatementSha256: row.statement_sha256,
        actualStatementSha256: file.statementSha256,
      });
      continue;
    }
    out.push({
      ...base,
      state: row.file_sha256 === file.fileSha256 ? 'applied' : 'annotated',
    });
  }

  for (const row of ledger) {
    if (seen.has(row.filename)) continue;
    out.push({
      filename: row.filename,
      state: 'absent',
      appliedAt: row.applied_at,
      appliedBy: row.applied_by,
    });
  }

  out.sort((a, b) => a.filename.localeCompare(b.filename));
  return out;
}

/**
 * Problems with the DIRECTORY itself, independent of any ledger.
 *
 * Split into fatal and advisory, because the two look alike and are not:
 *
 *   FATAL — a name the convention does not allow, or two files claiming one
 *   number. Both lineages sort the directory and replay it in order, so a
 *   duplicate number makes "replay in order" ambiguous within a single tree.
 *
 *   WARNING — a gap. On 2026-12-26 `main` had exactly one (0018, applied to
 *   production, in flight to this lineage as PR #244, and already present on
 *   release/product-catalog). A gap is the normal transient state of a
 *   repository whose two lineages each carry their own copy of this directory,
 *   and failing a build on it would block the lineage that is BEHIND rather
 *   than the change that is wrong. The `absent` state below carries the same
 *   signal with more information — it names the migration and the date it ran
 *   — so the gap check only has to say that it noticed.
 */
export function structuralProblems(filenames) {
  const fatal = [];
  const warnings = [];
  const numbers = new Map();
  for (const name of filenames) {
    const parsed = parseFilename(name);
    if (parsed === null) {
      fatal.push(`${name}: not NNNN_lower_snake_case.sql`);
      continue;
    }
    if (!numbers.has(parsed.number)) numbers.set(parsed.number, []);
    numbers.get(parsed.number).push(name);
  }
  for (const [number, names] of [...numbers].sort((a, b) => a[0] - b[0])) {
    if (names.length > 1) {
      fatal.push(
        `migration number ${number} is claimed by ${names.length} files: ${names.join(', ')}`,
      );
    }
  }
  const ordered = [...numbers.keys()].sort((a, b) => a - b);
  for (let i = 1; i < ordered.length; i += 1) {
    if (ordered[i] !== ordered[i - 1] + 1) {
      const from = String(ordered[i - 1]).padStart(4, '0');
      const to = String(ordered[i]).padStart(4, '0');
      warnings.push(`gap between ${from} and ${to} — a migration this tree does not carry`);
    }
  }
  return { fatal, warnings };
}

/**
 * The build verdict. `drift` always fails. `pending` fails unless the caller
 * says otherwise, because a pending migration IS the INC-0002 state: the
 * database is older than the code that is about to ship.
 *
 * `annotated` and `absent` never fail — see classify() for why each is a
 * report rather than a block.
 */
export function verdict(entries, { allowPending = false } = {}) {
  const fatal = entries.filter(
    (e) => e.state === 'drift' || (e.state === 'pending' && !allowPending),
  );
  return { ok: fatal.length === 0, fatal };
}

/**
 * A single-quoted SQL literal. There is no parameter binding here: these
 * statements are built for `wrangler d1 execute --command`, which takes SQL
 * text and nothing else. Every value reaching this is a filename matched
 * against FILENAME, a 64-character hex hash, or an ISO date this process
 * generated — but the escaping is unconditional, because the next caller will
 * not check and this is the only place that could stop them.
 */
export function literal(value) {
  if (value === null || value === undefined) return 'NULL';
  return `'${String(value).replace(/'/g, "''")}'`;
}

export function insertStatement({
  filename,
  statementSha256,
  fileSha256,
  appliedAt,
  appliedBy,
  note = null,
}) {
  return (
    `INSERT INTO ${LEDGER_TABLE} ` +
    '(filename, statement_sha256, file_sha256, applied_at, applied_by, note) VALUES (' +
    [filename, statementSha256, fileSha256, appliedAt, appliedBy, note].map(literal).join(', ') +
    ');'
  );
}
