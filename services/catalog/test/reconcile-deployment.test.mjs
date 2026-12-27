/*
 * THE RULE THAT STOPS A LEDGER BECOMING A STORY.
 *
 * A deploy writes `started` before it uploads and its outcome after. When the
 * process dies between them the `started` row stays open forever: row 49 sat
 * that way from 20 December 2026 until the watchdog learned to look on the
 * 27th, a week later.
 *
 * The temptation with an orphan is to write `activated` and move on, because
 * the site is plainly working now. That is fabricating deployment history —
 * the row would claim a version went live at a time nobody can show it did,
 * and not saying things like that is the ledger's entire value.
 *
 * So: admitting ignorance needs no evidence, and claiming success does.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { decide } from '../../../tools/scripts/reconcile-deployment.mjs';

const OPEN = { outcome: 'started', worker: 'web', git_sha: '83aa6e4f' };
const LIVE = ['a2f84988-c7ef-477b-9126-204f6a9bdf3e', '371cd778-6356-4ef0-b095-d42f1ee93a5f'];

test('A SUCCESS CANNOT BE CLAIMED WITHOUT A VERSION', () => {
  const verdict = decide({
    row: OPEN,
    alreadyClosed: false,
    outcome: 'activated',
    version: null,
    liveVersions: LIVE,
  });

  assert.equal(verdict.ok, false);
  assert.match(verdict.reason, /fabricating deployment history/);
});

test('A SUCCESS CANNOT BE CLAIMED WITH A VERSION CLOUDFLARE DOES NOT LIST', () => {
  const verdict = decide({
    row: OPEN,
    alreadyClosed: false,
    outcome: 'activated',
    version: '00000000-0000-0000-0000-000000000000',
    liveVersions: LIVE,
  });

  assert.equal(verdict.ok, false);
  assert.match(verdict.reason, /does not list/);
});

test('A SUCCESS IS RECORDED WHEN CLOUDFLARE STILL SHOWS THE VERSION', () => {
  const verdict = decide({
    row: OPEN,
    alreadyClosed: false,
    outcome: 'activated',
    version: LIVE[0],
    liveVersions: LIVE,
  });

  assert.equal(verdict.ok, true);
  assert.equal(verdict.version, LIVE[0]);
});

test('FAILURE AND IGNORANCE NEED NO EVIDENCE AT ALL', () => {
  /*
   * The asymmetry is the point. `unknown` is what row 49 would get if its
   * evidence were gone, and refusing to record THAT would leave the orphan
   * open forever — turning a rule against fabrication into a reason to keep
   * a known-bad row.
   */
  for (const outcome of ['failed', 'unknown']) {
    const verdict = decide({
      row: OPEN,
      alreadyClosed: false,
      outcome,
      version: null,
      liveVersions: [],
    });
    assert.equal(verdict.ok, true, `${outcome} must record without evidence`);
    assert.equal(verdict.version, null, 'and must not carry a version it does not have');
  }
});

test('A ROW THAT IS NOT OPEN IS LEFT ALONE', () => {
  const verdict = decide({
    row: { ...OPEN, outcome: 'activated' },
    alreadyClosed: false,
    outcome: 'failed',
    version: null,
    liveVersions: LIVE,
  });

  assert.equal(verdict.ok, false);
  assert.match(verdict.reason, /already 'activated'/);
});

test('A ROW A LATER ROW ALREADY CLOSED IS LEFT ALONE', () => {
  /*
   * Today's three watchdog deploys each wrote `started` then `unknown`, which
   * is honest and already closed. Reconciling them again would append a
   * second ending to a deploy that already has one.
   */
  const verdict = decide({
    row: OPEN,
    alreadyClosed: true,
    outcome: 'failed',
    version: null,
    liveVersions: LIVE,
  });

  assert.equal(verdict.ok, false);
  assert.match(verdict.reason, /already closed/);
});

test('AN OUTCOME THE LEDGER DOES NOT HAVE IS REFUSED', () => {
  const verdict = decide({
    row: OPEN,
    alreadyClosed: false,
    outcome: 'probably-fine',
    version: null,
    liveVersions: LIVE,
  });

  assert.equal(verdict.ok, false);
  assert.equal(verdict.code, 2);
});

test('A MISSING ROW IS NOT INVENTED', () => {
  const verdict = decide({
    row: undefined,
    alreadyClosed: false,
    outcome: 'failed',
    version: null,
    liveVersions: LIVE,
  });

  assert.equal(verdict.ok, false);
  assert.match(verdict.reason, /no such ledger row/);
});
