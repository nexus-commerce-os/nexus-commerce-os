/*
 * SLICING A SOURCE FILE FOR AN ASSERTION, DONE ONCE.
 *
 * Three test files had grown their own copy of this, and the copies failed
 * in the same way twice: `slice(indexOf(a), indexOf(b))` finds `b` from the
 * START of the file, so an end anchor that also appears ABOVE the block
 * yields an empty or inverted slice — and an empty haystack is the quietest
 * way for a source-reading test to assert nothing at all.
 *
 * `between` searches for the end anchor AFTER the start, and both anchors
 * are asserted, so a rename breaks the test loudly instead of silently
 * passing over nothing.
 */
import assert from 'node:assert/strict';

export function between(startAnchor, endAnchor, haystack) {
  const start = haystack.indexOf(startAnchor);
  assert.notEqual(start, -1, `start anchor not found: ${startAnchor}`);
  const end = haystack.indexOf(endAnchor, start + startAnchor.length);
  assert.notEqual(end, -1, `end anchor not found after start: ${endAnchor}`);
  return haystack.slice(start, end);
}

/**
 * The source with comments removed.
 *
 * Any assertion that FORBIDS a pattern must run against this. A forbidden
 * pattern is exactly what the comment explaining the ban will quote, so
 * scanning raw source makes the explanation fail the test, and the only ways
 * out are to delete the explanation or weaken the rule. That has happened
 * four times in this directory.
 */
export function stripComments(source) {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}
