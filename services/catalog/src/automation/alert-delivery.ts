/*
 * ALERT DELIVERY — the half that was missing.
 *
 * `catalog_alert` has held a `notified_at` column since migration 0009, and
 * `runWatchdog` has always cleared it when it raises an episode. Nothing ever
 * read it. The watchdog's README said that "configuring a destination later is
 * a secret and not a rewrite", and that was not true: with no sender, setting
 * a secret would have done nothing at all. This file is what makes the sentence
 * true.
 *
 * It is the same failure this project keeps meeting from different directions
 * — INC-0002 recorded a feed failure where nothing read it, and the deployment
 * ledger recorded two live Workers as failed. Detection without delivery is a
 * diary, not an alarm.
 *
 * WHAT IT DOES NOT DO, stated here rather than discovered later:
 *
 *   - It does not page anyone. A webhook POST is as far as this goes; whether
 *     the other end rings a phone is the destination's business.
 *   - It does not send recovery notices. Knowing a fault cleared is genuinely
 *     useful, and it needs a second piece of state to avoid sending the same
 *     recovery every hour forever. That state has not been added, because one
 *     more column to serve a nicety is how a small thing becomes architecture.
 *     Recovery is visible in the table; it is not pushed.
 *   - It does not retry. The watchdog runs hourly, and an undelivered episode
 *     stays undelivered in the table, so the next run tries again by itself.
 */

/*
 * The same structural shape the watchdog uses. Declared here rather than
 * imported, because `Db` is private to watchdog.ts and widening a module's
 * surface to save six lines is a bad trade.
 */
interface Db {
  prepare(sql: string): {
    bind(...values: unknown[]): {
      all<T>(): Promise<{ results: T[] }>;
      run(): Promise<unknown>;
    };
    all<T>(): Promise<{ results: T[] }>;
    run(): Promise<unknown>;
  };
}

/** An alert episode that has not been delivered anywhere yet. */
export interface UndeliveredAlert {
  readonly key: string;
  readonly kind: string;
  readonly severity: string;
  readonly firstSeenAt: string;
  readonly seenCount: number;
  readonly detail: string;
}

export interface DeliveryOutcome {
  /** 'sent' | 'nothing-to-send' | 'no-destination' | 'refused' | 'failed' */
  readonly status: 'sent' | 'nothing-to-send' | 'no-destination' | 'refused' | 'failed';
  readonly delivered: readonly string[];
  readonly detail: string;
}

/** What a destination receives. Deliberately plain JSON, not any one vendor's shape. */
export interface AlertPayload {
  readonly site: string;
  readonly at: string;
  readonly severity: 'critical' | 'warning';
  readonly count: number;
  readonly alerts: readonly {
    readonly key: string;
    readonly kind: string;
    readonly severity: string;
    readonly since: string;
    readonly seenCount: number;
    readonly detail: string;
  }[];
}

/**
 * Only https, and only an absolute URL.
 *
 * The destination arrives as a Worker secret set by the operator, so this is
 * not untrusted input — but a typo that silently downgraded an alert
 * containing production detail to cleartext is worth one line to prevent.
 */
export function destinationIsAcceptable(url: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }
  return parsed.protocol === 'https:';
}

export function buildPayload(alerts: readonly UndeliveredAlert[], at: string): AlertPayload {
  return {
    site: 'honesttotal.com',
    at,
    severity: alerts.some((a) => a.severity === 'critical') ? 'critical' : 'warning',
    count: alerts.length,
    alerts: alerts.map((a) => ({
      key: a.key,
      kind: a.kind,
      severity: a.severity,
      since: a.firstSeenAt,
      seenCount: a.seenCount,
      detail: a.detail,
    })),
  };
}

/**
 * The NAME of the Worker secret holding the destination, or null.
 *
 * The name lives in the database and the value in a secret, which is the same
 * indirection feed credentials use. A Worker that writes a secret's name into
 * its own source can drift from where the secret is actually set, and
 * `worker-entry-exports.test.mjs` forbids it — so this is how the watchdog
 * obeys that guard instead of being excused from it.
 */
export async function alertDestinationRef(db: Db): Promise<string | null> {
  const rows = await db
    .prepare('SELECT alert_webhook_ref FROM catalog_automation_config WHERE id = 1')
    .all<{ alert_webhook_ref: string | null }>();
  const ref = rows.results[0]?.alert_webhook_ref ?? null;
  return ref === null || ref === '' ? null : ref;
}

/** Open, undelivered episodes, oldest first. */
export async function undeliveredAlerts(db: Db): Promise<readonly UndeliveredAlert[]> {
  const rows = await db
    .prepare(
      `SELECT key, kind, severity, first_seen_at, seen_count, detail
         FROM catalog_alert
        WHERE resolved_at IS NULL AND notified_at IS NULL
        ORDER BY first_seen_at ASC`,
    )
    .all<{
      key: string;
      kind: string;
      severity: string;
      first_seen_at: string;
      seen_count: number;
      detail: string;
    }>();
  return rows.results.map(
    (r: {
      key: string;
      kind: string;
      severity: string;
      first_seen_at: string;
      seen_count: number;
      detail: string;
    }) => ({
      key: r.key,
      kind: r.kind,
      severity: r.severity,
      firstSeenAt: r.first_seen_at,
      seenCount: Number(r.seen_count ?? 0),
      detail: r.detail,
    }),
  );
}

/*
 * EMAIL DELIVERY, the destination that needs no signup.
 *
 * Cloudflare Email Routing is already enabled on honesttotal.com and the
 * founder's address has been a VERIFIED destination since 4 August 2026. A
 * Worker `send_email` binding restricted to that address can therefore reach
 * them without an account anywhere, which is why this is the transport that
 * shipped first: every webhook alternative needed a signup the founder would
 * have had to do before a single alert could be delivered.
 *
 * `cloudflare:email` is deliberately NOT imported here. This module is built
 * into the web lineage too, where that module does not exist, and INC-0001
 * showed what a missing import becomes after bundling. The Worker owns the
 * binding and passes a closure; this file owns the message.
 */
export interface AlertEmail {
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly raw: string;
}

export type EmailSender = (message: AlertEmail) => Promise<void>;

export interface EmailTransport {
  readonly from: string;
  readonly to: string;
  readonly send: EmailSender;
}

/** An address shaped well enough to hand to the binding. Deliberately strict. */
export function isEmailAddress(value: string): boolean {
  return /^[^\s@<>,;:"\\]+@[^\s@<>,;:"\\.]+(\.[^\s@<>,;:"\\.]+)+$/.test(value);
}

/*
 * HEADER INJECTION. A header value carrying CR or LF ends the header and
 * starts another, so a crafted detail string could add a Bcc. Alert details
 * are written by the watchdog and not by anyone outside, which is a reason to
 * be careful rather than a reason to skip it: the next source of a detail
 * string will not come with that guarantee attached.
 */
function headerSafe(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

/**
 * The message, built ONLY from the alert rows and the clock.
 *
 * Nothing here reads configuration, environment or secrets, so there is no
 * path by which a credential reaches the founder's inbox. A test asserts it.
 */
export function buildAlertEmail(
  alerts: readonly UndeliveredAlert[],
  at: string,
  from: string,
  to: string,
): AlertEmail {
  const critical = alerts.filter((a) => a.severity === 'critical');
  const subject = headerSafe(
    critical.length > 0
      ? `[HonestTotal CRITICAL] ${critical.length} of ${alerts.length} open: ${critical[0].kind}`
      : `[HonestTotal warning] ${alerts.length} open: ${alerts[0].kind}`,
  );

  const lines: string[] = [
    `HonestTotal pipeline alert — ${at}`,
    '',
    `${alerts.length} open episode(s), ${critical.length} critical.`,
    '',
  ];
  for (const a of alerts) {
    lines.push(
      `${a.severity.toUpperCase()}  ${a.kind}`,
      `  key        ${a.key}`,
      `  first seen ${a.firstSeenAt}`,
      `  seen       ${a.seenCount} time(s)`,
      `  detail     ${a.detail}`,
      '',
    );
  }
  lines.push(
    'This episode is now marked delivered and will not be sent again unless it',
    'recovers and recurs, or a warning escalates to critical.',
    '',
    'Sent by honesttotal-catalog-watchdog. Nobody replies to this address.',
  );

  /*
   * Message-ID is REQUIRED by Cloudflare's send_email binding, and it must be
   * unique: a repeated one is how a mail server decides it has already seen
   * this and drops it silently.
   */
  const id = `<${at.replace(/[^0-9]/g, '')}.${alerts.length}.watchdog@${from.split('@')[1] ?? 'honesttotal.com'}>`;
  const raw = [
    `From: ${headerSafe(from)}`,
    `To: ${headerSafe(to)}`,
    `Subject: ${subject}`,
    `Message-ID: ${id}`,
    `Date: ${new Date(at).toUTCString()}`,
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="utf-8"',
    '',
    lines.join('\r\n'),
  ].join('\r\n');

  return { from, to, subject, raw };
}

/** The POST, injected so tests exercise the decisions without a network. */
export type Poster = (url: string, body: string) => Promise<{ ok: boolean; status: number }>;

export const httpsPoster: Poster = async (url, body) => {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body,
    /*
     * A redirect would re-send the payload to wherever the first hop names,
     * which is not a destination the operator chose. Treated as a failure.
     */
    redirect: 'manual',
  });
  return { ok: response.status >= 200 && response.status < 300, status: response.status };
};

/*
 * Written ONLY after the transport reports success, for either transport.
 * The `AND notified_at IS NULL` is not decoration: two runs overlapping must
 * not move a timestamp that already says when it really went.
 */
async function markDelivered(
  db: Db,
  pending: readonly UndeliveredAlert[],
  at: string,
): Promise<void> {
  for (const alert of pending) {
    await db
      .prepare('UPDATE catalog_alert SET notified_at = ? WHERE key = ? AND notified_at IS NULL')
      .bind(at, alert.key)
      .run();
  }
}

/**
 * Delivers every open, undelivered episode as ONE message, then marks them.
 *
 * One message rather than one per alert: five faults at once is one incident,
 * and five notifications for it is how someone mutes the channel.
 *
 * A destination that is absent is not an error — it is the normal state until
 * the operator sets the secret, and the watchdog must not start failing just
 * because nobody has chosen where alerts go.
 *
 * `notified_at` is written ONLY after a 2xx. A failed POST leaves the row
 * undelivered so the next hourly run tries it again — the failure mode is a
 * late alert, never a silently swallowed one.
 */
export async function deliverAlerts(
  db: Db,
  now: Date,
  destination: string | undefined,
  post: Poster = httpsPoster,
  /*
   * EMAIL, when the Worker has the binding. Supplied rather than chosen here
   * because only the Worker can see its own bindings, and because this module
   * is also built into a lineage that has none.
   *
   * It takes precedence over the webhook when both are present. There is one
   * delivery decision in this file and there must stay one: two paths is how
   * an episode gets delivered twice and resolved never.
   */
  email?: EmailTransport,
): Promise<DeliveryOutcome> {
  const pending = await undeliveredAlerts(db);
  if (pending.length === 0) {
    return { status: 'nothing-to-send', delivered: [], detail: 'no open undelivered episodes' };
  }

  if (email) {
    if (!isEmailAddress(email.to) || !isEmailAddress(email.from)) {
      return {
        status: 'refused',
        delivered: [],
        detail: 'the email binding is configured with an address that is not one; nothing was sent',
      };
    }
    const stamp = now.toISOString();
    try {
      await email.send(buildAlertEmail(pending, stamp, email.from, email.to));
    } catch (error) {
      /*
       * Cloudflare refuses a destination it has not verified, and that
       * refusal arrives here. It is reported, never swallowed: an alert that
       * failed to send has to look different from one that was never raised.
       */
      return {
        status: 'failed',
        delivered: [],
        detail: `send_email threw: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    await markDelivered(db, pending, stamp);
    return {
      status: 'sent',
      delivered: pending.map((a) => a.key),
      detail: `emailed ${pending.length} episode(s)`,
    };
  }

  if (destination === undefined || destination === '') {
    return {
      status: 'no-destination',
      delivered: [],
      detail: `${pending.length} episode(s) undelivered — ALERT_WEBHOOK_URL is not set`,
    };
  }
  if (!destinationIsAcceptable(destination)) {
    /* Never echo the value: a webhook URL usually carries its own token. */
    return {
      status: 'refused',
      delivered: [],
      detail: 'ALERT_WEBHOOK_URL is not an absolute https URL; nothing was sent',
    };
  }

  const at = now.toISOString();
  let result: { ok: boolean; status: number };
  try {
    result = await post(destination, JSON.stringify(buildPayload(pending, at)));
  } catch (error) {
    return {
      status: 'failed',
      delivered: [],
      detail: `POST threw: ${error instanceof Error ? error.message : String(error)}`,
    };
  }
  if (!result.ok) {
    return {
      status: 'failed',
      delivered: [],
      detail: `destination answered ${result.status}; ${pending.length} episode(s) still undelivered`,
    };
  }

  await markDelivered(db, pending, at);
  return {
    status: 'sent',
    delivered: pending.map((a) => a.key),
    detail: `delivered ${pending.length} episode(s)`,
  };
}
