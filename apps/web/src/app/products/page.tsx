import type { Metadata } from 'next';

import { SiteFooter } from '@/components/SiteFooter';
import { PRODUCTS } from '@/data/catalog';

import { ProductsBrowser } from './ProductsBrowser';

/*
 * /products — the informational catalog.
 *
 * WHAT THIS PAGE IS. Product identity and specification, browsable and
 * searchable, every record read off the manufacturer's own published page and
 * linked back to it. No price, no stock, no merchant, no outbound buy link, no
 * image. That is not a reduced version of the real thing — it is a different
 * thing, and it is the product surface this project can honestly publish today.
 *
 * WHAT THIS BRANCH DELIBERATELY DOES NOT CARRY. The P0.3 increment also built
 * an internal /preview/catalog route over an authorized merchant feed. That
 * route, its feed loader and its offer-shaped card are ALL absent here: this
 * release is the minimum that puts a product catalog on the production
 * baseline, and a merchant feed is a separate decision with its own unresolved
 * blockers (no delivery cost, unverified image rights, no verified tracking
 * link). Nothing on this page depends on any of it, and the page names no
 * merchant at all — `scripts/verify-catalog.mjs` fails the build if one
 * appears.
 *
 * NOINDEX, FOR NOW. The records are real,
 * but ten products is not a catalog a search engine should be invited to rank,
 * and two of them are end-of-life or superseded by the maker's own admission.
 * Indexing is a release decision for the founder, taken once the set is large
 * enough to be useful to a stranger. `scripts/verify-catalog.mjs` asserts that
 * this page and sitemap.ts agree, so the two cannot drift apart.
 */

const BASE = 'https://honesttotal.com';

export const metadata: Metadata = {
  title: 'Products — HonestTotal',
  description:
    'Product specifications read from the manufacturer’s own pages and linked back to them. No prices, no stock claims and no merchant links.',
  robots: { index: false, follow: false },
  alternates: { canonical: null },
  openGraph: {
    type: 'website',
    url: `${BASE}/products`,
    title: 'Product specifications, without the price theatre',
    description:
      'What a product is, with the maker’s own page cited. Not what somebody wants you to pay for it.',
  },
};

export default function ProductsPage() {
  return (
    <>
      <main id="main-content" tabIndex={-1}>
        <section>
          <div className="wrap" style={{ paddingTop: 24, paddingBottom: 4 }}>
            {/*
              THIS PAGE MUST NOT STATE HOW BIG THE CATALOGUE IS.

              It is the fallback the Worker serves when D1 cannot be read, and
              it is built at deploy time from the two specification-only
              records that survived the source-terms audit. It therefore knows
              nothing about the live catalogue.

              It used to read "Catalog · 2 products". On 2026-12-28, when D1
              began refusing reads, that sentence went out to every visitor
              for hours while 226 products were live and merely unreadable:
              the site described itself as a two-product shop. The number was
              true about this file and false about the catalogue, which is the
              worst kind of number to print.

              The standing rule from INC-0009 — no static page states the
              catalogue size — exists for exactly this, and this page was
              breaking it.
            */}
            <p className="eyebrow">Catalog · manufacturer specifications</p>
            <h1 style={{ fontSize: 'clamp(1.9rem,4vw,2.8rem)' }}>Products</h1>
            <p className="lede">
              Specifications taken from each manufacturer&rsquo;s own page — every product here
              links the exact page its values came from and the date we read it.{' '}
              <strong>We do not verify prices</strong>, so none is shown.
            </p>
            {/*
              AND IT MUST SAY WHAT IT IS.

              A visitor who lands here during a database outage otherwise has
              no way to tell this from the whole shop. This sentence is true
              whether they arrived because the catalogue is empty or because
              it could not be read, so it does not need to know which.
            */}
            <p className="muted">
              This page lists only the records published from manufacturer specifications. It is not
              the live merchant catalogue.
            </p>
            <p className="muted">
              No merchant, no buy links, no manufacturer imagery, and no ordering applied.{' '}
              <a href="/how-we-rank">Why nothing is ranked yet</a>.
            </p>
          </div>

          {/*
            The browser lives INSIDE this section rather than in one of its
            own. Two sections meant two 80px paddings plus a border between
            the intro and the search box — 169px of nothing, which pushed the
            first product card to 837px on a 812px-tall phone, i.e. entirely
            below the fold. One section puts it around 650px.
          */}
          <ProductsBrowser products={PRODUCTS} />
        </section>
      </main>
      <SiteFooter note={<>Maker-sourced specs · no prices · no merchant links</>} />
    </>
  );
}
