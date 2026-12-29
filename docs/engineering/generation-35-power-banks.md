# The generation-35 power banks: the 404s were somewhere else

**Status:** investigation complete. **No redirect is warranted and none has been
made.** No offer has been reactivated.

**Conclusion first:** the two power banks the code comment says were withdrawn
at generation 35 are **live and serving HTTP 200 today**. The comment's closing
claim — "Both URLs 404 today" — was true when written and is now stale. Two
*different* power banks are 404, for an unrelated and legitimate reason.

I repeated the stale claim to the owner before checking it. This document is the
correction.

## What the comment says

From `services/catalog/src/product/match.ts`, explaining why an active offer
must displace a retired one:

> Soundcore renamed A1695H11 to A1119H11, keeping the GTIN. The retired offer
> was still in the table, still carried the same identity, and still came first
> — so the live offer was rejected as the duplicate, the product was left with
> no active offer, and two in-stock, correctly priced power banks were withdrawn
> from the catalogue at generation 35. Both URLs 404 today.

## What production says

The two SKUs exist and behave exactly as described:

```
A1119H11 | gtin 194644209476 | active   | 10499 USD | in_stock | snapshot 2026-12-27
A1695H11 | gtin 194644209476 | inactive | 10499 USD | in_stock | inactive_since 2026-12-17
```

Same GTIN, same title, one SKU retired in favour of another — the rename is
real, and the fix recorded in that comment works: the active offer now wins.

The two affected products are the Black and Silver colourways of the Anker
Laptop Power Bank (25K, 165W). Checked live on 2026-12-29:

```
200  /products/anker-laptop-power-bank-25k-165w-...-black-194644209476
200  /products/anker-laptop-power-bank-25k-165w-...-silver-194644225841
```

Both carry published interval **`first_generation = 38`, `last_generation NULL`**
— live, continuously, since generation 38.

### And nothing was withdrawn at generation 35

```sql
SELECT ... FROM catalog_published_product WHERE last_generation BETWEEN 32 AND 38
-- 0 rows
```

No publication interval closes anywhere in that range. Combined with
`first_generation = 38`, the sequence was not "published, then withdrawn, then
404". It was **"blocked from ever being published, then admitted at generation
38 once the duplicate rule was fixed."** There were never URLs to 404 — which is
why there is nothing to redirect.

The comment described a real defect and a real loss of availability. Its last
sentence described a symptom that the fix in the same commit went on to resolve,
and nobody came back to update it.

## The two power banks that ARE 404

Found while checking the above. They are not identity casualties.

```
404  /products/anker-nano-power-bank-5k-maggo-slim-black-194644240752
404  /products/anker-nano-power-bank-5k-maggo-slim-white-194644240998
```

| | Black | White | Pink | Sky Blue |
|---|---|---|---|---|
| merchant SKU | `A1665011` | `A1665021` | `A16650B1` | `A1665061` |
| offer GTIN | `194644240752` | `194644240998` | `194644241025` | `194644241049` |
| offer state | **inactive** 2026-12-21 | **inactive** 2026-12-08 | active | active |
| published | **never** | **never** | gen 15 → LIVE | gen 15 → LIVE |
| every retained generation | `no_active_offer` | `no_active_offer` | eligible | eligible |

Each has **its own distinct SKU and its own distinct GTIN**, matching its own
product id. There is no shared offer row and no shared identifier of any kind.
These are four genuinely different colourways, two of which the merchant stopped
listing.

`no_active_offer` is the correct reason, honestly recorded, in all five retained
generations for both.

## Why no redirect, against each test the plan sets

- **"If an exact equivalent active product is independently established."** It
  is not. Black and White are different colourways from Pink and Sky Blue, with
  different SKUs and different GTINs. Nothing links them but the model name.
- **"If equivalence cannot be established, preserve the historical record
  without redirecting customers to an unrelated product."** Sending someone who
  asked for Black to a Pink power bank is precisely that. Not done.
- **"Do not reactivate withdrawn or unauthorized offers."** Not done, and it
  would be wrong on its own terms: the merchant withdrew these, so reactivating
  would advertise stock nobody has agreed to sell.

A 404 on a URL that was never published is also not a regression. No customer
and no crawler ever held these addresses. There is nothing to recover.

## What should actually change

Nothing in production. One thing in the repository: the stale sentence in
`match.ts`. It is load-bearing documentation — it is the reason the
active-displaces-retired rule exists — and leaving a false symptom attached to a
true explanation is how the next reader concludes the fix did not work.

**That edit is not made here.** It touches a file in the publishing path, and
this document's purpose is evidence, not a drive-by change. It is listed so the
owner can decide whether a comment correction ships on its own.
