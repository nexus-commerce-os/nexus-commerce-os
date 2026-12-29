// WHAT REACHES out/ UNDER /products, AND WHAT MUST NEVER.
//
// THIS GATE HAS CHANGED SIDES, so the history matters. It was written to keep
// a ten-product specification catalogue OUT of the artifact until the founder
// chose to publish it, because `noindex` is an instruction to search engines
// and not an access control: the URLs answered 200 to anyone who typed them.
// Two records later passed the source-terms audit and PUBLISH_CATALOG=1
// shipped them.
//
// Then the real merchant catalogue arrived in D1, and those two pages stopped
// being a small honest catalogue and became two manufacturer spec sheets
// standing at /products/<slug> beside 219 live listings, with no price and
// nothing to buy. On 2026-12-28, when D1 refused reads, the Worker fell back
// to this export and served a two-product shop for hours (INC-0015).
//
// So the rule is now the other way round:
//
//   out/products.html   MUST ship. It is the fallback the Worker serves when
//                       D1 cannot be read, and it says exactly that. A build
//                       without it leaves the outage with no page at all.
//
//   out/products/       MUST NOT EXIST. Every file in it is a product detail
//                       page from the static dataset, and there is no longer
//                       any such thing — src/data/catalog.ts publishes none
//                       and the route that rendered them is deleted.
//
// Both are asserted after the fact rather than assumed, because the whole
// point of the second rule is that those URLs must not answer.
//
// PUBLISH_CATALOG=1 still selects "ship the /products surface". What that
// surface now contains is one honest page about an unreadable catalogue.

import { rm, access, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const OUT = fileURLToPath(new URL('../out/', import.meta.url));
const INDEX = OUT + 'products.html';
const DIR = OUT + 'products';

const publish = process.env.PUBLISH_CATALOG === '1';

async function exists(p) {
  try {
    await access(p);
    return true;
  } catch {
    return false;
  }
}

/*
 * DETAIL PAGES ARE REMOVED IN EVERY BUILD, published or not. If one appears,
 * something re-published the static dataset; that is a bug and not a
 * configuration choice, so the flag does not get a say.
 */
if (await exists(DIR)) {
  const pages = (await readdir(DIR)).filter((f) => f.endsWith('.html'));
  await rm(DIR, { recursive: true });
  console.log(
    `gate-catalog: removed out/products/ (${pages.length} page(s): ${pages.slice(0, 3).join(', ')}` +
      `${pages.length > 3 ? ', …' : ''}). The static dataset must publish no product pages.`,
  );
}
if (await exists(DIR)) {
  console.error('gate-catalog: out/products/ is still present after removal — refusing to ship.');
  process.exit(1);
}

if (publish) {
  if (!(await exists(INDEX))) {
    console.error(
      'gate-catalog: PUBLISH_CATALOG=1 but out/products.html was not built. ' +
        'That page is the D1-down fallback; shipping without it leaves an outage with no page.',
    );
    process.exit(1);
  }
  console.log('gate-catalog: shipping out/products.html — the unavailability fallback, no product pages.');
  process.exit(0);
}

if (await exists(INDEX)) {
  await rm(INDEX);
  if (await exists(INDEX)) {
    console.error('gate-catalog: out/products.html is still present after removal — refusing to ship.');
    process.exit(1);
  }
  console.log('gate-catalog: /products withheld from the artifact. Set PUBLISH_CATALOG=1 to ship it.');
} else {
  console.log('gate-catalog: no /products page in out/ — nothing to withhold.');
}
