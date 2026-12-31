import type { Metadata } from 'next';

import { SiteFooter } from '@/components/SiteFooter';
import { SHARE } from '@/lib/share';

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
    'The product catalogue is served from a database. When this fallback page is what you see, that database could not be read.',
  robots: { index: false, follow: false },
  alternates: { canonical: null },
  openGraph: {
    ...SHARE,
    type: 'website',
    url: `${BASE}/products`,
    title: 'HonestTotal',
    description: 'The product listing could not be reached. Nothing has been removed.',
  },
};

export default function ProductsPage() {
  /*
   * THE FALLBACK SAYS IT IS A FALLBACK.
   *
   * This file is what the Worker serves when it cannot read D1. It used to
   * render the two specification records as though they were the shop. On
   * 2026-12-28, during the INC-0015 read-quota outage, that is exactly what
   * visitors got: a two-product catalogue, for hours, while 219 products
   * were live and merely unreadable.
   *
   * An empty grid would be no better. "0 products" is a claim about the
   * catalogue, and it would be false for the same reason the "2" was.
   *
   * So this page now makes no claim about the catalogue at all. It says the
   * listing cannot be reached and offers the routes that do not depend on
   * the same read. That sentence is true whether D1 is down, slow or simply
   * not reached yet, which is what lets a static file say it honestly.
   *
   * PRODUCTS is empty by the decision in src/data/catalog.ts and this page
   * does not branch on it: there is no path here that renders a product.
   * A listing that must not lie about its size is a listing this file
   * cannot draw, because this file cannot see the catalogue.
   */
  return (
    <>
      <main id="main-content" tabIndex={-1}>
        <section>
          <div className="wrap" style={{ paddingTop: 24, paddingBottom: 48 }}>
            <p className="eyebrow">Catalogue</p>
            <h1 style={{ fontSize: 'clamp(1.9rem,4vw,2.8rem)' }}>
              The product listing can&rsquo;t be reached right now
            </h1>
            <p className="lede">
              Our catalogue is served from a database this page cannot read. Rather than show you
              part of it, or an empty page that looks like an answer, we would rather say so.
            </p>
            <p className="muted">
              Nothing has been removed and no prices have changed. Please try again shortly &mdash;
              reloading is usually enough.
            </p>
            <p className="muted">
              In the meantime: <a href="/how-we-rank">how we rank</a>,{' '}
              <a href="/commission-blind">why we are commission-blind</a>, and{' '}
              <a href="/verified-savings">what we mean by a verified saving</a>.
            </p>
          </div>
        </section>
      </main>
      <SiteFooter note={<>Save first. We earn later.</>} />
    </>
  );
}
