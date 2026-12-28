/*
 * THE D1 MIGRATION LEDGER.
 *
 * INC-0002: code shipped for a column whose migration had not been applied,
 * every feed read failed for 19 hours, and the failure was recorded where
 * nothing reads it. The ledger exists so that "which migrations have run" is
 * written down instead of inferred, and so that CI can refuse a change whose
 * migration is not applied yet.
 *
 * What is asked here is the part that DECIDES: the two hashes, the five
 * states, and the verdict. The CLI around it talks to Cloudflare and is not
 * reproducible in a test; the decisions are, and they are the part that can be
 * silently wrong.
 *
 * WHY THESE LIVE IN services/catalog/test: the migrations and the D1 harness
 * are here, and the ledger is a table in this schema — the same reason
 * deploy-safety.test.mjs reaches into tools/scripts/lib by path. The real
 * migration file is replayed against a real SQL engine below rather than
 * paraphrased, so a back-fill row that would not insert fails here.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  classify,
  fileHash,
  insertStatement,
  literal,
  parseFilename,
  statementHash,
  statements,
  stripComments,
  structuralProblems,
  verdict,
} from '../../../tools/scripts/lib/migration-ledger.mjs';
import { createSqliteD1 } from './helpers/sqlite-d1.mjs';

const MIGRATIONS = fileURLToPath(new URL('../migrations-d1/', import.meta.url));
const read = (name) => readFileSync(join(MIGRATIONS, name));

/* --------------------------------------------------------------- hashing */

test('A COMMENT IS NOT DRIFT — the statement hash ignores prose, the file hash does not', () => {
  const before = '-- measured: 212 offers\nCREATE TABLE t (a TEXT);\n';
  const after = '-- measured: 212 offers on 2026-12-20\nCREATE TABLE t (a TEXT);\n';

  assert.equal(statementHash(before), statementHash(after));
  assert.notEqual(fileHash(Buffer.from(before)), fileHash(Buffer.from(after)));
});

test('A CHANGE TO THE SQL IS DRIFT, even a change that looks cosmetic', () => {
  // One string literal, one character. This is the case a case-folding hash
  // would have called identical.
  const a = "CREATE TABLE t (s TEXT CHECK (s IN ('known')));";
  const b = "CREATE TABLE t (s TEXT CHECK (s IN ('Known')));";
  assert.notEqual(statementHash(a), statementHash(b));
});

test('WHITESPACE AND LAYOUT ARE NOT DRIFT', () => {
  const a = 'CREATE TABLE t (\n  a TEXT,\n  b TEXT\n);';
  const b = 'CREATE TABLE t ( a TEXT, b TEXT );';
  assert.equal(statementHash(a), statementHash(b));
});

test('A COMMENT MARKER INSIDE A STRING LITERAL IS DATA, not a comment', () => {
  // The naive strip would eat the rest of the line and change the meaning of
  // the statement, so two different migrations would hash the same.
  const kept = "INSERT INTO t (a) VALUES ('x--y');";
  assert.deepEqual(statements(kept), ["INSERT INTO t (a) VALUES ('x--y')"]);

  const opener = "INSERT INTO t (a) VALUES ('p/*q');";
  assert.deepEqual(statements(opener), ["INSERT INTO t (a) VALUES ('p/*q')"]);

  assert.notEqual(
    statementHash("INSERT INTO t (a) VALUES ('x--y');"),
    statementHash("INSERT INTO t (a) VALUES ('x');"),
  );
});

test('A DOUBLED QUOTE DOES NOT END THE LITERAL', () => {
  const sql = "INSERT INTO t (a) VALUES ('it''s -- fine'); -- gone";
  assert.deepEqual(statements(sql), ["INSERT INTO t (a) VALUES ('it''s -- fine')"]);
});

test('a block comment is removed wherever it sits', () => {
  assert.equal(stripComments('SELECT /* mid */ 1;').replace(/\s+/g, ' ').trim(), 'SELECT 1;');
});

/* ------------------------------------------------------------- the states */

const onDisk = (filename, sql) => ({
  filename,
  statementSha256: statementHash(sql),
  fileSha256: fileHash(Buffer.from(sql)),
});
const recorded = (filename, sql, extra = {}) => ({
  filename,
  statement_sha256: statementHash(sql),
  file_sha256: fileHash(Buffer.from(sql)),
  applied_at: '2026-12-26T00:00:00Z',
  applied_by: 'backfill',
  note: null,
  ...extra,
});

test('AN UNAPPLIED MIGRATION IS PENDING, AND PENDING FAILS THE BUILD — this is INC-0002', () => {
  const sql = 'ALTER TABLE catalog_feed_source ADD COLUMN config_fingerprint TEXT;';
  const entries = classify([onDisk('0008_config_fingerprint.sql', sql)], []);

  assert.deepEqual(
    entries.map((e) => e.state),
    ['pending'],
  );
  assert.equal(verdict(entries).ok, false);
  // And only an explicit decision downgrades it.
  assert.equal(verdict(entries, { allowPending: true }).ok, true);
});

test('AN EDITED MIGRATION IS DRIFT, AND DRIFT CANNOT BE WAIVED', () => {
  const ran = 'CREATE TABLE t (a TEXT);';
  const now = 'CREATE TABLE t (a TEXT, b TEXT);';
  const entries = classify([onDisk('0001_t.sql', now)], [recorded('0001_t.sql', ran)]);

  assert.equal(entries[0].state, 'drift');
  assert.equal(entries[0].recordedStatementSha256, statementHash(ran));
  assert.equal(entries[0].actualStatementSha256, statementHash(now));
  // allowPending is about pending. Drift is never acceptable.
  assert.equal(verdict(entries, { allowPending: true }).ok, false);
});

test('A RE-COMMENTED MIGRATION IS ANNOTATED, NOT DRIFT, and does not fail the build', () => {
  const ran = '-- 212 offers\nCREATE TABLE t (a TEXT);';
  const now = '-- 212 offers, measured 2026-12-20\nCREATE TABLE t (a TEXT);';
  const entries = classify([onDisk('0018_x.sql', now)], [recorded('0018_x.sql', ran)]);

  assert.equal(entries[0].state, 'annotated');
  assert.equal(verdict(entries).ok, true);
});

test('A MIGRATION THIS TREE DOES NOT CARRY IS ABSENT, and absent is not a failure', () => {
  // release/product-catalog really is in this position: 0015, 0016 and 0019
  // are applied to the shared production database and are not in its tree.
  const sql = 'ALTER TABLE catalog_automation_config ADD COLUMN alert_webhook_ref TEXT;';
  const entries = classify([], [recorded('0015_alert_webhook_ref.sql', sql)]);

  assert.equal(entries[0].state, 'absent');
  assert.equal(entries[0].appliedBy, 'backfill');
  assert.equal(verdict(entries).ok, true);
});

test('every filename appears exactly once, whichever side it came from', () => {
  const entries = classify(
    [
      onDisk('0001_a.sql', 'CREATE TABLE a (x TEXT);'),
      onDisk('0002_b.sql', 'CREATE TABLE b (x TEXT);'),
    ],
    [
      recorded('0001_a.sql', 'CREATE TABLE a (x TEXT);'),
      recorded('0003_c.sql', 'CREATE TABLE c (x TEXT);'),
    ],
  );
  assert.deepEqual(
    entries.map((e) => [e.filename, e.state]),
    [
      ['0001_a.sql', 'applied'],
      ['0002_b.sql', 'pending'],
      ['0003_c.sql', 'absent'],
    ],
  );
});

/* --------------------------------------------------------- the directory */

test('TWO FILES CANNOT CLAIM ONE NUMBER — the directory is replayed in order', () => {
  const { fatal } = structuralProblems(['0001_a.sql', '0001_b.sql']);
  assert.equal(fatal.length, 1);
  assert.match(fatal[0], /claimed by 2 files/);
});

test('a gap is reported but does not fail — it is the normal state of the lineage that is behind', () => {
  const { fatal, warnings } = structuralProblems(['0017_a.sql', '0019_c.sql']);
  assert.deepEqual(fatal, []);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0], /gap between 0017 and 0019/);
});

test('a filename off the convention is fatal, because nothing can order it', () => {
  const { fatal } = structuralProblems(['0001_ok.sql', 'hotfix.sql', '21_short.sql']);
  assert.equal(fatal.length, 2);
  assert.equal(parseFilename('hotfix.sql'), null);
  assert.deepEqual(parseFilename('0007_sync_requests.sql'), { number: 7, slug: 'sync_requests' });
});

/* ------------------------------------------------------------- the SQL */

test('A QUOTE IN A VALUE CANNOT END THE STATEMENT', () => {
  assert.equal(literal("O'Brien"), "'O''Brien'");
  assert.equal(literal(null), 'NULL');
  assert.equal(literal(undefined), 'NULL');
});

test('the recorded row is the row the ledger would hold', () => {
  const sql = insertStatement({
    filename: '0021_x.sql',
    statementSha256: 'a'.repeat(64),
    fileSha256: 'b'.repeat(64),
    appliedAt: '2026-12-26T10:00:00Z',
    appliedBy: "it's me",
    note: null,
  });
  assert.match(sql, /^INSERT INTO catalog_schema_migration /);
  assert.match(sql, /'it''s me'/);
  assert.match(sql, /NULL\);$/);
});

/* ----------------------------------------- the real migration, really run */

test('THE LEDGER MIGRATION APPLIES, AND APPLIES TWICE — re-running it is the recovery action', async () => {
  const names = readdirSync(MIGRATIONS)
    .filter((n) => n.endsWith('.sql'))
    .sort();
  const all = names.map((n) => read(n).toString('utf8')).join('\n');
  const ledgerSql = read('0020_schema_migration_ledger.sql').toString('utf8');

  const db = createSqliteD1(all);
  // A migration that cannot be applied twice turns the one safe recovery
  // action — run it again — into a second incident.
  await db.exec(ledgerSql);

  const { results } = await db
    .prepare('SELECT filename, applied_by FROM catalog_schema_migration')
    .all();
  assert.equal(results.length, 19, 'the back-fill is 0001 through 0019, once each');
  assert.ok(results.every((r) => r.applied_by === 'backfill'));
});

test('THE BACK-FILL RECORDS THE HASHES OF THE FILES THAT ARE ACTUALLY HERE', async () => {
  const names = readdirSync(MIGRATIONS)
    .filter((n) => n.endsWith('.sql'))
    .sort();
  const db = createSqliteD1(names.map((n) => read(n).toString('utf8')).join('\n'));
  const { results } = await db
    .prepare('SELECT filename, statement_sha256 FROM catalog_schema_migration')
    .all();

  // Every back-filled row whose file this tree carries must match that file.
  // A row recorded from a hash somebody typed would be caught here, and so
  // would a back-fill that drifted from the migrations beside it.
  let checked = 0;
  for (const row of results) {
    if (!names.includes(row.filename)) continue; // absent from this lineage; see classify()
    assert.equal(
      row.statement_sha256,
      statementHash(read(row.filename).toString('utf8')),
      `${row.filename}: the back-filled statement hash is not this file's`,
    );
    checked += 1;
  }
  /*
   * The count is DERIVED, not a constant. A hard `>= 17` is a main-lineage
   * figure: `release/product-catalog` carries 0001-0014, 0017 and 0018 of the
   * nineteen back-filled rows, so it can only ever check sixteen, and the same
   * assertion would fail there for a correct tree. What must hold on both is
   * that every back-filled row whose file is present was checked, and that
   * 0001-0014 — the stretch both lineages carry, since they diverge at 0015 —
   * is among them.
   */
  const present = results.filter((r) => names.includes(r.filename));
  assert.equal(checked, present.length, 'every present back-filled row must be checked');
  const shared = present.filter((r) => Number(r.filename.slice(0, 4)) <= 14);
  assert.equal(shared.length, 14, 'both lineages carry 0001 through 0014');
});

test('the ledger refuses a hash that is not a hash', async () => {
  const names = readdirSync(MIGRATIONS)
    .filter((n) => n.endsWith('.sql'))
    .sort();
  const db = createSqliteD1(names.map((n) => read(n).toString('utf8')).join('\n'));

  await assert.rejects(
    () =>
      db
        .prepare(
          'INSERT INTO catalog_schema_migration ' +
            '(filename, statement_sha256, file_sha256, applied_at, applied_by) ' +
            "VALUES ('0099_x.sql', 'not-a-hash', ?, '2026-12-26T00:00:00Z', 'someone')",
        )
        .bind('b'.repeat(64))
        .run(),
    /CHECK|constraint/i,
  );
});
