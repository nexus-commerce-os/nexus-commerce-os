/*
 * "IS THIS COMMIT ALLOWED IN PRODUCTION?" — the decision, with no I/O in it.
 *
 * INC-0003 happened because that question was never asked. The deployer knew
 * the answer was available (one `git fetch` away) and the deploy went ahead
 * without it, from a tree that was four commits behind the branch it was
 * supposed to be shipping.
 *
 * Everything here FAILS CLOSED. An unknown is not a pass: if the fetch did not
 * run, if GitHub could not be reached, if the signature could not be read, the
 * answer is no. That is the whole point — the states that caused the incident
 * were all "we did not look", not "we looked and it was fine".
 */

/** A commit SHA as git prints it. Anything else is not a SHA we will deploy. */
export const SHA = /^[0-9a-f]{40}$/;

/**
 * @param {object} facts
 * @param {boolean} facts.fetchOk            did `git fetch` of the shipping branch succeed?
 * @param {string|null} facts.localHead      HEAD of the tree being deployed
 * @param {string|null} facts.remoteHead     tip of the authorized remote shipping branch
 * @param {string[]|null} facts.dirtyPaths   uncommitted paths, [] when clean, null when unknown
 * @param {boolean|null} facts.signatureVerified  GitHub's verdict on the commit signature
 * @param {string|null} facts.signatureReason     GitHub's reason string, for the refusal message
 * @param {string|null} facts.ciGate         conclusion of the required check for THIS sha
 * @param {string[]|null} facts.failedChecks names of checks that concluded badly for THIS sha
 * @param {string} facts.branch              the shipping branch name, for messages
 * @returns {{ok: boolean, refusals: string[]}}
 */
export function decideProvenance(facts) {
  const refusals = [];
  const {
    fetchOk,
    localHead,
    remoteHead,
    dirtyPaths,
    signatureVerified,
    signatureReason,
    ciGate,
    failedChecks,
    branch,
  } = facts;

  // 1 + 3. Remote verification is not optional. If we could not ask, we stop.
  if (!fetchOk) {
    refusals.push(
      `could not fetch origin/${branch} — refusing to deploy without remote verification`,
    );
  }

  if (!localHead || !SHA.test(localHead)) {
    refusals.push(`local HEAD is not a commit sha (${localHead ?? 'unknown'})`);
  }

  // 2. The exact failure of INC-0003.
  if (!remoteHead || !SHA.test(remoteHead)) {
    refusals.push(`origin/${branch} tip unknown — remote verification unavailable`);
  } else if (localHead && localHead !== remoteHead) {
    refusals.push(
      `local HEAD ${short(localHead)} is not the tip of origin/${branch} (${short(remoteHead)}) — ` +
        `this is INC-0003: the deploy would ship code that is not what the branch says is shipping`,
    );
  }

  // 4a. A clean tree, because a digest of a dirty tree describes nothing.
  if (dirtyPaths === null) {
    refusals.push('working tree state unknown');
  } else if (dirtyPaths.length > 0) {
    refusals.push(
      `working tree is not clean (${dirtyPaths.length} path(s), first: ${dirtyPaths[0]})`,
    );
  }

  // 4b. Signed, as the branch protection requires. GitHub is asked rather than
  // the local keyring: the local answer depends on which keys this machine
  // happens to trust, which is not a property of the commit.
  if (signatureVerified === null) {
    refusals.push('commit signature could not be verified (GitHub unreachable or no answer)');
  } else if (signatureVerified !== true) {
    refusals.push(`commit is not a verified signed commit (${signatureReason ?? 'no reason given'})`);
  }

  // 4c. CI green for THIS sha — not for the branch, not for an ancestor.
  if (ciGate === null) {
    refusals.push('CI status for this sha could not be read');
  } else if (ciGate !== 'success') {
    refusals.push(`CI for this sha is '${ciGate}', not 'success'`);
  }

  // 4d. ci-gate is the required check, but it is not the only one that can
  // fail: code scanning posts its own check and has blocked a merge here
  // before. Any check that concluded badly for this sha stops the deploy.
  if (failedChecks === null) {
    refusals.push('the check list for this sha could not be read');
  } else if (failedChecks.length > 0) {
    refusals.push(`check(s) did not pass for this sha: ${failedChecks.join(', ')}`);
  }

  return { ok: refusals.length === 0, refusals };
}

export function short(sha) {
  return typeof sha === 'string' ? sha.slice(0, 12) : String(sha);
}
