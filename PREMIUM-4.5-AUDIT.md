# Premium Commerce 4.5 — live-site audit

**Documentation only.** Nothing in this file has been deployed. Every change it
proposes is gated behind P0 recovery acceptance, per the standing instruction
not to deploy visual or functional changes before that gate.

| | |
|---|---|
| Observed | **2026-12-30, 03:30–03:52 UTC** (09:30–09:52 BST, UTC+6) |
| Target | `https://honesttotal.com` — production, unauthenticated |
| Catalogue state at observation | 218 products, 24 categories, 1 merchant, data verified 2026-12-29 14:17 UTC |
| Method | `curl` from a single client in Dhaka, plus a rendering browser at 375 px and ~1024 px, light and dark |
| Deployed | **Nothing.** No production record was modified |

Read §8 before acting on any of it. Several findings rest on thinner evidence
than the confident ones, and one claim I made verbally was weaker than I
presented it.

---

## 0. What is already right

Recorded first, because the work below must not break any of it.

- **Search is real, not decorative.** `earbuds` → 75 results, `anker` → 69,
  `P30i` → 5, `zzzznothing` → 0. `<script>alert(1)</script>` returns 0 results
  and **zero raw echo** of the tag into the document.
- **The zero-result state is genuinely good**: it names which filters collide,
  says removing one will bring results back, and *keeps the typed query*.
- **The thin-content strategy is well judged.** Categories with ≥3 products get
  crawlable pages at `/products/category/<slug>`; those with ≤2 return **404 with
  `noindex,follow` and `canonical=/products`**, while still working for humans as
  a `?category=` filter (HTTP 200, correct counts). `ttshop-earbuds` (3) is in,
  `ttshop-headphone` (2) is out — the threshold holds exactly. This is the
  opposite of the thin-page mistake made elsewhere, and should be preserved.
- **Image delivery is already strong**: AVIF negotiated, `CF-Cache-Status: HIT`,
  `Cache-Control: public, max-age=86400`, `Age: 54669` observed. The width
  whitelist is tight — 240/480/960 serve, 160/320/640/1280 return a clean 404.
- **Security headers are in place**: HSTS, `X-Frame-Options: DENY`,
  `X-Content-Type-Options: nosniff`, a restrictive `Permissions-Policy`,
  `Referrer-Policy: strict-origin-when-cross-origin`, and a CSP with a
  **per-response nonce** and no `unsafe-inline`.
- **Canonicals are correct on all six routes checked**, and
  `sitemap-products-1.xml` carries **all 218** products.
- **The shipping language is honest.** Where shipping is unknown the page says
  so and shows no total, rather than quietly implying one.

---

## 1. Brand identity and social discovery

### Evidence

| Check | Result |
|---|---|
| `og:image` on `/`, `/products`, `/categories`, `/price-drops` | **0 of 4** |
| `twitter:image` | **0 of 4** |
| `twitter:card` | `summary` (not `summary_large_image`) |
| `<link rel="icon">` anywhere in the HTML | **none found** |
| `GET /favicon.ico` | **404** |
| `GET /apple-touch-icon.png` | **404** |
| `GET /manifest.webmanifest` | **404** |
| `GET /icon.svg` | 200 — the asset exists, nothing points at it |

### Problem

Shared to Facebook, WhatsApp or X, a HonestTotal link renders with **no image at
all**. The browser tab shows a blank icon because the one icon that exists is
never referenced. For a site whose growth depends on links being passed around,
this is the cheapest unclaimed value on the list.

### Proposed

1. An original HonestTotal wordmark — one word, as the brand is written — in the
   Jade palette (Deep Jade `#092C25`, Emerald `#079669`, Soft Mint `#E4F2EB`,
   Warm Ivory `#FAFAF5`, Obsidian `#14201D`).
2. `favicon.ico`, `icon.svg` (referenced), `apple-touch-icon.png`.
3. An Open Graph image that is **our own composition** — wordmark, the promise
   line, and nothing else. **Not a merchant product photograph**, because the
   right to display a licensed image on a product page is not a right to
   republish it as our social card. Per-product OG imagery stays out of scope
   until that licensing question is answered in writing.
4. `twitter:card` → `summary_large_image`, plus `og:image:width/height/alt`.

---

## 2. Image optimization and accessibility

### Evidence

Homepage hero, `GET /` — **already correct**:

```html
<img src="/img/aerofit-...-194644274542?w=960" alt=""
     loading="eager" fetchpriority="high" decoding="async" width="960" height="960">
```

Product page hero, `GET /products/aerofit-2-pro-...-194644274542` — **wrong**:

```html
<img src="/img/aerofit-...-194644274542?w=960" alt=""
     loading="lazy" decoding="async" width="720" height="720">
```

| Check | Homepage | Product page |
|---|---|---|
| `srcset` occurrences | **0** | **0** |
| `alt=""` occurrences | 20 | **7 of 7 images** |
| Hero priority | correct | **lazy — the LCP element** |

Variant bytes measured on one image, with a browser `Accept` header:
`?w=960` → 62,255 B · `?w=480` → 27,528 B · `?w=240` → 4,665 B (different image).

### Problem

Three distinct faults:

1. **The LCP image on the page that earns the money is lazy-loaded.** The
   homepage gets this right, so the correct pattern already exists in the
   codebase — it simply was not applied to the product template.
2. **No `srcset` anywhere**, although the proxy already serves exactly the three
   widths a `srcset` would name. A 375 px phone downloads the 960 px rendition.
3. **Every image has an empty `alt`.** On the product hero this means a screen
   reader announces nothing at all for the only picture of the product.

### Proposed

- `srcset="…?w=240 240w, …?w=480 480w, …?w=960 960w"` with a `sizes` attribute
  matching each real layout slot.
- Product hero → `loading="eager" fetchpriority="high"`, and a `<link rel=preload
  as=image>` carrying the same `imagesrcset`/`imagesizes` so the preload and the
  element agree rather than fetching twice.
- **Alt text requires per-image judgement, not a sweep.** The product hero and
  the variant thumbnails are meaningful and need descriptive names. A card
  thumbnail sitting directly beside the product title it depicts is redundant to
  a screen reader, and `alt=""` is the *correct* value there — filling those in
  would make the listing worse, not better. Every image that is itself a link
  must end up with an accessible name from somewhere, whether the alt text or
  the link's own label.

### Known constraint

The merchant photographs carry the merchant's own award and certification badges
burned into the pixels. They are licensed as supplied. **Cropping them is not
assumed to be permitted** and must not be done on the strength of it looking
tidier.

---

## 3. Performance

### Evidence

First pass, cold, one request each:

| Route | TTFB | Bytes |
|---|---|---|
| `/` | **6.344 s** | 53,195 |
| `/products` | 0.342 s | 91,846 |
| `/families` | 0.354 s | 78,508 |
| `/categories` | 0.367 s | 43,052 |
| `/price-drops` | **6.994 s** | 58,839 |
| `/how-we-rank` | **10.717 s** | 66,783 |

Immediately re-measured, three requests each:

| Route | t1 | t2 | t3 |
|---|---|---|---|
| `/` | 0.496 | 0.403 | 0.430 |
| `/products` | 0.286 | 0.260 | 0.330 |
| `/price-drops` | 0.280 | **5.361** | 0.942 |
| `/how-we-rank` | 0.488 | 0.494 | **2.215** |

Two further one-off stalls were seen on the image path — one request returning
**0 bytes after 18.6 s**, another **dropping the connection after 7.4 s** — and
neither reproduced on retry (the same URLs then answered in 0.1–1.4 s, and the
second turned out to be a width that 404s cleanly).

### Problem

Baseline is healthy at roughly **0.3–0.5 s**. The fault is **tail latency**:
occasional requests take 2–11 s, and a few drop the connection outright.
**5 of the 19 HTML requests in this window exceeded 2 s — 26%, about one in
four** — spread across different routes, plus the two image-path stalls above.
A visitor who meets one of those on their first page may simply leave, and an
averaged metric will never show it.

### What this audit does NOT establish

`cf-cache-status` was absent from the HTML responses. **I previously offered that
as evidence the HTML is not edge-cached, and that was an overstatement.** An
absent header does not establish the cause of tail latency, and it is not treated
as a finding here. The cause is **unknown** and must be established with
measurement before anything is changed.

### Proposed investigation, in order

1. Server-side timing on the slow requests specifically, not on averages —
   distinguish Worker compute, D1 query time and queueing.
2. Correlate with `wrangler d1 insights --time-period 1d --sort-by reads`,
   reading the **full** query text. Never by differencing rolling 24-hour
   totals, which has already produced a negative row count.
3. Check whether the stalls coincide with the 02:17/14:17 runner windows or with
   D1 cold reads, both of which are testable.

### Hard constraint on any caching fix

**The CSP nonce is generated per response.** Caching nonce-bearing HTML at the
edge would serve one nonce to many visitors and destroy the property the CSP
exists to provide. Edge-caching the HTML is therefore **not** an available fix.
If caching is part of the answer it must cache *data* — the query results behind
the page — leaving the nonce freshly minted per response.

---

## 4. Product discovery and taxonomy

### Evidence

Rendered category facet, exactly as shown:

```
Accessories (18)   Alarm System (1)   Baby Monitor (2)   Battery Camera (2)
Home Theater Projectors (4)   PoE Cameras (1)   Powerstrip & Outlet Extender (2)
RoboVac (1)   Series 7 (1)   Smart Floodlight (1)   Smart Lock (1)
TTshop earbuds (3)   TTshop headphone (2)   Video Doorbell (1)   Wireless Charger (2)
clip earbuds (10)   headphone (34)   open ear earbuds (9)   portable projector (5)
sleep headphones (5)   speaker (27)   translation earbuds (3)
true wireless earbuds (24)   voice recorder (4)
```

15 begin with a capital, 9 with lower case. Four — `TTshop earbuds`,
`TTshop headphone`, `Series 7`, `PoE Cameras` — are raw merchant strings;
"TTshop" is a merchant's internal shop name surfacing as a shopper-facing
category.

Listing behaviour: the default tab is **All products (218)**, with
**Product families (30)** beside it. The first four cards are the four AeroFit 2
Pro colourways — identical titles but for the colour word, identical USD 109.99.

Pagination: 48 per page via `?offset=48`; a `rel`-style next link exists.
**`?page=2` is silently ignored** and returns page 1.

Ranking rules on `/`, three of five bullets, confirmed by byte dump:

```
...the merchant published</strong> not an estimate, and not a total we assembled.
...input to ranking</strong> it is not among the things a sort can be ordered by.
...could not verify is not listed</strong> the merchant must be approved...
```

### Problem

Browsing opens on near-duplicates. The taxonomy mixes two casing conventions and
leaks merchant-internal vocabulary. And on the one page that states the site's
integrity promise, three sentences run on with no punctuation between the bold
lead-in and the clause that follows — while the other two read correctly, so it
is inconsistent as well as wrong.

### Proposed

- **Family-first discovery that does not hide variants.** Default the listing to
  families, with every colourway still reachable, still individually
  addressable, and still indexed. Collapsing must be a presentation choice, never
  a removal — each variant keeps its own canonical URL.
- Normalise category display names to one convention, **as a display layer over
  the merchant value**. The stored merchant string is preserved; the original
  value, the normalised value, the rule version and the reason are recorded, as
  every other correction in this system already is.
- Retire merchant-internal names from shopper-facing labels.
- Accept `?page=N` as a synonym for the offset it implies, or reject it visibly.
  Silently serving page 1 is the one behaviour that misleads.
- Repair the three bullets — an em dash or a colon after each bold lead-in.

### Preserve

Existing canonical URLs, the `?category=` filters that keep thin categories
usable, and the ≥3 crawlable threshold described in §0.

---

## 5. Technical SEO

### Evidence

| Surface | State |
|---|---|
| Canonical, all 6 routes | correct and self-referential |
| `sitemap-static.xml` | 29 URLs |
| `sitemap-products-1.xml` | **218 URLs** — full coverage |
| `sitemap-categories.xml` | 12 URLs — the ≥3-product set, by design |
| JSON-LD on `/` | **0 blocks** |
| JSON-LD on a product page | 2 blocks |
| `<html lang>` | `en` |
| Landmarks | `nav` ×2, `main`, `footer`, 7 `aria-label`s |
| Skip-to-content link | **not found** |

### Problem

The homepage carries no structured data at all, while product pages do. There is
no `WebSite`/`SearchAction` or `Organization` block, which is what brand-name
queries key on.

### Proposed

Add `Organization` and `WebSite` + `SearchAction` to the homepage; audit the
existing product blocks for shipping fields that must stay absent rather than be
guessed; add a skip link.

### Limitation

**No ranking improvement may be claimed from this.** Structured data changes how
a result may be presented, not where it ranks, and this site's organic history
already contains one unexplained collapse whose cause was never settled. Record
what was changed and when; claim nothing about position without measurement.

---

## 6. Commercial expansion

### Evidence

| Check | Result |
|---|---|
| Product cards inspected on `/products` | 48 |
| Cards reading **"Shipping not stated"** | **48 of 48** |
| Occurrences of "Shipping USD" sitewide | **0** |
| Occurrences of "free shipping" sitewide | **0** |
| Merchant count shown on `/` and `/products` | **1** |
| Offers listed on the product page inspected | 1 |
| Brand facet | soundcore 118 · Anker 62 · eufy 8 · AnkerWork 1 · Nebula 1 · 28 with no brand |
| Item-price range | USD 9.90 – 6,498.00 |

### Problem

This is the largest gap on the site, and it is commercial rather than technical.

The homepage promises *"Shipping stated, or marked unknown."* The site keeps that
promise honestly — and the answer is **unknown in 100% of cases**, because the
one connected feed carries no shipping data. The delivered-total proposition,
which is the reason to prefer HonestTotal over the merchant's own site, has
therefore **never once been delivered to a visitor**.

With one merchant there is also nothing to compare. The product page's "Offers"
section is a list of one.

### Proposed

Integrate a **second authorized merchant whose feed actually carries shipping
and availability**, and audit that feed field by field *before* building
anything on it — identity, price, availability and shipping measured
independently, as was done for the first feed, where shipping measured 0 of 228
and the merchant was correctly judged ineligible for all-in ranking.

Show a delivered total only where the merchant genuinely provides the data; keep
"not stated" everywhere else.

### Standing limitation

**No cross-merchant comparison may be claimed while one eligible merchant
exists.** Not in copy, not in metadata, not in the pitch. The site's present
honesty on this point is an asset and must survive the expansion.

---

## 7. Execution constraints

Carried forward unchanged:

- Local D1 for load and browser testing. **Never production.**
- Cloudflare free tier. No paid infrastructure.
- Mandatory CI, with **zero bypasses**. Signed commits.
- Image licensing, privacy, affiliate attribution, commission-blind ranking.
- Genuine desktop and mobile previews, both themes, before visual approval.
- "Save first. We earn later." stays.

---

## 8. Known limitations of this audit

Stated plainly, because several findings above are weaker than they read.

1. **One client, one location, tiny n.** Dhaka, 1–3 requests per route, a single
   twenty-minute window. This is field observation, not a measured baseline. The
   tail-latency figures are real observations but an unreliable rate.
2. **No Core Web Vitals were measured.** LCP, CLS and INP are **not** reported
   here. The lazy-hero finding is a markup defect with a known effect on LCP, not
   a measured LCP regression.
3. **The cache-status claim was an overstatement** and has been withdrawn — see
   §3. The cause of tail latency is unknown.
4. **No query-level evidence was collected.** D1 insights were not consulted
   during this window; the performance section proposes that work rather than
   reporting it.
5. **Two viewports only** — 375 px and ~1024 px. The full ladder (320/390/412/480/
   768/1280/1366/1440/1920) was not exercised.
6. **Alt-text counts are counts, not judgements.** Some empty values are correct.
   §2 says which.
7. **Image licensing was not re-verified**, and the badge-cropping question is
   open, not resolved.
8. **`robots.txt` disallows several AI crawlers.** That is an owner policy and is
   recorded here only so it is not later mistaken for a defect.
9. **Nothing here was deployed, and no production record was modified.** The
   observations are reads.

---

## 9. Suggested order, once recovery acceptance passes

Cheapest-first, not most-important-first; §6 is the most important and the
slowest.

| | Work | Why here |
|---|---|---|
| 1 | Favicon, Apple touch icon, OG image, social metadata | Hours of work, visible on every share and every tab |
| 2 | Product-hero priority + `srcset`/`sizes` | The pattern already exists on the homepage |
| 3 | Alt text, per-image | Small, and the accessibility gap is real |
| 4 | The three ranking-rule sentences | Minutes. It is the integrity statement |
| 5 | Tail-latency investigation | Needs measurement before any change |
| 6 | Taxonomy normalisation + family-first discovery | Larger, touches canonical URLs |
| 7 | Homepage structured data, skip link | Small, no claims attached |
| 8 | Second merchant with shipping data | Largest, slowest, worth the most |
