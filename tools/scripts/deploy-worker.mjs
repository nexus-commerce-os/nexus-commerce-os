/*
 * THE ONLY WAY A WORKER SHOULD REACH PRODUCTION.
 *
 * `wrangler deploy` ships whatever is in the directory. It does not care which
 * commit that is, whether the commit is on the shipping branch, whether CI ever
 * passed on it, or whether somebody else is deploying the same Worker from
 * another machine at the same second. Both production incidents of 11-Dec came
 * out of that gap:
 *
 *   INC-0003  a Worker was deployed from a tree four commits behind main. The
 *             deploy succeeded. The code was stale. Nothing said so.
 *   INC-0004  two deployers restored the same cron schedule concurrently; the
 *             winner was whoever's API call landed last.
 *
 * So this script asks the questions first, in this order, and FAILS CLOSED on
 * every unknown:
 *
 *   1  fetch the shipping branch from origin, right now
 *   2  local HEAD must BE the branch tip (not an ancestor, not a descendant)
 *   3  the working tree must be clean
 *   4  GitHub must call the commit's signature verified
 *   5  ci-gate must be 'success' for THAT sha, and no check may have failed
 *   6  take a lock in production D1, so no second deployer can proceed
 *   7  build, digest the artifact, and run the INC-0001/INC-0002 gates on it
 *   8  ASK ALL OF 1-5 AGAIN, immediately before activation
 *   9  deploy, tagged with the sha
 *  10  read back what is actually live and what traffic it has — even if
 *      wrangler exited nonzero, because a nonzero exit does not mean the
 *      upload failed
 *  11  write the ledger row, release the lock
 *
 * It never force-pushes, never rolls back a newer release, and never deploys
 * from a tree it cannot prove.
 *
 * Usage:
 *   node tools/scripts/deploy-worker.mjs --worker catalog-runner [--branch main]
 *        [--dry-run] [--no-strict] [--wrangler <path to wrangler.js>]
 *        [--triggers "<cron>"]
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { confirmActivation, decideProvenance, short } from './lib/deploy-provenance.mjs';
import {
  acquireLockSql,
  expiryFrom,
  lockHolderSql,
  newDeployerId,
  recordDeploymentSql,
  releaseLockSql,
} from './lib/deploy-ledger.mjs';

const REPO_ROOT = resolve(fileURLToPath(new URL('../..', import.meta.url)));

/* ------------------------------------------------------------------ args -- */

const argv = process.argv.slice(2);
const flag = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  return i === -1 ? fallback : (argv[i + 1] ?? null);
};
const has = (name) => argv.includes(`--${name}`);

const workerKey = flag('worker');
const branch = flag('branch', 'main');
const dryRun = has('dry-run');
const strict = !has('no-strict');
const triggers = flag('triggers');

/** The Workers this script knows how to deploy, and where each one lives. */
const KNOWN = {
  'catalog-runner': { dir: 'tools/catalog-runner', name: 'honesttotal-catalog-runner' },
  'catalog-watchdog': { dir: 'tools/catalog-watchdog', name: 'honesttotal-catalog-watchdog' },
};

if (!workerKey || !KNOWN[workerKey]) {
  console.error(`usage: --worker <${Object.keys(KNOWN).join('|')}> [--branch main] [--dry-run]`);
  process.exit(2);
}
const target = KNOWN[workerKey];
const workerDir = join(REPO_ROOT, target.dir);
const configPath = join(workerDir, 'wrangler.toml');
const DB = 'honesttotal-catalog-prod';

/* ------------------------------------------------------------- processes -- */

function capture(file, args, cwd = REPO_ROOT) {
  try {
    const out = execFileSync(file, args, {
      cwd,
      encoding: 'utf8',
      maxBuffer: 48 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    return { code: 0, out, err: '' };
  } catch (error) {
    return {
      code: typeof error.status === 'number' ? error.status : 1,
      out: error.stdout ?? '',
      err: error.stderr ?? String(error.message ?? error),
    };
  }
}

const git = (...args) => capture('git', args);

/* GitHub's API drops connections from here often enough that one failed call
 * must not be read as "the commit is unverified". Retried, and only then
 * treated as unknown — which refuses the deploy rather than allowing it. */
function gh(args, attempts = 4) {
  let last = { code: 1, out: '', err: 'not attempted' };
  for (let i = 0; i < attempts; i += 1) {
    last = capture('gh', args);
    if (last.code === 0) return last;
    execFileSync(process.execPath, ['-e', 'setTimeout(()=>{},2500)'], { stdio: 'ignore' });
  }
  return last;
}

/** wrangler, resolved to a .js entry: `npx.cmd` is not spawnable here (EINVAL). */
const wranglerEntry = (() => {
  const explicit = flag('wrangler');
  if (explicit) {
    const p = resolve(explicit);
    if (!existsSync(p)) {
      console.error(`--wrangler ${p} does not exist`);
      process.exit(2);
    }
    return p;
  }
  let dir = REPO_ROOT;
  for (;;) {
    const candidate = join(dir, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
    if (existsSync(candidate)) return candidate;
    const parent = dirname(dir);
    if (parent === dir) {
      console.error(
        'wrangler not found. Install it, or pass --wrangler <path to node_modules/wrangler/bin/wrangler.js>.',
      );
      process.exit(2);
    }
    dir = parent;
  }
})();

/* The [build] command in both wrangler.toml files is relative to the INVOCATION
 * directory, not to the config. Running from anywhere else produces "Cannot
 * find module .../typescript/bin/tsc" and NO BUNDLE. Hence cwd: workerDir. */
const wrangler = (...args) =>
  capture(process.execPath, [wranglerEntry, ...args], workerDir);

/**
 * One statement against production D1. Returns { results, meta } or throws.
 *
 * RETRIED, because `fetch failed` from this link is routine and a single
 * attempt made the ledger a coin toss. On 19 December the terminal row of a
 * watchdog deploy was lost to one such failure: the Worker went live at 100%
 * and the operator was told "DEPLOY ABORTED" (INC-0010).
 */
function d1(sql, attempts = 3) {
  let last = '';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const r = wrangler('d1', 'execute', DB, '--remote', '--config', configPath, '--json', '--command', sql);
    const start = r.out.indexOf('[');
    if (r.code === 0 && start !== -1) {
      const parsed = JSON.parse(r.out.slice(start))[0];
      return { results: parsed.results ?? [], meta: parsed.meta ?? {} };
    }
    last = `${r.out}\n${r.err}`.trim().slice(0, 300);
    if (attempt < attempts) sleepSeconds(5 * attempt);
  }
  throw new Error(`D1 unavailable after ${attempts} attempts: ${last}`);
}

/* ------------------------------------------------------------ provenance -- */

function gatherFacts() {
  const fetched = git('fetch', 'origin', branch);
  const localHead = git('rev-parse', 'HEAD').out.trim() || null;
  const remoteHead = git('rev-parse', `origin/${branch}`).out.trim() || null;
  const status = git('status', '--porcelain');
  const dirtyPaths =
    status.code === 0 ? status.out.split('\n').map((l) => l.trim()).filter(Boolean) : null;

  let signatureVerified = null;
  let signatureReason = null;
  let ciGate = null;
  let failedChecks = null;

  if (localHead) {
    const commit = gh([
      'api',
      `repos/${repoSlug()}/commits/${localHead}`,
      '--jq',
      '.commit.verification.verified|tostring',
    ]);
    if (commit.code === 0) {
      signatureVerified = commit.out.trim() === 'true';
      if (!signatureVerified) {
        const why = gh([
          'api',
          `repos/${repoSlug()}/commits/${localHead}`,
          '--jq',
          '.commit.verification.reason',
        ]);
        signatureReason = why.code === 0 ? why.out.trim() : null;
      }
    }

    const checks = gh([
      'api',
      `repos/${repoSlug()}/commits/${localHead}/check-runs`,
      '--paginate',
      '--jq',
      '.check_runs[]|"\\(.name)\\t\\(.conclusion)"',
    ]);
    if (checks.code === 0) {
      const rows = checks.out
        .split('\n')
        .map((l) => l.split('\t'))
        .filter((p) => p.length === 2);
      const gate = rows.find(([name]) => name === 'ci-gate');
      ciGate = gate ? gate[1] : 'missing';
      const bad = new Set(['failure', 'timed_out', 'cancelled', 'action_required', 'stale']);
      failedChecks = rows.filter(([, c]) => bad.has(c)).map(([name]) => name);
    }
  }

  return {
    fetchOk: fetched.code === 0,
    localHead,
    remoteHead,
    dirtyPaths,
    signatureVerified,
    signatureReason,
    ciGate,
    failedChecks,
    branch,
  };
}

let cachedSlug = null;
function repoSlug() {
  if (cachedSlug) return cachedSlug;
  const r = capture('gh', ['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']);
  cachedSlug = r.code === 0 && r.out.trim() ? r.out.trim() : 'nexus-commerce-os/nexus-commerce-os';
  return cachedSlug;
}

function requireProvenance(label) {
  const facts = gatherFacts();
  const verdict = decideProvenance(facts);
  console.log(
    `[${label}] head=${short(facts.localHead)} origin/${branch}=${short(facts.remoteHead)} ` +
      `clean=${facts.dirtyPaths ? facts.dirtyPaths.length === 0 : 'unknown'} ` +
      `signed=${facts.signatureVerified} ci-gate=${facts.ciGate}`,
  );
  if (!verdict.ok) {
    console.error(`\nREFUSING TO DEPLOY ${target.name} (${label}):`);
    for (const r of verdict.refusals) console.error(`  · ${r}`);
    process.exit(1);
  }
  return facts;
}

/* ----------------------------------------------------------------- build -- */

function buildBundle(outdir, extra = []) {
  rmSync(outdir, { recursive: true, force: true });
  const r = wrangler('deploy', ...extra, '--outdir', outdir);
  const bundle = join(outdir, 'worker.js');
  if (!existsSync(bundle)) {
    return { ok: false, digest: null, log: `${r.out}\n${r.err}`.trim(), code: r.code };
  }
  const digest = createHash('sha256').update(readFileSync(bundle)).digest('hex');
  return { ok: true, digest, log: `${r.out}\n${r.err}`.trim(), code: r.code };
}

function runGate(script, args) {
  const r = capture(process.execPath, [join(REPO_ROOT, 'tools/scripts', script), ...args]);
  return { ok: r.code === 0, log: `${r.out}\n${r.err}`.trim() };
}

/* -------------------------------------------------------------- liveness -- */

/** What is actually live, asked of Cloudflare rather than inferred from exit codes. */
function readLive() {
  const r = wrangler('deployments', 'list', '--name', target.name, '--json');
  const start = r.out.indexOf('[');
  if (start === -1) return { ok: false, detail: `${r.out}\n${r.err}`.trim().slice(0, 300) };
  const list = JSON.parse(r.out.slice(start));
  const newest = list[list.length - 1] ?? null;
  if (!newest) return { ok: false, detail: 'no deployments listed' };
  const versions = (newest.versions ?? []).map((v) => ({
    id: v.version_id ?? v.id ?? null,
    percentage: v.percentage ?? null,
  }));
  return { ok: true, deploymentId: newest.id ?? null, versions };
}

/*
 * THREE ANSWERS, NOT TWO. This returned `null` for "Cloudflare has no tag on
 * that version" AND for "the API timed out", and the caller compared that
 * null to the commit SHA — so an unreadable answer was reported as a
 * provenance FAILURE and written to the ledger as outcome=failed. On
 * 19 December that happened twice in a row while the network was dropping:
 * both Workers were live, correctly tagged, and the ledger said they had
 * failed. A provenance record that cries wolf gets ignored, which costs
 * exactly what INC-0003 cost.
 *
 *   read       Cloudflare answered and the version carries this tag
 *   absent     Cloudflare answered and there is NO tag — a real failure
 *   unreadable we could not ask; we know nothing, and must not guess
 *
 * The retry is here and not at the call site because a timeout is the common
 * case and one more question usually settles it.
 */
/* A blocking pause, the same trick this script already uses to wait. */
function sleepSeconds(seconds) {
  execFileSync(process.execPath, ['-e', `setTimeout(()=>{},${Math.round(seconds * 1000)})`], {
    stdio: 'ignore',
  });
}

function versionTag(versionId, attempts = 3) {
  let lastDetail = 'no attempt made';
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    const r = wrangler('versions', 'view', versionId, '--name', target.name, '--json');
    const start = r.out.indexOf('{');
    if (start === -1) {
      lastDetail = `wrangler printed no JSON (exit ${r.code})`;
    } else {
      try {
        const v = JSON.parse(r.out.slice(start));
        const tag = v.annotations?.['workers/tag'] ?? v.tag ?? null;
        // Answered. An empty tag here is a fact, not a failure to ask.
        return tag === null || tag === '' ? { status: 'absent' } : { status: 'read', tag };
      } catch (error) {
        lastDetail = `unparseable JSON: ${error.message}`;
      }
    }
    if (attempt < attempts) sleepSeconds(5 * attempt);
  }
  return { status: 'unreadable', detail: lastDetail };
}

/*
 * The I/O the retry policy needs. The POLICY itself is in
 * lib/deploy-provenance.mjs so it can be tested without Cloudflare — see that
 * module for why re-reading the LIST and not just the tag is the part that
 * matters, and why the loop cannot manufacture a false success.
 *
 * `versionTag` keeps its own retry, reduced to 2 here because the outer loop
 * now supplies most of the patience.
 */
function askCloudflare() {
  return () => {
    const live = readLive();
    const liveId = live.ok ? (live.versions[0]?.id ?? null) : null;
    const tagAnswer = liveId
      ? versionTag(liveId, 2)
      : { status: 'unreadable', detail: live.ok ? 'no live version id' : live.detail };
    return { live, liveId, tagAnswer };
  };
}

/* ------------------------------------------------------------------ main -- */

/*
 * Unique to this attempt, and derived from nothing about the machine or the
 * person at it — see `newDeployerId`. It goes into a production table three
 * different deployers can read.
 */
const holder = newDeployerId();

let lockHeld = false;

function releaseLock() {
  if (!lockHeld) return;
  try {
    d1(releaseLockSql({ worker: workerKey, holder }));
    console.log('[lock] released');
  } catch (error) {
    console.error(`[lock] could not release: ${error.message}`);
  }
}

/* Build directories to remove on the way out, however we leave. */
const stages = [];
function clearStages() {
  for (const dir of stages) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* a leftover temp directory must never fail a deploy that worked */
    }
  }
}

process.on('exit', releaseLock);
process.on('exit', clearStages);

async function main() {
  console.log(`\n=== deploy ${target.name} (${dryRun ? 'DRY RUN' : 'PRODUCTION'}) ===`);
  const facts = requireProvenance('pre-flight');
  const sha = facts.localHead;

  if (!dryRun) {
    const now = new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z');
    let acquired;
    try {
      acquired = d1(acquireLockSql({ worker: workerKey, holder, now, expires: expiryFrom(now) }));
    } catch (error) {
      console.error(`\nREFUSING TO DEPLOY: the deployment lock is unreachable — ${error.message}`);
      process.exit(1);
    }
    if (Number(acquired.meta.changes ?? 0) !== 1) {
      const who = d1(lockHolderSql(workerKey)).results[0] ?? {};
      console.error(
        `\nREFUSING TO DEPLOY: ${workerKey} is already being deployed by ` +
          `${who.holder ?? 'someone'} since ${who.acquired_at ?? '?'} (lease to ${who.expires_at ?? '?'}). ` +
          `This is INC-0004; wait for them or for the lease to expire.`,
      );
      process.exit(1);
    }
    lockHeld = true;
    console.log(`[lock] held by ${holder}`);
  }

  /*
   * 7. Build once, measure it, and run both existing gates on that measurement.
   *
   * THE BUNDLE IS BUILT OUTSIDE THE REPOSITORY, and that is not tidiness.
   * The first real use of this script wrote 7,284 lines of generated worker.js
   * into the working tree, where `git add -A` swept it into a commit and the
   * formatting gate rejected it. Worse than the mess: step 2 of this very
   * script REFUSES TO DEPLOY A DIRTY TREE, so a deploy that left its own
   * build output behind would make the next deploy refuse itself, and the
   * obvious way out of that loop is to stop running the gate.
   *
   * A gate must not create the condition it fails on.
   */
  const stageRoot = mkdtempSync(join(tmpdir(), `ht-deploy-${workerKey}-`));
  stages.push(stageRoot);
  const stageA = join(stageRoot, 'pre');
  const built = buildBundle(stageA, ['--dry-run']);
  if (!built.ok) {
    console.error(`\nBUILD PRODUCED NO BUNDLE:\n${built.log.slice(-1200)}`);
    process.exit(1);
  }
  console.log(`[build] artifact sha256 ${built.digest.slice(0, 16)}…`);

  const smoke = runGate('smoke-scheduled-worker.mjs', [join(stageA, 'worker.js')]);
  console.log(`[gate] scheduled handler runs: ${smoke.ok ? 'OK' : 'FAILED'}`);
  if (!smoke.ok) {
    console.error(smoke.log.slice(-1200));
    process.exit(1);
  }

  // `--wrangler` rather than `--cwd` alone: the gate's own walk-up starts at
  // the directory it is given, and a Worker's directory is not under the one
  // that installed wrangler. We already resolved it; hand it over.
  const drift = runGate('check-schema-drift.mjs', [
    configPath,
    DB,
    '--cwd',
    workerDir,
    '--wrangler',
    wranglerEntry,
  ]);
  console.log(`[gate] schema drift: ${drift.ok ? 'OK' : 'FAILED'}`);
  if (!drift.ok) {
    console.error(drift.log.slice(-1200));
    process.exit(1);
  }

  /*
   * THE OTHER HALF OF THE MIGRATION QUESTION.
   *
   * The drift gate above asks whether the database has the tables and columns
   * the migrations create. This one asks whether the LEDGER — the record of
   * which migrations have run — still matches the database, because CI checks
   * the tree against a committed snapshot of that ledger and has no
   * credentials to check the snapshot itself. If the snapshot were allowed to
   * drift from the database, every CI run after that would be comparing the
   * tree against a claim nobody had confirmed, which is INC-0002's shape
   * exactly: a check that is green because it is looking at the wrong thing.
   *
   * This is the only place with both a Cloudflare session and a checkout, so
   * this is where that comparison can happen.
   */
  const ledger = runGate('d1-migration-ledger.mjs', [
    'status',
    '--database',
    DB,
    '--verify',
    '--cwd',
    workerDir,
    '--wrangler',
    wranglerEntry,
  ]);
  console.log(`[gate] migration ledger: ${ledger.ok ? 'OK' : 'FAILED'}`);
  if (!ledger.ok) {
    console.error(ledger.log.slice(-1200));
    process.exit(1);
  }

  if (dryRun) {
    console.log(`\nDRY RUN COMPLETE — ${short(sha)} is deployable. Nothing was uploaded.`);
    return;
  }

  // 8. Ask again. Between pre-flight and here, a merge could have landed.
  requireProvenance('pre-activation');

  const live0 = readLive();
  const rollbackTarget = live0.ok ? (live0.versions[0]?.id ?? null) : null;
  console.log(`[rollback] target if this goes wrong: ${rollbackTarget ?? 'unknown'}`);

  const startedAt = new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z');
  d1(
    recordDeploymentSql({
      worker: workerKey,
      gitSha: sha,
      branch,
      artifactDigest: built.digest,
      workerVersion: null,
      rollbackTarget,
      holder,
      recordedAt: startedAt,
      outcome: 'started',
      detail: `digest ${built.digest.slice(0, 12)} pre-activation checks passed`,
    }),
  );

  // 9. Activate, tagged with the commit. The tag is the fix for INC-0003 that
  // survives this script: anyone can ask Cloudflare which commit is live.
  const stageB = join(stageRoot, 'live');
  const extra = ['--tag', sha, '--message', `${branch}@${short(sha)} digest=${built.digest.slice(0, 12)}`];
  if (strict) extra.push('--strict');
  if (triggers) extra.push('--triggers', triggers);
  const shipped = buildBundle(stageB, extra);
  console.log(`[deploy] wrangler exit ${shipped.code}`);

  // 10. A nonzero exit is not evidence the upload failed. Ask Cloudflare.
  const confirmation = confirmActivation({ sha, ask: askCloudflare(), sleep: sleepSeconds });
  const { live, liveId, tagAnswer, activated } = confirmation;
  if (confirmation.attemptsUsed > 1) {
    console.log(
      `[live] confirmation took ${confirmation.attemptsUsed} attempt(s), ${confirmation.waited}s waited` +
        `${activated ? '' : ' — still could not prove activation'}`,
    );
  }
  /*
   * `unknown` is its own outcome. It is NOT activated — we cannot prove the
   * commit is live, so nothing downstream may read it as proof — and it is
   * NOT failed, because we never learned that anything went wrong. Whoever
   * reads this row later needs to know which of the two they are looking at.
   */
  const provenance = activated ? 'activated' : tagAnswer.status === 'unreadable' ? 'unknown' : 'failed';
  const tagShown =
    tagAnswer.status === 'read'
      ? tagAnswer.tag
      : tagAnswer.status === 'absent'
        ? 'none (Cloudflare answered: no tag)'
        : `unreadable (${tagAnswer.detail})`;
  console.log(
    `[live] version ${liveId ?? '?'} tag ${tagShown} traffic ` +
      `${live.ok ? live.versions.map((v) => `${v.id?.slice(0, 8)}=${v.percentage}%`).join(' ') : '?'}`,
  );

  const digestNote =
    shipped.ok && shipped.digest !== built.digest ? 'digest-mismatch-rebuild' : 'digest-matched';

  /*
   * The terminal row is written AFTER the Worker is already live, so a
   * failure here is not a failed deploy and must never be reported as one.
   * Before INC-0010 this was a bare `d1(...)`: one unreachable database and
   * the operator was told "DEPLOY ABORTED" about a version serving 100% of
   * production traffic. The abort is the most expensive kind of wrong — it
   * invites a second deploy, or a rollback, of something that is fine.
   */
  const terminalRow = recordDeploymentSql({
    worker: workerKey,
    gitSha: sha,
    branch,
    artifactDigest: shipped.digest ?? built.digest,
    workerVersion: liveId,
    rollbackTarget,
    holder,
    recordedAt: new Date().toISOString().replace(/\.\d{3}Z$/, '.000Z'),
    outcome: provenance,
    detail: `${digestNote} wrangler-exit-${shipped.code}`,
  });
  let ledgerWritten = true;
  try {
    d1(terminalRow);
  } catch (error) {
    ledgerWritten = false;
    /*
     * The statement goes to a FILE and the printed command reads it with
     * --file. The first draft of this interpolated the SQL into a
     * double-quoted --command and escaped `"` by hand; CodeQL pointed out it
     * did not escape backslashes, and it was right in a way that mattered:
     * the single purpose of this line is to be pasted, so a command that is
     * subtly wrong is worse than no command at all. Adding a second
     * .replace() would have fixed today's input and left the shape — shell
     * quoting assembled by hand, differently wrong on PowerShell and bash.
     * A file has no quoting.
     */
    let sqlPath = null;
    try {
      sqlPath = join(mkdtempSync(join(tmpdir(), 'ht-ledger-')), `close-${short(sha)}.sql`);
      writeFileSync(sqlPath, `${terminalRow};\n`, 'utf8');
    } catch {
      sqlPath = null;
    }
    console.error(
      `\nLEDGER INCOMPLETE — THE DEPLOY ITSELF IS NOT IN DOUBT.\n` +
        `${target.name} version ${liveId ?? '?'} is live (see [live] above); what failed is ` +
        `recording it: ${error.message}\n` +
        `The ledger now holds a 'started' row for ${short(sha)} with no terminal row, which ` +
        `provenance checks read as an unfinished deploy. Close it with:\n\n` +
        (sqlPath === null
          ? `  (the statement could not be written to a temporary file either; it is the ` +
            `INSERT that recordDeploymentSql() builds for outcome='${provenance}')\n\n`
          : `  wrangler d1 execute ${DB} --remote --file ${sqlPath}\n\n`) +
        `Do NOT redeploy to fix this. The Worker is already the one you wanted.`,
    );
  }

  if (!activated) {
    console.error(
      provenance === 'unknown'
        ? `\nCOULD NOT VERIFY ${short(sha)} — ${tagShown}.\n` +
            `This is not a failure report. The version may well be live: check with\n` +
            `  wrangler deployments list --name ${target.name}\n` +
            `and look for a 100% version tagged ${sha}. Recorded as outcome=unknown.\n` +
            `${(shipped.log ?? '').slice(-800)}`
        : `\nDEPLOY DID NOT ACTIVATE ${short(sha)}. Live tag is ${tagShown}.\n` +
            `${(shipped.log ?? '').slice(-1200)}`,
    );
    process.exit(1);
  }

  if (digestNote !== 'digest-matched') {
    console.error(
      `\nWARNING: the uploaded bundle (${shipped.digest.slice(0, 12)}) is not byte-identical to the ` +
        `one the gates ran on (${built.digest.slice(0, 12)}). The build is not reproducible; the gates ` +
        `checked a different artifact than the one now live. Recorded, not hidden.`,
    );
  }

  console.log(
    `\nACTIVATED ${target.name} version ${liveId} from ${short(sha)} (${branch}).` +
      (ledgerWritten ? '' : ' LEDGER INCOMPLETE — see above.'),
  );
  if (!ledgerWritten) process.exit(3);
}

main().catch((error) => {
  console.error(`\nDEPLOY ABORTED: ${error.message}`);
  process.exit(1);
});
