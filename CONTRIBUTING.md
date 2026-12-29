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

## Pull request checklist

The [PR template](.github/PULL_REQUEST_TEMPLATE.md) is your checklist. In short:

- [ ] Linked to an ADR/doc (or explains why none is needed).
- [ ] Signed commits; Conventional Commit messages.
- [ ] `ci-gate` green; doc-consistency lint green.
- [ ] Security impact considered (secrets, IAM, exposure).
- [ ] Tests added/updated where behavior changed.

## Measuring D1 row reads

The free tier allows 5,000,000 row reads per **calendar** day, reset at 00:00
UTC. INC-0015 exhausted it and the site served a two-product fallback for
hours, so before changing any query that runs on a public route, measure it.

**Do not difference `rows_read_24h`.** `wrangler d1 info` reports a *rolling*
24-hour total, so its trailing edge moves while you sample. Measured on
2026-12-29: ten consecutive page views produced a delta of **minus 181,886**,
an idle minute produced 0, and a search produced 0. More samples do not fix a
window that slides. The figure is usable only as a daily absolute, sampled
near 23:5x UTC, and not as a per-request cost.

Use `tools/scripts/d1-row-cost.mjs` instead. It wraps the two measurements
that come from Cloudflare's own data, through wrangler's own session, with no
token read, printed or requested:

```sh
# which statement is expensive, and how often it runs
node tools/scripts/d1-row-cost.mjs insights --limit 12
node tools/scripts/d1-row-cost.mjs insights --all      # every D1 in the account

# exact rows_read for one statement, from D1's own meta
node tools/scripts/d1-row-cost.mjs cost "SELECT ..."
```

**The rule of thumb that found both INC-0015 regressions:** if a statement's
rows-per-run exceeds its table's row count, it is reading the table more than
once. Look for a correlated subquery before looking at anything else. The
price-drop query read 13,804 rows per call from an 870-row table; the
unfinished-deploy check read 8,921 from 244 rows.

**When you rewrite a query, prove equivalence before quoting the saving.** Run
the old SQL and the new SQL against the same fixture and require identical
rows — see `services/catalog/test/price-drop-equivalence.test.mjs` and
`test/unfinished-deploy-equivalence.test.mjs`, both of which keep the old
statement verbatim for exactly this. A faster query that returns different
rows is not an optimisation.

State the limits with the number. `insights` buckets by query shape, so
attributing a statement to a route is inference; `--days 1` is a rolling
window, fine for a ratio and wrong for a daily total; and `cost` runs against
production and spends the rows it measures.

## Reporting bugs & security issues

- Functional bugs → [open a Bug report](https://github.com/nexus-commerce-os/nexus-commerce-os/issues/new/choose).
- Security vulnerabilities → **do not** open a public issue; follow
  [SECURITY.md](SECURITY.md).

## Code of Conduct

Participation is governed by our [Code of Conduct](CODE_OF_CONDUCT.md).
