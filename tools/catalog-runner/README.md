# The production ingestion runner

A Worker with one cron and no HTTP surface. It runs `runSyncCycle` against
`honesttotal-catalog-prod` twice a day and does nothing else.

It exists because the automation was only ever _scheduled in staging_. The
production database had the schema, the publication machinery and
`auto_publish = 1`; the only Worker in this account with a cron was bound to
the staging database. An authorised merchant feed configured in production
would have sat there indefinitely, and nothing would have said so.

## What a cycle does while nothing is configured

Writes one row to `catalog_sync_cycle` recording that it considered zero
sources. That row is the evidence the schedule fires — an empty cycle log and
a cron that never ran look identical from the outside.

## Activating a merchant — database rows, not a deploy

Two inserts, in this order. The next scheduled cycle picks them up and the
live site reads the new generation on its next request. **No build, no
deploy, no redeploy of honesttotal.com.**

Column names below are the real ones; check them against
`services/catalog/migrations-d1/` before adapting, not against memory.

```sql
-- 1. THE MERCHANT. `relationship` is the gate the publication pipeline
--    actually reads: anything other than 'approved' yields products whose
--    decision is recorded as `merchant_not_approved`, imported but never
--    published. The CHECK on this table also refuses an affiliate_url on a
--    merchant that is not approved, so the tracking link cannot be set first
--    and justified later.
INSERT INTO catalog_merchant
  (id, name, network, advertiser_id, relationship, destination_url, affiliate_url, verified_at)
VALUES ('cj-<merchant-slug>', '<Merchant Name>', 'cj', '<CJ advertiser id>',
        'approved', '<https://merchant.example>', '<the CJ tracking template>',
        '<ISO8601 — when the approval was seen>');

-- 2. THE FEED. `enabled = 0` first: let one cycle retrieve and import it,
--    read the import run and the quarantined rows, and only then enable it.
INSERT INTO catalog_feed_source
  (id, merchant_id, transport, url, format, every_minutes,
   min_interval_minutes, credential_ref, auth_kind, auth_detail, enabled)
VALUES ('src-cj-<merchant-slug>', 'cj-<merchant-slug>', 'https',
        '<the exact feed URL CJ gives you>', 'tsv', 720,
        60, 'CJ_FEED_TOKEN', 'bearer', NULL, 0);
```

Then, once the first import has been inspected:

```sql
UPDATE catalog_feed_source SET enabled = 1 WHERE id = 'src-cj-<merchant-slug>';
```

`catalog_source_permission` is a different thing and is **not** part of this:
it records the source-terms audit per DOMAIN (`verdict` one of `eligible`,
`quarantined`, `unread`) and governs the hand-transcribed catalogue, not an
authorised merchant feed.

### CJ: the API, not the emailed ZIP

CJ delivers the Soundcore subscription as a ZIP attached to an email from
`datatransfer@cj.com`. It also documents a publisher-facing alternative that
needs no mailbox at all — quoting the Product Feed API reference: *"This
feature allows publishers to query the product feed once and receive the
products from that feed as a streaming HTTP response."*

That is what `transport = 'api'` uses here. One header,
`Authorization: Bearer <personal access token>`, and no attachment to open.

```sql
INSERT INTO catalog_feed_source
  (id, merchant_id, transport, url, format, every_minutes,
   min_interval_minutes, credential_ref, auth_kind, auth_detail, enabled)
VALUES ('src-cj-soundcore', 'cj-soundcore', 'api',
        'https://ads.api.cj.com/query', 'tsv', 720, 60,
        'CJ_PERSONAL_ACCESS_TOKEN', 'bearer',
        '{"provider":"cj","companyId":"<your publisher CID>","adId":"<the feed adId>","advertiserId":"<advertiser CID>"}',
        0);
```

Find the `adId` with the summary query, which is also what the transport uses
each cycle to decide whether anything moved:

```
curl https://ads.api.cj.com/query -XPOST   -H "Authorization: Bearer <token>"   -d '{"query":"{ productFeeds(companyId: \"<CID>\") { resultList { adId feedName advertiserName productCount lastUpdated } } }"}'
```

**`pid` is left out on purpose.** With it, the transport asks for
`linkCode { clickUrl }` and the tracking link is ingested; without it, only
the product's own landing page is. Add it once the relationship is verified —
there is no reason to carry a tracking link for a merchant that cannot be
published yet.

**Verify the relationship separately, and do not take delivery as proof.** A
subscription created while a relationship existed keeps arriving afterwards.
`verifyAdvertiserRelationship()` asks CJ's Advertiser Lookup API, which
returns `relationship-status` and `account-status`; only `joined` **and**
`active` authorises setting `catalog_merchant.relationship = 'approved'`.
Record its `evidence` string as the reason.

### The credential never goes in the database

`credential_ref` holds the NAME of a secret. The value is a Worker secret:

```
npx wrangler secret put CJ_FEED_TOKEN
```

A configuration row gets copied into tickets, backups and dashboards; a secret
in one of those has leaked.

## What cannot be activated this way

- `transport = 'fixture'` is refused outright when the database says
  `environment = 'production'` — by transport, by source id and by merchant
  id. The runner also refuses to start a cycle at all unless the bound
  database identifies itself as production.
- A merchant whose `relationship` is not `approved` is never published: its
  offers are imported and the decision is recorded against each product.
- A product with no fresh offer is withheld as `stale_data` rather than shown
  with an old price.

## Deploying this Worker

```
cd tools/catalog-runner
npx wrangler deploy
```

The `[build]` command compiles `services/catalog` first, because `dist/` is
gitignored and `src/worker.ts` imports it by relative path.

## Checking on it

```
npx wrangler tail --name honesttotal-catalog-runner --format pretty
```

or read the cycle log, which is the durable record:

```
npx wrangler d1 execute honesttotal-catalog-prod --remote \
  --command "SELECT id, outcome, detail, finished_at FROM catalog_sync_cycle ORDER BY started_at DESC LIMIT 5"
```

## Deploying this Worker

**One command. Not `wrangler deploy`.**

```sh
node tools/scripts/deploy-worker.mjs --worker catalog-runner \
  --wrangler <path to node_modules/wrangler/bin/wrangler.js>
```

It runs both checks below for you, and four more that exist because of
INC-0003 and INC-0004: the tree must BE the tip of `main`, clean, signed, with
`ci-gate` green for that exact sha, and it takes a lock in production D1 so a
second deployer cannot land on top of you. Every unknown refuses. Add
`--dry-run` to get the verdict and the artifact digest without uploading.

The deployed version is tagged with the commit sha, so `wrangler versions view`
answers "which commit is live?" without anyone having to remember.

### The three checks it runs for you

All three exist because of faults that passed every
other gate on 11 Dec 2026 (INC-0001 and INC-0002).

```sh
# 1. is the database the one the code expects?
node ../scripts/check-schema-drift.mjs tools/catalog-runner/wrangler.toml \
  honesttotal-catalog-prod --cwd apps/web

# 2. does the handler actually RUN?
npx wrangler deploy --dry-run --outdir /tmp/runner-bundle
node ../scripts/smoke-scheduled-worker.mjs /tmp/runner-bundle/worker.js --expect-queries

# 3. does the committed migration ledger still match the database? CI checks the
#    tree against that snapshot and has no credentials to check the snapshot, so
#    this is the only place the two can be compared.
node ../scripts/d1-migration-ledger.mjs status --database honesttotal-catalog-prod \
  --cwd apps/web --verify
```

**Why the first.** `0008_config_fingerprint.sql` shipped in code and was never
applied to production. Every retrieval failed with
`D1_ERROR: no such column: config_fingerprint` for nineteen hours while the
cycles were recorded as `ran` and publication reported `catalogue_unchanged` —
true, because the feed could not be read at all.

**Why the second.** `tsc` checks the source, and esbuild bundles a missing
named export as `undefined` rather than failing — so a Worker can typecheck,
dry-run, deploy, and then throw on its first invocation. **Anything this
Worker imports must be exported from `services/catalog/src/worker.ts`, not
only from `src/index.ts`.**
