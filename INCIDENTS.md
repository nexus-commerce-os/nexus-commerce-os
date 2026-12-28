# Incidents

Every defect that reached, or would have reached, a real user gets an entry here — recorded whether
or not anyone outside the team noticed. A bug nobody reported is not a bug that did not happen; it
is a bug whose detection failed too.

---

## Two files, two series — read the number with its lineage

This repository ships two things from two branches that share no files: the
**website** (`release/product-catalog`, `apps/web`) and the **catalogue
pipeline** (`main`, `services/catalog` and `tools/`). Each has its own
`INCIDENTS.md` and each numbers from INC-0001, so **a bare "INC-0004" is
ambiguous**.

The numbers below are the website's. `main`'s INC-0001 to INC-0004 are
different incidents — an ingestion runner that threw before doing anything, a
migration that was never applied to production, and two deploy faults of its
own. The deploy faults on the two sides are the same class and the guards
against them are now deliberately symmetrical; the lock is literally the same
row in the same database.

Renaming either series would invalidate dozens of references in code comments,
CI step names and test titles on both sides, which is a worse outcome than one
paragraph of explanation.

## INC-0001 — The primary call-to-action button could not be clicked

| Field | Value |
| --- | --- |
| **Date found** | 2026-08-02 |
| **Severity** | High — the site's single conversion path was dead |
| **Status** | Fixed and verified in production |
| **Fix** | [`eda243c`](.) — `fix(ui): CTA glow was swallowing every click in the block` |

**1. Summary.** `.cta-final::after`, a decorative radial-gradient glow, was `position: absolute` with
`inset: 0` and no `pointer-events` rule. It therefore hit-tested above everything inside the final
call-to-action block, including the waitlist submit button.

**2. Impact.** Clicking **"Join the waitlist →"** did nothing at all. The waitlist was the only
conversion on the marketing surface, so the site's entire funnel ended in a button that silently
ignored the visitor. No error appeared, on screen or in the console.

**3. Why it stayed hidden.** Pressing <kbd>Enter</kbd> in the email field still submitted the form,
because that path never goes through the button. Anyone testing by typing and hitting Enter — the
natural way to test a single-field form — would have seen it work perfectly.

**4. Detection.** Found by accident while verifying the Cloudflare deployment: an automated click on
the button produced no network request. `document.elementFromPoint()` at the button's own centre
returned the parent `<div>`, not the button.

**5. Root cause.** Every sibling inside `.cta-final` carries `position: relative` to lift it above
the glow. That raises them *visually* but does not remove the glow from hit-testing: the pseudo-
element is positioned and paints last, so it stays on top for pointer events regardless.

**6. Fix.** Added `pointer-events: none` to `.cta-final::after`.

**7. Verification.** Rebuilt, redeployed, and re-checked against the live Worker:
`elementFromPoint` at the button centre now returns `BUTTON`; a real click produces
`POST /api/waitlist 200`, and the success state renders.

**8. Related defects checked.** Audited every full-bleed pseudo-element in the stylesheet. Three
others matched the shape; two were false positives and were left alone —
`.nav-links a.active::after` is a 2px underline *inside* its anchor, so clicks still reach the link,
and `.receipt::after` is a zig-zag edge below a card with no interactive children. `.hero::before`
already had `pointer-events: none`, which is what made the omission on `.cta-final` an oversight
rather than a pattern.

**9. Prevention.** The reusable lesson: **a decorative overlay must always declare
`pointer-events: none`.** Lifting siblings with `position: relative` is not a substitute — it fixes
appearance and leaves interaction broken. Worth a lint rule if this recurs; one occurrence does not
yet justify one.

**10. Process note.** This shipped through a UI polish pass that included an accessibility and
interaction review. Those reviews read computed styles and the accessibility tree, neither of which
reveals a hit-testing problem. **Verifying that a control is reachable requires actually clicking
it** — nothing cheaper substitutes.

---

## INC-0002 — The CTA's secondary button was invisible in dark mode

| Field | Value |
| --- | --- |
| **Date found** | 2026-08-05 |
| **Severity** | Medium — one of two calls to action was unreadable for dark-theme visitors |
| **Status** | Fixed; verified by measurement in both themes |
| **Fix** | `fix(ui): ghost button follows the CTA band's own text token` (this commit) |

**1. Summary.** `.cta-final .btn-ghost` set `color: #e9efea`, a hardcoded near-white. The band it
sits in is `background: var(--ink); color: var(--paper)`, which **inverts with the theme**. In dark
mode `--ink` is `#e9efea` — so the button's text became exactly its own background colour.

**2. Impact.** In dark mode the secondary button ("Read the method", "Back to home", "Read how we
rank") rendered as text at **1.00:1** — invisible. Only its border hinted that anything was there,
and that border was `rgba(255,255,255,0.28)`: white on a near-white band, so almost invisible too.
It affected every page carrying the final CTA band.

**3. Why it stayed hidden.** It was introduced *as a fix for the same bug on the other theme*. The
original defect was the ghost button being near-black on the always-dark band in light mode; the
repair replaced one theme-dependent token with a constant, which by construction can only be right
in one theme. The verification that accepted it only looked at light mode.

**4. Detection.** A contrast sweep across both themes during the `/verified-savings` build returned
`btn-ghost 1:1` in dark. That reading was initially assumed to be a probe artefact — two earlier
readings in the same sweep genuinely were — so it was checked directly: the computed colour and the
band's computed background were both `rgb(233,239,234)`.

**5. Root cause.** A hardcoded colour used to solve a problem whose cause was theme inversion. The
band advertises its own correct foreground in `color: var(--paper)`; the fix ignored that and
substituted a literal.

**6. Fix.** `color: var(--paper)`, with the border as `color-mix(in oklab, var(--paper) 28%,
transparent)`. The button now derives from the same token as the band's own text, so it inverts with
it automatically.

**7. Verification.** Measured with real sRGB compositing in both themes across 87 text elements on
the page: dark mode has **no element below AAA**; the ghost button specifically moved from 1.00:1 to
passing. Light mode is unchanged.

**8. Related defects checked.** Audited every hardcoded light colour scoped to a themed surface.
`.demo-panel` and its children (`.dp-sub`, `.ex-*`) are also hardcoded, but correctly so: that panel
sets a **fixed gradient** background that does not invert, so fixed foregrounds are right there. The
distinction is whether the surface's own background is theme-dependent — `.cta-final` was the only
place where it is and the foreground was not.

**9. Prevention.** The reusable lesson: **when a surface derives its background from a theme token,
everything drawn on it must derive from a theme token too.** A literal colour on an inverting
surface is a bug in whichever theme was not being looked at.

**10. Process note.** Both this defect and INC-0001 were introduced or missed by a review that
checked one state and generalised. The cheap corrective is not more review but **wider sampling**:
this sweep only found it because it ran the same measurement over both themes rather than the one
that happened to be on screen.

---

## INC-0003 — Every product card on the live catalogue showed no price at all

| Field | Value |
| --- | --- |
| **Date found** | 2026-12-11 |
| **Severity** | High — the listing, the search results and the category pages published no price for any product, on a site whose entire claim is about published prices |
| **Status** | Fixed and VERIFIED ON PRODUCTION, 2026-12-11. First verified on Worker version `56c45237`; re-verified on `80c07642-2455-41e1-b80c-8cfefe41ff74`, which serves it now (see INC-0004 for why there were two) |
| **Fix** | `fix(web): a card shows the price the merchant published` (this commit) |

**1. Summary.** Every card's price block on production (Worker `a154852a`) contained only
`<span class="ht-unknown">Shipping not stated</span>` and no figure. `renderCards()` rendered
`money(item.fromPrice)`, and `fromPrice` is the cheapest **verified delivered** cost — null for
every product in the live catalogue, because no authorised feed states shipping yet. `money(null)`
returns the shipping sentence, so a missing delivered total rendered as a complete price block. The
list query selected no other price, so there was no published figure in scope to show.

**2. Impact.** 48 cards on `/products` and 14 on `/products/category/accessories`, measured
11 Dec 2026 — identical markup on both, which is also how it was established that the category-pages
change (#160) did not introduce it. Every listing surface that uses `renderCards` was affected: the
listing, the filtered and searched views, the category pages and the "More in this category" block
on product pages. The same product's own page stated the price correctly ("Soundcore lists it at USD
109.99, and has not stated shipping, so no delivered total is shown"), and the listing's own lede
promised "Every price here is one a merchant has published, with the delivered cost stated or
honestly marked unknown". The listing kept neither half of that sentence: not the price, and not an
honest statement of what was unknown about it, because nothing had been asked about shipping on a
card that had no price to deliver.

**3. Why it stayed hidden.** The renderer looked right. It called the shared `money()` helper, the
same one the product page uses, and the page it was copied from works — because on the detail page
`money()` is handed `offer.itemPrice`, which is never null. The defect is only visible where the
argument can be null, and there the helper answers a question the caller never asked: the null
branch of a *money formatter* explains the state of *shipping*. Reviewing the call site shows
`money(a price)`; the sentence it can print is three functions away.

**4. Detection.** Not by a test, and not by a gate: by reading the live HTML of two pages and
noticing that a price block with no number in it had been accepted as a price block. 116 tests
covered this listing — titles, canonicals, `robots`, pagination, structured data, affiliate
attributes, the category gate — and not one asserted that a card carries a price.

**5. Root cause.** A field named `fromPrice` that does not mean "the price", a nullable `Money`
whose null carries no reason, and a formatter that supplies one anyway. Together they made "no
merchant stated shipping" and "no price is published" render identically, and the listing query had
been written against the one of those two that is always null.

**6. Fix.** Three parts, all of them about saying which number is which.
`PublicCatalogue.list()` now also reads `fromItemPrice`, the lowest item price among the active
offers of approved merchants — one extra query for the whole page, chunked at 50 bind parameters
because D1 refuses more than 100 and a listing may ask for 100 rows. It is read live from the offers
rather than denormalised into `catalog_published_product`, so a card cannot quote a price the
product page it links to contradicts; `bySlug` derives the same figure from the offers it has already
loaded. `cardPrice()` in the Worker then renders three distinct states: a verified delivered total,
labelled as one; otherwise the published item price, labelled "item price" (or "lowest item price"
where a product has several offers) **with** "Shipping not stated" kept beside it; otherwise "No
price published" and no figure. Mixed currencies yield null rather than a converted number — this
system holds no authorised exchange rate.

**7. Verification.** `apps/web`: 118 tests pass, 116 before. The two added tests assert the price
and the unknown-shipping note *together*, on the listing and on a category page, and that the card's
figure equals the detail page's; both fail on the parent commit (confirmed by stashing only the two
source changes). `services/catalog`: 336 pass, 45 skipped, unchanged. Lint and both typechecks
clean. The rendered block is now
`<div class="ht-price">USD&nbsp;109.99<span class="ht-pricenote">item price</span><span class="ht-unknown">Shipping not stated</span></div>`.

Then measured on production after the deploy, by fetching the two pages that were measured broken:
on `/products` all **48** cards and on `/products/category/accessories` all **14** now carry a
published price, all 62 still carry "Shipping not stated", all 62 are labelled "item price", and
**none** claims a delivered total, says "No price published", or contains the word "free". The
first card's figure (`USD&nbsp;109.99`) equals its own product page's item price and the sentence in
that page's meta description, which is the drift this fix is shaped to make impossible. `/`,
`/how-we-rank`, `/products`, the category page and `/sitemap.xml` all answer 200.

A note on the deploy itself, because it reported a failure and still succeeded: `wrangler deploy`
uploaded and deployed the version to 100%, then failed reconciling the custom-domain trigger with
"fetch failed" and exited 1. The same session saw several Cloudflare API timeouts from this network.
No trigger needed changing — `wrangler.toml` was untouched — and routing was confirmed intact
afterwards. An exit code from that step is not evidence about what is serving; `wrangler deployments
status` and the live HTML are.

**8. Related defects checked.** `/api/catalog/products` served the same gap — its items carried only
`fromPrice` — and now carries `fromItemPrice` from the same read. The product page was never
affected: it reads offers directly. The sitemaps carry no prices. The exported Next.js catalogue has
no price markup at all (no `ht-price` under `apps/web/src`); its records are specification-only, so
there is nothing there to correct. **One related defect is NOT fixed here and is open:** `sort=cheapest`
orders by `from_price_minor`, the delivered total, which is null for the entire live catalogue — so
"cheapest" now visibly fails to order the prices the cards show. Ordering it by item price instead
would be ranking by a figure that is not a delivered cost, which is a question for `/how-we-rank`
and for the owner, not a change to slip into a rendering fix.

**9. Prevention.** Two reusable rules. **A nullable value's null branch belongs to the field, not to
the formatter** — if null needs explaining, the field must carry its reason, or every caller
inherits an explanation that happens to be true at exactly one call site. And **where a page makes a
promise in its own copy, a test should assert the page keeps it**: the lede on this listing stated
the contract that was being broken directly above the markup breaking it, for weeks, in public.

**10. Process note.** This was found by reading rendered output from production rather than by
anything in the pipeline, which is the second time in this file that a defect survived review and
was caught by direct measurement. The gap is not more review of the diff: it is that no gate ever
looks at a card. The two tests added here are the first assertions in the suite about what a price
block contains.

---

## INC-0004 — A production deploy reverted two merged commits

| Field | Value |
| --- | --- |
| **Date found** | 2026-12-11 |
| **Severity** | Medium — the catalogue API served a weaker Content-Security-Policy than the one merged for it, for 23 minutes |
| **Status** | Fixed and verified; production now serves Worker version `80c07642-2455-41e1-b80c-8cfefe41ff74` |
| **Fix** | Rebase onto the branch head and redeploy (no code change); this commit records it |

**1. Summary.** `PUBLISH_CATALOG=1 pnpm run deploy:cf` was run from commit `06e23a2`, which had been
the head of `release/product-catalog` when it was pushed at 07:09 UTC but was **three commits
behind** by the time the deploy ran at 15:16 UTC. The deploy published that older tree, so #167 and
#169 — both merged, both already live — came off production.

**2. Impact.** For **23 minutes** (15:16:28 UTC to 15:39:10 UTC) `/api/catalog/*` answered with the
*document* policy, `default-src 'self'` plus a script nonce, instead of the `default-src 'none'`
that #167 merged for it. That is a weaker policy than intended on endpoints that serve only JSON; it
is the state the API had been in for months before #167, so the regression returned a known-weak
header rather than opening something new. #169 was also reverted and is comment-only, with no
user-visible effect. The catalogue pages kept their own security headers (#165, which the deployed
commit contained), and INC-0003's card-price fix was in the deployed commit and so was unaffected.

**3. Why it stayed hidden.** Nothing in the deploy path looks at the remote branch. `release-gate
--enforce` and `verify-deploy-provenance` check that the commit is clean, pushed, and green — all
three were true of a stale commit. **"Pushed and green" is not "current"**, and no gate in this
repository asserts the difference. There is also no record of which commit a Worker version was
built from: versions carry no tag and no message, so nothing after the fact can say what went live.

**4. Detection.** By accident, and late. An unrelated documentation commit failed to push as a
non-fast-forward, which was the first sign that the branch had moved. The revert was then confirmed
by measurement rather than inference: `curl -D - https://honesttotal.com/api/catalog/summary`
returned the document CSP.

**5. Root cause.** State asserted instead of measured, twice in the same sequence. The deploy used a
branch head fetched eight hours earlier. And the message announcing that deploy stated that
production "still serves Worker a154852a with the priceless cards" — on the strength of a report
from earlier that day, with no request made to the site to check. Both halves are the same mistake,
and the second one is why the first was not caught before the deploy rather than after it.

**6. Fix.** No code changed. The branch was rebased onto its real head (`3204b92`), which carries
both reverted commits and INC-0003's fix together; `ci-gate` went green on `12025b7`; the deploy was
re-run after confirming in the same minute that local `HEAD`, `origin/release/product-catalog` and
the green CI run all named that commit. That run also completed its custom-domain triggers cleanly,
which the previous one had not.

**7. Verification.** Measured on production after the redeploy: `/api/catalog/summary` returns
exactly `default-src 'none'; frame-ancestors 'none'; base-uri 'none'`; `/products` shows 48 of 48
cards priced and 48 of 48 still marked "Shipping not stated"; the accessories category page 14 of
14 on both counts; `/`, `/how-we-rank`, `/products`, the category page, `/sitemap.xml` and
`/api/catalog/products` all answer 200. `wrangler deployments status` reports `80c07642` at 100%.

**8. Related defects checked.** Whether the version before this sequence (`61d7bcde`, deployed
10:51 UTC) already carried INC-0003's fix **cannot be established** — `wrangler versions view`
reports no tag, message or source for it, so what any past version contained is unrecoverable. That
uncertainty is a finding in its own right and is the reason item 9 asks for a tag. `deploy-web.yml`
exists and would have made this impossible, because a workflow deploys what the branch says; it is
`workflow_dispatch`-only and, checked today, **has never been run even once**. Every deploy of this
site is still a laptop run.

**9. Prevention — BUILT, 12 December 2026.** Both guards now exist, plus a third the
incident did not ask for.

- **`verify-deploy-provenance.mjs` fetches `origin/release/product-catalog` and refuses unless
  `HEAD` IS its tip.** `--contains` was the hole: it is true for an ancestor. The new check reports
  how many commits behind, names this incident, and **fails closed** — a fetch that does not run is
  a refusal, because a stale answer being trusted is the whole fault being prevented. Six tests
  drive the decision directly, including the three-commits-behind case by name.
- **Every version is deployed with `--tag <full sha>` and a message**, by `scripts/deploy-cf.mjs`,
  which `deploy:cf` now ends with. So "which commit is live?" is answerable from Cloudflare rather
  than from memory — the thing item 8 found to be unrecoverable for `61d7bcde`.
- **The version that ends up live is read back from Cloudflare and its tag compared with the commit
  we meant to ship**, because a nonzero wrangler exit is not evidence the upload failed and a zero
  exit is not evidence it is serving. The deployment is recorded in `catalog_deployment` with the
  full sha, the version, the rollback target and the time, written once before activation and again
  after, so a deploy that dies halfway leaves evidence instead of silence.
- **A lock row in production D1 serialises deploys** — one atomic upsert, twenty-minute lease,
  release only by the holder. A laptop, a CI runner and a parallel agent cannot see each other; the
  database is the one place they can. Five tests, including the race itself.

Nothing here rolls anything back: a newer valid release is somebody else's deliberate act.

**The original note, kept because the reasoning is the point.** Two guards, neither of which exists
and both of which are small. **`deploy:cf`
should refuse to run when `HEAD` is not the remote branch head** — a `git fetch` and a comparison,
in the same script that already refuses a dirty tree; the check it is missing is the one that would
have stopped this exact run. And **each version should be deployed with a tag naming its commit**, so
"what is live?" is answerable from Cloudflare rather than from memory. The reusable rule behind
both: **a gate that checks a commit's properties is not a gate that checks it is the right commit.**

**10. Process note.** INC-0003 was found by measuring production and INC-0004 was caused by not
measuring it. The cheap corrective is the same in both directions: before stating or changing what
production serves, make a request to it, and fetch the branch. Twenty-three minutes of a weaker
header is a small cost for a lesson this specific, but it was paid in public.

## INC-0005 — The disclosure page denied the affiliate partnership every product page declared

**1. When.** The relationship was approved on 27 November 2026 and tracking links went live on
10 December. `/disclosure` went on denying both until 19 December 2026, 01:10 UTC — nine days with
the contradiction fully live, and twenty-two in which the page understated the relationship.

**2. Impact.** Customer-facing and compliance-facing at once. Every one of 213 product pages said
"may earn Honest Total a commission" before the click, which is the obligation met. The page whose
entire job is to declare that relationship said the opposite:

> As of November 2026, HonestTotal has **no active affiliate partnership** and **no live data
> source**. No link on this site currently earns us anything.

A shopper comparing the two had no way to tell which was true. A reviewer reading only the
disclosure page would have been told, by us, that we earn nothing from links that do.

**3. What broke.** Nothing broke. Every line of it was true when written, and no code changed to
make it false — the world changed around it. That is the failure mode: static copy stating a fact
about a live system, with nothing tying the two together.

**4. Why it was not caught.** Because it understated. Every guard this project has — the catalogue
verifier, the source scans, the fabrication rules, the review habit of asking "can we prove this?" —
points at claims that are too strong. A claim that is too weak passes all of them, and reads as
modesty. Three successive sessions read the live site and none of us saw it: we were checking the
numbers we had just changed, and a stale sentence about commercial status is not a number.

**5. How it was found.** By reading `/how-we-rank` after the 19 December deploy, to confirm the new
sort names rendered, and noticing a "Pre-launch" banner above them. That banner led to a search for
the same claim elsewhere, which found it in six more places — and the disclosure page among them.
The deploy verification found a defect the deploy did not cause.

**6. The fix.** §01 now names the network, the advertiser and the date, as that section had promised
it would. Six other pages corrected in the same change: the homepage, `/about`, `/commission-blind`,
`/verified-savings`, `/how-we-rank` and the social description.

**7. The part that is not a copy fix.** `/verified-savings` said nobody has bought anything through
this site. We do not know that — commission reporting is not connected. The figure it explains is
still `$0.00` and still true, because a saving counts only once **confirmed** and confirmation needs
reporting that does not run. So the counter stays, and now says what it is: a statement about our
own confirmation step, not a claim about shoppers. **Unavailable and zero are different facts**, and
that distinction cuts in the flattering direction here as well as the unflattering one.

**8. What catches it now.** Honestly, nothing automatic, and it would be easy to pretend otherwise.
The file-level rule in `disclosure/page.tsx` now separates "relationships we have" from "obligations
we accept" and says the next partnership goes in §01 **before** its products reach the catalogue.
The reusable question, which no test can ask: **when the commercial status of this business changes,
which sentences on the site were true only yesterday?** It belongs in the merchant-onboarding
checklist, not in CI.

**9. What a test could catch.** One narrow thing, and it is worth building when the second merchant
lands: if `catalog_merchant` holds a row with `relationship = 'approved'`, the disclosure page must
not contain the words "no active affiliate partnership". That is a fact in the database compared
against a string in a page — crude, but it is exactly the comparison nobody made for nine days.

**10. Process note.** Two incidents this week came from the same root and are worth reading
together. INC-0005 on the other lineage: a fix merged onto a branch that does not run it. This one:
copy that nothing re-reads once it is written. In both, every gate was green and every test passed,
because nothing in either case was a defect in code — it was code and the world disagreeing, with no
mechanism that compares them. **The things that stay wrong longest are the things nothing is
responsible for checking.**

## INC-0006 — The guard written for INC-0005 was too literal to catch INC-0005 again

**1. What happened.** INC-0005 corrected seven surfaces that denied the Soundcore partnership, and
added `test/commercial-claims.test.mjs` so it could not recur. Nine days later, on 19 December, the
live HTML still carried the same denial in nineteen page footers, in `/about`'s description,
`og:title` and `twitter:title`, in the site-wide description and `og:description`, in a `/terms`
clause, and in a `/commission-blind` card sitting directly beneath a banner that INC-0005 had
corrected.

**2. Impact.** Nine days during which a visitor arriving from a search result or a shared link was
told the site was pre-launch with nothing live, while 215 real products were published and every
outbound link carried CJ tracking. The same understatement as INC-0005, in the surfaces a visitor
sees *before* arriving.

**3. Detection.** By fetching the live pages and grepping the rendered HTML — the last verification
step of a routine production sweep, long after the suite was green. Not by a test, not by review,
and not by the guard built for exactly this.

**4. Root cause.** The guard forbade the string `'Pre-launch.'`, with the trailing period, because
that is how the banners had written it. Every other occurrence read `· pre-launch` or `pre-launch —
in writing`. A substring match on a punctuated phrase matched none of them. The guard was not
broken; it was *narrow*, and narrow in the precise shape of the examples that prompted it.

**5. Why the first fix stopped where it did.** It followed the banners, because the banners were
what was reported. Footers were not read, metadata was not read, and the body of
`/commission-blind` was not read even though its own banner was being edited in the same change. A
page can contradict itself between the fold and the body, and reading only the part being changed
cannot find that.

**6. The fix.** The rule now forbids the phrase `pre-launch` itself, plus `nothing live`, `nothing
connected yet` and `before the product exists`. Three sanctioned uses are named individually —
"pre-launch theatre" twice, where the subject is the practice and not this site, and "pre-launch
text" in the disclosure page's account of its own history. The matcher gained an `allow` list that
is stripped from the text before checking, so a forbidden phrase occurring only inside a sanctioned
one does not register.

**7. What replaced the copy.** Claims true on 19 December, not softer versions of the old ones. The
guides quote no prices, so the false third clause was deleted rather than reworded. `/about` says
"one merchant live". The `/commission-blind` card lists what is genuinely still absent — commission
data, a demonstrable neutrality test, an external audit — and carries a comment recording what it
used to say.

**8. Verification.** 153 tests, 0 fail. The guard was then proven by reintroducing `· pre-launch`
into `/about`'s footer: one failure, naming the file and the phrase. Restored, green again.

**9. The lesson, stated without comfort.** INC-0005 concluded that every guard in this project
pointed at claims that were too strong and none at claims that were too weak. That was correct, and
the guard built from it inherited the same flaw one level down: it pointed at the *instances* that
had been found rather than the *class* they belonged to. A test written from a bug report tends to
encode the report. Finding a principle and applying it in one place is not applying it — the same
sentence appears in INC-0008 on the other lineage, written the same night about the deployment
ledger, for the same reason.

**10. Honest limits.** The rule still works on a list of phrases. A future denial worded in words
nobody has written yet will pass it, exactly as these did. Nothing checks rendered HTML against the
database state — the only reason this was caught is that a person fetched the pages and read them,
and that step is not automated and is not scheduled. The narrower hole is closed; the shape of the
hole is not.

---

## INC-0007 — one unlucky packet refused a deploy, and the fix for it lived on the other branch

**Date:** 20 December 2026, 01:16–01:20 UTC
**Severity:** deployment tooling; no production outage
**Status:** fixed, with a test on this side of the repository

### 1. What happened

A website deploy of `3ceb47e2` was **refused** before it began:

```
deploy-cf: refusing — the deployment lock is unreachable. D1 unreachable: {
  "error": { "text": "fetch failed" }
}
```

A retry minutes later succeeded — `ACTIVATED 371cd778 from 3ceb47e2` — and
then could not release its lock, for the same reason.

So the same link failed twice inside four minutes, on opposite sides of one
deploy.

### 2. The defect

`d1()` in `scripts/deploy-cf.mjs` made **one** attempt per statement and
threw. Every D1 call in a deploy — taking the lock, writing the ledger,
releasing the lock — therefore depended on one packet arriving.

The refusal itself was **correct behaviour**: a deploy that cannot take its
lock must not proceed, and nothing was uploaded. The defect is not that it
refused. It is that *a working database looked like a broken one*, and the
operator's only option was to run the deploy again and hope.

### 3. Why this is the recurring shape, not a new bug

The pipeline lineage recorded this as its **INC-0010** the same morning and
fixed it there. This file is the website lineage, and the fix was not here.

| incident | the fix | where it did not land |
|---|---|---|
| pipeline INC-0008 | `unknown` as a third outcome | the SQL validator |
| pipeline INC-0009 | `unknown` in the validator | — (caught by a test) |
| pipeline INC-0010 | retry `d1()`, never abort after activation | **this lineage** |

**The repeating defect is not any one of those bugs. It is that a fix lands in
one lineage and not the other.** The two branches share no files, so nothing
compares them, and no test can reach across them either — a test on this
branch cannot read a file that only exists on `main`.

That is a real limit, and it is why this entry exists rather than a shared
guard: **each side has to assert its own copy, and the only thing that makes
the second side happen is somebody remembering.** Today it was remembered
because the founder's deploy failed in front of him.

### 4. How it was noticed

The refusal was visible in the deploy output. What was *not* automatic was
connecting it to a fix made ninety minutes earlier on another branch.

### 5. Why every gate let it through

No gate watches deploy tooling for reliability; the gates watch it for
**safety**, and on safety it behaved perfectly — it failed closed, uploaded
nothing, and said why. A tool can be completely safe and still unusable.

### 6. The fix

`d1()` takes `attempts = 3` with 5s/10s backoff, mirroring the pipeline's.
The exhausted message now says `D1 unreachable after 3 attempts`, because an
operator needs to know whether that was one unlucky packet or a database that
is genuinely down.

Retrying does not soften a real failure: a deploy that still cannot take its
lock still refuses.

### 7. What now catches it

`test/deploy-safety.test.mjs` asserts that `d1()` takes an `attempts`
parameter and that the exhausted message reports the count. Verified by
removing the parameter: the test fails naming both the lock and the ledger.

### 8. Still open

Nothing compares the two lineages' deploy scripts, and nothing can, while
they live on branches that share no files. Each of the last three incidents
has been a variation on that. The entry is kept open deliberately: the
honest state is that this repository has two deploy paths maintained by hand
in parallel, and the only mechanism keeping them in step is attention.

## INC-0008 — the safety check refused the word its own database had agreed on

**1. What happened.** A deploy of `83aa6e4f` on 20 December 2026, carrying the
category-hub links, died with:

```
deploy-cf: lock released
Error: refusing unsafe outcome value: "unknown"
    at checked (scripts/lib/deploy-ledger.mjs:50:11)
    at recordDeploymentSql (scripts/lib/deploy-ledger.mjs:136:9)
```

**2. What shipped.** Nothing. `wrangler versions list` showed the newest
version still `371cd778` tagged `3ceb47e2`, created 01:19:54Z — the previous
deploy. No version was created for `83aa6e4f`, and production served the
commit it had been serving.

**3. The defect.** `PATTERNS.outcome` accepted `started|activated|failed`.
Three words were enough while a deploy could only be starting, live or
broken — and it cannot be only those three. `deploy-cf.mjs` asks Cloudflare
which commit the live version was built from, and that question has a fourth
answer: *the read failed, so nothing was learned.* The script writes `unknown`
for it and carries a comment explaining why `unknown` is neither `activated`
nor `failed`. The production D1 CHECK on `catalog_deployment` has accepted
`started|activated|failed|unknown` since migration 0012.

**This validator was the only place that had not been told.** A tag read
failed mid-run, the script produced the word its own schema, its own database
and its own comment had agreed on, and the ledger refused it.

**4. Why it stopped the deploy.** Nothing shipped, which is the right outcome
for the wrong reason. The run did not stop because anything was unsafe. It
stopped because two halves of this repository disagreed about a word, and the
disagreement surfaced as a thrown error rather than a decision.

**5. The family.** This is INC-0007 again — a lesson learned on the pipeline
lineage and never carried to the web lineage, because the branches share no
files. The pipeline lineage extended this vocabulary in its own INC-0008; the
database was migrated for both; only this validator was left behind.

| Incident | The word that was missing | Where it was missing |
|---|---|---|
| pipeline INC-0008 | `unknown` | the pipeline's deploy script |
| pipeline INC-0009 | a terminal row at all | the pipeline's abort path |
| pipeline INC-0010 | any word, D1 unreachable | the pipeline's ledger write |
| web INC-0007 | the D1 retry itself | this lineage's deploy script |
| **web INC-0008** | **`unknown`** | **this lineage's validator** |

**6. The fix.** `unknown` added to the accepted set.

**7. The test.** Not "unknown is allowed" — that assertion would pass a
validator that accepted every string. It reads the `provenance` branch of
`deploy-cf.mjs`, collects the outcomes the script can literally emit, and
asserts the ledger accepts each one; a second test asserts the ledger still
refuses `activate`, `ACTIVATED`, `unknown ` and `''`, because widening a
vocabulary is not the same as removing a guard. Reverting the one-word change
fails the first test with the message naming this incident.

**8. Still open.** The test compares the script to the validator *on this
branch*. It cannot compare either to the pipeline lineage's copies, for the
same reason INC-0007 left that gap open: a test here cannot read a file that
exists only on `main`. A third vocabulary change would drift again, and
nothing but a human reading both branches would notice.

**9. Not fixed here.** Why the tag read failed. The script already retries D1;
the Cloudflare tag read is a separate call with no retry, and it is the
proximate trigger of this run's `unknown`. Left open deliberately — `unknown`
is a legitimate answer that must be recordable, and making the read more
reliable does not remove the need to record it.

---

## INC-0009 — three public pages stated figures the live site contradicted

| Field | Value |
| --- | --- |
| **Date found** | 2026-12-20 |
| **Severity** | Medium — no outage; the site published four false statements about itself for days |
| **Status** | Fixed, deployed and verified in production (`c0a04f90`) |
| **Fix** | #232, #234, #235 |

**1. Summary.** Four public claims drifted into falsehood because the product
moved and the prose did not. None was a bug in the usual sense — each sentence
was true when it was written, every test passed, and nothing failed. A visitor
could check all four without leaving the site.

- `/faq` and `/how-we-rank` said the catalogue held **215 products**. It held
  212, and had since generation 40 replaced 39.
- `/products` printed **`brands 1`** directly above a grid of Anker, soundcore,
  eufy and Nebula cards.
- `/for-developers` said **"No price is served today."** while 212 products
  each served a price.
- `/how-we-rank` demonstrated ranking by verified delivered total — a
  capability no live product has, since all 212 are the "unknown shipping" row.

**2. Impact.** No user action failed. The damage is to the one thing this site
sells: a visitor who checks a number and finds it wrong has no way to tell a
stale sentence from a dishonest one, and the site's entire argument is that it
does not state what it cannot defend.

**3. Root cause.** Three different mechanisms, one shape — *a fact written
down in a place that does not watch the fact.*

- **The counts** were literals in JSX. The catalogue publishes a new count
  every import; nothing connected the two. The home page carried a hardcoded
  215 in copy and a live panel reading 212 on the same screen.
- **`brands 1`** was a true number with a wrong name.
  `catalog_published_product.brand` holds the affiliate **advertiser**, not the
  manufacturer — "Soundcore" on all 251 offers. The hero panel was labelled
  "merchant" when it was built, because the mismatch was obvious while writing
  it; the stats strip, written earlier, was never revisited.
- **"No price is served"** was one clause of a pre-launch truth rule whose
  other clauses — no agent, no endpoint — are still true. The false clause
  sheltered behind the true ones.

**4. Why no test caught it.** `launch-state-claims` already banned five
pre-launch phrasings. It is a list of strings somebody thought to write down,
so it catches yesterday's wording and nothing else. No test compared rendered
prose against database state, and none does now.

**5. Detection.** A person fetched the live pages and read them. Not an alert,
not CI, not a monitor — the same detection path as INC-0007, which is the part
of this entry worth remembering.

**6. Fix.**

- A static page may no longer state the catalogue size **at all**. Removing
  the number beats updating it: the count belongs where it is read. A test
  fails any page whose prose contains one.
- Every surface rendering `summary.brands` must label it "merchant". The field
  keeps its column's name, with a comment at the query saying what it counts.
- `/for-developers` now separates the promise not yet kept (the agent API)
  from the statement about the live site (prices are served, verified, and
  stamped with the time they were read).
- The worked example stays — a page explaining a rule must show the rule — but
  ends with "Today, every product is Merchant C", set as its brightest line,
  because a demonstration that outshines its own caveat misleads anyway.

**7. Mutation controls.** Each guard was proved to fail on the defect and
nothing else: restoring `215 products`, restoring `brands`, and restoring
"No price is served today." each failed exactly one test.

**8. Verified in production.** `/products` reads `products 212 · categories 25
· merchant 1`; no page contains `215 products`; `/for-developers` no longer
denies serving prices; `/how-we-rank` states the Merchant C caveat.

**9. What this did not fix.** The ban list is still a ban list. Nothing
compares what a page says about the catalogue with what the catalogue holds.
Three of the four fixes work by **deleting the claim**, which is durable
precisely because it removes the thing that can go stale — but the fourth
(`merchant`) is a label that could be mislabelled again by anyone adding a
surface, and only a test stands between it and a repeat.

**10. Honest limits.** The real lesson is not about any of these four
sentences. It is that this codebase has repeatedly shipped prose that outlived
its facts, and the only detector that has ever worked is a person reading the
live site. That step is still not automated and still not scheduled.

---

## INC-0010 — a product's own page sent visitors to a listing that denied it existed

| Field | Value |
| --- | --- |
| **Date found** | 2026-12-27 |
| **Severity** | Medium — no outage; the site contradicted itself in public, and the correction layer it was built around was half-applied |
| **Status** | Fixed on this branch, tests and mutation controls green. **NOT yet deployed**: live production still contradicts itself as this is written |
| **Fix** | this commit |

**1. Summary.** `catalog_classification_override` exists because the merchant's
own category field is wrong often enough to matter. The classifier writes a
decision per product per cycle — 254 category decisions on production — and the
PRODUCT DETAIL page has always applied them. Every LISTING read `category_slug`
straight off the published row. The two surfaces disagreed where a visitor
could see it:

- `/products/soundcore-work-adjustable-wearable-bracelet-…-194644364342`
  showed the breadcrumb `Products › Accessories` and offered exactly one
  category link, `/products/category/accessories`.
- `/products/category/accessories` did not contain the bracelet.
- `/products/category/home-theater-projectors` did — a wearable bracelet
  listed among five projectors costing up to USD 4999.

**2. Impact.** Clicking the breadcrumb on a product's own page led to a listing
that did not hold it. Four products were affected out of 217; three of them
were listed nowhere at all, because their feed category was empty while the
correction said `accessories`. The hub's own counts were computed from the feed
value too, so the numbers were self-consistent and still wrong.

**3. Root cause.** The correction was applied **per renderer** rather than
where rows are read. `read.ts` returned the raw `category_slug`; the detail
route separately called `classifications('category', …)` and substituted. Any
surface that did not know to make that second call silently published the
uncorrected value — and five of them did not: the listing filter, the listing
cards, the category hub, the uncategorised count and the stats strip.

**4. Why no test caught it.** Every test fixture published products whose feed
category was already right, so the corrected and uncorrected answers were the
same string and no assertion could tell them apart. The one test that did
exercise an override — `category_accessory_misfiled` in
`classification.test.mjs` — asserted that the DECISION was stored, which it
was. Nothing asserted that a listing obeyed it.

**5. Detection.** A tablet-width screenshot of
`/products/category/home-theater-projectors` taken for an unrelated responsive
audit. The bracelet was visible among the projectors. The database was then
queried to confirm the override existed and said `accessories`, and both
category listings were fetched to confirm which one held the product.

**6. Fix.** One expression, used by every query that reads a category:

- `CATEGORY_OVERRIDE_JOIN` / `EFFECTIVE_CATEGORY` in `read.ts`, applied to the
  listing filter, the listing rows, `bySlug`, `categories()`, `uncategorised()`
  and `stats()`.
- `LIST_COLUMNS` now returns the corrected value **under the name
  `category_slug`**, so a caller that already read that column gets the
  corrected one without knowing this exists. Asking each renderer to remember
  is what failed.
- Three states, kept distinct: no override row → the feed's value stands
  (a product imported before the classifier has run is not uncategorised);
  an override with a value → that value; an override with NULL → publish
  nothing, never fall back. A REJECTED decision is skipped, so the feed's
  value stands again — a reviewer rejecting a correction is saying the
  original was right.

**7. Mutation controls.** Replacing `EFFECTIVE_CATEGORY` with the bare column —
the exact defect — fails three of the five new tests: the corrected listing,
the unresolved-is-not-a-fallback rule, and the hub/listing agreement. The hub
test was first written with `entry.count ?? entry.n ?? listed.total`, which
would have passed on a wrong property name; it was tightened to assert the
count is a number before comparing it.

**8. Verified.** 460 service tests and 252 web tests pass, prettier clean from
the repo root, worker typecheck clean. Measured against production before the
change: 217 live products, every one carrying a category override row, 4 whose
effective category differs from the feed, and uncategorised falling 61 → 58.
The four are a webcam tripod, replacement earpads, a travel case and the
bracelet — every one an accessory, each with reason code
`category_accessory_misfiled`.

**9. What this did not fix.** The brand override is still applied per renderer
in `catalog.ts`, the same shape as this defect; it is not known to be wrong
anywhere, which is exactly what was true of the category one yesterday. The
content audit added for INC-0009 compares numeric claims between pages and the
catalogue; it does not compare MEMBERSHIP, so it could not have caught this and
still cannot.

**10. Honest limits.** This was found by looking at a screenshot, not by any
check this project runs. The audit that exists would have reported a clean run
on the day the bracelet sat among the projectors.

---

## INC-0011 — the fix for INC-0010 split one category into three chips

**Date:** shipped 26 December 2026 ~21:40 UTC, found 27 December ~01:30 UTC
**Severity:** cosmetic but misleading; no wrong product shown, no count invented
**Status:** fixed, with the test that should have caught it

### 1. What happened

Hours after the INC-0010 correction went live, `/products` rendered three
consecutive chips:

```
Accessories (3)   Accessories (14)   Accessories (1)
```

All three linked to `/products/category/accessories`. They add to **18**,
which is the true number of products in that category, so nothing was
invented and no product was hidden. The single category had been split into
three groups by **the feed value its products came from**: 14 already filed
as accessories, 3 with no feed category at all, and one bracelet corrected
out of home-theater-projectors.

Measured directly against production, the split reproduces exactly:

```
accessories             14
(feed: none)             3
home-theater-projectors  1
```

### 2. The defect

A name collision in the hub query, introduced by the INC-0010 fix:

```sql
SELECT <corrected expression> AS category_slug, …
 GROUP BY category_slug, name
```

`category_slug` is **also a real column** on `catalog_published_product`,
holding the feed's value. SQLite bound `GROUP BY` to that column rather than
to the output alias — so the hub grouped by precisely the value the
correction exists to replace.

The irony is exact: the change that made listings obey a correction made the
hub group by the thing being corrected.

### 3. Why the test did not catch it

The test written alongside INC-0010 corrects **one** product:

```js
await setCategory(db, ids[0], 'accessories');
```

One product cannot be split into two groups, so the assertion held. It takes
two products arriving at one category from *different* feed values — the
ordinary case in production, and absent from the fixtures, where every row
carries the same `productType: 'Home > Drinkware'`.

The first attempt at the new test passed for exactly that reason. It now
asserts the precondition (`assert.notEqual(fromA, fromB)`) so it can never
again pass without exercising anything.

### 4. The fix

Group by the **expressions**, and alias to `effective_category` — a name no
column shadows:

```sql
SELECT <corrected expression> AS effective_category, …
 GROUP BY <corrected expression>, COALESCE(c.name, <corrected expression>)
```

Repeating the expression is the point. An alias that shadows a column binds
silently and reads as though it were right.

### 5. What now catches it

`A CATEGORY APPEARS ONCE, however many feed values its products came from` —
two products corrected into one category from two different feed values,
asserting the category appears exactly once, that its count is both of them,
that no category appears twice, and that every chip still agrees with the
listing it links to.

Before the fix it reports `accessories appears 2 times`.

### 6. The honest limitation

The same shadowing pattern survives at one other place: `LIST_COLUMNS` still
aliases the corrected expression `AS category_slug` for the row mapper. That
one is safe today because no `GROUP BY` or `ORDER BY` refers to it — which
is a fact about the current queries, not a property of the name. Every
`GROUP BY` and `ORDER BY` in `read.ts` was read during this fix; `brands()`
groups by a plain column and is unaffected.

### 7. The brand subject, checked rather than assumed

`brands()` reads `catalog_published_product.brand` directly and consults no
override, which looked at first like INC-0010 on the other classification
subject. It is not. Checked on production:

- The feed's `brand` column says `Soundcore` for **all 217** live products.
  It names the affiliate programme, not the manufacturer.
- The classifier resolves the real one: soundcore 121, **Anker 63**, eufy 9,
  AnkerWork 1, Nebula 1, and 22 it refuses to guess.
- The public API does not call that column a brand. `/api/catalog/brands`
  returns it as `advertisers`, beside `brandRulesVersion` and a note saying
  what it is.
- No brand facet is rendered on any page, and the product pages use the
  **corrected** value: the bracelet's JSON-LD carries
  `brand: "soundcore"` with `seller: "Soundcore"` as a separate field, and
  its related cards read "Anker", "AnkerWork".

So the two values are deliberately distinct and correctly labelled. Nothing
is open here. It is written down because the shape invites the wrong
conclusion, and the next person to notice it should not have to re-measure.

---

## INC-0012 — a require cycle made a caught error type `undefined`, and only timing decided when

**Date:** latent for months; surfaced 27 December 2026 ~06:27 UTC
**Severity:** blocked a production deploy; the same code path runs in the live Worker
**Status:** fixed, with a guard that reads the compiled output

**1. What happened.** The post-merge CI run for `0c0b6341` failed with fourteen of sixteen
automation tests down. Every one died the same way: `TypeError: Right-hand side of 'instanceof' is
not an object`, raised inside `importFeedArchive` where it catches `DuplicateApplyError`. The class
was `undefined` at the moment the catch block reached for it.

**2. Impact.** A blocked deploy, which is the visible part and the smaller one.
`importFeedArchive` is not test-only — it is the function the production Worker runs on every feed
cycle. In production that same `undefined` turns a *handled* duplicate import into an unhandled
`TypeError`: instead of recording "another run already applied this payload" the cycle would fail
with a type error, and the catch written precisely for that case would be the thing that threw. No
cycle has hit this path in production, so nothing was lost; that is luck, not design.

**3. Detection.** By a deploy refusing to proceed. `verify-deploy-provenance` read the ci-gate
conclusion for the commit being deployed, found `completed/failure`, and stopped. The gate did its
job: the deploy was refused, nothing was uploaded, and the previous version kept all traffic.

**4. Root cause.** `src/index.ts` re-exports every module in the package, and
`src/sync/import-feed.ts` imported six names *from that barrel*. So: index loads import-feed,
import-feed loads index, and whichever module is still mid-flight hands the other a half-filled
exports object. Which half is filled depends on the order modules happen to be required, which
depends on timing.

**5. Why it waited months.** A cycle is not an error, only a hazard. It resolves correctly almost
every time. The arrangement had been in place without incident, and the failure needed a particular
interleaving to appear at all.

**6. The misleading part, recorded because it cost time.** The failing commit's only diff was
thirty-three lines in `public/read.ts` and sixty lines of new tests — neither anywhere near
`import-feed`. The commit before it had passed with `0 cached, 7 total`, so cache was ruled out.
Everything pointed at the change. It was not the change: re-running the *same* commit passed.
Flakiness was the answer, and the evidence for it was one re-run, not a theory.

**7. The near-miss.** Having found it flaky, the obvious move was to re-run, go green and move on —
the deploy was waiting and the fix was unrelated. That would have left an undefined error class
one unlucky interleaving away from the production feed cycle, with a green board.

**8. The fix.** `import-feed.ts` now imports from the files that declare what it needs —
`../catalog-guard`, `../freshness`, `../feed/cj-shopping-feed` — and not from the barrel. The
compiled module no longer requires `../index` at all. A barrel is for the package's consumers;
inside the package, import from the file that declares the thing.

**9. The guard.** `test/no-import-cycle.test.mjs` walks the compiled `dist` and fails if any module
but the barrel itself `require`s it. It reads the COMPILED output deliberately: `import type` is
erased and never creates a cycle, so checking source would fail honest type imports and still miss
the real ones. Two such type imports remain and are correctly ignored. Reintroducing the cycle fails
the test by name.

**10. What this does not fix.** The flaky run was found because a deploy gate refused and someone
looked. A test that fails one run in many, in a suite nobody re-reads when it goes green on retry,
is still indistinguishable from noise. There is no detection here for the next latent cycle in
another package — only for this one, in this package, in its compiled form.

---

## INC-0013 — the price chart quoted merchants we are not authorised to quote

**Date:** found 27 December 2026 12:10 UTC, before it could reach a visitor
**Severity:** latent. Nothing was ever served wrong, because production has
exactly one merchant and it is approved. The fault would have appeared on the
day a second merchant was added — which is the day this project has been
working towards.

**1. What was wrong.** The offers list on a product page filters on
`catalog_merchant.relationship = 'approved'`, and always has. The three
readers of *price history* did not:

| reader | feeds |
|---|---|
| `bySlug` history | the public price-history chart |
| `observedHighs` | "we recorded USD 179.99 on 2026-11-30" on the detail page |
| `priceDrops` | `/price-drops`, and the verified-drop badge on every card |

All three went from `catalog_offer_price_history` straight to
`catalog_product_offer` and never asked whose offer it was.

**2. What would have happened.** A seller held at `pending` while their
affiliate application is decided — the ordinary state of every merchant for
days or weeks — would have been **correctly absent** from the offers list and
**simultaneously present** in the chart. Measured on the fixture: an
unapproved offer at USD 9.99 rendered as "Lowest recorded USD 9.99" on a page
whose offers section showed only the approved seller at USD 24.99.

**3. The worst shape of it.** `observedHighs` and `priceDrops` read the same
unfiltered history, so an unapproved seller's *higher* price became the peak —
and the page would have said **"we recorded USD 99.99"**, in our own voice,
about a merchant we may not send anybody to, and awarded a verified-drop badge
for it. The one claim this site makes that nobody else does is that a
reduction it reports is a reduction it *watched*. That claim would have been
sourced from a seller outside the comparison.

**4. How it was found.** By writing a two-merchant readiness test **before a
second merchant existed**. Directive 4 of 27 December asked to *prepare* for
real price comparison; the preparation that turned out to matter was not code
but a falsifiable claim — two approved merchants, two independent feeds, one
GTIN, through the real importer and the real publisher onto the real page.
Three of its assertions failed immediately.

**5. Why no existing test caught it.** Every multi-merchant test in this
repository is a unit test of `rankOffers`, which is handed offers that have
already been filtered. Nothing had ever run two merchants end to end, because
the business has only ever had one. The gap in the tests was the same shape as
the gap in the business.

**6. The fix.** One shared join and one shared predicate, applied to all three
readers, so the filter cannot be present in two of them and absent in the
third:

```
JOIN catalog_merchant_offer AS ho ON ho.id = h.offer_id
JOIN catalog_merchant   AS hm ON hm.id = ho.merchant_id
WHERE hm.relationship = 'approved'
```

**7. Verified by mutation.** Replacing the predicate with `1 = 1` fails
exactly three tests — the unapproved seller's absence from the comparison,
their absence from the chart, and their inability to manufacture a drop.
Removing the joins outright does not even compile, because `tsc` reports the
constants as unused: a second, accidental guard worth keeping.

**8. What this is really about.** A filter that is correct in the one place
everybody looks, and missing in the three places nobody does, reads as
correct for exactly as long as the data cannot tell the difference. One
approved merchant is a dataset in which almost any authorisation bug is
invisible.

**9. Not changed.** `rankOffers` and the offers query were already right.
Production data is untouched; this is a read-path fix.

## INC-0014 — four tasks compiled into one directory, and CI ran them at once

**Date:** 27 December 2026. Failed a post-merge CI run at 12:22 UTC; the same
commit passed on re-run at 12:28 UTC. Earlier runs this month show the same
shape.
**Severity:** no production impact at any time — this is a build-time fault, and
every deploy it touched was refused rather than shipped. Its cost was a blocked
merge, a delayed deploy, and the slow erosion of what a red CI run means.
**Status:** fixed by making the package the single writer of its own output.

**1. What was wrong.** `services/catalog/dist/` was written by four different
tasks, each running its own `tsc -p tsconfig.json`:

| task | how it compiled |
|---|---|
| `@nexus/catalog` `build` | `tsc -p tsconfig.json` |
| `@nexus/catalog` `test` | `tsc -p tsconfig.json && node --test …` |
| `@nexus/web` `build` | `scripts/build-catalog.mjs`, which spawned `tsc` |
| `@nexus/web` `test` | the same script |

`turbo run test` schedules `@nexus/catalog#test` and `@nexus/web#test`, and runs
them in parallel. Nothing ordered them: `test.dependsOn` is `["^build"]`, and
`^` means the task's UPSTREAM packages, never its own, so neither package's own
build is implied. Nothing declares `@nexus/catalog` as a dependency either —
apps/web imports it by relative path — so no edge existed between them at all.

Two `tsc` processes therefore rewrote one directory while a third process
imported from it.

**2. What would have happened.** It already did, repeatedly. The symptoms are
what a half-written module looks like to a reader:

```
TypeError: D1OfferStore is not a constructor
D1_ERROR: no such table: catalog_publication_pointer
```

Whole files' worth of tests failed together, because a file is rewritten as a
unit. The same commit passed on re-run, because timing decided it.

**3. The worst shape of it.** Not a broken build — a believed one. A gate that
fails for reasons unrelated to the change teaches everyone to press "re-run",
and the habit does not distinguish this failure from a real one. The deploy
refusal that followed was correct and still cost an hour. A flaky mandatory
check is worse than a slow one, because it spends trust rather than time.

**4. How it was found.** By reading `gh run list` after a merge blocked, not by
any monitor. The first diagnosis was wrong: the symptom matches INC-0012 and
INC-0015 (a require cycle through the package barrel) closely enough that it was
recorded as a recurrence. It is not. The cycle is genuinely closed —
`no-import-cycle` passes, the compiled output contains no runtime barrel
require, and `D1OfferStore` is a `function` when the barrel is imported alone.
The configuration, read rather than assumed, gave the real answer.

**5. Why no existing test caught it.** Nothing tested the build. The tests test
the code; the thing that was wrong was how the code got compiled, and it only
went wrong when two tasks ran at once — which happens in CI and does not happen
when a developer runs one package at a time. The reproduction is the parallelism
itself, so a test that runs one thing cannot find it.

**6. The fix.** `services/catalog/scripts/compile.mjs` is now the only thing that
writes `services/catalog/dist/`, and every caller goes through it. It uses two
mechanisms, because either alone leaves a hole:

* **Freshness.** A successful compile records the newest source timestamp it
  compiled. A later call that sees nothing newer returns without running `tsc`,
  so a redundant caller costs a few `stat()` calls and writes nothing.
* **An exclusive lock.** When a compile is needed, it runs under a lock
  directory created with `mkdir` — atomic, and it fails if another process holds
  it. A waiter re-checks freshness after acquiring, so the usual outcome is that
  one process compiles and the rest find the work already done.

Freshness alone still races: two callers can both decide "stale" in the same
instant. The lock alone would serialise every redundant compile instead of
skipping it. Together: at most one writer, and usually one build.

A lock whose holder dies is broken after five minutes, loudly. A wait that
exceeds three minutes fails rather than guessing the output is good.

**6b. Four tests that were never run.** Registering the new guard meant
reading the `test` script, which names every file explicitly. It named 21
files; the directory holds 25. `classification`, `price-basis`, `variant` and
— worst — `no-import-cycle` had been written, committed, and never run by CI.

`no-import-cycle` is the guard added so that INC-0012 could not recur. It
exists, it passes when run by hand, and the gate had never run it. That is how
this incident came to be mistaken for INC-0012 in the first place: the guard
that would have said "the cycle is still closed, look elsewhere" was silent,
because nobody was asking it.

All four pass — 35 tests — so adding them changes no verdict, only whether
anyone would hear it change. A further guard now fails if any file in `test/`
is absent from the script, or if the script names a file that is not there.
The explicit list is kept on purpose: it stops a test that needs credentials
from wandering into the mandatory gate by being created. It just can no longer
go quiet.

**7. Verified by measurement.**

```
clean build (dist removed)         compiled,  2.020s,  dist/worker.js present
immediately again                  skipped,   0.093s
after touching src/public/read.ts  compiled
eight concurrent compiles,
  from a removed dist              1 compiled, 7 waited and found it done,
                                   0 lock directories left behind
ten consecutive `turbo run test`   10 / 10 passed, 39-57s each
```

**8. What this is really about.** The obvious fix was the wrong one. Setting
`test.dependsOn` to `["build", "^build"]` reads like the textbook answer, and it
would have taken `turbo run test` from twelve tasks to eighteen — adding
`next build` and eight verification scripts to the mandatory unit-test gate.
That changes what the gate checks and what a failure means, to fix a problem
that is not in the task graph. The defect was two processes writing one
directory, so the fix belongs where the writing happens.

**9. Not changed.** `turbo.json` is untouched: the test gate still schedules the
same twelve tasks it did before. No test was removed, skipped or weakened; the
suite runs the same files. Branch protection, signed commits, the CI gate and
the deploy provenance check are as they were. The main lineage was checked and
has a single writer — `turbo run test` there schedules no `@nexus/catalog#build`
and `@nexus/web` compiles into its own `dist` — so it is not affected, and its
configuration was left alone rather than changed for symmetry.

## INC-0015 — the catalogue read 8.8 million rows in a day, and the shop shrank to two products

**1. What was wrong.** On 2026-12-28, D1 began refusing reads partway through
the day. `/families`, `/price-drops` and `/categories` answered 503.
`/products` answered 200 — with the two-product static export, under a heading
that read "Catalog · 2 products", while 226 products were live in the database
and merely unreadable.

Cloudflare's own figures for the 24 hours: **8,859,244 rows read** against a
free-tier limit of **5,000,000**, across **12,230 read queries** — an average
of **724 rows per query** on a database whose largest table holds 1,016 rows.
Writes were nowhere near anything: 7,536.

Two causes, both mine:

- Every verification sweep in the preceding days ran against **production** D1
  through `wrangler dev --remote` — ten viewports, light and dark, across
  several restarts, each render also firing up to 48 image requests that each
  resolve a licensed URL out of D1 on a cache miss.
- The filtering shipped earlier the same day (P1 #2) **raised one `/products`
  render to 27 statements**, eight of them five-table joins across the whole
  catalogue, two of those also walking price history.

**2. What would have happened.** It already happened: hours of a live shop
describing itself as a two-product catalogue, with a 200 for any crawler that
asked. Left alone it would also have recurred daily — the limit resets at
00:00 UTC, and nothing about the per-view cost had changed.

**3. The worst shape of it.** Not the 503s. The 200. A page that fails says so
and is retried; a page that succeeds with a tiny catalogue is believed. Every
other route told the truth and the most important one did not, because it had
somewhere plausible to fall back to.

**4. How it was found.** By trying to take the "before" measurement for the
next milestone and finding the site already wrong. `curl` three times ruled out
a browser cache (29,665 bytes each time). The Worker version was unchanged — my
own deploy from that morning, which had served 217 products at 06:53Z. Querying
D1 directly over the HTTP API showed it healthy with 226 products and
generation 47 still live. Only reproducing the page under `wrangler dev
--remote` surfaced the actual sentence: `D1_ERROR: Your account has exceeded
D1's free tier daily row read limit.` The tool used to find it is the tool that
caused it.

**5. Why no existing test caught it.** Nothing measured cost. Every test
asserted that a page was _correct_, and all of them passed — the page was
correct, and unaffordable. There was no number anywhere in the suite that went
up when a render started asking D1 eight more questions, so the filtering
release doubled the per-view cost with a green board.

**6. The fix.** Three parts, none of which required a paid plan:

- **The live generation is read once per request, not once per method.** It was
  being fetched eight times per `/products` render — the same single row, eight
  round trips. Memoised on the instance, but **opt-in**: the first version
  pinned unconditionally and broke two tests that were exactly right to break,
  because the watchdog and the runner hold one instance for their whole
  lifetime and exist to notice the generation moving. The Worker builds one
  instance per request and opts in; everybody else still re-reads.
- **A generation-scoped cache** (`apps/web/worker/catalog-cache.ts`) over every
  read that only changes when the cron republishes — summary, categories,
  brands, families, the facet tallies, the listing, the category showcase, the
  classification overrides, the licensed images. The key carries the
  generation, so a republish invalidates nothing: stale entries simply stop
  being asked for, and there is no purge to get wrong.
- **A static page may no longer state the catalogue size.** The export knows
  nothing about the live catalogue, so the sentence was true about the file and
  false about the shop. It now reads "Catalog · manufacturer specifications"
  and says plainly that it is not the live merchant catalogue. This was already
  the rule after INC-0009; it is a build gate now rather than a rule in a
  document.

**What is deliberately NOT cached: the rendered HTML.** Every page carries a
per-response CSP nonce, and a cached page would hand one nonce to everybody for
as long as the entry lived — exactly the reuse a nonce exists to prevent,
turning an injected `<script>` carrying that known nonce into an executable
one. Caching the data and rendering fresh markup keeps the policy intact.

**7. Verified by measurement and mutation.** Statements per view, counted by
rendering real pages against a real SQLite-backed D1:

| path            | before | cold | warm  |
| --------------- | ------ | ---- | ----- |
| `/products`     | 27     | 20   | **2** |
| `/`             | —      | 11   | **3** |
| `/families`     | —      | 3    | **1** |
| `/categories`   | —      | 3    | **1** |
| `/price-drops`  | —      | 2    | **1** |

Ten mutations, all caught: dropping the generation from the key; caching under
a null generation; making a cache read failure an outage; keying on the raw
query string; forgetting the offset; passing a `Map` through the plain cache
(it serialises to `{}` and empties silently); failing to rebuild the `Map`;
making pinning a no-op; making pinning unconditional; memoising the value
instead of the promise. Two of those — the `Map` ones — were found _because_ the
equality test compares a cached render against an uncached one byte for byte,
on every route, not just the one being worked on.

The build gate was itself mutation-tested: restoring the old heading makes `npm
run build` fail. Its first version passed while the forbidden sentence was in
the file, because React renders the text as `Catalog · <!-- -->2<!-- -->
products` and the pattern never matched across the comment.

**8. What this is really about.** A correctness suite with no cost axis. The
filtering release was reviewed, tested, mutation-tested and measured for
accuracy, and the one question nobody asked was what it cost to answer. On a
free tier, cost is a correctness property: a page that is right and
unaffordable is a page that will be wrong tomorrow. The per-view statement
count is asserted in the suite now, so the next feature that doubles it has to
say so out loud.

Attribution between my own testing and ordinary visitor traffic cannot be
established after the fact — Cloudflare reports a daily total, not a
breakdown — so the split above is reasoning from the shape of the numbers, not a
measurement, and is stated as such.

**CORRECTION, same day, before any of this reached a visitor.** Point 6 above
described a cache keyed on the live generation as sufficient, on the reasoning
that price updates, withdrawn offers and product identity all arrive with a
republish. **That is wrong, and it was wrong when it was written.**

`catalog_published_product` records which products are published — identity,
slug, title, category. It does not record prices. Prices, offer states and
availability live in `catalog_merchant_offer` and are read live at render
time. Measured: an offer was moved from 19.00 to 9,999.00, the catalogue was
republished, and the live generation was still 1.

So the cache as first written would have served a stale PRICE — on a site
whose entire proposition is that the price is the merchant's real one. It was
found by writing the test that was supposed to confirm the claim; the test
failed, and the code was what was wrong.

The key now carries `<live_generation>.<import runs>`, both read in one
statement, with the generation memo primed on the way past so the cost is
unchanged at one read. Every price change, withdrawal and availability change
arrives through an import; imports append one row to `catalog_import_run` and
nothing updates one, so `MAX(rowid)` is an exact and constant-time signal.
Two tests now require a changed price and a withdrawn offer to reach the page
with the cache warm and no republish.

Two things remain bounded by the TTL rather than eliminated, and the TTL was
cut from one hour to five minutes because of them:

- `catalog_classification_override` is upserted, so an edited decision changes
  no rowid. Catching it exactly needs an index on `decided_at`, which is a
  migration and the right follow-up.
- `catalog_source_permission` — the image licence — has no write path in the
  code at all. A revocation is manual SQL, so nothing could be invalidated
  automatically even in principle.

Five minutes costs almost nothing here: at the site's measured human traffic,
roughly fifteen visitors a day, visitors could never exhaust the quota. What
exhausted it was automated and arrives in bursts against the same urls, and a
burst is absorbed by five minutes as well as by an hour.

**9. Not changed.** The fall-through to the exported page on a failed read
stays: it is deliberate, documented and tested, and the two exported products
are genuine records that survived the source-terms audit. What was wrong was
not having somewhere to fall back to — it was the fallback describing itself as
the whole shop. No paid Cloudflare plan was bought; the founder's instruction is
that one is bought when the site earns, so the site was made to fit the free
tier instead. Verification against production D1 is the practice that has to
change, not the quota.
