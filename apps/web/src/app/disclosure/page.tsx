import type { Metadata } from 'next';

import { SiteFooter } from '@/components/SiteFooter';
import { SHARE, SHARE_TWITTER } from '@/lib/share';

/*
 * /disclosure — affiliate disclosure, data-sourcing policy, and privacy in
 * plain language.
 *
 * TRUTH RULE FOR THIS FILE: "Current status" states the relationships we
 * actually have, and every other section states obligations we accept. The two
 * must never be confused, in either direction.
 *
 * It failed in the understating direction once, which is the failure nobody
 * looks for: the page went on saying "no active affiliate partnership and no
 * live data source" for nine days after tracking links went live, while every
 * product page disclosed a commission. One active partnership (Soundcore, via
 * CJ Affiliate, approved 27 Nov 2026) is now named here with its date.
 *
 * WHEN THE NEXT PARTNERSHIP GOES LIVE, THIS SECTION IS THE FIRST THING TO
 * UPDATE — before the merchant's products reach the catalogue, not after.
 */

const BASE = 'https://honesttotal.com';

export const metadata: Metadata = {
  title: 'Disclosure — HonestTotal',
  description:
    'How HonestTotal is paid, what we promise about affiliate links, where our data comes from, and what we refuse to do with yours. In plain language.',
  alternates: { canonical: '/disclosure' },
  openGraph: {
    ...SHARE,
    type: 'article',
    url: `${BASE}/disclosure`,
    title: 'How this site gets paid, stated before it earns anything.',
    description:
      'What we promise about affiliate links, where the data comes from, and what we refuse to do with yours.',
  },
  twitter: {
    ...SHARE_TWITTER,
    card: 'summary_large_image',
    title: 'How this site gets paid, stated before it earns anything.',
    description: 'Plain language, and specific enough to be held to.',
  },
};

const BREADCRUMB_LD = {
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${BASE}/` },
    { '@type': 'ListItem', position: 2, name: 'Disclosure', item: `${BASE}/disclosure` },
  ],
};

const PROMISES = [
  {
    k: 'Disclosure before the click',
    v: 'Any link that can earn us a commission is identified as such before you use it — on the page, not buried in a policy.',
  },
  {
    k: 'Commission never moves a ranking',
    v: 'Our ordering function does not receive commission data. A merchant cannot pay to rank higher, and we cannot be tempted by what we cannot see.',
  },
  {
    k: 'Authorized data only',
    v: 'Prices and availability will come from official APIs and licensed feeds. We do not scrape merchant sites, and we show no figure we cannot trace to a source.',
  },
  {
    k: 'No payment custody',
    v: 'You always pay the merchant directly at the merchant’s own checkout. We never hold your money, your order, or your payment details.',
  },
];

const PRIVACY = [
  {
    k: 'Waitlist email',
    v: 'If you join the waitlist we store the address you gave us, and use it to tell you when HonestTotal opens in your region. Nothing else is done with it.',
  },
  {
    k: 'No tracking pixels, no ad-tech',
    v: 'This site sets no advertising cookies and embeds no third-party trackers. This page said analytics would be named here if they were ever added, so: on 1 January 2027 we BUILT a count of outbound clicks - per offer, per day, a plain tally on our own server - and it is currently switched off, counting nothing. Nothing is loaded from anyone else to do it, and the tally cannot tell two readers apart. It exists so we can find out whether this catalogue sends anybody anywhere — a question we previously could not answer at all.',
  },
  {
    k: 'No sale of personal data',
    v: 'We do not sell or rent personal information. That is not a temporary position.',
  },
];

export default function DisclosurePage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(BREADCRUMB_LD) }}
      />

      <header className="nav">
        <div className="wrap nav-in">
          <a className="brand" href="/" aria-label="HonestTotal home">
            <span className="mk" aria-hidden="true" />
            HonestTotal
          </a>
          <nav className="nav-links">
            <a href="/">Home</a>
            <a href="/how-we-rank">How we rank</a>
            <a className="active" href="/disclosure">
              Disclosure
            </a>
          </nav>
          <a className="btn btn-primary" href="/#cta">
            Join the waitlist
          </a>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        {/* hero */}
        <section className="hero" style={{ borderTop: 0 }}>
          <div className="wrap">
            <span className="pill-eyebrow">
              <span aria-hidden="true">✦</span>
              <p className="eyebrow">Disclosure &amp; policies</p>
            </span>
            <h1 className="hero-h1" style={{ maxWidth: '20ch' }}>
              <span className="h1-underlined">How we’re paid,</span>
              <br />
              <em>in plain</em> language.
            </h1>
            <p className="lede" style={{ marginTop: 24 }}>
              This page exists so that nothing about our incentives has to be discovered. It covers
              how money would reach us, what that does and does not influence, where our data comes
              from, and what happens to yours.
            </p>
          </div>
        </section>

        {/* current status — the section that keeps this page honest */}
        <section id="status">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">01 · Current status</p>
              <h2>What is true today.</h2>
            </div>
            <div className="card rule-card">
              {/*
                THIS SAID "NO ACTIVE AFFILIATE PARTNERSHIP AND NO LIVE DATA
                SOURCE. NO LINK ON THIS SITE CURRENTLY EARNS US ANYTHING."

                It was true when written and false from 10 December 2026, when
                tracking links went live. Meanwhile every product page carried
                "may earn Honest Total a commission" — so the site disclosed a
                commission on one page and denied the partnership existed on the
                page whose entire job is to declare it. Of all the stale
                pre-launch text, this was the one that mattered.

                The section below promised to name the network and the date. It
                now does.
              */}
              <p className="rule-quote">
                HonestTotal has <b>one active affiliate partnership</b>: Soundcore, through{' '}
                <b>CJ Affiliate</b>, approved 27 November 2026. Product links have carried CJ
                tracking since 10 December 2026, so a purchase made through one <b>can</b> earn us a
                commission.
              </p>
              <p className="muted">
                One merchant is not a comparison, and we do not present it as one. What we cannot
                tell you yet is whether anything has been earned: commission reporting is not
                connected, so that figure is <b>unavailable</b> rather than zero. The two are not
                the same, and we will not publish one as the other.
              </p>
            </div>
          </div>
        </section>

        {/* affiliate promises */}
        <section id="affiliate">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">02 · Affiliate links</p>
              <h2>The rules we hold ourselves to.</h2>
              <p>
                The model is referral: if you buy through a link on this site, the merchant may pay
                us a commission. It costs you nothing extra. These are the conditions under which we
                are willing to earn it.
              </p>
            </div>
            <div className="comp-list">
              {PROMISES.map((p) => (
                <div className="comp card" key={p.k}>
                  <h3>{p.k}</h3>
                  <p>{p.v}</p>
                </div>
              ))}
            </div>
            <p className="note">
              These commitments align with what the US FTC requires of affiliate publishers — clear
              and conspicuous disclosure of material connections. We treat that as a floor, not a
              target.
            </p>
          </div>
        </section>

        {/* data sourcing */}
        <section id="data">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">03 · Where figures come from</p>
              <h2>Sourcing, and the refusal that defines it.</h2>
            </div>
            <div className="blind-grid">
              <div className="card blind">
                <h3>We will use</h3>
                <ul className="tick-list">
                  <li>Official merchant and network APIs</li>
                  <li>Licensed product feeds, within their written terms</li>
                  <li>Figures that carry a source and a timestamp</li>
                </ul>
              </div>
              <div className="card blind blind-out">
                <h3>We will not use</h3>
                <ul className="cross-list">
                  <li>Scraped merchant pages, ever</li>
                  <li>Estimated or reconstructed prices</li>
                  <li>Any figure we could not defend to the merchant it names</li>
                </ul>
              </div>
            </div>
            <p className="note">
              The full reasoning — including what happens when data is incomplete — is on{' '}
              <a href="/how-we-rank">How we rank</a>.
            </p>
          </div>
        </section>

        {/* privacy */}
        <section id="privacy">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">04 · Your data</p>
              <h2>What we hold, and what we refuse to.</h2>
            </div>
            <div className="comp-list">
              {PRIVACY.map((p) => (
                <div className="comp card" key={p.k}>
                  <h3>{p.k}</h3>
                  <p>{p.v}</p>
                </div>
              ))}
            </div>
            <p className="note">
              To have your waitlist address removed, use the contact route on this site and it will
              be deleted. We keep this simple because the data we hold is simple — one address,
              given voluntarily, used for one purpose.
            </p>
          </div>
        </section>

        {/* CTA */}
        <section id="cta" style={{ borderTop: 0 }}>
          <div className="wrap">
            <div className="cta-final">
              <h2>Incentives, on the record.</h2>
              <p>
                If anything on this page stops being true and the page has not been updated, that is
                a failure you are entitled to call out.
              </p>
              <div className="hero-cta" style={{ justifyContent: 'center', marginTop: 28 }}>
                <a className="btn btn-primary" href="/#cta">
                  Join the waitlist →
                </a>
                <a className="btn btn-ghost" href="/how-we-rank">
                  Read the method
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter note={<>One affiliate partnership · commission reporting not connected</>} />
    </>
  );
}
