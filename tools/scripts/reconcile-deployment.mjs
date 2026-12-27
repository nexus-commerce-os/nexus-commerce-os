#!/usr/bin/env node
/*
 * RECONCILE A DEPLOYMENT THE LEDGER NEVER HEARD THE END OF.
 *
 * A deploy writes two rows: `started` before it uploads, and its outcome
 * after. If the process dies between them — a dropped connection, a killed
 * terminal, a machine that slept — the `started` row stays open forever and
 * nothing closes it. Row 49 sat that way from 20 December until the watchdog
 * learned to look on 27 December.
 *
 * WHY THIS IS A COMMAND AND NOT A ONE-OFF `UPDATE`.
 *
 * The temptation with an orphan row is to write `activated` and move on,
 * because the site is plainly working now. That is fabricating deployment
 * history: the row would then claim a version was activated at a time nobody
 * can show it was, and the ledger's whole value is that it does not say
 * things like that.
 *
 * So this refuses to record `activated` unless a worker version is supplied
 * AND that version is present in Cloudflare's own list for the Worker. Every
 * other outcome — `failed`, `unknown` — records freely, because admitting
 * ignorance needs no evidence and claiming success does.
 *
 * It APPENDS, like a deploy does. The `started` row is left exactly as it
 * was: what happened is that a later row now says how it ended, which is the
 * same shape the watchdog's own query looks for.
 */
import { execFileSync } from 'node:child_process';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { recordDeploymentSql } from './lib/deploy-ledger.mjs';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const DB = 'honesttotal-catalog-prod';

function flag(name) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? null : (process.argv[i + 1] ?? null);
}

function wranglerEntry() {
  return resolve(
    flag('wrangler') ?? join(REPO_ROOT, 'apps', 'web', 'node_modules', 'wrangler', 'bin', 'wrangler.js'),
  );
}

/* The same shape d1-migration-ledger.mjs uses: no shell, and retries that
 * never turn an API refusal into "nothing found". */
function query(sql) {
  const entry = wranglerEntry();
  const cwd = resolve(flag('cwd') ?? join(REPO_ROOT, 'apps', 'web'));
  let last = null;
  for (let attempt = 1; attempt <= 5; attempt += 1) {
    let raw = '';
    try {
      raw = execFileSync(
        process.execPath,
        [entry, 'd1', 'execute', DB, '--remote', '--json', `--command=${sql}`],
        { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] },
      );
    } catch (error) {
      raw = String(error.stdout ?? '');
    }
    const start = raw.indexOf('[');
    if (start !== -1) {
      try {
        const parsed = JSON.parse(raw.slice(start));
        if (Array.isArray(parsed) && parsed[0]?.success !== false) return parsed[0]?.results ?? [];
        last = new Error(JSON.stringify(parsed[0]?.error ?? parsed[0]));
        /* An API that understood and refused is not retried. */
        if (!String(last.message).includes('fetch failed')) throw last;
      } catch (error) {
        last = error;
      }
    } else {
      last = new Error(raw.slice(-400) || 'no output at all');
    }
    execFileSync(process.execPath, ['-e', `setTimeout(() => {}, ${attempt * 3000})`]);
  }
  throw last ?? new Error('the database could not be reached');
}

function liveVersions(worker) {
  const out = execFileSync(
    process.execPath,
    [wranglerEntry(), 'versions', 'list', '--name', worker],
    {
      cwd: resolve(flag('cwd') ?? join(REPO_ROOT, 'apps', 'web')),
      encoding: 'utf8',
      maxBuffer: 32 * 1024 * 1024,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
    },
  );
  return [...out.matchAll(/Version ID:\s+([0-9a-f-]{36})/g)].map((m) => m[1]);
}

/**
 * THE WHOLE JUDGEMENT, separated from everything that touches production so
 * it can be exercised without a database.
 *
 * Returns either a refusal with a reason, or the outcome to append. It is
 * given facts — the row, whether a later row already closed it, and the
 * versions Cloudflare lists — and never fetches any of them itself.
 */
export function decide({ row, alreadyClosed, outcome, version, liveVersions }) {
  if (row === undefined || row === null) {
    return { ok: false, code: 1, reason: 'there is no such ledger row' };
  }
  if (row.outcome !== 'started') {
    return {
      ok: false,
      code: 1,
      reason: `row is already '${row.outcome}'. Only a 'started' row is open.`,
    };
  }
  if (alreadyClosed) {
    return { ok: false, code: 1, reason: 'row is already closed by a later row. Nothing to do.' };
  }
  if (!['failed', 'unknown', 'activated'].includes(outcome)) {
    return { ok: false, code: 2, reason: `${outcome} is not an outcome this records` };
  }
  if (outcome !== 'activated') {
    /* Admitting ignorance needs no evidence. Claiming success does. */
    return { ok: true, outcome, version: null };
  }
  if (version === null || version === undefined || version === '') {
    return {
      ok: false,
      code: 2,
      reason:
        '`activated` needs a version. Recording a success nobody can point at is ' +
        'fabricating deployment history, which is the one thing this ledger exists to ' +
        'prevent. If the evidence is gone, the honest outcome is `unknown`.',
    };
  }
  if (!liveVersions.includes(version)) {
    return {
      ok: false,
      code: 1,
      reason:
        'Cloudflare does not list that version. Either the id is wrong or the retained ' +
        'history no longer reaches back that far. Record `unknown` and say so.',
    };
  }
  return { ok: true, outcome, version };
}

/* Running as a script is what reaches the database; importing it does not. */
const INVOKED_DIRECTLY = process.argv[1] !== undefined && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop());
if (!INVOKED_DIRECTLY) {
  /* imported for its judgement alone */
} else {
  await main();
}

async function main() {
const id = Number(flag('id'));
const outcome = flag('outcome');
const detail = flag('detail');
const version = flag('version');

if (!Number.isInteger(id) || id <= 0 || outcome === null || detail === null) {
  console.error(
    'usage: reconcile-deployment.mjs --id <ledger id> --outcome <failed|unknown|activated>\n' +
      '                               --detail "<what the evidence actually shows>"\n' +
      '                               [--version <worker version, required for activated>]\n\n' +
      'Appends an outcome row for a `started` row nobody ever closed.\n' +
      '`activated` is refused unless --version names a version Cloudflare still lists.',
  );
  process.exit(2);
}

const rows = query(
  `SELECT id, worker, git_sha, shipping_branch, artifact_digest, rollback_target, holder, outcome
     FROM catalog_deployment WHERE id = ${id}`,
);
const row = rows[0];
if (row === undefined) {
  console.error(`reconcile-deployment: there is no ledger row ${id}`);
  process.exit(1);
}
if (row.outcome !== 'started') {
  console.error(
    `reconcile-deployment: row ${id} is already '${row.outcome}'. Only a 'started' row is open.`,
  );
  process.exit(1);
}

const closed = query(
  `SELECT COUNT(*) AS n FROM catalog_deployment
    WHERE worker = '${row.worker}' AND git_sha = '${row.git_sha}'
      AND outcome <> 'started' AND id > ${id}`,
);
if (Number(closed[0]?.n ?? 0) > 0) {
  console.error(`reconcile-deployment: row ${id} is already closed by a later row. Nothing to do.`);
  process.exit(1);
}

if (outcome === 'activated') {
  if (version === null) {
    console.error(
      'reconcile-deployment: `activated` needs --version. Recording a success nobody can\n' +
        'point at is fabricating deployment history, which is the one thing this ledger\n' +
        'exists to prevent. If the evidence is gone, the honest outcome is `unknown`.',
    );
    process.exit(2);
  }
  const live = liveVersions(row.worker === 'web' ? 'honesttotal' : `honesttotal-${row.worker}`);
  if (!live.includes(version)) {
    console.error(
      `reconcile-deployment: Cloudflare does not list ${version} for ${row.worker}.\n` +
        'Either the version id is wrong or the retained history no longer reaches back\n' +
        'that far. Record `unknown` and say so in the detail.',
    );
    process.exit(1);
  }
  console.log(`reconcile-deployment: Cloudflare lists ${version} — the claim is supported`);
}

const sql = recordDeploymentSql({
  worker: row.worker,
  gitSha: row.git_sha,
  branch: row.shipping_branch,
  artifactDigest: row.artifact_digest,
  workerVersion: outcome === 'activated' ? version : null,
  rollbackTarget: row.rollback_target,
  holder: row.holder,
  recordedAt: new Date().toISOString(),
  outcome,
  detail,
});
query(sql);
console.log(`reconcile-deployment: row ${id} (${row.worker} ${String(row.git_sha).slice(0, 8)}) closed as ${outcome}`);
}
