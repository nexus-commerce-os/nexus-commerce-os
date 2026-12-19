# Engineering checkpoint

One page, rewritten rather than appended to. It answers: what is live, from
which commit, what is open, what is blocked, and what to do next. Everything
here is measured; anything unverified says so.

**Last updated: 19 December 2026, 00:55 UTC.**

## What is live in production

| Worker | version | tagged commit | deployed |
| --- | --- | --- | --- |
| `honesttotal-catalog-runner` | `3f3e8534` | `589a03529f2e4137f1e95db2d340bfc4ad71eed2` | 19 Dec 00:29 UTC |
| `honesttotal-catalog-watchdog` | `940c06c5` | `589a03529f2e4137f1e95db2d340bfc4ad71eed2` | 19 Dec 00:31 UTC |
| `honesttotal` (the website) | `122902df` | `03ad84cf498cc80c51fcd628d18975509241975b` | 19 Dec 00:41 UTC |

All three are now traceable to a commit **from Cloudflare alone** —
`wrangler deployments list` prints the tag. Before today none of them were,
which is exactly the gap INC-0003 could not close and INC-0004 answered with
"unrecoverable".

Rollback targets recorded at deploy time: runner `521e378f`, watchdog
`8a9c7413`, website `80c07642`.

## Data, measured on production D1

| | |
| --- | ---: |
| live generation | 37 |
| live published products | 213 |
| publication rows (all generations) | 239 |
| merchant offers | 249 |
| price observations | 629 |
| quarantined rows | 23 (**one** SKU, 23 daily runs) |
| approved merchants | 1 (Soundcore, via CJ) |
| open alerts | 0 (of 0 ever raised) |
| watchdog last check | hourly, `checked` |
| feed last success | 18 Dec 14:17 UTC, 0 consecutive failures |

Revenue: **no commission reporting is connected.** That is unavailable data,
not zero earnings, and the two are not to be reported as the same thing.

## Tests

`services/catalog` (main lineage) 483 tests, 438 pass, 45 skipped, 0 fail.
`services/catalog` (release lineage) 360 pass, 45 skipped, 0 fail.
`apps/web` 144 pass, 0 fail.

## Incidents

INC-0001 … INC-0006 on this lineage; INC-0001 … INC-0004 on
`release/product-catalog`. **The two files number independently** — a bare
"INC-0004" is ambiguous, so always name the lineage. All six here are closed.
INC-0005's fix is deployed as of 00:29 today; the product it withheld returns
at the next import run (02:17 UTC), which is **not yet verified**.

## Open pull requests

- **#187** docs — the duplicate product identities are customer-facing (release)
- **#188** docs — capacity at 50,000 products, measured (release)
- **#190** docs — INC-0005 and INC-0006 (main)

## Blocked on the founder, and on nothing else

In the order they unblock work, with full instructions in
`docs/engineering/founder-checklist.md`:

1. **CJ API token** — blocks merchant expansion entirely. No second merchant
   can be applied for, and the 30-merchant discovery cannot start, without it.
2. **Google Search Console DNS TXT** — blocks indexing measurement.
3. **Cloudflare Zero Trust team name + AUD** — blocks every admin surface.
4. **Alert destination** — alerts are recorded and nothing delivers them.
5. **First merchant applications** — needs 1.

Nothing in the engineering backlog is waiting on these. They are the only
things that cannot be done without an account holder.

## Verified live on honesttotal.com this morning

- **The sort menu names what it orders by.** "Cheapest" is gone (0 occurrences
  on the page). `item_price_asc` returns 990 → 1999 → 1999 → 2199 minor units
  and `item_price_desc` returns 649800 → 639800 → 429900 → 349800; page 2 of
  ascending starts at 4499, above page 1's largest, so the order holds **across
  pages** and not only on the first.
- **`price_drop` matches the database.** The top four by drop are 5918, 5001,
  4706 and 4667 basis points in D1, and the live API returns those same four
  products in that order.
- **Cards say `item price`**, never a delivered total, because no offer has a
  verified delivered total.
- **The summary API carries the watchdog pulse**, so the external heartbeat can
  now see a watchdog-only outage.

## Next executable task

1. Verify the 02:17 UTC import run republishes `D1301Z21` (INC-0005). A watch
   is armed for it.
2. Merge the remaining documentation PRs (#187, #188) and the two corrections
   opened after the deploy.

## Standing rules that are easy to lose

- **Two lineages, no shared files.** `main` builds the runner and the watchdog.
  `release/product-catalog` builds the website. Each has its own
  `services/catalog`. A fix to one is not a fix to the other — that is INC-0005.
- **Never deploy with `wrangler deploy`.** Use `tools/scripts/deploy-worker.mjs`
  (main) or `pnpm run deploy:cf` (web). They hold the lock, tag the version and
  write the ledger.
- **A nonzero wrangler exit is not evidence of failure, and a zero exit is not
  evidence of success.** Read back the live version.
