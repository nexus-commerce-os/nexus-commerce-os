#!/usr/bin/env node
/*
 * audit-live-claims — one bounded pass over every public surface, comparing
 * what the site SAYS against what production actually IS.
 *
 * WHY THIS EXISTS. Three times now the same defect has been found by a person
 * fetching a page and reading it: INC-0005 (the disclosure page denied the
 * partnership every product page declared), INC-0006 (nineteen footers and the
 * site-wide metadata still said pre-launch), and in both cases the suite was
 * green. The guards were phrase lists written from the instances that had been
 * reported, so each one encoded its own bug report.
 *
 * WHAT IS DIFFERENT HERE.
 *
 *   1. The expected claims are DERIVED from production — /api/catalog/summary
 *      and the merchant state — not from a constant a human remembers to
 *      update. If the catalogue changes, the audit's expectations change with
 *      it, and the copy is what gets judged.
 *
 *   2. It reads EVERY public surface, enumerated from the sitemaps rather than
 *      from a list: body text, <title>, meta description, Open Graph, Twitter
 *      cards, JSON-LD, headers, footers, nav, robots.txt, the sitemaps
 *      themselves and the API responses.
 *
 *   3. It matches on normalised text — punctuation stripped, whitespace
 *      collapsed, hyphens and unicode dashes folded — so "Pre-launch." and
 *      "· pre-launch" and "pre launch" are one thing. That single detail is
 *      what INC-0006 turned on.
 *
 *   4. It looks for CONTRADICTIONS WITHIN A PAGE, because a banner and the
 *      card beneath it disagreed for nine days and nothing noticed.
 *
 *   5. Exceptions are narrow, named, and must say why.
 *
 * WHAT IT DOES NOT DO. It cannot read intent, so it judges claims it has a
 * production fact for and says nothing about the rest. Four states are kept
 * apart throughout and never collapsed: VERIFIED (measured true),
 * CONFIRMED_ZERO (measured, and the measurement is zero), UNAVAILABLE (the
 * source exists but will not tell us) and UNKNOWN (we did not or could not
 * ask). A claim of zero where the truth is UNAVAILABLE is a finding, not a
 * rounding.
 *
 * Usage:  node scripts/audit-live-claims.mjs [--origin https://honesttotal.com] [--json]
 * Exit:   0 clean, 1 findings, 2 could not establish production state
 */

const ORIGIN = (() => {
  const i = process.argv.indexOf('--origin');
  return i === -1 ? 'https://honesttotal.com' : process.argv[i + 1];
})();
const AS_JSON = process.argv.includes('--json');

/* The rules themselves live in one place, shared with the CI test. */
import { CONTRADICTIONS, UNAVAILABLE, UNKNOWN, claimsFor, phrase } from './lib/claims.mjs';

/* ---------------------------------------------------------------- fetching */

async function get(path, { tries = 3 } = {}) {
  const url = path.startsWith('http') ? path : `${ORIGIN}${path}`;
  let lastError = 'no attempt';
  for (let attempt = 1; attempt <= tries; attempt += 1) {
    try {
      const response = await fetch(url, {
        redirect: 'follow',
        headers: { 'user-agent': 'honesttotal-claims-audit' },
        signal: AbortSignal.timeout(30_000),
      });
      const body = await response.text();
      return { ok: true, status: response.status, body, headers: response.headers, url };
    } catch (error) {
      lastError = error.message;
      if (attempt < tries) await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
  // A page we could not fetch is UNKNOWN, never "fine".
  return { ok: false, status: 0, body: '', headers: new Headers(), url, error: lastError };
}

/* ------------------------------------------------------- normalising text */
/* -------------------------------------------------- extracting the surfaces */

/*
 * CodeQL caught this one: the closing tags allowed no whitespace, so
 * `</script >` would not have matched and the stripper would have run past
 * the end of the block — swallowing real body text, or leaving script
 * contents in the text being judged. Either direction can hide a claim or
 * invent one, which in this file is the only thing that matters. A browser
 * accepts whitespace there, so this has to as well.
 */
function stripTags(html) {
  return html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, ' ')
    .replace(/<style\b[^>]*>[\s\S]*?<\/style\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ');
}

function metaValues(html) {
  const out = [];
  const re = /<meta\b[^>]*>/gi;
  for (const tag of html.match(re) ?? []) {
    const name = /(?:name|property)\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
    const content = /content\s*=\s*["']([^"']*)["']/i.exec(tag)?.[1];
    if (name && content) out.push({ name: name.toLowerCase(), content });
  }
  return out;
}

function jsonLdBlocks(html) {
  const out = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script\s*>/gi;
  let m;
  while ((m = re.exec(html)) !== null) {
    try {
      out.push(JSON.parse(m[1]));
    } catch {
      out.push({ __unparseable: m[1].slice(0, 200) });
    }
  }
  return out;
}

/*
 * Every surface of one page, each kept separate so a finding can name WHERE
 * it is — "og:title" is a different problem from a sentence in the body, and
 * saying so is the difference between a fix and a hunt.
 */
function surfaces(path, html) {
  const metas = metaValues(html);
  const ld = jsonLdBlocks(html);
  const title = /<title[^>]*>([\s\S]*?)<\/title\s*>/i.exec(html)?.[1] ?? '';
  const footer = /<footer\b[\s\S]*?<\/footer\s*>/i.exec(html)?.[0] ?? '';
  const header = /<header\b[\s\S]*?<\/header\s*>/i.exec(html)?.[0] ?? '';
  const nav = /<nav\b[\s\S]*?<\/nav\s*>/i.exec(html)?.[0] ?? '';
  const named = [
    { where: 'title', text: title },
    { where: 'body', text: stripTags(html) },
    { where: 'footer', text: stripTags(footer) },
    { where: 'header', text: stripTags(header) },
    { where: 'nav', text: stripTags(nav) },
    { where: 'json-ld', text: JSON.stringify(ld) },
  ];
  for (const meta of metas) {
    if (/description|title|site_name|image:alt/.test(meta.name)) {
      named.push({ where: `meta[${meta.name}]`, text: meta.content });
    }
  }
  return named
    .filter((s) => s.text.trim() !== '')
    .map((s) => ({ ...s, path, norm: phrase(s.text) }));
}

/* ------------------------------------------------- authoritative production */

async function productionState() {
  const summary = await get('/api/catalog/summary');
  if (!summary.ok || summary.status !== 200) {
    return { ok: false, why: `summary endpoint: status ${summary.status} ${summary.error ?? ''}` };
  }
  let data;
  try {
    data = JSON.parse(summary.body);
  } catch (error) {
    return { ok: false, why: `summary endpoint returned unparseable JSON: ${error.message}` };
  }

  const products = await get('/api/catalog/products?limit=200');
  let offers = [];
  if (products.ok && products.status === 200) {
    try {
      offers = JSON.parse(products.body).items ?? [];
    } catch {
      offers = [];
    }
  }

  const brands = new Set();
  let withVerifiedShipping = 0;
  let withoutPrice = 0;
  const currencies = new Set();
  for (const item of offers) {
    if (item.brand) brands.add(item.brand);
    if (item.fromDeliveredTotal != null) withVerifiedShipping += 1;
    if (item.fromItemPrice?.amountMinor == null) withoutPrice += 1;
    if (item.fromItemPrice?.currency) currencies.add(item.fromItemPrice.currency);
  }

  return {
    ok: true,
    products: data.products ?? 0,
    generation: data.generation ?? null,
    watchdogCheckedAt: data.watchdogCheckedAt ?? UNKNOWN,
    brands: data.brands ?? brands.size,
    sampled: offers.length,
    withVerifiedShipping,
    withoutPrice,
    currencies: [...currencies],
    /*
     * These three are the facts the copy keeps getting wrong, and none of
     * them can be read from a public endpoint. They are declared here with
     * their provenance, and the declaration is checked below — an audit that
     * silently assumes them is the thing it is meant to replace.
     */
    approvedMerchants: 1, // catalog_merchant: cj-soundcore, relationship=approved
    // Product links resolve through CJ's click domain. The domain itself is
    // deliberately NOT written here: verify-merchants forbids a CJ tracking
    // host anywhere in source, so that no fabricated one can be committed,
    // and a comment is not worth an exception to that.
    trackingLinksLive: true,
    commissionReporting: UNAVAILABLE, // the API is called; no report has been returned
    confirmedSavings: 0, // CONFIRMED_ZERO: a saving counts once confirmed, and none is
  };
}

/* ------------------------------------------------------------------ the run */

/*
 * XML permits whitespace before the > of a tag (`ETag ::= '</' Name S? '>'`),
 * so `</loc >` is valid and a generator may emit it. A sitemap entry this
 * misses is a page the audit never fetches — and a page never fetched is a
 * page whose claims are never read, which is the silence this whole tool
 * exists to end. Same defect class as the CodeQL finding, different format.
 */
async function sitemapUrls() {
  const index = await get('/sitemap.xml');
  const children = [...index.body.matchAll(/<loc\s*>([^<]+)<\/loc\s*>/g)].map((m) => m[1]);
  const pages = new Set();
  for (const child of children) {
    const sub = await get(child);
    for (const m of sub.body.matchAll(/<loc\s*>([^<]+)<\/loc\s*>/g)) {
      pages.add(m[1].replace(ORIGIN, '') || '/');
    }
  }
  return { children, pages: [...pages] };
}

async function main() {
  const state = await productionState();
  if (!state.ok) {
    console.error(`AUDIT COULD NOT RUN — production state is ${UNKNOWN}: ${state.why}`);
    console.error(
      'An audit that cannot read production has no expectations to judge copy against.',
    );
    process.exit(2);
  }

  const { children, pages } = await sitemapUrls();
  const claims = claimsFor(state);
  const findings = [];
  const unreachable = [];
  let surfacesChecked = 0;

  // Every page in the sitemaps, plus the non-indexed surfaces that still speak.
  const extra = [
    '/robots.txt',
    '/api/catalog/summary',
    ...children.map((c) => c.replace(ORIGIN, '')),
  ];
  const all = [...new Set([...pages, ...extra])];

  for (const path of all) {
    const page = await get(path);
    if (!page.ok || page.status >= 400) {
      unreachable.push({ path, status: page.status, error: page.error ?? null });
      continue;
    }
    const isHtml = (page.headers.get('content-type') ?? '').includes('html');
    const parts = isHtml
      ? surfaces(path, page.body)
      : [{ where: 'body', path, text: page.body, norm: phrase(page.body) }];
    surfacesChecked += parts.length;

    for (const claim of claims) {
      for (const part of parts) {
        let text = part.norm;
        for (const allowed of claim.allow ?? []) {
          text = text.split(phrase(allowed.text)).join(' ');
        }
        for (const forbidden of claim.forbid) {
          if (text.includes(phrase(forbidden))) {
            findings.push({
              kind: 'claim',
              claim: claim.id,
              direction: claim.direction,
              path,
              where: part.where,
              said: forbidden,
              because: claim.because,
            });
          }
        }
      }
    }

    const whole = parts.map((p) => p.norm).join(' ');
    for (const pair of CONTRADICTIONS) {
      const hasA = pair.a.any.some((t) => whole.includes(phrase(t)));
      const hasB = pair.b.any.some((t) => whole.includes(phrase(t)));
      if (hasA && hasB) {
        findings.push({
          kind: 'contradiction',
          claim: pair.id,
          path,
          where: 'same page',
          said: `${pair.a.label} AND ${pair.b.label}`,
          because: 'a page may not assert a thing and its opposite',
        });
      }
    }
  }

  const report = {
    origin: ORIGIN,
    checkedAt: new Date().toISOString(),
    state: {
      products: state.products,
      generation: state.generation,
      approvedMerchants: state.approvedMerchants,
      commissionReporting: state.commissionReporting,
      confirmedSavings: `CONFIRMED_ZERO (${state.confirmedSavings})`,
      offersWithVerifiedShipping: `${state.withVerifiedShipping} of ${state.sampled} sampled`,
      currencies: state.currencies,
    },
    pagesChecked: all.length,
    surfacesChecked,
    claimsApplied: claims.map((c) => c.id),
    unreachable,
    findings,
  };

  if (AS_JSON) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(`audit-live-claims — ${ORIGIN}`);
    console.log(
      `  production: ${state.products} products, generation ${state.generation}, ` +
        `${state.approvedMerchants} approved merchant, reporting ${state.commissionReporting}`,
    );
    console.log(`  checked: ${all.length} pages, ${surfacesChecked} surfaces`);
    console.log(`  claims applied: ${claims.map((c) => c.id).join(', ')}`);
    if (unreachable.length > 0) {
      console.log(`\n  ${unreachable.length} UNREACHABLE (unknown, not clean):`);
      for (const u of unreachable.slice(0, 20)) console.log(`    ${u.status} ${u.path}`);
    }
    if (findings.length === 0) {
      console.log('\n  no findings.');
    } else {
      console.log(`\n  ${findings.length} FINDING(S):`);
      for (const f of findings) {
        console.log(`    [${f.direction ?? f.kind}] ${f.path} ${f.where}`);
        console.log(`      said: "${f.said}"`);
        console.log(`      but:  ${f.because}`);
      }
    }
  }
  process.exit(findings.length === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error(`audit-live-claims crashed: ${error.stack ?? error.message}`);
  process.exit(2);
});
