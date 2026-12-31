import type { Metadata } from 'next';

import { SiteFooter } from '@/components/SiteFooter';
import { SHARE, SHARE_TWITTER } from '@/lib/share';

/*
 * /how-we-rank — the methodology page.
 *
 * TRUTH RULE FOR THIS FILE: nothing here may describe the ranker as running.
 * No connector, feed, or ranking code exists yet, so every capability is
 * written as the rule the product is built to follow, and §7 states plainly
 * what is not connected. The worked example is labelled ILLUSTRATION and uses
 * Merchant A/B/C — naming a real retailer beside a number we invented would be
 * a fabricated claim about a real company.
 */

const BASE = 'https://honesttotal.com';

export const metadata: Metadata = {
  title: 'How we rank — HonestTotal',
  description:
    'Offers are ordered by the total you actually pay. Incomplete totals are never ranked, and commission is never an input. The full rule, in plain language.',
  alternates: { canonical: '/how-we-rank' },
  openGraph: {
    ...SHARE,
    type: 'article',
    url: `${BASE}/how-we-rank`,
    title: 'The ranking rule, in full, before there is anything to rank.',
    description:
      'Ordered by the total you actually pay. Incomplete totals are never ranked, and commission is never an input.',
  },
  twitter: {
    ...SHARE_TWITTER,
    card: 'summary_large_image',
    title: 'The ranking rule, in full, before there is anything to rank.',
    description: 'Written to be audited, not just believed.',
  },
};

const BREADCRUMB_LD = {
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: `${BASE}/` },
    { '@type': 'ListItem', position: 2, name: 'How we rank', item: `${BASE}/how-we-rank` },
  ],
};

/** Every component of an all-in total, and who supplies it. */
const COMPONENTS = [
  {
    k: 'Item price',
    v: 'What the merchant lists the product at.',
    s: 'From the merchant’s own authorized feed.',
  },
  {
    k: 'Shipping',
    v: 'Delivery to the destination, or a verified free-shipping eligibility.',
    s: 'From the provider, when the provider states it.',
  },
  {
    k: 'Mandatory fees',
    v: 'Anything unavoidable at checkout — handling, surcharges, disposal levies.',
    s: 'From the provider, when disclosed.',
  },
  {
    k: 'Tax',
    v: 'Destination-based in the US, so genuinely unknown without an address.',
    s: 'Not estimated. Comparisons are made pre-tax and labelled as such.',
  },
  {
    k: 'Order-level discounts',
    v: 'Reductions that apply to the order rather than the item.',
    s: 'Only when the provider states them as applicable.',
  },
];

const FRESHNESS = [
  {
    n: 'Live',
    d: 'Observed from the provider just now, with a timestamp for that specific offer.',
    rank: 'Rankable',
    tone: 'ok',
  },
  {
    n: 'Cached',
    d: 'Observed recently and still inside the caching window our licence permits.',
    rank: 'Rankable',
    tone: 'ok',
  },
  {
    n: 'Stale',
    d: 'Older than that window. It may still be correct — but we cannot say so.',
    rank: 'Not ranked',
    tone: 'warn',
  },
  {
    n: 'Unavailable',
    d: 'The provider returned nothing usable, or the offer is out of stock.',
    rank: 'Not ranked',
    tone: 'warn',
  },
  {
    n: 'Illustrative',
    d: 'A worked example on this site. Never a real offer, always labelled.',
    rank: 'Never ranked',
    tone: 'muted',
  },
];

const FAQ = [
  {
    q: 'Why not just show the lowest item price?',
    a: 'Because the item price is not what leaves your account. Two merchants can list the same product at the same price and cost you different amounts once delivery and mandatory fees are added. Ordering by item price puts whichever merchant hides the most cost at the top.',
  },
  {
    q: 'If a total is incomplete, why not estimate the missing part?',
    a: 'An estimate presented inside a total becomes a claim we cannot substantiate — and the whole point of the ranking is that every figure in it can be traced to a source. An offer with an unknown required component is left out of the comparison rather than guessed into it.',
  },
  {
    q: 'How can ranking be commission-blind if you earn commission?',
    a: 'The two are separated structurally rather than by promise. Commission is not part of the data the ordering function receives, so there is no value it could respond to. It is the difference between a rule that is enforced and a rule that is stated.',
  },
  {
    q: 'Do merchants pay to appear higher?',
    a: 'No. There is no paid placement inside results. If sponsored placement is ever introduced it will sit outside the ranked list and be labelled, because a paid position mixed into organic results is indistinguishable from a bribe.',
  },
  {
    q: 'What is actually running today?',
    a: 'One authorised merchant feed, the catalogue built from it, and the ranking. The feed is Soundcore through CJ Affiliate; it is imported twice a day and the products published from it each carry the time their price was read. The catalogue states how many there are at the top of the products page, which is read when that page is served \u2014 a count written into this sentence would be wrong by the next import, and was. What is NOT running is comparison between merchants — that needs a second one — and commission reporting, so we cannot tell you what has been earned rather than that nothing has. The worked example further down this page uses illustrative figures and says so where it does; prices on product pages are real.',
  },
];

export default function HowWeRankPage() {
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
            <a href="/#how">How it works</a>
            <a className="active" href="/how-we-rank">
              How we rank
            </a>
          </nav>
          <a className="btn btn-primary" href="/#cta">
            Join the waitlist
          </a>
        </div>
      </header>

      <main id="main-content" tabIndex={-1}>
        {/* 1 — hero */}
        <section className="hero" style={{ borderTop: 0 }}>
          <div className="wrap">
            <span className="pill-eyebrow">
              <span aria-hidden="true">✦</span>
              <p className="eyebrow">Methodology</p>
            </span>
            <h1 className="hero-h1" style={{ maxWidth: '18ch' }}>
              <span className="h1-underlined">How we</span> <em>rank.</em>
            </h1>
            <p className="lede" style={{ marginTop: 24 }}>
              This page is the whole method, written plainly enough to check. It is here for two
              readers: a shopper deciding whether to trust a result, and a reviewer deciding whether
              to trust us. Both deserve the same answer.
            </p>
            {/*
              THIS BANNER SAID "PRE-LAUNCH. NO MERCHANT FEED, CATALOGUE, OR
              PARTNERSHIP IS CONNECTED YET."

              That stopped being true on 27 November 2026 and stayed on the page
              until 19 December, on the one page whose entire purpose is being
              checkable. The card in §8 had already been corrected; this banner
              sits above the fold and was missed, which is the more visible of
              the two. Its cross-reference was stale as well — it pointed at §7,
              and §7 is now the ordering section.

              What replaces it says the same thing the data says, and no more:
              one authorised feed, one merchant, and the comparison this site
              exists to make still not possible on a single merchant.
            */}
            <p className="prelaunch" style={{ maxWidth: '58ch' }}>
              <b>One merchant so far.</b> A single authorised feed is live and its products are
              real. Comparison between merchants is not — that needs a second one. §8 says exactly
              what is and is not live, in detail.
            </p>
          </div>
        </section>

        {/* 2 — the rule */}
        <section id="rule">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">01 · The rule</p>
              <h2>One rule, and everything else follows from it.</h2>
            </div>
            <div className="rule-card card">
              <p className="rule-quote">
                Offers are ordered by <b>the total you actually pay</b>. If any required part of
                that total is unknown, the offer is <b>not ranked at all</b>.
              </p>
              <p className="muted">
                The second sentence is the one that costs us something. It means a cheap-looking
                offer can be left out of the comparison entirely, and that a comparison can come
                back shorter than you expected — or empty. We would rather show you less than show
                you a number we cannot stand behind.
              </p>
            </div>
          </div>
        </section>

        {/* 3 — all-in breakdown */}
        <section id="all-in">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">02 · All-in price</p>
              <h2>What goes into a total.</h2>
              <p>
                An item price is a headline. The all-in price is the sum a merchant will take from
                you. These are the parts, and where each one has to come from.
              </p>
            </div>
            <div className="comp-list">
              {COMPONENTS.map((c) => (
                <div className="comp card" key={c.k}>
                  <h3>{c.k}</h3>
                  <p>{c.v}</p>
                  <p className="comp-src">{c.s}</p>
                </div>
              ))}
            </div>
            <p className="note">
              Tax is the hardest of these and the most often glossed over. In the United States it
              depends on the delivery address, so without one it is not merely unmeasured — it is
              unknowable. We compare pre-tax and label it, rather than inventing a figure that would
              look precise and be wrong.
            </p>
          </div>
        </section>

        {/* 4 — incomplete data */}
        <section id="incomplete">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">03 · Incomplete data</p>
              <h2>What happens when a cost is missing.</h2>
            </div>
            <div className="flow">
              <div className="flow-step card">
                <span className="flow-n">If</span>
                <p>a required component is missing, ambiguous, or outside the freshness window</p>
              </div>
              <div className="flow-step card">
                <span className="flow-n">Then</span>
                <p>the offer has no all-in price, and is excluded from the comparison</p>
              </div>
              <div className="flow-step card">
                <span className="flow-n">Never</span>
                <p>
                  is it estimated, defaulted to zero, or ranked on item price with the gap hidden
                </p>
              </div>
            </div>
            <p className="note">
              A missing shipping cost is not zero shipping. Treating absent data as a favourable
              value is the single most common way a comparison becomes dishonest, and it is usually
              an accident rather than a decision — which is exactly why the rule is written down.
            </p>
          </div>
        </section>

        {/* 5 — commission-blind */}
        <section id="commission">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">04 · Commission-blind</p>
              <h2>Commission is not an input.</h2>
              <p>
                We expect to earn an affiliate commission when someone buys through a hand-off link.
                That is how the site is meant to pay for itself, and we would rather say so than let
                you discover it.
              </p>
            </div>
            <div className="blind-grid">
              <div className="card blind">
                <h3>What the ordering function receives</h3>
                <ul className="tick-list">
                  <li>Item price, shipping, mandatory fees</li>
                  <li>Freshness state and the source it came from</li>
                  <li>Availability and item condition</li>
                </ul>
              </div>
              <div className="card blind blind-out">
                <h3>What it never receives</h3>
                <ul className="cross-list">
                  <li>Commission rate or expected payout</li>
                  <li>Merchant bids or placement fees</li>
                  <li>Any commercial relationship at all</li>
                </ul>
              </div>
            </div>
            <p className="note">
              The distinction that matters: commission is absent from the input, not merely ignored
              by the logic. A rule that depends on remembering to ignore something eventually fails.
              And there is no paid placement inside results — if sponsored placement is ever
              introduced, it will sit outside the ranked list and carry a label.
            </p>
          </div>
        </section>

        {/* 6 — freshness */}
        <section id="freshness">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">05 · Freshness</p>
              <h2>Every offer carries a state.</h2>
              <p>
                A price is a claim about a moment. These are the states an offer can be in, and
                whether it is allowed into a comparison.
              </p>
            </div>
            <div className="fresh-table" role="table" aria-label="Freshness states">
              <div className="fresh-head" role="row">
                <span role="columnheader">State</span>
                <span role="columnheader">Meaning</span>
                <span role="columnheader">In the ranking</span>
              </div>
              {FRESHNESS.map((f) => (
                <div className="fresh-row" role="row" key={f.n}>
                  <span role="cell">
                    <b className={`fstate f-${f.tone}`}>{f.n}</b>
                  </span>
                  <span role="cell">{f.d}</span>
                  <span role="cell" className={`frank fr-${f.tone}`}>
                    {f.rank}
                  </span>
                </div>
              ))}
            </div>
            <p className="note">
              Freshness is only as precise as the source allows. Where a provider timestamps a whole
              catalogue rather than each offer, that is what we can honestly say — a catalogue-level
              time is recorded as such and never presented as the moment a particular price was
              seen.
            </p>
          </div>
        </section>

        {/* 7 — illustrative example */}
        <section id="example">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">06 · Worked example</p>
              <h2>The rule, applied.</h2>
              <p>
                Nothing below is a real offer. The merchants are placeholders and the figures are
                invented to show the mechanism — which is the only thing this example is for.
              </p>
            </div>
            <div className="demo-panel">
              <div className="dp-glow" aria-hidden="true" />
              <div className="dp-head">
                <div>
                  <b>Same product, three offers</b>
                  <span className="dp-sub">Figures invented to demonstrate the rule</span>
                </div>
                <span className="dp-badge">ILLUSTRATION</span>
              </div>
              <div className="ex-table" role="table" aria-label="Illustrative comparison">
                <div className="ex-head" role="row">
                  <span role="columnheader">Merchant</span>
                  <span role="columnheader">Item</span>
                  <span role="columnheader">Shipping</span>
                  <span role="columnheader">All-in</span>
                  <span role="columnheader">Result</span>
                </div>
                <div className="ex-row" role="row">
                  <span role="cell">Merchant A</span>
                  <span role="cell" className="mono">
                    $340.00
                  </span>
                  <span role="cell" className="mono">
                    $0.00 verified
                  </span>
                  <span role="cell" className="mono ex-win">
                    $340.00
                  </span>
                  <span role="cell">
                    <b className="ex-badge win">Ranked 1st</b>
                  </span>
                </div>
                <div className="ex-row" role="row">
                  <span role="cell">Merchant B</span>
                  <span role="cell" className="mono">
                    $328.00
                  </span>
                  <span role="cell" className="mono">
                    $24.00
                  </span>
                  <span role="cell" className="mono">
                    $352.00
                  </span>
                  <span role="cell">
                    <b className="ex-badge">Ranked 2nd</b>
                  </span>
                </div>
                <div className="ex-row" role="row">
                  <span role="cell">Merchant C</span>
                  <span role="cell" className="mono">
                    $325.00
                  </span>
                  <span role="cell" className="mono ex-unknown">
                    unknown
                  </span>
                  <span role="cell" className="mono ex-unknown">
                    —
                  </span>
                  <span role="cell">
                    <b className="ex-badge out">Not ranked</b>
                  </span>
                </div>
              </div>
              <p className="ex-note">
                Merchant C has the lowest item price and does not appear. Merchant B looks cheapest
                until delivery is counted. Merchant A wins on the only number that reaches your
                account.
              </p>
              {/*
               * THE SENTENCE THAT STOPS THIS EXAMPLE OVERSELLING.
               *
               * Everything above is true about the rule and false about
               * today. Every product in the live catalogue is Merchant C:
               * one merchant, and that merchant states no shipping, so
               * nothing has a delivered total and nothing can be ranked by
               * one. A reader who met this table without the next paragraph
               * would reasonably conclude the site does this now.
               *
               * Saying so costs nothing we are entitled to keep. It is also
               * the one fact a visitor most needs, and burying it under a
               * demonstration of the mechanism would be the exact move this
               * page exists to argue against.
               */}
              <p className="ex-note ex-today">
                <b>Today, every product is Merchant C.</b> One merchant is connected and it states
                no shipping, so no product in the catalogue has a delivered total and none can be
                ranked by one. The rule above is implemented and tested; it is waiting on merchants
                who publish what delivery costs. Until then the catalogue shows item prices and
                says, on every card, that the delivered cost is unknown.
              </p>
            </div>
          </div>
        </section>

        {/* 8 — disclosure summary */}
        {/* 07 — the orders a reader can ask for */}
        <section id="ordering">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">07 · Ordering</p>
              <h2>What each sort actually orders by.</h2>
            </div>
            <div className="card">
              <ul className="tick-list">
                <li>
                  <strong>Lowest / highest item price</strong> — the price the merchant published
                  for the item. Shipping is excluded, and the card says so in the same breath.
                </li>
                <li>
                  <strong>Lowest verified delivered total</strong> — item plus shipping plus
                  mandatory fees, every part of it stated by the merchant.{' '}
                  <b>This order is not offered at the moment</b>, because no product has a delivered
                  total for it to sort by: offering a control that cannot change what you see is a
                  decoration, and this site does not ship those. It returns to the menu the day a
                  merchant states shipping.
                </li>
                <li>
                  <strong>Biggest verified price drop</strong> — measured against{' '}
                  <em>that offer&rsquo;s own</em> highest price we observed in the last 90 days.
                  Another merchant being cheaper is a cheaper merchant, not a drop, and is never
                  ranked as one.
                </li>
                <li>
                  <strong>Newest products</strong> — first published, not last re-checked, so
                  re-verifying the catalogue does not make all of it new again.
                </li>
                <li>
                  <strong>Most recently verified</strong> — when we last confirmed the offer.
                </li>
                <li>
                  <strong>Search relevance</strong> — offered only when you have typed something.
                  Rows containing your phrase as a phrase come first, then the shortest title. It is
                  a tie-break, not a scoring engine, and we would rather say that than imply more.
                </li>
              </ul>
            </div>
            <div className="two-col">
              <div className="card blind">
                <h3>Three rules every one of them obeys</h3>
                <ul className="tick-list">
                  <li>
                    An unknown price is not zero. Unknowns go last — including in the descending
                    order, where the naive answer would put them first.
                  </li>
                  <li>
                    Unknown shipping is not free. A missing part of a total is never treated as 0.
                  </li>
                  <li>
                    Two currencies are not compared. We hold no authorised exchange rate, so prices
                    are grouped by currency rather than converted. There is no &ldquo;lower&rdquo;
                    between $9 and &euro;9 that we are entitled to assert.
                  </li>
                </ul>
              </div>
              <div className="card blind blind-out">
                <h3>What no sort reads</h3>
                <ul className="cross-list">
                  <li>Commission, payout, or expected earnings</li>
                  <li>Any placement fee or merchant bid</li>
                  <li>Which link we are paid more for</li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section id="disclosure">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">08 · Money and status</p>
              <h2>How we would be paid, and what is not connected.</h2>
            </div>
            <div className="two-col">
              <div className="card blind">
                <h3>The commercial model</h3>
                <ul className="tick-list">
                  <li>You are handed off to the merchant’s own checkout</li>
                  <li>You pay the merchant directly — we never take custody of money or orders</li>
                  <li>
                    A merchant may pay us a referral commission on a completed purchase, disclosed
                    before you leave
                  </li>
                  <li>That commission is invisible to the ordering function</li>
                </ul>
              </div>
              <div className="card blind blind-out">
                <h3>What is not true yet</h3>
                <ul className="cross-list">
                  <li>
                    One merchant, so nothing is actually being compared — a single seller cannot be
                    the cheapest of anything
                  </li>
                  <li>
                    No merchant has stated shipping for any product, so there is no verified
                    delivered total on the site at all
                  </li>
                  <li>
                    Commission reporting is not connected, so our own earnings are{' '}
                    <strong>unavailable</strong> — which is not the same as zero, and we will not
                    print a zero we cannot stand behind
                  </li>
                  <li>No ratings or reviews, because we have none to show</li>
                </ul>
              </div>
            </div>
            <p className="note">
              This section used to say nothing was connected at all. As of 12 December 2026 one
              authorised feed is live — Soundcore, through CJ Affiliate — and the catalogue on this
              site is built from it: 217 real offers, each price one that merchant published, with
              581 price observations recorded behind them. The links out are real affiliate links.
              What has not changed is the part above: a page that overstates its own status has
              already broken the rule it is describing, and the honest headline today is that there
              is one merchant and no stated shipping, so the all-in comparison this site exists for
              cannot be performed yet.
            </p>
          </div>
        </section>

        {/* 9 — FAQ */}
        <section id="faq">
          <div className="wrap">
            <div className="sec-head">
              <p className="eyebrow">09 · Questions</p>
              <h2>The awkward ones.</h2>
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

        {/* 10 — CTA */}
        <section id="cta" style={{ borderTop: 0 }}>
          <div className="wrap">
            <div className="cta-final">
              <h2>Hold us to this page.</h2>
              <p>
                It is written to be checkable. If a result on this site ever contradicts what is
                described here, the result is wrong — not the rule.
              </p>
              <div className="hero-cta" style={{ justifyContent: 'center', marginTop: 28 }}>
                <a className="btn btn-primary" href="/#cta">
                  Join the waitlist →
                </a>
                <a className="btn btn-ghost" href="/">
                  Back to home
                </a>
              </div>
            </div>
          </div>
        </section>
      </main>

      <SiteFooter
        note={<>Illustrative figures · one merchant connected · no commission reporting</>}
      />
    </>
  );
}
