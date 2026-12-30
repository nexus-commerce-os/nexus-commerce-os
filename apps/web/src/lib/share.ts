import type { Metadata } from 'next';

/*
 * THE SOCIAL SHARING CARD, WRITTEN ONCE.
 *
 * Measured on the build of 2026-12-30: twenty-five of this app's twenty-six
 * exported pages emitted no og:image at all, and the twenty-sixth did only
 * because it is the one page that does not declare its own `openGraph` block.
 * Next's metadata does not merge an `openGraph` object with its parent's — it
 * REPLACES it — so every page that set a title and a description for sharing
 * silently discarded the image the root layout had declared.
 *
 * That is why this is a spread rather than a default: `openGraph: { ...SHARE,
 * title, description }` cannot lose the image, and a page that forgets the
 * spread is caught by test/brand-identity.test.mjs.
 *
 * WHY THE CARD IS OURS AND NOT A PRODUCT PHOTOGRAPH. A platform that reads
 * og:image fetches the bytes and re-hosts them on its own domain. Being
 * permitted to display an authorised merchant's photograph on this site is
 * not the same permission as letting someone else keep a copy, and "do not
 * treat access to an image URL as permission to republish it" is the standing
 * rule. The card is original artwork, rendered from
 * scripts/brand/render-brand-assets.py.
 *
 * WHAT IT MAY SAY. Only what does not expire: the name, the promise, the
 * ranking rule. No product, no price, no merchant, no count — a committed PNG
 * cannot be kept in step with a live catalogue, and INC-0009 is what it costs
 * when a static surface tries.
 */
export const SHARE_IMAGE = 'https://honesttotal.com/og-default.png';

export const SHARE_IMAGE_ALT =
  'HonestTotal — Save first. We earn later. Commission never changes the order.';

/*
 * Both are plain objects, NOT `as const`. Next's metadata types want mutable
 * arrays, and a readonly tuple from `as const` is rejected at the spread site
 * with an error that names the page rather than this file.
 */

/** Spread into any page's `openGraph`. */
export const SHARE: Pick<NonNullable<Metadata['openGraph']>, 'images'> = {
  images: [{ url: SHARE_IMAGE, width: 1200, height: 630, alt: SHARE_IMAGE_ALT }],
};

/** Spread into any page's `twitter`. */
export const SHARE_TWITTER: Pick<NonNullable<Metadata['twitter']>, 'images'> = {
  images: [SHARE_IMAGE],
};
