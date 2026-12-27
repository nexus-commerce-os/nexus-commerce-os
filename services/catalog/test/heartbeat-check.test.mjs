/*
 * THE HEARTBEAT CHECK — the only external monitor this pipeline has.
 *
 * These tests exist because on 27 December 2026 that monitor was silently
 * dead. The check was a single-quoted shell argument to `node -e`, a comment
 * in it gained the words "the merchant's feed", and the apostrophe ended the
 * string. Node got a truncated script and said `SyntaxError: Invalid or
 * unexpected token`. Every gate was green: prettier does not format a string
 * inside YAML, the linter does not parse it, CodeQL does not extract it.
 *
 * The local check that was meant to catch it extracted the script to a file
 * and ran THAT — the one method that cannot reproduce a shell-quoting bug.
 * So these run the real file the real workflow runs, by path, as a process.
 *
 * `--check` is first on purpose. It is the assertion that would have failed.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const SCRIPT = join(REPO_ROOT, 'tools', 'scripts', 'heartbeat-check.mjs');
const WORKFLOWS = join(REPO_ROOT, '.github', 'workflows');

const LIMITS = {
  MAX_CHECK_AGE_HOURS: '15',
  MAX_DATA_AGE_HOURS: '72',
  MAX_WATCHDOG_AGE_HOURS: '3',
};

/** Hours ago as an ISO stamp, so fixtures do not rot. */
function hoursAgo(h) {
  return new Date(Date.now() - h * 3600000).toISOString();
}

/** Runs the real script as the workflow does. Returns { code, out }. */
function runCheck(summary, limits = {}) {
  try {
    const out = execFileSync(process.execPath, [SCRIPT], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ...LIMITS,
        ...limits,
        BODY: typeof summary === 'string' ? summary : JSON.stringify(summary),
      },
    });
    return { code: 0, out };
  } catch (error) {
    return {
      code: error.status ?? 1,
      out: `${String(error.stdout ?? '')}${String(error.stderr ?? '')}`,
    };
  }
}

function healthy(overrides = {}) {
  return {
    generation: 46,
    products: 217,
    categories: 25,
    brands: 1,
    newestVerifiedAt: hoursAgo(18),
    catalogueCheckedAt: hoursAgo(6),
    watchdogCheckedAt: hoursAgo(0.5),
    watchdogOutcome: 'checked',
    openAlerts: 0,
    openCriticalAlerts: 0,
    incidentsLastDay: 0,
    ...overrides,
  };
}

test('THE SCRIPT PARSES — the assertion that would have caught the dead monitor', () => {
  /*
   * `node --check` on the real path. While the check was an inline argument
   * there was no path to run this against, which is the whole reason it was
   * possible to ship a monitor that could not start.
   */
  execFileSync(process.execPath, ['--check', SCRIPT], { stdio: 'ignore' });
});

test('NO WORKFLOW EMBEDS A SCRIPT IN A QUOTED SHELL ARGUMENT', () => {
  /*
   * The defect class, not the defect. Any `node -e '...'` or `python -c
   * '...'` in a workflow is a program that no formatter formats and no parser
   * parses, and a single apostrophe anywhere inside it is a silent
   * truncation. There is a file for that.
   */
  const offenders = [];
  for (const name of readdirSync(WORKFLOWS)) {
    if (!/\.ya?ml$/.test(name)) continue;
    const text = readFileSync(join(WORKFLOWS, name), 'utf8');
    for (const match of text.matchAll(/\b(node|python3?|ruby|perl)\b[^\n]*\s-(e|c)\s+'/g)) {
      offenders.push(`${name}: ${match[0].trim()}`);
    }
  }
  assert.deepEqual(offenders, [], 'put the script in a file and run it by path');
});

test('a healthy production summary passes', () => {
  const r = runCheck(healthy());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /automation heartbeat: healthy/);
});

test('AN OPEN CRITICAL ALERT FAILS, and the detail is not published', () => {
  const r = runCheck(healthy({ openAlerts: 2, openCriticalAlerts: 1 }));
  assert.equal(r.code, 1);
  assert.match(r.out, /1 CRITICAL fault\(s\) are open/);
  assert.match(r.out, /PRODUCTION AUTOMATION IS NOT HEALTHY/);
});

test('A DEAD RUNNER AND A DEAD WATCHDOG ARE BOTH REPORTED, not just the first', () => {
  /*
   * Simultaneous failure of the two scheduled Workers. Reporting only one of
   * them would send someone to fix half an outage.
   */
  const r = runCheck(healthy({ catalogueCheckedAt: hoursAgo(20), watchdogCheckedAt: hoursAgo(9) }));
  assert.equal(r.code, 1);
  assert.match(r.out, /catalogue/i);
  assert.match(r.out, /watchdog/i);
});

test('THE 24 DECEMBER FALSE ALARM IS NOW HEALTHY — a quiet feed is not an outage', () => {
  /*
   * THE REGRESSION TEST FOR INC-0016. On 24-25 December both cycles found the
   * merchant's feed unchanged, which is correct behaviour, and the old
   * single-clock check failed because `newestVerifiedAt` had not moved for 36
   * hours. The pipeline had run four times without a fault.
   */
  const r = runCheck(healthy({ newestVerifiedAt: hoursAgo(36), catalogueCheckedAt: hoursAgo(6) }));
  assert.equal(r.code, 0, r.out);
});

test('A GENUINELY STOPPED PIPELINE STILL FAILS, or the fix above would be a mute button', () => {
  const r = runCheck(healthy({ catalogueCheckedAt: hoursAgo(30) }));
  assert.equal(r.code, 1);
});

test('A FEED SILENT BEYOND THREE DAYS IS REPORTED, and says nothing is necessarily broken', () => {
  const r = runCheck(healthy({ newestVerifiedAt: hoursAgo(80) }));
  assert.equal(r.code, 1);
  assert.match(
    r.out,
    /merchant|feed/i,
    'the message has to point at the merchant, not at our pipeline',
  );
});

test('MISSING ALERT COUNTS MEAN AN OLDER WORKER IS LIVE', () => {
  const summary = healthy();
  delete summary.openCriticalAlerts;
  delete summary.openAlerts;
  const r = runCheck(summary);
  assert.equal(r.code, 1);
  assert.match(r.out, /predates 27 December|rolled back/);
});

test('A 200 THAT IS NOT JSON IS ITS OWN FAILURE', () => {
  const r = runCheck('<!doctype html><title>Cloudflare</title>');
  assert.equal(r.code, 1);
  assert.match(r.out, /did not return JSON/);
});

test('A SUMMARY WITH NO PRODUCT COUNT FAILS, because that is not an empty catalogue', () => {
  const summary = healthy();
  delete summary.products;
  const r = runCheck(summary);
  assert.equal(r.code, 1);
  assert.match(r.out, /no product count/);
});

test('THE WORKFLOW RUNS THE FILE THESE TESTS RUN', () => {
  /*
   * A test that passes against a script the workflow does not invoke is
   * theatre. This asserts the path appears in the workflow exactly as it is
   * on disk.
   */
  const text = readFileSync(join(WORKFLOWS, 'automation-heartbeat.yml'), 'utf8');
  assert.match(text, /node tools\/scripts\/heartbeat-check\.mjs/);
});
