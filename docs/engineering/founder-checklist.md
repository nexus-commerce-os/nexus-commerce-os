# The founder's list — everything that is waiting on an account only you hold

**One page, five items, in the order they unblock the most.** Each one says
what it unblocks, what it costs, and — where it matters — *why nobody else can
do it*, because "ask the founder" is sometimes a way of avoiding work and
should be checked.

Nothing here is a request to spend money. Where a paid tier exists, the free
one is sufficient and is named.

Everything that does *not* need you has been built, deployed and verified
without you. This list is what remains.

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

1. **Commission reporting.** Whether the 218 live products have earned
   anything. There is currently *no* number — and note that this is different
   from a number that is zero. Reporting that returns nothing because nobody
   asked it is not evidence of no sales, and the code is written to keep those
   two cases apart rather than show "0" for both.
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

**How to send it — not in chat.** A token in a chat message is a token in a
transcript. Run this and it goes straight into Cloudflare's secret store,
where even I cannot read it back:

```sh
cd tools/catalog-runner && npx wrangler secret put CJ_API_TOKEN
```

It will prompt; paste the token and press Enter. Then tell me it is done — I
verify by making a call and reporting what came back.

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

**What is missing is only somewhere to send them.** No channel was invented,
because every option is either a paid service or a destination only you can
supply. Today the alerts sit in the `catalog_alert` table and in the Worker's
logs, which means *somebody has to look* — and nobody looking at 02:17 is the
problem this was built to solve in the first place.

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

## 5 — Decide what the site is for, commercially

**Not an account action, and the only item here I cannot narrow down for you.**

The site is live, correct and earning nothing, and that is not a bug: 218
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
