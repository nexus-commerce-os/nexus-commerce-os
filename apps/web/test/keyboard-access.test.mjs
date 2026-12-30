/*
 * THE FIRST STOP IN THE TAB ORDER.
 *
 * Measured on production 2026-12-30 (PREMIUM-4.5-AUDIT.md §2 and §7): the
 * document carried `<main id="main-content">` and nothing linked to it. A
 * keyboard or switch user therefore crossed the brand link, six navigation
 * links and the theme control — eight stops — before reaching the catalogue,
 * on every page, every time.
 *
 * The target already existed, which is the part worth saying plainly: this
 * was never a structural problem, only a missing link.
 */
import assert from 'node:assert/strict';
import { dirname, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { createSqliteD1, d1Schema } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/helpers/sqlite-d1.mjs')).href
);
const { handleCatalogPage } = await import(
  pathToFileURL(resolve(packageRoot, '.worker-test', 'worker', 'catalog.js')).href
);

const SCHEMA = await d1Schema();

/*
 * An EMPTY catalogue on purpose. The skip link belongs to the document
 * shell, so it must be there on the page a visitor sees when there is
 * nothing to show — which is also the page where getting past the navigation
 * matters most, because the thing worth reading is a short explanation.
 */
const html = await (
  await handleCatalogPage(
    new Request('https://honesttotal.com/products'),
    { CATALOG: createSqliteD1(SCHEMA) },
    'nonce',
  )
).text();

test('the page under test is the worker shell, not an exported fallback', () => {
  // The precondition. If the handler had declined, `html` would be some
  // other document and every assertion below would be about nothing.
  assert.ok(html.includes('<main class="ht-main" id="main-content">'), 'not the worker shell');
});

test('a skip link is the first thing in the body', () => {
  const body = html.slice(html.indexOf('<body>') + '<body>'.length);
  const firstTag = /<(\w+)[^>]*>/.exec(body);
  assert.equal(firstTag?.[1], 'a', `the first element in <body> is <${firstTag?.[1]}>`);
  assert.ok(body.trimStart().startsWith('<a class="ht-skip" href="#main-content">'));
});

test('the skip link points at a target that exists on the page', () => {
  const href = /<a class="ht-skip" href="#([^"]+)"/.exec(html)?.[1];
  assert.ok(href, 'no skip link found');
  assert.ok(html.includes(`id="${href}"`), `nothing on the page has id="${href}"`);
});

test('the skip link is reachable: hidden by position, never by display', () => {
  /*
   * `display:none` and `visibility:hidden` take an element out of the tab
   * order, which is the classic way a skip link is shipped and never works.
   * It has to be focusable while invisible, so it is moved off the top of
   * the page and brought back on focus.
   */
  /*
   * EVERY rule for the class, not the first one. A mutation that appended a
   * second `.ht-skip{display:none}` after the real rule went undetected when
   * this read only the first match — and a later rule is exactly how a
   * regression would arrive, since that is what wins the cascade.
   */
  const rules = [...html.matchAll(/\.ht-skip\{([^}]*)\}/g)].map((match) => match[1]);
  assert.equal(rules.length, 1, `${rules.length} rules for .ht-skip; expected exactly one`);
  for (const rule of rules) {
    assert.ok(!/display:\s*none/.test(rule), 'the skip link is display:none and cannot be focused');
    assert.ok(!/visibility:\s*hidden/.test(rule), 'the skip link is visibility:hidden');
  }
  assert.ok(/top:-\d+px/.test(rules[0]), 'the skip link is not moved out of view');
  assert.ok(html.includes('.ht-skip:focus{top:'), 'the skip link never comes back on focus');
});

test('the skip link says where it goes', () => {
  const label = />([^<]*)<\/a>/.exec(html.slice(html.indexOf('ht-skip')))?.[1];
  assert.equal(label, 'Skip to content');
});
