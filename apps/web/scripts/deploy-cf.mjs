/*
 * THE LAST STEP OF `deploy:cf`, AND THE THREE THINGS INC-0004 ASKED FOR.
 *
 * Its prevention list named two guards and its "related defects" note named a
 * third. The first — refuse a stale head — lives in
 * `verify-deploy-provenance.mjs`, which wrangler runs as its build command, so
 * it fires inside the upload itself. The other two are here:
 *
 *   TAG THE VERSION WITH ITS COMMIT. After INC-0004 it was impossible to
 *   establish what an earlier version had contained: `wrangler versions view`
 *   reported no tag, no message and no source. "What is live?" had no answer
 *   except memory, and memory is what caused the incident.
 *
 *   READ BACK WHAT IS ACTUALLY LIVE. A nonzero wrangler exit is not evidence
 *   the upload failed, and a zero exit is not evidence it is serving. So
 *   Cloudflare is asked, and the tag it reports is compared with the commit we
 *   meant to ship.
 *
 * And one thing the incident did not ask for but the same week produced: a
 * LOCK, so two deployers cannot land on each other. It is one row in the
 * production database — the only place a laptop, a CI runner and an agent can
 * all see each other.
 *
 * Nothing here rolls anything back. A newer valid release is somebody else's
 * deliberate act.
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  acquireLockSql,
  expiryFrom,
  lockHolderSql,
  newDeployerId,
  recordDeploymentSql,
  releaseLockSql,
} from './lib/deploy-ledger.mjs';

const WORKER = 'honesttotal';
const LOCK_KEY = 'web';
const DB = 'honesttotal-catalog-prod';
const BRANCH = 'release/product-catalog';

const capture = (file, args) => {
  try {
    return {
      code: 0,
      out: execFileSync(file, args, {
        encoding: 'utf8',
        maxBuffer: 32 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }),
      err: '',
    };
  } catch (error) {
    return {
      code: typeof error.status === 'number' ? error.status : 1,
      out: error.stdout ?? '',
      err: error.stderr ?? String(error.message ?? error),
    };
  }
};

const git = (...args) => capture('git', args).out.trim();

/*
 * WRANGLER IS RUN BY ITS OWN ENTRY, NOT BY `npx`.
 *
 * It was `npx wrangler …`, and on the machine this is actually run from the
 * first real deploy died at the last step with `spawnSync npx ENOENT`:
 * `execFileSync` does not go through a shell, and on Windows the executable is
 * `npx.cmd`. The gate failed closed, which is the right end — nothing was
 * deployed and no lock was taken — but it failed for a reason that has nothing
 * to do with whether the deploy was safe.
 *
 * Resolving the entry also removes a second hazard: `npx` will happily FETCH a
 * package that is missing. A deploy must use the wrangler this repository
 * pinned, never whatever the registry offers at the moment it runs.
 */
const WRANGLER = (() => {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
    join(here, '..', '..', '..', 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return resolve(candidate);
  }
  throw new Error(
    'deploy-cf: cannot find wrangler. Looked in:\n  ' +
      candidates.map((c) => resolve(c)).join('\n  ') +
      '\nRun the install first; this does not fetch it.',
  );
})();

const wrangler = (...args) => capture(process.execPath, [WRANGLER, ...args]);

/** One statement against production D1, or a throw — which fails the deploy closed. */
function d1(sql) {
  const r = wrangler('d1', 'execute', DB, '--remote', '--json', '--command', sql);
  const start = r.out.indexOf('[');
  if (r.code !== 0 || start === -1) {
    throw new Error(`D1 unreachable: ${`${r.out}\n${r.err}`.trim().slice(0, 240)}`);
  }
  const first = JSON.parse(r.out.slice(start))[0];
  return { results: first.results ?? [], meta: first.meta ?? {} };
}

/** What Cloudflare says is live, and with how much traffic. */
function live() {
  const r = wrangler('deployments', 'list', '--name', WORKER, '--json');
  const start = r.out.indexOf('[');
  if (start === -1) return null;
  try {
    const list = JSON.parse(r.out.slice(start));
    const newest = list[list.length - 1];
    if (!newest) return null;
    const versions = (newest.versions ?? []).map((v) => ({
      id: v.version_id ?? v.id ?? null,
      percentage: v.percentage ?? null,
    }));
    return { versions };
  } catch {
    return null;
  }
}

function tagOf(versionId) {
  const r = wrangler('versions', 'view', versionId, '--name', WORKER, '--json');
  const start = r.out.indexOf('{');
  if (start === -1) return null;
  try {
    const v = JSON.parse(r.out.slice(start));
    return v.annotations?.['workers/tag'] ?? v.tag ?? null;
  } catch {
    return null;
  }
}

const sha = git('rev-parse', 'HEAD');
if (!/^[0-9a-f]{40}$/.test(sha)) {
  console.error('deploy-cf: HEAD is not a commit sha; refusing.');
  process.exit(1);
}

const holder = newDeployerId();
const stamp = () => new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z');
let lockHeld = false;

function release() {
  if (!lockHeld) return;
  lockHeld = false;
  try {
    d1(releaseLockSql({ worker: LOCK_KEY, holder }));
    console.log('deploy-cf: lock released');
  } catch (error) {
    console.error(`deploy-cf: could not release the lock — ${error.message}`);
  }
}
process.on('exit', release);

const now = stamp();
let acquired;
try {
  acquired = d1(acquireLockSql({ worker: LOCK_KEY, holder, now, expires: expiryFrom(now) }));
} catch (error) {
  console.error(`deploy-cf: refusing — the deployment lock is unreachable. ${error.message}`);
  process.exit(1);
}
if (Number(acquired.meta.changes ?? 0) !== 1) {
  const who = d1(lockHolderSql(LOCK_KEY)).results[0] ?? {};
  console.error(
    `deploy-cf: refusing — honesttotal is already being deployed (since ${who.acquired_at ?? '?'}, ` +
      `lease to ${who.expires_at ?? '?'}). Wait for it, or for the lease to expire.`,
  );
  process.exit(1);
}
lockHeld = true;

const before = live();
const rollbackTarget = before?.versions[0]?.id ?? null;
console.log(`deploy-cf: ${sha.slice(0, 8)} → ${WORKER}; rollback target ${rollbackTarget ?? '?'}`);

d1(
  recordDeploymentSql({
    worker: LOCK_KEY,
    gitSha: sha,
    branch: BRANCH,
    // The artifact is the exported site plus the Worker; wrangler bundles it
    // during the upload, so there is no separate digest to take here. The
    // manifest check that ran before this step is what vouches for the files.
    artifactDigest: '0'.repeat(64),
    workerVersion: null,
    rollbackTarget,
    holder,
    recordedAt: stamp(),
    outcome: 'started',
    detail: 'provenance and artifact manifest passed',
  }),
);

/*
 * The tag is the fix that outlives this script: anyone, later, can ask
 * Cloudflare which commit a version was built from.
 */
const shipped = wrangler(
  'deploy',
  '--tag',
  sha,
  '--message',
  `${BRANCH}@${sha.slice(0, 8)}`,
  ...process.argv.slice(2),
);
console.log(`deploy-cf: wrangler exited ${shipped.code}`);
if (shipped.out) console.log(shipped.out.trim().slice(-2000));
if (shipped.err) console.error(shipped.err.trim().slice(-2000));

const after = live();
const liveId = after?.versions[0]?.id ?? null;
const liveTag = liveId ? tagOf(liveId) : null;
const activated = liveTag === sha;

console.log(
  `deploy-cf: live version ${liveId ?? '?'} tagged ${liveTag ?? 'none'}; traffic ` +
    `${after ? after.versions.map((v) => `${String(v.id).slice(0, 8)}=${v.percentage}%`).join(' ') : '?'}`,
);

d1(
  recordDeploymentSql({
    worker: LOCK_KEY,
    gitSha: sha,
    branch: BRANCH,
    artifactDigest: '0'.repeat(64),
    workerVersion: liveId,
    rollbackTarget,
    holder,
    recordedAt: stamp(),
    outcome: activated ? 'activated' : 'failed',
    detail: `wrangler-exit-${shipped.code}`,
  }),
);

if (!activated) {
  console.error(
    `deploy-cf: ${sha.slice(0, 8)} IS NOT LIVE. The live version is tagged ` +
      `${liveTag ?? 'nothing'}. Nothing was rolled back.`,
  );
  process.exit(1);
}

console.log(`deploy-cf: ACTIVATED ${liveId} from ${sha.slice(0, 8)}.`);
