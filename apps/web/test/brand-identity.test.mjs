/*
 * THE BRAND, ASSERTED ON BOTH RENDERERS AND ON THE FILES THEMSELVES.
 *
 * Production was measured on 2026-12-30 at 03:30Z (PREMIUM-4.5-AUDIT.md §1):
 * /favicon.ico 404, /apple-touch-icon.png 404, /manifest.webmanifest 404, and
 * not one rel="icon" in any document. /icon.svg answered 200 and nothing
 * pointed at it. That is the whole failure — not a missing file, a missing
 * declaration — so these assertions are mostly about the <head>.
 *
 * Three drifts are possible here and each has its own assertion:
 *
 *   1. The Worker head and the Next layout disagree, so the icon changes when
 *      a visitor clicks "Products". Both are read and compared.
 *   2. A link points at a file nobody committed. Every referenced path is
 *      resolved on disk and its magic bytes are checked, because a 0-byte or
 *      HTML-404 placeholder would satisfy existsSync and fail in a browser.
 *   3. The sharing card grows a catalogue fact. INC-0009 is what that costs:
 *      a committed PNG cannot be kept in step with a live catalogue, so the
 *      text around it is held to facts that do not expire.
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const read = (rel) => readFileSync(fileURLToPath(new URL(rel, import.meta.url)));
const text = (rel) => read(rel).toString('utf8');

const worker = text('../worker/catalog.ts');
const layout = text('../src/app/layout.tsx');
const iconSvg = text('../src/app/icon.svg');
const share = text('../src/lib/share.ts');
const manifest = JSON.parse(text('../public/manifest.webmanifest'));

/** Every path the two renderers ask a browser to fetch. */
const DECLARED_ASSETS = [
  '/favicon.ico',
  '/apple-touch-icon.png',
  '/icon-192.png',
  '/icon-512.png',
  '/og-default.png',
  '/manifest.webmanifest',
];

/* ------------------------------------------------------------- the files -- */

test('every declared brand asset is committed and is what it claims to be', () => {
  // `icon.svg` is the app-router file convention, so it lives in src/app and
  // is emitted at /icon.svg; everything else is copied verbatim from public/.
  assert.ok(iconSvg.startsWith('<svg'), 'icon.svg is not an SVG');

  for (const path of DECLARED_ASSETS) {
    const bytes = read(`../public${path}`);
    assert.ok(bytes.length > 0, `${path} is empty`);
    if (path.endsWith('.png')) {
      // \x89PNG\r\n\x1a\n — the signature, not the extension.
      assert.deepEqual(
        [...bytes.subarray(0, 8)],
        [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a],
        `${path} does not begin with the PNG signature`,
      );
    }
    if (path.endsWith('.ico')) {
      // reserved=0, type=1 (icon), then the image count.
      assert.equal(bytes.readUInt16LE(0), 0, 'favicon.ico reserved field');
      assert.equal(bytes.readUInt16LE(2), 1, 'favicon.ico is not type "icon"');
      assert.ok(bytes.readUInt16LE(4) >= 3, 'favicon.ico carries fewer than three sizes');
    }
  }
});

test('the sharing card is the 1200x630 the metadata promises', () => {
  const bytes = read('../public/og-default.png');
  // IHDR is always the first chunk: 8 signature bytes, 4 length, 4 type, then
  // width and height as big-endian 32-bit integers.
  assert.equal(bytes.subarray(12, 16).toString('ascii'), 'IHDR');
  assert.equal(bytes.readUInt32BE(16), 1200, 'og-default.png width');
  assert.equal(bytes.readUInt32BE(20), 630, 'og-default.png height');
});

test('the app icons are square and the size their filename claims', () => {
  for (const [path, size] of [
    ['../public/apple-touch-icon.png', 180],
    ['../public/icon-192.png', 192],
    ['../public/icon-512.png', 512],
  ]) {
    const bytes = read(path);
    assert.equal(bytes.readUInt32BE(16), size, `${path} width`);
    assert.equal(bytes.readUInt32BE(20), size, `${path} height`);
  }
});

/* ------------------------------------------------------- the worker head -- */

test('the worker head declares the icons, the manifest and both theme colours', () => {
  for (const fragment of [
    '<link rel="icon" href="/icon.svg" type="image/svg+xml">',
    '<link rel="icon" href="/favicon.ico"',
    '<link rel="apple-touch-icon" href="/apple-touch-icon.png">',
    '<link rel="manifest" href="/manifest.webmanifest">',
    'content="#fafaf5"',
    'content="#092c25"',
  ]) {
    assert.ok(worker.includes(fragment), `worker head is missing: ${fragment}`);
  }
  // Both theme colours must be scheme-keyed, or one of them simply wins.
  assert.ok(worker.includes('media="(prefers-color-scheme:light)"'));
  assert.ok(worker.includes('media="(prefers-color-scheme:dark)"'));
  // BRAND_HEAD has to be interpolated, not merely declared.
  assert.ok(worker.includes('${BRAND_HEAD}'), 'BRAND_HEAD is never rendered');
});

test('the worker head ships a large sharing card, not a summary square', () => {
  assert.ok(worker.includes('${SHARE_CARD}'), 'SHARE_CARD is never rendered');
  assert.ok(worker.includes('content="summary_large_image"'));
  assert.ok(
    !worker.includes('name="twitter:card" content="summary"'),
    'twitter:card is still the small summary card, which centre-crops a 1200x630 image',
  );
  for (const fragment of [
    'property="og:image"',
    'property="og:image:width" content="1200"',
    'property="og:image:height" content="630"',
    'property="og:image:alt"',
    'name="twitter:image"',
  ]) {
    assert.ok(worker.includes(fragment), `sharing card is missing: ${fragment}`);
  }
});

test('the sharing image is an absolute URL on this origin', () => {
  // A relative og:image is resolved by some platforms and dropped by others.
  assert.ok(
    worker.includes('const SHARE_IMAGE = `${ORIGIN}/og-default.png`;'),
    'the worker builds its sharing image URL some other way',
  );
  assert.ok(
    share.includes("export const SHARE_IMAGE = 'https://honesttotal.com/og-default.png';"),
    'the Next pages build their sharing image URL some other way',
  );
  assert.ok(
    layout.includes("from '@/lib/share'"),
    'the layout no longer takes its sharing image from the shared module',
  );
});

/* -------------------------------------------------------- the next pages -- */

test('the Next pages declare the same icon set as the worker', () => {
  for (const fragment of [
    "{ url: '/icon.svg', type: 'image/svg+xml' }",
    "{ url: '/favicon.ico'",
    "apple: '/apple-touch-icon.png'",
    "manifest: '/manifest.webmanifest'",
  ]) {
    assert.ok(layout.includes(fragment), `Next layout is missing: ${fragment}`);
  }
  assert.ok(layout.includes('url: SHARE_IMAGE'), 'the layout openGraph has no image');
  assert.ok(share.includes('export const SHARE:'), 'no openGraph spread is exported');
  assert.ok(share.includes('export const SHARE_TWITTER:'), 'no twitter spread is exported');
});

test('both renderers paint the browser chrome the same two colours', () => {
  /*
   * Next 14 emits theme-color from `viewport`, not from `metadata`; the
   * Worker writes the tags by hand. Different mechanisms, so the values are
   * compared rather than the code.
   */
  for (const colour of ['#fafaf5', '#092c25']) {
    assert.ok(layout.includes(`color: '${colour}'`), `Next viewport is missing ${colour}`);
    assert.ok(worker.includes(`content="${colour}"`), `worker head is missing ${colour}`);
  }
  assert.ok(layout.includes('export const viewport: Viewport'), 'no viewport export');
});

test('every page that declares its own openGraph still carries the image', () => {
  /*
   * Next REPLACES `openGraph` rather than merging it with the layout's, so a
   * page that sets a sharing title and description silently discards the
   * image. Measured on the build of 2026-12-30: twenty-five of twenty-six
   * exported pages had no og:image, and the twenty-sixth only because it is
   * the one page that declares no openGraph of its own.
   *
   * This reads source rather than out/, deliberately: out/ exists only after
   * a build, and a test that silently skips when its input is missing is how
   * a whole suite goes green over nothing.
   */
  const pages = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${entry.name}`;
      if (entry.isDirectory()) walk(path);
      else if (entry.name === 'page.tsx') pages.push(path);
    }
  };
  walk(fileURLToPath(new URL('../src/app', import.meta.url)));
  assert.ok(pages.length >= 20, `only ${pages.length} pages found; the walk is wrong`);

  const offenders = [];
  for (const path of pages) {
    const source = readFileSync(path, 'utf8');
    if (!source.includes('openGraph: {')) continue;
    if (!source.includes('...SHARE,')) offenders.push(path);
  }
  assert.deepEqual(offenders, [], 'these pages declare openGraph without spreading SHARE');
});

/* ------------------------------------------------------------ the claims -- */

test('nothing around the sharing card states a catalogue fact', () => {
  /*
   * The card is a committed file. Anything it asserts is frozen at the moment
   * it was rendered, so it may carry only claims that do not expire: the
   * name, the promise, and the ranking rule. A count, a price, a merchant
   * name or a comparison claim would be true until the next import run.
   */
  const claims = [
    manifest.description,
    manifest.name,
    ...[...worker.matchAll(/og:image:alt" content="([^"]*)"/g)].map((m) => m[1]),
    ...[...worker.matchAll(/twitter:image:alt" content="([^"]*)"/g)].map((m) => m[1]),
  ];
  assert.ok(claims.length >= 3, 'no sharing text was found to check');
  for (const claim of claims) {
    assert.ok(!/\d/.test(claim), `sharing text states a number, which will expire: ${claim}`);
    assert.ok(
      !/\b(compare|comparison|cheapest|lowest|best price|free shipping)\b/i.test(claim),
      `sharing text makes a commercial claim the catalogue may not support: ${claim}`,
    );
  }
});

/* ------------------------------------------------------------- the mark --- */

test('the inline mark and the icon file draw the same gem', () => {
  /*
   * Three surfaces draw this shape: the <svg> inlined in the Worker header,
   * src/app/icon.svg, and the Python generator that renders the rasters. The
   * two vectors are compared path by path here; the generator is compared by
   * the coordinates it shares with them.
   */
  const paths = [
    'M11.5 6.5h9l7 7.5h-23z',
    'M4.5 14h23L16 26.5z',
    'M11.1 14 16 26.5M20.9 14 16 26.5',
  ];
  for (const d of paths) {
    assert.ok(worker.includes(d), `the worker's inline mark is missing path: ${d}`);
    assert.ok(iconSvg.includes(d), `icon.svg is missing path: ${d}`);
  }
  const generator = text('../scripts/brand/render-brand-assets.py');
  assert.ok(generator.includes('(11.5, 6.5), (20.5, 6.5), (27.5, 14.0), (4.5, 14.0)'));
  assert.ok(generator.includes('(4.5, 14.0), (27.5, 14.0), (16.0, 26.5)'));
});

test('the mark is hidden from assistive technology, and the wordmark is not', () => {
  // The anchor already says "HonestTotal"; a labelled mark inside it reads
  // the brand twice.
  assert.ok(worker.includes('class="ht-mark" viewBox="0 0 32 32" width="26" height="26"'));
  assert.ok(worker.includes('aria-hidden="true" focusable="false"'));
  assert.ok(
    worker.includes('${BRAND_MARK}<span>HonestTotal</span>'),
    'the header no longer pairs the mark with the wordmark',
  );
});

/* ---------------------------------------------------------- the manifest -- */

test('the manifest is installable and every icon it lists exists', () => {
  assert.equal(manifest.name, 'HonestTotal');
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.background_color, '#092c25');
  assert.equal(manifest.theme_color, '#092c25');

  const maskable = manifest.icons.filter((icon) => icon.purpose === 'maskable');
  assert.ok(maskable.length >= 1, 'no maskable icon: Android will draw its own white plate');

  for (const icon of manifest.icons) {
    if (icon.src === '/icon.svg') {
      assert.ok(iconSvg.length > 0);
      continue;
    }
    const stats = statSync(fileURLToPath(new URL(`../public${icon.src}`, import.meta.url)));
    assert.ok(stats.size > 0, `${icon.src} is empty`);
  }
});
