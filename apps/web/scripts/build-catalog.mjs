/*
 * Compiles services/catalog before the Worker bundles it.
 *
 * WHY THIS IS A DEPLOY STEP AND NOT A CONVENTION. `worker/catalog.ts` imports
 * `services/catalog/dist/worker.js` by relative path, and `dist/` is
 * gitignored. Without this, a clean checkout deploys a Worker whose catalogue
 * import resolves to whatever happened to be on that machine — or to nothing.
 *
 * WHY A RELATIVE IMPORT RATHER THAN A WORKSPACE DEPENDENCY. Adding
 * `@nexus/catalog` to apps/web would change pnpm-lock.yaml, and this
 * repository's install refuses to proceed without a TTY when the lockfile
 * moves. A deploy path that depends on a lockfile edit landing cleanly is a
 * deploy path that breaks at the worst moment. The relative import costs
 * nothing and this script makes it reproducible.
 *
 * WHY IT NO LONGER RUNS tsc ITSELF (INC-0014). It used to, and so did
 * services/catalog's own build and test scripts — four tasks writing one
 * dist/, which `turbo run test` is free to run in parallel. Now every caller
 * goes through the package's own compile script, which holds a lock while it
 * writes and skips the work when the output is already current. This file
 * keeps its job — the Worker does not bundle an uncompiled catalogue — and
 * gives up only the part that made it a second writer.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const catalog = resolve(here, '../../../services/catalog');
const compile = join(catalog, 'scripts', 'compile.mjs');

if (!existsSync(compile)) {
  console.error(`build-catalog: ${compile} is missing; refusing to guess how to build.`);
  process.exit(1);
}

const result = spawnSync(process.execPath, [compile], { stdio: 'inherit' });
if (result.status !== 0) {
  console.error('build-catalog: the catalogue did not compile; refusing to deploy.');
  process.exit(result.status ?? 1);
}

/*
 * Checked here as well as inside compile.mjs. This script's contract is that
 * the Worker has something to bundle, and a contract worth stating is worth
 * verifying at the boundary that states it.
 */
if (!existsSync(join(catalog, 'dist', 'worker.js'))) {
  console.error('build-catalog: compile reported success but dist/worker.js is absent.');
  process.exit(1);
}

console.log('build-catalog: services/catalog compiled.');
