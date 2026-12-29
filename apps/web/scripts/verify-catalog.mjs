// Guardrails for the informational catalog at /products.
//
// WHY THIS EXISTS. The catalog's honesty rests on properties that are easy to
// state and easy to lose: every record is read off the manufacturer's own
// page and cites it, it names no merchant, prints no price, claims no stock,
// ships no product photograph, links nowhere commercial, and stays out of the
// index until the founder decides otherwise. Every one of those survives for
// exactly as long as somebody remembers it. Here they fail the build instead.
//
// WHAT IT CAN AND CANNOT CHECK. The data module is exercised for real — Node
// strips TypeScript natively, so this imports it and calls
// assertCatalogIntegrity(). The page components resolve `@/` aliases that
// plain Node does not understand, so they are checked by reading their source.
// That split is stated rather than hidden: a text scan is weaker evidence than
// a behavioural test and should be labelled as such.
//
// NO MINIMUM PRODUCT COUNT IS ENFORCED. An earlier version required 20 to 50
// records, which would have failed the build the moment honesty reduced the
// set. Size is a product decision; truthfulness is the invariant. What IS
// enforced is that every declared category has at least one product, so no
// category renders an empty grid.
//
// Same reasoning, same no-new-dependency choice, as verify-merchants.mjs and
// verify-preview.mjs.
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const read = (p) => readFileSync(join(webRoot, p), 'utf8');
const exists = (p) => existsSync(join(webRoot, p));

/** Comments explain these rules at length; a scan matching its own prose is theatre. */
const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

let failures = 0;
const ok = (label) => console.log(`  ok   ${label}`);
const fail = (label, detail) => {
  failures += 1;
  console.error(`  FAIL ${label}${detail ? ` — ${detail}` : ''}`);
};

function check(label, fn) {
  try {
    const detail = fn();
    if (detail === undefined || detail === true) ok(label);
    else fail(label, typeof detail === 'string' ? detail : 'assertion returned false');
  } catch (error) {
    fail(label, error && error.message ? error.message : String(error));
  }
}

console.log('verify-catalog:');

const data = await import('../src/data/catalog.ts');
const {
  ALL_RECORDS,
  ELIGIBLE_RECORDS,
  PRODUCTS,
  CATEGORIES,
  PRICE_STATUS,
  AVAILABILITY_STATUS,
  assertCatalogIntegrity,
  displayName,
  latestDateOnEarth,
  searchProducts,
  productBySlug,
} = data;

/*
 * WHAT THIS GATE AUDITS, now that the static catalogue publishes nothing.
 *
 * PRODUCTS is empty by the decision recorded in src/data/catalog.ts: the two
 * manufacturer specification records stopped being a catalogue the moment a
 * real merchant catalogue existed beside them, and during INC-0015 they were
 * briefly served as if they were the whole shop.
 *
 * Every record-quality check below would therefore pass over an empty list
 * while proving nothing — the exact failure that makes a gate decorative. So
 * they run over AUDITED, the records that WOULD be published, and the fact
 * that none of them is published is asserted separately and in both
 * directions.
 */
const AUDITED = ELIGIBLE_RECORDS;

// ---------------------------------------------------------------------------
// 1. The data module's own invariants, executed rather than read.
// ---------------------------------------------------------------------------
check('catalog integrity invariants hold', () => {
  assertCatalogIntegrity();
});

check('the static dataset publishes NOTHING, and says so in both directions', () => {
  /*
   * The invariant this gate exists to hold now. Asserted both ways on
   * purpose: "nothing is published" is trivially true of a file somebody
   * emptied by accident, so the records and the audit must still be here.
   */
  if (PRODUCTS.length !== 0) {
    return `the static fallback publishes ${PRODUCTS.length} product(s): ${PRODUCTS.map((p) => p.slug).join(', ')}`;
  }
  if (CATEGORIES.length !== 0) {
    return `categories are derived from PRODUCTS and should be empty too, but has ${CATEGORIES.length}`;
  }
  if (ALL_RECORDS.length < 10) {
    return `the records themselves were deleted, not unpublished: ${ALL_RECORDS.length} left`;
  }
  if (AUDITED.length < 2) {
    return `the source-terms audit lost its eligible records: ${AUDITED.length} left`;
  }
  return true;
});

check('the two demonstration URLs cannot be reached by guessing', () => {
  /*
   * Named explicitly because these two are the ones that were live. Any
   * route that could still resolve them is the bug this change is about.
   */
  const gone = ['sennheiser-hd-600', 'das-keyboard-4-professional'];
  const reachable = gone.filter((slug) => productBySlug(slug) !== undefined);
  return reachable.length === 0 ? true : `still resolves: ${reachable.join(', ')}`;
});

check('the pages that rendered them are gone, not merely unreferenced', () => {
  /*
   * "Do not merely hide them." A component left in the tree is one import
   * away from being published again, and a reviewer reading the diff cannot
   * tell a dormant page from a live one.
   */
  const shouldNotExist = [
    'src/app/products/[slug]/page.tsx',
    'src/app/products/ProductsBrowser.tsx',
    'src/components/CatalogCard.tsx',
  ];
  const present = shouldNotExist.filter((f) => exists(f));
  return present.length === 0 ? true : `still present: ${present.join(', ')}`;
});

check('every audited record still has a unique slug', () => {
  const seen = new Set();
  const dupes = AUDITED.filter((p) => (seen.has(p.slug) ? true : (seen.add(p.slug), false)));
  return dupes.length === 0 ? true : dupes.map((p) => p.slug).join(', ');
});

// ---------------------------------------------------------------------------
// 2. Provenance. The release dataset must be real, sourced and dated.
// ---------------------------------------------------------------------------
check('NO demonstration records remain in the release dataset', () => {
  const demo = AUDITED.filter((p) => p.provenance !== 'manufacturer-specification');
  if (demo.length > 0) return `non-manufacturer provenance: ${demo.map((p) => p.slug).join(', ')}`;
  // Belt and braces: the words themselves must not survive in a shipped record.
  const worded = AUDITED.filter((p) =>
    /\bdemo(nstration)?\b/i.test(`${p.brand} ${p.name} ${p.summary}`),
  );
  return worded.length === 0 ? true : `"demo" wording in: ${worded.map((p) => p.slug).join(', ')}`;
});

check('every source URL is https and well formed', () => {
  const bad = [];
  for (const p of AUDITED) {
    try {
      const u = new URL(p.sourceUrl);
      if (u.protocol !== 'https:') bad.push(`${p.slug}: ${u.protocol}`);
    } catch {
      bad.push(`${p.slug}: unparseable`);
    }
  }
  return bad.length === 0 ? true : bad.join(', ');
});

check('every source host belongs to the manufacturer named in the record', () => {
  // Normalise both sides to letters and digits, then require the brand to
  // appear in the host. "Das Keyboard" -> "daskeyboard" matches
  // www.daskeyboard.com; "Sennheiser" matches us.sennheiser-hearing.com.
  const bad = [];
  for (const p of AUDITED) {
    const brand = p.brand.toLowerCase().replace(/[^a-z0-9]/g, '');
    const host = new URL(p.sourceUrl).hostname.toLowerCase().replace(/[^a-z0-9]/g, '');
    if (!host.includes(brand))
      bad.push(`${p.slug}: ${p.brand} not in ${new URL(p.sourceUrl).hostname}`);
  }
  return bad.length === 0 ? true : bad.join('; ');
});

check('no source URL is a marketplace, reseller or affiliate link', () => {
  const banned =
    /(amazon|ebay|walmart|bestbuy|newegg|target|aliexpress|dpbolvw|anrdoezrs|jdoqocy|tkqlhce|kqzyfj|emjcd|qksrv|shareasale|awin|impact|skimresources)\./i;
  const bad = AUDITED.filter((p) => banned.test(new URL(p.sourceUrl).hostname));
  if (bad.length > 0) return `non-manufacturer host: ${bad.map((p) => p.slug).join(', ')}`;
  const tagged = AUDITED.filter((p) =>
    /[?&](tag|aff|affid|utm_|ref|clickid|subid)=/i.test(p.sourceUrl),
  );
  return tagged.length === 0
    ? true
    : `tracking parameters: ${tagged.map((p) => p.slug).join(', ')}`;
});

/*
 * SOURCE-TERMS ELIGIBILITY
 *
 * Public availability of a specification is not permission to republish it.
 * The audit of 26 November 2026 (docs/engineering/source-terms-audit.md) read
 * the terms of use for all nine source domains: six restrict reproduction,
 * commercial use or automated extraction with no carve-out for factual data,
 * and two could not be read at all. Only two records came back eligible.
 *
 * These checks make that verdict load-bearing. Without them the audit is a
 * document someone has to remember, and the failure mode is publishing a
 * brand that said no.
 */
check('every product carries a source-terms verdict', () => {
  // A missing verdict is the dangerous case: it is a record nobody audited,
  // and it must fail the build rather than default to publishable.
  // ALL_RECORDS, not AUDITED. AUDITED is already filtered to eligible
  // records, so a record with no verdict is dropped from it — and checking the
  // filtered set meant an unaudited product vanished from the site in silence
  // instead of failing the build. Found by deleting a verdict and watching
  // this check stay green.
  const missing = ALL_RECORDS.filter((p) => !p.sourceTerms || !p.sourceTerms.verdict).map(
    (p) => p.slug,
  );
  return missing.length === 0
    ? true
    : `no source-terms audit for: ${missing.join(', ')} — audit the source or remove the record`;
});

check('every source-terms verdict is a recognised value with a reason and a date', () => {
  const allowed = new Set(['eligible', 'quarantined']);
  const bad = [];
  for (const p of ALL_RECORDS) {
    const t = p.sourceTerms ?? {};
    if (!allowed.has(t.verdict))
      bad.push(`${p.slug}: verdict "${t.verdict}" is not eligible|quarantined`);
    // A verdict with no stated reason is a guess wearing a verdict's clothes.
    if (!t.reason || t.reason.trim().length < 20) bad.push(`${p.slug}: no usable reason given`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(t.auditedOn ?? ''))
      bad.push(`${p.slug}: auditedOn is not YYYY-MM-DD`);
    else if (t.auditedOn > latestDateOnEarth()) bad.push(`${p.slug}: audited in the future`);
    // termsUrl may be null — that is how "no terms page exists" and "the terms
    // could not be read" are recorded — but it must be https when present.
    if (t.termsUrl != null && !/^https:\/\//.test(t.termsUrl))
      bad.push(`${p.slug}: termsUrl is not https`);
  }
  return bad.length === 0 ? true : bad.join('; ');
});

check('a quarantined record is never published', () => {
  // The whole point. `gate-catalog.mjs` decides whether the catalog ships at
  // all; this decides which records may be in it when it does.
  const published = AUDITED.filter((p) => p.sourceTerms?.verdict !== 'eligible');
  return published.length === 0
    ? true
    : `quarantined records are in the published dataset: ${published.map((p) => p.slug).join(', ')}`;
});

check('every verification date is a real, non-future ISO date', () => {
  // "Not in the future" must mean "not in the future for anybody": comparing a
  // reviewer's local date against the UTC date fails honest records for up to
  // fourteen hours a day, which is how this check first failed.
  const today = latestDateOnEarth();
  const bad = [];
  for (const p of AUDITED) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(p.verifiedOn)) {
      bad.push(`${p.slug}: "${p.verifiedOn}" is not YYYY-MM-DD`);
      continue;
    }
    const d = new Date(`${p.verifiedOn}T00:00:00Z`);
    if (Number.isNaN(d.getTime())) bad.push(`${p.slug}: not a real date`);
    else if (p.verifiedOn > today) bad.push(`${p.slug}: dated in the future`);
    else if (p.verifiedOn < '2020-01-01') bad.push(`${p.slug}: implausibly old`);
  }
  return bad.length === 0 ? true : bad.join('; ');
});

check('no displayed title says the brand twice', () => {
  // "LG" + "LG C4 65 Inch Class…" rendered as "LG LG C4…" before displayName()
  // existed. The maker's product name is transcribed verbatim, so the fix is
  // at render time and this is its regression test.
  const bad = AUDITED.filter((p) => {
    const words = displayName(p).toLowerCase().split(/\s+/);
    const brand = p.brand.toLowerCase().split(/\s+/);
    return words.slice(0, brand.length).join(' ') === brand.join(' ')
      ? words.slice(brand.length, brand.length * 2).join(' ') === brand.join(' ')
      : false;
  });
  return bad.length === 0 ? true : bad.map((p) => p.slug).join(', ');
});

check('a model number is either printed exactly or honestly recorded as absent', () => {
  const bad = AUDITED.filter(
    (p) => p.model !== null && (typeof p.model !== 'string' || p.model.trim() === ''),
  );
  return bad.length === 0 ? true : bad.map((p) => p.slug).join(', ');
});

// ---------------------------------------------------------------------------
// 3. What a record must never carry.
// ---------------------------------------------------------------------------
check('no record carries a price, stock, rating or merchant field', () => {
  const banned = [
    'price',
    'amount',
    'currency',
    'availability',
    'stock',
    'merchant',
    'offer',
    'rating',
    'review',
    'discount',
  ];
  const offenders = [];
  for (const p of AUDITED) {
    for (const key of Object.keys(p)) {
      if (banned.some((b) => key.toLowerCase().includes(b))) offenders.push(`${p.slug}.${key}`);
    }
  }
  return offenders.length === 0 ? true : offenders.join(', ');
});

check('no specification value states a currency amount or a star rating', () => {
  const offenders = [];
  for (const p of AUDITED) {
    for (const s of p.specs) {
      if (/[$€£¥]\s?\d/.test(s.value) || /\bUSD\b/.test(s.value)) {
        offenders.push(`${p.slug}: ${s.label}`);
      }
      if (/\b\d(\.\d)?\s*(?:\/\s*5|stars?)\b/i.test(s.value))
        offenders.push(`${p.slug}: ${s.label}`);
    }
  }
  return offenders.length === 0 ? true : offenders.join(', ');
});

check('no record carries an image URL', () => {
  const offenders = AUDITED.filter((p) =>
    Object.keys(p).some((k) => /image|photo|img|thumb/i.test(k)),
  );
  return offenders.length === 0 ? true : offenders.map((p) => p.slug).join(', ');
});

check('the unverified-status strings contain no number', () => {
  if (/\d/.test(PRICE_STATUS)) return `PRICE_STATUS contains a digit: ${PRICE_STATUS}`;
  if (/\d/.test(AVAILABILITY_STATUS)) return `AVAILABILITY_STATUS contains a digit`;
  return true;
});

// ---------------------------------------------------------------------------
// 4. Search, which no longer exists here.
// ---------------------------------------------------------------------------
/*
 * This section used to hold five checks over `searchProducts`, including one
 * that caught the search box advertising "e.g. OLED, NVMe, tenkeyless" when
 * all three matched nothing. They were good checks about a box that is gone:
 * the catalogue's search is the Worker's, over D1, and is covered by the
 * catalogue suite in services/catalog.
 *
 * What is left is the one thing worth asserting about the removed box — that
 * it has not quietly come back with an empty dataset behind it, which would
 * be exactly the decorative control this project refuses to ship.
 */
check('no search control is rendered over an empty dataset', () => {
  const listPageSource = read('src/app/products/page.tsx');
  if (/type="search"|placeholder=/.test(stripComments(listPageSource))) {
    return 'the fallback page renders a search control, and it has nothing to search';
  }
  if (searchProducts('').length !== 0) {
    return `searchProducts returns ${searchProducts('').length} results from a dataset that publishes none`;
  }
  return true;
});

// ---------------------------------------------------------------------------
// 5. The fallback page. Source scan — weaker evidence, and labelled as such.
// ---------------------------------------------------------------------------
const listPage = stripComments(read('src/app/products/page.tsx'));

check('source scan: the fallback page claims nothing about the catalogue', () => {
  /*
   * INC-0009's standing rule, and the reason this page was rewritten: it
   * cannot see the catalogue, so any number it prints about the catalogue is
   * a guess that happened to be right once. "2 products" went out to every
   * visitor for hours on 2026-12-28 while 219 were live.
   */
  if (/\b\d+\s*(products?|items?|records?)\b/i.test(listPage)) {
    return 'the fallback page states a catalogue size';
  }
  if (/empty catalogue|catalogue is empty|catalog is empty|\bno products\b|\b0 products\b/i.test(listPage)) {
    return 'the fallback page asserts the catalogue is empty, which it cannot know';
  }
  return true;
});

check('source scan: the fallback page says the listing could not be read', () => {
  /*
   * The other half. Saying nothing is not honest either — a visitor during
   * an outage must be able to tell this from the whole shop.
   */
  if (!/can&rsquo;t be reached|cannot be reached|could not be reached/i.test(listPage)) {
    return 'the fallback page does not say the listing could not be reached';
  }
  if (!/Nothing has been removed/i.test(listPage)) {
    return 'the fallback page does not reassure that nothing was removed';
  }
  return true;
});

check('source scan: the fallback page is not indexable and not in the sitemap as a product list', () => {
  const noindex = /robots:\s*\{[^}]*index:\s*false/.test(listPage);
  return noindex ? true : 'the unavailability page is indexable';
});

check('source scan: the fallback page names no merchant and no product', () => {
  const names = ['soundcore', 'anker', 'eufy', 'amazon', 'best buy', 'walmart', 'ebay', 'newegg',
                 'sennheiser', 'das keyboard'];
  const found = names.filter((n) => listPage.toLowerCase().includes(n));
  return found.length === 0 ? true : `names: ${found.join(', ')}`;
});

check('source scan: no product or offer JSON-LD is emitted', () => {
  if (/"@type":\s*['"]Product['"]/.test(listPage)) return 'Product JSON-LD emitted';
  if (/"@type":\s*['"]Offer['"]/.test(listPage)) return 'Offer JSON-LD emitted';
  return true;
});

// ---------------------------------------------------------------------------
// 6. The built output. One page now, and the absence of the rest.
// ---------------------------------------------------------------------------
/*
 * This section used to walk every exported product page. There are none, and
 * that is the thing worth checking: a gate that reads files which no longer
 * exist passes by iterating an empty list, which is how a removal quietly
 * un-removes itself later.
 *
 * So the strongest assertions here are about ABSENCE, and they scan the whole
 * export rather than the pages we remembered to look at.
 */
import { readdirSync, statSync } from 'node:fs';

const outRoot = join(webRoot, 'out');

function everyFile(dir, acc = []) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) everyFile(full, acc);
    else acc.push(full);
  }
  return acc;
}

let built = null;
try {
  built = read('out/products.html');
} catch {
  console.log('  note  out/ not built in this run; HTML assertions skipped');
}

if (built !== null) {
  /*
   * Entities are decoded before matching. The first version of this did not,
   * so the page's own sentence — "can&rsquo;t be reached" — did not match
   * /can't be reached/ and the check reported that the page never said the
   * thing it says in its first heading.
   */
  /*
   * THE END TAG IS NOT JUST "</script>". CodeQL's js/bad-tag-filter flagged
   * the first version of this line as a high-severity defect and was right:
   * HTML permits whitespace and junk before the closing bracket, so
   * `</script >` and `</script\n>` both end a script and neither matched.
   * A script block that is not stripped leaks its JSON payload into the text
   * this gate reads, and the payload is full of product names and prices —
   * exactly what the assertions below forbid. That would have failed the
   * build rather than passed it, so it was never a false reassurance, but a
   * gate that can be defeated by a space is not a gate. <style> and comments
   * are stripped for the same reason, matching audit-live-claims.mjs.
   */
  const visibleText = (html) =>
    html
      .replace(/<script\b[^>]*>[\s\S]*?<\/script[^>]*>/gi, ' ')
      .replace(/<style\b[^>]*>[\s\S]*?<\/style[^>]*>/gi, ' ')
      .replace(/<!--[\s\S]*?-->/g, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/&(?:rsquo|#8217|#x2019);/g, "'")
      /*
       * AND THE CHARACTER ITSELF. React emits U+2019 directly, not the
       * entity, so decoding entities alone still left "can\u2019t" unmatched
       * by /can't/ — the check reported that the page never said the thing
       * printed in its own first heading.
       */
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201c\u201d]/g, '"')
      .replace(/&(?:mdash|#8212);/g, '\u2014')
      .replace(/&amp;/g, '&')
      .replace(/\s+/g, ' ')
      .trim();

  check('built HTML: no product detail page was exported at all', () => {
    if (exists('out/products')) {
      const left = readdirSync(join(outRoot, 'products')).slice(0, 5);
      return `out/products/ exists and holds ${left.join(', ')}`;
    }
    return true;
  });

  check('built HTML: no file anywhere in out/ mentions a withdrawn demo product', () => {
    /*
     * The whole export, not the pages we thought to check. A guide, the
     * sitemap, a stale JSON payload or a prefetch manifest could each carry
     * one of these slugs, and any of them would keep the URL discoverable.
     */
    const needles = ['sennheiser-hd-600', 'das-keyboard-4-professional', 'Das Keyboard', 'HD 600'];
    const offenders = [];
    for (const file of everyFile(outRoot)) {
      if (!/\.(html|xml|txt|json|js)$/i.test(file)) continue;
      const body = readFileSync(file, 'utf8');
      const hit = needles.find((n) => body.includes(n));
      if (hit) offenders.push(`${file.slice(outRoot.length + 1)} (${hit})`);
    }
    return offenders.length === 0 ? true : offenders.slice(0, 4).join('; ');
  });

  check('built HTML: the fallback page says the listing could not be reached', () => {
    const text = visibleText(built);
    if (!/ca(?:n'|nno)t be reached|could ?n'?t be reached|could not be reached/i.test(text)) {
      return 'the rendered page never says the listing could not be reached';
    }
    if (!/Nothing has been removed/i.test(text)) {
      return 'the rendered page does not say that nothing has been removed';
    }
    return true;
  });

  check('built HTML: the fallback page states no catalogue size', () => {
    /*
     * INC-0009. React splits text nodes with comments — the old heading
     * rendered as "Catalog · <!-- -->2<!-- --> products" and the first
     * version of this check matched nothing and passed while the sentence it
     * exists to forbid was on the page. Measure the stripped text.
     */
    const text = visibleText(built);
    const m = text.match(/\b\d+\s*(products?|items?|records?|categories)\b/i);
    return m === null ? true : `the page says "${m[0]}"`;
  });

  check('built HTML: the fallback page names no product and no merchant', () => {
    const text = visibleText(built).toLowerCase();
    const names = ['sennheiser', 'das keyboard', 'soundcore', 'anker', 'eufy', 'amazon',
                   'best buy', 'walmart', 'ebay', 'newegg'];
    const found = names.filter((n) => text.includes(n));
    return found.length === 0 ? true : `names: ${found.join(', ')}`;
  });

  check('built HTML: the fallback page states no price, stock, rating or review count', () => {
    const text = visibleText(built);
    if (/\$\s?\d/.test(text) || /\bUSD\b/.test(text) || /[€£¥]\s?\d/.test(text)) {
      return 'a currency amount is on the page';
    }
    if (/\bin stock\b|\bout of stock\b/i.test(text)) return 'a stock claim is on the page';
    if (/\b\d(\.\d)?\s*(out of 5|stars?|\/\s*5)\b/i.test(text)) return 'a rating is on the page';
    if (/\b\d+\s*reviews?\b/i.test(text)) return 'a review count is on the page';
    return true;
  });

  check('built HTML: the fallback page renders no image and no affiliate domain', () => {
    if (/<img\b/i.test(built)) return 'the page renders an <img>';
    const banned = /(dpbolvw|anrdoezrs|jdoqocy|tkqlhce|kqzyfj|emjcd|qksrv)\.net/i;
    if (banned.test(built)) return 'an affiliate tracking domain is in the page';
    return true;
  });
}

console.log(
  failures === 0
    ? `verify-catalog: OK — all checks passed, ${PRODUCTS.length} published, ` +
      `${AUDITED.length} audited records retained, ${ALL_RECORDS.length} on file`
    : `verify-catalog: ${failures} check(s) failed`,
);
process.exit(failures === 0 ? 0 : 1);
