# Merchant candidates: what was measured, what was read, and what nobody here knows

**Status:** research only. **No candidate named here is an affiliate partner, has
been applied to, or has been contacted.** Nothing in this document is a claim
about a relationship.

**How to read the evidence labels.** Four states, kept apart on purpose, because
collapsing them is how a plan becomes a guess:

| | |
|---|---|
| **MEASURED** | read from this project's own production data |
| **DOCUMENTED** | stated in the provider's own public documentation |
| **REPORTED** | third-party write-ups only; the provider does not say it |
| **UNKNOWN** | not established — and in most cases only a signed-in dashboard can |

## Why count is the wrong target

Five approved merchants and 1,000 products are reachable through products alone
— four more single-brand feeds would do it, and the site would then have a
thousand product pages and **nothing to compare**.

A comparison is two prices for one product, matched on GTIN. So the ranking
that decides this list is not program generosity, not commission rate, and not
ease of approval. It is:

1. **Overlap** — does it carry the GTINs already published here?
2. **Shipping** — does its feed state a destination-specific cost?
3. **Ingestion** — can the existing pipeline read it without new architecture?

Commission rate is deliberately last: this site does not rank by commission, so
it should not pick merchants by it either.

## What is MEASURED about our side of the join

| | | |
|---|---|---|
| active offers | 215 | MEASURED 19-Dec-2026 |
| distinct GTINs | 215 | MEASURED |
| offers with no GTIN | 0 | MEASURED |
| distinct brands | 1 — Soundcore | MEASURED |
| offers with verified shipping | **0 of 215** | MEASURED |
| currencies | USD only | MEASURED |

**The consequence, plainly:** a candidate overlaps with this catalogue only if
it resells **Anker-family** products (Anker, Soundcore, eufy). And because our
own side has zero verified shipping, a delivered-total comparison needs shipping
data **from both sides** — so today the number of products that could honestly
be ranked by delivered total is **zero**, and a new merchant does not change
that unless Soundcore's own shipping becomes readable too.

That point is easy to miss and it governs the 50-product target.

## The candidates

### Amazon Associates — DOCUMENTED, and the documentation is disqualifying for now

- **Program:** direct (Amazon Associates), not a network.
- **Feed/API:** Product Advertising API 5.0 is **deprecated 15 May 2026**, with
  publishers directed to the Creators API; the `Offers` resource is itself
  deprecated in favour of `OffersV2`. *(DOCUMENTED, Amazon)*
- **Shipping:** `DeliveryInfo` exposes `IsFreeShippingEligible` — **an
  eligibility flag, not a cost** *(DOCUMENTED)*. It cannot produce a
  destination-specific delivered total, and rendering it as "free shipping" is
  precisely the claim this site's guards forbid without verified data.
- **Access:** API access is **lost after 30 consecutive days without qualifying
  referred sales**, restored about two days after referred sales ship
  *(DOCUMENTED)*. A site with no sales cannot hold the credential it needs in
  order to get sales.
- **Overlap:** very high — Amazon carries the Anker range *(REPORTED; obvious,
  but not verified from a feed)*.
- **Verdict:** best overlap, unusable shipping, and an access model that
  penalises a pre-revenue site. **Not first.**

### Best Buy — the API exists and its TERMS FORBID THIS USE

**This entry replaces an earlier recommendation to investigate Best Buy first.
That recommendation was wrong, and it was wrong in the way this project has
promised not to be: the API was praised for being documented before the
licence attached to it had been read.**

- **Products API:** real, self-serve key, **50,000 calls/day and 5/sec**,
  HTTP 403 past the limit. Fields include `upc`, `modelNumber`,
  `regularPrice`, `salePrice`, `onlineAvailability`, `orderable`,
  `affiliateUrl`. *(DOCUMENTED)* Note `upc`, not GTIN, and `modelNumber`, not
  MPN — a mapping question, not a blocker.
- **Shipping:** the docs list `freeShipping`, `freeShippingEligible`,
  `shippingCost` and `shippingLevelsOfService` *(DOCUMENTED, but read from a
  summarised section rather than verbatim — unverified against a live
  response)*. On its face this is the best shipping coverage found anywhere.
- **And none of it can be used here.** The licence
  (`developer.bestbuy.com/legal`, read in full) grants use *"solely in
  software application(s) you develop or on websites you create and/or
  operate ... and in connection with offers to sell or sales of our products
  and services"*, and states: *"You will not use the Services or the Content
  on behalf of or for the benefit of any third party (such as other
  retailers) for the purposes of analyzing, receiving or reviewing
  information regarding Best Buy pricing, products or services."*
  **A site that shows Best Buy prices beside another retailer's is the
  described case.**
- **Caching is capped at 72 hours** — *"except on a temporary basis not to
  exceed seventy-two (72) hours"* — and response links *"expire after seven
  days"*. A published catalogue with price history is not a 72-hour cache,
  so even setting the comparison clause aside, this licence and this
  architecture do not fit.
- Attribution is mandatory, and the branding guidelines require the Best Buy
  logo wherever the API has a presence.

**Verdict: the developer API is NOT a usable data source for this site.** Not
"needs checking" — the binding text was read and it says no.

**What is still open is a different thing with a similar name.** Best Buy's
**affiliate programme**, reportedly on Impact, is a separate agreement, and a
product feed obtained through an affiliate network is not governed by the
developer API licence. `developer.bestbuy.com/affiliate-program` returns 404,
so its terms could not be read from outside. **That** is the thing to look at,
from inside the network dashboard — and the lesson from the paragraph above is
to read its licence before praising its fields.

### Walmart — free to join, publisher feed path UNKNOWN

- **Program:** Impact *(REPORTED)*; terms are public and joining is free
  *(DOCUMENTED)*.
- **Feed/API:** Walmart's documented item and feed APIs are for **sellers and
  suppliers**, not publishers *(DOCUMENTED)*. Publisher-side product data
  appears to come via the network or third-party tools *(REPORTED)*.
- **Shipping:** UNKNOWN.
- **Overlap:** carries Anker-family products *(REPORTED)*.
- **Verdict:** plausible, but the feed question is unanswered, and the
  seller-API documentation is a trap: it looks like an answer and is not.

### Target — the strongest candidate found. MEASURED overlap.

- **Programme:** real, and its own page names the network: commissions and
  tracking links run **through Impact**, applications go through *"Impact
  Radius"*, *"quick, easy & free"*, *"no fees or costs"*, up to 8%, **7-day
  cookie** that credits every order in the window rather than only the first.
  *(DOCUMENTED, partners.target.com and its FAQ)*
- **Product overlap: MEASURED, not assumed.** A search of target.com for
  `soundcore` returns 161 results with a **Soundcore brand filter** and
  genuine Anker-family products — Life Q20, Sport X20, P30i, Liberty 5 Pro,
  AeroClip 2, P31i. This is the first candidate where the overlap was
  *observed* rather than considered plausible, and overlap is Gate 5, the one
  that decides whether a merchant adds comparisons or only products.
- **Shipping:** the storefront shows per-item delivery lines — *"Ships free -
  exclusions apply"*, *"Shipping arrives Wed, Dec 30"*. **This is not
  shipping data.** *"Exclusions apply"* is a condition, not a cost, and a
  delivery date is not a price. Whether the Impact feed carries a shipping
  COST field is **UNKNOWN** and only the dashboard can answer it. Reading
  that marketing string as free shipping is exactly the mistake this project
  forbids.
- **Feed rights:** UNKNOWN. Neither the programme page nor the FAQ mentions a
  product feed; Impact commonly offers product catalogues, but commonly is
  not a fact about Target.
- **Comparison terms:** UNKNOWN. No clause either way is published outside the
  dashboard — and after Best Buy, **unread is not permissive.**

### Newegg — free, reviewed, and it advertises a catalogue

- **Programme:** free to join, *"no startup or maintenance fees"*, and the
  application is **reviewed**: *"We will review your application and take a
  look at your website (required)."* The network is not named on the page.
  *(DOCUMENTED, promotions.newegg.com)*
- **Feed:** the page advertises a *"Detailed product catalog updated multiple
  times daily"* plus **RSS feeds** and deep linking. That is the closest thing
  to an advertised publisher feed among these candidates — but the page says
  nothing about its FIELDS, so GTIN and shipping coverage are UNKNOWN.
- **Product overlap: UNEXAMINED.** newegg.com serves a bot-verification
  interstitial, which was **not** worked around. Newegg is widely expected to
  carry Anker; expected is not measured.
- **Comparison terms:** UNKNOWN.

### eBay Partner Network — feeds exist, and the inventory is the problem

- **Programme:** two tracks, and the technical one is explicit about what it
  offers: EPN is *"For diverse technical needs — the power to scale affiliate
  integrations and high-volume performance through access to feeds and
  APIs."* *(DOCUMENTED, partnernetwork.ebay.com)*
- **Why it is not first anyway:** eBay is a marketplace, so a "price" is one
  seller's price for one listing of possibly used or unbranded stock. A
  comparison that puts a marketplace listing beside an authorised retailer's
  new product is comparing two different things while presenting them as one.
  Condition and seller variance would have to be modelled before a single
  eBay offer could honestly appear next to a Soundcore product — real work,
  and work that buys the least per unit of effort of anything here.

### B&H Photo Video, Adorama — UNEXAMINED

bhphotovideo.com serves a bot-verification interstitial. **It was not worked
around, so B&H stays unexamined** — and an unexamined programme is not a
rejected one. Adorama was not reached at all.

### What the four pages changed

Before today the shortlist said *investigate Best Buy first*, on the strength
of its documented API. Reading the licences and the storefronts reversed it
completely: **Best Buy's API is disqualified by its own terms, and Target —
previously a one-line UNKNOWN — is the only candidate with measured product
overlap.** The ranking was built on what was easiest to read rather than on
what was permitted, and reading the permissions turned it upside down.

## Networks beyond CJ

Nothing restricts this project to CJ. Impact appears to carry several of the
candidates above *(REPORTED)*, and Best Buy's own API is a direct path that
needs no network at all. The pipeline is network-agnostic where it matters: it
reads a feed and verifies a relationship. What is NOT network-agnostic is the
relationship check — `verifyAdvertiserRelationship` speaks CJ's advertiser
lookup, so a second network means a second verifier, and until that exists a
non-CJ merchant cannot pass Gate 1. That is a real, bounded piece of
engineering, and it should be built when a specific non-CJ merchant is actually
approved — not before, on speculation.

## Shipping intelligence — the honest position

The target of 50 products with verified destination-specific delivered totals is
the hardest item on the business list, and nothing found today makes it easier:

- Feed-level shipping is **optional by design** in the Merchant-Center schema
  that affiliate feeds inherit, because a merchant may configure shipping at
  account level, which a feed reader cannot see. (Established previously, and
  consistent with the 0/215 measured here.)
- Amazon exposes eligibility, not cost *(DOCUMENTED)*.
- A published shipping **policy page** is prose, not data. Reading one and
  turning it into a number is inference, and inference is exactly what this site
  promises not to present as measurement.

**The only acceptable sources are therefore:** a feed that states a cost per
destination, an authorised API that returns one, or a merchant-published
threshold that is unambiguous and attributable. Absent those, the honest output
is `UNAVAILABLE`, and the delivered-total ranking stays unavailable with it —
which is what the live site does today and should keep doing.

## What is still blocked, and on whom

Every candidate's decisive facts — real feed contents, shipping fields, GTIN and
MPN coverage, image rights — sit behind a signed-in network dashboard. The
founder holds those credentials. None of it can be settled from outside, and
this document stops rather than guessing.
