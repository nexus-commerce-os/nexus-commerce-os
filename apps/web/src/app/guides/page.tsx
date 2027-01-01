import type { Metadata } from 'next';

import { SiteFooter } from '@/components/SiteFooter';
import { SHARE, SHARE_TWITTER } from '@/lib/share';

/*
 * /guides — the hub for the buying guides.
 *
 * WHY THIS EXISTS. Thirteen guides were written and every one of them was
 * reachable only by knowing its exact URL, by finding the single link on
 * /about, or by hitting the 404 page. `/guides` itself answered 404 — so a
 * reader who saw /guides/ssd and trimmed the address, which is a thing people
 * do, was told the section did not exist. The guides were in the sitemap, so
 * search engines could reach them; humans largely could not, and the guides
 * could not reach each other at all.
 *
 * TRUTH RULE, inherited from the guides themselves: no prices, no model
 * names, no "best" list, no ranking. This page says what each guide covers
 * and nothing about what anyone should buy.
 *
 * THE LIST IS CHECKED AGAINST THE DIRECTORY by `guides-hub.test.mjs`, in both
 * directions. A new guide that nobody links here fails the build, and so does
 * an entry here for a guide that no longer exists. Writing a guide and
 * orphaning it is the exact mistake this page was created to undo, and it
 * would otherwise be very easy to make twice.
 */

const BASE = 'https://honesttotal.com';

export const metadata: Metadata = {
  title: 'Buying guides — HonestTotal',
  description:
    'Thirteen evergreen guides to how the technology actually works: headphones and noise cancelling, SSDs, mechanical keyboards, OLED televisions and laptops. No prices, no model names, no best lists.',
  alternates: { canonical: '/guides' },
  openGraph: {
    ...SHARE,
    type: 'website',
    url: `${BASE}/guides`,
    title: 'How the thing works, before anyone sells you one.',
    description:
      'Evergreen guides to headphones, SSDs, keyboards, OLED televisions and laptops — category knowledge only, with no product claims.',
  },
  twitter: {
    ...SHARE_TWITTER,
    card: 'summary_large_image',
    title: 'How the thing works, before anyone sells you one.',
    description: 'Thirteen guides. No prices, no model names, no best lists.',
  },
};

/*
 * Grouped the way somebody shopping actually thinks — by the thing they are
 * buying — with the "how to choose" guide first in each group and the deeper
 * explainers under it. The notes are written for this page: repeating each
 * guide's own meta description would make thirteen near-identical lines.
 */
const GROUPS: readonly {
  readonly topic: string;
  readonly items: readonly {
    readonly slug: string;
    readonly title: string;
    readonly note: string;
  }[];
}[] = [
  {
    topic: 'Headphones',
    items: [
      {
        slug: 'over-ear-headphones',
        title: 'How to choose over-ear headphones',
        note: 'Fit, clamp and pad material decide more than any driver specification.',
      },
      {
        slug: 'over-ear-vs-on-ear-vs-in-ear',
        title: 'Over-ear vs on-ear vs in-ear',
        note: 'Three different trades between isolation, comfort over hours, and what you can carry.',
      },
      {
        slug: 'how-anc-works',
        title: 'How noise cancelling actually works',
        note: 'The physics, and why it works so well on engine drone and so poorly on speech.',
      },
      {
        slug: 'anc-on-off-meaning',
        title: 'What ANC on/off actually means',
        note: 'What the switch changes, and what it costs when you leave it on.',
      },
      {
        slug: 'how-noise-cancelling-is-measured',
        title: 'How noise cancelling is measured',
        note: 'What a single decibel figure leaves out, and why two honest numbers can disagree.',
      },
    ],
  },
  {
    topic: 'Storage',
    items: [
      {
        slug: 'ssd',
        title: 'How to choose an SSD',
        note: 'Why 7,000 MB/s almost never matters, and which specifications actually change how a drive feels.',
      },
      {
        slug: 'how-much-ssd-storage-do-you-need',
        title: 'How much storage do you need?',
        note: 'Working out the answer from what you keep, rather than from the next size up.',
      },
      {
        slug: 'ssd-best-practices',
        title: 'Keeping a drive healthy and fast',
        note: 'Free space, firmware and heat — what matters, and the maintenance that does not.',
      },
    ],
  },
  {
    topic: 'Keyboards',
    items: [
      {
        slug: 'mechanical-keyboard',
        title: 'How to choose a mechanical keyboard',
        note: 'Switches, layout and case construction, and which of them you will actually notice.',
      },
      {
        slug: 'should-you-switch-to-a-mechanical-keyboard',
        title: 'Should you switch at all?',
        note: 'What genuinely changes when you do, including the parts people regret.',
      },
    ],
  },
  {
    topic: 'Televisions',
    items: [
      {
        slug: 'oled-tv',
        title: 'How to choose an OLED TV',
        note: 'Burn-in and brightness, discussed honestly rather than dismissed or dramatised.',
      },
      {
        slug: 'how-to-tell-if-your-tv-is-oled',
        title: 'How to tell if your TV is OLED',
        note: 'Checks you can run on a set you already own, without trusting the marketing.',
      },
    ],
  },
  {
    topic: 'Laptops',
    items: [
      {
        slug: 'laptop',
        title: 'How to choose a laptop',
        note: 'Chassis first, chip second — why the order matters more than the benchmark.',
      },
    ],
  },
];

const BREADCRUMB_LD = {
  '@context': 'https://schema.org',
  '@type': 'BreadcrumbList',
  itemListElement: [
    { '@type': 'ListItem', position: 1, name: 'Home', item: BASE },
    { '@type': 'ListItem', position: 2, name: 'Buying guides', item: `${BASE}/guides` },
  ],
};

export default function GuidesIndexPage() {
  const total = GROUPS.reduce((n, group) => n + group.items.length, 0);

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
            <a href="/products">Products</a>
            <a className="active" href="/guides">
              Guides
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
                <span aria-current="page">Buying guides</span>
              </li>
            </ol>
          </nav>
        </div>

        <section className="hero" style={{ borderTop: 0 }}>
          <div className="wrap">
            <h1>How the thing works, before anyone sells you one.</h1>
            <p className="lede">
              {total} guides to the categories we list. They explain how the technology behaves and
              where the specifications mislead &mdash; and they name no model, quote no price and
              rank nothing, because that is a different job and we do it on the{' '}
              <a href="/products">product pages</a>.
            </p>
          </div>
        </section>

        {GROUPS.map((group) => (
          <section key={group.topic}>
            <div className="wrap">
              <h2>{group.topic}</h2>
              <ul className="tick-list">
                {group.items.map((item) => (
                  <li key={item.slug}>
                    <a href={`/guides/${item.slug}`}>{item.title}</a> &mdash; {item.note}
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ))}
      </main>

      <SiteFooter note={<>No prices quoted &middot; no models endorsed</>} />
    </>
  );
}
