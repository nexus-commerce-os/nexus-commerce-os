/*
 * THE DEPLOY BUILT AN ARTIFACT WITH NO OUTAGE PAGE IN IT.
 *
 * out/products.html is not a product listing. It is the page the Worker
 * serves when it cannot read D1, and its whole job is to say so without
 * claiming anything about the catalogue — INC-0015 is what happens when a
 * static file answers for a database it cannot see.
 *
 * apps/web/scripts/gate-catalog.mjs ships that page only when
 * PUBLISH_CATALOG=1. ci.yml set it; .github/workflows/deploy-web.yml did
 * not. So the workflow that actually deploys was the one workflow building
 * an artifact with the fallback withheld. Run 53060756474 built exactly
 * that: "gate-catalog: /products withheld from the artifact".
 *
 * It never shipped, and not because anything noticed. deploy-cf refused
 * that run for an unrelated reason — the deployment lock was unreachable —
 * and the missing fallback would have gone out on the next attempt.
 *
 * Nothing in the repository could have caught it, because every existing
 * check reads the artifact AFTER the build, and the build is where the
 * environment variable was missing. These tests read the workflows.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const WORKFLOWS = fileURLToPath(new URL('../../../.github/workflows/', import.meta.url));
const WEB = fileURLToPath(new URL('../', import.meta.url));

const read = (p) => readFileSync(p, 'utf8');

/**
 * A workflow's steps, as raw text blocks.
 *
 * Deliberately not a YAML parse: the repository has no YAML parser in
 * apps/web, and adding a dependency to assert one environment variable is a
 * worse trade than splitting on the step marker, which is stable here
 * because every workflow in this repository writes steps at one indent.
 */
function steps(source) {
  const lines = source.split('\n');
  const out = [];
  let current = null;
  for (const line of lines) {
    if (/^ {6}- (name|uses|run):/.test(line)) {
      if (current) out.push(current.join('\n'));
      current = [line];
    } else if (current) {
      current.push(line);
    }
  }
  if (current) out.push(current.join('\n'));
  return out;
}

const workflows = readdirSync(WORKFLOWS)
  .filter((f) => f.endsWith('.yml') || f.endsWith('.yaml'))
  .map((f) => ({ file: f, source: read(WORKFLOWS + f) }));

test('there are workflows to read at all', () => {
  assert.ok(
    workflows.length >= 2,
    `read ${workflows.length} workflow files from ${WORKFLOWS} — the other ` +
      'tests here pass vacuously if this directory is not found, which is ' +
      'the one way this file could stop catching the thing it exists for.',
  );
});

test('A STEP THAT PUBLISHES THE SITE SHIPS THE OUTAGE PAGE WITH IT', () => {
  const publishing = [];
  for (const { file, source } of workflows) {
    for (const step of steps(source)) {
      // Must INVOKE deploy:cf, not merely name it. ci.yml has a step that
      // reads the script out of package.json to check what it runs; that
      // step mentions deploy:cf and publishes nothing.
      if (/pnpm\s+(--filter\s+\S+\s+)?deploy:cf/.test(step)) publishing.push({ file, step });
    }
  }

  assert.ok(
    publishing.length >= 1,
    'no workflow step runs deploy:cf. Either the publish step was renamed ' +
      'out of reach of this test, or nothing deploys — both are worth ' +
      'failing on, because this test is the only thing asserting the ' +
      'artifact keeps its D1-outage fallback.',
  );

  for (const { file, step } of publishing) {
    assert.match(
      step,
      /PUBLISH_CATALOG:\s*'1'/,
      `${file}: the step that runs deploy:cf does not set PUBLISH_CATALOG=1, ` +
        'so gate-catalog.mjs withholds out/products.html and the artifact ' +
        'ships with no page to serve when D1 cannot be read. That is ' +
        'INC-0015 with the fallback removed. This is the defect run ' +
        '53060756474 built and did not ship only by luck.',
    );
  }
});

test('withholding the catalogue stays possible, but stays deliberate', () => {
  const gate = read(WEB + 'scripts/gate-catalog.mjs');
  assert.match(
    gate,
    /PUBLISH_CATALOG === '1'/,
    'gate-catalog.mjs no longer reads PUBLISH_CATALOG, so the workflow ' +
      'setting it proves nothing.',
  );

  const provenance = read(WEB + 'scripts/verify-deploy-provenance.mjs');
  assert.match(
    provenance,
    /ALLOW_CATALOG_WITHDRAWAL/,
    'verify-deploy-provenance.mjs no longer refuses an artifact missing ' +
      'out/products.html. The workflow env var is then the only thing ' +
      'standing between a typo and an outage with no outage page.',
  );
});

test('THE FALLBACK MAKES NO CLAIM ABOUT A CATALOGUE IT CANNOT SEE', () => {
  const page = read(WEB + 'src/app/products/page.tsx');

  assert.match(
    page,
    /index:\s*false/,
    'the D1-outage fallback is indexable. A search engine that crawls ' +
      'during an outage would index "the listing cannot be reached" as the ' +
      '/products page.',
  );

  assert.doesNotMatch(
    page,
    /PRODUCTS\.(map|length|slice|filter)/,
    'the fallback reads the static PRODUCTS array again. On 2026-12-28 that ' +
      'is precisely what served a two-product catalogue for hours while 219 ' +
      'products were live and merely unreadable. A count is a claim, and ' +
      'this file cannot see the catalogue it would be counting.',
  );

  assert.match(
    page,
    /can&rsquo;t be reached|cannot be reached|can't be reached/,
    'the fallback no longer tells the visitor that the listing could not be ' +
      'read. A page that omits that is a page claiming the catalogue looks ' +
      'like this.',
  );
});
