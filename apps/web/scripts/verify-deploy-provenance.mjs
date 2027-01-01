/**
 * Refuses to deploy code that CI has not seen.
 *
 * WHY THIS EXISTS. On 25 November 2026 production was deployed straight from a
 * working tree: the build and the artifact checks were run by hand, then
 * `wrangler deploy`, before the commit was pushed, before the pull request
 * existed and before CI had run. The change turned out to be fine, which is
 * luck, not process. Nothing in this repository stopped it — `wrangler.toml`
 * says so in as many words: the only real enforcement is custody of the API
 * token plus branch protection, and whoever is typing holds the token.
 *
 * So this closes the accidental path. It asserts that what is about to be
 * uploaded is a commit that exists on the remote, on a branch allowed to ship,
 * with no uncommitted edits, and whose CI finished green.
 *
 * HONEST LIMIT, in the same spirit as the note in wrangler.toml: this is
 * defence in depth, not a boundary. It runs on the wrangler CLI path, so it
 * catches the mistake an engineer actually makes. It cannot stop a dashboard
 * upload, and anyone determined can delete this file. It is here to make the
 * careless deploy impossible, not the deliberate one.
 */

import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';

import { headIsTipProblems, localDeployProblems } from './lib/deploy-decision.mjs';

const DEPLOY_COMMANDS = ['deploy', 'versions upload', 'versions deploy'];
const SHIPPABLE_BRANCHES = ['release/product-catalog', 'main'];

const wranglerCommand = process.env.WRANGLER_COMMAND ?? '';

/*
 * `--enforce` EXISTS BECAUSE THIS GATE WAS SILENTLY OFF IN THE REAL DEPLOY.
 *
 * WRANGLER_COMMAND is set by wrangler when it runs the `[build] command` in
 * wrangler.toml. That is how this script learns a deploy is happening — and
 * it works, on that path.
 *
 * But `deploy:cf` also calls this script directly, and npm sets no such
 * variable. So on the one path that actually ships the site, every check
 * below was skipped, and the log line said "not a deploy", which was false:
 * it was a deploy, and this was the gate meant to vet it. Run 53060756474
 * printed exactly that at 00:26:08Z while deploying production.
 *
 * It was not unguarded — wrangler's own build hook runs this again, with the
 * variable set, during `wrangler deploy`. But that is later, after the upload
 * has begun, and wrangler.toml says in its own comment that Cloudflare does
 * NOT document what happens when a build command exits non-zero. Resting a
 * production gate on an undocumented abort, when it could simply run first,
 * is a worse trade than it looks.
 *
 * So `deploy:cf` now passes --enforce and runs this AFTER the build, where
 * out/ is the artifact about to ship rather than a stale one or nothing. The
 * wrangler hook stays as defence in depth.
 */
const forced = process.argv.includes('--enforce');
const isDeploy = forced || DEPLOY_COMMANDS.some((c) => wranglerCommand.includes(c));

if (!isDeploy) {
  console.log(
    `verify-deploy-provenance: not a deploy (${wranglerCommand || 'no command'}) — skipped`,
  );
  process.exit(0);
}

console.log(
  `verify-deploy-provenance: enforcing (${forced ? '--enforce' : `WRANGLER_COMMAND=${wranglerCommand}`}).`,
);

/*
 * Inside GitHub Actions the workflow has already required `ci-gate`, and the
 * run asking about itself would never be "completed". The clean-tree and
 * pushed-commit checks below still apply there.
 */
const inCi = process.env.GITHUB_ACTIONS === 'true';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();

/*
 * The same, but git's own stderr is captured instead of inherited.
 *
 * For probes whose failure is EXPECTED and already handled. `git rev-parse
 * --verify main^{commit}` in a fresh CI checkout holds only the branch being
 * deployed, so git writes "fatal: Needed a single revision" and the catch
 * below does the right thing with it — but the word `fatal` has already
 * landed in the deploy log, under a gate whose whole job is to be read and
 * believed. A log that cries fatal on a healthy deploy teaches the operator
 * to skim it.
 */
const gitQuiet = (...args) =>
  execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const problems = [];

let head = '';
try {
  head = git('rev-parse', 'HEAD');
} catch {
  problems.push('not a git checkout — refusing to deploy something with no provenance at all');
}

/*
 * TWO PURELY LOCAL PRECONDITIONS, CHECKED BEFORE ANYTHING TOUCHES THE NETWORK.
 *
 * `headIsTipProblems` below already refuses a HEAD that is not the tip of the
 * deploy branch — but it compares against ORIGIN, so it needs a fetch, and on
 * a failed fetch it fails closed with "could not fetch origin/<branch>".
 *
 * That is the right outcome and the wrong sentence. On 20-Dec-2026 a deploy
 * retry loop was left running while branches were switched in the same
 * worktree for unrelated work. Every later attempt offered production an
 * UNMERGED feature commit. The fetch was ALSO failing that evening, so forty
 * attempts reported a network problem — true, and not the problem. The
 * operator was simply on the wrong branch, which is knowable with no network
 * at all.
 *
 * A local precondition must not hide behind a network-dependent one. These
 * two run first:
 *
 * 1. HEAD MUST BE THE TIP OF A LOCAL SHIPPABLE BRANCH. Not "merged into" —
 *    the tip. Anything else is somebody's working tree, mid-task.
 *
 * 2. DEPLOY_SHA, WHEN SET, PINS THE RUN. A retry loop that sets it is immune
 *    to the tree moving underneath it for any reason — a branch switch, a
 *    pull, a rebase, another session. Unset, deploys behave as before.
 */
if (head) {
  problems.push(
    ...localDeployProblems({
      head,
      pinned: process.env.DEPLOY_SHA ?? '',
      localTips: SHIPPABLE_BRANCHES.map((branch) => {
        try {
          return { branch, sha: gitQuiet('rev-parse', '--verify', `${branch}^{commit}`) };
        } catch {
          // A worktree need not hold every shippable branch.
          return null;
        }
      }).filter((entry) => entry !== null),
    }),
  );
}

if (head) {
  const dirty = git('status', '--porcelain');
  if (dirty) {
    // `git status --porcelain` is "XY<space>path", but X and Y vary in width
    // between staged and unstaged entries, so take everything after the first
    // run of whitespace rather than a fixed offset.
    const files = dirty
      .split('\n')
      .map((l) => l.trim().split(/\s+/).slice(1).join(' '))
      .filter(Boolean)
      .slice(0, 8);
    problems.push(
      `the working tree has uncommitted changes, so this deploy would ship code that is ` +
        `in no commit and therefore in no review and no CI run: ${files.join(', ')}`,
    );
  }

  // `git branch -r --contains` is the question that matters: is this exact
  // commit on the remote? A local branch name proves nothing.
  let remoteBranches = [];
  try {
    remoteBranches = git('branch', '-r', '--contains', head)
      .split('\n')
      .map((l) => l.trim().replace(/^origin\//, ''))
      .filter(Boolean);
  } catch {
    /* handled by the emptiness check below */
  }

  if (remoteBranches.length === 0) {
    problems.push(
      `commit ${head.slice(0, 8)} is not on the remote — push it and let CI run before it ships`,
    );
  } else if (!remoteBranches.some((b) => SHIPPABLE_BRANCHES.includes(b))) {
    problems.push(
      `commit ${head.slice(0, 8)} is on ${remoteBranches.join(', ')}, none of which ship. ` +
        `Production comes from ${SHIPPABLE_BRANCHES.join(' or ')}.`,
    );
  } else {
    /*
     * IS IT THE RIGHT COMMIT — not merely a good one?
     *
     * `--contains` above is true for an ANCESTOR, which is how INC-0004
     * happened: a commit three behind the branch head was clean, pushed, on a
     * shipping branch and green, and deploying it took two merged commits off
     * production. Nothing asked the remote what the branch head actually was.
     *
     * So: fetch now, and require HEAD to BE the tip. This runs inside CI too.
     * A workflow usually checks out the tip anyway, but "usually" is the word
     * that cost twenty-three minutes of a weaker header.
     */
    const branch =
      remoteBranches.find((b) => SHIPPABLE_BRANCHES.includes(b)) ?? SHIPPABLE_BRANCHES[0];

    let fetchOk = false;
    try {
      git('fetch', 'origin', branch);
      fetchOk = true;
    } catch {
      /* reported by the decision below, which fails closed */
    }

    let tip = null;
    if (fetchOk) {
      try {
        tip = git('rev-parse', `origin/${branch}`);
      } catch {
        /* same */
      }
    }

    let behind = null;
    if (tip && tip !== head) {
      try {
        behind = Number(git('rev-list', '--count', `${head}..${tip}`));
      } catch {
        /* a count is a nicety; its absence does not change the verdict */
      }
    }

    problems.push(...headIsTipProblems({ fetchOk, head, tip, branch, behind }));
  }

  if (problems.length === 0 && !inCi) {
    // Ask GitHub what CI concluded for this exact commit.
    let conclusion = null;
    try {
      const raw = execFileSync(
        'gh',
        [
          'api',
          `repos/{owner}/{repo}/commits/${head}/check-runs`,
          '--jq',
          '[.check_runs[] | select(.name=="ci-gate")] | .[0] | .status + "/" + (.conclusion // "none")',
        ],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] },
      ).trim();
      conclusion = raw || null;
    } catch {
      problems.push(
        'could not ask GitHub what CI concluded for this commit. This check fails closed: ' +
          'a deploy gate that gives up when it cannot see is not a gate.',
      );
    }
    if (conclusion && conclusion !== 'completed/success') {
      problems.push(
        `ci-gate for ${head.slice(0, 8)} is "${conclusion}", not completed/success — ` +
          `the mandatory checks have not passed for the code being deployed`,
      );
    }
  }
}

/*
 * WITHDRAWING A LIVE CATALOGUE IS A DELIBERATE ACT, NOT A DEFAULT.
 *
 * `gate-catalog.mjs` deletes out/products.html and out/products/ unless
 * PUBLISH_CATALOG=1, which is the right default for a build: the catalogue
 * ships only on purpose. But honesttotal.com HAS a live /products page, with
 * two published records and indexed detail pages, and `deploy:cf` does not
 * set the flag — so a routine deploy would have quietly removed them. That is
 * not hypothetical: it is what the artifact built for this deploy contained
 * until the flag was passed.
 *
 * So the asymmetry is made explicit. Shipping an artifact with no catalogue is
 * allowed, but it has to be asked for.
 */
if (!existsSync(new URL('../out/products.html', import.meta.url))) {
  if (process.env.ALLOW_CATALOG_WITHDRAWAL !== '1') {
    problems.push(
      'this artifact has no out/products.html, so deploying it would REMOVE the live ' +
        'catalogue at /products. Build with PUBLISH_CATALOG=1 to keep it, or set ' +
        'ALLOW_CATALOG_WITHDRAWAL=1 to withdraw it on purpose',
    );
  } else {
    console.warn(
      'verify-deploy-provenance: deploying WITHOUT a catalogue — /products will stop ' +
        'answering, as explicitly requested by ALLOW_CATALOG_WITHDRAWAL=1.',
    );
  }
}

if (problems.length > 0) {
  console.error(
    `verify-deploy-provenance: refusing to deploy.\n  · ${problems.join('\n  · ')}\n\n` +
      `This exists because production was once deployed from an uncommitted working tree, ` +
      `ahead of its own pull request and CI run.`,
  );
  process.exit(1);
}

console.log(
  `verify-deploy-provenance: OK — ${head.slice(0, 8)} is clean, pushed, THE TIP of its ` +
    `shipping branch, and ${inCi ? 'running inside CI' : 'green in CI'}.`,
);
