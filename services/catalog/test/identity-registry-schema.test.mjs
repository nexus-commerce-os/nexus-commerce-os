/*
 * DOES MIGRATION 0025 ACTUALLY REFUSE WHAT ITS COMMENTS SAY IT REFUSES?
 *
 * The migration makes four promises that are only worth anything if the
 * database enforces them. This file loads the migration text itself — not a
 * copy of the schema, the real file — into an in-memory SQLite and tries to
 * violate each one.
 *
 * A schema test that only inserts valid rows proves nothing: every constraint
 * in this file would still pass if its CHECK clause were deleted. So each test
 * here asserts a REJECTION, and the negative control at the end proves the
 * fixture is capable of inserting a valid row at all — without it, a typo in
 * the setup would make every rejection test pass for the wrong reason.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const MIGRATION = fileURLToPath(
  new URL('../migrations-d1/0025_product_identity_registry.sql', import.meta.url),
);

const AT = '2026-12-30T00:00:00.000Z';

/* The migration ALTERs catalog_product, so the fixture needs enough of that
 * table to exist. Only the columns the ALTER and the FK touch. */
const PRELUDE = `
  CREATE TABLE catalog_product (
    id    TEXT PRIMARY KEY,
    slug  TEXT NOT NULL,
    title TEXT NOT NULL
  );
`;

function db() {
  const d = new DatabaseSync(':memory:');
  d.exec('PRAGMA foreign_keys = ON;');
  d.exec(PRELUDE);
  d.exec(readFileSync(MIGRATION, 'utf8'));
  return d;
}

function identity(d, id, { retired = null, merged = null } = {}) {
  d.prepare(
    'INSERT INTO catalog_product_identity (identity_id, created_at, retired_at, merged_into) VALUES (?,?,?,?)',
  ).run(id, AT, retired, merged);
}

function alias(d, identityId, kind, value, extra = {}) {
  const {
    evidence = 'shared offer row cj-soundcore:A3949062',
    review_state = 'ambiguous',
    first = AT,
    last = AT,
    reviewedAt = null,
    reviewedBy = null,
  } = extra;
  d.prepare(
    `INSERT INTO catalog_identity_alias
       (identity_id, kind, value, evidence, review_state,
        first_observed_at, last_observed_at, reviewed_at, reviewed_by)
     VALUES (?,?,?,?,?,?,?,?,?)`,
  ).run(identityId, kind, value, evidence, review_state, first, last, reviewedAt, reviewedBy);
}

const refuses = (fn, what) =>
  assert.throws(
    fn,
    (e) => /CHECK constraint|UNIQUE constraint|NOT NULL constraint|FOREIGN KEY/.test(e.message),
    what,
  );

/* ───────────────────────── the negative control, first ──────────────────── */

test('THE FIXTURE CAN INSERT A VALID ROW — without this every rejection below is meaningless', () => {
  const d = db();
  identity(d, 'pid_live');
  alias(d, 'pid_live', 'gtin', '00194644035815');
  alias(d, 'pid_live', 'merchant_sku', 'A3949062');
  alias(d, 'pid_live', 'slug', 'soundcore-p20i-...-194644296049', {
    review_state: 'confirmed',
    reviewedAt: AT,
    reviewedBy: 'owner',
  });
  assert.equal(
    d.prepare('SELECT COUNT(*) AS n FROM catalog_identity_alias').get().n,
    3,
    'three aliases of three kinds, one of them confirmed, must all insert',
  );
  assert.equal(
    d
      .prepare(
        "SELECT COUNT(*) AS n FROM pragma_table_info('catalog_product') WHERE name='identity_id'",
      )
      .get().n,
    1,
    'the ALTER must have added identity_id to catalog_product',
  );
});

/* ─────────── promise 1: no machine may promote its own guess ─────────── */

test('AN ALIAS CANNOT REACH confirmed WITHOUT A NAMED REVIEWER', () => {
  const d = db();
  identity(d, 'pid_a');
  refuses(
    () => alias(d, 'pid_a', 'gtin', '00194644295936', { review_state: 'confirmed' }),
    'confirmed with no reviewer at all must be refused',
  );
  refuses(
    () =>
      alias(d, 'pid_a', 'gtin', '00194644295936', { review_state: 'confirmed', reviewedAt: AT }),
    'a time with no reviewer must be refused',
  );
  refuses(
    () =>
      alias(d, 'pid_a', 'gtin', '00194644295936', {
        review_state: 'confirmed',
        reviewedBy: 'owner',
      }),
    'a reviewer with no time must be refused',
  );
  refuses(
    () =>
      alias(d, 'pid_a', 'gtin', '00194644295936', {
        review_state: 'rejected',
        reviewedBy: 'owner',
      }),
    'rejected is a review decision too and needs the same stamp',
  );
  /* And quarantine must NOT carry a reviewer — otherwise 'ambiguous' becomes a
   * place to park a decision somebody actually made. */
  refuses(
    () =>
      alias(d, 'pid_a', 'gtin', '00194644295936', {
        review_state: 'ambiguous',
        reviewedAt: AT,
        reviewedBy: 'owner',
      }),
    'a reviewed row must not still claim to be quarantined',
  );
});

test('EVIDENCE IS MANDATORY — there is no honest empty value for it', () => {
  const d = db();
  identity(d, 'pid_b');
  refuses(
    () =>
      d
        .prepare(
          `INSERT INTO catalog_identity_alias
             (identity_id, kind, value, evidence, review_state, first_observed_at, last_observed_at)
           VALUES (?,?,?,NULL,?,?,?)`,
        )
        .run('pid_b', 'gtin', '00194644035815', 'ambiguous', AT, AT),
    'an alias with NULL evidence must be refused',
  );
});

/* ─────────── promise 2: one confirmed identifier, one identity ─────────── */

test('TWO IDENTITIES CANNOT BOTH CONFIRM THE SAME SKU — the incorrect-merge guard', () => {
  const d = db();
  identity(d, 'pid_live');
  identity(d, 'pid_orphan');
  alias(d, 'pid_live', 'merchant_sku', 'A3949062', {
    review_state: 'confirmed',
    reviewedAt: AT,
    reviewedBy: 'owner',
  });
  refuses(
    () =>
      alias(d, 'pid_orphan', 'merchant_sku', 'A3949062', {
        review_state: 'confirmed',
        reviewedAt: AT,
        reviewedBy: 'owner',
      }),
    'a second confirmed claim on one SKU must be refused',
  );

  /* But quarantine must still accept it, or a contested claim could not be
   * recorded — which is the entire purpose of quarantine. A3102016, whose two
   * GTINs have different GS1 prefixes, is exactly this case. */
  alias(d, 'pid_orphan', 'merchant_sku', 'A3949062', {
    evidence: 'same SKU, but GS1 company prefix differs — see dossier 6',
  });
  assert.equal(
    d.prepare("SELECT COUNT(*) AS n FROM catalog_identity_alias WHERE value='A3949062'").get().n,
    2,
    'one confirmed and one quarantined claim on the same SKU must coexist',
  );
});

test('A SLUG CANNOT BE CONFIRMED FOR TWO IDENTITIES — the guard covers URLs too', () => {
  const d = db();
  identity(d, 'pid_x');
  identity(d, 'pid_y');
  const stamp = { review_state: 'confirmed', reviewedAt: AT, reviewedBy: 'owner' };
  alias(d, 'pid_x', 'slug', 'anker-solix-c1000-...-194644318154', stamp);
  refuses(
    () => alias(d, 'pid_y', 'slug', 'anker-solix-c1000-...-194644318154', stamp),
    'two identities confirming one slug is a redirect that forks',
  );
});

test('THE SAME VALUE UNDER DIFFERENT KINDS IS NOT A COLLISION', () => {
  const d = db();
  identity(d, 'pid_z');
  const stamp = { review_state: 'confirmed', reviewedAt: AT, reviewedBy: 'owner' };
  alias(d, 'pid_z', 'gtin', '00194644035815', stamp);
  alias(d, 'pid_z', 'merchant_sku', '00194644035815', stamp);
  assert.equal(
    d.prepare('SELECT COUNT(*) AS n FROM catalog_identity_alias').get().n,
    2,
    'the unique index is on (kind, value), so one string under two kinds is fine',
  );
});

/* ─────────── promise 3: a forwarding identity is a retired one ─────────── */

test('A LIVE IDENTITY CANNOT ALSO FORWARD — that is a redirect from a page that still exists', () => {
  const d = db();
  identity(d, 'pid_target');
  refuses(
    () => identity(d, 'pid_src', { merged: 'pid_target' }),
    'merged_into with no retired_at must be refused',
  );
  identity(d, 'pid_src', { retired: AT, merged: 'pid_target' });
  assert.equal(
    d.prepare('SELECT merged_into FROM catalog_product_identity WHERE identity_id=?').get('pid_src')
      .merged_into,
    'pid_target',
    'retired and forwarding is the valid combination',
  );
});

test('AN IDENTITY CANNOT MERGE INTO ITSELF — the one cycle a single row can see', () => {
  const d = db();
  refuses(
    () => identity(d, 'pid_self', { retired: AT, merged: 'pid_self' }),
    'a self-merge must be refused',
  );
});

test('AN IDENTITY MAY BE RETIRED WITHOUT FORWARDING — class C has no live target', () => {
  const d = db();
  /* A17631A1: the merchant stopped selling it. Retired, deliberately pointing
   * nowhere, because redirecting to a different power station would send a
   * customer to an unrelated product. */
  identity(d, 'pid_withdrawn', { retired: AT });
  const row = d
    .prepare('SELECT retired_at, merged_into FROM catalog_product_identity WHERE identity_id=?')
    .get('pid_withdrawn');
  assert.equal(row.merged_into, null, 'retired with no target must be representable');
  assert.ok(row.retired_at, 'and still carry its retirement time');
});

/* ─────────── promise 4: the registry cannot dangle ─────────── */

test('AN ALIAS CANNOT NAME AN IDENTITY THAT DOES NOT EXIST', () => {
  const d = db();
  refuses(
    () => alias(d, 'pid_missing', 'gtin', '00194644035815'),
    'a dangling alias must be refused',
  );
});

test('AN UNKNOWN KIND OR REVIEW STATE IS REFUSED', () => {
  const d = db();
  identity(d, 'pid_k');
  refuses(() => alias(d, 'pid_k', 'asin', 'B01N5KGBGQ'), 'an undeclared kind must be refused');
  refuses(
    () => alias(d, 'pid_k', 'gtin', '001', { review_state: 'probably' }),
    'an undeclared review state must be refused',
  );
});

test('OBSERVATION TIMES CANNOT RUN BACKWARDS', () => {
  const d = db();
  identity(d, 'pid_t');
  refuses(
    () =>
      alias(d, 'pid_t', 'gtin', '00194644035815', { first: AT, last: '2026-12-29T00:00:00.000Z' }),
    'last_observed_at before first_observed_at must be refused',
  );
});

/* ─────────── and the stage boundary itself ─────────── */

test('STAGE 1 WRITES NOTHING — the tables are empty and identity_id is NULL', () => {
  const d = db();
  d.prepare('INSERT INTO catalog_product (id, slug, title) VALUES (?,?,?)').run(
    'gtin:00194644035815',
    'soundcore-p20i-light-blue-194644035815',
    'soundcore P20i Light Blue',
  );
  assert.equal(
    d.prepare('SELECT COUNT(*) AS n FROM catalog_product_identity').get().n,
    0,
    'the migration must not seed any identity — that is Stage 2',
  );
  assert.equal(
    d.prepare('SELECT identity_id FROM catalog_product WHERE id=?').get('gtin:00194644035815')
      .identity_id,
    null,
    'a product inserted after the migration must have a NULL identity_id',
  );
});

test('THE REVERSAL IN THE HEADER ACTUALLY RUNS', () => {
  const d = db();
  identity(d, 'pid_live');
  alias(d, 'pid_live', 'gtin', '00194644035815');
  /* Exactly the three statements the migration's header documents. If the
   * index on identity_id were ever added here, DROP COLUMN would fail and this
   * test is what would say so. */
  d.exec('DROP TABLE IF EXISTS catalog_identity_alias;');
  d.exec('DROP TABLE IF EXISTS catalog_product_identity;');
  d.exec('ALTER TABLE catalog_product DROP COLUMN identity_id;');
  assert.equal(
    d
      .prepare(
        "SELECT COUNT(*) AS n FROM pragma_table_info('catalog_product') WHERE name='identity_id'",
      )
      .get().n,
    0,
    'identity_id must be gone, leaving catalog_product as it was',
  );
  assert.equal(
    d.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%identity%'").get().n,
    0,
    'no identity table or index may survive the documented reversal',
  );
});
