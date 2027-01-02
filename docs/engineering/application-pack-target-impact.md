# Application pack A — Target, through Impact

Fill-ready. **Not submitted, and submitting it is the founder's action.** No
account has been created, no form has been filled and no terms have been
accepted. Where a field needs the founder's own identity, tax or phone details,
this pack leaves a placeholder rather than a value.

Verified 2 January 2027 from Target's and impact.com's own pages. Every claim
below carries its source; where a fact could not be read, it says so instead of
guessing.

## 1. The route, and what is actually being joined

Two separate things, in this order, and conflating them is the first mistake to
avoid:

1. **An impact.com partner account** — the network account. Its terms are the
   impact.com Partner Program Agreement.
2. **Target's programme inside it** — a separate application, reviewed by
   Target, under the Target Partners terms already read in full
   (`merchant-applications.md` §9.3).

Approval of (1) is not approval of (2).

| | value |
| --- | --- |
| Programme page | `https://partners.target.com/` |
| Apply button goes to | `https://partner.target.com/campaign-promo-signup/Target.brand` (an Impact-hosted form, white-labelled on Target's domain) |
| Programme contact | `targetpartners@target.com` *(Target's own FAQ: "we are committed to growing our community… please contact us")* |
| Cost | none. *"No, there is no charge to join… free to sign up"* |
| Commission | *"Earn up to 8%"* |
| Cookie | 7 days, and credits **every** order in the window, *"not just the first time"* |
| Target's own published EPC | *"approximately $3-$4"* per 100 clicks — **their figure, not a projection of ours** |

**The form itself could not be read.** Both
`partner.target.com/campaign-promo-signup/Target.brand` and
`app.impact.com/campaign-promo-signup/Target.brand` answered HTTP 403 with a
bot-verification interstitial, in two different browsers. **It was not worked
around.** So the field list in §3 comes from impact.com's own help
documentation — *Sign Up as a Partner on impact.com*, last updated mid-December
2026 — and not from the live form. Expect small differences in wording and
check each field against what is actually on screen.

## 2. Eligibility — answered, with one condition left

This was the open question on packet A, and Target's own FAQ answers it
directly:

> **Can websites outside of the U.S. be a part of the Partners Program?**
> Yes. We accept partners and associates from anywhere in the world, as long as
> Impact Radius supports your country of residence and your content is directed
> toward the U.S. market.

So Bangladesh is **not excluded by Target**. Two conditions attach, and they
have different answers:

- **"your content is directed toward the U.S. market"** — satisfied and
  demonstrable. Every price is USD, every offer's destination is the US, and the
  guides are written for a US buyer.
- **"Impact Radius supports your country of residence"** — **UNVERIFIED.** No
  published list of Impact-supported countries was found. This is now the single
  narrow open question on this packet, and it is a question for Impact support
  or for `targetpartners@target.com`, not something to assume either way.

One more line from the same FAQ, which must not be glossed:

> Any website owner, blogger or creator network that runs a family-friendly
> website and has **mainly US-based viewership** is eligible…

**We do not measure viewership.** Outbound analytics is off and click counting
is not instrumented. The honest position, if asked, is that the content is
directed at the US market and the audience figure is not measured — never an
invented percentage.

## 3. The form, field by field, with the answer to give

### Stage 1 — create the impact.com account

| Field | Answer |
| --- | --- |
| Sign up with | **Email** — not Apple, not Google. See §4: the email choice decides whether a deploy is needed. |
| Email | **an `@honesttotal.com` address** — see §4. |
| First / Last name | **Md. Samsuzzaman** — first `Md.`, last `Samsuzzaman`. Confirmed 2 January 2027 as the form on the official identification, so the payee name and the W-8BEN name agree. If the form rejects a full stop in the first-name field, enter `Md` there and raise it with support rather than dropping the honorific — do not let a field validator silently change the legal name. |
| Mobile number + region | founder's own *(placeholder: `[PHONE]`)*. **A verification code is sent to it** — this step cannot be completed by anyone but the founder. |
| Country | Bangladesh — the operator's real country. Pre-filled from IP; check it. |
| Timezone | Asia/Dhaka |
| **Currency** | **USD.** Pre-filled from IP and therefore likely wrong. impact.com's own warning: *"your currency affects how you get paid."* The catalogue, the offers and the commissions are all USD. |
| Account name | `HonestTotal` |
| Partner Program Agreement | **must be read and approved — this is accepting terms, and it is the founder's decision, not mine.** |

### Stage 2 — the checklist ("Categorize your business")

Four drop-downs. The answers that describe this site truthfully:

| Field | Answer |
| --- | --- |
| **I am** | a content / comparison website publisher — whichever option says "content site" or "review / comparison site". **Not** an influencer, not a loyalty or cashback site, not a coupon site, not a sub-network. |
| **Operating as** | **an individual.** This is not a judgement call: the site's own terms page already states the operator is *"an individual, operating HonestTotal as an individually operated business"* and that *"there is no incorporated company behind this site"*. It must match the tax form in §6 — which therefore means **W-8BEN**, not W-8BEN-E. |
| **Who promotes primarily through** | website / content. No social channel is connected, and none should be claimed. |
| **Where I provide** | the option describing editorial content and product comparison for consumers in the US. |

### Stage 3 — connect your channels

One property only: **`https://honesttotal.com`**, platform "website". See §4 for
verification.

### Stage 4 — personalise your profile

| Field | Answer |
| --- | --- |
| Logo | the existing HonestTotal wordmark. **One word, "HonestTotal"** — never "Honest Total". |
| Profile description | a short factual paragraph. Suggested, and it contains no number: *"HonestTotal compares the price of the same product across merchants for buyers in the United States. Every figure shown is taken from an authorised merchant feed; where shipping or other mandatory costs are not published, the site says so rather than implying free delivery. Save first. We earn later."* |

## 4. Website verification — use the email method, and here is why it matters

impact.com offers exactly four instant methods. Verbatim:

1. **Provide email address** — *"Select this method if the email address you
   provided during account signup matches the domain of the website you want to
   verify… the system verifies your website as soon as you have verified the"*
   email.
2. **Paste meta tag code** — into the live homepage `<head>`, *"before any other
   `<meta>` tags"*.
3. **Paste tracking script code** — impact.com's Publisher Tag, into the live
   homepage `<head>`.
4. **Edit content** — paste a text snippet *"anywhere in the page content"*.

**Use method 1.** The reason is not convenience:

- Methods 2, 3 and 4 all require editing the live homepage, which means a
  **production deployment during the frozen observation window**. Method 1
  requires no code change at all.
- Method 3 would additionally inject a **third-party script** into every page.
  Our CSP issues a per-response nonce and `script-src` has never carried
  `unsafe-inline`. Adding a foreign tag would mean either weakening that or
  nonce-ing someone else's script. The Publisher Tag also *"automatically
  turn[s] regular links on your site into impact.com partner links"* — which is
  precisely the kind of silent link rewriting this site must never do.

So: **sign up with an `@honesttotal.com` address.** The concrete
recommendation is **`support@honesttotal.com`** — it is already published on the
site, and its delivery has been verified by a real inbound test, so the
verification email will arrive. A dedicated `partners@honesttotal.com` would be
tidier, but creating it means changing Cloudflare Email Routing, which is an
account setting and therefore the founder's call, not a prerequisite.

If email verification fails, the fallback is impact.com support, *"generally
3-5 business days"* — still no deploy.

## 5. The answer sheet — facts about the site, all verifiable

Every one of these can be checked by opening the site. None is a projection.

| Asked for | Answer |
| --- | --- |
| Website | `https://honesttotal.com` |
| What it is | a price-comparison and buying-guide site for US consumers |
| Live since | November 2026 |
| Catalogue | live, from an authorised merchant feed, refreshed by a scheduled pipeline. **Do not state a product count in the application** — no static claim about catalogue size is permitted, and the number changes. |
| Categories | consumer audio and accessories today; electronics generally |
| Market / currency | United States / USD |
| Monetisation | affiliate referral only. No advertising, no cashback, no paid placement, and **ranking is never by commission.** |
| Disclosure | present on every page that carries an outbound link; outbound links carry `rel="sponsored nofollow noopener"` |
| Legal pages | privacy policy, terms, contact and an editorial-method page (`/how-we-rank`) are all live — Target's terms require a privacy policy |
| Traffic | **not measured, and therefore not stated.** Outbound analytics is off by design; click counting is not instrumented. |
| Sales history | one sale. If asked, that is the answer. |
| Other merchants | one merchant's data is live; its approval is being re-verified. That is the whole of the relationship position. |

**Nothing in this pack contains a traffic figure, an audience estimate, a
projection or a merchant relationship we do not have. None is to be added.**

## 6. What the founder is agreeing to

Reading these before pressing submit is the point of the pack.

- **Two agreements, not one**: impact.com's Partner Program Agreement at
  signup, and Target's Partners terms on acceptance.
- **Governing law** for Target: *"the laws of the United States and the State of
  Minnesota"*, venue in Hennepin County.
- **FTC disclosure** is mandatory — already satisfied.
- **No framing** of Target.com; **no scraping or spidering** for images, logos
  or text *"unless you have Target's express written consent"*. This is why a
  feed is the only acceptable route and a scrape is not.
- **Feed use is restricted** to *"the site we have approved"*, and it may not be
  distributed *"to a third party shopping site"*. We would be the approved site,
  not a distributor — compatible as read, and worth confirming in writing.
- **Tax**: *"you may be required to fill out and submit a W-9"*. A Bangladesh
  operator files a **W-8BEN** — the individual form, because there is no
  company — and not a W-9 and not a W-8BEN-E. This must match the "Operating
  as" answer in §3. **The tax form is the founder's to complete. I will not
  fill one.** **The name on it is now settled:
  `Md. Samsuzzaman`, with the full stop** — the founder confirmed on 2 January
  2027 that this is the form on the official identification, superseding the
  earlier unpunctuated record (`merchant-application-tracker.md` §0).

## 7. After approval — the four questions that decide integration

None of these can be answered before approval, because the answers sit inside
the dashboard. They are the reason to apply rather than to keep researching.

1. **Does the Merchandiser Datafeed carry a GTIN, UPC or EAN?** The terms name
   *"Target Catalog Identification Number ("TCIN"), price, product description,
   and other product information"* — and GTIN, UPC, EAN and barcode appear
   nowhere in 64,509 characters. **Our side is 100% GTIN on all 257 products
   and all 255 offers, so if Target publishes none, there is no honest join and
   no comparison** — only a second set of products.
2. **Does it carry a shipping cost, with destination and currency?** The terms
   are silent on shipping. Gate 3 has already failed once on measured data
   (0/228 on the one feed we hold), so this is not a formality.
3. **Does it carry item condition and availability per row?**
4. **What is the feed's update frequency and transport?**

Until 1 and 2 are answered, **no integration work is to be scheduled against
this feed** and no page may describe Target as a comparison source.

## 8. What would make us withdraw

- A clause, in the Engagement terms or the dashboard, prohibiting price tracking
  or price alerting — the clause that disqualified Walmart.
- A requirement to display Target's list price as a verified saving.
- A requirement to file a W-9, with no W-8BEN route for a non-US operator.
- A feed with neither GTIN nor any other stable identifier we can join on.

Withdrawing is cheap at this stage. Discovering any of these after building an
integration is not.
