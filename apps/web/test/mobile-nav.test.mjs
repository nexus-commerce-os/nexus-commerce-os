/**
 * The mobile menu is the only header navigation below 820px, and it is wired
 * up in two places that have no compile-time link to each other: a component
 * mounted in `layout.tsx`, and the rules in the shared stylesheet. Remove
 * either and the header silently goes back to having no navigation on a phone
 * — which is exactly the state this replaced, and it is invisible on a
 * desktop, where everything about the header still looks right.
 *
 * Behaviour (opening, Escape, focus return, 44px targets) is verified in a
 * real browser; what these assertions protect is the wiring, which is what
 * would actually get deleted by accident.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const webRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const read = (...parts) => readFileSync(join(webRoot, ...parts), 'utf8');

const layout = read('src', 'app', 'layout.tsx');
const component = read('src', 'components', 'MobileNav.tsx');
const styles = read('..', '..', 'packages', 'ui', 'styles.css');

test('the layout mounts the mobile navigation on every page', () => {
  assert.match(layout, /<MobileNav\s*\/>/, 'MobileNav must be rendered');
  assert.match(layout, /import \{ MobileNav \}/, 'and imported');
});

test('the menu button is a real button with the disclosure attributes', () => {
  assert.match(component, /createElement\('button'\)/);
  assert.match(component, /button\.type = 'button'/, 'not a submit button inside a form');
  assert.match(component, /aria-expanded/);
  assert.match(component, /aria-controls/);
});

test('Escape closes the menu and returns focus to the button', () => {
  assert.match(component, /event\.key !== 'Escape'/);
  assert.match(component, /button\.focus\(\)/, 'focus must come back, or it is lost in the page');
});

test('following a link closes the menu', () => {
  assert.match(component, /links\.addEventListener\('click'/);
});

test('the stylesheet shows the button only where the links are hidden', () => {
  // The breakpoint must match: a button that appears at a width where the
  // links are still shown gives two navigations, and a gap between the two
  // numbers gives none.
  const breakpoint = styles.match(/@media \(max-width: 820px\) \{[\s\S]*?\n\}/);
  assert.ok(breakpoint, 'the 820px breakpoint block must exist');
  assert.match(breakpoint[0], /\.nav-links \{\s*display: none;/);
  assert.match(breakpoint[0], /\.nav-toggle \{\s*display: inline-flex;/);
  assert.match(breakpoint[0], /\.nav-open \.nav-links \{[\s\S]*?display: flex;/);
});

test('the button is hidden by default, so desktop is unaffected', () => {
  assert.match(styles, /\.nav-toggle \{\s*display: none;/);
});

test('the open panel keeps 44px touch targets', () => {
  assert.match(styles, /\.nav-open \.nav-links a \{[\s\S]*?min-height: 44px;/);
  assert.match(styles, /\.nav-toggle \{[\s\S]*?height: 44px;/);
  // `flex: none`, or the flex row shrinks the button below the target size.
  assert.match(styles, /\.nav-toggle \{[\s\S]*?flex: none;/);
});

test('the panel is opaque, so page text cannot show through it', () => {
  // --card is the opaque surface. The header itself is a translucent --paper
  // blur, and a menu panel that inherited that would be unreadable over body
  // text on a phone.
  assert.match(
    styles,
    /\.nav-open \.nav-links \{[\s\S]*?background: var\(--card\);/,
    'the open panel must use the opaque --card surface',
  );
});

/* ------------------------------------------------ the hero panel, no lid ---
 * There used to be a disclosure here, and three tests guarding the one
 * mistake it invited: shipping the panel CLOSED, which is a one-character
 * change, invisible on a desktop, that silently hides the hero from every
 * phone with no JavaScript.
 *
 * Both are gone. The illustration the lid covered was 1,233px of a 2,059px
 * first screen; the live panel is four rows and three counts. What is
 * guarded now is that nobody puts the lid back — because the panel it would
 * hide is no longer a drawing a phone can do without, it is the catalogue.
 */

const home = read('src', 'app', 'page.tsx');

test('THE HERO PANEL HAS NO LID TO SHIP CLOSED', () => {
  for (const gone of ['demoOpen', 'setDemoOpen', 'demo-toggle', 'hero-demo-panel']) {
    assert.ok(!home.includes(gone), `${gone} is the disclosure returning`);
  }
  assert.match(home, /className="demo-panel demo-panel-live reveal is-open"/);
});

test('a phone with no JavaScript still receives the panel', () => {
  /*
   * The server-rendered HTML carries the panel, its heading and the link to
   * the catalogue. Only the three counts and four product rows need scripts,
   * and they say "—" and "Loading the catalogue…" until they arrive — never
   * a zero, which would be a false statement rather than an absent one.
   */
  assert.ok(
    !/display: none/.test(styles.match(/\.demo-panel \{[^}]*\}/)?.[0] ?? ''),
    'the panel is never hidden by default',
  );
  assert.match(home, /Loading the catalogue…/, 'the pre-fetch state says loading');
  assert.match(home, /\{live\.state === 'ready' \? stat\.v : '—'\}/, 'and shows no number yet');
});

/* ------------------------------------- the worker's two bars, on a phone ---
 * The catalogue pages are rendered by the Worker, which has its own header
 * nav and its own fixed bottom bar. Below 760px both were on screen: the
 * stylesheet hid the top nav's links from the fourth onwards, which left
 * Home, Products and Categories visible above while Home, Browse and
 * Categories sat in the bar below. Three destinations, twice, in two
 * different visual languages, on the smallest screen the site has.
 *
 * The position-based rule was the trap. It was correct only for a list of
 * exactly five whose first three happened to match the bar's first three,
 * so any edit to either list would reintroduce the duplication with nothing
 * failing. These assert the derivation instead of the outcome.
 */

const worker = read('worker', 'catalog.ts');

test('THE PHONE SHOWS EACH DESTINATION ONCE, not twice', () => {
  const mobile = worker.match(/@media \(max-width:760px\)\{[\s\S]*?\n\}/);
  assert.ok(mobile, 'the 760px block must exist');
  assert.match(
    mobile[0],
    /\.ht-nav a\[data-bar\]\{display:none\}/,
    'every top link the bottom bar carries must be hidden where the bar appears',
  );
  assert.ok(
    !/nth-of-type/.test(mobile[0]),
    'and it must not be done by position, which is only right by coincidence',
  );
  assert.match(
    mobile[0],
    /\.ht-bottom\{display:flex/,
    'the bar must appear at the same width the links disappear, or there is a gap with neither',
  );
});

test('the flag that hides a link is the SAME flag that draws the bar', () => {
  assert.match(worker, /const DESTINATIONS:/, 'one list, not two');
  assert.match(
    worker,
    /item\.bar === undefined \? '' : ' data-bar="1"'/,
    'the top nav marks exactly what the bar carries',
  );
  assert.match(
    worker,
    /DESTINATIONS\.filter\(\(item\) => item\.bar !== undefined\)/,
    'and the bar is built from the same flag',
  );
});

test('NOT EVERY DESTINATION IS IN THE BAR, so the top nav never empties', () => {
  /*
   * If the bar carried everything, the whole top nav would vanish below
   * 760px and "How we rank" — the page the site's entire argument rests on
   * — would be unreachable from the header. The theme toggle would also be
   * left alone in an empty bar.
   *
   * This asserts the INVARIANT, not a headcount. It read `total === 5` and
   * broke the moment a sixth destination was added, which told us nothing
   * about whether the top nav had emptied — the property it exists to
   * protect. Four is still asserted for the bar itself, because four 44px
   * targets is what a 320px phone fits and a fifth would start shrinking
   * them below the WCAG target size.
   */
  const list = worker.match(/const DESTINATIONS:[\s\S]*?\n\];/)[0];
  const hrefs = [...list.matchAll(/href: '([^']+)'/g)].map((m) => m[1]);
  const inBar = [...list.matchAll(/bar: \{/g)].length;
  assert.equal(inBar, 4, 'four in the bar — what a 320px phone fits at 44px');
  assert.ok(
    hrefs.length > inBar,
    `every destination is in the bar (${hrefs.length}), so a phone would show an empty top nav`,
  );
  assert.ok(
    hrefs.includes('/how-we-rank'),
    'how-we-rank must be a destination; the whole argument of the site rests on it',
  );
  assert.match(
    list,
    /\{ href: '\/how-we-rank', label: 'How we rank' \}/,
    'and it must be one of the ones OUTSIDE the bar — no bar: {} on it',
  );
});

test('the bar keeps its 44px targets and clears the home indicator', () => {
  const mobile = worker.match(/@media \(max-width:760px\)\{[\s\S]*?\n\}/)[0];
  assert.match(mobile, /\.ht-bottom a\{[^}]*min-height:44px/, 'WCAG 2.2 target size');
  assert.match(
    mobile,
    /env\(safe-area-inset-bottom\)/,
    'and it must sit above the home indicator, not under it',
  );
});
