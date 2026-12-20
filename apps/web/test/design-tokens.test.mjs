/*
 * ONE DESIGN SYSTEM, TWO RENDERERS, NO DRIFT.
 *
 * Most of this site is Next pages that import packages/ui/styles.css. The
 * catalogue — /products, every product page, every category page, and now
 * /categories and /price-drops — is rendered by the Worker as HTML strings,
 * which cannot import a stylesheet. For most of this site's life that meant
 * the catalogue had its own look: a blue #0b5cad accent against the brand
 * emerald, flat borders where everything else has layered elevation, ad-hoc
 * pixel sizes against a whole-pixel scale. A visitor moving from the home
 * page to the catalogue crossed a visible seam, and the pages that most
 * needed to look trustworthy were the ones that looked cheapest.
 *
 * The Worker's tokens are now copies of the shared ones, inline because a
 * render-blocking stylesheet on the LCP path is a worse trade than
 * duplication. Duplication is the real risk, and this is the guard: both
 * files are parsed and every shared token must hold the same value in both.
 *
 * This test can exist because both files are on this branch. The deploy-script
 * drift recorded as INC-0007 and INC-0008 could not be guarded this way — a
 * test cannot read a file that exists only on another branch — which is
 * exactly why that drift kept happening and this kind should not.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const workerSource = readFileSync(
  fileURLToPath(new URL('../worker/catalog.ts', import.meta.url)),
  'utf8',
);
const sharedCss = readFileSync(
  fileURLToPath(new URL('../../../packages/ui/styles.css', import.meta.url)),
  'utf8',
);

/*
 * THE SAME VALUE, WRITTEN TWO WAYS, IS NOT DRIFT.
 *
 * The first version compared the declarations as text and reported eleven
 * "drifts", every one of them cosmetic: `#fff` against `#ffffff`, `.18s`
 * against `0.18s`, `rgba(17,26,22,.05)` against `rgba(17, 26, 22, 0.05)`.
 * The shared stylesheet is Prettier-formatted CSS; the Worker's copy is a
 * minified template literal on the LCP path. They will never agree on
 * whitespace, and a test that fails on whitespace is a test that gets
 * silenced.
 *
 * Each rule below is VALUE-PRESERVING and nothing more:
 *   - whitespace after commas and between tokens does not change a value
 *   - `#abc` and `#aabbcc` are the same colour by the CSS spec
 *   - `.5` and `0.5` are the same number
 *
 * Nothing here normalises units, rounds numbers, or reorders a shadow stack,
 * because each of those CAN change what is rendered. A real difference in any
 * token still fails.
 */
function normalise(value) {
  return value
    .toLowerCase()
    .replace(/\s*,\s*/g, ',')
    .replace(/\s+/g, ' ')
    .replace(/#([0-9a-f])([0-9a-f])([0-9a-f])\b/g, '#$1$1$2$2$3$3')
    .replace(/(^|[\s,(])\.(\d)/g, '$10.$2')
    .trim();
}

/** Every `--name: value` in a chunk of CSS, comments stripped first. */
function tokensIn(css) {
  const out = new Map();
  for (const [, name, value] of css
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}]+)/g)) {
    out.set(name, normalise(value));
  }
  return out;
}

/** A named `:root` rule from the shared stylesheet. */
function sharedRule(selector) {
  const start = sharedCss.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `${selector} is gone from packages/ui/styles.css`);
  const end = sharedCss.indexOf('\n}', start);
  return tokensIn(sharedCss.slice(start, end));
}

/** The Worker's light tokens: its `:root{...}` block. */
function workerLight() {
  const start = workerSource.indexOf(':root{');
  assert.notEqual(start, -1, 'the Worker :root block is gone');
  return tokensIn(workerSource.slice(start, workerSource.indexOf('}', start)));
}

/** The Worker's dark tokens: the single DARK_TOKENS constant. */
function workerDark() {
  const start = workerSource.indexOf('const DARK_TOKENS = `');
  assert.notEqual(start, -1, 'DARK_TOKENS is gone');
  return tokensIn(workerSource.slice(start, workerSource.indexOf('`;', start)));
}

test('THE BRAND GREEN IS THE BRAND GREEN on the catalogue too', () => {
  const shared = sharedRule(':root');
  const worker = workerLight();
  assert.equal(
    worker.get('--accent'),
    shared.get('--accent'),
    'the catalogue once used #0b5cad — a blue — on a site whose brand colour ' +
      'is emerald. This is the assertion that would have caught it.',
  );
});

test('every token the catalogue copies holds the shared value, in light', () => {
  const shared = sharedRule(':root');
  const worker = workerLight();
  const drifted = [];
  for (const [name, value] of worker) {
    const expected = shared.get(name);
    if (expected !== undefined && expected !== value) {
      drifted.push(`${name}: worker ${value} vs shared ${expected}`);
    }
  }
  assert.deepEqual(drifted, [], `design tokens drifted:\n  ${drifted.join('\n  ')}`);
});

test('and in dark', () => {
  const shared = sharedRule(":root[data-theme='dark']");
  const worker = workerDark();
  const drifted = [];
  for (const [name, value] of worker) {
    const expected = shared.get(name);
    if (expected !== undefined && expected !== value) {
      drifted.push(`${name}: worker ${value} vs shared ${expected}`);
    }
  }
  assert.deepEqual(drifted, [], `dark tokens drifted:\n  ${drifted.join('\n  ')}`);
});

test('the catalogue copies the tokens that decide how it LOOKS, not a token or two', () => {
  const worker = workerLight();
  for (const required of [
    '--accent',
    '--paper',
    '--card',
    '--ink',
    '--muted',
    '--line',
    '--e1',
    '--e2',
    '--surface-hi',
    '--r',
    '--fs-base',
  ]) {
    assert.ok(worker.has(required), `${required} is missing: the catalogue would not match`);
  }
});

test('DARK MODE REACHES BOTH SELECTORS — the first attempt reached neither', () => {
  const start = workerSource.indexOf('const DARK_TOKENS_RULE =');
  assert.notEqual(start, -1, 'DARK_TOKENS_RULE is gone');
  const rule = workerSource.slice(
    start,
    workerSource.indexOf(';', workerSource.indexOf('`', start + 40)),
  );
  assert.match(rule, /:root\[data-theme='dark'\]\{/, 'an explicit choice must be honoured');
  assert.match(
    rule,
    /@media \(prefers-color-scheme:dark\)/,
    'and so must a system preference, for a visitor who has chosen nothing',
  );
  assert.match(
    rule,
    /:root:not\(\[data-theme='light'\]\)/,
    'but the system must NOT override a visitor who explicitly chose light',
  );
  assert.ok(
    !/:root\[data-theme='dark'\],\s*@media/.test(workerSource),
    "the first attempt wrote `:root[data-theme='dark'], @media (...)` as one " +
      'selector list. That is not a selector list; a browser discards the ' +
      'whole rule, and dark mode silently does not exist.',
  );
});

test('the comparison normalises FORMATTING ONLY — a real difference still fails', () => {
  assert.equal(normalise('#FFF'), normalise('#ffffff'), 'same colour, two spellings');
  assert.equal(normalise('.18s'), normalise('0.18s'), 'same number, two spellings');
  assert.equal(
    normalise('rgba(17,26,22,.05)'),
    normalise('rgba(17, 26, 22, 0.05)'),
    'same colour, Prettier spacing',
  );
  assert.notEqual(normalise('#0e9f6e'), normalise('#0b5cad'), 'emerald is not blue');
  assert.notEqual(normalise('14px'), normalise('14rem'), 'units are never normalised away');
  assert.notEqual(normalise('0.18s'), normalise('0.2s'), 'numbers are never rounded together');
  assert.notEqual(
    normalise('0 1px 2px red, 0 2px 4px blue'),
    normalise('0 2px 4px blue, 0 1px 2px red'),
    'a shadow stack is ordered; reordering it changes what is drawn',
  );
});
