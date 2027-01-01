/*
 * THE GUIDES MUST NOT BE ORPHANED AGAIN.
 *
 * Thirteen guides were written and left reachable only by exact URL, by one
 * link on /about, or from the 404 page — while `/guides` itself answered 404.
 * The hub fixes that for the thirteen that exist today. These tests are what
 * stop the fourteenth from being written and quietly lost, which is the same
 * mistake and far easier to make a second time.
 */

import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const WEB = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const GUIDES = join(WEB, 'src', 'app', 'guides');
const hub = readFileSync(join(GUIDES, 'page.tsx'), 'utf8');

/** Every guide that exists on disk, by slug. */
const onDisk = readdirSync(GUIDES)
  .filter((name) => statSync(join(GUIDES, name)).isDirectory())
  .sort();

/** Every guide the hub links to. */
const linked = [...hub.matchAll(/slug: '([^']+)'/g)].map((m) => m[1]).sort();

test('there are guides to index at all', () => {
  assert.ok(onDisk.length >= 10, `only ${onDisk.length} guide directories found`);
});

test('EVERY GUIDE ON DISK IS REACHABLE FROM THE HUB', () => {
  const missing = onDisk.filter((slug) => !linked.includes(slug));
  assert.deepEqual(
    missing,
    [],
    `these guides exist but nothing on /guides links to them: ${missing.join(', ')}`,
  );
});

test('AND THE HUB LINKS TO NOTHING THAT IS GONE', () => {
  const dead = linked.filter((slug) => !onDisk.includes(slug));
  assert.deepEqual(dead, [], `/guides links to guides that no longer exist: ${dead.join(', ')}`);
});

test('the hub is in the sitemap, and so is every guide', () => {
  const sitemap = readFileSync(join(WEB, 'src', 'app', 'sitemap.ts'), 'utf8');
  assert.match(sitemap, /\$\{BASE\}\/guides`/, 'the hub itself must be listed');
  for (const slug of onDisk) {
    assert.ok(
      sitemap.includes(`/guides/${slug}`),
      `/guides/${slug} is not in the sitemap, so only a reader who guesses will find it`,
    );
  }
});

test('the hub makes no product claim, which is the rule the guides follow', () => {
  /*
   * The guides hold themselves to category knowledge only — no prices, no
   * model names, no "best" list. An index that summarised them into
   * recommendations would break that rule on their behalf.
   */
  const prose = hub.replace(/\s+/g, ' ');
  assert.doesNotMatch(prose, /\$\d|\bUSD\b/, 'no price may appear on the hub');
  assert.doesNotMatch(
    prose,
    /\bbest (headphones|ssd|laptop|keyboard|tv)\b/i,
    'the hub must not turn the guides into a best list',
  );
  assert.match(prose, /name no model, quote no price and rank nothing/, 'and it should say so');
});
