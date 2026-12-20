/*
 * THE SITE MUST NOT CLAIM TO BE EMPTY WHILE IT IS SERVING PRODUCTS.
 *
 * This copy was written before anything was published and stayed accurate
 * for months, then quietly stopped being true. On 20 December 2026 the live
 * site was serving 215 real products from an approved merchant while the
 * home page read "nothing has launched yet", the FAQ answered "Is any of it
 * usable today?" with "No", and the hero promised that "ranking WILL be by
 * value" of a ranker that had been running for weeks.
 *
 * None of that was an exaggeration in our favour — it was the opposite, and
 * that is exactly why it survived. A site whose argument is that it never
 * overclaims will reread a sentence that underclaims and see modesty rather
 * than an error. Both are inaccurate, and only one of them gets caught by
 * instinct, so this one has to be caught by a test.
 *
 * These are blunt string bans. They cannot know what the catalogue holds,
 * and they are not trying to: they ban the specific sentences that assert
 * the catalogue does not exist, so restoring one is a deliberate act with a
 * failing test attached rather than a stale paragraph nobody reread.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const APP = fileURLToPath(new URL('../src/app', import.meta.url));

function pages(dir = APP, found = []) {
  for (const entry of readdirSync(dir)) {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) pages(path, found);
    else if (entry.endsWith('.tsx')) found.push(path);
  }
  return found;
}

/* Prose only. A comment explaining a ban must not trip it — the fifth time
 * that has happened in this suite. */
function prose(path) {
  return readFileSync(path, 'utf8')
    .replace(/\{\/\*[\s\S]*?\*\/\}/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
}

const BANNED = [
  'nothing has launched yet',
  'no merchant data is connected',
  'there is no comparison to run because no merchant',
  'ranking will be by value',
  'not launched yet',
];

test('NO PAGE CLAIMS THE CATALOGUE DOES NOT EXIST', () => {
  const offenders = [];
  for (const path of pages()) {
    const text = prose(path).toLowerCase().replace(/\s+/g, ' ');
    for (const phrase of BANNED) {
      if (text.includes(phrase)) offenders.push(`${path.slice(APP.length + 1)}: "${phrase}"`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'these sentences assert an empty site, and the site is not empty:\n  ' + offenders.join('\n  '),
  );
});

test('and the ban is narrow enough to leave the TRUE statements standing', () => {
  /*
   * The honest position is specific: the catalogue is live, the COMPARISON
   * is not, because one merchant cannot be compared against anything. That
   * distinction must stay sayable — a test that banned the word "launch"
   * outright would push the copy into the opposite error, which is the one
   * that actually misleads a buyer.
   */
  const faq = prose(join(APP, 'faq', 'page.tsx'));
  assert.match(
    faq,
    /with one merchant there is nothing to compare it against/i,
    'the FAQ must still say plainly that one merchant is not a comparison',
  );
  assert.match(
    faq,
    /no merchant has yet stated shipping/i,
    'and that no delivered total can be shown',
  );
  const home = prose(join(APP, 'page.tsx'));
  assert.match(
    home,
    /needs a second merchant/i,
    'and the home page must keep saying what is missing, not just what works',
  );
});
