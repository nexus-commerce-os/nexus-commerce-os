import type { Metadata } from 'next';

import { SiteFooter } from '@/components/SiteFooter';
import { SHARE, SHARE_TWITTER } from '@/lib/share';

/*
 * /cookies — a cookie policy for a site that sets no cookies.
 *
 * TRUTH RULE FOR THIS FILE: the central claim was verified at runtime, not
 * inferred. `document.cookie` is empty on a loaded page, every script and
 * stylesheet in the build is same-origin /_next/*, and the only browser
 * storage the site writes is localStorage: `nexus-theme`, written by the theme
 * toggle in page.tsx, and `ht-watchlist`, written by the save control on the
 * catalogue. Neither is a cookie and the page says so rather than quietly
 * counting them as cookies — or quietly omitting them.
 *
 * THE WATCHLIST BROKE A SENTENCE ON THIS PAGE AND THE SENTENCE WAS CORRECTED
 * RATHER THAN SOFTENED. It used to read "local storage stays on your device
 * unless a script deliberately reads and sends it, and nothing here does".
 * Opening /watchlist now posts the saved slugs to /api/catalog/watched to look
 * up today's prices, so a script here DOES read and send one key. The honest
 * version names it, says what travels, and says what does not.
 *
 * The page exists despite having almost nothing to declare because reviewers
 * and visitors look for the URL. It is kept short instead of padded: inventing
 * categories ("strictly necessary", "performance", "targeting") for cookies
 * that do not exist would be exactly the box-ticking this site argues against.
 */

const BASE = 'https://honesttotal.com';
/*
 * BUMPED WHEN THE PAGE'S SUBSTANCE CHANGES, NOT WHEN ITS PROSE DOES.
 *
 * 5 August 2026 stood through several rewrites of the wording because the
 * facts were the same: no cookies, one theme key, nothing sent. The watchlist
 * changed a fact - a second key, and the first data this site sends back from
 * a visitor's browser - so the date moves with it.
 */
const EFFECTIVE = '1 January 2027';

export const metadata: Metadata = {
  title: 'Cookies — HonestTotal',
  description:
    'This site sets no cookies at all — not analytics, not advertising, not “strictly necessary”. Here is how to verify that yourself in about ten seconds.',
  alternates: { canonical: '/cookies' },
  openGraph: {
    ...SHARE,
    type: 'article',
    url: `${BASE}/cookies`,
    title: 'A cookie policy for a site with no cookies.',
    description:
      'No analytics, no advertising, not even a “strictly necessary” one. Verifiable in your own browser in ten seconds.',
  },
  twitter: {
    ...SHARE_TWITTER,
    card: 'summary_large_image',
    title: 'A cookie policy for a site with no cookies.',
    description: 'Nothing to consent to, so nothing to ask. Check it yourself — here is how.',
  },
};

/** Browser storage this site does and does not use. */
const STORAGE = [
  {
    n: 'Cookies',
    d: 'None. Not analytics, not advertising, not session, not “strictly necessary”. The count is zero, not small.',
    state: 'None',
    tone: 'ok',
  },
  {
    n: 'Local storage',
    d: 'Two keys, neither written unless you ask for it. nexus-theme holds the word “light” or “dark” if you press the theme toggle, and never leaves your browser. ht-watchlist holds the products you pressed Save on — a slug, a title, a date and the price we showed you — and opening your watchlist sends those slugs to us to look up today’s prices. Both are described below.',
    state: 'Two keys',
    tone: 'warn',
  },
  {
    n: 'Session storage',
    d: 'Nothing. The site writes no session storage at all.',
    state: 'None',
    tone: 'ok',
  },
  {
    n: 'Third-party storage',
    d: 'Impossible here — there are no third-party scripts, frames or embeds to set anything. No fonts, no CDN, no social widgets, no video players.',
    state: 'None',
    tone: 'ok',
  },
];

/** How a sceptical reader can confirm all of the above without trusting us. */
const VERIFY = [
  'Open your browser’s developer tools — F12 on Windows, ⌥⌘I on a Mac',
  'Go to the Application tab (Chrome, Edge) or Storage tab (Firefox, Safari)',
  'Look under Cookies for honesttotal.com — the list is empty',
  'Look under Local Storage — nexus-theme appears only if you have used the theme toggle, ht-watchlist only if you have saved a product',
  'Save a product, then read ht-watchlist yourself: a slug, a title, a date and a price, and nothing that identifies you',
  'Open the Network tab and reload: every request goes to honesttotal.com and nowhere else',
];

const FAQ = [
  {
    q: 'Every site needs at least one cookie, surely?',
    a: 'No — that belief comes from sites that need to remember who you are. This one has no accounts to log into, no basket to keep, and no personalisation to restore, so there is nothing a cookie would be for. Even the theme toggle uses local storage instead, because it never needs to be sent to a server.',
  },
  {
    q: 'Is local storage not just a cookie with a different name?',
    a: 'They are genuinely different in the way that matters. A cookie is attached to every request your browser makes to us, relevant or not; local storage stays on your device until a script deliberately reads and sends it. One of our two keys never moves at all: the theme. The other, your watchlist, moves only when you open the watchlist page, and only as a list of product addresses with no name, cookie or identifier beside it — so we learn what some browser asked the price of, and never whose. This page would rather say that plainly than hide behind the distinction.',
  },
  {
    q: 'So why is there no consent banner?',
    a: 'Because there is nothing to consent to. Banners exist because sites set tracking cookies before you have agreed and need permission after the fact. A banner here would ask you to approve something that does not happen, which is theatre — and it would train you to click through the next one without reading it.',
  },
  {
    q: 'What would make this page change?',
    a: 'Adding analytics, embedding anything from another domain, or building a product that needs to remember a session. Any of those would be published here first, named specifically, and dated — and if consent were genuinely required, the banner would arrive with it rather than as an afterthought. Two have now happened, both on 1 January 2027 and both described above: outbound click counting, which is built and switched off, and the watchlist, which is a second local-storage key. Neither sets a cookie, which is why the count on this page is still zero.',
  },
  {
    q: 'Does your host set anything?',
    a: 'Cloudflare, which serves this site, can set cookies for security features such as bot mitigation on some configurations. None is set on this site as configured today, which is why the check above comes back empty — but our host is infrastructure we do not fully control, so if that ever changes this page will say so.',
  },
];

const BREADCRUMB_LD = {
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${BASE}/` },
    { '@type': 'ListItem', position: 2, name: 'Cookies', item: `${BASE}/cookies` },
  ],
};

const FAQ_LD = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ.map((f) => ({
    '@type': 'Question',
    name: f.q,
    acceptedAnswer: { '@type': 'Answer', text: f.a },
  })),
};

export default function CookiesPage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(BREADCRUMB_LD) }}
      />
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(FAQ_LD) }}
      />

      <header className="nav">
        <div className="wrap nav-in">
          <a className="brand" href="/" aria-label="HonestTotal home">
            <span className="mk" aria-hidden="true" />
            HonestTotal
          </a>
          <nav className="nav-links">
            <a href="/">Home</a>
            <a href="/privacy">Privacy</a>
            <a className="active" href="/cookies">
              Cookies
            </a>
          </nav>
          <a className="btn btn-primary" href="/#cta">
            Join the waitlist
          </a>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        <div className="wrap">
          <nav className="crumbs" aria-label="Breadcrumb">
            <ol>
              <li>
                <a href="/">Home</a>
              </li>
              <li>
                <span aria-current="page">Cookies</span>
              </li>
            </ol>
          </nav>
        </div>

        {/* 1 — hero */}
        <section className="hero" style={{ borderTop: 0 }}>
          <div className="wrap">
            <span className="pill-eyebrow">
              <span aria-hidden="true">✦</span>
              <p className="eyebrow">Cookies</p>
            </span>
            <h1 className="hero-h1" style={{ maxWidth: '20ch' }}>
              <span className="h1-underlined">There are</span> <em>none.</em>
            </h1>
            <p className="lede" style={{ marginTop: 24 }}>
              Not analytics cookies, not advertising cookies, not even a &ldquo;strictly
              necessary&rdquo; one. This page exists because you looked for it — and because a claim
              this specific ought to be checkable rather than asserted.
            </p>
            <p className="prelaunch" style={{ maxWidth: '58ch' }}>
              <b>Effective {EFFECTIVE}.</b> Kept short on purpose. Inventing categories for cookies
              that do not exist would be the same box-ticking this site was built to argue against.
            </p>
          </div>
        </section>

        {/* 2 — the table */}
        <section id="storage">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">01 · Browser storage</p>
              <h2>Everything this site puts on your device.</h2>
              <p>One word, and only if you press the theme toggle.</p>
            </div>
            <div className="fresh-table" role="table" aria-label="Browser storage used">
              <div className="fresh-head" role="row">
                <span role="columnheader">Type</span>
                <span role="columnheader">What we use it for</span>
                <span role="columnheader">Count</span>
              </div>
              {STORAGE.map((s) => (
                <div className="fresh-row" role="row" key={s.n}>
                  <span role="cell">
                    <b className={`fstate f-${s.tone}`}>{s.n}</b>
                  </span>
                  <span role="cell">{s.d}</span>
                  <span role="cell" className={`frank fr-${s.tone}`}>
                    {s.state}
                  </span>
                </div>
              ))}
            </div>
            <p className="note">
              Local storage is listed here even though it is not a cookie, because omitting it on a
              technicality would be the sort of narrow truth this site is supposed to avoid. It
              holds the word <span className="mono">light</span> or{' '}
              <span className="mono">dark</span>. That is the whole of it.
            </p>
          </div>
        </section>

        {/* 3 — verify it yourself */}
        <section id="verify">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">02 · Do not take our word</p>
              <h2>Check it yourself, in about ten seconds.</h2>
              <p>
                Any claim about cookies can be verified by the person reading it, which makes this
                one of the few promises on the internet you never have to trust.
              </p>
            </div>
            <div className="card blind" style={{ maxWidth: 760 }}>
              <h3>In your own browser</h3>
              <ul className="tick-list">
                {VERIFY.map((v) => (
                  <li key={v}>{v}</li>
                ))}
              </ul>
            </div>
            <p className="note">
              If you find a cookie we have not disclosed, that is a defect and we want to know:
              email <a href="mailto:privacy@honesttotal.com">privacy@honesttotal.com</a> and this
              page gets corrected the same day.
            </p>
          </div>
        </section>

        {/* 3.5 — the one thing counted */}
        <section id="counted">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">02b &middot; The one thing we count</p>
              <h2>We count clicks out, and nothing about you.</h2>
            </div>
            <p className="lede">
              <strong>Not running yet.</strong> This was built on <strong>1 January 2027</strong>{' '}
              and is switched <strong>off</strong> in production. Nothing is being counted as you
              read this, and we would rather say so here than let this page run ahead of the code.
            </p>
            <p>
              What it will do, once it is turned on: clicking <em>Visit&nbsp;&lt;merchant&gt;</em>{' '}
              will pass through this site on its way out, we will add <strong>1</strong> to a tally
              for that offer, for that day, and send you on. The whole record would be an offer, a
              date and a number. Today the link goes straight to the merchant and no tally is kept.
            </p>
            <p>
              It is off because routing a click through our own server makes the journey to the shop
              depend on our database. That database has failed before. A shopper unable to reach a
              merchant is a worse outcome than our not knowing whether they did, so it stays off
              until we are satisfied the database is steady &mdash; and this page will say so when
              that changes.
            </p>
            <p>
              There is no cookie in it, no address, no browser string, no session and no referrer
              &mdash; not as a policy, but because the table has no column that could hold one. You
              remain indistinguishable from every other reader, which is the promise this page has
              always made and still makes.
            </p>
            <p>
              Two honest limits. Automated traffic is counted too and nothing separates it out, so
              the number is <strong>recorded clicks</strong> and never people. And the count is
              best-effort: if it fails, your click still goes through. We would rather lose the
              number than your place in the queue.
            </p>
          </div>
        </section>

        {/* 3.6 — the one thing stored */}
        <section id="watchlist">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">02c &middot; The one thing we store</p>
              <h2>Your watchlist is a key in your browser.</h2>
            </div>
            <p className="lede">
              Built on <strong>1 January 2027</strong>, and on this site from the release that
              carries this page &mdash; the control and this description ship together, so if you
              are reading this, it is running. Press <em>Save</em> on a product and one line goes
              into <code>ht-watchlist</code> in this browser&rsquo;s local storage: the
              product&rsquo;s address, its name, today&rsquo;s date and the price we showed you.
              Nothing is created on our side, because there is nothing on our side for it to be
              created in.
            </p>
            <p>
              That is the whole reason it works this way. A watchlist normally means an account, and
              an account means a row that says <em>this person wants this product</em> &mdash; a
              shopping-intent record, which is the most commercially valuable thing a site like this
              could collect and the thing this page exists to say we do not. We have no accounts, so
              we built the feature in the only place left: your machine.
            </p>
            <p>
              <strong>One thing does leave.</strong> When you open your watchlist, your browser
              sends us the list of product addresses on it &mdash; a POST to{' '}
              <code>/api/catalog/watched</code> &mdash; so we can answer with today&rsquo;s prices.
              It is a POST and not a link precisely so the list is not in a URL, where it would land
              in a request log. The request carries no cookie, no name and no identifier, we write
              nothing down when we answer it, and the answer is not cached. What we can see is that
              some browser asked the price of some products; what we cannot see is whose.
            </p>
            <p>
              What follows from that is worth saying out loud rather than leaving you to work out.
              Another browser shows a different list, and there is no syncing it &mdash; the same
              property that stops anyone, us included, from collecting it. Clearing your browser
              storage deletes it with no way for us to restore it. And{' '}
              <strong>we cannot email you when a price falls</strong>, because we do not know your
              address and do not know what you are watching. The list tells you what changed when
              you come back to it.
            </p>
            <p>
              The comparison on that page is against <em>your own</em> record: &ldquo;down $3 since
              you saved it&rdquo; means the figure your browser kept, against the figure we publish
              now. It is not the same claim as a verified drop on{' '}
              <a href="/price-drops">price drops</a>, which is a reduction this pipeline watched
              happen in its own price history. Two different statements, kept under two different
              names.
            </p>
          </div>
        </section>

        {/* 4 — no banner */}
        <section id="banner">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">03 · The missing banner</p>
              <h2>Why nothing pops up.</h2>
            </div>
            <div className="card rule-card">
              <p className="rule-quote">
                A consent banner asks permission for something already happening. Nothing is
                happening — so a banner here would ask you to approve{' '}
                <b>an event that does not occur</b>.
              </p>
              <p className="muted">
                There is a second reason. Every unnecessary banner teaches people to dismiss the
                next one without reading it, including the ones that genuinely matter. Adding one
                for appearances would make the web very slightly worse in exchange for looking
                compliant.
              </p>
            </div>
          </div>
        </section>

        {/* 5 — what would change */}
        <section id="changes">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">04 · When this changes</p>
              <h2>What would have to happen.</h2>
            </div>
            <div className="two-col">
              <div className="card blind">
                <h3>Would require an update here</h3>
                <ul className="tick-list">
                  <li>
                    Adding analytics of any kind, cookie-based or not &mdash;{' '}
                    <strong>this happened on 1 January 2027</strong>, and is described above
                  </li>
                  <li>
                    Storing anything in your browser beyond the theme &mdash;{' '}
                    <strong>this happened on 1 January 2027</strong> too: the watchlist, described
                    above, which is also the first feature that sends anything from your browser
                    back to us
                  </li>
                  <li>Embedding anything served from another domain</li>
                  <li>A product feature that needs to remember a session</li>
                  <li>Our host beginning to set a cookie on this configuration</li>
                </ul>
              </div>
              <div className="card blind blind-out">
                <h3>Would not change regardless</h3>
                <ul className="cross-list">
                  <li>No advertising cookies — there is no advertising on this site</li>
                  <li>No third-party tracking or data-broker tags, ever</li>
                  <li>No selling or sharing of anything about you</li>
                  <li>No silent change: this page is updated before, not after</li>
                </ul>
              </div>
            </div>
            <p className="note">
              The full picture of what we hold — which is one email address, if you gave us one — is
              on the <a href="/privacy">privacy page</a>. This page covers only what lands in your
              browser.
            </p>
          </div>
        </section>

        {/* 6 — FAQ */}
        <section id="faq">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">05 · Questions</p>
              <h2>Fair scepticism.</h2>
            </div>
            <div className="faq">
              {FAQ.map((f) => (
                <details key={f.q}>
                  <summary>{f.q}</summary>
                  <p>{f.a}</p>
                </details>
              ))}
            </div>
          </div>
        </section>

        {/* 7 — CTA */}
        <section id="cta" style={{ borderTop: 0 }}>
          <div className="wrap">
            <div className="cta-final">
              <h2>The shortest policy on the site.</h2>
              <p>
                It stays short for as long as the answer stays zero — and it changes before the
                answer does.
              </p>
              <div className="hero-cta" style={{ justifyContent: 'center', marginTop: 28 }}>
                <a className="btn btn-primary" href="/#cta">
                  Join the waitlist →
                </a>
                <a className="btn btn-ghost" href="/privacy">
                  Read the privacy page
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter note={<>Cookies set: 0 · effective {EFFECTIVE}</>} />
    </>
  );
}
