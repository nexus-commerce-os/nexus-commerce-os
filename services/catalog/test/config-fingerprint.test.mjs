/*
 * THE CONFIGURATION FINGERPRINT.
 *
 * These tests exist because of a specific, measured failure in production.
 *
 * The CJ publisher id — the field that turns a product link into a tracking
 * link, which is to say the field that makes the site earn anything — was
 * added to a feed source's configuration. Nothing happened. The feed had not
 * changed, so its digest matched, so the cycle skipped, and all 218 products
 * kept their untracked links. The repair was a hand-written UPDATE clearing
 * etag, last_modified and payload_sha256, and a fix that lives in a shell
 * history is not a fix.
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { D1FeedSourceStore, PROCESSOR_VERSION, configFingerprint } from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';

const BASE = {
  transport: 'api',
  url: 'https://ads.api.cj.com/query',
  format: 'tsv',
  authKind: 'bearer',
  authDetail: '{"provider":"cj","companyId":"8038031","adId":"17018748"}',
  credentialRef: 'CJ_PERSONAL_ACCESS_TOKEN',
};

/* ─────────────────────────── the pure function ─────────────────────────── */

test('the same configuration fingerprints the same, every time', () => {
  assert.equal(configFingerprint(BASE), configFingerprint({ ...BASE }));
  assert.match(configFingerprint(BASE), /^[0-9a-f]{64}$/);
});

test('ADDING THE PUBLISHER ID CHANGES THE FINGERPRINT', () => {
  /* The exact change that silently did nothing in production. */
  const withPid = {
    ...BASE,
    authDetail: '{"provider":"cj","companyId":"8038031","adId":"17018748","pid":"101856278"}',
  };
  assert.notEqual(configFingerprint(BASE), configFingerprint(withPid));
});

test('and so does every other field that changes what reading the feed produces', () => {
  for (const [field, value] of [
    ['transport', 'https'],
    ['url', 'https://ads.api.cj.com/query?v=2'],
    ['format', 'csv'],
    ['authKind', 'basic'],
    ['credentialRef', 'CJ_TOKEN_2'],
  ]) {
    assert.notEqual(
      configFingerprint(BASE),
      configFingerprint({ ...BASE, [field]: value }),
      `changing ${field} must change the fingerprint`,
    );
  }
});

test('a value cannot forge a different field by containing the separator', () => {
  /*
   * The canonical form is newline-separated `name=value` pairs. Without
   * escaping, a url ending in "\nformat=csv" and a genuinely different format
   * would hash alike — and two different configurations sharing a fingerprint
   * is precisely the skip this guards against.
   */
  const forged = { ...BASE, url: `${BASE.url}\nformat=csv` };
  const honest = { ...BASE, format: 'csv' };
  assert.notEqual(configFingerprint(forged), configFingerprint(honest));
});

test('THE PROCESSOR VERSION IS PART OF IT', () => {
  /*
   * Pinned on purpose. The fingerprint has to change when the code that reads
   * a feed changes, which is what PROCESSOR_VERSION is for — and a formula
   * that quietly stopped including it would look exactly like a formula that
   * includes it, in every other test here. If this value changes, either the
   * version was bumped (then update it, and expect every feed to be re-read
   * once) or something was dropped from the formula by accident.
   */
  assert.equal(PROCESSOR_VERSION, 1);
  assert.equal(
    configFingerprint(BASE),
    'feb0bc5a9842d287ee25f03f0005a0d8a894f73d1982afbb3cc06acc2d7b2573',
  );
});

/* ──────────────────────── and through the store ──────────────────────── */

const SOURCE = {
  id: 'cj:soundcore:shopping',
  merchantId: 'soundcore',
  transport: 'api',
  url: BASE.url,
  format: 'tsv',
  schedule: { everyMinutes: 720 },
  credentialRef: BASE.credentialRef,
  /*
   * `providerDetail`, not an auth field. CJ's company, ad and publisher ids
   * are configuration rather than credentials: they are written into the row,
   * while the token is only NAMED by credentialRef. They share the
   * `auth_detail` column, which is why upsert has to choose between them.
   */
  auth: { kind: 'bearer' },
  providerDetail: BASE.authDetail,
  enabled: true,
  paused: false,
  pausedReason: null,
  pausedAt: null,
  lastSuccessAt: null,
  lastAttemptAt: null,
  validators: {},
};

async function storeWithSource(source = SOURCE) {
  const db = createSqliteD1(await d1Schema());
  await db
    .prepare(
      `INSERT INTO catalog_merchant (id, name, network, relationship)
       VALUES ('soundcore','Soundcore','cj','approved')`,
    )
    .run();
  const store = new D1FeedSourceStore(db);
  await store.upsert(source);
  return { db, store };
}

test('A CONFIGURATION CHANGE FORCES A RE-READ, and only once', async () => {
  const { db, store } = await storeWithSource();

  /* A successful cycle: validators stored, fingerprint recorded. */
  await store.set(SOURCE.id, {
    lastSuccessAt: new Date('2026-12-10T21:06:49.000Z'),
    validators: { etag: 'W/"abc"', lastModified: 'Wed, 10 Dec 2026 21:00:00 GMT', sha256: 'f00d' },
  });

  const unchanged = await store.get(SOURCE.id);
  assert.equal(unchanged.validators.sha256, 'f00d', 'an unchanged configuration still skips');
  assert.equal(unchanged.validators.etag, 'W/"abc"');

  /* Now the publisher id is added — the feed itself has not moved. */
  await store.upsert({
    ...SOURCE,
    providerDetail: '{"provider":"cj","companyId":"8038031","adId":"17018748","pid":"101856278"}',
  });

  const moved = await store.get(SOURCE.id);
  assert.deepEqual(
    moved.validators,
    {},
    'with the configuration changed, NO validator may be offered — ' +
      'any one of them would let the cycle skip',
  );
  assert.equal(
    moved.lastSuccessAt.toISOString(),
    '2026-12-10T21:06:49.000Z',
    'but the last success is still history, and withholding validators must not rewrite it',
  );

  /* The cycle runs and succeeds under the new configuration. */
  await store.set(SOURCE.id, {
    lastSuccessAt: new Date('2026-12-11T02:17:00.000Z'),
    validators: { etag: 'W/"def"', sha256: 'beef' },
  });

  const settled = await store.get(SOURCE.id);
  assert.equal(
    settled.validators.sha256,
    'beef',
    'and then it settles — a configuration change must not re-read the feed forever',
  );

  const row = await db
    .prepare('SELECT config_fingerprint FROM catalog_feed_source WHERE id = ?')
    .bind(SOURCE.id)
    .first();
  assert.match(String(row.config_fingerprint), /^[0-9a-f]{64}$/);
});

test('a source that has never succeeded offers nothing to skip on', async () => {
  const { store } = await storeWithSource();
  const state = await store.get(SOURCE.id);
  assert.deepEqual(state.validators, {});
  assert.equal(state.lastSuccessAt, null);
});

test('the fingerprint is stored from the row, not from what the caller claims', async () => {
  /*
   * `set` takes a SourceState, which carries no configuration. If it trusted
   * a caller-supplied fingerprint, a stale or wrong one would be written and
   * the next cycle would skip under a configuration it never actually read
   * under. So it reads the row back, and this asserts the stored value equals
   * the row's own fingerprint rather than anything passed in.
   */
  const { db, store } = await storeWithSource();
  await store.set(SOURCE.id, {
    lastSuccessAt: new Date('2026-12-11T02:17:00.000Z'),
    validators: {},
  });

  const row = await db
    .prepare(
      'SELECT config_fingerprint, transport, url, format, auth_kind, auth_detail, credential_ref FROM catalog_feed_source WHERE id = ?',
    )
    .bind(SOURCE.id)
    .first();

  assert.equal(
    row.config_fingerprint,
    configFingerprint({
      transport: row.transport,
      url: row.url,
      format: row.format,
      authKind: row.auth_kind,
      authDetail: row.auth_detail,
      credentialRef: row.credential_ref,
    }),
  );
});

test('UPSERT PERSISTS THE PROVIDER CONFIGURATION, which it used to drop', async () => {
  /*
   * It wrote only basic-auth usernames and query-parameter names, so a CJ
   * source configured through it lost the company, ad and publisher ids —
   * which decide which feed is fetched and whose links the products carry.
   * The loss would have surfaced as an empty catalogue or untracked links
   * rather than as an error, and it went unnoticed because the one CJ source
   * in production was configured by hand with SQL.
   */
  const { db } = await storeWithSource();
  const row = await db
    .prepare('SELECT auth_detail FROM catalog_feed_source WHERE id = ?')
    .bind(SOURCE.id)
    .first();
  assert.equal(row.auth_detail, BASE.authDetail);
});

test('and refuses a source whose auth_detail would have to mean two things', async () => {
  const { store } = await storeWithSource();
  await assert.rejects(
    () =>
      store.upsert({
        ...SOURCE,
        auth: { kind: 'basic', username: 'publisher' },
        providerDetail: BASE.authDetail,
      }),
    /cannot carry both/,
    'one column cannot hold a username and a provider configuration at once',
  );
});
