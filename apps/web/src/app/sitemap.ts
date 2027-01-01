import type { MetadataRoute } from 'next';

/*
 * Built at export time into a static sitemap.xml. The list is maintained by
 * hand on purpose: with five-odd routes, an explicit list a reviewer can read
 * beats a clever crawler of the filesystem — and a page missing from here is
 * a deliberate decision, not an accident.
 */

export const dynamic = 'force-static';

const BASE = 'https://honesttotal.com';

export default function sitemap(): MetadataRoute.Sitemap {
  return [
    { url: `${BASE}/`, changeFrequency: 'weekly', priority: 1 },
    { url: `${BASE}/how-we-rank`, changeFrequency: 'monthly', priority: 0.9 },
    /*
     * Both are rendered by the catalogue Worker, not exported by this build,
     * so they are listed here by hand like every other entry. /price-drops
     * changes whenever an import run records a lower price — twice a day at
     * most — and /categories changes when a category gains or loses its last
     * product, which is rarer.
     */
    /*
     * /products — THE CATALOGUE ITSELF — was missing from every sitemap.
     *
     * All 215 product pages were listed, and the page they all hang from was
     * not, because this file lists the statically exported routes and
     * /products is rendered by the Worker. So the one URL that links to the
     * most of the catalogue, and the only one whose content changes with
     * every import, was the one URL never submitted.
     *
     * It is not a static export, and that is precisely why it has to be
     * written down here by hand rather than discovered.
     */
    { url: `${BASE}/products`, changeFrequency: 'daily', priority: 1 },
    { url: `${BASE}/categories`, changeFrequency: 'weekly', priority: 0.9 },
    /* Worker-rendered like /products and /categories, so listed by hand for
     * the same reason: nothing here discovers it. */
    { url: `${BASE}/families`, changeFrequency: 'daily', priority: 0.9 },
    { url: `${BASE}/price-drops`, changeFrequency: 'daily', priority: 0.9 },
    { url: `${BASE}/verified-savings`, changeFrequency: 'monthly', priority: 0.9 },
    { url: `${BASE}/commission-blind`, changeFrequency: 'monthly', priority: 0.9 },
    { url: `${BASE}/for-developers`, changeFrequency: 'monthly', priority: 0.7 },
    /*
     * The hub comes before the guides it links to. It did not exist until
     * 1 Jan 2027, when /guides answered 404 while all thirteen guides under
     * it were listed here — search engines could reach them, readers could
     * not, and the guides could not reach each other.
     */
    { url: `${BASE}/guides`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE}/guides/over-ear-headphones`, changeFrequency: 'monthly', priority: 0.8 },
    {
      url: `${BASE}/guides/over-ear-vs-on-ear-vs-in-ear`,
      changeFrequency: 'monthly',
      priority: 0.8,
    },
    { url: `${BASE}/guides/how-anc-works`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE}/guides/anc-on-off-meaning`, changeFrequency: 'monthly', priority: 0.8 },
    {
      url: `${BASE}/guides/how-noise-cancelling-is-measured`,
      changeFrequency: 'monthly',
      priority: 0.8,
    },
    { url: `${BASE}/guides/oled-tv`, changeFrequency: 'monthly', priority: 0.8 },
    {
      url: `${BASE}/guides/how-to-tell-if-your-tv-is-oled`,
      changeFrequency: 'monthly',
      priority: 0.8,
    },
    { url: `${BASE}/guides/ssd`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE}/guides/ssd-best-practices`, changeFrequency: 'monthly', priority: 0.8 },
    {
      url: `${BASE}/guides/how-much-ssd-storage-do-you-need`,
      changeFrequency: 'monthly',
      priority: 0.8,
    },
    { url: `${BASE}/guides/laptop`, changeFrequency: 'monthly', priority: 0.8 },
    { url: `${BASE}/guides/mechanical-keyboard`, changeFrequency: 'monthly', priority: 0.8 },
    {
      url: `${BASE}/guides/should-you-switch-to-a-mechanical-keyboard`,
      changeFrequency: 'monthly',
      priority: 0.8,
    },
    { url: `${BASE}/about`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE}/disclosure`, changeFrequency: 'monthly', priority: 0.5 },
    { url: `${BASE}/privacy`, changeFrequency: 'monthly', priority: 0.4 },
    { url: `${BASE}/terms`, changeFrequency: 'monthly', priority: 0.4 },
    { url: `${BASE}/cookies`, changeFrequency: 'monthly', priority: 0.3 },
    { url: `${BASE}/contact`, changeFrequency: 'monthly', priority: 0.6 },
    { url: `${BASE}/faq`, changeFrequency: 'monthly', priority: 0.8 },
  ];
}
