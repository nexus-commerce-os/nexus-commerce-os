/*
 * THE BARREL IS FOR CONSUMERS, NOT FOR THE PACKAGE ITSELF.
 *
 * `src/index.ts` re-exports every module. A module inside the package that
 * imports FROM it therefore closes a require cycle: index loads the module,
 * the module loads index, and whichever is still mid-flight hands back a
 * half-filled exports object. Which half depends on timing.
 *
 * That is why this was invisible for months and then failed exactly once.
 * On 27 December 2026 fourteen of sixteen automation tests failed in CI
 * with `Right-hand side of 'instanceof' is not an object` —
 * `DuplicateApplyError` undefined at the moment a catch block reached for
 * it — passed locally, and passed again on a re-run of the SAME commit.
 *
 * A flaky test was the lucky outcome. `importFeedArchive` also runs in the
 * production Worker, where that undefined turns a handled duplicate import
 * into an unhandled TypeError.
 *
 * This reads the COMPILED output, not the source, because `import type` is
 * erased and never creates a cycle — only a real `require` does. Checking
 * the source would fail honest type imports and miss nothing real.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

const DIST = join(fileURLToPath(new URL('../dist', import.meta.url)));

function everyJsFile(dir, found = []) {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) everyJsFile(full, found);
    else if (entry.endsWith('.js')) found.push(full);
  }
  return found;
}

test('NO MODULE INSIDE THE PACKAGE REQUIRES THE BARREL AT RUNTIME', () => {
  const offenders = [];

  for (const file of everyJsFile(DIST)) {
    /* The barrel is allowed to be the barrel. */
    if (file.endsWith(`${join('dist', 'index.js')}`)) continue;

    const source = readFileSync(file, 'utf8');
    if (/require\((["'])\.{1,2}\/(\.\.\/)*index\1\)/.test(source)) {
      offenders.push(
        file
          .slice(DIST.length + 1)
          .split('\\')
          .join('/'),
      );
    }
  }

  assert.deepEqual(
    offenders,
    [],
    `these import from the package barrel and so close a require cycle: ${offenders.join(', ')}.\n` +
      'Import from the file that declares the thing instead.',
  );
});
