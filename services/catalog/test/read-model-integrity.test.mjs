/*
 * WHAT THE PRECOMPUTED ANSWERS MUST SURVIVE.
 *
 * The cheap tier is only allowed to exist if it cannot serve a wrong answer.
 * Every test here tries to make it serve one: by killing the publisher
 * mid-flight, by changing the catalogue WITHOUT republishing it, by suspending
 * a merchant, withdrawing an image licence, reclassifying a product, rolling
 * the pointer back, and by corrupting the rows directly.
 *
 * THE ONE THAT MATTERS MOST IS THE SIXTH. The cache epoch digests the newest
 * IMPORT RUN, not the generation alone, so a feed that changes no product
 * still mints a new epoch while `publishCatalogue` correctly skips as
 * `catalogue_unchanged`. Nothing would write a payload for the epoch every
 * reader is now asking under, and the entire measured saving would disappear
 * one import after each publication with no error anywhere -- visible only on
 * the D1 bill. `refreshReadModels` is the answer and this file is the proof.
 */
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import {
  D1OfferStore,
  GenerationPublisher,
  PublicCatalogue,
  READ_MODELS,
  importFeedArchive,
  publishCatalogue,
  readReadModel,
  refreshReadModels,
  resetReadModelAvailability,
  writeReadModels,
} from '../dist/index.js';
import { createSqliteD1, d1Schema } from './helpers/sqlite-d1.mjs';
import { buildFeed, gtin12, product, zipOf } from './fixtures/synthetic-feed.mjs';

const SCHEMA = await d1Schema();

afterEach(() => {
  resetReadModelAvailability();
});

function feedRows(count, at, offset = 0) {
  return Array.from({ length: count }, (_unused, n) =>
    product({
      id: `SKU-${n + offset}`,
      title: `Fixture Thing ${n + offset}`,
      brand: n % 2 === 0 ? 'Northwind' : 'Contoso',
      price: `${10 + n}.00 USD`,
      salePrice: '',
      gtin: gtin12(String(50000000000 + n + offset)),
      mpn: `MPN-${n + offset}`,
      availability: 'in stock',
      lastUpdated: at,
      productType: `Home > ${n % 2 === 0 ? 'Audio' : 'Charging'}`,
    }),
  );
}

/**
 * Publishes a genuinely NEW generation and proves the pointer moved.
 *
 * `publishCatalogue` returns a non-null `generation` for a generation it BUILT,
 * and a shrinking catalogue is refused from going live with `outcome: null`,
 * `rejected: null` and `skipped: null` together -- so a caller that checks only
 * `generation !== null` believes it published when it did not. Measured: 8
 * products down to 5 returned generation 2 with the pointer still on 1. These
 * tests grow the catalogue instead, and assert on `outcome`.
 */
async function republish(db, count, offset = 0) {
  await importFeedArchive(
    zipOf(buildFeed(feedRows(count, new Date().toISOString(), offset))),
    new D1OfferStore(db),
    { merchantId: 'northwind', sourceFeed: 'test:northwind', now: new Date() },
  );
  const result = await publishCatalogue(db, { now: new Date() });
  assert.notEqual(
    result.outcome,
    null,
    `the pointer did not move: generation=${result.generation} ` +
      `rejected=${JSON.stringify(result.rejected)} skipped=${result.skipped}`,
  );
  return result;
}

/** A published catalogue whose clock is NOW, so freshness bounds are satisfied. */
async function published(count = 8) {
  const now = new Date();
  const at = now.toISOString();
  const db = createSqliteD1(SCHEMA);
  await db
    .prepare(
      'INSERT INTO catalog_merchant (id, name, network, relationship, destination_url)' +
        " VALUES ('northwind', 'Northwind', 'test', 'approved', 'https://northwind.invalid/shop')",
    )
    .run();
  await importFeedArchive(zipOf(buildFeed(feedRows(count, at))), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:northwind',
    now,
  });
  const result = await publishCatalogue(db, { now });
  assert.equal(result.rejected, null, `publication refused: ${JSON.stringify(result.rejected)}`);
  assert.notEqual(result.generation, null, `nothing published: ${result.skipped}`);
  return { db, now, at, generation: result.generation };
}

const epochOf = async (db) => await new PublicCatalogue(db).cacheEpoch();
const sealCount = async (db, epoch) =>
  (
    await db
      .prepare('SELECT count FROM catalog_generation_read_model_seal WHERE epoch = ?')
      .bind(epoch)
      .first()
  )?.count ?? null;
const payloadCount = async (db, epoch) =>
  (
    await db
      .prepare('SELECT COUNT(*) AS n FROM catalog_generation_read_model WHERE epoch = ?')
      .bind(epoch)
      .first()
  ).n;

/* ── 1. publisher failure, on each side of the seal ───────────────────────── */

test('A PUBLISHER THAT DIES BEFORE SEALING LEAVES NOTHING READABLE', async () => {
  const { db, now } = await published();
  const epoch = await epochOf(db);

  /*
   * The batch is the transaction, so "died before sealing" cannot be produced
   * by interrupting it -- it is produced by the batch failing. A failing batch
   * is forced here by breaking the seal statement's table, which is as close to
   * a publisher dying mid-write as D1's model allows.
   */
  /*
   * The publication already sealed this epoch -- `publishCatalogue` calls
   * `writeReadModels` on its success path -- so the rows are cleared first.
   * Without this the test asserts against the PUBLICATION's rows and passes or
   * fails for the wrong reason; it failed, which is how this was found.
   */
  await db.prepare('DELETE FROM catalog_generation_read_model').run();
  await db.prepare('DELETE FROM catalog_generation_read_model_seal').run();
  await db.prepare('DROP TABLE catalog_generation_read_model_seal').run();
  resetReadModelAvailability();
  const result = await writeReadModels(db, new PublicCatalogue(db), now);
  assert.notEqual(result.skipped, null, 'a failed write reported success');

  /* And nothing partial survived: the payload insert rolled back with it. */
  assert.equal(await payloadCount(db, epoch), 0, 'payloads survived a failed seal');
});

test('A PUBLISHER THAT DIES AFTER SEALING HAS ALREADY FINISHED', async () => {
  const { db, now } = await published();
  const epoch = await epochOf(db);
  await writeReadModels(db, new PublicCatalogue(db), now);

  assert.equal(await sealCount(db, epoch), READ_MODELS.length);
  assert.equal(await payloadCount(db, epoch), READ_MODELS.length);
  for (const model of READ_MODELS) {
    const value = await readReadModel(db, epoch, model.name, now);
    assert.notEqual(value, undefined, `${model.name} was sealed but unreadable`);
  }
});

/* ── 2. concurrent generation change ──────────────────────────────────────── */

test('A GENERATION THAT MOVES WHILE WRITING KEYS THE ROWS TO THE OLD EPOCH', async () => {
  const { db, now } = await published();
  const before = await epochOf(db);
  await writeReadModels(db, new PublicCatalogue(db), now);
  assert.equal(await sealCount(db, before), READ_MODELS.length);

  /* A second publication moves the pointer, which mints a new epoch. */
  await republish(db, 12);

  const after = await epochOf(db);
  assert.notEqual(after, before, 'the epoch did not move when the generation did');

  /*
   * THE OLD ROWS ARE UNREACHABLE, NOT WRONG. Nobody asks under `before` any
   * more, which is the whole reason this is keyed by the epoch: there is no
   * purge step that can be got wrong, and a reader that asks under `after`
   * gets nothing until something writes it.
   */
  assert.equal(await sealCount(db, before), READ_MODELS.length, 'the old seal vanished');
  assert.notEqual(
    await readReadModel(db, before, 'summary', now),
    undefined,
    'the old epoch became unreadable, which would mean the key is not the epoch',
  );
});

/* ── 3, 4, 5. the three changes that publish nothing ──────────────────────── */

for (const [what, change] of [
  [
    'a merchant suspension',
    async (db) =>
      await db
        .prepare("UPDATE catalog_merchant SET relationship = 'suspended' WHERE id = 'northwind'")
        .run(),
  ],
  [
    'an image-licence withdrawal',
    async (db) =>
      await db
        .prepare(
          `INSERT INTO catalog_source_permission
             (id, domain, verdict, terms_url, reason, audited_on, images_permitted)
           VALUES ('p-withdrawn', 'northwind.invalid', 'quarantined', NULL,
                   'licence withdrawn', ?, 0)
           ON CONFLICT (id) DO UPDATE
             SET verdict = 'quarantined', images_permitted = 0`,
        )
        .bind(new Date().toISOString())
        .run(),
  ],
  [
    'a classification change',
    async (db) =>
      await db
        .prepare(
          `INSERT INTO catalog_classification_override
             (id, subject, product_id, source_value, normalised_value, basis,
              evidence, rules_version, reason_code, review_state, decided_by, decided_at)
           SELECT 'ov-test', 'category', product_id, 'Audio', 'Lighting', 'review',
                  'test', 'v1', 'test', 'accepted', 'test', ?
             FROM catalog_published_product LIMIT 1`,
        )
        .bind(new Date().toISOString())
        .run(),
  ],
]) {
  test(`${what.toUpperCase()} MINTS A NEW EPOCH, so the old answers cannot be served`, async () => {
    const { db, now } = await published();
    const before = await epochOf(db);
    await writeReadModels(db, new PublicCatalogue(db), now);
    assert.notEqual(await readReadModel(db, before, 'summary', now), undefined);

    await change(db);
    const after = await epochOf(db);
    assert.notEqual(after, before, `${what} did not move the epoch`);

    /* Nothing is sealed under the new epoch, so every reader computes live. */
    assert.equal(await sealCount(db, after), null);
    assert.equal(await readReadModel(db, after, 'summary', now), undefined);
  });
}

/* ── 6. epoch invalidation with no publication at all ─────────────────────── */

test('AN IMPORT THAT PUBLISHES NOTHING STILL GETS ITS ANSWERS SEALED', async () => {
  const { db, at } = await published();
  const first = await epochOf(db);
  await writeReadModels(db, new PublicCatalogue(db), new Date());
  assert.equal(await sealCount(db, first), READ_MODELS.length);

  /*
   * THE SAME FEED AGAIN. No product moves, so `publishCatalogue` skips as
   * `catalogue_unchanged` -- and the epoch moves anyway, because it digests
   * MAX(rowid) over the import runs. This is the production case: imports are
   * frequent, republications are rare.
   */
  /*
   * THE SAME `lastUpdated`, not merely the same products. The fingerprint
   * carries each product's verified-at, so re-importing identical rows with a
   * fresh timestamp publishes a new generation -- the first version of this
   * test did exactly that and proved nothing.
   */
  await importFeedArchive(zipOf(buildFeed(feedRows(8, at))), new D1OfferStore(db), {
    merchantId: 'northwind',
    sourceFeed: 'test:northwind',
    now: new Date(),
  });
  const again = await publishCatalogue(db, { now: new Date() });
  assert.equal(again.outcome, null, 'the fixture republished, so it is not testing this');
  assert.equal(again.skipped, 'catalogue_unchanged');

  const second = await epochOf(db);
  assert.notEqual(second, first, 'precondition: an import must move the epoch');
  assert.equal(await sealCount(db, second), null, 'precondition: publication sealed nothing');

  /* The refresh path is what closes the gap. */
  const refreshed = await refreshReadModels(db, new PublicCatalogue(db), new Date(), {
    maxDeletes: 200,
  });
  assert.equal(refreshed.skipped, null, `refresh failed: ${refreshed.skipped}`);
  assert.equal(refreshed.epoch, second);
  assert.equal(refreshed.written, READ_MODELS.length);
  assert.equal(await sealCount(db, second), READ_MODELS.length);
});

test('A REFRESH ON A SEALED EPOCH WRITES NOTHING AND COSTS ONE READ', async () => {
  const { db } = await published();
  const epoch = await epochOf(db);
  await writeReadModels(db, new PublicCatalogue(db), new Date());

  const refreshed = await refreshReadModels(db, new PublicCatalogue(db), new Date(), {
    maxDeletes: 200,
  });
  assert.equal(refreshed.written, 0, 'a sealed epoch was written again');
  assert.equal(refreshed.epoch, epoch);
});

test('CLEANUP IS BOUNDED, and keeps what a rollback would need', async () => {
  const { db } = await published();
  const live = await epochOf(db);
  await writeReadModels(db, new PublicCatalogue(db), new Date());

  /* Six dead epochs, each with a full set, standing in for six days of them. */
  const at = new Date().toISOString();
  for (let n = 0; n < 6; n += 1) {
    await db
      .prepare(
        'INSERT INTO catalog_generation_read_model_seal (epoch, count, sealed_at) VALUES (?, ?, ?)',
      )
      .bind(
        `dead-${n}`,
        READ_MODELS.length,
        new Date(Date.now() - (n + 1) * 86_400_000).toISOString(),
      )
      .run();
    for (const model of READ_MODELS) {
      await db
        .prepare(
          'INSERT INTO catalog_generation_read_model (epoch, name, payload, computed_at) VALUES (?, ?, ?, ?)',
        )
        .bind(`dead-${n}`, model.name, '{}', at)
        .run();
    }
  }
  const before = (
    await db.prepare('SELECT COUNT(*) AS n FROM catalog_generation_read_model').first()
  ).n;
  assert.equal(before, READ_MODELS.length * 7, 'precondition: seven epochs of rows');

  /* A cap of 5 must remove 5 rows and not a sixth. */
  const capped = await refreshReadModels(db, new PublicCatalogue(db), new Date(), {
    maxDeletes: 5,
    keepEpochs: 1,
  });
  assert.equal(capped.deleted, 5, `the cap was not honoured: ${capped.deleted}`);

  /* Uncapped, the live epoch and the two most recent dead ones survive. */
  let guard = 0;
  for (;;) {
    const round = await refreshReadModels(db, new PublicCatalogue(db), new Date(), {
      maxDeletes: 200,
      keepEpochs: 3,
    });
    if (round.deleted === 0) break;
    assert.ok((guard += 1) < 10, 'cleanup did not converge');
  }
  const survivors = await db
    .prepare('SELECT DISTINCT epoch FROM catalog_generation_read_model ORDER BY epoch')
    .all();
  const names = survivors.results.map((row) => String(row.epoch)).sort();
  assert.ok(names.includes(live), 'cleanup removed the live epoch');
  assert.ok(names.length <= 3, `cleanup kept ${names.length} epochs: ${names.join(', ')}`);
  assert.equal(await payloadCount(db, live), READ_MODELS.length);
});

/* ── 7. missing, corrupt, incomplete ──────────────────────────────────────── */

test('A CORRUPT PAYLOAD IS NOT SERVED, and does not poison its neighbours', async () => {
  const { db, now } = await published();
  const epoch = await epochOf(db);
  await writeReadModels(db, new PublicCatalogue(db), now);

  await db
    .prepare(
      "UPDATE catalog_generation_read_model SET payload = '{ not json' WHERE name = 'summary'",
    )
    .run();
  resetReadModelAvailability();

  assert.equal(
    await readReadModel(db, epoch, 'summary', now),
    undefined,
    'corrupt JSON was served',
  );
  assert.notEqual(
    await readReadModel(db, epoch, 'brands', now),
    undefined,
    'one corrupt row made a sound one unreadable',
  );
});

test('AN INCOMPLETE SET IS VISIBLE IN THE SEAL, and the missing name computes live', async () => {
  const { db, now } = await published();
  const epoch = await epochOf(db);
  await writeReadModels(db, new PublicCatalogue(db), now);

  await db.prepare("DELETE FROM catalog_generation_read_model WHERE name = 'brands'").run();
  resetReadModelAvailability();

  /*
   * The seal still claims the full count, which is how incompleteness is
   * DETECTABLE rather than silent: claimed against present is a check an
   * operator can run. The reader needs no such check -- a missing payload is
   * already a live computation.
   */
  assert.equal(await sealCount(db, epoch), READ_MODELS.length);
  assert.equal(await payloadCount(db, epoch), READ_MODELS.length - 1);
  assert.equal(await readReadModel(db, epoch, 'brands', now), undefined);
  assert.notEqual(await readReadModel(db, epoch, 'summary', now), undefined);
});

/* ── 8. rollback ──────────────────────────────────────────────────────────── */

test('A ROLLBACK RETURNS TO AN EPOCH WHOSE ANSWERS ARE STILL THERE', async () => {
  const { db, generation } = await published();
  const first = await epochOf(db);
  await writeReadModels(db, new PublicCatalogue(db), new Date());

  await republish(db, 12);
  await refreshReadModels(db, new PublicCatalogue(db), new Date(), { maxDeletes: 200 });
  const secondEpoch = await epochOf(db);
  assert.notEqual(secondEpoch, first);

  await new GenerationPublisher(db).rollbackTo(generation, {
    at: new Date().toISOString(),
    decidedBy: 'test',
    detail: 'read-model integrity',
  });

  /*
   * ROLLBACK DOES NOT RESTORE THE FIRST EPOCH, and that is the point worth
   * writing down. The pointer returns to generation 1, but the import runs that
   * happened in between are still there and still in the digest, so the epoch
   * is a THIRD value. Nothing is served from either stored set; the page
   * computes live and is correct, and the next cycle seals the new epoch.
   */
  const afterRollback = await epochOf(db);
  assert.notEqual(afterRollback, first, 'rollback reproduced the first epoch exactly');
  assert.notEqual(afterRollback, secondEpoch, 'rollback did not move the epoch at all');
  assert.equal(await sealCount(db, afterRollback), null);

  const refreshed = await refreshReadModels(db, new PublicCatalogue(db), new Date(), {
    maxDeletes: 200,
  });
  assert.equal(refreshed.skipped, null);
  assert.equal(refreshed.epoch, afterRollback);
  assert.equal(await sealCount(db, afterRollback), READ_MODELS.length);

  /* And the rolled-back catalogue is the one being described. */
  const summary = await readReadModel(db, afterRollback, 'summary', new Date());
  const live = await new PublicCatalogue(db).summary({ withWatchdog: false });
  assert.deepEqual(summary, live, 'the sealed summary is not the live one after a rollback');
});
