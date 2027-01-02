# Merchant application tracker

One row per candidate, one state per row, and a date against every claim. The
point of this file is that nobody — founder, reviewer or a later version of
me — has to reconstruct from prose what was read, what was measured and what is
still guesswork.

**Nothing in this file has been submitted.** No application has been sent, no
programme terms have been accepted, and no contractual obligation has been
created. Sending is the founder's action and nobody else's.

Measured 1–2 January 2027. All times UTC.

## 0. Official identity — the one place it is written down

Supplied by the founder on 2 January 2027 and to be used **verbatim** in every
merchant application, every piece of business correspondence and every affiliate
partnership document:

| field | value |
| --- | --- |
| Full name | **Md. Samsuzzaman** |
| Role | **Founder, HonestTotal** |
| Website | `https://honesttotal.com` |
| Business email | `support@honesttotal.com` |
| Country of residence | Bangladesh |
| Target consumer market | United States |
| Operating as | an individual — there is no incorporated company |
| Tax form | **W-8BEN** (individual). Not a W-9, not a W-8BEN-E. |

Note the **full stop after "Md"**. Every application pack and the UntilGone
enquiry now carry this exact form; the placeholders are gone.

### The full stop: confirmed, and how the conflict was closed

Two owner statements disagreed by one character and both were on record, so the
question was put directly: which form appears on the official identification?

**Answered 2 January 2027.** The founder confirmed that the identification
carries the full stop, and explicitly superseded the earlier unpunctuated form.
`Md Samsuzzaman` is a **superseded record**, not a mistaken one — it was
confirmed in good faith at the time and is kept visible as superseded in
`apps/web/src/app/legal/legal.tsx`, because deleting it would hide that the
identity was ever restated. No signed historical record was altered.

`Md. Samsuzzaman` is therefore the single form for all six surfaces the founder
named: privacy and terms, affiliate applications, tax and payment documentation,
the Loops email footer, business correspondence, and this tracker.

| surface | lineage / owner | state |
| --- | --- | --- |
| Application packs, both enquiries, this tracker | repo, docs | ✅ corrected |
| `apps/web/src/app/legal/legal.tsx` | repo, main lineage | ✅ corrected, earlier form kept as superseded |
| `privacy/page.tsx`, `terms/page.tsx` (×2) | repo, release lineage | ✅ corrected in branch, **deploys only after recovery acceptance** |
| Live privacy and terms pages | production | ⬜ still render the unpunctuated form until that deploy |
| W-8BEN, when a network asks for it | founder | ⬜ now determined: `Md. Samsuzzaman` |
| Loops email footer | external account | ⬜ **founder's to change** — an anti-spam requirement on every outbound message, so until it is changed the footer and the legal pages disagree |

**Merge authorised by the founder on 2 January 2027, for after the gate only.**
Three pull requests, all `ci-gate` green and `MERGEABLE`/`CLEAN` as of 04:0xZ:

| PR | base | what it carries |
| --- | --- | --- |
| #322 | `main` | these documents — the packs, the enquiries, this tracker |
| #323 | `release/product-catalog` | privacy and terms, three string literals |
| #324 | `main` | `legal.tsx`, the identity record |

They merge when, and only when, the recovery acceptance gate passes — not
before, and the observation window is not shortened to reach it. Mandatory CI
stands: none merges on a red `ci-gate`, and no check is bypassed to make that
happen.

**Two mechanical notes for whoever runs the merges, me included.** Both shipping
branches are protected with `strict: true`, so the moment #322 or #324 lands on
`main` the other goes BEHIND and has to be brought up to date and re-run before
it can merge — that is the protection working, not a failure, and the answer is
`gh pr update-branch`, never `--admin`. And merging is not deploying: `#323`
changes the live legal text only once `deploy-web.yml` is dispatched, which
needs the founder's own approval and carries a ten-minute wait timer. That
deploy is a separate decision and is not covered by this authorisation.

The two repository corrections are **prepared, not deployed**. The production
observation window stays frozen and is not reset for a punctuation fix; the
release-lineage change is gated behind the recovery acceptance gate, as
instructed. The `EFFECTIVE` date on both pages is deliberately unchanged — those
pages promise the date moves with *material* changes, and this is not one.

## 0b. Commercial status, stated exactly

Corrected by the founder on 2 January 2027, and these are the figures to quote.
My earlier framing understated one of them.

| quantity | value |
| --- | --- |
| Approved merchants today | **1 — Soundcore** |
| Additional merchants approved | 0 |
| Applications prepared | **3** (UntilGone/CJ, Target/Impact, Newegg/Rakuten) |
| Applications submitted | 0 |
| Verified multi-merchant product comparisons | **0** |
| Can affiliate revenue be earned today? | **Yes, through Soundcore.** Further merchant approval is *not* a prerequisite. |

The last row corrects something I wrote: I had said the first verified
commission waits on merchant approval. It does not. Soundcore is approved, its
links are live, and the checkpoint measured the affiliate path intact — one
offsite offer link carrying `rel="sponsored nofollow noopener"`, with the `/go/`
redirect off, as required. What waits on a second merchant is **comparison**,
not revenue: with one merchant there is nothing to compare a price against, and
that is why the comparison figure is honestly 0 rather than 1.

One limitation stays attached to Soundcore and is not a blocker to earning: its
feed carries no verified US shipping cost (measured 0 of 228 offers), so no
delivered-total or "lowest all-in price" claim may be made from it.

## 1. Our side of the join, measured not assumed

One query against production D1 at 2027-01-01T23:0xZ, 1,534 rows read:

| quantity                              | measured |
| ------------------------------------- | -------- |
| products in `catalog_product`         | 257      |
| …carrying a GTIN                      | **257 (100%)** |
| offers in `catalog_merchant_offer`    | 255      |
| …carrying a GTIN                      | **255 (100%)** |
| distinct merchants across all offers  | **1**    |
| offers with `shipping_verified = 1`   | **0**    |

Two things follow, and they decide everything below.

1. **We can join on GTIN, because every row we hold has one.** The identity
   risk is therefore entirely on the other side of the join: whether the new
   merchant publishes a GTIN at all. It is not a risk about our data.
2. **One merchant means zero comparisons.** Multi-merchant comparison is not
   "partly live" or "in progress" on production. It does not exist, and it
   cannot exist until a second merchant's offers are in that table under real
   authorisation.

`shipping_verified = 0` across all 255 offers is the measured reason no page
claims a delivered price. It is not a defect to be fixed in code.

## 2. The five gates, unchanged

Restated in one line each so this table can be read on its own. The long form,
with the measured failure behind each gate, is in `merchant-shortlist.md`.

- **Gate 1 — relationship.** Verified from the network, not inferred from the
  existence of a feed.
- **Gate 2 — identity, price, availability** on every row.
- **Gate 3 — shipping cost, destination and currency.** The gate that decides
  whether an offer can enter an all-in ranking.
- **Gate 4 — currency and market.** USD, US destination.
- **Gate 5 — overlap.** Exact GTIN overlap with what we already hold, measured
  rather than expected.

## 3. The tracker

| # | Merchant | Network | Gate 1 relationship | Gate 2 identity | Gate 3 shipping | Gate 5 overlap | State | Next action, and whose |
|---|----------|---------|--------------------|-----------------|-----------------|----------------|-------|------------------------|
| 1 | **Soundcore / Anker** | CJ (adv. in hand) | account exists; **approval UNVERIFIED** | ✅ identity, price, availability 100% of 228 measured rows | ❌ **0/228** US L2 shipping | n/a — it is the catalogue | **live data, feed DISABLED** pending approval verification | verify approval in the CJ dashboard — founder |
| 2 | **Target** | **Impact** (confirmed, own terms) | not applied; **outside-US publishers accepted** by Target's own FAQ, conditional on Impact supporting Bangladesh (**unverified**) | ⚠️ feed names **TCIN, price, description**; **GTIN/UPC appear nowhere in 64,509 chars of terms** | ❓ terms are **silent on shipping** | ✅ **measured**: 161 `soundcore` results with a Soundcore brand filter | **pack + enquiry written, NOTHING SENT** | send the enquiry, or approve submission — founder |
| 3 | **Newegg** | **Rakuten Advertising** (confirmed 2 Jan, corrected from CJ) | not applied; **registration form lists Bangladesh** among 240 countries | ❓ unknown; KB describes **deep links only**, no feed | ❓ unknown | ❓ **UNMEASURED** — site search serves bot verification, not bypassed | **fill-ready pack written, NOT SENT** | approve submission — founder |
| 4 | **UntilGone** | CJ, advertiser **6185946** | not applied; zero integration cost | ❓ feed **not mentioned anywhere** on the programme pages | ❓ unknown | ❌ **measured ZERO today** (17 `anker` results, 1 audio; 0 of our 257 titles contain "flare") | **enquiry drafted, NOT SENT** — blocked on one clause | send the enquiry — founder |
| 5 | **Walmart** | Impact (confirmed, own terms) | — | — | — | — | ❌ **DISQUALIFIED on its own terms, 2 Jan** | none. Do not apply |
| 6 | **Best Buy** | — | — | — | — | — | ❌ disqualified: API terms forbid this use | none |
| 7 | **Amazon** | Associates | — | — | — | — | ❌ documentation disqualifying for now | none |
| 8 | **eBay (EPN)** | EPN | feeds and APIs documented | — | — | — | ⏸️ deprioritised: marketplace condition/seller variance | revisit only after 3 merchants live |
| 9 | **B&H Photo** | **unverified** — secondary sources split between Impact, in-house and Skimlinks | — | — | — | ❓ unmeasured, bot interstitial | 🔍 **unexamined**, not rejected | read the programme's own page before any packet |
| 10 | **Adorama** | **unverified** — secondary sources say Impact | — | — | — | ❓ unmeasured | 🔍 **unexamined**, not rejected | read `adorama.com/g/affiliate-signup` |

Rows 9 and 10 carry no verified facts at all. They are listed so that an
unexamined candidate is never mistaken for a rejected one — the mistake that
put Best Buy first for a week.

## 4. Walmart — why a candidate on the right network is still disqualified

Walmart sits on Impact, the same platform as Target, so it would have cost
nothing extra to integrate once Target was done. It is disqualified anyway, by
a single clause in its own Operating Agreement (last updated June 2026, read in
full 2 January 2027). Among the things a publisher may NOT do:

> include in your Affiliate Website any price tracking and/or price alerting
> functionality relating to products sold on the Sites

HonestTotal is a price-tracking site with a price-alerting watchlist. Price
history, `/price-drops` and "down $19.00 since you saved it" are not features
we could drop and still be the same product. The clause is not ambiguous and it
is not negotiable by us.

Recorded so nobody re-opens it: **Walmart was rejected on a read clause, not on
a guess, and not because it was hard to integrate.**

Two further Walmart clauses, for the record, because they will recur elsewhere:

- images and trademarks may only be those **provided by Walmart or the
  Platform** — an image-licensing constraint identical in shape to ours;
- commission is computed on sale price and **excludes shipping**, which tells
  us nothing about whether the feed carries a shipping cost.

## 5. What is true of every candidate, and is the real blocker

**No candidate has been shown to publish a GTIN.** Not one.

- Target's terms name TCIN, price and description, then "other product
  information". GTIN, UPC, EAN and barcode appear nowhere in the document.
- Newegg's current affiliate documentation describes a link generator and deep
  links. It does not mention a feed at all.
- UntilGone's pages do not mention a feed.

Our side is 100% GTIN. Their side is unknown in all three cases, and in every
case the answer sits behind a dashboard that only an approved publisher can
open. That is the actual shape of the problem: **the decisive fact is on the
far side of the approval, so approval has to come first and the integration
estimate cannot be firmed up before it.** Applying is how we find out. It is
also why no integration work should be scheduled against a feed nobody has
seen.

The same is true of shipping, Gate 3, which has already failed once on real
measured data.

## 6. Sequencing, by integration cost

Three networks, not ten merchants. Each network is one verifier, one
credential path, one attribution format; each merchant after the first on a
network is close to free.

1. **CJ — already integrated.** UntilGone adds no new code. Blocked on one
   clause, not on engineering.
2. **Impact — one new verifier.** Target first, because it is the only
   candidate with measured overlap. Adorama and B&H, if their network is
   confirmed as Impact, then ride the same integration.
3. **Rakuten — one new verifier.** Newegg only, so far.

This ordering is by what it costs us, not by what it might pay. Nothing here
estimates revenue, and nothing here should.

## 7. What must never appear in an application

- **A traffic figure.** Outbound analytics is off and click counting is not
  instrumented, so any number would be invented. No packet contains one and
  none is to be added. A merchant that needs a number can be told, truthfully,
  that the site is new and the figure is not measured.
- **A sales history**, for the same reason, and because there is one sale.
- **A merchant relationship we do not have.** One merchant's data is live and
  its approval is unverified. That is the whole of it.

## 8. The two fill-ready packs

Written 2 January 2027, neither sent:

- `application-pack-target-impact.md` — Impact account, then Target's programme
  inside it. Eligibility for an outside-US publisher **answered yes** by
  Target's own FAQ, conditional on Impact supporting Bangladesh, which is the
  one open question left on this packet.
- `application-pack-newegg-rakuten.md` — Rakuten publisher account, then a
  Newegg "Engagement", then the link generator. Three steps, not one.

**One finding from writing them changes the order of operations.** impact.com
verifies a website by one of four methods, and three of them — meta tag,
tracking script, page content — require editing the **live homepage**, which
means a production deployment inside the frozen observation window. The fourth,
**"Verify with my email address"**, needs a signup email on the site's own
domain and **no code change at all**. So both applications should be made from
an `@honesttotal.com` address, and the tracking-script method must be refused
outright: it injects a third-party script into a per-response-nonce CSP and
*"automatically turn[s] regular links on your site into impact.com partner
links"*, which is exactly the silent link rewriting this site must never do.

## 9. Change log

- **2027-01-02, identity confirmed** — the founder confirmed that the official
  identification carries the full stop and explicitly superseded `Md
  Samsuzzaman`. All six named surfaces reconciled or assigned an owner (§0). The
  two repository corrections are prepared and gated behind the recovery
  acceptance gate; the Loops footer is the founder's. Commercial status
  corrected by the founder and recorded in §0b: **1 approved merchant
  (Soundcore), 0 additional, 3 prepared, 0 verified comparisons, and revenue is
  already earnable today.**
- **2027-01-02, later** — fill-ready application packs written for Target and
  Newegg. Target's FAQ answers the outside-US question: *"we accept partners and
  associates from anywhere in the world, as long as Impact Radius supports your
  country of residence and your content is directed toward the U.S. market."*
  Rakuten's Publisher Membership Agreement read in full, 71,807 characters: it
  contains **no** price-tracking, price-alerting or comparison prohibition — but
  Newegg's own Engagement terms sit behind approval and are unread. impact.com's
  four website-verification methods read; only the email method avoids a
  deployment.
- **2027-01-02** — Newegg's network corrected from CJ to **Rakuten
  Advertising**, from Newegg's own footer and knowledge base. Walmart read in
  full and **disqualified**. Target's terms searched for a price-tracking
  prohibition: **there is none**. Our own GTIN and shipping coverage measured.
  B&H and Adorama added as unexamined.
- **2027-01-01** — UntilGone network confirmed as CJ advertiser 6185946;
  UntilGone overlap measured at zero; pre-application enquiry drafted.
- **2026-12-31** — three packets drafted; Best Buy disqualified on its API
  licence; Target identified as the only candidate with measured overlap.
