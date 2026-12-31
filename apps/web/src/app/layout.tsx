import React from 'react';
import type { Metadata, Viewport } from 'next';

import { MobileNav } from '@/components/MobileNav';
import { SHARE_IMAGE, SHARE_IMAGE_ALT } from '@/lib/share';
import '@nexus/ui/styles.css';

/*
 * The colour the mobile browser paints its own chrome, keyed on the scheme.
 *
 * It lives in `viewport` rather than `metadata` because Next 14 moved it
 * there and warns at build time otherwise. The Worker-rendered catalogue
 * writes the same two values by hand (worker/catalog.ts, BRAND_HEAD); both
 * are asserted in test/brand-identity.test.mjs, because a browser bar that
 * changes colour when a visitor clicks "Products" is the kind of seam that
 * reads as two different sites.
 */
export const viewport: Viewport = {
  themeColor: [
    { media: '(prefers-color-scheme: light)', color: '#fafaf5' },
    { media: '(prefers-color-scheme: dark)', color: '#092c25' },
  ],
};

export const metadata: Metadata = {
  /*
   * Without this, every per-page `alternates.canonical` renders as a relative
   * href — measured on the live site, which served `<link rel="canonical"
   * href="/about">`. Relative canonicals are tolerated by Google and rejected
   * by roughly everything else that reads them, including the affiliate
   * reviewers this site has to satisfy. It also gives og:url and og:image a
   * real origin to resolve against.
   */
  metadataBase: new URL('https://honesttotal.com'),
  /*
   * The home page is a client component, so it cannot export `metadata` and
   * had no canonical at all — while www.honesttotal.com and the apex both
   * serve it, byte for byte, as verified against production. That is textbook
   * duplicate content, and the sitemap we submitted lists the apex, so the
   * ambiguity is worth removing rather than leaving to Google to guess.
   *
   * Declaring it here is safe: every content page sets its own
   * `alternates.canonical`, which overrides this, and the only route that does
   * not — the /ui component gallery — is already `robots: { index: false }`.
   */
  alternates: { canonical: '/' },
  title: "HonestTotal — the buyer's side of shopping",
  description:
    'A price comparison built on one rule: rank by the total you actually pay, and never let commission change the order. One authorised merchant is live; comparison between merchants needs a second.',
  applicationName: 'HonestTotal',
  // The growth loop is a screenshot of a verified saving (docs/03 §7), so a
  // shared link must carry its own preview rather than rendering as a bare URL.
  openGraph: {
    type: 'website',
    url: 'https://honesttotal.com/',
    siteName: 'HonestTotal',
    title: 'HonestTotal — we only make money when you save money.',
    description:
      'A price comparison built on one rule: rank by the total you actually pay, commission-blind, with no payment custody. One authorised merchant feed is live; commission reporting is not connected.',
    images: [{ url: SHARE_IMAGE, width: 1200, height: 630, alt: SHARE_IMAGE_ALT }],
  },
  twitter: {
    card: 'summary_large_image',
    title: 'HonestTotal — we only make money when you save money.',
    description:
      'Commission-blind ranking, no payment custody, savings counted only once confirmed. One authorised merchant feed is live; comparison between merchants needs a second.',
    images: [SHARE_IMAGE],
  },
  /*
   * The icon set, declared rather than left to the app-router file
   * convention. The convention emits the SVG alone, which is why production
   * answered 404 for /favicon.ico, /apple-touch-icon.png and
   * /manifest.webmanifest on 2026-12-30 (PREMIUM-4.5-AUDIT.md §1) while
   * /icon.svg was fine. The files these name are committed under public/.
   *
   * These pages and the Worker-rendered catalogue must agree: the same six
   * lines are written in worker/catalog.ts as BRAND_HEAD, and
   * test/brand-identity.test.mjs asserts both carry the same set, because a
   * site whose icon changes when you click "Products" looks broken in a way
   * no single page can show you.
   */
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/favicon.ico', sizes: '48x48 32x32 16x16' },
    ],
    apple: '/apple-touch-icon.png',
  },
  manifest: '/manifest.webmanifest',
  robots: { index: true, follow: true },
};

/*
 * Impact expects `value=`, not the `content=` that React's <meta> typings (and
 * Next's metadata API) allow, so the attributes are spread from a plain string
 * map — a Record<string, string> carries no excess-property check, which lets
 * the tag render byte-for-byte as the verifier expects it.
 */
const IMPACT_SITE_VERIFICATION: Record<string, string> = {
  name: 'impact-site-verification',
  value: '4f3e9f5c-7803-410c-95b9-bb36ab0d19c3',
  // `content` duplicates `value` deliberately. Impact's snippet uses `value`,
  // but a verifier written against the HTML spec would look for `content`,
  // which is the only attribute standard on <meta>. Emitting both costs
  // nothing and removes one guess about why verification fails.
  content: '4f3e9f5c-7803-410c-95b9-bb36ab0d19c3',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    /*
     * `suppressHydrationWarning` is required, not incidental: the inline script
     * below sets `data-theme` on this element before React hydrates, so the
     * client markup legitimately differs from the server's. It suppresses the
     * warning for this element's attributes only — not for its subtree — which
     * is the documented pattern for a no-flash theme script.
     */
    <html lang="en" suppressHydrationWarning>
      <head>
        {/*
         * Impact partner-property ownership verification. Written as raw JSX
         * rather than through Next's `metadata.other` because Impact expects
         * `value=`, and the metadata API only emits `content=`. The value is
         * not a secret — it is served publicly in every page's source, which
         * is exactly how the verifier reads it.
         */}
        <meta {...IMPACT_SITE_VERIFICATION} />
        {/*
         * Applies the saved theme before first paint.
         *
         * The toggle writes to localStorage, but React only runs after hydration
         * — so without this a visitor who chose dark would get a white flash on
         * every navigation before it corrected itself. Reading storage here, in
         * a blocking inline script, is the standard way to avoid that; it is
         * deliberately tiny and wrapped, because a thrown error in <head> would
         * take the page down and a colour preference is never worth that.
         */}
        <script
          dangerouslySetInnerHTML={{
            __html:
              "try{var t=localStorage.getItem('nexus-theme');" +
              "if(t==='dark'||t==='light')document.documentElement.setAttribute('data-theme',t)}catch(e){}",
          }}
        />
      </head>
      <body>
        {/*
         * First focusable thing on every page, so the header is skippable.
         * It lives here rather than in 27 headers because there is exactly one
         * <body> and adding it per page is how it ends up on 26 of them.
         */}
        <a className="skip-link" href="#main-content">
          Skip to content
        </a>
        {children}
        {/*
         * Gives every page's header a working menu below 820px, where
         * `.nav-links` is hidden and nothing replaced it. Here for the same
         * reason as the skip link: the header markup is repeated across 25
         * pages, and adding a button to each by hand is how 24 of them get it.
         */}
        <MobileNav />
      </body>
    </html>
  );
}
