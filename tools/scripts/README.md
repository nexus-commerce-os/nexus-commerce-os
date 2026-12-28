# `tools/scripts` on this lineage

**This directory is a verbatim mirror of part of the `main` lineage's D1
tooling, and nothing else.** It holds the migration ledger and the library it
decides with, because the gate that uses them has to run on this branch too —
`release/product-catalog` is the branch that is actually deployed to
honesttotal.com, and it ships code against the same production D1 that `main`
does.

| file | same as `main`? |
|---|---|
| `d1-migration-ledger.mjs` | byte-identical |
| `lib/migration-ledger.mjs` | byte-identical |

Keep them that way. A fix belongs on `main` first and then here as a copy:

```sh
git show main:tools/scripts/d1-migration-ledger.mjs > tools/scripts/d1-migration-ledger.mjs
git show main:tools/scripts/lib/migration-ledger.mjs > tools/scripts/lib/migration-ledger.mjs
```

A file that diverges silently is worse than no mirror: the ledger's whole job
is to notice when two copies of the same thing stop agreeing, and it cannot
notice that about itself.

## `INC-0002` in these files is NOT this branch's INC-0002

The two lineages keep **separate incident series in two different
`INCIDENTS.md` files, each numbering from INC-0001.** Every `INC-0002`
reference in this directory, and in
`services/catalog/migrations-d1/0020_schema_migration_ledger.sql`, means the
**pipeline** series — *the code queried a column production did not have, and
the feed had been unreadable for nineteen hours* — which is recorded in
`INCIDENTS.md` on `main`.

This branch's own INC-0002 is *the CTA's secondary button was invisible in dark
mode*, and has nothing to do with any of this. The ambiguity is noted in the
header of `main`'s `INCIDENTS.md`; this file is where a reader of *this* branch
will hit it.

## What the tooling does, briefly

```sh
# offline — what CI runs. No wrangler, no Cloudflare session, no secrets.
node tools/scripts/d1-migration-ledger.mjs check

# online — apply what is pending AND record it in one step
node tools/scripts/d1-migration-ledger.mjs apply \
  --database honesttotal-catalog-prod --cwd apps/web

# online — read the live ledger; --verify fails if the snapshot disagrees
node tools/scripts/d1-migration-ledger.mjs status \
  --database honesttotal-catalog-prod --cwd apps/web --verify
```

`check` fails on **`pending`** (a migration on disk that was never applied —
the database is older than the code) and on **`drift`** (a migration whose SQL
changed after it ran). It does **not** fail on `annotated` (only a comment
changed) or `absent` (applied to the shared database, not carried in this
tree). Expect several `absent` here and two `annotated`-shaped quirks: this
branch does not carry `main`'s 0015, 0016, 0019, 0021 or 0022, and its copy of
0018 has the same SQL as `main`'s with re-dated prose. All of that is correct
and none of it blocks a build — see `classify()` in `lib/migration-ledger.mjs`
for why each is a report rather than a failure.

Unlike `main`, this lineage is the one with **wrangler actually installed**
(`apps/web`), so `--cwd apps/web` needs no extra argument here.

The full reference lives in `docs/engineering/d1-database.md` on `main`; it is
deliberately not duplicated, because a second copy would drift from the first.
