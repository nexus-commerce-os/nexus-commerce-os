/*
 * A COPY, DELIBERATELY. The same file exists at tools/scripts/lib on `main`,
 * which is a different lineage of this repository: `main` carries the
 * catalogue pipeline and its two scheduled Workers, this branch carries the
 * website. They share no files, so the lock that serialises deploys has to
 * exist on both sides of that split — and it is the same lock, because it is
 * one row in one production database, which is the only place all the
 * deployers can see each other.
 *
 * If you change the SQL here, change it there. The tests on both sides execute
 * these strings against a real SQL engine, so a divergence shows up as a
 * failing test rather than as two incompatible locks.
 *
 * THE LOCK AND THE LEDGER — as SQL strings, so the thing the tests exercise is
 * the thing production runs.
 *
 * Why strings and not the D1 adapter: this runs from a shell during a deploy,
 * where the only route to the production database is `wrangler d1 execute`,
 * which takes a command and no bound parameters. So every value is checked
 * against a pattern that cannot contain a quote BEFORE it reaches the SQL, and
 * a value that fails the pattern throws rather than being escaped. Escaping is
 * a thing you get wrong once; refusing is not.
 *
 * The lock is a single UPSERT with a WHERE on the update. SQLite applies it
 * atomically, so two deployers racing produce exactly one `changes = 1` and one
 * `changes = 0`. Nothing here depends on reading-then-writing, which is the
 * shape that caused INC-0004.
 */
import { randomBytes } from 'node:crypto';

const PATTERNS = {
  worker: /^[a-z][a-z0-9-]{0,48}$/,
  sha: /^[0-9a-f]{40}$/,
  digest: /^[0-9a-f]{64}$/,
  branch: /^[A-Za-z0-9._\/-]{1,64}$/,
  timestamp: /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/,
  version: /^[0-9a-f-]{1,64}$/,
  /*
   * `unknown` BELONGS HERE, AND LEAVING IT OUT ABORTED A DEPLOY.
   *
   * Three words were enough while a deploy could only be starting, live or
   * broken. It cannot: deploy-cf.mjs asks Cloudflare which commit the live
   * version was built from, and that question has a fourth answer — the read
   * failed, so the script learned nothing. It writes `unknown` for that, with
   * its own comment saying `unknown` is not `activated` and not `failed`, and
   * the production D1 CHECK on catalog_deployment has accepted
   * started|activated|failed since migration 0012.
   *
   * This validator was the only place that had not been told. On 20 December
   * a tag read failed mid-deploy and the run died HERE, in the ledger, with
   * `refusing unsafe outcome value: "unknown"` — a safety check refusing the
   * exact word its own database, its own schema and its own caller had agreed
   * on. Nothing shipped, which is the right outcome for the wrong reason: the
   * deploy did not stop because it was unsafe, it stopped because two halves
   * of this repository disagreed about a word.
   *
   * The same drift as INC-0007: a lesson learned on the pipeline lineage,
   * never carried to the web lineage, because the branches share no files.
   */
  outcome: /^(?:started|activated|failed|unknown)$/,
  holder: /^deploy-[0-9a-f]{10}$/,
  /** Free-ish text, but still no quotes, newlines or backslashes. */
  safeText: /^[A-Za-z0-9 ._@:;,=+()\/-]{1,200}$/,
};

/** Throws on anything that could change the shape of the SQL it lands in. */
export function checked(kind, value) {
  const pattern = PATTERNS[kind];
  if (!pattern) throw new Error(`unknown value kind: ${kind}`);
  if (typeof value !== 'string' || !pattern.test(value)) {
    throw new Error(`refusing unsafe ${kind} value: ${JSON.stringify(value)}`);
  }
  return value;
}

/** Nulls stay null; everything else must pass. */
function checkedOrNull(kind, value) {
  return value === null || value === undefined ? 'NULL' : `'${checked(kind, value)}'`;
}

/*
 * WHO HOLDS THE LOCK — AND DELIBERATELY NOT WHO THAT IS.
 *
 * The first version of this built the holder out of the environment: the
 * Windows user name, the machine name, the CI run id. Code scanning called
 * that what it is — process-environment values written to a log and, worse,
 * into a shared production table. Three deployers can read
 * `catalog_deployment`, and a user name in it is personal data that the
 * deployment record has no need for.
 *
 * What the lock actually needs is weaker than identity: a value unique to this
 * attempt, so the holder can release its own lock and nobody else's. A random
 * id does that, and the question a blocked deployer really asks — "since when,
 * and when does the lease expire?" — is answered by the row's timestamps. The
 * question "which commit went out?" is answered by `git_sha`, which is the
 * provenance that matters.
 *
 * It is also unquotable by construction rather than by escaping: the pattern
 * admits nothing but a literal prefix, a hyphen and hex.
 */
export function newDeployerId() {
  return `deploy-${randomBytes(5).toString('hex')}`;
}

export const LOCK_TTL_MINUTES = 20;

export function expiryFrom(nowIso, minutes = LOCK_TTL_MINUTES) {
  checked('timestamp', nowIso);
  return new Date(Date.parse(nowIso) + minutes * 60_000).toISOString();
}

/**
 * Take the lock, or take it over if the previous holder's lease has expired.
 * `changes = 1` means it is ours; `changes = 0` means somebody else is
 * deploying this Worker right now and we must not.
 */
export function acquireLockSql({ worker, holder, now, expires }) {
  return (
    `INSERT INTO catalog_deployment_lock (worker, holder, acquired_at, expires_at) ` +
    `VALUES ('${checked('worker', worker)}', '${checked('holder', holder)}', ` +
    `'${checked('timestamp', now)}', '${checked('timestamp', expires)}') ` +
    `ON CONFLICT(worker) DO UPDATE SET holder = excluded.holder, ` +
    `acquired_at = excluded.acquired_at, expires_at = excluded.expires_at ` +
    `WHERE catalog_deployment_lock.expires_at <= excluded.acquired_at`
  );
}

/** Only the holder can release it, so a late finisher cannot free someone else's lock. */
export function releaseLockSql({ worker, holder }) {
  return (
    `DELETE FROM catalog_deployment_lock WHERE worker = '${checked('worker', worker)}' ` +
    `AND holder = '${checked('holder', holder)}'`
  );
}

export function lockHolderSql(worker) {
  return (
    `SELECT holder, acquired_at, expires_at FROM catalog_deployment_lock ` +
    `WHERE worker = '${checked('worker', worker)}'`
  );
}

/** Requirement 7: the full sha, the artifact digest, the version, the time, the rollback target. */
export function recordDeploymentSql(row) {
  return (
    `INSERT INTO catalog_deployment ` +
    `(worker, git_sha, shipping_branch, artifact_digest, worker_version, rollback_target, ` +
    `holder, recorded_at, outcome, detail) VALUES (` +
    `'${checked('worker', row.worker)}', ` +
    `'${checked('sha', row.gitSha)}', ` +
    `'${checked('branch', row.branch)}', ` +
    `'${checked('digest', row.artifactDigest)}', ` +
    `${checkedOrNull('version', row.workerVersion)}, ` +
    `${checkedOrNull('version', row.rollbackTarget)}, ` +
    `'${checked('holder', row.holder)}', ` +
    `'${checked('timestamp', row.recordedAt)}', ` +
    `'${checked('outcome', row.outcome)}', ` +
    `${checkedOrNull('safeText', row.detail)})`
  );
}

export function lastDeploymentsSql(worker, limit = 5) {
  const n = Number.isInteger(limit) && limit > 0 && limit <= 50 ? limit : 5;
  return (
    `SELECT worker, git_sha, worker_version, rollback_target, recorded_at, outcome ` +
    `FROM catalog_deployment WHERE worker = '${checked('worker', worker)}' ` +
    `ORDER BY id DESC LIMIT ${n}`
  );
}
