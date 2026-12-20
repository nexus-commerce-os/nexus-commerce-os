/**
 * The front door must lead to the shop.
 *
 * On 20 December 2026 the founder looked at honesttotal.com and said there
 * was nothing to see. He was right, and the measurement was worse than the
 * impression: **215 products were live at /products and the home page
 * contained zero links to any of them.** Nor did the footer, on any of the
 * seventeen public pages. The catalogue was reachable only by typing the
 * path or by arriving from a search result for a product — which is to say,
 * it was reachable by everyone except a person who had heard of the site.
 *
 * Every page on that home page explained the catalogue. None of them went
 * there. That is the whole failure, and it survived a 2541-surface
 * truthfulness audit with zero findings, because nothing it said was untrue
 * — the audit reads what pages CLAIM, and a missing link makes no claim.
 *
 * These assertions read source rather than a rendered page, which is the
 * weaker kind of test and is written down as weaker. What they protect is
 * the wiring, which is the part that gets deleted by accident during a
 * redesign.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const home = readFileSync(join(root, 'src/app/page.tsx'), 'utf8');
const footer = readFileSync(join(root, 'src/components/SiteFooter.tsx'), 'utf8');

test('the home page links to the catalogue', () => {
  assert.match(
    home,
    /href="\/products"/,
    'src/app/page.tsx contains no link to /products. A visitor who types ' +
      'honesttotal.com can then read about the catalogue and not reach it — ' +
      'which is the state the site shipped in until 20 December 2026.',
  );
});

test('the catalogue link is in the header navigation, not only buried in prose', () => {
  const nav = home.slice(home.indexOf('className="nav-links"'), home.indexOf('</nav>'));
  assert.ok(nav.length > 0, 'the header nav could not be located — this test needs updating');
  assert.match(
    nav,
    /href="\/products"/,
    'the header navigation lists pages ABOUT the catalogue (how it works, ' +
      'how we rank, commission-blind) and no way INTO it. That was the ' +
      'original defect, and a link elsewhere on the page does not fix the nav.',
  );
});

test('the primary hero action goes to the catalogue, not to a waitlist', () => {
  const cta = home.slice(
    home.indexOf('className="hero-cta"'),
    home.indexOf('className="hero-cta"') + 400,
  );
  const first = cta.indexOf('href="/products"');
  const waitlist = cta.indexOf('href="#cta"');
  assert.ok(first !== -1, 'the hero does not offer the catalogue at all');
  assert.ok(
    waitlist === -1 || first < waitlist,
    'the waitlist is still the FIRST action in the hero. A waitlist is what ' +
      'you offer when there is nothing to show; asking a visitor to wait for ' +
      'something they could be looking at costs every visitor who arrives.',
  );
});

test('every public page can reach the catalogue through the shared footer', () => {
  assert.match(
    footer,
    /href: '\/products'/,
    'SiteFooter.tsx does not link /products, so a visitor reading a buying ' +
      'guide — the page that will carry affiliate links — has no route to the ' +
      'products the guide is about.',
  );
});
