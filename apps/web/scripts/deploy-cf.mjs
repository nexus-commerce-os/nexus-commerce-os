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

/**
 * One statement against production D1, or a throw — which fails the deploy
 * closed.
 *
 * RETRIED, for the reason INC-0010 records on the pipeline side: `fetch
 * failed` from this link is routine rather than exceptional. On 20 December
 * it refused one deploy of this very Worker at lock acquisition and then,
 * minutes later, lost the lock release of the deploy that succeeded. A single
 * attempt makes every D1 call in a deploy a coin toss.
 *
 * The retry does not change what a real failure means. A deploy that cannot
 * take its lock still refuses; this only stops a working database from
 * looking like a broken one because the first packet was unlucky.
 */
function d1(sql, attempts = 3) {
  let last = '';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const r = wrangler('d1', 'execute', DB, '--remote', '--json', '--command', sql);
    const start = r.out.indexOf('[');
    if (r.code === 0 && start !== -1) {
      const first = JSON.parse(r.out.slice(start))[0];
      return { results: first.results ?? [], meta: first.meta ?? {} };
    }
    last = `${r.out}\n${r.err}`.trim().slice(0, 240);
    if (attempt < attempts) sleepSeconds(5 * attempt);
  }
  throw new Error(`D1 unreachable after ${attempts} attempts: ${last}`);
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

/* A blocking pause, so a retry is not an immediate second failure. */
function sleepSeconds(seconds) {
  execFileSync(process.execPath, ['-e', `setTimeout(()=>{},${Math.round(seconds * 1000)})`], {
    stdio: 'ignore',
  });
}

/*
 * THREE ANSWERS, NOT TWO — the same fix as INC-0008 on the other lineage,
 * applied here because the defect was identical and this is the script that
 * ships the WEBSITE.
 *
 * This returned null both for "Cloudflare answered: that version has no tag"
 * and for "Cloudflare did not answer", and the caller compared null to the
 * commit sha. On 19 December that printed `IS NOT LIVE ... tagged nothing`
 * while the network was dropping requests. That time the deploy really had
 * failed — the upload never happened — but the message was right by accident,
 * and a check that cannot tell a failure from an unanswered question is not a
 * check. Twice that same hour on the runner it was wrong the other way.
 *
 *   read        Cloudflare answered and this is the tag
 *   absent      Cloudflare answered and there is NO tag — a real failure
 *   unreadable  we could not ask, and must not guess either way
 */
function tagOf(versionId, attempts = 3) {
  let lastDetail = 'no attempt made';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const r = wrangler('versions', 'view', versionId, '--name', WORKER, '--json');
    const start = r.out.indexOf('{');
    if (start === -1) {
      lastDetail = `wrangler printed no JSON (exit ${r.code})`;
    } else {
      try {
        const v = JSON.parse(r.out.slice(start));
        const tag = v.annotations?.['workers/tag'] ?? v.tag ?? null;
        return tag === null || tag === '' ? { status: 'absent' } : { status: 'read', tag };
      } catch (error) {
        lastDetail = `unparseable JSON: ${error.message}`;
      }
    }
    if (attempt < attempts) sleepSeconds(5 * attempt);
  }
  return { status: 'unreadable', detail: lastDetail };
}

const sha = git('rev-parse', 'HEAD');
if (!/^[0-9a-f]{40}$/.test(sha)) {
  console.error('deploy-cf: HEAD is not a commit sha; refusing.');
  process.exit(1);
}

/*
 * THE PIN IS RE-CHECKED HERE, AFTER THE BUILD.
 *
 * verify-deploy-provenance already refused a HEAD that is not the tip of a
 * local shippable branch, and already honoured DEPLOY_SHA — both before it
 * asked the network anything. So why again?
 *
 * Because `pnpm run build` and the artifact manifest run BETWEEN that check
 * and this one, and they take minutes. A tree that moves during the build
 * would otherwise be noticed by nothing: the gate passed on one commit and
 * the upload would ship another. This costs one `git rev-parse`.
 */
const pinned = (process.env.DEPLOY_SHA ?? '').trim();
if (pinned !== '' && !sha.startsWith(pinned)) {
  console.error(
    `deploy-cf: refusing — pinned to ${pinned}, but HEAD is now ${sha.slice(0, 8)}. ` +
      'The working tree moved during the build; nothing was shipped.',
  );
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
const tagAnswer = liveId ? tagOf(liveId) : { status: 'unreadable', detail: 'no live version id' };
const activated = tagAnswer.status === 'read' && tagAnswer.tag === sha;
/*
 * `unknown` is NOT activated — nothing may read it as proof the commit is
 * live — and NOT failed, because nothing went wrong that we learned about.
 */
const provenance = activated
  ? 'activated'
  : tagAnswer.status === 'unreadable'
    ? 'unknown'
    : 'failed';
const tagShown =
  tagAnswer.status === 'read'
    ? tagAnswer.tag
    : tagAnswer.status === 'absent'
      ? 'none (Cloudflare answered: no tag)'
      : `unreadable (${tagAnswer.detail})`;

console.log(
  `deploy-cf: live version ${liveId ?? '?'} tagged ${tagShown}; traffic ` +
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
    outcome: provenance,
    detail: `wrangler-exit-${shipped.code}`,
  }),
);

if (!activated) {
  console.error(
    provenance === 'unknown'
      ? `deploy-cf: COULD NOT VERIFY ${sha.slice(0, 8)} — ${tagShown}.\n` +
          `  This is not a failure report, and it is not a success. Check with\n` +
          `    wrangler deployments list --name ${WORKER}\n` +
          `  and look for a 100% version tagged ${sha}. Recorded as outcome=unknown.\n` +
          `  Nothing was rolled back.`
      : `deploy-cf: ${sha.slice(0, 8)} IS NOT LIVE. The live version is tagged ` +
          `${tagShown}. Nothing was rolled back.`,
  );
  process.exit(1);
}

console.log(`deploy-cf: ACTIVATED ${liveId} from ${sha.slice(0, 8)}.`);
