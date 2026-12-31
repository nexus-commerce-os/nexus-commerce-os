/*
 * THE TYPESCRIPT UNION AND THE SQL CHECK MUST AGREE.
 *
 * `catalog_alert.kind` is constrained twice: once by the `AlertCondition`
 * union in src/automation/watchdog.ts, which the compiler enforces on every
 * writer, and once by `CHECK (kind IN (...))` in the migrations, which the
 * database enforces at the moment of the insert. Nothing connected the two,
 * and so they drifted — four times:
 *
 *   0010  catalogue_shrank     added to the union, then to the CHECK
 *   0013  permission_stale     added to the union, then to the CHECK
 *   0021  identity_swapped     deployed 2026-12-26 22:57Z with NO migration;
 *                              two consecutive watchdog runs threw and left
 *                              no heartbeat at all
 *   0024  claim_contradicted   shipped with the content audit on 2026-12-26;
 *                              every hourly run from 2026-12-28T07:41Z to
 *                              2026-12-29T10:41Z failed (INC-0019)
 *
 * Each time the fix was another migration and a firmer promise. 0021's header
 * is an explicit warning against repeating it, written two days before it was
 * repeated. Prose in a migration does not run in CI; this does.
 *
 * It reads both sides from disk rather than importing a shared constant,
 * deliberately. A shared constant would make the two agree by construction
 * and this test would then prove nothing about the database, which is the
 * side that actually rejects the write. The CHECK is parsed out of the
 * LATEST migration that rebuilds the table, because that is the one whose
 * constraint production ends up carrying.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MIGRATIONS = fileURLToPath(new URL('../migrations-d1/', import.meta.url));
const WATCHDOG = fileURLToPath(new URL('../src/automation/watchdog.ts', import.meta.url));

/*
 * Every `CHECK (kind IN (...))` ON THE ALERT TABLE, newest migration last.
 *
 * WHY THE TABLE NAME IS CHECKED AND NOT JUST THE COLUMN. This function used to
 * take the last `kind IN (...)` anywhere in the newest migration, which is
 * correct only while `catalog_alert` is the sole table with a column called
 * `kind`. Migration 0025 adds `catalog_identity_alias.kind` — a completely
 * unrelated enumeration of identifier kinds — and the old scan read THAT list
 * as the alert constraint and reported a drift of every alert kind at once.
 *
 * A guard that fails whenever an unrelated table reuses a common column name
 * is a guard that will be switched off. So the scan is now scoped to
 * `CREATE TABLE` blocks whose name begins with `catalog_alert`, which is what
 * the header above always meant by "the latest migration that rebuilds the
 * table".
 */
function checkConstraints() {
  const found = [];
  for (const file of readdirSync(MIGRATIONS)
    .filter((n) => n.endsWith('.sql'))
    .sort()) {
    const sql = readFileSync(`${MIGRATIONS}${file}`, 'utf8');
    /*
     * Comments quote old constraints verbatim — 0021 and 0024 both reproduce
     * the CHECK they replace — so a naive scan finds historical lists and
     * "proves" a drift that does not exist. Strip the comments first.
     */
    const code = sql.replace(/^\s*--.*$/gm, '');

    /* Each CREATE TABLE block, paired with the name it creates. A block runs
     * to the next CREATE TABLE or to end of file; the alert migrations create
     * `catalog_alert_new` and rename it, so the prefix match covers both. */
    for (const block of code.split(/(?=CREATE\s+TABLE)/i)) {
      const named = block.match(/CREATE\s+TABLE(?:\s+IF\s+NOT\s+EXISTS)?\s+([a-z_]+)/i);
      if (!named || !named[1].toLowerCase().startsWith('catalog_alert')) continue;
      const match = block.match(/CHECK\s*\(\s*kind\s+IN\s*\(([^)]*)\)/i);
      if (match) {
        found.push({ file, kinds: [...match[1].matchAll(/'([a-z_]+)'/g)].map((m) => m[1]) });
      }
    }
  }
  return found;
}

function unionKinds() {
  const ts = readFileSync(WATCHDOG, 'utf8');
  const block = ts.match(/readonly kind:\s*([\s\S]*?);\n/);
  assert.ok(block, 'could not find the `readonly kind:` union in watchdog.ts');
  /* Block comments sit between the members and must not contribute kinds. */
  const members = block[1].replace(/\/\*[\s\S]*?\*\//g, '');
  return [...members.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);
}

test('THE DATABASE KNOWS EVERY ALERT KIND THE CODE CAN WRITE', () => {
  const constraints = checkConstraints();
  assert.ok(constraints.length > 0, 'no CHECK (kind IN (...)) found in any migration');

  const live = constraints[constraints.length - 1];
  const allowed = new Set(live.kinds);
  const declared = unionKinds();

  assert.ok(
    declared.length >= 7,
    `the union parsed as only ${declared.length} kinds — the parse is wrong, not the code`,
  );

  const missing = declared.filter((kind) => !allowed.has(kind));
  assert.deepEqual(
    missing,
    [],
    `${live.file} does not allow ${missing.join(', ')}. The watchdog writes this kind, ` +
      `SQLite will reject the row, and the whole cycle throws before the heartbeat ` +
      `(INC-0019). Add a migration that rebuilds catalog_alert with the kind included, ` +
      `and apply it BEFORE deploying the code that writes it.`,
  );
});

test('THE CHECK DOES NOT ALLOW KINDS NOTHING CAN WRITE', () => {
  /*
   * The other direction, which is not an outage but is a lie: a kind the
   * database accepts and no code produces means the enumeration no longer
   * describes the system. It is also how a typo survives — `permision_stale`
   * in the CHECK would never be caught by the test above.
   */
  const constraints = checkConstraints();
  const live = constraints[constraints.length - 1];
  const declared = new Set(unionKinds());
  const orphans = live.kinds.filter((kind) => !declared.has(kind));
  assert.deepEqual(
    orphans,
    [],
    `${live.file} allows ${orphans.join(', ')}, which no writer declares. Either the ` +
      `union lost a kind or the CHECK has a typo in it.`,
  );
});

test('THE PARSER ACTUALLY LOOKS — a negative control', () => {
  /*
   * Both assertions above pass trivially if the parse returns nothing. This
   * fails the suite when the shape of either file changes enough that the
   * regexes stop matching, which is the failure mode that would otherwise
   * turn this gate into decoration.
   */
  const declared = unionKinds();
  for (const required of [
    'missed_cron',
    'cycle_failed',
    'claim_contradicted',
    'identity_swapped',
  ]) {
    assert.ok(declared.includes(required), `the union parse missed ${required}`);
  }
  const live = checkConstraints().at(-1);
  assert.ok(live.kinds.includes('missed_cron'), 'the CHECK parse missed missed_cron');
  assert.ok(
    /^00\d\d_/.test(live.file),
    `the newest rebuild resolved to ${live.file}, which is not a numbered migration`,
  );
});
