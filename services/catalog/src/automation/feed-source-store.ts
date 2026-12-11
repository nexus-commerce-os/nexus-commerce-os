/*
 * FEED SOURCES, READ FROM AND WRITTEN BACK TO D1.
 *
 * The scheduler already works against any `OfferStore`, and `D1OfferStore` is
 * one — so connecting it to D1 is not about the scheduler. It is about the two
 * things it took from somewhere else: WHICH sources exist, and what it
 * remembered about each one between runs.
 *
 * Both now live in `catalog_feed_source`, which means a source can be added,
 * paused or disabled WITHOUT A DEPLOY. That is the point: an operator who has
 * to ship code to stop a misbehaving feed will instead leave it running.
 *
 * TWO SEPARATE OFF SWITCHES, deliberately. `enabled` is configuration — this
 * source is not ready, or is being set up. `paused` is an operator action with
 * a reason and a timestamp — this source WAS running and someone stopped it.
 * Collapsing them into one boolean loses the question an incident review
 * always asks: was this off on purpose, and who turned it off?
 */
import type { FeedSource } from '../retrieval/feed-source';
import type { CatalogEnvironment } from './catalog-store';
import type { FeedValidators } from '../retrieval/retrieve';
import type { SourceState, SourceStateStore } from '../retrieval/scheduler';
import type { D1Like, D1PreparedStatement } from '../store/d1/d1-client';
import { fromInt, toInt } from '../store/d1/d1-client';
import { configFingerprint, type FingerprintedConfig } from './config-fingerprint.js';

export interface FeedSourceRow extends FeedSource {
  /** Operator pause, separate from `enabled`. */
  readonly paused: boolean;
  readonly pausedReason: string | null;
  readonly pausedAt: string | null;
  readonly lastSuccessAt: string | null;
  readonly lastAttemptAt: string | null;
  readonly validators: FeedValidators;
}

const text = (value: unknown): string | null =>
  value === null || value === undefined ? null : String(value);

function toRow(row: Record<string, unknown>): FeedSourceRow {
  const authKind = text(row.auth_kind);
  const authDetail = text(row.auth_detail);

  return {
    id: String(row.id),
    merchantId: String(row.merchant_id),
    transport: String(row.transport) as FeedSource['transport'],
    url: String(row.url),
    format: String(row.format) as FeedSource['format'],
    schedule: {
      everyMinutes: Number(row.every_minutes),
      ...(row.min_interval_minutes === null || row.min_interval_minutes === undefined
        ? {}
        : { minIntervalMinutes: Number(row.min_interval_minutes) }),
    },
    credentialRef: text(row.credential_ref),
    auth: toAuth(authKind, authDetail),
    // Carried whole as well as interpreted: `toAuth` reads the one field a
    // given auth kind needs, and an API transport needs the rest of it.
    ...(authDetail === null ? {} : { providerDetail: authDetail }),
    enabled: fromInt(row.enabled),
    paused: fromInt(row.paused),
    pausedReason: text(row.paused_reason),
    pausedAt: text(row.paused_at),
    lastSuccessAt: text(row.last_success_at),
    lastAttemptAt: text(row.last_attempt_at),
    validators: {
      ...(text(row.etag) === null ? {} : { etag: String(row.etag) }),
      ...(text(row.last_modified) === null ? {} : { lastModified: String(row.last_modified) }),
      ...(text(row.payload_sha256) === null ? {} : { sha256: String(row.payload_sha256) }),
    },
  };
}

function toAuth(kind: string | null, detail: string | null): FeedSource['auth'] {
  switch (kind) {
    case 'bearer':
      return { kind: 'bearer' };
    case 'basic':
      // Without a username there is nothing to send; treating it as `none`
      // would quietly make an authenticated source anonymous.
      return detail === null ? { kind: 'none' } : { kind: 'basic', username: detail };
    case 'query':
      return detail === null ? { kind: 'none' } : { kind: 'query', parameter: detail };
    case 'none':
    default:
      return { kind: 'none' };
  }
}

/** Reads the fingerprinted fields off a feed-source row, whatever else it holds. */
function fingerprintedConfig(row: Record<string, unknown>): FingerprintedConfig {
  return {
    transport: String(row.transport ?? ''),
    url: String(row.url ?? ''),
    format: String(row.format ?? ''),
    authKind: text(row.auth_kind),
    authDetail: text(row.auth_detail),
    credentialRef: text(row.credential_ref),
  };
}

export class D1FeedSourceStore implements SourceStateStore {
  constructor(private readonly db: D1Like) {}

  /** Every source, whatever its state. For the dashboard. */
  async all(): Promise<readonly FeedSourceRow[]> {
    const out = await this.db
      .prepare(`SELECT * FROM catalog_feed_source ORDER BY merchant_id, id`)
      .all<Record<string, unknown>>();
    return out.results.map(toRow);
  }

  /**
   * The sources a cycle may actually run: enabled AND not paused.
   *
   * Filtered in SQL rather than in the loop, so a paused source costs no
   * retrieval, no credential lookup and no quota — and so the filter cannot be
   * forgotten by a caller.
   */
  async runnable(
    environment: CatalogEnvironment = 'development',
  ): Promise<readonly FeedSourceRow[]> {
    const out = await this.db
      .prepare(
        `SELECT * FROM catalog_feed_source
          WHERE enabled = 1 AND paused = 0
          ORDER BY merchant_id, id`,
      )
      .all<Record<string, unknown>>();
    const rows = out.results.map(toRow);
    return environment === 'production' ? rows.filter((row) => !isFixtureSource(row)) : rows;
  }

  /**
   * Fixture sources, which must never run in production.
   *
   * THE TRANSPORT IS NOT ENOUGH. `transport: 'fixture'` is already refused
   * outside tests — it reads a local file — but a fixture served over https is
   * an ordinary https source, and copying that row into the production
   * database would publish invented products on the live site.
   *
   * So the id and the merchant id are checked too. The convention that a
   * fixture announces itself in its own id is already enforced when a source
   * is validated; this is the place it is RELIED ON.
   */
  async fixtureSources(): Promise<readonly FeedSourceRow[]> {
    return (await this.all()).filter(isFixtureSource);
  }

  /* ───────────────── the SourceStateStore contract ───────────────── */

  async get(sourceId: string): Promise<SourceState | undefined> {
    const row = await this.db
      .prepare(
        `SELECT last_success_at, etag, last_modified, payload_sha256, config_fingerprint,
                transport, url, format, auth_kind, auth_detail, credential_ref
           FROM catalog_feed_source WHERE id = ?`,
      )
      .bind(sourceId)
      .first<Record<string, unknown>>();
    if (!row) return undefined;

    const lastSuccess = text(row.last_success_at);

    /*
     * THE VALIDATORS ARE WITHHELD WHEN THE CONFIGURATION HAS MOVED.
     *
     * ETag, Last-Modified and the payload digest all describe the REMOTE
     * DOCUMENT. None of them moves when we change how we read it, so a skip
     * based on them skips cycles that would now produce a different result —
     * which is exactly what happened when the CJ publisher id was added and
     * 218 products kept their untracked links.
     *
     * Withholding them here is the whole fix. The caller then makes an
     * unconditional request and cannot match the stored digest, so every
     * later stage behaves as it does for a feed that genuinely changed, with
     * no stage needing to know that configuration was the reason.
     */
    const current = configFingerprint(fingerprintedConfig(row));
    const stored = text(row.config_fingerprint);
    const reread = stored !== current;

    const validators: FeedValidators = reread
      ? {}
      : {
          ...(text(row.etag) === null ? {} : { etag: String(row.etag) }),
          ...(text(row.last_modified) === null ? {} : { lastModified: String(row.last_modified) }),
          ...(text(row.payload_sha256) === null ? {} : { sha256: String(row.payload_sha256) }),
        };

    return {
      lastSuccessAt: lastSuccess === null ? null : new Date(lastSuccess),
      validators,
    };
  }

  /**
   * The configuration this source would be read under right now.
   *
   * Read back from the row rather than passed in, so the fingerprint can
   * never describe a configuration different from the one in the database.
   */
  private async currentFingerprint(sourceId: string): Promise<string | null> {
    const row = await this.db
      .prepare(
        `SELECT transport, url, format, auth_kind, auth_detail, credential_ref
           FROM catalog_feed_source WHERE id = ?`,
      )
      .bind(sourceId)
      .first<Record<string, unknown>>();
    return row ? configFingerprint(fingerprintedConfig(row)) : null;
  }

  /**
   * Persists what the cycle learned.
   *
   * COALESCE on the validators, not assignment. A 304 means "unchanged", and
   * the scheduler reports it with no new ETag — overwriting the stored one
   * with NULL would make the NEXT request unconditional, so the saving that
   * conditional requests exist for would evaporate after the first 304.
   */
  async set(sourceId: string, state: SourceState): Promise<void> {
    const validators = state.validators ?? {};
    /*
     * ASSIGNED, not COALESCEd, unlike the validators above it.
     *
     * The validators are coalesced because a 304 carries no new ETag and
     * overwriting the stored one with NULL would make the next request
     * unconditional. The fingerprint is the opposite case: it is read from
     * the row we are about to mark as successfully read, and the ONE thing it
     * must do is move. Coalescing it would leave the old configuration's
     * fingerprint in place and re-read the feed on every cycle forever.
     */
    const fingerprint = await this.currentFingerprint(sourceId);
    await this.db
      .prepare(
        `UPDATE catalog_feed_source
            SET last_success_at    = COALESCE(?, last_success_at),
                etag               = COALESCE(?, etag),
                last_modified      = COALESCE(?, last_modified),
                payload_sha256     = COALESCE(?, payload_sha256),
                config_fingerprint = ?
          WHERE id = ?`,
      )
      .bind(
        state.lastSuccessAt === null ? null : state.lastSuccessAt.toISOString(),
        validators.etag ?? null,
        validators.lastModified ?? null,
        validators.sha256 ?? null,
        fingerprint,
        sourceId,
      )
      .run();
  }

  /** Every attempt, successful or not. This is what "last seen trying" means. */
  async recordAttempt(sourceId: string, at: string): Promise<void> {
    await this.db
      .prepare('UPDATE catalog_feed_source SET last_attempt_at = ? WHERE id = ?')
      .bind(at, sourceId)
      .run();
  }

  /* ───────────────────────── operator actions ───────────────────────── */

  /**
   * Pausing REQUIRES a reason — the schema enforces it too
   * (`CHECK (paused = 0 OR paused_reason IS NOT NULL)`). An unexplained pause
   * is the thing nobody can safely undo six weeks later.
   */
  async pause(sourceId: string, reason: string, at: string): Promise<void> {
    if (reason.trim() === '') {
      throw new TypeError(
        'pausing a source needs a reason; an unexplained pause cannot be undone safely',
      );
    }
    await this.db
      .prepare(
        `UPDATE catalog_feed_source SET paused = 1, paused_reason = ?, paused_at = ? WHERE id = ?`,
      )
      .bind(reason, at, sourceId)
      .run();
  }

  async resume(sourceId: string): Promise<void> {
    await this.db
      .prepare(
        `UPDATE catalog_feed_source SET paused = 0, paused_reason = NULL, paused_at = NULL WHERE id = ?`,
      )
      .bind(sourceId)
      .run();
  }

  async setEnabled(sourceId: string, enabled: boolean): Promise<void> {
    await this.db
      .prepare('UPDATE catalog_feed_source SET enabled = ? WHERE id = ?')
      .bind(toInt(enabled), sourceId)
      .run();
  }

  /** Upserts a source definition. Used by onboarding and by tests. */
  async upsert(source: FeedSourceRow): Promise<void> {
    const statements: D1PreparedStatement[] = [
      this.db
        .prepare(
          `INSERT INTO catalog_feed_source
             (id, merchant_id, transport, url, format, every_minutes, min_interval_minutes,
              credential_ref, auth_kind, auth_detail, enabled, paused, paused_reason, paused_at,
              last_success_at, last_attempt_at, etag, last_modified, payload_sha256)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
           ON CONFLICT (id) DO UPDATE SET
             merchant_id = excluded.merchant_id,
             transport = excluded.transport,
             url = excluded.url,
             format = excluded.format,
             every_minutes = excluded.every_minutes,
             min_interval_minutes = excluded.min_interval_minutes,
             credential_ref = excluded.credential_ref,
             auth_kind = excluded.auth_kind,
             auth_detail = excluded.auth_detail,
             enabled = excluded.enabled`,
        )
        .bind(
          source.id,
          source.merchantId,
          source.transport,
          source.url,
          source.format,
          source.schedule.everyMinutes,
          source.schedule.minIntervalMinutes ?? null,
          source.credentialRef,
          source.auth?.kind ?? 'none',
          authDetailOf(source),
          toInt(source.enabled),
          toInt(source.paused),
          source.pausedReason,
          source.pausedAt,
          source.lastSuccessAt,
          source.lastAttemptAt,
          source.validators.etag ?? null,
          source.validators.lastModified ?? null,
          source.validators.sha256 ?? null,
        ),
    ];
    await this.db.batch(statements);
  }
}

/*
 * WHAT GOES IN THE `auth_detail` COLUMN, and why it needs deciding.
 *
 * The column holds ONE value with three possible meanings: a basic-auth
 * username, a query-parameter name, or a provider's non-secret identifiers
 * (for CJ, the company id, the ad id and the publisher id).
 *
 * `upsert` used to write only the first two — `providerDetail` was dropped on
 * the floor. A CJ source configured through this method would silently lose
 * the identifiers that decide WHICH feed is fetched and whose links the
 * products carry, and the loss would show up as an empty catalogue or
 * untracked links rather than as an error. It went unnoticed because the one
 * CJ source in production was configured by hand with SQL, so this path never
 * ran for it.
 *
 * Both at once is REFUSED rather than resolved by precedence: one column
 * cannot mean two things, and quietly preferring one of them is how a source
 * ends up fetching with a configuration nobody wrote down.
 */
function authDetailOf(source: {
  readonly auth?: FeedSource['auth'];
  readonly providerDetail?: string;
}): string | null {
  const fromAuth =
    source.auth === undefined
      ? null
      : source.auth.kind === 'basic'
        ? source.auth.username
        : source.auth.kind === 'query'
          ? source.auth.parameter
          : null;

  const provider = source.providerDetail ?? null;
  if (provider !== null && fromAuth !== null) {
    throw new Error(
      `a feed source cannot carry both providerDetail and ${source.auth?.kind} auth detail: ` +
        `auth_detail holds one value and they mean different things`,
    );
  }
  return provider ?? fromAuth;
}

/** Whether a source is a fixture, by transport OR by naming convention. */
export function isFixtureSource(source: {
  id: string;
  merchantId: string;
  transport: string;
}): boolean {
  return (
    source.transport === 'fixture' ||
    source.id.startsWith('fixture-') ||
    source.merchantId.startsWith('fixture-')
  );
}
