# Applying migration 0025: the pre-flight, the steps, and the proof

**Status: APPLIED 2026-12-31T08:44:13Z.** The execution record is §8, at the
foot of this file. Everything above it was written *before* the fact, is
unedited, and is what the execution was checked against — which is the only
reason §8 proves anything.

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

---

## 8. The execution record, 2026-12-31

Applied **2026-12-31T08:44:10Z → 08:44:22Z** (14:44 Bangladesh), by
`claude-opus-5@migration-0025-runbook`. Ledger timestamp
`2026-12-31T08:44:13.172Z`. Twelve seconds.

### 8.1 The pre-flight, re-read rather than trusted

Both hashes were recomputed from the file on disk immediately before applying,
as §1 requires, and the git blob with them:

| | runbook §1 | measured 2026-12-31 |
|---|---|---|
| bytes | 12,032 | **12,032** |
| CRLF | — | **0** |
| `file_sha256` | `10ef0c36…81819` | **identical** |
| `statement_sha256` | `bc6bb48a…ef2be` | **identical** |
| git blob | `fdc80a0c…8de62d` | **identical** |

The file had not moved since the runbook was written.

The §2 baseline, re-read from production (1,766 rows):

| | §2, 30 Dec | 31 Dec, before | after |
|---|---|---|---|
| `identity_objects_present` | 0 | 0 | **2** |
| `identity_id_column_present` | 0 | 0 | **1** |
| products | 256 | 256 | **256** |
| offers | 254 | 254 | **254** |
| published rows | 236 | 236 | **236** |
| price-history rows | 875 | 875 | **875** |
| ledger rows | 24 | 24 | **25** |
| live generation | 49 | 50 | **50** |

The five preservation counts are **identical**. The two zeros became 2 and 1,
which is the migration doing its one job. The ledger gained exactly one row:
its own. Live generation had moved 49 → 50 overnight — the scheduled runner
published, which is the system working, not drift; it did not move across the
migration itself.

**The zeros were proved, not assumed.** A `COUNT(*)` on an absent table reads 0
in `sqlite_master` whether the table is missing or merely empty, so the
pre-flight query deliberately also selected `COUNT(*) FROM
catalog_product_identity`. It failed with `no such table` — which is the
negative control: `identity_objects_present = 0` meant absence, and
`CREATE TABLE IF NOT EXISTS` could not have been a silent no-op over a
disagreeing schema.

**The checkpoint.** A fresh Time Travel bookmark was taken immediately before
applying, as §3 requires, replacing the stale one:

```
000008ba-00000004-00005152-ef4047a069eaf3a0c8343bb0108156fc
```

The dry run was read before the real run, and named one migration and the
expected hash:

```
d1-migration-ledger: 1 migration(s) to apply to honesttotal-catalog-prod
  would apply 0025_product_identity_registry.sql and record bc6bb48a38a7…
```

**What actually executes**, enumerated from the file rather than from the prose:
two `CREATE TABLE`, four `CREATE INDEX`, one `ALTER TABLE … ADD COLUMN`, three
`CREATE TRIGGER`. **Zero `INSERT`, `UPDATE` or `DELETE`** — which is why the
preservation counts above could not have moved, and why the §3 reversal cannot
lose anything. No index is created on `identity_id`, so `DROP COLUMN` remains
available.

### 8.2 The four proofs of §5

**(a) The ledger agrees with the database, both directions.** `check` without
`--allow-pending` (disk against snapshot) and `status --verify` (snapshot
against database) both exit 0: *25 applied, 0 annotated, 0 pending, 0 drifted,
0 absent*, and `snapshot matches the database`.

**(b) The schema is what the migration says.** Two tables, three triggers, and
the four declared indexes with SQLite's two automatic ones for the UNIQUE and
PRIMARY KEY constraints:

```
table    catalog_identity_alias            trigger  identity_merge_target_live_insert
table    catalog_product_identity          trigger  identity_merge_target_live_update
index    identity_alias_by_identity        trigger  identity_retire_blocked_by_pointers
index    identity_alias_confirmed_value    index    sqlite_autoindex_catalog_identity_alias_1
index    identity_alias_quarantined        index    sqlite_autoindex_catalog_product_identity_1
index    product_identity_merged
```

A twelfth name, `merchant_offer_identity`, also matches `%identity%` and is
**not** from this migration — it is from `0001_catalog_init.sql`. Recorded
because a reader counting rows in that output would otherwise count it as one
of 0025's.

**(c) Stage 1 seeded nothing.** `catalog_product_identity` 0 rows,
`catalog_identity_alias` 0 rows, and `identity_id IS NOT NULL` on **0** of 256
products.

**(d) The site, by value.** Not status codes — the values themselves, each
against what the same page served before the migration:

| | before | after |
|---|---|---|
| home catalogue count | 219 products | **219 products** |
| home categories | 24 | **24** |
| AeroFit 2 Pro price | USD 109.99 | **USD 109.99** |
| AeroFit 2 Pro availability | In stock | **In stock** |
| `/price-drops` | 24 cards | **24 cards** |
| `/products` page one | 48 cards | **48 cards** |

### 8.3 What this still does not authorize

§7 stands unchanged. The schema exists and is empty. No identity has been
created, no alias written, no product merged, no redirect served. Stage 2
remains gated on each dossier, and A3102016 stays quarantined.
