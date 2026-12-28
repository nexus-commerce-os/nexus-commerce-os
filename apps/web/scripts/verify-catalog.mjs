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
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const webRoot = resolve(here, '..');
const read = (p) => readFileSync(join(webRoot, p), 'utf8');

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

// ---------------------------------------------------------------------------
// 1. The data module's own invariants, executed rather than read.
// ---------------------------------------------------------------------------
check('catalog integrity invariants hold', () => {
  assertCatalogIntegrity();
});

check('every category has at least one product (no empty grid)', () => {
  const empty = CATEGORIES.filter(
    (c) => PRODUCTS.filter((p) => p.categorySlug === c.slug).length === 0,
  );
  return empty.length === 0 ? true : `empty: ${empty.map((c) => c.slug).join(', ')}`;
});

check('every published category is populated, and none is published empty', () => {
  // This check used to name all five declared categories. It cannot any more,
  // and the reason is the point: three of them (televisions, storage, laptops)
  // have no eligible product after the 26 November source-terms audit, so
  // publishing them would render an empty grid and a filter that never
  // narrows. CATEGORIES is now DERIVED from what is publishable, and what must
  // be asserted is the invariant — every published category has products —
  // rather than a count that was only true of one dataset.
  const bare = CATEGORIES.filter(
    (c) => PRODUCTS.filter((p) => p.categorySlug === c.slug).length === 0,
  );
  if (bare.length > 0) return `published but empty: ${bare.map((c) => c.slug).join(', ')}`;
  // Every published product's category must itself be published, or a detail
  // page links to a category page that does not exist.
  const orphans = PRODUCTS.filter((p) => !CATEGORIES.some((c) => c.slug === p.categorySlug));
  if (orphans.length > 0)
    return `product in an unpublished category: ${orphans.map((p) => p.slug).join(', ')}`;
  return CATEGORIES.length > 0 ? true : 'no category is publishable at all';
});

check('product slugs are unique', () => {
  const seen = new Set();
  const dupes = PRODUCTS.filter((p) => (seen.has(p.slug) ? true : (seen.add(p.slug), false)));
  return dupes.length === 0 ? true : dupes.map((p) => p.slug).join(', ');
});

check('every product slug resolves back to its record', () => {
  const broken = PRODUCTS.filter((p) => productBySlug(p.slug)?.slug !== p.slug);
  return broken.length === 0 ? true : broken.map((p) => p.slug).join(', ');
});

// ---------------------------------------------------------------------------
// 2. Provenance. The release dataset must be real, sourced and dated.
// ---------------------------------------------------------------------------
check('NO demonstration records remain in the release dataset', () => {
  const demo = PRODUCTS.filter((p) => p.provenance !== 'manufacturer-specification');
  if (demo.length > 0) return `non-manufacturer provenance: ${demo.map((p) => p.slug).join(', ')}`;
  // Belt and braces: the words themselves must not survive in a shipped record.
  const worded = PRODUCTS.filter((p) =>
    /\bdemo(nstration)?\b/i.test(`${p.brand} ${p.name} ${p.summary}`),
  );
  return worded.length === 0 ? true : `"demo" wording in: ${worded.map((p) => p.slug).join(', ')}`;
});

check('every source URL is https and well formed', () => {
  const bad = [];
  for (const p of PRODUCTS) {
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
  for (const p of PRODUCTS) {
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
  const bad = PRODUCTS.filter((p) => banned.test(new URL(p.sourceUrl).hostname));
  if (bad.length > 0) return `non-manufacturer host: ${bad.map((p) => p.slug).join(', ')}`;
  const tagged = PRODUCTS.filter((p) =>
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
  // ALL_RECORDS, not PRODUCTS. PRODUCTS is already filtered to eligible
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
  const published = PRODUCTS.filter((p) => p.sourceTerms?.verdict !== 'eligible');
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
  for (const p of PRODUCTS) {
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
  const bad = PRODUCTS.filter((p) => {
    const words = displayName(p).toLowerCase().split(/\s+/);
    const brand = p.brand.toLowerCase().split(/\s+/);
    return words.slice(0, brand.length).join(' ') === brand.join(' ')
      ? words.slice(brand.length, brand.length * 2).join(' ') === brand.join(' ')
      : false;
  });
  return bad.length === 0 ? true : bad.map((p) => p.slug).join(', ');
});

check('a model number is either printed exactly or honestly recorded as absent', () => {
  const bad = PRODUCTS.filter(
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
  for (const p of PRODUCTS) {
    for (const key of Object.keys(p)) {
      if (banned.some((b) => key.toLowerCase().includes(b))) offenders.push(`${p.slug}.${key}`);
    }
  }
  return offenders.length === 0 ? true : offenders.join(', ');
});

check('no specification value states a currency amount or a star rating', () => {
  const offenders = [];
  for (const p of PRODUCTS) {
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
  const offenders = PRODUCTS.filter((p) =>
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
// 4. Search behaviour.
// ---------------------------------------------------------------------------
check('search returns everything for an empty query and narrows for a real one', () => {
  if (searchProducts('').length !== PRODUCTS.length) return 'empty query did not return all';
  if (searchProducts('   ').length !== PRODUCTS.length)
    return 'whitespace query did not return all';
  // Derived from the published data rather than hard-coded: this check used
  // 'OLED', which matched the LG television until that record was quarantined.
  // A fixture that names a specific product goes stale the moment the dataset
  // changes, and a stale search test is worse than none.
  const needle = PRODUCTS[0].brand;
  const narrowed = searchProducts(needle);
  if (narrowed.length === 0) return `"${needle}" is in the data but matched nothing`;
  if (PRODUCTS.length > 1 && narrowed.length >= PRODUCTS.length)
    return `"${needle}" did not narrow the set`;
  if (searchProducts('zzzzzznothing').length !== 0) return 'a nonsense query matched something';
  return true;
});

check('every query the search box suggests actually returns something', () => {
  // WHY. The placeholder read "e.g. OLED, NVMe, tenkeyless". Those terms
  // matched the LG television, the Samsung SSD and a keyboard — all three
  // quarantined by the source-terms audit. Measured on production after the
  // deploy: OLED 0 results, NVMe 0, tenkeyless 0. The search worked perfectly;
  // it was the box's own advice that matched nothing, which is the same
  // dishonesty as a decorative control and is not caught by testing search.
  const source = read('src/app/products/ProductsBrowser.tsx');

  // A hard-coded literal is the failure mode, so refuse one outright rather
  // than checking whatever it happens to say today.
  const literal = source.match(/placeholder="e\.g\.([^"]*)"/);
  if (literal) {
    return `the placeholder hard-codes examples ("e.g.${literal[1]}") — derive them from PRODUCTS instead`;
  }

  // And assert the derived hints really do match, so the deriving function
  // cannot quietly start producing dead terms either.
  const hints = [...new Set(PRODUCTS.map((p) => p.brand))].slice(0, 3);
  const dead = hints.filter((h) => searchProducts(h).length === 0);
  return dead.length === 0
    ? true
    : `the search box would suggest terms that match nothing: ${dead.join(', ')}`;
});

check('search matches whole words, not letters inside other words', () => {
  // ORIGINALLY: "actively cooled" contains the letters o-l-e-d, so a substring
  // search returned laptops for "OLED". That fixture died when the television
  // and the laptop were both quarantined by the source-terms audit, so the
  // same property is now asserted against the published data instead. A
  // fixture naming one product goes stale the moment eligibility changes, and
  // a stale search test is worse than no search test.
  //
  // "open" appears in the HD 600 as a whole word. "pen" sits inside it and is
  // not a word of its own, so a substring search returns the HD 600 for "pen"
  // while a whole-word search returns nothing.
  const inner = searchProducts('pen');
  if (inner.length > 0) {
    return `"pen" matched inside a word: ${inner.map((p) => p.slug).join(', ')}`;
  }

  const whole = /\bopen\b/i;
  const hits = searchProducts('open');
  if (hits.length === 0) return '"open" is in the published data but matched nothing';
  // "open" is legitimately in the name and the summary, not only the specs —
  // the HD 600 is an "Open-Back" headphone. A hit is wrong only if the word
  // appears nowhere in that record as a whole word.
  const wrong = hits.filter(
    (p) =>
      !whole.test(p.name) &&
      !whole.test(p.summary) &&
      !p.specs.some((x) => whole.test(x.value) || whole.test(x.label)),
  );
  if (wrong.length > 0) {
    return `"open" matched a record that does not contain it: ${wrong.map((p) => p.slug).join(', ')}`;
  }

  const prefix = PRODUCTS[0].brand.slice(0, 5).toLowerCase();
  if (searchProducts(prefix).length === 0) return `prefix query "${prefix}" matched nothing`;
  // Two tokens that never co-occur must match nothing, whatever the dataset.
  if (searchProducts('open 104-key').length !== 0) {
    return 'two tokens from different products matched something';
  }
  return true;
});

check('search finds a product by its brand and by its model number', () => {
  const withModel = PRODUCTS.find((p) => p.model);
  if (!withModel) return 'no record carries a model number to test with';
  if (!searchProducts(withModel.model).some((p) => p.slug === withModel.slug)) {
    return `model ${withModel.model} did not find ${withModel.slug}`;
  }
  if (!searchProducts(withModel.brand).some((p) => p.slug === withModel.slug)) {
    return `brand ${withModel.brand} did not find ${withModel.slug}`;
  }
  return true;
});

// ---------------------------------------------------------------------------
// 5. The pages. Source scans — weaker evidence, and labelled as such.
// ---------------------------------------------------------------------------
const listPage = stripComments(read('src/app/products/page.tsx'));
const detailPage = stripComments(read('src/app/products/[slug]/page.tsx'));
const card = stripComments(read('src/components/CatalogCard.tsx'));

check('source scan: the list page and the sitemap agree on indexability', () => {
  const noindex = /robots:\s*\{[^}]*index:\s*false/.test(listPage);
  const inSitemap = /['"`]\/products/.test(stripComments(read('src/app/sitemap.ts')));
  if (noindex && inSitemap) return 'page says noindex but the sitemap lists /products';
  if (!noindex && !inSitemap) return 'page is indexable but absent from the sitemap';
  return true;
});

check('source scan: detail pages carry the same indexing decision as the list', () => {
  const a = /robots:\s*\{[^}]*index:\s*false/.test(listPage);
  const b = /robots:\s*\{[^}]*index:\s*false/.test(detailPage);
  return a === b ? true : 'list and detail pages disagree about indexing';
});

check('source scan: the card renders no <img> and no absolute URL', () => {
  if (/<img/.test(card)) return 'the card renders an <img>';
  if (/https?:\/\//.test(card)) return 'the card contains an absolute URL';
  return true;
});

/*
 * The three checks below lock in the 9 Nov 2026 polish pass. Each one is a
 * regression test for something the page actually did and that looked broken
 * rather than principled — see the comments at the top of CatalogCard.tsx.
 */
check('source scan: the card renders no empty image frame', () => {
  if (/pc-media/.test(card)) return 'the card still renders the design system image frame';
  if (/No image/i.test(card)) return 'the card still renders a "No image" placeholder';
  return true;
});

check('source scan: the card states price plainly, not as a warning badge', () => {
  if (/pc-unverified/.test(card)) {
    return 'the card uses the amber pc-unverified pill; "price not verified" is the normal state here, not a fault';
  }
  return true;
});

check('source scan: availability is on the detail page but not on the card', () => {
  if (/AVAILABILITY_STATUS|Availability/.test(card)) {
    return 'availability is back on the listing card; stock is not something this catalog establishes';
  }
  if (!/AVAILABILITY_STATUS/.test(detailPage)) {
    return 'the detail page no longer states the availability position at all';
  }
  return true;
});

check('source scan: the detail page cites the source and the verification date', () => {
  if (!/sourceUrl/.test(detailPage)) return 'detail page never references sourceUrl';
  if (!/verifiedOn/.test(detailPage)) return 'detail page never references verifiedOn';
  if (!/nofollow/.test(detailPage)) return 'the outbound source link is not rel="nofollow"';
  return true;
});

check('source scan: no product JSON-LD asserts price or availability', () => {
  const both = `${listPage}\n${detailPage}`;
  if (/"@type":\s*['"]Product['"]/.test(both)) return 'Product JSON-LD emitted';
  if (/"@type":\s*['"]Offer['"]/.test(both)) return 'Offer JSON-LD emitted';
  return true;
});

check('source scan: the catalog pages name no merchant', () => {
  const both = `${listPage}\n${detailPage}\n${card}`;
  const names = ['soundcore', 'anker', 'eufy', 'amazon', 'best buy', 'walmart', 'ebay', 'newegg'];
  const found = names.filter((n) => both.toLowerCase().includes(n));
  return found.length === 0 ? true : `names a merchant: ${found.join(', ')}`;
});

// ---------------------------------------------------------------------------
// 6. The built output, when there is one.
// ---------------------------------------------------------------------------
let built = null;
try {
  built = read('out/products.html');
} catch {
  console.log('  note  out/ not built in this run; HTML assertions skipped');
}

if (built !== null) {
  /*
   * Scan the VISIBLE text only. Next's inline Flight payload is full of
   * `"$6"` and `"$L8"` module references, so a naive /\$\s?\d/ over the whole
   * file reports every page and means nothing — which is exactly what the
   * first version of this check did. Strip <script> blocks first.
   */
  const visibleText = (html) => html.replace(/<script\b[\s\S]*?<\/script>/gi, ' ');

  check('built HTML: every product name appears on the list page', () => {
    const missing = PRODUCTS.filter((p) => !built.includes(p.name));
    return missing.length === 0 ? true : `${missing.length} missing, e.g. ${missing[0].slug}`;
  });

  check('built HTML: a detail page exists for every product', () => {
    const missing = [];
    for (const p of PRODUCTS) {
      try {
        read(`out/products/${p.slug}.html`);
      } catch {
        missing.push(p.slug);
      }
    }
    return missing.length === 0 ? true : `missing: ${missing.slice(0, 3).join(', ')}`;
  });

  check('built HTML: every detail page prints its source URL and verification date', () => {
    const bad = [];
    for (const p of PRODUCTS) {
      const html = read(`out/products/${p.slug}.html`);
      if (!html.includes(p.sourceUrl)) bad.push(`${p.slug}: no source URL`);
      if (!html.includes(p.verifiedOn)) bad.push(`${p.slug}: no verification date`);
    }
    return bad.length === 0 ? true : bad.slice(0, 3).join('; ');
  });

  check('built HTML: every outbound source link is rel="nofollow"', () => {
    const bad = [];
    for (const p of PRODUCTS) {
      const html = read(`out/products/${p.slug}.html`);
      const anchor = new RegExp(
        `<a[^>]+href="${p.sourceUrl.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"[^>]*>`,
      );
      const m = html.match(anchor);
      if (!m) bad.push(`${p.slug}: no anchor to the source`);
      else if (!/nofollow/.test(m[0])) bad.push(`${p.slug}: anchor is not nofollow`);
    }
    return bad.length === 0 ? true : bad.slice(0, 3).join('; ');
  });

  check('built HTML: no page states a currency amount in its visible text', () => {
    const offenders = [];
    const hasCurrency = (html) => {
      const text = visibleText(html);
      return /\$\s?\d/.test(text) || /\bUSD\b/.test(text) || /[€£¥]\s?\d/.test(text);
    };
    for (const p of PRODUCTS) {
      if (hasCurrency(read(`out/products/${p.slug}.html`))) offenders.push(p.slug);
    }
    if (hasCurrency(built)) offenders.push('products.html');
    return offenders.length === 0 ? true : `currency on: ${offenders.slice(0, 3).join(', ')}`;
  });

  check('built HTML: no page states how big the catalogue is', () => {
    /*
     * THE FALLBACK MUST NOT DESCRIBE THE SHOP.
     *
     * These pages are what the Worker serves when D1 cannot be read. They
     * are built from the two specification-only records that survived the
     * source-terms audit, so they know nothing about the live catalogue.
     *
     * On 2026-12-28 D1 refused reads for hours and /products answered with
     * this file, whose heading read "Catalog · 2 products", while 226 were
     * live and merely unreadable. Every visitor and every crawler was told
     * the shop had two products in it, with a 200.
     *
     * The rule is older than that incident (INC-0009) and this page was
     * quietly breaking it. So it is a build gate now rather than a rule in a
     * document: a deploy that reintroduces the sentence does not ship.
     */
    /*
     * REACT SPLITS TEXT WITH COMMENTS. The heading renders as
     * "Catalog · <!-- -->2<!-- --> products", so the first version of this
     * check matched nothing and passed while the sentence it exists to
     * forbid was sitting in the file. Comments and tags come out first, then
     * whitespace collapses, and only then is the text read.
     *
     * STRIPPED TO A FIXED POINT, not once.
     *
     * A single pass is the flaw CodeQL calls
     * `js/incomplete-multi-character-sanitization`: removing a multi-character
     * sequence can put that sequence back. `<!<!-- -->--` has one comment in
     * it, and taking that comment out leaves `<!--` behind. Here that is not
     * an injection — nothing this script reads is ever rendered — but it is
     * a hole in the gate, because a product title carrying the right
     * characters could hide the very sentence this is here to find.
     *
     * Each pass is strictly shorter than the last, so this terminates.
     */
    const toFixedPoint = (text, pattern, replacement) => {
      let current = text;
      for (;;) {
        const next = current.replace(pattern, replacement);
        if (next === current) return current;
        current = next;
      }
    };
    const readable = (html) =>
      toFixedPoint(toFixedPoint(visibleText(html), /<!--[\s\S]*?-->/g, ''), /<[^>]+>/g, ' ')
        .replace(/&middot;/g, '·')
        .replace(/\s+/g, ' ');
    const claims = [
      /\bcatalog(?:ue)?\s*[·:-]\s*\d/i,
      /\b\d+\s+products?\s+(?:published|live|in the catalog(?:ue)?)/i,
      /\bcatalog(?:ue)?\s+of\s+\d/i,
    ];
    const offenders = [];
    for (const [name, html] of [
      ['products.html', built],
      ...PRODUCTS.map((p) => [p.slug, read(`out/products/${p.slug}.html`)]),
    ]) {
      const text = readable(html);
      if (claims.some((pattern) => pattern.test(text))) offenders.push(name);
    }
    return offenders.length === 0
      ? true
      : `a static page states a catalogue size: ${offenders.slice(0, 3).join(', ')}`;
  });

  check('built HTML: no page claims stock, a rating or a review count', () => {
    const banned = [
      /\bin stock\b/i,
      /\bout of stock\b/i,
      /\b\d(\.\d)?\s*(?:\/\s*5|stars?)\b/i,
      /\b\d+\s+reviews?\b/i,
    ];
    const offenders = [];
    const scan = (name, html) => {
      const text = visibleText(html);
      if (banned.some((re) => re.test(text))) offenders.push(name);
    };
    for (const p of PRODUCTS) scan(p.slug, read(`out/products/${p.slug}.html`));
    scan('products.html', built);
    return offenders.length === 0 ? true : offenders.slice(0, 3).join(', ');
  });

  check('built HTML: the listing page shows no empty image frame', () => {
    const text = visibleText(built);
    if (/No image/i.test(text)) return 'the rendered listing still says "No image"';
    if (/class="pc-media"/.test(built)) return 'the rendered listing still has the image frame';
    return true;
  });

  check('built HTML: the listing states price once per product, plainly', () => {
    const count = (built.match(/Price not verified/g) || []).length;
    if (count !== PRODUCTS.length) {
      return `"Price not verified" appears ${count} times for ${PRODUCTS.length} products`;
    }
    if (/class="pc-unverified"/.test(built)) return 'the listing still renders amber warning pills';
    return true;
  });

  check('built HTML: the intro stays short enough to leave products visible', () => {
    /*
     * The first version of this check measured `visibleText()`, which strips
     * <script> but leaves every tag in place — so it counted markup and
     * reported 3505 characters for an intro that is actually 474. Strip tags
     * before measuring, or the number means nothing.
     *
     * 900 characters of READING TEXT before the first product name is roughly
     * a phone screen of prose. The intro that prompted this pass was well past
     * it; the replacement sits at about 470.
     */
    const reading = built
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    const first = reading.indexOf(displayName(PRODUCTS[0]));
    if (first < 0) return 'the first product does not appear in the rendered text at all';
    return first < 900 ? true : `first product starts ${first} characters of text into the page`;
  });

  check('built HTML: no catalog page renders a product image', () => {
    const offenders = [];
    for (const p of PRODUCTS) {
      const html = read(`out/products/${p.slug}.html`);
      if (/<img[^>]+class="pc-img"/.test(html)) offenders.push(p.slug);
    }
    if (/<img[^>]+class="pc-img"/.test(built)) offenders.push('products.html');
    return offenders.length === 0 ? true : offenders.slice(0, 3).join(', ');
  });

  check('built HTML: no page contains an affiliate tracking domain', () => {
    const banned = /(dpbolvw|anrdoezrs|jdoqocy|tkqlhce|kqzyfj|emjcd|qksrv)\.net/i;
    const offenders = [];
    for (const p of PRODUCTS) {
      if (banned.test(read(`out/products/${p.slug}.html`))) offenders.push(p.slug);
    }
    if (banned.test(built)) offenders.push('products.html');
    return offenders.length === 0 ? true : offenders.slice(0, 3).join(', ');
  });
}

console.log(
  failures === 0
    ? `verify-catalog: OK — all checks passed, ${PRODUCTS.length} verified products, ${CATEGORIES.length} categories`
    : `verify-catalog: ${failures} check(s) failed`,
);
process.exit(failures === 0 ? 0 : 1);
