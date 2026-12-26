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

**The sender exists as of 19 December 2026. The destination does not.**

```sh
npx wrangler secret put ALERT_WEBHOOK_URL --name catalog-watchdog
```

An https URL. Set it and open alerts are POSTed as JSON; leave it unset and the
watchdog behaves exactly as it always has, logging `delivery: no-destination`
so that "nothing was sent" is a stated fact rather than an assumption.

**This section used to say that "configuring a destination later is a secret
rather than a rewrite", and that was false.** `notified_at` had been in the
table since migration 0009 and nothing ever read it, so setting a secret would
have done nothing at all. The same shape as INC-0002, where a feed failure was
recorded where nothing read it, and as INC-0008, where two live Workers were
recorded as failed. Detection without delivery is a diary, not an alarm.

**What it sends, and what it does not:**

| | |
|---|---|
| once per episode | an open fault is sent **once**, not once an hour for ever |
| escalation | warning → critical **is** sent again; critical → warning is not |
| batching | every open fault goes in **one** message — five faults is one incident |
| retries | none of its own; a failed POST leaves the row undelivered, so the next hourly run retries. The failure mode is a late alert, never a lost one |
| recovery | **not pushed.** Knowing a fault cleared is useful and needs a second piece of state to avoid re-sending it hourly; that was not worth another column. It is in the table |
| https only | a non-https or malformed destination is refused and never echoed to a log, because a webhook URL usually carries its own token |

**It does not page anyone.** A POST is as far as this goes; whether the other
end rings a phone is the destination's business.

**Delivery itself is untested against a real endpoint**, because there is no
endpoint. The decisions above are covered by 12 tests with the POST injected;
the first real send will be the first real send.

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

## Is the watchdog itself alive?

A healthy run writes no alert, so an empty `catalog_alert` means either
"checked, all well" or "this Worker has not run since November" — and those
are not the same thing. That is the exact ambiguity this Worker exists to
remove, turned on itself. So every run stamps one row:

```sh
npx wrangler d1 execute honesttotal-catalog-prod --remote \
  --config tools/catalog-watchdog/wrangler.toml \
  --command "SELECT last_checked_at, conditions_open, outcome FROM catalog_watchdog_run"
```

The cron is hourly, so a `last_checked_at` **more than about two hours old
means the watchdog is dead** and the silence from it means nothing at all.
`conditions_open` is what it found, so one read answers both questions.

`outcome = 'refused'` means it ran and declined the database it was bound to,
which is correct behaviour and not death — see the environment check in
`src/worker.ts`.

**The honest limit:** this makes the question answerable in one query instead
of unanswerable. It does not page anybody. Nothing reads this row
automatically, because every destination that could be read from it is either
a paid service or a value only the founder can supply (checklist item 4).

## Deploying this Worker

**One command. Not `wrangler deploy`.**

```sh
node tools/scripts/deploy-worker.mjs --worker catalog-watchdog \
  --wrangler <path to node_modules/wrangler/bin/wrangler.js>
```

It runs both checks below for you, and four more that exist because of
INC-0003 and INC-0004: the tree must BE the tip of `main`, clean, signed, with
`ci-gate` green for that exact sha, and it takes a lock in production D1 so a
second deployer cannot land on top of you. Every unknown refuses. Add
`--dry-run` for the verdict and the artifact digest without uploading, and the
deployed version is tagged with the commit sha.

### The three checks it runs for you

```sh
# 1. is the database the one the code expects?
node ../scripts/check-schema-drift.mjs tools/catalog-watchdog/wrangler.toml \
  honesttotal-catalog-prod --cwd apps/web

# 2. does the handler actually RUN? (INC-0001: esbuild makes a missing named
#    export `undefined`, so a Worker can typecheck, deploy, and then throw)
npx wrangler deploy --dry-run --outdir /tmp/watchdog-bundle
node ../scripts/smoke-scheduled-worker.mjs /tmp/watchdog-bundle/worker.js

# 3. does the committed migration ledger still match the database? (INC-0002)
node ../scripts/d1-migration-ledger.mjs status --database honesttotal-catalog-prod \
  --cwd apps/web --verify
```

**Anything this Worker imports must be exported from
`services/catalog/src/worker.ts`, not only from `src/index.ts`.**
