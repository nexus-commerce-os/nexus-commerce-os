#!/usr/bin/env node
/*
 * THE HEARTBEAT CHECK — a file, because it used to be a shell argument.
 *
 * This script lived inside automation-heartbeat.yml as a single-quoted
 * argument to `node --input-type=module -e`. On 27 December 2026 a comment in
 * it gained the words "the merchant's feed", and an apostrophe ENDS a
 * single-quoted shell string. Node then received a script truncated mid-block
 * and answered `SyntaxError: Invalid or unexpected token`, so the only
 * external check on this production pipeline did nothing at all.
 *
 * Every gate passed. Prettier does not format a string inside YAML, the
 * linter does not parse it, CodeQL does not extract it, and `actionlint` reads
 * the shell as a shell and not the JavaScript inside it. The local check that
 * was supposed to catch this extracted the script to a file and ran THAT —
 * which is the one thing that cannot reproduce a shell-quoting bug. The
 * verification method had removed the defect before testing for it.
 *
 * So the script is now a file that is formatted, syntax-checked and unit
 * tested like any other, and the workflow runs it by path with no quoting
 * anywhere. INC-0017.
 *
 * INPUT is the environment, because the workflow already fetches the body
 * with curl's retries and that is the right place for them:
 *
 *   BODY                     the summary JSON, as text
 *   MAX_CHECK_AGE_HOURS      did OUR pipeline run
 *   MAX_DATA_AGE_HOURS       has THEIR feed changed
 *   MAX_WATCHDOG_AGE_HOURS   the watchdog's own pulse
 *
 * EXIT 1 means production automation is not healthy. Exit 0 with notes means
 * something is worth reading but nothing is broken.
 */

const body = process.env.BODY;
const maxData = Number(process.env.MAX_DATA_AGE_HOURS);
const maxCheck = Number(process.env.MAX_CHECK_AGE_HOURS);
const maxBeat = Number(process.env.MAX_WATCHDOG_AGE_HOURS);

let summary;
try {
  summary = JSON.parse(body);
} catch {
  // A 200 that is not JSON is its own failure: something is
  // answering for this URL that is not the catalogue API.
  console.error("the summary endpoint did not return JSON:");
  console.error(body.slice(0, 400));
  process.exit(1);
}

const problems = [];
const ageHours = (iso) => (Date.now() - Date.parse(iso)) / 3600000;

// DISTINGUISH AN EMPTY CATALOGUE FROM A BROKEN ONE. Zero products
// is a legitimate state for this project before a merchant is
// authorised; a MISSING count is not, and neither is a null
// verification time on a catalogue that has products in it.
if (typeof summary.products !== "number") {
  problems.push("the summary carries no product count at all");
} else if (summary.products > 0 && !summary.newestVerifiedAt) {
  problems.push(
    `${summary.products} products are published with no verification time, which` +
      " means the read path is answering from something other than a real generation",
  );
} else if (summary.products > 0) {
  /*
   * TWO CLOCKS, TWO QUESTIONS.
   *
   * `newestVerifiedAt` advances only when a publication happens,
   * and a publication happens only when the merchant's feed
   * actually DIFFERS. Asked for freshness it answers a question
   * about the merchant's publishing habits, not ours.
   *
   * On 24 December 2026 both cycles found nothing changed, so
   * that clock stood still for 36 hours while the pipeline ran
   * four times without a fault — and this check failed and
   * emailed about an outage that never happened. A monitor that
   * cries wolf gets muted, and then it is not a monitor.
   *
   * So: did OUR pipeline run (hours, actionable), and has THEIR
   * feed gone quiet (days, worth knowing, not an incident).
   */
  if (summary.catalogueCheckedAt === undefined) {
    console.log(
      "note: this deployment does not publish a check clock yet, so a quiet" +
        " merchant can still look like an outage here",
    );
  } else if (!summary.catalogueCheckedAt) {
    problems.push(
      "no scheduled cycle has ever completed, yet products are published —" +
        " the read path and the write path disagree about reality",
    );
  } else {
    const checked = ageHours(summary.catalogueCheckedAt);
    if (!Number.isFinite(checked)) {
      problems.push(
        `catalogueCheckedAt is not a readable date: ${summary.catalogueCheckedAt}`,
      );
    } else if (checked > maxCheck) {
      problems.push(
        `the last successful cycle was ${checked.toFixed(1)}h ago (limit` +
          ` ${maxCheck}h). A whole scheduled cycle has produced nothing, and the` +
          " watchdog that should have said so has not been heard from either.",
      );
    } else {
      console.log(`pipeline ran ${checked.toFixed(1)}h ago — this is the live check`);
    }
  }

  const age = ageHours(summary.newestVerifiedAt);
  if (!Number.isFinite(age)) {
    problems.push(`newestVerifiedAt is not a readable date: ${summary.newestVerifiedAt}`);
  } else if (age > maxData) {
    problems.push(
      `the catalogue has not changed in ${age.toFixed(1)}h (limit ${maxData}h).` +
        " Nothing here is necessarily broken: the merchant may simply have published" +
        " nothing. Worth checking that their feed is still being produced.",
    );
  } else {
    console.log(`catalogue last changed ${age.toFixed(1)}h ago`);
  }
} else {
  console.log("0 products published — a legitimate state, nothing to check");
}

/*
 * The watchdog pulse. This was a NOTE until 19 December 2026,
 * because the field had not shipped and a check that fails over a
 * missing field teaches people to ignore it.
 *
 * It shipped. honesttotal.com has carried `watchdogCheckedAt`
 * since Worker version 122902df went live, so an absent field no
 * longer means "not built yet" — it means an OLDER BUILD IS LIVE,
 * and that is worth an email: it is the one condition under which
 * this workflow silently stops being able to see a watchdog-only
 * outage. Reporting nothing then would be the exact failure the
 * heartbeat exists to prevent, one level up.
 */
if (summary.watchdogCheckedAt === undefined) {
  problems.push(
    "the summary carries no watchdogCheckedAt at all — an older Worker is live, and" +
      " a watchdog-only outage is invisible from outside again",
  );
} else if (summary.watchdogCheckedAt === null) {
  problems.push("the watchdog has never stamped a heartbeat");
} else {
  const beat = ageHours(summary.watchdogCheckedAt);
  if (!Number.isFinite(beat)) {
    problems.push(`watchdogCheckedAt is not a readable date: ${summary.watchdogCheckedAt}`);
  } else if (beat > maxBeat) {
    problems.push(
      `the watchdog last checked ${beat.toFixed(1)}h ago (limit ${maxBeat}h), so` +
        " nothing inside the system is watching it any more",
    );
  } else {
    console.log(`watchdog pulse OK — last check ${beat.toFixed(1)}h ago`);
  }
}

/*
 * OPEN FAULTS AND RECENT INCIDENTS, which are what a LATE sample
 * can still see.
 *
 * Everything above reads a point in time, and a point-in-time
 * reading cannot report a fault shorter than the gap between
 * readings. Measured on 27 December 2026, this workflow's real
 * gap was a median of 8.3 hours while its watchdog threshold was
 * three; the 2h05m outage of 26-27 December fell entirely between
 * two samples and was never reported.
 *
 * An open alert persists until something resolves it, and a
 * RESOLVED one is still counted for a day. Both survive a late
 * sample where a freshness reading does not.
 *
 * ABSENT IS A NOTE, NOT A FAILURE — for now, and not forever.
 * `watchdogCheckedAt` above treats absence as a failure because
 * that field has shipped, so its absence can only mean an older
 * Worker is live. These counts have NOT shipped to the read
 * lineage yet, and a check that fails over a field nobody has
 * deployed teaches people to ignore the check.
 *
 * When the web deploy carrying them is live, this branch should
 * become a failure for the same reason the other one is. Until
 * then the note is the honest form: it says the blind spot is
 * still there without pretending it is a fault.
 */
if (summary.openCriticalAlerts === undefined) {
  /*
   * These counts shipped to production on 27 December 2026 at
   * version 09a09a81, so their absence can now only mean an
   * OLDER Worker is live — a silent rollback, or a deploy that
   * reported success and uploaded nothing. The same rule
   * `watchdogCheckedAt` has always followed.
   */
  problems.push(
    "the summary carries no alert counts, so the live Worker predates 27 December." +
      " Something has rolled back, or a deploy that claimed success uploaded nothing.",
  );
} else {
  if (summary.openCriticalAlerts > 0) {
    problems.push(
      `${summary.openCriticalAlerts} CRITICAL fault(s) are open right now` +
        ` (${summary.openAlerts} open in total). The pipeline is telling us it is` +
        " not healthy. What they are is deliberately not published; read the alert" +
        " table.",
    );
  } else if (summary.openAlerts > 0) {
    console.log(`${summary.openAlerts} open warning(s) — not critical, not silent`);
  }

  /*
   * A fault that came and went. Not a failure on its own: things
   * recover, and emailing about a resolved incident every hour
   * for a day is how a channel gets muted. Printed so the run log
   * carries it when something else fails.
   */
  if (typeof summary.incidentsLastDay === "number" && summary.incidentsLastDay > 0) {
    console.log(
      `${summary.incidentsLastDay} incident(s) in the last 24h, resolved ones` +
        " included — this is the number that survives the gap between samples",
    );
  }
}

if (problems.length > 0) {
  console.error("\nPRODUCTION AUTOMATION IS NOT HEALTHY:");
  for (const p of problems) console.error(`  · ${p}`);
  console.error(
    "\nWhat to do: read docs/engineering/founder-checklist.md item 4, and" +
      " tools/catalog-watchdog/README.md for the two queries that say what" +
      " the watchdog itself has been doing.",
  );
  process.exit(1);
}

console.log("\nautomation heartbeat: healthy");
