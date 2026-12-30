# Applying migration 0025: the pre-flight, the steps, and the proof

**Status: NOT APPLIED.** This runbook is written before the fact so the
application is reproducible and so "it worked" can be checked against something
rather than asserted.

**Gated.** The approval says to apply 0025 *only after* the P0 observation
window completes and recovery acceptance is satisfied. The window closes
**2026-12-30T13:05Z**. At the time of writing it is open, so nothing here has
been executed.

---

## 1. What is being applied

| | |
|---|---|
| file | `services/catalog/migrations-d1/0025_product_identity_registry.sql` |
| `file_sha256` | `10ef0c36a82a67398816ae364959a949f52ab785c54a6dc37eda304d9bd81819` |
| `statement_sha256` | `bc6bb48a38a7dab9218de525090e58ecf338b311423a89c6e935c46105cef7be` |
| size | 12,032 bytes |
| git blob | `fdc80a0c30baf17479e5e1372f33fbb47f8de62d` |
| database | `honesttotal-catalog-prod` (`26b88f39-a560-4e31-97be-db48faee97cb`) |

`statement_sha256` is the hash the ledger stores and `check` compares; it
ignores comments, so re-wording the header does not read as drift. `file_sha256`
catches a comment edit and reports it as `annotated` rather than failing. Both
are recorded because they answer different questions.

**Re-verify both immediately before applying.** If either differs from the table
above, the file has changed since this runbook was written and the change must
be reviewed, not applied.

**These figures were corrected once, and the correction is instructive.** The
first revision recorded `file_sha256 fe98fc36…` and 12,276 bytes, taken while
the file carried Windows line endings — a Python patch of mine had written it
back with CRLF, converting all 244 lines. After normalising to LF the byte
count fell by exactly 244 and `file_sha256` changed, **but `statement_sha256`
did not move at all**. That is the hashes working as designed: the statement
hash is computed from the SQL the database will actually execute, so it is
immune to formatting, while the file hash notices the edit and would have
reported `annotated` rather than failing. Worth knowing before anyone panics at
a changed file hash.

```powershell
node -e "import('./tools/scripts/lib/migration-ledger.mjs').then(async m=>{const{readFileSync}=await import('node:fs');const s=readFileSync('services/catalog/migrations-d1/0025_product_identity_registry.sql','utf8');console.log('file',m.fileHash(s));console.log('stmt',m.statementHash(s))})"
```

## 2. Pre-flight, read from production 2026-12-30T00:2xZ

```
identity_objects_present     0     <- neither table exists yet
identity_id_column_present   0     <- the ALTER adds, it does not conflict
products                   256
offers                     254
published_rows             236
price_history_rows         875
ledger_rows                 24
```

Cost 1,765 rows read.

The first two zeros are what make the migration **additive in fact and not only
in intention**: `CREATE TABLE IF NOT EXISTS` on a table that already existed
would be a silent no-op hiding a schema disagreement, and the `ALTER` would
fail outright. Neither applies.

The remaining five are the preservation baseline. **Every one of them must be
unchanged afterwards.** The migration touches no existing row, so any movement
is a fault, not a tolerance.

Also recorded separately: live generation **49**, **218** live URLs, **218**
distinct slugs.

## 3. The checkpoint

D1 has no snapshot command on the free plan. What exists instead:

- **Time Travel**, verified available on this database on the current free plan
  — `wrangler d1 time-travel info honesttotal-catalog-prod` returned a live
  bookmark, so this is a measured capability and not an assumption:

  ```
  000007e4-00000000-00005151-55957e1f28d1713c6cddfd5b2e4e0bfc
  ```

  **That bookmark is from 2026-12-30T00:3xZ and will be stale by the time the
  window closes.** Capture a fresh one immediately before applying and record it
  below, so the restore point is named rather than guessed. The retention period
  is deliberately not stated here: the command did not report one, and a figure
  quoted from memory is the kind of claim this runbook exists to avoid.
  Restoring uses the bookmark, not a duration:

```powershell
npx wrangler d1 time-travel info honesttotal-catalog-prod
```

Record the bookmark it prints in this file before proceeding.

- **The reversal in the migration header**, which for an additive migration is
  the cheaper and more precise undo:

```sql
DROP TABLE IF EXISTS catalog_identity_alias;
DROP TABLE IF EXISTS catalog_product_identity;
ALTER TABLE catalog_product DROP COLUMN identity_id;
```

Nothing reads these tables and nothing writes the column, so the reversal
cannot lose data anything depends on. `identity-registry-schema.test.mjs`
exercises exactly these three statements and asserts nothing identity-shaped
survives — which is why no index may be added to `identity_id` in Stage 1, since
an index blocks `DROP COLUMN`.

**Time Travel is the checkpoint of record; the reversal is the fast path.** Use
the reversal for a clean undo and Time Travel only if the reversal itself cannot
run.

## 4. Applying it

Use the official tooling, which records the ledger row in the same step, so the
database and the repository cannot disagree about what has run:

```powershell
node tools/scripts/d1-migration-ledger.mjs apply --database honesttotal-catalog-prod --cwd apps/web --dry-run
```

Read the dry run. Then, and only then, the same command without `--dry-run`.

**Never** apply with `wrangler d1 execute --file` directly: that applies the SQL
and writes no ledger row, which is the INC-0002 state — the database older or
newer than the repository believes, with nothing saying so.

Then refresh and commit the snapshot:

```powershell
node tools/scripts/d1-migration-ledger.mjs status --database honesttotal-catalog-prod --write
```

## 5. Proving it worked

A command that exits 0 is not proof. Four checks, in order:

**(a) The ledger agrees with the database.**

```powershell
node tools/scripts/d1-migration-ledger.mjs status --database honesttotal-catalog-prod --verify
```

`check` proves disk-against-snapshot; `status --verify` proves
snapshot-against-database. Both must pass — a hand-edited snapshot fails the
second, a file edited after it ran fails the first.

**(b) The schema is what the migration says.** Expect `3` objects (two tables
plus the alias index set), the `identity_id` column present, and the three
triggers:

```sql
SELECT type, name FROM sqlite_master
 WHERE name LIKE '%identity%' ORDER BY type, name;
SELECT COUNT(*) FROM pragma_table_info('catalog_product') WHERE name='identity_id';
```

**(c) Nothing was preserved by accident.** Re-read the five baseline counts from
§2. All five must be identical. `identity_id` must be NULL on every one of the
256 products, and both new tables must be empty — Stage 1 seeds nothing.

**(d) The site still works, checked by value and not by status code.** A 200 is
not evidence. Compare the live catalogue count, one product page's price, and
the price-drop list against their pre-migration values.

## 6. Then, and only then

Re-run the full mandatory CI suite on PR #300, **including the previously
skipped `3 · Unit tests` job** — it was skipped because job 2 failed on the
ledger gate, so CI has never run the 22 schema tests. They are verified locally
only until that job runs.

Merge #300 when the complete mandatory suite is green. No bypass.

## 7. What this does NOT authorize

Stage 1 is the schema alone. It does **not** authorize reconciliation: no
identity is created, no alias is written, no product is merged and no redirect
is served. The four conditionally approved pairs each require their dossier
validated before any irreversible operation, and A3102016 stays quarantined.
