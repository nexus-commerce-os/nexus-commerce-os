# Contributing to NEXUS Commerce OS

Thanks for your interest. This repository is **source-available but proprietary**
(see [LICENSE](LICENSE)); contributions are welcome under the terms below.

> **Before you start:** the architecture documentation in [`/docs`](docs/00-README.md)
> (13 docs + 23 ADRs) is **certified and frozen** ([ADR-0023](docs/adr/ADR-0023-doc-freeze-and-approval-gate.md)).
> Code conforms to the docs; it does not silently change them. A change that
> alters an architectural decision requires a **new or superseding ADR**, not an
> edit buried in a code PR.

## Ground rules

- **Every change goes through a Pull Request.** Direct pushes to `main` are
  blocked by branch protection.
- **Commits must be signed** (verified signatures are required on `main`). See
  [GitHub commit signing](https://docs.github.com/authentication/managing-commit-signature-verification).
- **A code-owner review is required.** [CODEOWNERS](.github/CODEOWNERS) routes
  each path to its owning team automatically.
- **`ci-gate` must be green.** The aggregate status check gates every merge; it
  runs lint, typecheck, build, tests, SAST, secret-scan, dependency-scan, SBOM,
  signing, and the doc-consistency lint — all fail-closed.

## Commit convention

We use [Conventional Commits](https://www.conventionalcommits.org/):

```
<type>(<scope>): <summary>

<body — the "why", not just the "what">
```

`type` ∈ `feat | fix | docs | chore | refactor | test | perf | ci | build | security`.
Reference the relevant ADR or doc where applicable (e.g. `feat(affiliate): ... (ADR-0008)`).

## Local development

Prerequisites: **Node ≥ 22.5** (see [`.nvmrc`](.nvmrc)), **pnpm ≥ 9**, **Go ≥ 1.22**,
**Terraform ≥ 1.7**.

```bash
pnpm install                 # install workspace deps (uses the committed lockfile)
pnpm -w run lint             # lint all workspaces
pnpm -w run typecheck        # type-check
pnpm -w run build            # build
python scripts/doc_consistency_lint.py   # docs must stay consistent
```

Run the same checks CI runs before opening a PR — `ci-gate` will not pass
otherwise.

## Never test against the production database

`wrangler dev --remote` binds the **production** D1. It is not a sandbox, and
every page it renders is a real read against a real daily quota.

On 2026-12-28 this account read **8,859,244 rows in a day against a
free-tier limit of 5,000,000** and D1 began refusing reads. `/families`,
`/price-drops` and `/categories` answered 503, and `/products` served a
two-product static export with a 200 while 226 products were live and
unreadable. The dominant cause was verification: ten-viewport sweeps in
light and dark, repeated across restarts, each render also firing up to 48
image requests that each resolve a licensed URL out of D1. See
[INC-0015](INCIDENTS.md).

So:

- **Viewport sweeps, mutation runs, regression suites and load tests use a
  local D1.** `apps/web/test/` renders real pages against a real
  SQLite-backed database — `services/catalog/test/helpers/sqlite-d1.mjs`
  builds one from the committed migrations, and the fixtures under
  `services/catalog/test/fixtures/` are representative and sanitized. None of
  it touches the network.
- **Production checks are read-only, bounded, and counted.** A smoke test is
  a handful of `curl`s, not a browser sweep.
- **Record the query budget with the result.** Measured per page view by
  `apps/web/scripts/lab/d1-cost.mjs`:

  | verification | statements (cold) | (warm) |
  | --- | --- | --- |
  | 5-route smoke (`/`, `/products`, `/families`, `/categories`, `/price-drops`) | 39 | 8 |
  | `/products` alone | 20 | 2 |
  | any filtered or search URL (never cacheable) | 17 | 17 |

  For comparison, the sweep that caused INC-0015 was roughly 400 renders —
  about 8,000 statements.

- **Statement counts are not row counts.** That lab's row ESTIMATE was wrong
  by two orders of magnitude: it put a query at about 5 rows where production
  measured 724. Its statement count is exact and is the number to quote.
  `wrangler d1 info honesttotal-catalog-prod` is the only honest source for
  rows read, and it costs nothing to ask.

## Pull request checklist

The [PR template](.github/PULL_REQUEST_TEMPLATE.md) is your checklist. In short:

- [ ] Linked to an ADR/doc (or explains why none is needed).
- [ ] Signed commits; Conventional Commit messages.
- [ ] `ci-gate` green; doc-consistency lint green.
- [ ] Security impact considered (secrets, IAM, exposure).
- [ ] Tests added/updated where behavior changed.

## Reporting bugs & security issues

- Functional bugs → [open a Bug report](https://github.com/nexus-commerce-os/nexus-commerce-os/issues/new/choose).
- Security vulnerabilities → **do not** open a public issue; follow
  [SECURITY.md](SECURITY.md).

## Code of Conduct

Participation is governed by our [Code of Conduct](CODE_OF_CONDUCT.md).
