# Merchant applications: three packets, ready to send, none sent

`merchant-candidates.md` is the discovery. This is what follows from it: the
actual material a founder pastes into an application form, written once so that
applying takes minutes rather than an afternoon.

**Nothing here has been submitted.** No account was created, no form filled, no
terms accepted. Every packet below is text in a document until the founder sends
it.

## 1. Why apply before the decisive facts are known

`merchant-candidates.md` ends on a wall: *"Every candidate's decisive facts —
real feed contents, shipping fields, GTIN and MPN coverage, image rights — sit
behind a signed-in network dashboard."*

That is still true, and it is the argument for applying rather than against it.
Gate 3 — does the feed carry a shipping **cost** per destination — cannot be
answered from outside, and it is the gate that decides whether this site can
ever publish a delivered total for more than the handful it does today. Further
reading of public pages cannot settle it. Acceptance into the programme can.

So the order is: apply, read the feed's real columns, then measure the gates
against the actual file. Applying costs nothing and commits nothing — none of
the three charges a fee, and acceptance does not oblige anyone to publish a
single offer.

## 2. The facts every form asks for

Stated once. Each line is either verifiable today or marked unknown; nothing
below is an estimate presented as a figure.

| Field | Answer | Basis |
|---|---|---|
| Site | `https://honesttotal.com` | live since 25 November 2026 |
| Operator | as published on the site's own legal pages | owner-confirmed, contact addresses delivery-verified 22 Nov 2026 |
| Country | Bangladesh | operator's own statement |
| Site type | price comparison, affiliate referral | |
| Model | referral commission only; **no display advertising of any kind** | |
| Networks today | CJ Affiliate, one approved advertiser | MEASURED |
| Catalogue today | ~212 published products, one brand family | MEASURED 20 Dec 2026; it moves, so quote it as "about" and as of a date |
| Audience | United States (merchant market), global readership | |
| Traffic | **NOT INSTRUMENTED — state this, do not estimate it.** Outbound analytics is deliberately disabled. Cloudflare holds request counts; only the founder can read them, and if a form demands a number, take it from that dashboard, not from here. | |
| Promotional methods | own website only. No email lists, no paid search, no social posting, no coupon or cashback feeds, no toolbars or extensions, no incentivised traffic. | |
| How links are placed | one outbound link per offer, `rel="sponsored nofollow noopener"`, disclosed on every page that carries one | MEASURED in the rendered HTML |
| Content | written for the site; product data from authorised feeds only; **no scraped merchant content and no republished merchant images** — images are fetched through our own proxy under the feed's licence | |

**The one thing not to volunteer:** a traffic number nobody measured. Every one
of these programmes reviews the site itself; an application that says "new site,
launched November 2026, traffic not yet instrumented" and links to a working
catalogue is stronger than one with a flattering guess in it, and a guess that
is later contradicted is the kind of thing that ends a relationship rather than
starts one.

## 3. Packet A — Target, through Impact

**Apply at** `https://partners.target.com/` *(DOCUMENTED; the programme page
names Impact, and applications go through Impact Radius.)*

**Why first.** The only candidate with **measured** product overlap: a
target.com search for `soundcore` returns 161 results behind a Soundcore brand
filter, including Life Q20, Sport X20, P30i, Liberty 5 Pro, AeroClip 2 and P31i.
Overlap is Gate 5 — the gate that decides whether a merchant adds *comparisons*
or merely adds *products* — and it is the only gate any candidate has cleared on
observation rather than plausibility.

**What it costs us if accepted.** A second network means a second Gate 1
verifier: `verifyAdvertiserRelationship` speaks CJ's advertiser lookup and
nothing else, so an Impact merchant cannot pass Gate 1 until an Impact
equivalent exists. That is bounded, known work, and `merchant-candidates.md`'s
judgement holds — build it when a specific non-CJ merchant is actually
approved, not before, on speculation.

**The three questions to ask inside the dashboard, in this order:**

1. Does the product feed carry a **shipping cost** column, per destination? (Gate 3.)
2. Does it carry **GTIN** on every row? (Gate 2; ours is 100%, and a feed without it cannot join.)
3. Do the programme terms permit **price comparison** and the display of price alongside other merchants? *(After Best Buy: unread is not permissive.)*

**Known unknowns to carry into it, unchanged:** whether a feed exists at all,
what its fields are, and what the comparison clause says. *"Impact commonly
offers product catalogues"* is not a fact about Target.

## 4. Packet B — UntilGone, through CJ

**Apply at** `https://untilgone.com/affiliates/` *(the programme runs through
CJ.)*

**Why second despite being smaller.** It is on the network we are already
integrated with, so acceptance costs **zero new engineering**:
`verifyAdvertiserRelationship` already works, `retrieveCjFeed` already works,
and the feed lands in the same importer the live catalogue uses. Against Target's
measured overlap, that is the trade — stronger overlap and new integration
against weaker overlap and none.

**Overlap: UNEXAMINED.** Do not write otherwise. UntilGone is a deal/closeout
retailer, which cuts both ways: closeout stock is where a genuine second price
for one GTIN is most likely, and it is also where **condition** varies most.
That second point is no longer a blocker — see §6.

**Same three dashboard questions**, in the same order.

## 5. Packet C — Newegg

**Apply at** `https://promotions.newegg.com` *(DOCUMENTED: free to join, "no
startup or maintenance fees", and the application is reviewed — "We will review
your application and take a look at your website (required)".)*

**Why it is worth a form.** Its own page advertises a *"Detailed product catalog
updated multiple times daily"* plus RSS feeds and deep linking — the closest
thing to an advertised publisher feed among every candidate examined. The page
says nothing about the catalogue's **fields**, so GTIN and shipping coverage
stay UNKNOWN.

**Overlap: UNEXAMINED, and deliberately so.** newegg.com serves a
bot-verification interstitial. It was not worked around, and it will not be.
Newegg is widely expected to carry Anker; expected is not measured, and a
candidate note that said otherwise would be the sort of claim this project
exists not to make.

**Because the application is reviewed**, the site should be worth reviewing on
the day it is sent. It is: the catalogue is live, the legal pages are complete
and the disclosure appears on every page carrying an outbound link.

## 6. What changed today, and what it unblocks

`merchant-candidates.md` rules eBay Partner Network out with a specific reason:
*"Condition and seller variance would have to be modelled before a single eBay
offer could honestly appear next to a Soundcore product."*

**Half of that is now built.** The condition rule shipped on
`feat/condition-comparison` narrows every "lowest" figure — the card's headline
price and the delivered-total ranking alike — to one condition, and names the
condition whenever it is not `new`. A used unit can no longer undercut a new one
in our own arithmetic.

This does **not** promote eBay. Seller variance is the other half and is
untouched: a marketplace "price" is one seller's price for one listing, and
nothing here models seller reliability or stock authenticity. eBay stays where it
was, for the reason that remains rather than the one that is fixed.

Where it does matter is **Packet B**: a closeout retailer's mixed-condition
stock was previously a reason to be wary of UntilGone, and is now a thing the
catalogue handles.

## 7. What still needs the founder, and only the founder

| | |
|---|---|
| Submitting any of the three | **requires explicit authorisation.** Applying creates an account and accepts terms; neither is a routine reversible action, and neither is done here. |
| CJ advertiser search | behind a sign-in. The token that would let the API do it is a Worker secret that cannot be read back, deliberately, and asking for it in chat is forbidden. |
| Any traffic figure a form demands | from the Cloudflare dashboard, by the founder. Not from this document. |

Until a packet is sent, the candidate list stays exactly as `merchant-candidates.md`
left it: measured where it could be measured, UNKNOWN where only a dashboard can
answer, and empty rather than invented.

---

## 8. Verification against the programmes themselves, 1 January 2027

Read from each programme's own pages, not from directories about them. Where a
thing was not found, that is written as not found — not as absent.

### 8.1 What changed in the ordering, and why

The founder's stated priority was UntilGone, then Target, then Newegg. Two
measurements cut against it, and they are recorded here rather than acted on.

**UntilGone's overlap with this catalogue is ZERO today, measured.** Its store
search returns **17 results for `anker`**, of which **one** is audio — *Anker
Soundcore Flare 2 Bluetooth Speaker*. The remaining sixteen are chargers, power
banks and charging stations. This catalogue holds 41 speakers and **no product
whose title contains "flare"** (measured against production D1, 231 rows read).
So the single candidate for a shared product is not a product we publish.

That does not make the packet worthless — UntilGone lists 30,669 products and
a storefront search is not a feed — but "zero measured overlap today" is the
honest state, and it replaces "UNEXAMINED" in §4.

**Newegg's documented application URL is dead.** `promotions.newegg.com/affiliate/`
and `/affiliate/index.html` both return **404 — File or directory not found**.
No official Newegg page confirming a current network was found. Third-party
directories name Rakuten, CJ, Impact and FlexOffers, and they contradict each
other; none is Newegg's own page, so **no network is asserted here.** Packet C
cannot be sent, because there is nowhere verified to send it.

### 8.2 Packet B — UntilGone: network confirmed, one clause to resolve

| Question | Answer | Source |
|---|---|---|
| Network | **CJ, confirmed.** Its "Sign Up Now" button targets `signup.cj.com/member/signup/publisher/?cid=6185946` | the programme page |
| Advertiser id | **CJ CID 6185946** | same |
| What we must do | **not sign up.** A CJ publisher account already exists; this is an application to an advertiser from inside it | |
| Cost to join | free; "up to 10%" payout; commissions on sales "for up to seven days" | stated |
| Integration cost | **zero new engineering.** `verifyAdvertiserRelationship` and `retrieveCjFeed` already speak CJ | |
| Product feed | **NOT MENTIONED ANYWHERE on the programme page.** Feed access, GTIN coverage and shipping fields all UNKNOWN | |
| Price comparison | **not addressed.** Unread is not permissive | |
| Original content | required: *"provide your own original website copy... and not directly copy the UntilGone.com website"* — we comply | stated |
| Privacy policy | required, and linked — we have one | stated |
| Spam email, trademark bidding | both forbidden — we do neither | stated |

**The clause that needs a decision before applying.** The policies say the
affiliate agrees:

> *"As a sales agent of UntilGone.com, to follow all direction from UntilGone.com
> as to the sales price and recommended retail price of its deals, as may be
> communicated from time to time"*

Two things sit uneasily with this site. It casts the publisher as a **sales
agent** rather than an independent comparison service; and it gives the merchant
direction over how **recommended retail price** is presented, where this project's
standing rule is that a merchant's claimed list-price discount is never shown as
an independently verified saving. This is not a refusal — it is the one term that
must be raised with UntilGone before any application, because accepting it
silently would be accepting a constraint on the product itself.

### 8.3 Packet A — Target: a feed exists, and it may not carry the key we join on

Read from `partners.target.com` and its terms and conditions (64,636 characters).

| Question | Answer | Source |
|---|---|---|
| Network | **Impact, confirmed** — *"easy tracking links through Impact"* | programme page |
| Cost, rate | free to apply; *"Earn up to 8%"*; *"over 1 million products"* | programme page |
| Product feed | **EXISTS.** *"Merchandiser Datafeed ... lists Target's products and is available through the Target Vendor. The feed includes Target Catalog Identification Number ("TCIN"), price, product description, and other product information"* | terms, definitions |
| **GTIN** | **The strings GTIN, UPC, EAN and "barcode" do not appear anywhere in the terms.** The only identifier named is **TCIN**, Target's own catalogue number | terms, searched |
| Shipping cost in the feed | **not mentioned.** Price is; shipping is not | terms |
| Price comparison | *"price comparison"*, *"comparison shopping"* and *"compare prices"* **do not appear.** Neither permitted nor forbidden | terms, searched |
| Scraping | forbidden without written consent — we do not scrape | terms §2.3 |
| Framing | forbidden — we do not frame | terms §2.3 |
| Images | Target "Content" including images is Target's or its licensors' property, supplied in connection with an Offer. Republication rights therefore come through the programme, not from the feed's existence | terms, definitions |
| Governing law | **Minnesota, USA**; venue Hennepin County, Minnesota | terms §21.2 |
| FTC disclosure | required; we disclose on every page carrying an outbound link | terms |
| **Payment** | *"you may be required to fill out and submit a **W-9** ... Only after your W-9 has been received will you be eligible to receive Referral Fee payments"* | terms §9.8 |

**Two findings that change this packet's readiness.**

**GTIN.** Gate 2 asks for a GTIN on every feed row, because without one there is
no evidence-backed way to say a Target listing and a Soundcore listing are the
same physical product, and inferring it from the title is exactly what this
project refuses to do. The terms name TCIN and never name GTIN. *"Other product
information"* may or may not include one. Until that is answered inside the
Impact dashboard, Target's 161 measured `soundcore` results are **products we
could list, not products we could compare** — and listing without comparing is
not what this site is for.

**W-9 and a Bangladesh operator.** A W-9 is the United States tax form for a
**US person**. A Bangladesh-based operator is a foreign person and would expect
to file a **W-8BEN / W-8BEN-E** instead. The agreement names only the W-9. This
does not establish ineligibility — Impact, as the "Target Vendor", handles
publisher payments and does support foreign tax forms — but the contract as
written names a form this operator cannot sign, and that must be settled before
applying rather than after.

### 8.4 The questions to ask, now sharpened by the above

For **UntilGone**, inside CJ, before or with the application:

1. Is there a product datafeed, and does it carry a **GTIN/UPC** on every row?
2. Does it carry a **shipping cost** column per destination, and a currency?
3. Does **condition** appear per row? (Closeout stock is where it varies most.)
4. Does the "sales agent / recommended retail price" clause permit an
   independent price comparison that does not repeat UntilGone's own RRP claim?

For **Target**, inside Impact:

1. Does the Merchandiser Datafeed carry **GTIN/UPC** as well as TCIN?
2. Does it carry **shipping cost** per destination?
3. Is **price comparison against other merchants** permitted?
4. Can a publisher **outside the United States** be paid, and on which tax form?

For **Newegg**: find the programme's current official page and network first.
Nothing else about it is worth recording until that exists.

### 8.5 State of each packet after this verification

| | Ready to send? | What blocks it |
|---|---|---|
| **B — UntilGone (CJ)** | **Materially ready.** Network, advertiser id and terms all verified; zero integration cost | one clause to raise; zero measured overlap today |
| **A — Target (Impact)** | **Ready to apply, not ready to rely on** | GTIN unconfirmed; W-9 vs W-8 unresolved; new Impact verifier needed |
| **C — Newegg** | **NOT READY** | no verified application URL and no verified network |

Nothing here has been submitted, no account has been created, and no programme
terms have been accepted.
