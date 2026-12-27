/**
 * ONE WRITER FOR services/catalog/dist, AND A LOCK THAT MAKES IT TRUE.
 *
 * INC-0014: four tasks each ran `tsc -p tsconfig.json` into this package's
 * dist/, and `turbo run test` runs two of them in parallel. A module was read
 * while it was being rewritten, which is what `D1OfferStore is not a
 * constructor` was.
 *
 * The failure mode is a second writer appearing, and a second writer appears
 * by someone adding a reasonable-looking `tsc` to a script. So this test reads
 * the scripts, not the behaviour: behaviour tests cannot see a race that needs
 * two processes, and by the time one does, it is in CI and intermittent.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

const here = resolve(import.meta.dirname);
const repo = resolve(here, '..', '..', '..');
const compiler = join('services', 'catalog', 'scripts', 'compile.mjs');

/* Every package.json in the workspace, node_modules excluded. */
function manifests(dir, found = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      manifests(full, found);
    } else if (entry.name === 'package.json') {
      found.push(full);
    }
  }
  return found;
}

test('NO SCRIPT COMPILES services/catalog EXCEPT ITS OWN COMPILER', () => {
  const catalogDir = resolve(repo, 'services', 'catalog');
  const offenders = [];

  for (const file of manifests(repo)) {
    const scripts = JSON.parse(readFileSync(file, 'utf8')).scripts ?? {};
    /*
     * A script compiles THIS package when it runs tsc from inside it. Other
     * packages compiling their own sources is none of this test's business.
     */
    if (resolve(file, '..') !== catalogDir) continue;
    for (const [name, body] of Object.entries(scripts)) {
      if (typeof body !== 'string') continue;
      /*
       * `tsc --noEmit` writes nothing, so it is not a writer. Type-checking
       * this package concurrently with compiling it is harmless, and a guard
       * that forbade it would be forbidding the wrong thing.
       */
      if (/\btsc\b/.test(body) && !/--noEmit/.test(body)) {
        offenders.push(`services/catalog package.json "${name}": ${body.slice(0, 60)}`);
      }
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `these run tsc directly instead of ${compiler} — see INC-0014:\n  ${offenders.join('\n  ')}`,
  );
});

test('NOTHING OUTSIDE THE PACKAGE SPAWNS tsc AT services/catalog', () => {
  const offenders = [];
  const walk = (dir) => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      if (!/\.(mjs|cjs|js)$/.test(entry.name)) continue;
      if (full === resolve(repo, compiler)) continue;
      const source = readFileSync(full, 'utf8');
      /*
       * The shape that caused INC-0014: a script reaching into this package
       * for TypeScript's entry point and running it itself.
       */
      if (
        /typescript['"][^)]*tsc\.js/.test(source) &&
        /services[\\/]catalog|\.\.\/\.\.\/\.\.\/services/.test(source)
      ) {
        offenders.push(full.slice(repo.length + 1).replace(/\\/g, '/'));
      }
    }
  };
  walk(resolve(repo, 'apps'));
  walk(resolve(repo, 'tools'));
  walk(resolve(repo, 'services', 'catalog', 'scripts'));

  assert.deepEqual(
    offenders,
    [],
    `these spawn tsc at services/catalog themselves instead of calling ${compiler} — see INC-0014:\n  ${offenders.join('\n  ')}`,
  );
});

/*
 * The three properties below were each verified by hand against the running
 * script, and the first two replaced a real defect found while doing it. They
 * are asserted on the source because the behaviours need a crash, a second
 * process, or a deliberately broken source file to observe, and a test that
 * breaks src/money.ts to prove a point leaves the repository broken when it
 * fails.
 */
test('A FAILED COMPILE RELEASES THE LOCK', () => {
  const source = readFileSync(resolve(repo, compiler), 'utf8');
  /*
   * `process.exit()` does not run `finally`. The first version called it from
   * fail(), so a type error left the lock behind and the next compile waited
   * three minutes and broke it only after five. Measured: exit 1 with the
   * lock still present.
   *
   * Comments are stripped first. The only `process.exit(` above main() is
   * inside the comment explaining why not to call it, and an assertion that
   * reads prose cannot tell an explanation from the thing it warns about.
   */
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  assert.doesNotMatch(
    code.slice(0, code.indexOf('async function main')),
    /process\.exit\(/,
    'nothing before main() may call process.exit — it skips the finally that releases the lock',
  );
  assert.match(source, /class CompileError extends Error/, 'fail() must throw, not exit');
  assert.match(source, /} finally \{\s*release\(\);/, 'main() must release the lock in a finally');
});

test('A LOCK WHOSE HOLDER DIED IS RECOVERED WITHOUT WAITING OUT THE TIMEOUT', () => {
  const source = readFileSync(resolve(repo, compiler), 'utf8');
  /*
   * Age alone cannot tell "crashed" from "still working", so a killed build
   * poisoned the next five minutes. Asking the OS whether the owner exists
   * answers it directly. Measured: SIGKILL mid-compile, recovered in 2s.
   */
  assert.match(source, /process\.kill\(owner\.pid, 0\)/, 'the holder’s liveness must be checked');
  assert.match(source, /ESRCH/, 'only a genuinely absent process counts as gone');
  assert.match(
    source,
    /STALE_LOCK_MS/,
    'age must remain the fallback when the owner cannot be read',
  );
});

test('FRESHNESS COVERS THE WHOLE BUILD CONFIGURATION, NOT JUST SOURCES', () => {
  const source = readFileSync(resolve(repo, compiler), 'utf8');
  /*
   * tsconfig.json EXTENDS ../../tsconfig.base.json. A change to `target` or
   * `strict` there changes every emitted file and moves no .ts at all, and the
   * first version of this script would have called the stale output current.
   */
  assert.match(source, /configChain\(tsconfig\)/, 'the extends chain must be an input');
  assert.match(source, /typescript', 'package\.json'/, 'the installed TypeScript must be an input');
  assert.match(
    source,
    /fileURLToPath\(import\.meta\.url\),/,
    'the compiler itself must be an input — it decides what "current" means',
  );
});

test('THE COMPILER HOLDS A LOCK AND RECORDS WHAT IT BUILT', () => {
  const source = readFileSync(resolve(repo, compiler), 'utf8');
  /*
   * Both mechanisms, asserted separately: freshness alone still races, and
   * the lock alone would serialise redundant compiles instead of skipping
   * them. Removing either reopens part of INC-0014.
   */
  assert.match(source, /mkdirSync\(lock\)/, 'the compiler must take an exclusive lock');
  assert.match(source, /\.build-stamp/, 'the compiler must record what it compiled');
  assert.match(source, /STALE_LOCK_MS/, 'a lock whose holder died must be breakable');
});

/*
 * This package's `test` script names every file explicitly rather than
 * globbing. That is a deliberate choice — it means a file that needs
 * credentials cannot wander into the mandatory gate by being created — but it
 * has a failure mode: a test file can be written, pass, be committed, and
 * never run again, because nobody added one more path to a long line.
 *
 * It had already happened four times. Among the four was
 * `no-import-cycle.test.mjs` — the guard written so that INC-0012 could not
 * recur. It existed, it passed when run by hand, and CI had never run it.
 * A guard nobody runs is not a guard; it is a comment that takes longer to
 * read.
 */
test('EVERY TEST FILE IN THIS PACKAGE IS ACTUALLY RUN', () => {
  const manifest = JSON.parse(readFileSync(resolve(here, '..', 'package.json'), 'utf8'));
  const script = manifest.scripts.test;
  const listed = new Set(
    script
      .split(/\s+/)
      .filter((token) => token.endsWith('.test.mjs'))
      .map((token) => token.split('/').pop()),
  );
  const onDisk = readdirSync(here).filter((name) => name.endsWith('.test.mjs'));

  const unrun = onDisk.filter((name) => !listed.has(name)).sort();
  assert.deepEqual(
    unrun,
    [],
    `these test files exist and are never run — add them to the "test" script:\n  ${unrun.join('\n  ')}`,
  );

  const missing = [...listed].filter((name) => !onDisk.includes(name)).sort();
  assert.deepEqual(
    missing,
    [],
    `the "test" script names files that do not exist:\n  ${missing.join('\n  ')}`,
  );
});
