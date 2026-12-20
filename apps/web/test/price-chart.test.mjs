/*
 * A CHART IS A CLAIM DRAWN AS A SHAPE.
 *
 * The price history was a table of list and sale prices. It is now a chart,
 * and a chart can mislead in ways a table cannot: a line implies continuity
 * between points nobody measured, a fill implies a floor, and an axis that
 * starts somewhere other than where the reader assumes makes a small move
 * look enormous. These assertions are about the arithmetic behind the shape.
 *
 * Measured on production when this was written: 631 price-history rows across
 * 21 distinct observation days, 177 offers with a recorded change. The chart
 * has real data; the question is whether it draws it honestly.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const source = readFileSync(
  fileURLToPath(new URL('../worker/catalog.ts', import.meta.url)),
  'utf8',
);

/*
 * A WHOLE FUNCTION, NOT A GUESSED NUMBER OF CHARACTERS.
 *
 * The first version read a fixed 2600-character window from the anchor, and
 * two assertions failed on code that was simply past the end of it — the
 * <details> and the figcaption live at the bottom of renderPriceHistory. A
 * window that stops short does not report that it stopped short; it reports
 * that the code is missing, which is the same lie an empty slice tells.
 *
 * The closing brace at column zero is where a top-level function ends in this
 * Prettier-formatted file.
 */
/*
 * A SPAN BETWEEN TWO ANCHORS, WHERE THE SECOND IS LOOKED FOR AFTER THE FIRST.
 *
 * This is the third time in this directory that `source.slice(indexOf(a),
 * indexOf(b))` has gone wrong, and the failure is always the same: `b` also
 * occurs somewhere earlier, so the slice comes out backwards and empty, and
 * the assertions pass over nothing or fail claiming the code is missing. Here
 * `return (` appears in renderPriceHistory's early return for a series too
 * short to draw, hundreds of characters BEFORE the label it was meant to
 * bound.
 *
 * Searching for the end from the start position is the whole fix. Both
 * anchors are asserted, so a renamed anchor fails by name instead of quietly
 * measuring an empty string.
 */
/*
 * THE SOURCE WITH ITS COMMENTS REMOVED.
 *
 * Any assertion that FORBIDS a pattern has to run against this, not against
 * `source`. A forbidden pattern is exactly the thing a comment explaining the
 * ban will quote, so scanning raw source makes the explanation fail the test
 * — and the only ways out are to delete the explanation or weaken the rule.
 * This has now happened four times in this directory: on "recommended
 * retail", on `canonical.startsWith(ORIGIN)`, and on `escapeHtml(was)` in the
 * paragraph directly above the line it describes.
 */
const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

function between(startAnchor, endAnchor, haystack = source) {
  const start = haystack.indexOf(startAnchor);
  assert.notEqual(start, -1, `start anchor not found: ${startAnchor}`);
  const end = haystack.indexOf(endAnchor, start + startAnchor.length);
  assert.notEqual(end, -1, `end anchor not found after start: ${endAnchor}`);
  return haystack.slice(start, end);
}

function block(anchor) {
  const start = source.indexOf(anchor);
  assert.notEqual(start, -1, `anchor not found: ${anchor}`);
  const end = source.indexOf('\n}\n', start);
  assert.notEqual(end, -1, `no closing brace found for: ${anchor}`);
  return source.slice(start, end);
}

test('ONE OBSERVATION IS NOT A HISTORY — it must not be drawn as a line', () => {
  const render = block('function renderPriceHistory(');
  assert.match(
    render,
    /points\.length < 2/,
    'a single point draws a dot that implies a flat line nobody measured; ' +
      'below two distinct days the page must show figures and say how little ' +
      'is known',
  );
  assert.match(render, /not enough to draw a trend/, 'and must say so in words');
});

test('a flat price is drawn flat, not pinned to the top of the box', () => {
  const render = block('function renderPriceHistory(');
  assert.match(
    render,
    /span === 0 \? H \/ 2/,
    'dividing by a zero span would put every point at the maximum and draw a ' +
      'price that never moved as if it were at its highest',
  );
});

test('the series is the EFFECTIVE price — sale where there is one', () => {
  const lows = block('function dailyLows(');
  assert.match(
    lows,
    /entry\.salePrice \?\? entry\.listPrice/,
    'charting list against list draws a RISE on the day a sale ended, which ' +
      'is the opposite of what happened to the price a visitor would pay',
  );
});

test('one point per day, lowest across offers — not one point per offer row', () => {
  const lows = block('function dailyLows(');
  assert.match(lows, /observedAt\.slice\(0, 10\)/, 'the day is the key');
  assert.match(
    lows,
    /effective\.amountMinor < seen\.minor/,
    'a product with two offers has two rows for the same moment; a single ' +
      'line through all of them zig-zags between sellers rather than showing ' +
      'a price move',
  );
});

test('the days are drawn in order, oldest first', () => {
  const lows = block('function dailyLows(');
  assert.match(
    lows,
    /\.sort\(\(a, b\) => \(a\[0\] < b\[0\] \? -1 : 1\)\)/,
    'the reader sees history left to right; the query returns newest first, ' +
      'and plotting it unsorted draws time backwards',
  );
});

test('THE FIGURES SURVIVE THE CHART', () => {
  const render = block('function renderPriceHistory(');
  assert.match(
    render,
    /<details class="ht-figures">/,
    'a picture of a price is not a price: a reader who wants the numbers, ' +
      'and a screen reader, must still be able to get them',
  );
  assert.match(
    render,
    /role="img" aria-label=/,
    'and the shape itself must describe what it shows',
  );
});

test('the chart says whose observation it is and denies the comparison a reader assumes', () => {
  const render = block('function renderPriceHistory(');
  assert.match(render, /this pipeline recorded/, 'the basis must be stated');
  assert.match(
    render,
    /[Nn]ot a recommended retail price/,
    'a falling line next to a price reads as a discount unless the page says ' +
      'what it is actually measured against',
  );
});

test('no script reaches the chart', () => {
  const render = block('function renderPriceHistory(');
  for (const word of ['<script', 'onclick', 'addEventListener', 'fetch(']) {
    assert.ok(
      !render.includes(word),
      `"${word}" has no place in the chart: a charting library is ` +
        `render-blocking weight on the LCP path, and this site's CSP allows ` +
        `no script without the document's own nonce`,
    );
  }
});

/*
 * THE OFFER, AS A CARD.
 *
 * It was a six-column table, which is the right shape for the comparison this
 * site exists to make and the wrong shape for what the catalogue holds today:
 * ONE authorised merchant, so one row. A six-column table rendering a single
 * row implies a comparison that is not happening, and it puts the one thing a
 * visitor came to do — go to the merchant — in the last column of a
 * horizontally scrolling grid on a phone.
 *
 * What must not change is the honesty of the delivered total. Every offer in
 * production has shipping_verified = 0, so what this card mostly renders is
 * the ABSENCE of a delivered total, and that is the correct thing for it to
 * render.
 */
test('the merchant link keeps every attribute that makes it a paid link', () => {
  const offer = block('function renderOffer(');
  for (const attribute of ['sponsored', 'nofollow', 'noopener']) {
    assert.ok(
      offer.includes(attribute),
      `rel="${attribute}" is not decoration: dropping it misrepresents a ` +
        `commercial link to search engines, or leaks window.opener`,
    );
  }
});

test('an offer with no https destination says so instead of rendering a dead button', () => {
  const offer = block('function renderOffer(');
  assert.match(
    offer,
    /toLowerCase\(\)\.startsWith\('https:\/\/'\)/,
    'the scheme is checked before a link is drawn',
  );
  assert.match(
    offer,
    /supplied no destination/,
    'and the absence is stated, because a button that goes nowhere is worse ' +
      'than a sentence explaining why there is none',
  );
});

test('THE DELIVERED TOTAL STILL COMES FROM THE OFFER, never from the item price', () => {
  const offer = block('function renderOffer(');
  assert.match(offer, /money\(offer\.deliveredTotal\)/, 'the delivered total is its own field');
  assert.ok(
    !/deliveredTotal\s*\?\?\s*offer\.itemPrice/.test(offer),
    'falling back to the item price would present an unshipped price as a ' +
      'checkout total — the single claim this site must never make',
  );
});

test('availability is the merchant\u2019s word, not a guess from stock counts', () => {
  const offer = block('function renderOffer(');
  assert.match(
    offer,
    /escapeHtml\(offer\.availability\)/,
    'the merchant\u2019s own availability string is shown verbatim and escaped',
  );
});

/*
 * AN ARIA-LABEL IS READ ALOUD. IT IS NOT A DOCUMENT.
 *
 * The chart shipped with its label built from money(), which returns markup:
 * a &nbsp; entity, and a whole <span> when the value is missing. escapeHtml
 * then ran over the entity and escaped its ampersand, so the live page served
 *
 *   aria-label="Lowest recorded price ... USD&amp;nbsp;28.49 to ..."
 *
 * A screen reader announces the literal characters "ampersand n b s p" in the
 * middle of every price. The sighted reader saw a correct chart, the markup
 * validated, every test passed, and nobody would have noticed — which is what
 * makes this the kind of defect worth a permanent assertion.
 */
test('THE CHART LABEL CARRIES NO MARKUP, because it is spoken not rendered', () => {
  const render = block('function renderPriceHistory(');
  const label = between('const label =', 'return (', render);
  assert.ok(
    !label.includes('money({'),
    'money() returns an entity and sometimes a <span>; a label built from it ' +
      'is read aloud with its markup in the middle of the price',
  );
  assert.match(label, /moneyText\(\{/, 'the plain-text formatter is the one for attributes');
});

test('moneyText really is plain — no entity, no tag', () => {
  const fn = block('function moneyText(');
  assert.ok(!fn.includes('&nbsp;'), 'a non-breaking space entity is markup');
  assert.ok(!fn.includes('<span'), 'and so is a span');
  assert.ok(!fn.includes('escapeHtml'), 'escaping is for HTML; this is not HTML');
  assert.match(fn, /\$\{value\.currency\} \$\{/, 'a real space between currency and amount');
});

test('and money() keeps its markup, because the document still needs it', () => {
  const fn = block('function money(');
  assert.match(fn, /&nbsp;/, 'prices must not wrap between currency and amount on a page');
  assert.match(
    fn,
    /ht-unknown/,
    'and a missing delivered total must still render as the styled "Shipping ' +
      'not stated" it has always been — this fix adds a formatter, it does ' +
      'not change the one the pages use',
  );
});

/*
 * THE SAME MISTAKE, TWICE, IN TWO DIRECTIONS.
 *
 * money() returns HTML: a &nbsp; entity so a price cannot wrap between its
 * currency and its amount, and a styled <span> when the value is missing.
 * That makes it wrong in two places, and both shipped:
 *
 *   - in an aria-label, where escapeHtml turned &nbsp; into &amp;nbsp; and a
 *     screen reader read "ampersand n b s p" aloud;
 *   - in the price-drops card, where escapeHtml(was) did the same thing on a
 *     VISIBLE line, so the live page read "seen at USD&nbsp;489.99" under a
 *     heading that says "Verified".
 *
 * One rule covers both: a value that is already HTML is never escaped again,
 * and a value that must be plain text is never built from money(). This
 * assertion is the durable form of that rule, because noticing it twice by
 * eye is not a system.
 */
test('MONEY OUTPUT IS NEVER ESCAPED AGAIN — it is already HTML', () => {
  const offenders = [
    ...code.matchAll(/escapeHtml\(\s*(was|now|price|total|[a-zA-Z]*[Mm]oney[a-zA-Z]*)\s*\)/g),
  ].map((m) => m[0]);
  assert.deepEqual(
    offenders,
    [],
    `these escape a value that money() already made safe, which turns its ` +
      `&nbsp; into the literal text "&nbsp;" on the page: ${offenders.join(', ')}`,
  );
  assert.ok(
    !/escapeHtml\(money\(/.test(code),
    'and escapeHtml(money(...)) is the same bug written inline',
  );
});
