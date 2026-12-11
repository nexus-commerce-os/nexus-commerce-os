# catalog-watchdog

Asks, once an hour, whether the ingestion pipeline is still running — from
outside the Worker that runs it.

## Why

`catalog_sync_cycle` records what every cycle did. That answers "did it run,
and what did it do?" for anyone who looks, and nobody looks at 02:17. It also
cannot answer the failure that matters most: **a cycle that never happened.**
A scheduler that stops firing writes nothing, and a missing row is
indistinguishable from a quiet day.

## What it reports

| condition | threshold | why that number |
|---|---|---|
| `missed_cron` | no scheduled cycle for **14 h** | the schedule is 12 h apart; 2 h of grace covers cron drift and a slow provider, and still catches a dead scheduler before the next window is missed too |
| `cycle_failed` | the newest scheduled cycle has outcome `failed` | it ran on time and still did not work |
| `source_failing` | **3** consecutive failures on an enabled, unpaused source | the pipeline already retries; on a twice-daily schedule, three in a row is a day and a half of stale prices |
| `catalogue_shrank` | one import removed **≥20% and ≥10** offers | the only condition that judges what the pipeline *did*. Calibrated on the eight real imports of 4–10 Dec 2026, which removed 0, 1, 2, 5, 2, 5, 3 and 1 of ~218 — ordinary churn peaks near 2.3%, so 20% cannot fire on a merchant discontinuing a few items. The **≥10** floor is what stops a ten-offer merchant alerting on every second removal |

A disabled or paused source is never alerted on: disabled is configuration,
paused is a deliberate operator action with a recorded reason, and alerting on
either is alerting on a decision somebody already made.

`catalogue_shrank` reads the newest **applied** import that actually moved
something. A run whose content hash was unchanged records all zeroes, and in
production the newest run is often one of those — judging on it would answer
"did the catalogue shrink?" with the result of a run that never looked.

## De-duplication and recovery

Alerts live in `catalog_alert`, keyed per condition (`missed-cron`,
`source-failing:<source id>`). An open alert is **refreshed**, not raised
again — the watchdog runs hourly and the same fault is still true an hour
later. A condition that stops being true is **resolved and kept**, because how
long a fault lasted is the question asked immediately afterwards. A fault that
comes back is raised afresh, so a flapping pipeline does not hide behind one
very old row.

## What it cannot see

It shares the database with the runner, so it cannot detect that D1 is
unreachable — D1 would be unreachable to the watchdog too. This is a real
limit, not an oversight.

## Delivery

**There is no delivery channel wired up.** Adding one means either a paid
service or a destination only the founder can supply, and neither is something
to invent. Detection, de-duplication and recovery are all implemented and
tested, so configuring a destination later is a secret rather than a rewrite.

Until then, the alerts are in two places:

```sh
npx wrangler d1 execute honesttotal-catalog-prod --remote \
  --command "SELECT key, severity, first_seen_at, seen_count, detail
               FROM catalog_alert WHERE resolved_at IS NULL
              ORDER BY last_seen_at DESC"
```

and in this Worker's own logs, one structured line per check.

## Deploying

```sh
cd tools/catalog-watchdog && npx wrangler deploy
```

It refuses to check anything unless the bound database says
`environment = 'production'`.
