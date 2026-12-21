/*
 * "PUSHED AND GREEN" IS NOT "CURRENT".
 *
 * That sentence is INC-0004. On 11 December production was deployed from a
 * commit that was clean, pushed, on a shipping branch and green in CI — and
 * three commits behind the branch head, so the deploy took two merged commits
 * off production and served a weaker Content-Security-Policy on the JSON API
 * for twenty-three minutes.
 *
 * Every gate in this repository passed, because every gate asked about the
 * commit's PROPERTIES. None asked whether it was the RIGHT commit. The
 * difference is one `git fetch` and one comparison, which is what this is.
 *
 * It is a pure function because the incident cannot be reproduced against
 * GitHub: you cannot ask a remote to be three commits ahead on demand.
 */

/** A commit SHA as git prints it. */
export const SHA = /^[0-9a-f]{40}$/;

/**
 * @param {object} facts
 * @param {boolean} facts.fetchOk    did `git fetch` of the shipping branch succeed?
 * @param {string|null} facts.head   HEAD of the tree about to be deployed
 * @param {string|null} facts.tip    tip of the remote shipping branch, after the fetch
 * @param {string} facts.branch      that branch's name, for the message
 * @param {number|null} facts.behind commits HEAD is behind the tip, when countable
 * @returns {string[]} problems, empty when the commit may ship
 */
export function headIsTipProblems({ fetchOk, head, tip, branch, behind = null }) {
  const problems = [];

  /*
   * FAIL CLOSED. A gate that cannot see must not wave things through: the
   * whole failure being prevented here is a stale answer being trusted, and
   * "the fetch did not run" is the staleest answer there is.
   */
  if (!fetchOk) {
    problems.push(
      `could not fetch origin/${branch}, so there is no way to know whether this commit is ` +
        `current. This check fails closed.`,
    );
    return problems;
  }

  if (head === null || !SHA.test(head)) {
    problems.push('HEAD is not a commit sha');
    return problems;
  }

  if (tip === null || !SHA.test(tip)) {
    problems.push(`origin/${branch} has no readable tip — refusing to deploy against an unknown`);
    return problems;
  }

  if (head !== tip) {
    const distance = behind === null ? '' : ` (${behind} commit${behind === 1 ? '' : 's'} behind)`;
    problems.push(
      `HEAD ${head.slice(0, 8)} is not the tip of origin/${branch}, which is ${tip.slice(0, 8)}` +
        `${distance}. This is INC-0004: deploying it would take whatever has been merged since ` +
        `off production. Rebase or check out ${tip.slice(0, 8)} and let CI pass on it.`,
    );
  }

  return problems;
}

/**
 * The two preconditions that need NO network, so nothing network-shaped can
 * hide them.
 *
 * `headIsTipProblems` compares HEAD against ORIGIN, so it cannot answer
 * without a fetch, and on a failed fetch it fails closed — correctly. The
 * trouble is ordering. On 20-Dec-2026 a deploy retry loop kept running while
 * branches were switched in the same worktree, so every later attempt offered
 * production an unmerged feature commit; the fetch was failing that evening
 * too, so forty attempts reported a network problem. True, and not the
 * problem: the operator was on the wrong branch, which no network is needed
 * to know.
 *
 * @param {object} input
 * @param {string} input.head               HEAD's sha.
 * @param {string} input.pinned             DEPLOY_SHA, or '' when unset.
 * @param {ReadonlyArray<{branch: string, sha: string}>} input.localTips
 *        Tips of the shippable branches this worktree actually holds. A
 *        worktree need not hold them all; an empty list disables the check
 *        rather than failing it, because "this worktree has no shippable
 *        branch" is a different complaint and belongs to a different check.
 * @returns {string[]} problems, empty when both preconditions hold.
 */
export function localDeployProblems({ head, pinned = '', localTips = [] }) {
  const problems = [];

  if (head === null || head === undefined || !SHA.test(head)) {
    problems.push('HEAD is not a commit sha');
    return problems;
  }

  const pin = (pinned ?? '').trim();
  if (pin !== '') {
    if (!/^[0-9a-f]{7,40}$/.test(pin)) {
      problems.push(`DEPLOY_SHA is not a commit sha: ${pin}`);
    } else if (!head.startsWith(pin)) {
      problems.push(
        `pinned to ${pin}, but HEAD is now ${head.slice(0, 8)} — the working tree moved ` +
          'after this deploy was asked for',
      );
    }
  }

  if (localTips.length > 0 && !localTips.some((entry) => entry.sha === head)) {
    problems.push(
      `HEAD ${head.slice(0, 8)} is not the tip of any local shippable branch ` +
        `(${localTips.map((e) => `${e.branch}@${e.sha.slice(0, 8)}`).join(', ')}). ` +
        'This needs no network to know: check out the branch you mean to ship.',
    );
  }

  return problems;
}
