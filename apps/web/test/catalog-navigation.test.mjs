/*
 * THE NAVIGATION, AND THE PAGES IT PROMISES.
 *
 * A nav link to a page that does not exist is worse than no nav link: it is
 * a claim the site makes about itself and then fails. These assertions tie
 * the two together — every destination the nav names must be a path this
 * Worker actually routes, and every destination must be reachable from the
 * mobile bar as well, because a phone visitor who cannot reach a section has
 * no section.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = readFileSync(
  fileURLToPath(new URL('../worker/catalog.ts', import.meta.url)),
  'utf8',
);
const sitemap = readFileSync(
  fileURLToPath(new URL('../src/app/sitemap.ts', import.meta.url)),
  'utf8',
);

/** Every href the two navigation functions name. */
function navHrefs(fn) {
  const start = source.indexOf(`function ${fn}(`);
  assert.notEqual(start, -1, `${fn} is gone`);
  const block = source.slice(start, source.indexOf('\n}', start));
  return [...block.matchAll(/href: '([^']+)'/g)].map((m) => m[1]);
}

test('EVERY PAGE THE NAV NAMES IS ONE THIS WORKER ROUTES OR THE SITE EXPORTS', () => {
  /*
   * '/' and '/how-we-rank' are Next pages: the Worker returns null for them
   * and the static asset answers. The rest must be routed here, because
   * nothing else serves them.
   */
  const servedByNext = new Set(['/', '/how-we-rank']);
  for (const href of navHrefs('navLinks')) {
    if (servedByNext.has(href)) continue;
    assert.ok(
      source.includes(`url.pathname === '${href}'`) || source.includes(`'${href}/'`),
      `the nav links to ${href} and this Worker does not route it — a nav ` +
        `link to a 404 is a promise the site breaks`,
    );
  }
});

test('the mobile bar reaches the same sections, not a different set', () => {
  const top = new Set(navHrefs('navLinks'));
  for (const href of navHrefs('bottomNav')) {
    assert.ok(
      top.has(href),
      `${href} is in the mobile bar but not the top nav: a visitor who learns ` +
        `one should have learned the other`,
    );
  }
});

test('both new pages are in the sitemap, because nothing else would add them', () => {
  for (const path of ['/categories', '/price-drops']) {
    assert.ok(
      sitemap.includes(`\${BASE}${path}`),
      `${path} is rendered by the Worker, so next build cannot discover it; ` +
        `an unlisted page is one Google learns about only by accident`,
    );
  }
});

test('the current section is derived from the canonical URL, not re-parsed', () => {
  for (const fn of ['navLinks', 'bottomNav']) {
    const start = source.indexOf(`function ${fn}(`);
    const block = source.slice(start, source.indexOf('\n}', start));
    assert.match(
      block,
      /canonical\.startsWith\(ORIGIN\)/,
      `${fn} must mark the current page from the canonical the page already ` +
        `carries — deriving it from anything else is how a nav ends up ` +
        `disagreeing with the page it sits on`,
    );
  }
});

test('the theme control honours a choice made anywhere on the site', () => {
  assert.match(
    source,
    /localStorage\.getItem\('nexus-theme'\)/,
    'the same key the Next pages write, or the catalogue flips the theme back ' +
      'the moment a visitor clicks Products',
  );
  assert.match(
    source,
    /prefers-color-scheme:dark\)'\)\.matches/,
    'a visitor who has chosen nothing is on their system preference, so the ' +
      'first toggle must move away from what they can SEE, not from a default',
  );
  assert.ok(
    /const THEME_BOOT[\s\S]{0,400}try\{/.test(source),
    'the head script must be wrapped: a throw in <head> takes the document ' +
      'down, and a colour preference is never worth that',
  );
});

test('price drops are priced ONLY from what this pipeline recorded', () => {
  const start = source.indexOf('function renderDrops(');
  const block = source.slice(start, source.indexOf('const MISSING_META'));

  /*
   * A SUBSTRING BAN CANNOT TELL A CLAIM FROM ITS DENIAL.
   *
   * The first version of this test banned the words "recommended retail" in
   * this block, and failed — on the page's own disclaimer, which reads "they
   * are not compared against any recommended retail price". That is the exact
   * sentence the rule wants. Banning the vocabulary would have forced the
   * page to stop explaining itself in order to pass.
   *
   * So the assertions are structural instead: every money value on the page
   * comes from a field the price-history table filled, and the page states
   * whose observation it is reporting.
   */
  const monies = [...block.matchAll(/money\(\{\s*amountMinor:\s*([a-zA-Z.]+)/g)].map((m) => m[1]);
  assert.ok(monies.length >= 2, 'the page should render both the old and the current price');
  for (const field of monies) {
    assert.match(
      field,
      /^drop\.(previousMinor|currentMinor)$/,
      `${field} is not one of this pipeline's own recorded prices`,
    );
  }

  assert.match(
    block,
    /watched fall/,
    'the page must say whose observation this is: ours, not the merchant\u2019s',
  );
  assert.match(
    block,
    /not .{0,40}recommended retail/i,
    'and must deny the comparison a reader would otherwise assume — a "−59%" ' +
      'next to a price looks like a discount unless the page says what the ' +
      'percentage is actually measured against',
  );
});
