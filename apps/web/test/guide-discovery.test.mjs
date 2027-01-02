/*
 * GUIDES HAVE TO BE FINDABLE FROM THE PRODUCTS THEY EXPLAIN — AND ONLY FROM
 * THOSE.
 *
 * Measured against the live catalogue before any mapping was written: the
 * real categories are headphone, the earbud family, speaker, voice-recorder,
 * projectors, and a set of home-security and household lines. Four of the
 * thirteen guides — SSDs, keyboards, laptops, OLED televisions — describe
 * categories this shop sells nothing in.
 *
 * So the interesting assertions here are the ABSENCES. Attaching "How noise
 * cancelling actually works" to anything that makes a sound would make every
 * page look richer and would be a small lie about relevance, told hundreds of
 * times.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const { guideSection } = await import(
  pathToFileURL(join(WEB, '.worker-test', 'worker', 'catalog.js')).href
);
const source = readFileSync(join(WEB, 'worker', 'catalog.ts'), 'utf8');

test('a headphone product points at the two guides that are about headphones', () => {
  const html = guideSection('headphone');
  assert.match(html, /\/guides\/over-ear-headphones/);
  assert.match(html, /\/guides\/over-ear-vs-on-ear-vs-in-ear/);
  assert.match(html, /\/guides"/, 'and at the hub, so the rest are one click away');
});

test('AN EARBUD GETS THE FIT COMPARISON, NOT THE OVER-EAR GUIDE', () => {
  for (const slug of [
    'clip-earbuds',
    'open-ear-earbuds',
    'true-wireless-earbuds',
    'sleep-headphones',
    'translation-earbuds',
    'ttshop-earbuds',
  ]) {
    const html = guideSection(slug);
    assert.match(html, /over-ear-vs-on-ear-vs-in-ear/, `${slug} should get the fit comparison`);
    assert.doesNotMatch(
      html,
      /\/guides\/over-ear-headphones/,
      `${slug} is not an over-ear headphone, however close the shelf`,
    );
  }
});

test('A CATEGORY NO GUIDE COVERS GETS NOTHING AT ALL', () => {
  /*
   * Not an empty box with a heading over it. An empty "Background reading"
   * section would advertise an absence on every one of these pages.
   */
  for (const slug of [
    'speaker',
    'voice-recorder',
    'home-theater-projectors',
    'portable-projector',
    'robovac',
    'baby-monitor',
    'battery-camera',
    'poe-cameras',
    'alarm-system',
    'accessories',
    'smart-floodlight',
    'series-7',
  ]) {
    assert.equal(guideSection(slug), '', `${slug} has no guide and must render nothing`);
  }
  assert.equal(guideSection(null), '', 'an unclassified product must render nothing');
});

test('no ANC guide is attached by category, because a category cannot know', () => {
  for (const slug of ['headphone', 'true-wireless-earbuds', 'clip-earbuds']) {
    const html = guideSection(slug);
    assert.doesNotMatch(
      html,
      /how-anc-works|anc-on-off-meaning|how-noise-cancelling-is-measured/,
      'the category does not say whether this model has ANC',
    );
  }
});

test('the guides this shop sells nothing for stay off every product page', () => {
  const everywhere = ['headphone', ...['clip-earbuds', 'true-wireless-earbuds', 'speaker']]
    .map((slug) => guideSection(slug))
    .join('');
  for (const orphan of [
    'guides/ssd',
    'guides/laptop',
    'guides/mechanical-keyboard',
    'guides/oled-tv',
  ]) {
    assert.doesNotMatch(everywhere, new RegExp(orphan), `nothing in the catalogue is a ${orphan}`);
  }
});

test('AND IT IS ACTUALLY RENDERED, not merely defined', () => {
  assert.match(
    source,
    /\$\{guideSection\(shownCategory\)\}/,
    'guideSection exists but nothing interpolates it into the detail page',
  );
});

test('the hub is reachable from the site navigation', () => {
  assert.match(
    source,
    /\{ href: '\/guides', label: 'Guides' \}/,
    'the nav must carry /guides, or the hub is itself an orphan',
  );
});
