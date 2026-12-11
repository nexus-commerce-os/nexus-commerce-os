# Incidents

Every defect that reached, or would have reached, a real user gets an entry here — recorded whether
or not anyone outside the team noticed. A bug nobody reported is not a bug that did not happen; it
is a bug whose detection failed too.

---

## INC-0001 — The primary call-to-action button could not be clicked

| Field | Value |
| --- | --- |
| **Date found** | 2026-08-02 |
| **Severity** | High — the site's single conversion path was dead |
| **Status** | Fixed and verified in production |
| **Fix** | [`eda243c`](.) — `fix(ui): CTA glow was swallowing every click in the block` |

**1. Summary.** `.cta-final::after`, a decorative radial-gradient glow, was `position: absolute` with
`inset: 0` and no `pointer-events` rule. It therefore hit-tested above everything inside the final
call-to-action block, including the waitlist submit button.

**2. Impact.** Clicking **"Join the waitlist →"** did nothing at all. The waitlist was the only
conversion on the marketing surface, so the site's entire funnel ended in a button that silently
ignored the visitor. No error appeared, on screen or in the console.

**3. Why it stayed hidden.** Pressing <kbd>Enter</kbd> in the email field still submitted the form,
because that path never goes through the button. Anyone testing by typing and hitting Enter — the
natural way to test a single-field form — would have seen it work perfectly.

**4. Detection.** Found by accident while verifying the Cloudflare deployment: an automated click on
the button produced no network request. `document.elementFromPoint()` at the button's own centre
returned the parent `<div>`, not the button.

**5. Root cause.** Every sibling inside `.cta-final` carries `position: relative` to lift it above
the glow. That raises them *visually* but does not remove the glow from hit-testing: the pseudo-
element is positioned and paints last, so it stays on top for pointer events regardless.

**6. Fix.** Added `pointer-events: none` to `.cta-final::after`.

**7. Verification.** Rebuilt, redeployed, and re-checked against the live Worker:
`elementFromPoint` at the button centre now returns `BUTTON`; a real click produces
`POST /api/waitlist 200`, and the success state renders.

**8. Related defects checked.** Audited every full-bleed pseudo-element in the stylesheet. Three
others matched the shape; two were false positives and were left alone —
`.nav-links a.active::after` is a 2px underline *inside* its anchor, so clicks still reach the link,
and `.receipt::after` is a zig-zag edge below a card with no interactive children. `.hero::before`
already had `pointer-events: none`, which is what made the omission on `.cta-final` an oversight
rather than a pattern.

**9. Prevention.** The reusable lesson: **a decorative overlay must always declare
`pointer-events: none`.** Lifting siblings with `position: relative` is not a substitute — it fixes
appearance and leaves interaction broken. Worth a lint rule if this recurs; one occurrence does not
yet justify one.

**10. Process note.** This shipped through a UI polish pass that included an accessibility and
interaction review. Those reviews read computed styles and the accessibility tree, neither of which
reveals a hit-testing problem. **Verifying that a control is reachable requires actually clicking
it** — nothing cheaper substitutes.

---

## INC-0002 — The CTA's secondary button was invisible in dark mode

| Field | Value |
| --- | --- |
| **Date found** | 2026-08-05 |
| **Severity** | Medium — one of two calls to action was unreadable for dark-theme visitors |
| **Status** | Fixed; verified by measurement in both themes |
| **Fix** | `fix(ui): ghost button follows the CTA band's own text token` (this commit) |

**1. Summary.** `.cta-final .btn-ghost` set `color: #e9efea`, a hardcoded near-white. The band it
sits in is `background: var(--ink); color: var(--paper)`, which **inverts with the theme**. In dark
mode `--ink` is `#e9efea` — so the button's text became exactly its own background colour.

**2. Impact.** In dark mode the secondary button ("Read the method", "Back to home", "Read how we
rank") rendered as text at **1.00:1** — invisible. Only its border hinted that anything was there,
and that border was `rgba(255,255,255,0.28)`: white on a near-white band, so almost invisible too.
It affected every page carrying the final CTA band.

**3. Why it stayed hidden.** It was introduced *as a fix for the same bug on the other theme*. The
original defect was the ghost button being near-black on the always-dark band in light mode; the
repair replaced one theme-dependent token with a constant, which by construction can only be right
in one theme. The verification that accepted it only looked at light mode.

**4. Detection.** A contrast sweep across both themes during the `/verified-savings` build returned
`btn-ghost 1:1` in dark. That reading was initially assumed to be a probe artefact — two earlier
readings in the same sweep genuinely were — so it was checked directly: the computed colour and the
band's computed background were both `rgb(233,239,234)`.

**5. Root cause.** A hardcoded colour used to solve a problem whose cause was theme inversion. The
band advertises its own correct foreground in `color: var(--paper)`; the fix ignored that and
substituted a literal.

**6. Fix.** `color: var(--paper)`, with the border as `color-mix(in oklab, var(--paper) 28%,
transparent)`. The button now derives from the same token as the band's own text, so it inverts with
it automatically.

**7. Verification.** Measured with real sRGB compositing in both themes across 87 text elements on
the page: dark mode has **no element below AAA**; the ghost button specifically moved from 1.00:1 to
passing. Light mode is unchanged.

**8. Related defects checked.** Audited every hardcoded light colour scoped to a themed surface.
`.demo-panel` and its children (`.dp-sub`, `.ex-*`) are also hardcoded, but correctly so: that panel
sets a **fixed gradient** background that does not invert, so fixed foregrounds are right there. The
distinction is whether the surface's own background is theme-dependent — `.cta-final` was the only
place where it is and the foreground was not.

**9. Prevention.** The reusable lesson: **when a surface derives its background from a theme token,
everything drawn on it must derive from a theme token too.** A literal colour on an inverting
surface is a bug in whichever theme was not being looked at.

**10. Process note.** Both this defect and INC-0001 were introduced or missed by a review that
checked one state and generalised. The cheap corrective is not more review but **wider sampling**:
this sweep only found it because it ran the same measurement over both themes rather than the one
that happened to be on screen.

---

## INC-0003 — Every product card on the live catalogue showed no price at all

| Field | Value |
| --- | --- |
| **Date found** | 2026-12-11 |
| **Severity** | High — the listing, the search results and the category pages published no price for any product, on a site whose entire claim is about published prices |
| **Status** | Fixed and VERIFIED ON PRODUCTION, 2026-12-11, Worker version `56c45237-a40a-45df-a0d4-d2bf329cca70` (rollback target `61d7bcde-27af-4fc5-ba09-967845318192`) |
| **Fix** | `fix(web): a card shows the price the merchant published` (this commit) |

**1. Summary.** Every card's price block on production (Worker `a154852a`) contained only
`<span class="ht-unknown">Shipping not stated</span>` and no figure. `renderCards()` rendered
`money(item.fromPrice)`, and `fromPrice` is the cheapest **verified delivered** cost — null for
every product in the live catalogue, because no authorised feed states shipping yet. `money(null)`
returns the shipping sentence, so a missing delivered total rendered as a complete price block. The
list query selected no other price, so there was no published figure in scope to show.

**2. Impact.** 48 cards on `/products` and 14 on `/products/category/accessories`, measured
11 Dec 2026 — identical markup on both, which is also how it was established that the category-pages
change (#160) did not introduce it. Every listing surface that uses `renderCards` was affected: the
listing, the filtered and searched views, the category pages and the "More in this category" block
on product pages. The same product's own page stated the price correctly ("Soundcore lists it at USD
109.99, and has not stated shipping, so no delivered total is shown"), and the listing's own lede
promised "Every price here is one a merchant has published, with the delivered cost stated or
honestly marked unknown". The listing kept neither half of that sentence: not the price, and not an
honest statement of what was unknown about it, because nothing had been asked about shipping on a
card that had no price to deliver.

**3. Why it stayed hidden.** The renderer looked right. It called the shared `money()` helper, the
same one the product page uses, and the page it was copied from works — because on the detail page
`money()` is handed `offer.itemPrice`, which is never null. The defect is only visible where the
argument can be null, and there the helper answers a question the caller never asked: the null
branch of a *money formatter* explains the state of *shipping*. Reviewing the call site shows
`money(a price)`; the sentence it can print is three functions away.

**4. Detection.** Not by a test, and not by a gate: by reading the live HTML of two pages and
noticing that a price block with no number in it had been accepted as a price block. 116 tests
covered this listing — titles, canonicals, `robots`, pagination, structured data, affiliate
attributes, the category gate — and not one asserted that a card carries a price.

**5. Root cause.** A field named `fromPrice` that does not mean "the price", a nullable `Money`
whose null carries no reason, and a formatter that supplies one anyway. Together they made "no
merchant stated shipping" and "no price is published" render identically, and the listing query had
been written against the one of those two that is always null.

**6. Fix.** Three parts, all of them about saying which number is which.
`PublicCatalogue.list()` now also reads `fromItemPrice`, the lowest item price among the active
offers of approved merchants — one extra query for the whole page, chunked at 50 bind parameters
because D1 refuses more than 100 and a listing may ask for 100 rows. It is read live from the offers
rather than denormalised into `catalog_published_product`, so a card cannot quote a price the
product page it links to contradicts; `bySlug` derives the same figure from the offers it has already
loaded. `cardPrice()` in the Worker then renders three distinct states: a verified delivered total,
labelled as one; otherwise the published item price, labelled "item price" (or "lowest item price"
where a product has several offers) **with** "Shipping not stated" kept beside it; otherwise "No
price published" and no figure. Mixed currencies yield null rather than a converted number — this
system holds no authorised exchange rate.

**7. Verification.** `apps/web`: 118 tests pass, 116 before. The two added tests assert the price
and the unknown-shipping note *together*, on the listing and on a category page, and that the card's
figure equals the detail page's; both fail on the parent commit (confirmed by stashing only the two
source changes). `services/catalog`: 336 pass, 45 skipped, unchanged. Lint and both typechecks
clean. The rendered block is now
`<div class="ht-price">USD&nbsp;109.99<span class="ht-pricenote">item price</span><span class="ht-unknown">Shipping not stated</span></div>`.

Then measured on production after the deploy, by fetching the two pages that were measured broken:
on `/products` all **48** cards and on `/products/category/accessories` all **14** now carry a
published price, all 62 still carry "Shipping not stated", all 62 are labelled "item price", and
**none** claims a delivered total, says "No price published", or contains the word "free". The
first card's figure (`USD&nbsp;109.99`) equals its own product page's item price and the sentence in
that page's meta description, which is the drift this fix is shaped to make impossible. `/`,
`/how-we-rank`, `/products`, the category page and `/sitemap.xml` all answer 200.

A note on the deploy itself, because it reported a failure and still succeeded: `wrangler deploy`
uploaded and deployed the version to 100%, then failed reconciling the custom-domain trigger with
"fetch failed" and exited 1. The same session saw several Cloudflare API timeouts from this network.
No trigger needed changing — `wrangler.toml` was untouched — and routing was confirmed intact
afterwards. An exit code from that step is not evidence about what is serving; `wrangler deployments
status` and the live HTML are.

**8. Related defects checked.** `/api/catalog/products` served the same gap — its items carried only
`fromPrice` — and now carries `fromItemPrice` from the same read. The product page was never
affected: it reads offers directly. The sitemaps carry no prices. The exported Next.js catalogue has
no price markup at all (no `ht-price` under `apps/web/src`); its records are specification-only, so
there is nothing there to correct. **One related defect is NOT fixed here and is open:** `sort=cheapest`
orders by `from_price_minor`, the delivered total, which is null for the entire live catalogue — so
"cheapest" now visibly fails to order the prices the cards show. Ordering it by item price instead
would be ranking by a figure that is not a delivered cost, which is a question for `/how-we-rank`
and for the owner, not a change to slip into a rendering fix.

**9. Prevention.** Two reusable rules. **A nullable value's null branch belongs to the field, not to
the formatter** — if null needs explaining, the field must carry its reason, or every caller
inherits an explanation that happens to be true at exactly one call site. And **where a page makes a
promise in its own copy, a test should assert the page keeps it**: the lede on this listing stated
the contract that was being broken directly above the markup breaking it, for weeks, in public.

**10. Process note.** This was found by reading rendered output from production rather than by
anything in the pipeline, which is the second time in this file that a defect survived review and
was caught by direct measurement. The gap is not more review of the diff: it is that no gate ever
looks at a card. The two tests added here are the first assertions in the suite about what a price
block contains.
