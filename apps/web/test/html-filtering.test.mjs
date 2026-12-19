/*
 * THE STRIPPER, TESTED AGAINST THE WAYS HTML IS ACTUALLY WRITTEN.
 *
 * CodeQL found `js/bad-tag-filter` in the claims audit: the script and style
 * strippers matched only `</script>` with no whitespace, so `</script >`
 * slipped past and the stripper ran to the next closing tag — or to the end
 * of the document. In a tool whose whole job is deciding whether a page makes
 * a false commercial claim, that is not cosmetic:
 *
 *   under-stripping  script contents become "body text", so a phrase inside
 *                    JSON, analytics config or a framework payload is judged
 *                    as something the site SAYS — a fabricated finding
 *   over-stripping   real sentences between the real closing tag and the next
 *                    one vanish, so a claim that IS on the page is not seen —
 *                    exactly the silence of INC-0005 and INC-0006
 *
 * Both directions are tested here, with the variations a browser accepts and
 * a naive regex does not.
 *
 * ON PARSING PROPERLY. A standards-compliant parser would be better, and the
 * honest reason there is not one is that it means a dependency in a script
 * that runs against production and in CI, and the project's rule is that a
 * dependency arrives with a reason. The shape of the risk is bounded instead:
 * these tests pin the behaviour on the malformations that actually occur, and
 * the audit treats a page it cannot parse as UNKNOWN rather than clean. If a
 * third defect of this class appears, that is the reason, and the parser
 * should go in then.
 */

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';

/*
 * The functions under test are internal to the audit script, which has a
 * top-level `main()` and exits. Rather than restructure a working tool to
 * make it importable — and risk the tool to serve the test — the regexes are
 * read FROM the script, so this test cannot pass against a different pattern
 * than the one that ships. If the script's text changes shape, this fails
 * loudly rather than quietly testing a copy.
 */
const SCRIPT = readFileSync(
  fileURLToPath(new URL('../scripts/audit-live-claims.mjs', import.meta.url)),
  'utf8',
);

function stripperFromScript() {
  const body = /function stripTags\(html\) \{([\s\S]*?)\n\}/.exec(SCRIPT);
  assert.ok(body, 'stripTags not found in audit-live-claims.mjs — this test is testing nothing');
  // eslint-disable-next-line no-new-func
  return new Function('html', `return html${body[1].trim().replace(/^return html/, '')}`);
}

const strip = stripperFromScript();
const text = (html) => strip(html).replace(/\s+/g, ' ').trim();

/* ------------------------------------------------------------ whitespace */

test('a closing tag with whitespace still closes the block', () => {
  for (const close of ['</script>', '</script >', '</script\t>', '</script\n>', '</script   >']) {
    const html = `<p>before</p><script>var claim = "no merchant is connected";${close}<p>after</p>`;
    const out = text(html);
    assert.equal(out, 'before after', `${JSON.stringify(close)} did not close the script`);
    assert.ok(
      !out.includes('no merchant is connected'),
      `${JSON.stringify(close)} leaked script contents into the judged text`,
    );
  }
});

test('and the same for style', () => {
  for (const close of ['</style>', '</style >', '</style\n >']) {
    const html = `<p>before</p><style>.prelaunch{color:red}${close}<p>after</p>`;
    assert.equal(text(html), 'before after', `${JSON.stringify(close)} did not close the style`);
  }
});

/* ------------------------------------------------------------------ case */

test('TAG NAMES ARE CASE-INSENSITIVE, because HTML is', () => {
  const cases = [
    '<SCRIPT>var x = "no live data source";</SCRIPT>',
    '<Script>var x = "no live data source";</Script >',
    '<script>var x = "no live data source";</SCRIPT>',
    '<STYLE>.a{}</style>',
  ];
  for (const inner of cases) {
    const out = text(`<p>before</p>${inner}<p>after</p>`);
    assert.equal(out, 'before after', `case variant not handled: ${inner}`);
    assert.ok(!out.includes('no live data source'), `case variant leaked: ${inner}`);
  }
});

/* ------------------------------------------------------------ attributes */

test('attributes on the opening tag do not break the match', () => {
  const html =
    '<p>before</p><script type="application/json" nonce="abc123" defer>' +
    '{"status":"pre-launch"}</script><p>after</p>';
  const out = text(html);
  assert.equal(out, 'before after');
  assert.ok(!out.includes('pre-launch'), 'a JSON payload was judged as page copy');
});

test('a > inside an attribute value does not end the tag early', () => {
  // The stripper's `[^>]*` stops at the first >. This documents the limit
  // honestly: the opening tag ends early, and the leftover is dropped by the
  // generic tag strip rather than surfacing as text.
  const out = text('<p>before</p><script data-q="a > b">var x = 1;</script><p>after</p>');
  assert.ok(!out.includes('var x'), 'script body leaked when an attribute contained >');
});

/* -------------------------------------------------------------- unclosed */

test('AN UNCLOSED SCRIPT MUST NOT SWALLOW THE REST OF THE PAGE', () => {
  /*
   * The over-stripping direction, and the dangerous one: if a page has an
   * unclosed <script> and the stripper eats everything after it, every claim
   * below that point becomes invisible and the audit reports clean.
   */
  const html = '<p>visible claim</p><script>var x = 1;<p>claim below an unclosed script</p>';
  const out = text(html);
  assert.ok(out.includes('visible claim'), 'text before an unclosed script was lost');
  assert.ok(
    out.includes('claim below an unclosed script'),
    'TEXT AFTER AN UNCLOSED SCRIPT WAS SWALLOWED — a claim there would never be seen',
  );
});

test('two script blocks are both removed, not merged', () => {
  const html = '<p>a</p><script>one</script ><p>middle claim</p><script >two</script><p>b</p>';
  const out = text(html);
  assert.equal(out, 'a middle claim b');
  assert.ok(!out.includes('one') && !out.includes('two'), 'script contents survived');
});

/* --------------------------------------------------------------- comments */

test('a commented-out claim is not a claim', () => {
  const out = text('<p>real</p><!-- <p>no affiliate partnership</p> --><p>also real</p>');
  assert.equal(out, 'real also real');
  assert.ok(!out.includes('no affiliate partnership'));
});

test('a comment containing a closing tag does not confuse the stripper', () => {
  const out = text('<p>a</p><!-- </script> --><p>b</p><script>x</script><p>c</p>');
  assert.equal(out, 'a b c');
});

/* ----------------------------------------------- the audit still agrees */

test('every closing-tag matcher in the audit tolerates whitespace', () => {
  /*
   * stripTags is not the only place a closing tag is matched — title, footer,
   * header, nav and the JSON-LD extractor each have one, and each was fixed
   * in the same change. A new matcher added without the tolerance is the
   * defect returning, so the rule is checked across the file.
   */
  const closings = [...SCRIPT.matchAll(/<\\\/([a-z]+)([^/]*?)>/gi)];
  assert.ok(closings.length >= 5, 'expected several closing-tag matchers in the audit script');
  const naive = closings.filter((m) => !m[2].includes('\\s*'));
  assert.deepEqual(
    naive.map((m) => m[0]),
    [],
    'these closing-tag matchers reject whitespace, which is the CodeQL defect again',
  );
});
