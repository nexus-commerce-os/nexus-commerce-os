#!/usr/bin/env node
/*
 * STAGE 2 OF THE IDENTITY REGISTRY, AS AN OPERATION.
 *
 * Stage 1 put three empty things in production and changed nothing. Stage 2
 * fills them. This script is how a human sees what that would do before it is
 * done, and the default mode WRITES NOTHING.
 *
 *   node tools/scripts/identity-stage2.mjs plan    read production, print the plan
 *
 * There is deliberately no `apply` subcommand. Writing to production is a
 * separately authorised step, gated on recovery acceptance, and it is not
 * something a flag on a reporting tool should be able to do by accident.
 *
 * WHAT `plan` COSTS. It reads every product, every matched offer, the live
 * publication window and both registry tables: about 1,200 rows against a
 * 5,000,000 daily allowance. It is a read, it is safe to run repeatedly, and
 * it spends nothing else.
 *
 * WHERE THE APPLY IS VALIDATED, since it is not validated here. `services/
 * catalog/test/identity-stage2.test.mjs` builds its database by importing a
 * real feed through the real guard and publishing it through the real
 * publisher -- including the GTIN change that creates a second product -- then
 * runs the real apply and re-reads the result. A rehearsal against a COPY of
 * production would add the things a synthetic catalogue cannot contain, and it
 * needs that copy to exist first (`wrangler d1 export`); it is the step before
 * the production apply, not part of this tool.
 *
 * It never reads, prints or asks for a credential. wrangler uses its own
 * session.
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const DB = 'honesttotal-catalog-prod';
const DECISIONS = fileURLToPath(
  new URL('../../services/catalog/data/identity-decisions-2026-12-30.json', import.meta.url),
);

const args = process.argv.slice(2);
const mode = args[0] ?? 'plan';

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function wrangler(argv) {
  const run = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', ...argv], {
    encoding: 'utf8',
    maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, WRANGLER_HIDE_BANNER: 'true' },
  });
  if (run.status !== 0) fail(run.stderr || run.stdout || 'wrangler failed');
  const text = run.stdout ?? '';
  const at = text.indexOf('[');
  if (at === -1) fail(`no JSON in wrangler output:\n${text}`);
  return JSON.parse(text.slice(at));
}

/** Reads production through one statement and reports what it cost. */
function remoteQuery(sql) {
  const answer = wrangler(['d1', 'execute', DB, '--remote', '--json', '--command', sql]);
  const first = Array.isArray(answer) ? answer[0] : answer;
  if (first?.success !== true) fail(`query failed: ${JSON.stringify(first).slice(0, 400)}`);
  return { rows: first.results ?? [], rowsRead: Number(first.meta?.rows_read ?? 0) };
}

const decisions = JSON.parse(readFileSync(DECISIONS, 'utf8'));
const approvedMerges = decisions.decisions
  .filter((d) => d.merge === true)
  .map((d) => ({
    sku: d.sku,
    survivor: d.survivor,
    retiring: d.retiring,
    reviewedBy: decisions.approvedBy,
    reviewedAt: decisions.approvedAt,
    evidence: d.evidence,
  }));
const withheld = decisions.decisions.filter((d) => d.merge !== true);

function printPlan(plan, { rowsRead = null } = {}) {
  console.log(`identity stage 2 — plan at ${plan.now}`);
  console.log(`  identities to mint      ${plan.mint.length}`);
  console.log(`  alias rows to write     ${plan.aliases.length}`);
  const confirmed = plan.aliases.filter((a) => a.reviewState === 'confirmed').length;
  console.log(
    `    of which confirmed    ${confirmed}   (each from an approved dossier; the rest are quarantined)`,
  );
  console.log(`  merges                  ${plan.merges.length} of ${approvedMerges.length} approved`);
  console.log(`  slugs that would move   ${plan.slugChanges.length}   (must be 0)`);
  if (rowsRead !== null) console.log(`  rows read to produce it ${rowsRead.toLocaleString()}`);

  if (plan.merges.length > 0) {
    console.log('\n  merging:');
    for (const m of plan.merges) console.log(`    ${m.sku}  ${m.retiring} -> ${m.survivor}`);
  }
  if (plan.refusals.length > 0) {
    console.log('\n  REFUSED:');
    for (const r of plan.refusals) console.log(`    ${r.subject}\n      ${r.reason}: ${r.detail}`);
  }
  if (withheld.length > 0) {
    console.log('\n  not merged, by decision:');
    for (const d of withheld) console.log(`    ${d.sku}  (class ${d.class}) — ${d.publicImpact}`);
  }
  if (plan.slugChanges.length > 0) {
    console.log('\n  URLS THAT WOULD MOVE — this plan must not be applied:');
    for (const s of plan.slugChanges.slice(0, 10)) {
      console.log(`    ${s.productId}\n      ${s.from}\n   -> ${s.to}`);
    }
  }
}

/* The package is TypeScript; the tests and this script both use the build. */
const { applyIdentityStage2, planIdentityStage2 } = await import(
  new URL('../../services/catalog/dist/index.js', import.meta.url)
).catch(() =>
  fail('services/catalog is not built. Run `npm run build` in services/catalog first.'),
);

if (mode === 'plan') {
  /*
   * Read production into memory and plan against that, rather than handing
   * the planner a live D1 binding. The planner only reads, so either would be
   * safe -- but this way the exact rows the plan was computed from can be
   * printed, and a plan whose inputs cannot be shown is not reviewable.
   */
  const now = new Date().toISOString();
  let rowsRead = 0;
  const table = (sql) => {
    const { rows, rowsRead: cost } = remoteQuery(sql);
    rowsRead += cost;
    return rows;
  };
  const products = table(
    'SELECT id, slug, title, gtin, mpn, brand_normalised, identity_id FROM catalog_product ORDER BY id',
  );
  const offers = table(
    `SELECT po.product_id AS product_id, o.merchant_id AS merchant_id,
            o.merchant_offer_id AS merchant_offer_id, o.gtin AS gtin
       FROM catalog_product_offer po JOIN catalog_merchant_offer o ON o.id = po.offer_id
      ORDER BY po.product_id, o.merchant_id, o.merchant_offer_id`,
  );
  const published = table(
    'SELECT product_id, slug FROM catalog_published_product WHERE last_generation IS NULL',
  );
  const identities = table(
    'SELECT identity_id, retired_at, merged_into FROM catalog_product_identity',
  );
  const aliases = table(
    `SELECT identity_id, kind, scope, value FROM catalog_identity_alias WHERE review_state = 'confirmed'`,
  );

  /* A tiny read-only stand-in, so the real planner runs unmodified over rows
   * that came from production. It answers by matching the statement it is
   * given, and refuses anything it was not expecting rather than returning an
   * empty list, which would silently produce a plan built on nothing. */
  const canned = [
    [/FROM catalog_product\b[\s\S]*ORDER BY id/, products],
    [/catalog_product_offer/, offers],
    [/catalog_published_product/, published],
    [/FROM catalog_product_identity/, identities],
    [/catalog_identity_alias/, aliases],
  ];
  const snapshot = {
    prepare(sql) {
      const hit = canned.find(([pattern]) => pattern.test(sql));
      if (hit === undefined) fail(`the planner asked something this snapshot cannot answer:\n${sql}`);
      return {
        bind() {
          return {
            async all() {
              return { results: hit[1] };
            },
            async run() {
              fail('the planner attempted a write; planning must be read-only');
            },
          };
        },
      };
    },
  };

  const plan = await planIdentityStage2(snapshot, { now, merges: approvedMerges });
  printPlan(plan, { rowsRead });
  console.log(
    `\nnothing was written. Applying is a separate, separately authorised step.\n` +
      `decisions: ${decisions.dossier}, approved ${decisions.approvedAt} by ${decisions.approvedBy}`,
  );
  process.exit(plan.slugChanges.length === 0 ? 0 : 1);
}

fail(`unknown mode ${JSON.stringify(mode)}. Use: plan`);
