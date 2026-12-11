/*
 * THE CONFIGURATION FINGERPRINT.
 *
 * Distinct from the catalogue fingerprint in ../publication/fingerprint.ts,
 * and asking a different question. That one asks "would publishing produce
 * the same catalogue?" — this one asks "are we still reading this feed the
 * same way?"
 *
 * It exists because the three validators a feed source stores — ETag,
 * Last-Modified, a digest of the payload — all describe the REMOTE DOCUMENT.
 * None of them moves when our own configuration changes, so a skip based on
 * them will happily skip a cycle that would now produce a different result.
 *
 * MEASURED, NOT IMAGINED. Adding the CJ publisher id — the thing that turns a
 * product link into a tracking link, which is to say the thing that makes the
 * site earn anything — changed nothing. The feed was unchanged, the digest
 * matched, the cycle skipped, and all 218 products kept their untracked
 * links. The repair was an UPDATE clearing the three validators by hand.
 *
 * WHAT GOES IN, and the test is strict: does changing this field change how
 * the feed is fetched, parsed or turned into offers? If yes it belongs here,
 * because a cycle must re-run when it changes. If no it must stay out, or
 * every cosmetic edit forces a pointless re-import.
 *
 * WHAT STAYS OUT, deliberately:
 *
 *   · THE CREDENTIAL ITSELF. Only its name is here. A fingerprint is stored
 *     in a config row, and config rows end up in backups, tickets and
 *     dashboards — the same reason the row holds `credential_ref` and not the
 *     secret. Rotating a token behind an unchanged name does not change how
 *     the feed is read, so nothing is lost by leaving it out.
 *   · `providerDetail`. It is DERIVED from `auth_detail`, which is already
 *     here — no column stores it separately. Fingerprinting it would have
 *     meant SELECTing a `provider_detail` column that does not exist, which
 *     is how this was caught: the typechecker cannot see inside a SQL string,
 *     so without the check it would have failed on the first real cycle.
 *   · `enabled` and `paused`. A paused source is not fetched at all; that is
 *     a different mechanism and resuming should not force a re-import.
 *   · scheduling — `every_minutes`, `min_interval_minutes`. They decide WHEN
 *     a cycle runs, never what it produces.
 *   · everything observational: last_success_at, failure counters, the
 *     validators themselves. Hashing those would make the fingerprint differ
 *     on every cycle, which is the same as having no skip at all.
 */
import { createHash } from 'node:crypto';

/**
 * Bumped when the code that reads a feed changes in a way that could produce
 * different offers from identical bytes — the delimited parser, the archive
 * reader, the CJ renderer, the offer mapping.
 *
 * It is a VERSION, not a hash of the source: hashing the code would re-import
 * every feed on every unrelated refactor, and the point is to re-import when
 * the result could differ, not when a comment moves.
 *
 * 1 — first version to carry a fingerprint at all.
 */
export const PROCESSOR_VERSION = 1;

/** The fields of a feed source that change what reading it produces. */
export interface FingerprintedConfig {
  readonly transport: string;
  readonly url: string;
  readonly format: string;
  readonly authKind?: string | null;
  /**
   * Provider identifiers — for CJ, the company, the ad and the publisher id.
   * Never a secret: the secret is named by `credentialRef`.
   */
  readonly authDetail?: string | null;
  readonly credentialRef?: string | null;
}

/**
 * Lower-case hex sha256 over a canonical rendering of the configuration.
 *
 * The rendering is explicit and ORDERED rather than `JSON.stringify` of the
 * whole object: a fingerprint that depends on key order, or that silently
 * absorbs whatever field someone adds to the row later, is a fingerprint
 * nobody can reason about. A new field that matters has to be added here on
 * purpose — and the test in config-fingerprint.test.mjs fails until it is.
 */
export function configFingerprint(config: FingerprintedConfig): string {
  const parts = [
    `processor=${PROCESSOR_VERSION}`,
    `transport=${config.transport}`,
    `url=${config.url}`,
    `format=${config.format}`,
    `authKind=${config.authKind ?? ''}`,
    `authDetail=${config.authDetail ?? ''}`,
    `credentialRef=${config.credentialRef ?? ''}`,
  ];
  /*
   * A newline separator with the values escaped, so that a value containing
   * the separator cannot forge a different field. Without this, a url ending
   * in "\nformat=tsv" and a genuinely different format would hash alike.
   */
  const canonical = parts
    .map((part) => part.replace(/\\/g, '\\\\').replace(/\n/g, '\\n'))
    .join('\n');
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
