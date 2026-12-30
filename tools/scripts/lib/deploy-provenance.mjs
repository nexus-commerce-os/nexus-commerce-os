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

/*
 * "IS THE COMMIT I JUST SHIPPED ACTUALLY LIVE?" — the retry POLICY, with the
 * I/O injected so it can be asked without Cloudflare.
 *
 * `versionTag` already retried, which fixed half the problem. The other half
 * was that the deployment LIST was read once. If it timed out there was no
 * version id to ask about, so the tag answer became `unreadable` without
 * Cloudflare ever being asked about a tag, and the ledger recorded `unknown`
 * for a deploy that may have been perfectly fine.
 *
 * Retrying the tag could not fix that — there was nothing to retry with. Nor
 * could it fix propagation: if the list answered before the new version
 * appeared, re-asking about the OLD version returned the same correct answer
 * every time, the old commit's tag. Only re-reading the list can see a version
 * that was not there a moment ago. So the retry belongs around the pair.
 *
 * WHY THIS CANNOT MANUFACTURE A FALSE SUCCESS, which is the only property that
 * really matters here: it returns early ONLY on positive proof — Cloudflare
 * answered, and the tag equals this commit. It never promotes `absent` or a
 * mismatched tag to activated; it gives the truth more chances to arrive and
 * nothing else. A deploy that genuinely did not activate still ends
 * unactivated, and a read-back that genuinely cannot be performed still ends
 * `unreadable`, which the caller records as `unknown`. Downstream provenance
 * reads `unknown` as "not proven" and must keep being able to.
 *
 * Bounded, because an unbounded retry turns a failed deploy into a hung
 * pipeline.
 *
 * @param {object} io
 * @param {string} io.sha                   the commit that should be live
 * @param {() => {live: object, liveId: string|null, tagAnswer: {status: string, tag?: string, detail?: string}}} io.ask
 * @param {(seconds: number) => void} io.sleep
 * @param {number} [io.attempts]            maximum asks, default 4
 * @returns {{live: object, liveId: string|null, tagAnswer: object, activated: boolean, attemptsUsed: number, waited: number}}
 */
export function confirmActivation({ sha, ask, sleep, attempts = 4 }) {
  let last = {
    live: { ok: false, detail: 'no attempt made' },
    liveId: null,
    tagAnswer: { status: 'unreadable', detail: 'no attempt made' },
  };
  let waited = 0;

  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    last = ask();
    if (last.tagAnswer.status === 'read' && last.tagAnswer.tag === sha) {
      return { ...last, activated: true, attemptsUsed: attempt, waited };
    }
    if (attempt < attempts) {
      const seconds = 5 * attempt;
      sleep(seconds);
      waited += seconds;
    }
  }

  return { ...last, activated: false, attemptsUsed: attempts, waited };
}
