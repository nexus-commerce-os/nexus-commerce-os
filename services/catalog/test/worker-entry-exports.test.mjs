/*
 * DOES THE BUNDLE THE WORKERS IMPORT ACTUALLY HAVE WHAT THEY IMPORT?
 *
 * INC-0001, 11 Dec 2026. `services/catalog` has two entry points:
 * `src/index.ts`, which these tests import, and `src/worker.ts`, which the
 * Cloudflare Workers import — the split exists because `index.ts` drags in
 * `node:crypto` through `PostgresOfferStore`.
 *
 * `fetchCommissionReport` was exported from `index.ts` only. The runner
 * imports from `dist/worker.js`. ESBUILD BUNDLES A MISSING NAMED EXPORT AS
 * `undefined` RATHER THAN FAILING, so the Worker typechecked, dry-ran,
 * deployed, and then threw on its first invocation. The call sat before the
 * sync cycle and outside any `try`, so the handler unwound and no cycle row
 * was written at all. One ingestion window was lost, with every gate green.
 *
 * The smoke test catches this by INVOKING the bundle, which is the strongest
 * check and also the slowest and most indirect: it needs a built bundle and a
 * stand-in database, and it tells you a call failed rather than which symbol
 * is missing.
 *
 * This asks the question directly, in milliseconds: read what each Worker
 * names in its import from `dist/worker.js`, and assert the built module
 * really exports each one. A missing symbol is reported BY NAME.
 *
 * Reading the Workers' own source rather than a hand-written list is the
 * point. A list would have to be updated by whoever adds an import — which is
 * exactly the person who just forgot to add an export.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';

const here = dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const repoRoot = join(here, '..', '..', '..');

/** Every Worker that imports the catalog bundle, and the entry point it uses. */
const WORKERS = [
  {
    name: 'catalog-runner',
    source: join(repoRoot, 'tools', 'catalog-runner', 'src', 'worker.ts'),
    config: join(repoRoot, 'tools', 'catalog-runner', 'wrangler.toml'),
  },
  {
    name: 'catalog-watchdog',
    source: join(repoRoot, 'tools', 'catalog-watchdog', 'src', 'worker.ts'),
    config: join(repoRoot, 'tools', 'catalog-watchdog', 'wrangler.toml'),
  },
];

/*
 * THE NAMES wrangler.toml ACTUALLY DECLARES.
 *
 * The allow-list used to be a hand-written set, which meant adding a binding
 * to the Worker and adding its name here were two independent edits — and
 * the second one could be made without the first ever happening. Deriving it
 * from the config makes the rule enforce itself: a name the Worker reads and
 * the config does not declare fails, whatever anyone writes in this file.
 *
 * Covers `binding = "X"` (D1), `name = "X"` under [[send_email]] and similar
 * array tables, and every key under [vars]. Deliberately a small scanner
 * rather than a TOML parser: a dependency to read six lines is a worse trade
 * than a scanner whose failure mode is being too STRICT.
 */
function declaredBindings(configPath) {
  const text = readFileSync(configPath, 'utf8');
  const names = new Set();
  let inVars = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith('#') || line === '') continue;
    if (line.startsWith('[')) {
      inVars = line === '[vars]';
      continue;
    }
    const declared = line.match(/^(?:binding|name)\s*=\s*"([^"]+)"/);
    if (declared) {
      names.add(declared[1]);
      continue;
    }
    if (inVars) {
      const key = line.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=/);
      if (key) names.add(key[1]);
    }
  }
  return names;
}

/**
 * The value imports a source file names from the catalog bundle.
 *
 * `import type { … }` is deliberately excluded: a type is erased at build
 * time, so a missing one is a compile error here and never a runtime
 * `undefined` in a Worker. Only value imports can produce INC-0001.
 */
function valueImportsFromBundle(source) {
  const text = readFileSync(source, 'utf8');
  const named = new Set();

  const pattern = /import\s+(type\s+)?\{([^}]*)\}\s*from\s*'([^']*dist\/worker\.js)'/g;
  let match;
  let sawAny = false;
  while ((match = pattern.exec(text)) !== null) {
    sawAny = true;
    const [, isTypeOnly, body] = match;
    if (isTypeOnly !== undefined) continue;
    for (const raw of body.split(',')) {
      const spec = raw.trim();
      if (spec === '') continue;
      // `type Foo` inside a value import is still erased.
      if (spec.startsWith('type ')) continue;
      // `foo as bar` — the imported name is what must exist.
      named.add(spec.split(/\s+as\s+/)[0].trim());
    }
  }

  assert.ok(
    sawAny,
    `${source} does not import from dist/worker.js. If a Worker was moved to a ` +
      'different entry point, this test must be updated rather than deleted — it is ' +
      'the cheap half of INC-0001.',
  );
  return [...named];
}

test('every symbol the Workers import really exists in dist/worker.js', async () => {
  const bundle = await import('../dist/worker.js');

  for (const worker of WORKERS) {
    const imported = valueImportsFromBundle(worker.source);
    assert.ok(imported.length > 0, `${worker.name} imports no values — read the file`);

    const missing = imported.filter((name) => bundle[name] === undefined);
    assert.deepEqual(
      missing,
      [],
      `${worker.name} imports ${missing.join(', ')} from dist/worker.js, which ` +
        `does not export ${missing.length === 1 ? 'it' : 'them'}. esbuild bundles ` +
        `${missing.length === 1 ? 'it' : 'each'} as \`undefined\` and the Worker throws on ` +
        'its first invocation. Add the export to services/catalog/src/worker.ts.',
    );
  }
});

test('the Worker entry point exports everything the other one does, for the shared surface', async () => {
  /*
   * Not a demand that the two entry points be identical — `index.ts`
   * deliberately exports Postgres things a Worker must never import. It
   * checks the other direction: anything `worker.ts` exports should also be
   * reachable from `index.ts`, so the unit tests can exercise it.
   *
   * That is the half that would have made INC-0001 impossible: the symbol
   * existed in the entry point the TESTS use and was missing from the one the
   * WORKERS use. A test suite that can only see `index.ts` cannot notice.
   */
  const workerEntry = await import('../dist/worker.js');
  const indexEntry = await import('../dist/index.js');

  const unreachable = Object.keys(workerEntry).filter((name) => indexEntry[name] === undefined);
  assert.deepEqual(
    unreachable,
    [],
    'exported from src/worker.ts but not from src/index.ts, so no unit test can reach it: ' +
      unreachable.join(', '),
  );
});

/*
 * AND DOES THE WORKER NAME A SECRET THE DEPLOYMENT ACTUALLY HAS?
 *
 * Same shape of fault, one layer out. The commission read asked for
 * `env.CJ_API_TOKEN`. The secret that exists is `CJ_PERSONAL_ACCESS_TOKEN`.
 * `Env` is an index signature, so the wrong name type-checked, resolved to
 * `undefined`, and fell through to an empty token — and the report said "not
 * known" on every cycle since it was added. Honest about not knowing; wrong
 * about why, and indistinguishable from a credential that had never been
 * issued.
 *
 * A typo in a secret name cannot be caught by the compiler, so it must not be
 * written in the Worker at all: the feed resolves credentials through the
 * `credential_ref` column, and so must everything else. This asserts the rule
 * rather than the one instance — the next hardcoded secret fails here too.
 */
test('no Worker reads a credential by a name written into its own source', () => {
  for (const { name, source, config } of WORKERS) {
    const text = readFileSync(source, 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/^\s*\/\/.*$/gm, ' ');
    const hardcoded = [...text.matchAll(/\benv\.([A-Z][A-Z0-9_]*)\b/g)].map((m) => m[1]);
    /*
     * Bindings and vars declared in this Worker's own wrangler.toml, which IS
     * deployment truth: if one is missing the Worker fails loudly on arrival
     * rather than resolving to `undefined` the way a mistyped secret does.
     */
    const allowed = declaredBindings(config);
    const offenders = [...new Set(hardcoded)].filter((key) => !allowed.has(key));
    assert.deepEqual(
      offenders,
      [],
      `${name} names ${offenders.join(', ')} directly. Secret names belong in ` +
        'catalog_feed_source.credential_ref, where the feed already reads them, so the ' +
        'two cannot drift apart. Add a binding to the allow-list only if wrangler.toml ' +
        'declares it.',
    );
  }
});
