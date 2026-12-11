/*
 * DOES THE HANDLER ACTUALLY RUN? NOTHING ELSE ASKS.
 *
 * On 11 Dec 2026 the runner was deployed with a call to a function that did
 * not exist. `fetchCommissionReport` was exported from `src/index.ts` and not
 * from `src/worker.ts`, the runner imports from `dist/worker.js`, and ESBUILD
 * BUNDLES A MISSING NAMED EXPORT AS `undefined` RATHER THAN FAILING.
 *
 * So `tsc` passed — it checks the source, and the source was consistent.
 * `wrangler deploy --dry-run` passed and printed a bundle size. The deploy
 * passed. Every gate was green, and the Worker threw
 * "fetchCommissionReport is not a function" on its first scheduled run, from
 * a line placed before the sync cycle — so no cycle row was written, and the
 * missed window looked exactly like a cron that never fired. One ingestion
 * window was lost.
 *
 * Nothing in the pipeline looked at whether the handler RUNS. This does: it
 * imports the real bundle and invokes `scheduled()` against a stand-in
 * database. It is not a substitute for the unit tests; it is the one check
 * that catches a bundle that type-checks, builds, deploys, and then throws.
 *
 * It touches no network and no real database. The stand-in answers the
 * environment probe and records every statement, so a handler that tries to
 * reach anything real fails here rather than in production.
 *
 *   node tools/scripts/smoke-scheduled-worker.mjs <bundle.js> [--expect-queries]
 */
import { pathToFileURL } from 'node:url';

const [bundlePath, ...flags] = process.argv.slice(2);
if (bundlePath === undefined) {
  console.error('usage: smoke-scheduled-worker.mjs <bundle.js> [--expect-queries]');
  process.exit(2);
}

const fail = (message) => {
  console.error(`smoke-scheduled-worker: FAILED — ${message}`);
  process.exit(1);
};

/*
 * A D1 stand-in. It answers the one question every scheduled Worker here asks
 * first — which environment is this database? — and nothing else, because a
 * handler that gets further than that is already past the failure this
 * script exists to catch.
 */
const statements = [];
function standInDb() {
  const answer = (sql) =>
    /catalog_automation_config/.test(sql) ? { environment: 'production' } : null;
  return {
    prepare(sql) {
      statements.push(sql.replace(/\s+/g, ' ').trim());
      const stmt = {
        bind: () => stmt,
        first: async () => answer(sql),
        all: async () => ({ results: [] }),
        run: async () => ({ success: true, meta: { changes: 0 } }),
      };
      return stmt;
    },
    batch: async (list) => list.map(() => ({ success: true, meta: { changes: 0 } })),
    exec: async () => ({ count: 0 }),
  };
}

let worker;
try {
  ({ default: worker } = await import(pathToFileURL(bundlePath).href));
} catch (error) {
  fail(`the bundle does not even load: ${error.message}`);
}

if (typeof worker?.scheduled !== 'function') {
  fail('the bundle exports no `scheduled` handler');
}

/*
 * The handler logs through `console.log`, and those lines are the evidence.
 * Captured rather than printed so a passing run is quiet and a failing one
 * can show what the Worker managed to say before it died.
 */
const lines = [];
const realLog = console.log;
console.log = (...args) => lines.push(args.map(String).join(' '));

let thrown;
try {
  await worker.scheduled(
    { scheduledTime: Date.now(), cron: 'smoke' },
    { CATALOG: standInDb() },
    { waitUntil() {}, passThroughOnException() {} },
  );
} catch (error) {
  thrown = error;
} finally {
  console.log = realLog;
}

if (thrown !== undefined) {
  for (const line of lines) console.error(`  worker said: ${line}`);
  fail(`scheduled() threw: ${thrown.message}`);
}

/*
 * A handler that throws is the loud failure. A handler that returns having
 * done NOTHING is the quiet one — an `undefined` function call inside a
 * try/catch, a refusal on a condition the stand-in happens to satisfy — so
 * silence is not accepted as success either.
 */
if (lines.length === 0) {
  fail('scheduled() returned without logging anything, which no handler here does');
}

if (flags.includes('--expect-queries') && statements.length === 0) {
  fail('scheduled() never touched the database');
}

console.log(
  `smoke-scheduled-worker: OK — scheduled() ran, logged ${lines.length} line(s), ` +
    `prepared ${statements.length} statement(s). ` +
    '(A stand-in database, so this proves the handler runs, not that it is correct.)',
);
