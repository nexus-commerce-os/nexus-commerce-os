# The founder's list — everything that is waiting on an account only you hold

**One page, six items, in the order they unblock the most.** Each one says
what it unblocks, what it costs, and — where it matters — *why nobody else can
do it*, because "ask the founder" is sometimes a way of avoiding work and
should be checked.

Nothing here is a request to spend money. Where a paid tier exists, the free
one is sufficient and is named.

Everything that does *not* need you has been built, deployed and verified
without you. This list is what remains.

**Last verified against production: 19 December 2026, 11:05 UTC.** Both
Workers live on `e8c2157`, 215 products published, generation 38.

**If you only have twenty minutes, do 2 then 1.** Item 2 is the one that
unblocks the most work by a wide margin — with it I can discover and rank
merchants myself and report commission figures, and without it both are
guesses. Item 1 takes one paste. Items 3 and 4 are each a two-minute lookup.
Item 5 is yours alone and takes as long as you want to spend on it.

---

## 1 — Google Search Console: confirm you own the domain

**Unlocks:** submitting the three sitemaps, and the only honest answer to "is
Google indexing us?" Right now there is no answer: `robots.txt` and all three
sitemaps are live and correct, and whether Google has fetched them is visible
only from inside the account that owns the property.

**Why only you:** verification proves *control of the domain* to Google. It is
designed so that someone with access to the site's code cannot do it. That is
the point of it.

**What to do:** at `search.google.com/search-console`, add a property for
`honesttotal.com`. Choose **Domain** (not URL prefix) — it covers `www`,
`https` and every subdomain at once, so this is the only time you will do it.
It will ask for a DNS TXT record.

**You do not have to touch DNS yourself.** Paste the TXT record to me and I
will add it through the Cloudflare API, which I already use for deployments.
DNS is on the "do not change without authorization" list, so I will add that
one record and nothing else, and tell you exactly what I added.

**Then:** tell me it is verified. I submit the sitemaps and report what Google
says about them — including, if it is the answer, that it has not crawled them
yet.

**Cost:** free, permanently. No paid tier exists.

### One thing you should know before you look at the robots.txt report

**Measured 11 Dec 2026: 97% of the site's `robots.txt` is not in the
repository.** The repo generates four lines:

```
User-Agent: *
Allow: /
Disallow: /api/
Sitemap: https://honesttotal.com/sitemap.xml
```

What is actually served is about 120 lines. Everything above those four is
injected by **Cloudflare's managed robots.txt / AI-crawler controls**, marked
in the file itself as `# BEGIN Cloudflare Managed content`. It adds a
`Content-Signal` header and `Disallow: /` for roughly thirty named crawlers.

**Indexing is NOT blocked** — that is the question that matters and the answer
is clean. None of the injected rules names `Googlebot`. Two of them,
`Google-Extended` and `GoogleOther`, look alarming and are not: the first
governs AI training only, the second Google's non-search crawls. Google's
search crawler falls through to the permissive `User-agent: *` group.

**What is worth knowing anyway:** who may crawl this site is currently
controlled from a dashboard, not from the repository. It can change with no
commit, no review and no CI, and nothing in this codebase would notice. That
is a reasonable default for blocking AI training crawlers — it is a worse
default for anything that affects search. If you would rather have it in the
repo where a change is reviewable, say so and I will move it; that is a
Cloudflare setting you control and not something I would switch off on my own.

---

## 2 — CJ Affiliate: one API credential

**Unlocks:** three things at once, which is why it is this high.

1. **Commission reporting.** Whether the 215 live products have earned
   anything. There is currently *no* number — and note that this is different
   from a number that is zero. Reporting that returns nothing because nobody
   asked it is not evidence of no sales, and the code is written to keep those
   two cases apart rather than show "0" for both. **See the box below before
   acting: this may already be unblocked.**
2. **Merchant expansion.** The gates for a new merchant are settled and
   measured (`merchant-shortlist.md`); what cannot be done without this is
   *reading the candidate feeds*. Thirty brand names could be written out in a
   minute and every one would be a guess about data nobody has seen.
3. **Relationship re-verification.** Soundcore's feed keeps arriving while the
   repository records the relationship as pending. Delivery is not approval —
   a feed can keep being delivered after approval is withdrawn, and nothing in
   the feed says so.

**Why only you:** CJ issues the credential to the publisher account holder,
behind a sign-in with your own second factor.

**What to do:** sign in at `members.cj.com` → **Account → Developer Key** (or
*Personal Access Token*, depending on which CJ shows you). Create one with
**read** scope. Publisher CID **8038031** is already in the config and does
not need changing.

### READ THIS BEFORE YOU CREATE ANYTHING — 19 December 2026

**You may already have done this item.** `wrangler secret list` shows one
secret on the runner: **`CJ_PERSONAL_ACCESS_TOKEN`**. That is the credential
the Soundcore feed authenticates with every day, so it is real and it works.

This checklist used to ask you to create a *second* secret called
`CJ_API_TOKEN`, and the commission code read that name. **No secret of that
name has ever existed**, so the commission read was sending an empty token and
reporting "not known" on every cycle — honest about not knowing, wrong about
why, and indistinguishable from a credential nobody had issued. That was a bug
in our code, not an omission of yours, and it is fixed: the commission read now
uses the same credential the feed does, and says which one it used.

**So do nothing here yet.** The next scheduled cycle (02:17 or 14:17 UTC) asks
CJ with the token you already provided. One of two things comes back:

- **It answers.** Commission reporting is live and this item is closed. You
  created nothing extra and nothing was waiting on you.
- **It refuses for scope.** Then, and only then, the token needs reporting
  permission — and the fix is usually to widen the existing token rather than
  issue a new one, at `members.cj.com` → **Account → Developer Key /
  Personal Access Token**.

I will tell you which, with the exact response, after that cycle runs.

**If it does turn out to need a new token — not in chat.** A token in a chat
message is a token in a transcript. Run this and it goes straight into
Cloudflare's secret store, where even I cannot read it back:

```sh
cd tools/catalog-runner && npx wrangler secret put CJ_PERSONAL_ACCESS_TOKEN
```

It will prompt; paste the token and press Enter. Note the name: the same one,
overwritten. The code reads whatever name the feed row declares, so there is no
second name to keep in step any more.

**Cost:** free with the publisher account.

---

## 3 — Cloudflare Zero Trust: two values, so the admin pages can exist

**Unlocks:** the production admin interface. It is currently **not deployed at
all**, which is deliberate: an admin surface that is reachable before its
authentication exists is worse than no admin surface, and shipping one "to be
secured later" is how that happens.

**Why only you:** enrolling an account in Zero Trust and choosing its team
name is an account-owner action.

**What to do:** the full steps are in
`docs/engineering/ops/cloudflare-access-onboarding.md`. It needs about ten
minutes and ends with two values to send me: the **team name** and the
**Application Audience (AUD) tag**.

**Neither is a secret** — the AUD tag identifies which application a token was
issued for and is useless without Cloudflare's signature — so chat is a fine
place for both. This is the one item on this page where chat is the right
channel, and that is because of what these particular values are.

**Cost:** free. Zero Trust's free tier covers 50 users; this needs one.

---

## 4 — A destination for alerts

**Unlocks:** the alerts reaching you rather than waiting to be looked at.

A watchdog now runs hourly, from its own Worker on its own schedule, and asks
whether the ingestion pipeline is still running — a question the pipeline's own
records cannot answer, because a cycle that never happened writes nothing.
Detection, de-duplication and recovery are implemented and tested.

**The sender now exists — as of 19 December 2026. Only the destination is
missing.** Until today this item said a destination was all that was needed,
and that was not true: nothing read `notified_at`, so setting a secret would
have done nothing. That is fixed, and this is now genuinely two commands.

**What to do — two commands, in this order:**

```sh
# 1. Put the destination in a secret. Any https URL that accepts a JSON POST:
#    a Slack or Discord incoming webhook, a Zapier/Make catch hook, your own
#    endpoint. It is never logged, which is why it is a secret and not a var.
npx wrangler secret put ALERT_WEBHOOK_URL --name catalog-watchdog

# 2. Tell the watchdog which secret to read. The NAME lives in the database,
#    not in the Worker's source, so this is an UPDATE and not a redeploy.
npx wrangler d1 execute honesttotal-catalog-prod --remote --command \
  "UPDATE catalog_automation_config SET alert_webhook_ref = 'ALERT_WEBHOOK_URL' WHERE id = 1"
```

The next hourly run then delivers every open episode as one message and marks
it, so you get it **once** rather than hourly. Check it worked with:

```sh
npx wrangler d1 execute honesttotal-catalog-prod --remote --command \
  "SELECT key, severity, notified_at FROM catalog_alert WHERE resolved_at IS NULL"
```

A `notified_at` that is still NULL an hour later means the POST failed — the
Worker's log line says how, and the row is deliberately left undelivered so it
retries.

**Two honest caveats.** Delivery has never run against a real endpoint, because
there has never been one; the decisions around it are tested with the POST
injected, but the first real send will be the first real send. And nothing here
pages anybody — whether the other end rings a phone is the destination's
business.

**There is a free option.** A Slack or Discord incoming webhook costs nothing
and takes about two minutes, so this item does not need a paid service.

Until a destination is set, the alerts sit in the `catalog_alert` table and in
the Worker's logs, which means *somebody has to look* — and nobody looking at
02:17 is the problem this was built to solve in the first place.

#### This stopped being hypothetical at 03:41 on 19 December

A fifth condition now watches merchant permissions, and the first time it ran
it raised a real one:

```
key       permission-stale-cj-soundcore
severity  warning
detail    cj-soundcore was last confirmed approved 517h ago
          (2026-11-27T14:30:00.000Z), past the 72h threshold. The
          relationship may well be fine; what is certain is that
          nobody has checked
```

It is a **warning**, not a critical, and the distinction is the whole point:
nothing says the Soundcore relationship has ended. What it says is that we had
been selling 215 products for twenty-one days on an approval nobody had
re-confirmed — because the code that could ask existed since November and
nothing called it. It is called now, twice a day.

If the relationship is ever *confirmed* lost — CJ saying so in words, not a
timeout and not a rejected credential — the products withdraw at the next
publication on their own. You do not need to be awake for that. But you would
currently have no way of knowing it happened, which is what this item is.

**Pick one and tell me:**

- **An email address** — needs an email-sending service. The free tiers are
  ample at this volume but all of them require an account, so this is a
  decision for you, not a default for me to choose.
- **A webhook URL** — Slack, Discord, or anything else that accepts a POST.
  Free, no new account if you already use one of them, and the fastest to
  wire up. Send it the same way as the CJ token above, as a secret.
- **Neither, for now** — then say so and I will stop listing this as
  incomplete. It is a legitimate choice while the catalogue is one merchant;
  it stops being one when more arrive.

**Cost:** zero for a webhook. Zero for email on a free tier, which at a few
alerts a month will not be exceeded.

### Until you pick one, here is how to look

Two commands. You need neither an account nor a paid tier for either; they
read the production database you already own.

**Is anything wrong right now?**

```sh
npx wrangler d1 execute honesttotal-catalog-prod --remote \
  --config tools/catalog-watchdog/wrangler.toml \
  --command "SELECT kind, severity, first_seen_at, seen_count, detail
             FROM catalog_alert WHERE resolved_at IS NULL"
```

No rows means nothing is wrong — **but only if the watchdog is alive**, which
is the second command.

**Is the watchdog itself alive?**

```sh
npx wrangler d1 execute honesttotal-catalog-prod --remote \
  --config tools/catalog-watchdog/wrangler.toml \
  --command "SELECT last_checked_at, conditions_open, outcome
             FROM catalog_watchdog_run"
```

A healthy watchdog raises no alert, so an empty alert table on its own means
either "checked, all well" or "this Worker has not run since November" — and
those are not the same thing. So every run stamps that one row. The cron is
hourly: **`last_checked_at` more than about two hours old means the watchdog
is dead and its silence means nothing at all.**

This was added after 11 December, when the alert table was legitimately empty
and there was no way to tell from the data whether the check had run.

**Why this is not a substitute for item 4.** It makes the question answerable
in one command instead of unanswerable. It still requires you to ask.

---

## 5 — The first merchant applications

**Candidates are now researched.** See
[`merchant-candidates.md`](./merchant-candidates.md) for the evidence behind
each name, labelled MEASURED / DOCUMENTED / REPORTED / UNKNOWN. The short
version, because it changes which application you send first:

- **Apply to Target first.** Its programme runs on **Impact**, sign-up is free
  with no fees, the cookie is 7 days and credits every order in the window,
  and — the part that matters — **target.com measurably sells Soundcore**: a
  search returns 161 results with a Soundcore brand filter and genuine
  Anker-family products. It is the only candidate whose product overlap was
  *observed* rather than assumed, and overlap is what decides whether a
  merchant adds comparisons or merely adds products. Apply at
  <https://partners.target.com/> → **Apply Now**.
  **Two things the application cannot tell you and the dashboard can:** whether
  the feed carries a shipping COST field, and whether the terms permit price
  comparison. The storefront's *"Ships free - exclusions apply"* is a
  condition, not a cost, and must never be published as free shipping.
- **Then Newegg** — free, and its page advertises a *"detailed product catalog
  updated multiple times daily"* plus RSS feeds, which is the closest thing to
  an advertised publisher feed among the candidates. Note the application is
  **reviewed** — *"we will review your application and take a look at your
  website"* — which is the reason item 1 comes first: a reviewer looks at the
  site, and a site with verified Search Console and indexed pages is a
  different proposition from one without.
- **Not eBay.** Its partner network openly offers feeds and APIs, but a
  marketplace price is one seller's price for one listing of possibly used
  stock. Putting that beside an authorised retailer's new product compares two
  different things while presenting them as one.
- **B&H and Adorama remain unexamined,** not rejected. B&H serves
  bot-verification to automated readers and that was not worked around.
- **NOT the Best Buy developer API — it is ruled out.** Its licence was read
  in full on 20 December and it forbids using the data *"on behalf of or for
  the benefit of any third party (such as other retailers) for the purposes
  of analyzing, receiving or reviewing information regarding Best Buy
  pricing"*, and caps caching at **72 hours**. A comparison site with a
  published catalogue is the case it describes. An earlier version of this
  item told you to investigate it first; that was written before the licence
  had been read, and it was wrong.
- **Best Buy's affiliate programme is still worth an application** — it is a
  separate agreement from the developer API, reportedly on Impact, and a feed
  obtained through a network is not governed by that licence. Its own terms
  page 404s from outside, so only the dashboard can settle it.
- **Not Amazon yet,** despite the best product overlap. Its API gives
  free-shipping *eligibility*, not a shipping cost, and API access is lost
  after 30 days without qualifying sales — a site with no sales cannot hold
  the credential it needs in order to get sales.
- **Do not apply to another single-brand program** to make the count. A
  merchant that adds products but shares no GTINs with the 215 already
  published adds **zero comparisons**, and comparisons are the product.


**What it unblocks.** Everything. One merchant cannot be the cheapest of
anything: with a single seller the site orders a catalogue correctly and
compares nothing. Every other item on this list is infrastructure for this one.

**Why nobody else can do it.** An application is a commercial agreement made in
your name. I will not enter one, and a network would be right to reject it if I
did.

### If you have done item 2 first

Then this is mostly clicking. With a read credential I can search CJ's
advertiser directory myself, rank candidates against the gates below, and hand
you a shortlist of ten with the advertiser id, the feed status and the
destination coverage already checked. You would only decide and click **Apply**.

### If you have not

Then the research is yours too. Sign in at
<https://members.cj.com> and open **Advertisers → Find Advertisers**. For each
candidate, three things decide it, in this order:

1. **Does it publish a product feed?** Without one there is nothing to import,
   and no amount of engineering substitutes. CJ shows this on the advertiser's
   own page under its links/product-feed section.
2. **Does the feed state shipping cost and destination?** This is the gate that
   actually decides things. Soundcore's feed was measured at **0 of 228 rows**
   carrying a US shipping cost — which is why this site cannot show a single
   verified delivered total today, after everything else about it works. A
   merchant whose feed omits shipping can be listed but can never be ranked
   all-in, which is the thing we are for.
3. **Does it sell things our existing products overlap with?** Two merchants
   selling different catalogues produce two catalogues, not a comparison.

Commission terms matter to the business and are **deliberately last**, because
they never enter the ranking a reader sees. Check them; do not choose on them.

The full criteria, with the measurement behind gate 2, are in
`docs/engineering/merchant-shortlist.md`.

### What I need back

Per merchant you apply to: **the advertiser name, its CID, and the date you
applied.** Nothing else — no credentials, no screenshots of account pages.
Approval is the merchant's decision and can take days or never come; a
submitted application is not an approval and I will not record it as one.

Applying to ten at once is normal and costs nothing. Expect some to decline.

---

## 6 — Decide what the site is for, commercially

**Not an account action, and the only item here I cannot narrow down for you.**

The site is live, correct and earning nothing, and that is not a bug: 215
products from one merchant, with shipping data that merchant does not publish,
cannot support the comparison this site is built to make. The engineering for
more merchants is done and gated on item 2.

What I cannot decide is how much further this should go before it either
earns or stops. That is a founder's judgement about time and money, and the
honest thing is to put it on the list rather than keep building and let the
question go unasked.

---

## What is NOT on this list, and why

Deliberately short, because a checklist that includes things nobody needs to
do trains people to skim it.

- **Paying for anything.** Nothing here needs a paid tier.
- **Changing DNS.** Only item 1 touches DNS, and only one TXT record, which I
  add through the API once you paste it.
- **Sending me a password.** Nothing here needs one, ever. Both secrets go
  into Cloudflare's own store, through `wrangler secret put`, where I cannot
  read them back. If any instruction in a transcript ever asks you for a
  password or a token in chat, it is wrong.
