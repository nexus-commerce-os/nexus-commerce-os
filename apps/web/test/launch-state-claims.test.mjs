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
import { basename, dirname, join } from 'node:path';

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
  /*
   * ADDED AFTER /for-developers WAS FOUND SAYING IT, LIVE.
   *
   * The page carried a truth rule written before launch: "the API is
   * designed, not built — there is no agent, no endpoint and no price
   * being served". Every clause of that was true when it was written.
   *
   * The catalogue then went live with 212 products, each publishing a
   * price read from the merchant's own feed with the time it was read,
   * and nothing told this page. So the site spent weeks denying, on a
   * public page, something it did on every other page.
   *
   * The lesson is not that the sentence was wrong — it is that this list
   * only catches the phrasings somebody thought of. A truth rule that
   * drifts into falsehood because the product moved past it reads as
   * deliberate, which is the one thing this site cannot afford.
   */
  'no price is served',
  'no price being served',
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

/*
 * THE HERO SHOWS THE CATALOGUE, NOT A PICTURE OF ONE.
 *
 * It used to hold an illustration: "Merchant A" through "Merchant E", a best
 * price of $328.00, a saving of $47.12 counting up as you scrolled. All
 * invented, all labelled ILLUSTRATION — which was honest while there was
 * nothing real to show, and stopped being the best available truth the day
 * the catalogue went live.
 */

test('NO INVENTED MERCHANT OR PRICE SURVIVES ON THE HOME PAGE', () => {
  const home = prose(join(APP, 'page.tsx'));
  const offenders = [];
  for (const invented of [
    /Merchant [A-E]\b/,
    /\$328\.00/,
    /\$375\.12/,
    /VERIFIED_SAVINGS/,
    /vs typical/i,
  ]) {
    const hit = invented.exec(home);
    if (hit !== null) offenders.push(hit[0]);
  }
  assert.deepEqual(offenders, [], `invented figures are back on the home page: ${offenders}`);
});

test('A FAILED READ IS NEVER RENDERED AS AN EMPTY CATALOGUE', () => {
  /*
   * The difference a visitor cannot infer and must be told. "No products"
   * when the truth is "we are broken" is the most confident possible way to
   * say the wrong thing, and this project has an incident about treating a
   * database failure as an empty catalogue already.
   */
  const home = readFileSync(join(APP, 'page.tsx'), 'utf8');
  assert.match(
    home,
    /state: 'loading' \| 'ready' \| 'failed'/,
    'the three states must stay distinct in the type, not collapse to a boolean',
  );
  assert.match(
    home,
    /state: 'failed'/,
    'a rejected fetch must set failed, not leave the panel looking empty',
  );
  assert.match(
    prose(join(APP, 'page.tsx')),
    /not an empty shop/i,
    'and the failed panel must say so in words a visitor can read',
  );
  assert.match(
    home,
    /!summaryRes\.ok \|\| !productsRes\.ok/,
    'a non-200 is a failure too — `await res.json()` on a 503 yields junk, ' +
      'not an empty catalogue',
  );
});

test('the hero panel states a count of MERCHANTS, never of brands', () => {
  /*
   * summary.brands counts distinct values of the feed's brand column, and
   * that column holds the advertiser. Labelling it "brands" would reintroduce
   * the exact confusion the classification layer exists to end — on the home
   * page, in large type.
   */
  const home = readFileSync(join(APP, 'page.tsx'), 'utf8');
  assert.match(home, /merchants: summary\.brands \?\? 0/, 'the value is read');
  assert.ok(
    !/\{ k: 'brands'/.test(home),
    'but it must never be labelled "brands" — it counts merchant programmes',
  );
});

test('THE HERO READS THE FIELDS THE API ACTUALLY SERVES', () => {
  /*
   * `item.itemPrice` does not exist — the listing serves `fromItemPrice`,
   * and reading the wrong name is silent: every row renders "price not
   * stated", which is a FALSE claim about products whose price we hold, and
   * nothing in a typecheck or a unit test notices.
   *
   * This asserts the names against the worker's own response type rather
   * than against a copy of them, so the two cannot drift apart.
   */
  const home = readFileSync(join(APP, 'page.tsx'), 'utf8');
  const reader = readFileSync(
    fileURLToPath(new URL('../../../services/catalog/src/public/read.ts', import.meta.url)),
    'utf8',
  );
  for (const field of ['fromItemPrice', 'newestVerifiedAt']) {
    assert.match(home, new RegExp(field), `the hero must read ${field}`);
  }
  assert.match(
    reader,
    /readonly fromItemPrice: Money \| null;/,
    'and fromItemPrice must still be what the reader calls it',
  );
  assert.ok(
    !/item\.itemPrice/.test(home),
    'itemPrice is not a field the API serves; reading it renders a false "price not stated"',
  );
});

test('NO PAGE WRITES THE CATALOGUE SIZE INTO ITS OWN PROSE', () => {
  /*
   * Four pages said "215 products". The live catalogue held 212, and had
   * for a day — generation 40 published 212 after generation 39 published
   * 215, which is ordinary: the merchant's feed changes and the catalogue
   * follows it. A count written into prose does not follow anything.
   *
   * Worse, the home page carried BOTH: a hardcoded 215 in its copy and a
   * live panel reading 212 from the API, on the same screen. A site whose
   * argument is that it does not publish figures it cannot defend should
   * not contradict itself in two places at once.
   *
   * The rule is therefore not "update the number". It is that a static
   * page may not state the count at all. The count belongs where it is
   * read: the catalogue, when the catalogue is served.
   */
  const offenders = [];
  for (const file of pages()) {
    const text = prose(file);
    for (const hit of text.matchAll(/\b(\d{2,5})\s+(?:real\s+|live\s+)?products?\b/gi)) {
      /* "one product", "a product", "two products" are prose, not counts. */
      offenders.push(`${basename(dirname(file))}: "${hit[0]}"`);
    }
    for (const hit of text.matchAll(/catalogue of (?:around |about |roughly )?(\d{2,5})/gi)) {
      offenders.push(`${basename(dirname(file))}: "${hit[0]}"`);
    }
  }
  assert.deepEqual(
    offenders,
    [],
    'a catalogue size written into a static page is wrong by the next import: ' +
      `${offenders.join('; ')}`,
  );
});

test('THE WORKED EXAMPLE SAYS IT IS NOT TODAY', () => {
  /*
   * The table on /how-we-rank shows three merchants, one with verified
   * free shipping winning on the all-in total. Every word of it is true
   * about the rule and false about the catalogue: one merchant is
   * connected, it states no shipping, so every live product is the row
   * labelled "Not ranked".
   *
   * The example stays — a page explaining a ranking rule needs to show the
   * rule, and deleting it would leave the argument undemonstrated. What it
   * may not do is let a reader infer the capability exists today.
   */
  const page = prose(join(APP, 'how-we-rank', 'page.tsx'));
  assert.match(
    page,
    /Today, every product is Merchant C/,
    'the example must state, beside itself, that it is not the current state',
  );
  assert.match(
    page,
    /no product in the catalogue has a delivered total/,
    'and say exactly why, not merely that limitations exist',
  );
});

test('a sort that is not offered is not described as available', () => {
  /*
   * delivered_total_asc was removed from the menu because nothing can
   * satisfy it. The page that explains the sorts went on describing it as
   * one a reader can ask for — the same decorative-control problem as the
   * menu entry, moved one page away and harder to see.
   */
  const page = prose(join(APP, 'how-we-rank', 'page.tsx'));
  assert.match(
    page,
    /This order is not offered at the moment/,
    'the delivered-total sort must be described as absent while it is absent',
  );
});
