# Merchant expansion: what a candidate has to clear, and what that costs

**Status:** criteria settled and measured against the one live merchant.
Candidate names are NOT settled; the lookup that settles them needs the
founder signed in to CJ. See "What is still blocked" at the end.

## Why this document is not a list of thirty names

Thirty plausible brand names could be written out in a minute. Every one of
them would be a guess about data nobody here has seen, and this site's whole
claim is that it does not do that. A merchant is suitable or not for exactly
one reason — **what its authorized product feed actually contains** — and
that is unknowable before the feed is read.

So this is the gate, the measurement, and the honest expectation of how many
candidates will pass it.

## The gates, each one traceable to a measured failure

### Gate 1 — a verifiable relationship, from the network and not from a feed

`relationship-status = joined` **and** `account-status = active`, from CJ's
advertiser-lookup API. Every other answer, unreadable included, is a refusal.

*Why:* a recurring feed kept arriving from an advertiser while the repo
recorded the relationship as PENDING. Delivery is not approval. A feed can
keep being delivered after approval is withdrawn, and nothing in the feed
says so.

### Gate 2 — identity, price and availability on every row

Measured on Soundcore's live feed: 219 rows, 0 malformed, 17 columns, **100%**
on id, title, brand, gtin, price, salePrice, availability and condition.

*Why:* a row missing any of these cannot be published at all, so a feed that
is thin here is not a smaller catalogue — it is no catalogue.

### Gate 3 — shipping, which is the one that actually decides things

Measured on the same feed: **0 of 228 rows carry shipping.** All three
shipping columns are present and all three are empty.

**This is not Soundcore being careless.** In the Merchant-Center feed schema
that affiliate feeds inherit, `shipping` is a group attribute whose
per-product price is optional, because a merchant may instead configure
shipping **at account level** — and an account-level setting is invisible to
anyone reading the feed. A `shipping_label` does the same thing: it names a
shipping group without stating a cost.

So the realistic expectation for the shortlist is not "find merchants with
shipping data". It is: **most feeds will not have it, by design, and each
candidate has to be measured rather than assumed.**

### Gate 4 — currency and market

A price in minor units with an explicit currency, and a shipping country that
matches the market being quoted. A USD price with unknown shipping country
cannot become a delivered total for anybody.

## What a failed Gate 3 means — and does not mean

A merchant that clears 1, 2 and 4 but fails 3 is **publishable but not
rankable on delivered price**. That is the status of the live catalogue today:
218 products, every one of them saying

> Soundcore lists it at USD 109.99, and has not stated shipping, so no
> delivered total is shown.

This is the honest answer and it is already shipped. What it costs is the
site's central comparison: **with shipping unknown, there is no lowest
delivered price to compute**, and inventing one, or quietly treating unknown
as free, is the single thing this project must never do.

Which gives the expansion its real target. Not thirty merchants — **one
merchant whose feed carries per-product shipping**, because the first such
merchant is what makes a delivered-total comparison possible at all. Merchants
that fail Gate 3 still add catalogue breadth and still earn commission, so
they are worth having; they just do not advance the comparison.

## How a candidate is measured

The recipe already exists and was used on Soundcore. For each candidate:

1. `verifyAdvertiserRelationship()` — Gate 1. Refuses on anything but joined
   and active.
2. `retrieveCjFeed()` into a local SQLite D1, never production — Gates 2 and 4
   as column-fill percentages over every row, not a sample.
3. Count non-empty values in each shipping column — Gate 3, as a fraction.

Nothing here is a judgement call, and nothing requires publishing anything to
find out.

## What is still blocked, and on whom

**Only the founder can unblock candidate discovery.** CJ's advertiser search
is behind a sign-in, and the token that would let the API do it is a Worker
secret that cannot be read back — deliberately. Asking for it in chat is
forbidden and would be the wrong answer anyway.

Two ways forward, either is enough:

- **Sign in to CJ** in the browser pane, and the authenticated advertiser
  search can be read directly.
- **Or** store a token for the lookup as a secret on the catalog runner, and
  the measurement above runs without anyone reading it.

Until then the gates stand, the measurement is ready, and the candidate list
is empty rather than invented.
