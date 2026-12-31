/*
 * THE FIVE RULES ON THE HOME PAGE, AS SENTENCES.
 *
 * Each is rendered as `<strong>claim</strong> detail`, and with nothing
 * between the two halves three of the five read as run-ons on the live site.
 * Confirmed byte by byte with od -c on 2026-12-30 (PREMIUM-4.5-AUDIT.md §4):
 *
 *   ...input to ranking</strong> it is not among the things a s
 *
 * which a reader meets as "Commission is not an input to ranking it is not
 * among the things a sort can be ordered by."
 *
 * These are the site's load-bearing promises. A promise that reads as a
 * typographical mistake is read as a careless promise.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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
const catalogDist = pathToFileURL(resolve(packageRoot, '../../services/catalog/dist/index.js'));
const { D1OfferStore, importFeedArchive, publishCatalogue } = await import(catalogDist.href);
const { buildFeed, gtin12, product, zipOf } = await import(
  pathToFileURL(resolve(packageRoot, '../../services/catalog/test/fixtures/synthetic-feed.mjs'))
    .href
);

/*
 * A published catalogue, because the home page defers to the exported
 * fallback when there is nothing to show — and the fallback is not the page
 * these rules are rendered on.
 */
const db = createSqliteD1(SCHEMA);
await db
  .prepare('INSERT INTO catalog_merchant (id, name, network, relationship) VALUES (?,?,?,?)')
  .bind('seller', 'Seller', 'test', 'approved')
  .run();
await importFeedArchive(
  zipOf(
    buildFeed([
      product({
        id: 'SKU-1',
        title: 'Fixture Thing',
        price: '10.99 USD',
        salePrice: '',
        gtin: gtin12('100000000001'),
        mpn: 'MPN-1',
        lastUpdated: '2026-11-26T09:00:00.000Z',
        productType: 'Home > Things',
      }),
    ]),
  ),
  new D1OfferStore(db),
  { merchantId: 'seller', sourceFeed: 'test:a', now: new Date('2026-11-26T09:00:00.000Z') },
);
await publishCatalogue(db, { now: new Date('2026-11-27T10:00:00.000Z') });

const home = await handleCatalogPage(new Request('https://honesttotal.com/'), { CATALOG: db }, 'n');
assert.ok(home !== null, 'the home page was not answered by the catalogue handler');
const html = await home.text();

const source = readFileSync(
  fileURLToPath(new URL('../worker/catalog.ts', import.meta.url)),
  'utf8',
);

const RULES = [...source.matchAll(/claim: '([^']*)',\s*\n\s*detail:\s*\n?\s*'([^']*)'/g)].map(
  (match) => ({ claim: match[1], detail: match[2] }),
);

test('the five ranking rules were actually found', () => {
  // The precondition. A regex that matches nothing turns every assertion
  // below into a loop over an empty list.
  assert.equal(RULES.length, 5, `found ${RULES.length} rules, expected 5`);
  assert.ok(html.includes('How we rank'), 'the home page did not render the ranking section');
});

test('the rendered home page joins every rule with a dash', () => {
  const items = [...html.matchAll(/<li><strong>([^<]*)<\/strong>([^<]*)<\/li>/g)];
  assert.equal(items.length, 5, `${items.length} rendered rules on the home page, expected 5`);
  for (const [, claim, rest] of items) {
    assert.ok(
      rest.startsWith(' — '),
      `"${claim}" runs straight into its detail with no punctuation: "${rest.slice(0, 40)}"`,
    );
  }
});

test('no rule runs its two halves together without punctuation', () => {
  const joiner =
    /<strong>\$\{escapeHtml\(rule\.claim\)\}<\/strong> (.) \$\{escapeHtml\(rule\.detail\)\}/.exec(
      source,
    );
  assert.ok(joiner, 'the rule template no longer matches; check how claim and detail are joined');
  assert.equal(
    joiner[1],
    '—',
    'claim and detail are joined by something other than an em dash, so the sentence may run on',
  );
});

test('each rule reads as a sentence once the halves are joined', () => {
  for (const { claim, detail } of RULES) {
    const sentence = `${claim} — ${detail}`;
    // A claim must not already end in punctuation, or the dash doubles up.
    assert.ok(
      !/[.,;:—-]$/.test(claim),
      `the claim already ends in punctuation, so the dash doubles it: "${claim}"`,
    );
    // And the detail must not start with a capital, which would read as a
    // new sentence hanging off a dash.
    assert.ok(
      !/^[A-Z]/.test(detail),
      `the detail starts a new sentence after the dash: "${detail}"`,
    );
    assert.ok(sentence.endsWith('.'), `a rule does not end in a full stop: "${sentence}"`);
  }
});

test('the commission rule still says commission is not an input', () => {
  /*
   * Commission-blind ranking is the claim the whole site is built on. This
   * is not a typography assertion: it is here so that a rewrite of this
   * copy cannot quietly soften it while the punctuation tests stay green.
   */
  const commission = RULES.find((rule) => /commission/i.test(rule.claim));
  assert.ok(commission, 'the commission rule is gone');
  assert.match(commission.claim, /not an input to ranking/);
});
