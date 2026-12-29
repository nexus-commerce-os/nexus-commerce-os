# Rate limiting on the Cloudflare Free plan — what it can and cannot do

**Status:** investigated, configuration written out below, **not applied**.
**Date:** 29 December 2026
**Why it exists:** the owner approved adding a free-plan rate-limiting rule
after INC-0015, on condition that it be confirmed available at no extra cost,
aimed at genuinely expensive requests, kept away from legitimate shoppers,
search engines, authorized integrations, images and health monitoring, and
that the configuration, rationale, rollback and **actual effectiveness** be
recorded. This is that record, and the honest answer to the last of those is
the part worth reading.

---

## 1. What the Free plan actually allows

Read from Cloudflare's own availability table at
<https://developers.cloudflare.com/waf/rate-limiting-rules/> on 29 December
2026 (that page's own metadata gives a last-modified date of 18 December
2026). Not from memory, and not from a blog post.

| capability | Free | first plan that improves it |
| --- | --- | --- |
| number of rules | **1** | Pro: 2 |
| fields usable in the rule expression | **Path, Verified Bot** | Pro adds Host, URI, **Full URI, Query** |
| counting characteristics | **IP** | Business: IP with NAT support |
| custom counting expression | **No** | — |
| counting period | **10 s** | Pro: up to 1 min |
| mitigation timeout | **10 s** | Pro: up to 1 h |
| action behaviour | perform action during the mitigation period | Enterprise: throttle |

**Cost.** The table lists rate limiting rules as available on Free with no
add-on and no fee noted. The only billing language on the page concerns
Enterprise and the retired legacy product. So: no extra charge, as far as
Cloudflare's own documentation states. Nothing here requires a paid upgrade.

Two further statements from the same page, both of which matter below:

- Rate limiting rules are *"not designed to allow a precise number of
  requests to reach your origin server"*, and enforcement can lag by a few
  seconds.
- Counters are **per data centre**, not global.
- Under *Important remarks*: applying rate limiting to verified bots **might
  affect SEO**.

---

## 2. Why this cannot close the hole it was approved to close

The approval named three targets: *demonstrably expensive catalogue requests,
repeated search requests, and abusive filter combinations.*

**Two of the three are unreachable on Free.** A search is `/products?q=…`
and a filter combination is `/products?category=…&brand=…`. Both live
entirely in the **query string**, and `Query` and `Full URI` are not
available in a Free-plan rule expression — only `Path`. Every search and
every filter combination on this site shares the single path `/products`,
which is also the path every ordinary shopper uses. A rule cannot tell them
apart.

**The period makes it weaker still.** The only counting window is 10 seconds
and the only mitigation is 10 seconds. A crawler at one request per second
never trips it. INC-0015 was not caused by a burst: it was caused by a steady
sweep — roughly 400 page renders across ten viewports in two themes — which
at any sane pace stays under every threshold a 10-second window can express.

**Per-data-centre counters.** A distributed crawler spreads across colos and
each colo counts separately, so the effective threshold is multiplied by the
number of data centres a client reaches.

So the honest expected effectiveness is: **a free-plan rule blunts a fast
burst from one IP against one path, and does nothing at all about the thing
that actually exhausted the quota.** It is worth having as a cheap ceiling on
abuse. It is not a quota control, and it must not be recorded as one.

---

## 3. What actually fixed the consumption

Measured on 29 December with `wrangler d1 insights`, which gives per-query
row counts from Cloudflare's own analytics. Rolling 1-day window:
**2,362,269 rows read across 4,722 statements**, and **59% of it was two
queries**, both of the same shape — a correlated subquery re-evaluated once
per candidate row.

| query | rows/day | share | per call | table size | fix |
| --- | ---: | ---: | ---: | ---: | --- |
| price drops | 1,242,396 | 52.6% | 13,804 | 870 rows | window functions — measured 14,580 → 7,306 rows |
| unfinished deploys | 151,657 | 6.4% | 8,921 | 244 rows | grouped LEFT JOIN — measured 8,921 → 910 rows |

No rate-limiting rule of any plan would have reduced either. They were
expensive *per request*, to every caller, including the health check.

This is the lesson worth keeping: **the quota was exhausted by what each
request cost, not by how many arrived.** Reach for the query plan before the
firewall.

---

## 4. The rule, if the owner still wants it

Written out so it can be applied or rejected on its merits. **It has not been
applied**, for two reasons: the engineering session's Cloudflare credentials
carry zone **read** scope only and cannot create a WAF rule, and a token with
write scope must never be requested or handled in chat.

Apply in the dashboard under **Security → WAF → Rate limiting rules**.

```
Rule name:  burst ceiling on the catalogue listing
If incoming requests match:
    (http.request.uri.path eq "/products")
    and not cf.bot_management.verified_bot
Then:
    Rate:               30 requests per 10 seconds
    Counting by:        IP
    Action:             Managed Challenge
    Mitigation timeout: 10 seconds
```

**Each clause, and why.**

- `path eq "/products"` — the only expensive public path reachable by an
  anonymous client. `/`, `/families`, `/categories` and `/price-drops` cost
  1–3 statements warm and are not worth the single rule available.
- `and not cf.bot_management.verified_bot` — Googlebot, Bingbot and the other
  verified crawlers are **excluded**, as the approval required. Cloudflare's
  own page warns that rate limiting verified bots can hurt SEO, and after the
  September organic collapse that risk is not worth taking for a rule this
  weak.
- **30 requests / 10 seconds** — three per second from one IP on one path.
  A human browsing cannot approach it; the five-route smoke test cannot
  approach it; the hourly watchdog and the twice-daily runner do not fetch
  this path at all. It is high enough that a legitimate shopper on a shared
  NAT address will not meet it, which matters because Free counts by raw IP
  with no NAT support.
- **Managed Challenge, not Block** — a false positive costs a visitor a few
  seconds, not the page. On a site with roughly fifteen visitors a day,
  wrongly blocking one is a bigger loss than serving an extra thousand rows.
- Product images are served from the merchant CDN through the image proxy on
  a different path and are untouched. `/api/catalog/*` is untouched, so
  health monitoring and any authorized integration are unaffected.

### Rollback

1. **Security → WAF → Rate limiting rules**, toggle the rule **off**. It stops
   applying immediately; no deploy, no code change, nothing to revert in git.
2. If it should go entirely, use **Delete** on the same row.
3. Nothing else depends on it. There is no fallback path to restore, no cache
   to purge and no Worker version to roll back — the rule lives only in the
   zone configuration.
4. To confirm it is gone, request `/products` more than 30 times in 10
   seconds from one address and observe a 200 rather than a challenge.

### How to tell whether it ever did anything

**Security → Events**, filtered to this rule. If the count stays at zero, the
rule is costing nothing and protecting nothing, which is the expected
outcome; that is a reason to keep it (it is free) and not a reason to believe
it is working. Any non-zero count should be read before acting on it: at this
traffic a hit is far more likely to be a crawler or a monitoring sweep than
an attack.

**Do not record "rate limiting enabled" as a quota mitigation.** The quota is
controlled by what the queries cost and by the generation-scoped cache, and
by the daily measurement described in `CONTRIBUTING.md`.

---

## 5. What was rejected, and why

- **Rate limiting `/api/catalog/*`** — it is how the health check and the
  smoke test reach the site, and breaking monitoring to save rows is the
  wrong trade.
- **Blocking rather than challenging** — see above.
- **Including verified bots** — Cloudflare's own SEO warning, against a rule
  that cannot stop the real problem anyway.
- **A paid plan for `Query` matching** — the owner's standing constraint is no
  paid infrastructure until the site earns, and the measured evidence says a
  paid rule would not have prevented INC-0015 either.
