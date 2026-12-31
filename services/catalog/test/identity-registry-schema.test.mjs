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
    /* A merchant SKU carries its merchant and nothing else may, so the default
     * follows the kind rather than being a fixed string. */
    scope = kind === 'merchant_sku' ? 'cj-soundcore' : '',
  } = extra;
  d.prepare(
    `INSERT INTO catalog_identity_alias
       (identity_id, kind, scope, value, evidence, review_state,
        first_observed_at, last_observed_at, reviewed_at, reviewed_by)
     VALUES (?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    identityId,
    kind,
    scope,
    value,
    evidence,
    review_state,
    first,
    last,
    reviewedAt,
    reviewedBy,
  );
}

const STAMP = { review_state: 'confirmed', reviewedAt: AT, reviewedBy: 'owner' };

/* Constraint failures AND trigger aborts both count as a refusal — the chain
 * and loop guards are triggers, so they RAISE(ABORT) with a message of their
 * own rather than reporting a constraint name. Matching only constraints made
 * four trigger tests fail while the triggers were working correctly. */
const refuses = (fn, what) =>
  assert.throws(
    fn,
    (e) =>
      /CHECK constraint|UNIQUE constraint|NOT NULL constraint|FOREIGN KEY/.test(e.message) ||
      /must point at a live identity|cannot retire an identity/.test(e.message),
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

/* ─────── promise 5: a merchant's SKU is the merchant's, not the world's ─────── */

test('THE SAME SKU STRING FROM TWO MERCHANTS IS TWO IDENTIFIERS, not a collision', () => {
  /*
   * THIS IS THE DEFECT THIS TEST EXISTS FOR, and it was not hypothetical: with
   * the unique index on (kind, value) alone, a second merchant reusing the
   * string `A3949062` was REFUSED. Not mis-scoped — refused. One merchant is
   * live today, so nothing would have surfaced it until merchant expansion,
   * when it would have blocked a legitimate product and looked like a bug in
   * the importer.
   */
  const d = db();
  identity(d, 'pid_soundcore');
  identity(d, 'pid_other');
  alias(d, 'pid_soundcore', 'merchant_sku', 'A3949062', { ...STAMP, scope: 'cj-soundcore' });

  alias(d, 'pid_other', 'merchant_sku', 'A3949062', { ...STAMP, scope: 'cj-other-merchant' });
  assert.equal(
    d.prepare("SELECT COUNT(*) AS n FROM catalog_identity_alias WHERE value='A3949062'").get().n,
    2,
    'one SKU string, two merchants, two confirmed aliases',
  );

  /* But within ONE merchant the guard must still hold. */
  identity(d, 'pid_third');
  refuses(
    () => alias(d, 'pid_third', 'merchant_sku', 'A3949062', { ...STAMP, scope: 'cj-soundcore' }),
    'the same SKU from the same merchant is still one identity',
  );
});

test('SCOPE FOLLOWS THE KIND — global identifiers may not carry a merchant', () => {
  const d = db();
  identity(d, 'pid_s');
  refuses(
    () => alias(d, 'pid_s', 'merchant_sku', 'A1', { scope: '' }),
    'a merchant SKU with no merchant is not an identifier',
  );
  refuses(
    () => alias(d, 'pid_s', 'gtin', '00194644035815', { scope: 'cj-soundcore' }),
    'a GTIN is global and must not be scoped to one merchant',
  );
  refuses(
    () => alias(d, 'pid_s', 'slug', 'some-slug-194644035815', { scope: 'cj-soundcore' }),
    'a slug is site-global and must not be scoped either',
  );
  alias(d, 'pid_s', 'gtin', '00194644035815');
  assert.equal(
    d.prepare("SELECT scope FROM catalog_identity_alias WHERE kind='gtin'").get().scope,
    '',
    "a global kind's scope is the empty string, never NULL — NULLs are distinct in a UNIQUE index",
  );
});

/* ─────── promise 6: one hop, always — no chains and no loops ─────── */

test('A TWO-STEP CYCLE IS REFUSED — the CHECK only ever caught self-reference', () => {
  /*
   * Measured on this migration before the triggers were added:
   *   pid_a -> pid_b -> pid_a     ACCEPTED
   * A CHECK sees one row; a cycle needs two.
   */
  const d = db();
  identity(d, 'pid_a');
  identity(d, 'pid_b');
  d.prepare(
    'UPDATE catalog_product_identity SET retired_at=?, merged_into=? WHERE identity_id=?',
  ).run(AT, 'pid_b', 'pid_a');
  refuses(
    () =>
      d
        .prepare(
          'UPDATE catalog_product_identity SET retired_at=?, merged_into=? WHERE identity_id=?',
        )
        .run(AT, 'pid_a', 'pid_b'),
    'closing the loop must be refused',
  );
});

test('A THREE-STEP CHAIN IS REFUSED — every redirect is exactly one hop', () => {
  const d = db();
  identity(d, 'pid_c1');
  identity(d, 'pid_c2');
  identity(d, 'pid_c3');
  d.prepare(
    'UPDATE catalog_product_identity SET retired_at=?, merged_into=? WHERE identity_id=?',
  ).run(AT, 'pid_c2', 'pid_c1');
  refuses(
    () =>
      d
        .prepare(
          'UPDATE catalog_product_identity SET retired_at=?, merged_into=? WHERE identity_id=?',
        )
        .run(AT, 'pid_c3', 'pid_c2'),
    'retiring the middle of a chain must be refused',
  );
});

test('MERGING INTO AN ALREADY-RETIRED IDENTITY IS REFUSED', () => {
  /* The other trigger, reached by a path the cycle test does not take: the
   * target is retired first, with nothing pointing at it, and only then is a
   * merge aimed at it. */
  const d = db();
  identity(d, 'pid_dead', { retired: AT });
  identity(d, 'pid_new');
  refuses(
    () =>
      d
        .prepare(
          'UPDATE catalog_product_identity SET retired_at=?, merged_into=? WHERE identity_id=?',
        )
        .run(AT, 'pid_dead', 'pid_new'),
    'a redirect to a retired identity is a redirect to a 404',
  );
  refuses(
    () => identity(d, 'pid_fresh', { retired: AT, merged: 'pid_dead' }),
    'and the same on INSERT, not only on UPDATE',
  );
});

test('RETIRING AN IDENTITY OTHERS POINT AT IS REFUSED — a chain cannot form later', () => {
  const d = db();
  identity(d, 'pid_target');
  identity(d, 'pid_src');
  d.prepare(
    'UPDATE catalog_product_identity SET retired_at=?, merged_into=? WHERE identity_id=?',
  ).run(AT, 'pid_target', 'pid_src');
  refuses(
    () =>
      d
        .prepare('UPDATE catalog_product_identity SET retired_at=? WHERE identity_id=?')
        .run(AT, 'pid_target'),
    'retiring the target would turn a one-hop redirect into a chain',
  );
});

test('A ONE-HOP MERGE TO A LIVE TARGET STILL WORKS — the negative control for the triggers', () => {
  /* Without this, every trigger test above would pass with a trigger that
   * refused everything. */
  const d = db();
  identity(d, 'pid_live');
  identity(d, 'pid_orphan');
  d.prepare(
    'UPDATE catalog_product_identity SET retired_at=?, merged_into=? WHERE identity_id=?',
  ).run(AT, 'pid_live', 'pid_orphan');
  const row = d
    .prepare('SELECT retired_at, merged_into FROM catalog_product_identity WHERE identity_id=?')
    .get('pid_orphan');
  assert.equal(row.merged_into, 'pid_live', 'the ordinary A3949062 case must remain possible');
  assert.ok(row.retired_at);
});

test('SCOPE CANNOT BE NULL — a nullable scope silently disables the whole unique index', () => {
  /*
   * A REAL ESCAPE, caught by mutation rather than by reading. Changing
   * `scope TEXT NOT NULL DEFAULT ''` to `scope TEXT DEFAULT NULL` passed all
   * 21 tests, because every test passed an explicit scope and none ever tried
   * NULL.
   *
   * The harm it hides is precise. With a nullable scope:
   *   - the kind/scope CHECK evaluates to `false = (NULL <> '')` -> NULL, and
   *     SQLite treats a NULL CHECK as satisfied, so the row inserts;
   *   - the UNIQUE index on (kind, scope, value) then treats the two NULLs as
   *     DISTINCT, so two identities can both hold a confirmed claim on the
   *     same GTIN.
   *
   * That is the duplicate-confirmed-alias fault the index exists to stop,
   * reintroduced by a single word.
   */
  const d = db();
  identity(d, 'pid_n1');
  identity(d, 'pid_n2');
  const nullScope = (id) =>
    d
      .prepare(
        `INSERT INTO catalog_identity_alias
           (identity_id, kind, scope, value, evidence, review_state,
            first_observed_at, last_observed_at, reviewed_at, reviewed_by)
         VALUES (?,'gtin',NULL,'00194644035815','ev','confirmed',?,?,?,'owner')`,
      )
      .run(id, AT, AT, AT);

  refuses(() => nullScope('pid_n1'), 'a NULL scope must be refused outright');

  /* And the consequence, asserted directly: whatever the first insert did, two
   * identities must never both end up confirming one GTIN. */
  assert.equal(
    d
      .prepare(
        "SELECT COUNT(*) AS n FROM catalog_identity_alias WHERE kind='gtin' AND value='00194644035815' AND review_state='confirmed'",
      )
      .get().n,
    0,
    'no confirmed GTIN claim may exist after a refused insert',
  );
});

/* ─────── promise 7: the DELETE and transition paths, which INSERT tests miss ─────── */

/*
 * WHY THESE TESTS MEAN ANYTHING: `db()` sets `PRAGMA foreign_keys = ON`, and a
 * test that switches on a protection production does not have proves nothing.
 * Verified on production D1 on 2026-12-30: `PRAGMA foreign_keys` returns 1, and
 * catalog_product_offer already carries 2 FK declarations. The fixture matches
 * the database it stands in for.
 */

test('AN IDENTITY CANNOT BE DELETED WHILE ANYTHING STILL POINTS AT IT', () => {
  /* Three different referents, three different tables, one rule: deleting a
   * row out from under a redirect, an alias or a product is how a registry
   * starts lying about its own history. */
  {
    const d = db();
    identity(d, 'pid_target');
    identity(d, 'pid_src', { retired: AT, merged: 'pid_target' });
    refuses(
      () => d.prepare('DELETE FROM catalog_product_identity WHERE identity_id=?').run('pid_target'),
      'deleting a merge target would leave a redirect pointing nowhere',
    );
  }
  {
    const d = db();
    identity(d, 'pid_x');
    alias(d, 'pid_x', 'gtin', '00194644035815');
    refuses(
      () => d.prepare('DELETE FROM catalog_product_identity WHERE identity_id=?').run('pid_x'),
      'deleting an identity would orphan its evidence',
    );
  }
  {
    const d = db();
    identity(d, 'pid_y');
    d.prepare('INSERT INTO catalog_product (id, slug, title) VALUES (?,?,?)').run('p1', 's1', 't1');
    d.prepare('UPDATE catalog_product SET identity_id=? WHERE id=?').run('pid_y', 'p1');
    refuses(
      () => d.prepare('DELETE FROM catalog_product_identity WHERE identity_id=?').run('pid_y'),
      'deleting an identity a product points at would dangle the column',
    );
  }
});

test('AN ALIAS MAY BE DELETED ON ITS OWN — the negative control for the three above', () => {
  const d = db();
  identity(d, 'pid_z');
  alias(d, 'pid_z', 'gtin', '00194644035815');
  d.prepare('DELETE FROM catalog_identity_alias WHERE identity_id=?').run('pid_z');
  assert.equal(
    d.prepare('SELECT COUNT(*) AS n FROM catalog_identity_alias').get().n,
    0,
    'withdrawing one piece of evidence must remain possible',
  );
  assert.equal(
    d.prepare('SELECT COUNT(*) AS n FROM catalog_product_identity').get().n,
    1,
    'and must not take the identity with it',
  );
});

test('INVALID IDENTITY TRANSITIONS ARE REFUSED', () => {
  {
    /* Un-retiring something that still forwards: the live-and-forwarding state
     * again, reached by UPDATE rather than INSERT. */
    const d = db();
    identity(d, 'pid_t');
    identity(d, 'pid_m', { retired: AT, merged: 'pid_t' });
    refuses(
      () =>
        d
          .prepare('UPDATE catalog_product_identity SET retired_at=NULL WHERE identity_id=?')
          .run('pid_m'),
      'un-retiring a merged identity must be refused',
    );
  }
  {
    const d = db();
    identity(d, 'pid_a');
    identity(d, 'pid_b');
    refuses(
      () =>
        d
          .prepare('UPDATE catalog_product_identity SET merged_into=? WHERE identity_id=?')
          .run('pid_b', 'pid_a'),
      'forwarding without retiring must be refused',
    );
  }
  {
    const d = db();
    identity(d, 'pid_c');
    refuses(
      () =>
        d
          .prepare(
            'UPDATE catalog_product_identity SET retired_at=?, merged_into=? WHERE identity_id=?',
          )
          .run(AT, 'pid_ghost', 'pid_c'),
      'merging into an identity that does not exist must be refused',
    );
  }
});

test('A RETIRED IDENTITY MAY BE REPOINTED TO A LIVE TARGET', () => {
  /* The operation the no-chains invariant makes necessary: when a target
   * retires, whatever pointed at it must move. If this were refused the
   * invariant would be unworkable rather than strict. */
  const d = db();
  identity(d, 'pid_newtarget');
  identity(d, 'pid_retired', { retired: AT });
  d.prepare('UPDATE catalog_product_identity SET merged_into=? WHERE identity_id=?').run(
    'pid_newtarget',
    'pid_retired',
  );
  assert.equal(
    d
      .prepare('SELECT merged_into FROM catalog_product_identity WHERE identity_id=?')
      .get('pid_retired').merged_into,
    'pid_newtarget',
    'repointing must stay possible, or the no-chain rule cannot be satisfied',
  );
});

test('A CONFIRMED ALIAS CANNOT BE MUTATED INTO A COLLISION', () => {
  /* The unique index is checked on UPDATE too, not only INSERT — otherwise two
   * merchants' SKUs could be merged into one scope after the fact. */
  const d = db();
  identity(d, 'pid_f');
  identity(d, 'pid_g');
  alias(d, 'pid_f', 'merchant_sku', 'A1', { ...STAMP, scope: 'cj-a' });
  alias(d, 'pid_g', 'merchant_sku', 'A1', { ...STAMP, scope: 'cj-b' });
  refuses(
    () =>
      d.prepare("UPDATE catalog_identity_alias SET scope='cj-a' WHERE identity_id=?").run('pid_g'),
    'rescoping one alias onto another must be refused',
  );
});
