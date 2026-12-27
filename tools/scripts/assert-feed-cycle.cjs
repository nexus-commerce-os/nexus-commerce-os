#!/usr/bin/env node
/*
 * WHAT THE SCHEDULED FEED CYCLE ACTUALLY DID, asserted from its own logs.
 *
 * A file rather than a `node -e` argument. On 27 December 2026 the heartbeat
 * workflow shipped an inline script whose comment contained an apostrophe,
 * which ended the single-quoted shell string and left node with a truncated
 * program — a monitor that could not start, past every green gate. This
 * script had no apostrophe and therefore still worked, which is luck and not
 * a design. See INC-0017 and tools/scripts/heartbeat-check.mjs.
 *
 * Run from services/catalog, where the cycle logs are written.
 */
const fs = require("fs");
const read = (f) => fs.readFileSync(f, "utf8").split("\n")
  .filter(Boolean).filter((l) => l.startsWith("{"))
  .map((l) => JSON.parse(l));
const source = (lines) => lines.find((l) => l.event === "sync.source");
const finish = (lines) => lines.find((l) => l.event === "sync.finish");

const c1 = read("cycle1.log"), c2 = read("cycle2.log"), c3 = read("cycle3.log");
const fail = (m) => { console.error("::error::" + m); process.exitCode = 1; };

const s1 = source(c1);
if (!s1 || s1.outcome !== "imported") fail("cycle 1 did not import: " + JSON.stringify(s1));
if (s1.added !== 25) fail("cycle 1 created " + s1.added + " products, expected 25");

const s2 = source(c2);
if (!s2 || s2.outcome !== "unchanged") fail("cycle 2 was not refused as unchanged: " + JSON.stringify(s2));

const s3 = source(c3);
if (!s3 || s3.outcome !== "imported") fail("cycle 3 did not import the changed feed");
if (s3.updated < 25) fail("cycle 3 updated " + s3.updated + " offers, expected at least 25");
if (s3.added !== 1) fail("cycle 3 added " + s3.added + " products, expected 1");

for (const [name, lines] of [["1", c1], ["2", c2], ["3", c3]]) {
  const f = finish(lines);
  if (!f) fail("cycle " + name + " produced no sync.finish line");
  else if (f.failed !== 0) fail("cycle " + name + " reported " + f.failed + " failed sources");
}
if (process.exitCode) throw new Error("scheduled pipeline assertions failed");
console.log("scheduled pipeline: 25 created, re-run refused as unchanged, 25+ updated and 1 added on change");
