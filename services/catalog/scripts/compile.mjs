/*
 * THE ONE PLACE services/catalog/dist IS WRITTEN.
 *
 * Four tasks used to compile this package: `@nexus/catalog`'s own build and
 * test scripts, and `@nexus/web`'s build and test scripts (through
 * apps/web/scripts/build-catalog.mjs). Each ran `tsc -p tsconfig.json`, and
 * each wrote the SAME dist/ directory.
 *
 * `turbo run test` runs tasks in parallel. `test.dependsOn` was `["^build"]`,
 * and the `^` means UPSTREAM packages only — never the task's own package. So
 * nothing ordered `@nexus/catalog#test` against `@nexus/web#build`, and two
 * tsc processes rewrote dist/ while a third process was importing from it.
 *
 * That is what INC-0014 was: `D1OfferStore is not a constructor` and
 * `no such table: catalog_publication_pointer` — a module and a schema asset
 * read mid-rewrite. Whole files failed at once, the same commit passed on a
 * re-run, and it never reproduced locally, where one package is run at a time.
 *
 * TWO MECHANISMS, because either alone leaves a hole:
 *
 *   1. FRESHNESS. A successful compile records the newest source timestamp it
 *      compiled. A later call that sees nothing newer returns without running
 *      tsc, so a redundant caller costs a few stat() calls and writes nothing.
 *
 *   2. AN EXCLUSIVE LOCK. When a compile IS needed, it happens under a lock
 *      directory, created with mkdir — atomic, and it fails if another process
 *      holds it. A waiter re-checks freshness after acquiring, so the common
 *      case is that the winner compiles and everyone else finds the work done.
 *
 * Freshness alone would still race (two callers can both decide "stale" at the
 * same instant). The lock alone would serialise every redundant compile
 * instead of skipping it. Together: at most one writer, and usually one build.
 *
 * This script never makes a build "succeed" by skipping work it could not
 * prove was done. Every path that cannot establish the output is good exits
 * non-zero with a reason.
 */
import { spawnSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const pkg = resolve(here, '..');
const dist = join(pkg, 'dist');
const lock = join(pkg, '.compile.lock');
const stamp = join(dist, '.build-stamp');
const tsconfig = join(pkg, 'tsconfig.json');
const tsc = join(pkg, 'node_modules', 'typescript', 'lib', 'tsc.js');

/* A lock older than this was left by a process that died holding it. */
const STALE_LOCK_MS = 5 * 60 * 1000;
/* Longer than the slowest observed compile, so a real wait never times out. */
const WAIT_TIMEOUT_MS = 3 * 60 * 1000;
const POLL_MS = 100;

/*
 * THROWS RATHER THAN EXITING, because `process.exit()` does not run `finally`.
 * The first version of this script called it here, so a compile that failed —
 * a type error, say — left the lock directory behind. The next compile then
 * waited three minutes and broke the lock only after five, which turned one
 * type error into several minutes of stalled builds. Measured, then fixed.
 */
class CompileError extends Error {}

function fail(message) {
  throw new CompileError(message);
}

/*
 * The newest mtime across everything tsc reads. tsconfig and package.json are
 * inputs too: a change to either can alter the output without any .ts moving.
 */
function newestSourceMs() {
  let newest = 0;
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
        continue;
      }
      const ms = statSync(full).mtimeMs;
      if (ms > newest) newest = ms;
    }
  };
  walk(join(pkg, 'src'));

  /*
   * EVERYTHING ELSE tsc's output depends on. Sources are the obvious input and
   * the only one the first version checked, which left three ways to get a
   * stale build that believed it was current:
   *
   *   · tsconfig.json EXTENDS ../../tsconfig.base.json. A change to `target`
   *     or `strict` there changes every emitted file and moves no .ts at all.
   *   · The installed TypeScript can change under a lockfile update without
   *     package.json moving.
   *   · This script decides what "current" means, so a change to it has to
   *     invalidate what the previous meaning produced.
   */
  for (const file of [
    ...configChain(tsconfig),
    join(pkg, 'package.json'),
    join(pkg, 'node_modules', 'typescript', 'package.json'),
    fileURLToPath(import.meta.url),
  ]) {
    if (!existsSync(file)) continue;
    const ms = statSync(file).mtimeMs;
    if (ms > newest) newest = ms;
  }
  return newest;
}

/*
 * A tsconfig and every config it extends, transitively. Comments are stripped
 * before matching because tsconfig files are allowed to carry them, and a
 * commented-out `extends` must not be followed.
 */
function configChain(start, seen = []) {
  if (!existsSync(start) || seen.includes(start)) return seen;
  seen.push(start);
  let body;
  try {
    body = readFileSync(start, 'utf8');
  } catch {
    return seen;
  }
  const bare = body.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const found = /"extends"\s*:\s*"([^"]+)"/.exec(bare);
  if (found === null) return seen;
  const next = found[1];
  /* Only a relative path is a file in this repository. A package name is not. */
  if (!next.startsWith('.')) return seen;
  const resolved = resolve(dirname(start), next.endsWith('.json') ? next : `${next}.json`);
  return configChain(resolved, seen);
}

/*
 * Fresh means: a previous compile finished, recorded what it compiled, and
 * nothing has changed since. The entry point is checked separately — a stamp
 * without dist/worker.js would be a stamp that promises an output nobody has.
 */
function isFresh(sourceMs) {
  if (!existsSync(stamp) || !existsSync(join(dist, 'worker.js'))) return false;
  try {
    const recorded = JSON.parse(readFileSync(stamp, 'utf8'));
    return typeof recorded.sourceMs === 'number' && recorded.sourceMs >= sourceMs;
  } catch {
    /* An unreadable stamp is not evidence of anything. Rebuild. */
    return false;
  }
}

function lockAgeMs() {
  try {
    return Date.now() - statSync(lock).mtimeMs;
  } catch {
    return 0;
  }
}

/*
 * A LOCK WHOSE HOLDER IS GONE IS RECOVERED AT ONCE, not in five minutes.
 *
 * Age alone cannot tell "crashed" from "still working", so waiting out the
 * timeout was the only safe reading of it — which meant a killed build, or a
 * cancelled CI job, poisoned the next five minutes. Asking the operating
 * system whether the owner still exists answers it directly: signal 0 performs
 * the permission and existence checks and delivers nothing.
 *
 * An unreadable owner file is NOT treated as a dead owner. It means the holder
 * has taken the lock and has not finished writing who it is, which is the
 * state a healthy holder passes through. That case falls back to age.
 */
function holderIsGone() {
  let owner;
  try {
    owner = JSON.parse(readFileSync(join(lock, 'owner.json'), 'utf8'));
  } catch {
    return false;
  }
  if (typeof owner.pid !== 'number') return false;
  try {
    process.kill(owner.pid, 0);
    return false;
  } catch (error) {
    /* EPERM means it exists and belongs to someone else: alive, not gone. */
    return error.code === 'ESRCH';
  }
}

/* mkdir is atomic: exactly one process can create a directory that is absent. */
function acquire() {
  try {
    mkdirSync(lock);
    writeFileSync(join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: Date.now() }));
    return true;
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    return false;
  }
}

function release() {
  try {
    rmSync(lock, { recursive: true, force: true });
  } catch {
    /* Releasing twice is not an error worth failing a build over. */
  }
}

function compile() {
  if (!existsSync(tsconfig)) fail(`${pkg} has no tsconfig.json; refusing to guess.`);
  if (!existsSync(tsc)) fail('typescript is not installed in services/catalog.');

  /*
   * `process.execPath` with tsc's own entry, NOT `npx tsc`. Node refuses to
   * spawn a `.cmd` without a shell on Windows, which is how an earlier version
   * of this pattern failed with EINVAL.
   */
  const sourceMs = newestSourceMs();
  const result = spawnSync(process.execPath, [tsc, '-p', tsconfig], { stdio: 'inherit' });
  if (result.status !== 0) {
    fail('the catalogue did not compile.');
  }
  if (!existsSync(join(dist, 'worker.js'))) {
    /* A zero exit with no output would mean the Worker bundles nothing. */
    fail('tsc succeeded but dist/worker.js is absent.');
  }
  writeFileSync(stamp, JSON.stringify({ sourceMs, at: new Date().toISOString() }));
  return sourceMs;
}

async function main() {
  if (isFresh(newestSourceMs())) {
    console.log('compile: services/catalog is current.');
    return;
  }

  const deadline = Date.now() + WAIT_TIMEOUT_MS;
  for (;;) {
    if (acquire()) break;

    if (holderIsGone()) {
      console.warn('compile: the process holding the lock no longer exists; taking it over.');
      release();
      continue;
    }
    if (lockAgeMs() > STALE_LOCK_MS) {
      console.warn('compile: breaking a lock held longer than any compile should take.');
      release();
      continue;
    }
    if (Date.now() > deadline) {
      fail('waited for another compile to finish and it never did; refusing to guess.');
    }
    await new Promise((done) => setTimeout(done, POLL_MS));
  }

  try {
    /*
     * The wait may have been the whole job: whoever held the lock may have
     * compiled exactly what this call needed.
     */
    if (isFresh(newestSourceMs())) {
      console.log('compile: services/catalog was compiled by another process.');
      return;
    }
    compile();
    console.log('compile: services/catalog compiled.');
  } finally {
    release();
  }
}

try {
  await main();
} catch (error) {
  /*
   * The lock is already released by main()'s `finally` at this point, which is
   * the whole reason fail() throws instead of exiting.
   */
  console.error(`compile: ${error instanceof CompileError ? error.message : error}`);
  process.exit(1);
}
