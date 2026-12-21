/*
 * ONE DESIGN SYSTEM, RENDERED BY TWO ENGINES.
 *
 * The site is served by two things that share no files: Next builds the
 * marketing pages against packages/ui/styles.css, and the Worker renders
 * the catalogue with CSS inlined in worker/catalog.ts. Both declare the
 * same design tokens, independently, by hand.
 *
 * Measured on 20-Dec-2026: every one of them matched — 34 of 34 in light,
 * 19 of 19 in dark. That is the good case, and it is exactly why this file
 * exists. Nothing made them match and nothing keeps them matching; the two
 * sets agreed because the same person wrote both and remembered. A visitor
 * crossing from the home page to /products crosses an engine boundary, and
 * the only thing that has ever stopped them seeing it is memory.
 *
 * Same shape as the wordmark: two lineages, one fact, no link between
 * them. The fix is to make the duplication loud instead of silent.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)), 'utf8');
const sheet = read('../../../packages/ui/styles.css');
const worker = read('../worker/catalog.ts');

/** Declarations inside one balanced `{ … }`, newlines and all. */
function declarationsIn(source, pattern, flags = '') {
  const start = new RegExp(pattern, flags).exec(source);
  assert.notEqual(start, null, `could not find ${pattern}`);
  const open = source.indexOf('{', start.index);
  let depth = 0;
  let i = open;
  for (; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  return tokensIn(source.slice(open, i));
}

/** The body of a backtick template assigned to `name`. */
function templateFor(source, name) {
  const start = new RegExp(`${name}\\s*=\\s*\``).exec(source);
  assert.notEqual(start, null, `could not find ${name}`);
  const open = source.indexOf('`', start.index + start[0].length - 1) + 1;
  return tokensIn(source.slice(open, source.indexOf('`', open)));
}

function tokensIn(body) {
  const found = new Map();
  for (const [, name, value] of body.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;}`]+)/g)) {
    // Declarations wrap across lines in the stylesheet and are minified in
    // the Worker, so compare meaning, not formatting: collapse whitespace,
    // write .5 and 0.5 the same way, and #fff and #ffffff the same way.
    const normalised = value
      .replace(/\s+/g, '')
      .replace(/\b0\.(\d)/g, '.$1')
      .replace(/#([0-9a-f])\1([0-9a-f])\2([0-9a-f])\3\b/gi, '#$1$2$3')
      .toLowerCase();
    if (!found.has(name)) found.set(name, normalised);
  }
  return found;
}

function compare(label, a, b) {
  const shared = [...a.keys()].filter((key) => b.has(key)).sort();
  assert.ok(shared.length > 15, `${label}: expected the two sets to overlap, got ${shared.length}`);
  const drifted = shared
    .filter((key) => a.get(key) !== b.get(key))
    .map((key) => `${key}: stylesheet ${a.get(key)} vs worker ${b.get(key)}`);
  assert.deepEqual(
    drifted,
    [],
    `${label}: the two renderers disagree about the design system. ` +
      'A visitor crossing from a Next page to a catalogue page would see it.',
  );
  return shared.length;
}

test('THE TWO RENDERERS AGREE ON EVERY LIGHT TOKEN', () => {
  const shared = compare(
    'light',
    declarationsIn(sheet, '^:root\\s*\\{', 'm'),
    declarationsIn(worker, '^:root\\{', 'm'),
  );
  assert.ok(shared >= 30, `expected ~34 shared light tokens, found ${shared}`);
});

test('THE TWO RENDERERS AGREE ON EVERY DARK TOKEN', () => {
  const shared = compare(
    'dark',
    declarationsIn(sheet, ":root\\[data-theme='dark'\\]\\s*\\{"),
    templateFor(worker, 'DARK_TOKENS'),
  );
  assert.ok(shared >= 15, `expected ~19 shared dark tokens, found ${shared}`);
});

test('both renderers ship both themes, so neither page flips on the visitor', () => {
  /*
   * Agreeing on values is not enough if one engine only has one theme: the
   * catalogue would then stay dark while the marketing pages followed the
   * system, which is the same inconsistency arriving by a different route.
   */
  for (const [name, source] of [
    ['stylesheet', sheet],
    ['worker', worker],
  ]) {
    assert.match(source, /data-theme='light'|:root\s*\{/, `${name} must define a light theme`);
    assert.match(source, /data-theme='dark'/, `${name} must define a dark theme`);
    assert.match(
      source,
      /prefers-color-scheme\s*:\s*dark/,
      `${name} must follow the system preference`,
    );
  }
});
