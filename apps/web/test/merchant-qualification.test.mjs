/*
 * THE MERCHANT MATRIX, CHECKED BY A MACHINE RATHER THAN BY WHOEVER EDITED IT.
 *
 * docs/commerce/merchant-qualification.json decides which merchant gets applied
 * to next, and the whole value of it is the rules it refuses to bend. A JSON
 * file enforces nothing on its own: someone adds a commission field, or marks a
 * candidate `live` with an unknown gate, and the document still parses.
 *
 * So these are the rules, as assertions:
 *
 *   · commission appears NOWHERE, at any depth. This site does not rank
 *     products by commission and must not pick merchants by it. The cheapest
 *     way to guarantee that is for the number to be absent, so there is
 *     nothing to be tempted by and nothing to sort on.
 *   · no merchant is `live` while a BLOCKING gate is failing or unknown.
 *   · every verdict carries an evidence grade from the declared vocabulary,
 *     so "unknown" cannot drift into "probably fine".
 *   · nothing in the application queue is marked submitted.
 *   · every ineligible merchant says why, so the same candidate is not
 *     rediscovered and reconsidered every few weeks.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const repoRoot = join(fileURLToPath(new URL('.', import.meta.url)), '..', '..', '..');
const matrix = JSON.parse(
  readFileSync(join(repoRoot, 'docs', 'commerce', 'merchant-qualification.json'), 'utf8'),
);

const GRADES = Object.keys(matrix.evidence_grades);
const VERDICTS = ['pass', 'fail', 'unknown', 'n/a'];
const blockingGates = new Set(matrix.gates.filter((g) => g.blocking).map((g) => g.id));

/** Every string key anywhere in the document, at any depth. */
function* keys(node) {
  if (Array.isArray(node)) {
    for (const item of node) yield* keys(item);
  } else if (node !== null && typeof node === 'object') {
    for (const [key, value] of Object.entries(node)) {
      yield key;
      yield* keys(value);
    }
  }
}

test('commission appears nowhere in the schema, at any depth', () => {
  /*
   * NOT "commission is ignored" — absent. A field that exists is a field that
   * gets read, and `ranking_rule.commission_considered: false` is a promise
   * that only this test can keep.
   */
  const offenders = [...keys(matrix)].filter((k) => /commission|payout|epc|revshare/i.test(k));
  assert.deepEqual(
    offenders.filter((k) => k !== 'commission_considered' && k !== 'why_no_commission'),
    [],
    `commercial-incentive fields found: ${offenders.join(', ')}`,
  );
  assert.equal(matrix.ranking_rule.commission_considered, false);
  assert.ok(
    !matrix.ranking_rule.order.includes('commission'),
    'commission entered the ranking order',
  );
});

test('every verdict is a known verdict carrying a known evidence grade', () => {
  let checked = 0;
  for (const merchant of matrix.merchants) {
    for (const [gate, result] of Object.entries(merchant.gates)) {
      assert.ok(
        matrix.gates.some((g) => g.id === gate),
        `${merchant.id} cites a gate that does not exist: ${gate}`,
      );
      assert.ok(VERDICTS.includes(result.verdict), `${merchant.id}.${gate}: ${result.verdict}`);
      assert.ok(GRADES.includes(result.grade), `${merchant.id}.${gate} grade: ${result.grade}`);
      checked += 1;
    }
  }
  /* The precondition: an empty matrix would satisfy every loop above. */
  assert.ok(
    checked >= 20,
    `only ${checked} verdicts present — the matrix is too thin to mean anything`,
  );
});

test('no merchant is live while a blocking gate is failing or unknown', () => {
  const live = matrix.merchants.filter((m) => m.status === 'live');
  assert.ok(live.length >= 1, 'no live merchant at all — the fixture has drifted');
  for (const merchant of live) {
    for (const gateId of blockingGates) {
      const result = merchant.gates[gateId];
      assert.ok(result, `${merchant.id} is live without answering the blocking gate ${gateId}`);
      assert.ok(
        result.verdict === 'pass' || result.verdict === 'n/a',
        `${merchant.id} is live with blocking gate ${gateId} = ${result.verdict}`,
      );
    }
  }
});

test('a REPORTED overlap is never recorded as a pass', () => {
  /*
   * The distinction the brief insists on: a third-party listing is a potential
   * match, not a verified GTIN match. Only our own join can grade overlap
   * MEASURED, so anything softer may not read `pass`.
   */
  for (const merchant of matrix.merchants) {
    const overlap = merchant.gates.overlap;
    if (overlap === undefined) continue;
    if (overlap.verdict === 'pass') {
      assert.equal(
        overlap.grade,
        'MEASURED',
        `${merchant.id} claims overlap on ${overlap.grade} evidence`,
      );
    }
  }
});

test('nothing in the application queue is submitted, and each names what it waits on', () => {
  for (const entry of matrix.application_queue) {
    assert.equal(entry.submitted, false, `${entry.merchant} is marked submitted`);
    assert.ok(entry.requires, `${entry.merchant} does not say what it is waiting on`);
    const merchant = matrix.merchants.find((m) => m.id === entry.merchant);
    assert.ok(merchant, `${entry.merchant} is queued but not in the matrix`);
    assert.equal(
      merchant.status,
      'candidate',
      `${entry.merchant} is queued while status=${merchant.status}`,
    );
  }
  assert.ok(matrix.application_policy.length > 0);
});

test('every ineligible merchant says why, and keeps saying why', () => {
  const ineligible = matrix.merchants.filter((m) => m.status === 'ineligible');
  assert.ok(ineligible.length >= 1);
  for (const merchant of ineligible) {
    assert.ok(
      merchant.ineligible_reason && merchant.ineligible_reason.length > 20,
      `${merchant.id} is ineligible with no stated reason`,
    );
    assert.ok(
      !matrix.application_queue.some((e) => e.merchant === merchant.id),
      `${merchant.id} is ineligible and queued for application`,
    );
  }
});

test('the live-generation scoping warning is present and the counts are internally consistent', () => {
  /*
   * The counts in this file reproduce ONLY against the live generation. Across
   * every offer ever ingested, two of them read differently — which is how a
   * figure gets quoted, fails to reproduce, and costs an afternoon.
   */
  assert.ok(/live generation/i.test(matrix.our_side.scoping_warning));
  assert.ok(matrix.live_generation > 0);
  const families = matrix.our_side.families;
  assert.ok(families.length >= 5);
  const matched = families.reduce((n, f) => n + f.live_records, 0);
  assert.ok(
    matched <= matrix.our_side.live_products,
    `families claim ${matched} records out of ${matrix.our_side.live_products} live products`,
  );
  const anchor = matrix.our_side.anchor_record;
  assert.equal(anchor.grade, 'MEASURED');
  assert.match(anchor.gtin, /^\d{12,14}$/, 'the anchor GTIN is not a GTIN');
  assert.ok(anchor.merchant_offer_id.length > 0);
});
