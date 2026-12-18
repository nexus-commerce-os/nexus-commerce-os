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
