var __create = Object.create;
var __defProp = Object.defineProperty;
var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
var __getOwnPropNames = Object.getOwnPropertyNames;
var __getProtoOf = Object.getPrototypeOf;
var __hasOwnProp = Object.prototype.hasOwnProperty;
var __name = (target, value) => __defProp(target, "name", { value, configurable: true });
var __commonJS = (cb, mod) => function __require() {
  try {
    return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
  } catch (e) {
    throw mod = 0, e;
  }
};
var __copyProps = (to, from, except, desc) => {
  if (from && typeof from === "object" || typeof from === "function") {
    for (let key of __getOwnPropNames(from))
      if (!__hasOwnProp.call(to, key) && key !== except)
        __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
  }
  return to;
};
var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
  // If the importer is in node compatibility mode or this is not an ESM
  // file that has been converted to a CommonJS file using a Babel-
  // compatible transform (i.e. "__esModule" has not been set), then set
  // "default" to the CommonJS "module.exports" for node compatibility.
  isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
  mod
));

// ../../services/catalog/dist/money.js
var require_money = __commonJS({
  "../../services/catalog/dist/money.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.minorUnitExponent = minorUnitExponent;
    exports.parseFeedMoney = parseFeedMoney;
    exports.parseBareAmount = parseBareAmount;
    exports.addMoney = addMoney;
    exports.minMoney = minMoney;
    var MINOR_UNIT_EXPONENT = {
      BIF: 0,
      CLP: 0,
      DJF: 0,
      GNF: 0,
      ISK: 0,
      JPY: 0,
      KMF: 0,
      KRW: 0,
      PYG: 0,
      RWF: 0,
      UGX: 0,
      VND: 0,
      VUV: 0,
      XAF: 0,
      XOF: 0,
      XPF: 0,
      BHD: 3,
      IQD: 3,
      JOD: 3,
      KWD: 3,
      LYD: 3,
      OMR: 3,
      TND: 3
    };
    function minorUnitExponent(currency) {
      return MINOR_UNIT_EXPONENT[currency] ?? 2;
    }
    __name(minorUnitExponent, "minorUnitExponent");
    var FEED_MONEY = /^(\d+)(?:\.(\d+))?[ \t]+([A-Z]{3})$/;
    function parseFeedMoney(raw) {
      const text = raw.trim();
      if (text === "")
        return { ok: false, reason: "empty" };
      const match = FEED_MONEY.exec(text);
      if (match === null)
        return { ok: false, reason: "unrecognised-format" };
      const whole = match[1];
      const fraction = match[2] ?? "";
      const currency = match[3];
      const exponent = minorUnitExponent(currency);
      if (fraction.length > exponent)
        return { ok: false, reason: "too-many-decimal-places" };
      const amountMinor = Number(whole + fraction.padEnd(exponent, "0"));
      if (!Number.isSafeInteger(amountMinor))
        return { ok: false, reason: "out-of-safe-range" };
      return { ok: true, money: { amountMinor, currency } };
    }
    __name(parseFeedMoney, "parseFeedMoney");
    function parseBareAmount(raw, currency) {
      return parseFeedMoney(`${raw.trim()} ${currency}`);
    }
    __name(parseBareAmount, "parseBareAmount");
    function addMoney(a, b) {
      if (a.currency !== b.currency) {
        throw new TypeError(`cannot add ${b.currency} to ${a.currency}: currencies must match`);
      }
      const amountMinor = a.amountMinor + b.amountMinor;
      if (!Number.isSafeInteger(amountMinor)) {
        throw new RangeError("money addition left the safe integer range");
      }
      return { amountMinor, currency: a.currency };
    }
    __name(addMoney, "addMoney");
    function minMoney(a, b) {
      if (a.currency !== b.currency) {
        throw new TypeError(`cannot compare ${a.currency} with ${b.currency}: currencies must match`);
      }
      return b.amountMinor < a.amountMinor ? b : a;
    }
    __name(minMoney, "minMoney");
  }
});

// ../../services/catalog/dist/offer.js
var require_offer = __commonJS({
  "../../services/catalog/dist/offer.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.missingShipping = missingShipping;
    exports.verifiedShipping = verifiedShipping;
    exports.itemPrice = itemPrice;
    exports.deliveredCost = deliveredCost;
    exports.deliveredPriceRankingEligibility = deliveredPriceRankingEligibility;
    var money_1 = require_money();
    function missingShipping(reason) {
      if (reason.trim() === "") {
        throw new TypeError("missing shipping needs a reason: an unexplained gap is not evidence");
      }
      return { kind: "MISSING", reason };
    }
    __name(missingShipping, "missingShipping");
    function verifiedShipping(cost, destinationCountry, evidence) {
      if (!/^[A-Z]{2}$/.test(destinationCountry)) {
        throw new TypeError("verified shipping needs an ISO-3166-1 alpha-2 destination");
      }
      if (evidence.trim() === "") {
        throw new TypeError("verified shipping needs evidence naming the source of the figure");
      }
      if (cost.amountMinor < 0) {
        throw new RangeError("shipping cost cannot be negative");
      }
      return { kind: "VERIFIED", cost, destinationCountry, evidence };
    }
    __name(verifiedShipping, "verifiedShipping");
    function itemPrice(offer) {
      return offer.salePrice === null ? offer.listPrice : (0, money_1.minMoney)(offer.listPrice, offer.salePrice);
    }
    __name(itemPrice, "itemPrice");
    function deliveredCost(offer) {
      const missing = [];
      if (offer.shipping.kind !== "VERIFIED")
        missing.push("shipping");
      if (offer.mandatoryFees.kind !== "VERIFIED")
        missing.push("mandatory-fees");
      if (missing.length > 0)
        return { kind: "UNAVAILABLE", missing };
      const shipping = offer.shipping.cost;
      const fees = offer.mandatoryFees.total;
      const item = itemPrice(offer);
      if (item.currency !== shipping.currency || item.currency !== fees.currency) {
        return { kind: "UNAVAILABLE", missing: ["currency-mismatch"] };
      }
      return {
        kind: "VERIFIED",
        total: (0, money_1.addMoney)((0, money_1.addMoney)(item, shipping), fees),
        item,
        shipping,
        fees
      };
    }
    __name(deliveredCost, "deliveredCost");
    function deliveredPriceRankingEligibility(offer) {
      const blockers = [];
      if (offer.shipping.kind !== "VERIFIED")
        blockers.push("shipping-not-verified");
      if (offer.mandatoryFees.kind !== "VERIFIED")
        blockers.push("mandatory-fees-unknown");
      if (offer.availability !== "in_stock")
        blockers.push("not-purchasable");
      if (deliveredCost(offer).kind !== "VERIFIED" && blockers.length === 0) {
        blockers.push("delivered-cost-unavailable");
      }
      return { eligible: blockers.length === 0, blockers };
    }
    __name(deliveredPriceRankingEligibility, "deliveredPriceRankingEligibility");
  }
});

// ../../services/catalog/dist/store/offer-store.js
var require_offer_store = __commonJS({
  "../../services/catalog/dist/store/offer-store.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.DuplicateApplyError = void 0;
    exports.toStoredOffer = toStoredOffer;
    var DuplicateApplyError = class extends Error {
      static {
        __name(this, "DuplicateApplyError");
      }
      merchantId;
      contentSha256;
      _tag = "DuplicateApplyError";
      constructor(merchantId, contentSha256) {
        super(`an applied import run already exists for this merchant and payload`);
        this.merchantId = merchantId;
        this.contentSha256 = contentSha256;
        this.name = "DuplicateApplyError";
      }
    };
    exports.DuplicateApplyError = DuplicateApplyError;
    function toStoredOffer(offer, run, previous) {
      return {
        id: previous?.id ?? offer.offerId,
        merchantId: offer.merchantId,
        merchantOfferId: offer.merchantOfferId,
        gtin: offer.gtin,
        mpn: offer.mpn,
        brand: offer.brand,
        title: offer.title,
        listPrice: offer.listPrice,
        salePrice: offer.salePrice,
        availability: offer.availability,
        condition: offer.condition,
        productUrl: offer.productUrl,
        imageUrl: offer.imageUrl,
        shippingVerified: offer.shipping.kind === "VERIFIED",
        shippingCost: offer.shipping.kind === "VERIFIED" ? offer.shipping.cost : null,
        shippingDestination: offer.shipping.kind === "VERIFIED" ? offer.shipping.destinationCountry : null,
        feesVerified: offer.mandatoryFees.kind === "VERIFIED",
        feesTotal: offer.mandatoryFees.kind === "VERIFIED" ? offer.mandatoryFees.total : null,
        productType: offer.productType,
        snapshotAt: offer.snapshotAt,
        sourceFeed: offer.sourceFeed,
        firstSeenRun: previous?.firstSeenRun ?? run.id,
        lastSeenRun: run.id,
        lastSeenAt: run.at,
        // Seeing a product again revives it: absence is a signal, not a verdict.
        state: "active",
        inactiveSince: null
      };
    }
    __name(toStoredOffer, "toStoredOffer");
  }
});

// ../../services/catalog/dist/store/d1/d1-client.js
var require_d1_client = __commonJS({
  "../../services/catalog/dist/store/d1/d1-client.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.fromInt = exports.toInt = exports.MAX_BOUND_PARAMS = void 0;
    exports.rowsPerStatement = rowsPerStatement;
    exports.chunkForBinding = chunkForBinding;
    exports.exactInteger = exactInteger;
    exports.MAX_BOUND_PARAMS = 100;
    function rowsPerStatement(columnsPerRow) {
      if (columnsPerRow < 1)
        throw new RangeError("a row needs at least one column");
      if (columnsPerRow > exports.MAX_BOUND_PARAMS) {
        throw new RangeError(`a single row binds ${columnsPerRow} parameters, over D1's limit of ${exports.MAX_BOUND_PARAMS}; this row cannot be written with bound parameters at all`);
      }
      return Math.floor(exports.MAX_BOUND_PARAMS / columnsPerRow);
    }
    __name(rowsPerStatement, "rowsPerStatement");
    function chunkForBinding(items, columnsPerRow) {
      const perStatement = rowsPerStatement(columnsPerRow);
      const out = [];
      for (let i = 0; i < items.length; i += perStatement) {
        out.push(items.slice(i, i + perStatement));
      }
      return out;
    }
    __name(chunkForBinding, "chunkForBinding");
    function exactInteger(value, field) {
      if (value === null || value === void 0) {
        throw new TypeError(`${field} is null where a number was required`);
      }
      if (typeof value === "bigint") {
        if (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER)) {
          throw new RangeError(`${field} is ${value}, outside the range a JS number represents exactly \u2014 refusing rather than rounding a monetary amount`);
        }
        return Number(value);
      }
      if (typeof value !== "number" || !Number.isInteger(value)) {
        throw new TypeError(`${field} is ${String(value)}, not an integer`);
      }
      if (!Number.isSafeInteger(value)) {
        throw new RangeError(`${field} is ${value}, beyond exact representation`);
      }
      return value;
    }
    __name(exactInteger, "exactInteger");
    var toInt = /* @__PURE__ */ __name((value) => value ? 1 : 0, "toInt");
    exports.toInt = toInt;
    var fromInt = /* @__PURE__ */ __name((value) => value === 1 || value === 1n || value === true, "fromInt");
    exports.fromInt = fromInt;
  }
});

// ../../services/catalog/dist/store/d1/d1-offer-store.js
var require_d1_offer_store = __commonJS({
  "../../services/catalog/dist/store/d1/d1-offer-store.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.D1OfferStore = void 0;
    var offer_store_1 = require_offer_store();
    var d1_client_1 = require_d1_client();
    var OFFER_COLUMNS = 28;
    var HISTORY_COLUMNS = 8;
    var QUARANTINE_COLUMNS = 7;
    if (OFFER_COLUMNS > d1_client_1.MAX_BOUND_PARAMS) {
      throw new RangeError(`an offer row binds ${OFFER_COLUMNS} parameters, over D1's limit of ${d1_client_1.MAX_BOUND_PARAMS}`);
    }
    var str = /* @__PURE__ */ __name((v) => v === null || v === void 0 ? "" : String(v), "str");
    var nullable = /* @__PURE__ */ __name((v) => v === null || v === void 0 ? null : String(v), "nullable");
    function toStoredOffer(row) {
      const currency = str(row.currency);
      return {
        id: str(row.id),
        merchantId: str(row.merchant_id),
        merchantOfferId: str(row.merchant_offer_id),
        gtin: nullable(row.gtin),
        mpn: nullable(row.mpn),
        brand: str(row.brand),
        title: str(row.title),
        listPrice: {
          amountMinor: (0, d1_client_1.exactInteger)(row.list_price_minor, "list_price_minor"),
          currency
        },
        salePrice: row.sale_price_minor === null || row.sale_price_minor === void 0 ? null : { amountMinor: (0, d1_client_1.exactInteger)(row.sale_price_minor, "sale_price_minor"), currency },
        availability: str(row.availability),
        condition: str(row.condition),
        productUrl: str(row.product_url),
        imageUrl: str(row.image_url),
        shippingVerified: (0, d1_client_1.fromInt)(row.shipping_verified),
        shippingCost: row.shipping_cost_minor === null || row.shipping_cost_minor === void 0 ? null : {
          amountMinor: (0, d1_client_1.exactInteger)(row.shipping_cost_minor, "shipping_cost_minor"),
          currency: String(row.currency)
        },
        shippingDestination: row.shipping_destination === null || row.shipping_destination === void 0 ? null : String(row.shipping_destination),
        feesVerified: (0, d1_client_1.fromInt)(row.fees_verified),
        feesTotal: row.fees_total_minor === null || row.fees_total_minor === void 0 ? null : {
          amountMinor: (0, d1_client_1.exactInteger)(row.fees_total_minor, "fees_total_minor"),
          currency: String(row.currency)
        },
        productType: row.product_type === null || row.product_type === void 0 ? null : String(row.product_type),
        snapshotAt: str(row.snapshot_at),
        sourceFeed: str(row.source_feed),
        firstSeenRun: str(row.first_seen_run),
        lastSeenRun: str(row.last_seen_run),
        lastSeenAt: str(row.last_seen_at),
        state: str(row.state),
        inactiveSince: nullable(row.inactive_since)
      };
    }
    __name(toStoredOffer, "toStoredOffer");
    function toImportRun(row) {
      const num = /* @__PURE__ */ __name((v) => v === null || v === void 0 ? null : Number(v), "num");
      return {
        id: str(row.id),
        merchantId: str(row.merchant_id),
        sourceFeed: str(row.source_feed),
        contentSha256: str(row.content_sha256),
        feedExportedAt: nullable(row.feed_exported_at),
        startedAt: str(row.started_at),
        finishedAt: nullable(row.finished_at),
        status: str(row.status),
        rowsTotal: num(row.rows_total),
        offersAdded: num(row.offers_added),
        offersRemoved: num(row.offers_removed),
        offersUpdated: num(row.offers_updated),
        offersUnchanged: num(row.offers_unchanged),
        rowsQuarantined: num(row.rows_quarantined),
        skipReason: nullable(row.skip_reason)
      };
    }
    __name(toImportRun, "toImportRun");
    var D1Writer = class {
      static {
        __name(this, "D1Writer");
      }
      db;
      statements = [];
      /** Set when `finishRun` is told to mark the run applied. */
      duplicateGuardFor = null;
      constructor(db) {
        this.db = db;
      }
      async upsertOffer(offer) {
        this.statements.push(this.offerStatement(offer));
      }
      offerStatement(offer) {
        return this.db.prepare(`INSERT INTO catalog_merchant_offer (
           id, merchant_id, merchant_offer_id, gtin, mpn, brand, title,
           list_price_minor, sale_price_minor, currency, availability, condition,
           product_url, image_url, tracking_url,
           shipping_verified, shipping_cost_minor, shipping_destination,
           fees_verified, fees_total_minor,
           product_type,
           snapshot_at, source_feed, first_seen_run, last_seen_run, last_seen_at,
           state, inactive_since
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT (merchant_id, merchant_offer_id) DO UPDATE SET
           gtin = excluded.gtin,
           mpn = excluded.mpn,
           brand = excluded.brand,
           title = excluded.title,
           list_price_minor = excluded.list_price_minor,
           sale_price_minor = excluded.sale_price_minor,
           currency = excluded.currency,
           availability = excluded.availability,
           condition = excluded.condition,
           product_url = excluded.product_url,
           image_url = excluded.image_url,
           snapshot_at = excluded.snapshot_at,
           source_feed = excluded.source_feed,
           last_seen_run = excluded.last_seen_run,
           last_seen_at = excluded.last_seen_at,
           product_type = excluded.product_type,
           state = excluded.state,
           inactive_since = excluded.inactive_since`).bind(
          offer.id,
          offer.merchantId,
          offer.merchantOfferId,
          offer.gtin,
          offer.mpn,
          offer.brand,
          offer.title,
          offer.listPrice.amountMinor,
          offer.salePrice ? offer.salePrice.amountMinor : null,
          offer.listPrice.currency,
          offer.availability,
          offer.condition,
          offer.productUrl,
          offer.imageUrl,
          // The tracking wrapper is stored but is never part of identity.
          offer.productUrl,
          (0, d1_client_1.toInt)(offer.shippingVerified),
          offer.shippingCost ? offer.shippingCost.amountMinor : null,
          offer.shippingDestination,
          (0, d1_client_1.toInt)(offer.feesVerified),
          offer.feesTotal ? offer.feesTotal.amountMinor : null,
          offer.productType,
          offer.snapshotAt,
          offer.sourceFeed,
          offer.firstSeenRun,
          offer.lastSeenRun,
          offer.lastSeenAt,
          offer.state,
          offer.inactiveSince
        );
      }
      async markInactive(offerIds, at, runId) {
        if (offerIds.length === 0)
          return;
        for (const chunk of (0, d1_client_1.chunkForBinding)(offerIds, 1)) {
          const holes = chunk.map(() => "?").join(",");
          this.statements.push(this.db.prepare(`UPDATE catalog_merchant_offer
               SET state = 'inactive', inactive_since = ?, last_seen_run = ?
             WHERE id IN (${holes}) AND state = 'active'`).bind(at, runId, ...chunk));
        }
      }
      async appendPriceHistory(entries) {
        for (const chunk of (0, d1_client_1.chunkForBinding)(entries, HISTORY_COLUMNS)) {
          for (const e of chunk) {
            this.statements.push(this.db.prepare(`INSERT INTO catalog_offer_price_history
                 (id, offer_id, import_run_id, observed_at, list_price_minor, sale_price_minor, currency, availability)
               VALUES (?,?,?,?,?,?,?,?)
               ON CONFLICT (offer_id, import_run_id) DO NOTHING`).bind(`${e.offerId}:${e.importRunId}`, e.offerId, e.importRunId, e.observedAt, e.listPrice.amountMinor, e.salePrice ? e.salePrice.amountMinor : null, e.listPrice.currency, e.changeKind));
          }
        }
      }
      async recordQuarantine(entries) {
        for (const chunk of (0, d1_client_1.chunkForBinding)(entries, QUARANTINE_COLUMNS)) {
          for (const e of chunk) {
            this.statements.push(this.db.prepare(`INSERT INTO catalog_quarantined_row
                 (id, import_run_id, merchant_id, row_ref, reason, detail, quarantined_at)
               VALUES (?,?,?,?,?,?,?)`).bind(`${e.importRunId}:${e.rowNumber}`, e.importRunId, e.merchantId, e.merchantOfferId, e.reasons[0] ?? "unspecified", JSON.stringify(e.reasons), (/* @__PURE__ */ new Date()).toISOString()));
          }
        }
      }
      async finishRun(id, patch) {
        if (patch.status === "applied")
          this.duplicateGuardFor = id;
        this.statements.push(this.db.prepare(
          /*
           * COALESCE, BECAUSE THIS TAKES A PATCH.
           *
           * It was plain assignment, which meant a field the caller did not
           * mention was set to NULL. No caller passes `rowsTotal` here —
           * `beginRun` is where it belongs — so this nulled it on every
           * finish.
           *
           * That was the SECOND way the column was lost. The first was
           * `beginRun` above, which omitted it from its INSERT entirely, and
           * is why every rows_total in production is NULL. Fixing only one of
           * them would have left the value written and then erased; a test in
           * the shared contract suite found exactly that, one commit into
           * this fix.
           *
           * The Postgres store has always used COALESCE here. The two
           * implementations disagreed and the one in production was the wrong
           * one; the shared contract suite calls `finishRun(id, { status })`
           * a dozen times and never looked at what else that changed.
           *
           * Omitted means unchanged. No caller passes an explicit null to
           * clear one of these, and `status` and `finished_at` are always
           * supplied, so they stay plain assignments.
           */
          `UPDATE catalog_import_run SET
             status = ?,
             finished_at = ?,
             rows_total = COALESCE(?, rows_total),
             offers_added = COALESCE(?, offers_added),
             offers_removed = COALESCE(?, offers_removed),
             offers_updated = COALESCE(?, offers_updated),
             offers_unchanged = COALESCE(?, offers_unchanged),
             rows_quarantined = COALESCE(?, rows_quarantined),
             skip_reason = COALESCE(?, skip_reason)
           WHERE id = ?`
        ).bind(patch.status, patch.finishedAt ?? (/* @__PURE__ */ new Date()).toISOString(), patch.rowsTotal ?? null, patch.offersAdded ?? null, patch.offersRemoved ?? null, patch.offersUpdated ?? null, patch.offersUnchanged ?? null, patch.rowsQuarantined ?? null, patch.skipReason ?? null, id));
      }
    };
    var D1OfferStore = class {
      static {
        __name(this, "D1OfferStore");
      }
      db;
      constructor(db) {
        this.db = db;
      }
      async listOffers(merchantId) {
        const { results } = await this.db.prepare("SELECT * FROM catalog_merchant_offer WHERE merchant_id = ? ORDER BY id").bind(merchantId).all();
        return results.map(toStoredOffer);
      }
      async findOffer(merchantId, merchantOfferId) {
        const row = await this.db.prepare("SELECT * FROM catalog_merchant_offer WHERE merchant_id = ? AND merchant_offer_id = ?").bind(merchantId, merchantOfferId).first();
        return row ? toStoredOffer(row) : null;
      }
      async findAppliedRun(merchantId, contentSha256) {
        const row = await this.db.prepare(`SELECT * FROM catalog_import_run
          WHERE merchant_id = ? AND content_sha256 = ? AND status = 'applied' LIMIT 1`).bind(merchantId, contentSha256).first();
        return row ? toImportRun(row) : null;
      }
      async beginRun(run) {
        await this.db.prepare(
          /*
           * `rows_total` IS IN THIS LIST NOW, and its absence was the reason
           * every rows_total in production is NULL. `import-feed.ts` computes
           * `rowsTotal: parse.rows.length` and hands it to `beginRun`, the
           * Postgres store has always inserted it, and this one quietly
           * dropped it on the floor — a column recorded nowhere while the
           * value sat in the argument.
           *
           * How many rows the provider actually sent is the denominator for
           * every question of the form "how much of the feed was that?", and
           * without it the catalogue-shrink watchdog has to reconstruct it from
           * the counters instead of reading it.
           */
          `INSERT INTO catalog_import_run
           (id, merchant_id, source_feed, content_sha256, feed_exported_at, started_at,
            status, rows_total)
         VALUES (?,?,?,?,?,?,'started',?)`
        ).bind(run.id, run.merchantId, run.sourceFeed, run.contentSha256, run.feedExportedAt, run.startedAt, run.rowsTotal ?? null).run();
      }
      /**
       * Runs the write phase as AS FEW BATCHES AS D1 PERMITS — not as one
       * transaction, because D1 has no transaction that spans batches.
       *
       * The duplicate guard is checked inside the final batch by making the
       * `applied` transition conditional, so two concurrent imports of one payload
       * cannot both succeed: the loser updates zero rows and is told so.
       */
      async applyRun(work) {
        const writer = new D1Writer(this.db);
        const result = await work(writer);
        if (writer.duplicateGuardFor) {
          const runId = writer.duplicateGuardFor;
          const run = await this.db.prepare("SELECT merchant_id, content_sha256 FROM catalog_import_run WHERE id = ?").bind(runId).first();
          if (run) {
            const clash = await this.db.prepare(`SELECT id FROM catalog_import_run
              WHERE merchant_id = ? AND content_sha256 = ? AND status = 'applied' AND id <> ?
              LIMIT 1`).bind(str(run.merchant_id), str(run.content_sha256), runId).first();
            if (clash) {
              await this.db.prepare(`UPDATE catalog_import_run
                 SET status = 'skipped_duplicate', finished_at = ?, skip_reason = ?
               WHERE id = ?`).bind((/* @__PURE__ */ new Date()).toISOString(), `payload already applied in run ${str(clash.id)}`, runId).run();
              throw new offer_store_1.DuplicateApplyError(runId, str(clash.id));
            }
          }
        }
        await this.flush(writer);
        return result;
      }
      async listPriceHistory(offerId) {
        const { results } = await this.db.prepare("SELECT * FROM catalog_offer_price_history WHERE offer_id = ? ORDER BY observed_at ASC").bind(offerId).all();
        return results.map((row) => ({
          offerId: str(row.offer_id),
          importRunId: str(row.import_run_id),
          observedAt: str(row.observed_at),
          listPrice: {
            amountMinor: (0, d1_client_1.exactInteger)(row.list_price_minor, "list_price_minor"),
            currency: str(row.currency)
          },
          salePrice: row.sale_price_minor === null || row.sale_price_minor === void 0 ? null : {
            amountMinor: (0, d1_client_1.exactInteger)(row.sale_price_minor, "sale_price_minor"),
            currency: str(row.currency)
          },
          changeKind: str(row.availability)
        }));
      }
      async listQuarantine(importRunId) {
        const { results } = await this.db.prepare("SELECT * FROM catalog_quarantined_row WHERE import_run_id = ? ORDER BY id").bind(importRunId).all();
        return results.map((row) => ({
          importRunId: str(row.import_run_id),
          merchantId: str(row.merchant_id),
          rowNumber: Number(String(row.id).split(":").pop() ?? 0),
          merchantOfferId: nullable(row.row_ref),
          reasons: JSON.parse(str(row.detail) || "[]")
        }));
      }
      /*
       * `OfferStore` extends `OfferWriter`, so the store itself can be written to
       * outside a run. These execute IMMEDIATELY rather than collecting
       * statements — there is no unit of work to join, and deferring a write that
       * nothing will later flush would silently lose it.
       */
      async upsertOffer(offer) {
        await new D1Writer(this.db).offerStatement(offer).run();
      }
      async markInactive(offerIds, at, runId) {
        if (offerIds.length === 0)
          return;
        const writer = new D1Writer(this.db);
        await writer.markInactive(offerIds, at, runId);
        await this.flush(writer);
      }
      async appendPriceHistory(entries) {
        const writer = new D1Writer(this.db);
        await writer.appendPriceHistory(entries);
        await this.flush(writer);
      }
      async recordQuarantine(entries) {
        const writer = new D1Writer(this.db);
        await writer.recordQuarantine(entries);
        await this.flush(writer);
      }
      async finishRun(id, patch) {
        const writer = new D1Writer(this.db);
        await writer.finishRun(id, patch);
        await this.flush(writer);
      }
      /** Bounded batches. Each is atomic; the sequence is not — see the header. */
      async flush(writer) {
        const BATCH = 40;
        for (let i = 0; i < writer.statements.length; i += BATCH) {
          await this.db.batch(writer.statements.slice(i, i + BATCH));
        }
      }
      async listRuns(merchantId) {
        const { results } = await this.db.prepare("SELECT * FROM catalog_import_run WHERE merchant_id = ? ORDER BY started_at DESC").bind(merchantId).all();
        return results.map(toImportRun);
      }
    };
    exports.D1OfferStore = D1OfferStore;
  }
});

// ../../services/catalog/dist/publication/generation.js
var require_generation = __commonJS({
  "../../services/catalog/dist/publication/generation.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.DEFAULT_PUBLICATION_LIMITS = exports.GenerationRejectedError = exports.PointerMovedError = exports.ConcurrentPublicationError = void 0;
    exports.validateGeneration = validateGeneration;
    var ConcurrentPublicationError = class extends Error {
      static {
        __name(this, "ConcurrentPublicationError");
      }
      existingGeneration;
      _tag = "ConcurrentPublicationError";
      constructor(existingGeneration) {
        super(existingGeneration === null ? "another publication generation is already being built" : `generation ${existingGeneration} is already being built`);
        this.existingGeneration = existingGeneration;
        this.name = "ConcurrentPublicationError";
      }
    };
    exports.ConcurrentPublicationError = ConcurrentPublicationError;
    var PointerMovedError = class extends Error {
      static {
        __name(this, "PointerMovedError");
      }
      expected;
      generation;
      _tag = "PointerMovedError";
      constructor(expected, generation) {
        super(`refusing to publish generation ${generation}: the live pointer was no longer ${expected === null ? "unset" : String(expected)}`);
        this.expected = expected;
        this.generation = generation;
        this.name = "PointerMovedError";
      }
    };
    exports.PointerMovedError = PointerMovedError;
    var GenerationRejectedError = class extends Error {
      static {
        __name(this, "GenerationRejectedError");
      }
      generation;
      code;
      _tag = "GenerationRejectedError";
      constructor(generation, code, detail) {
        super(`generation ${generation} rejected (${code}): ${detail}`);
        this.generation = generation;
        this.code = code;
        this.name = "GenerationRejectedError";
      }
    };
    exports.GenerationRejectedError = GenerationRejectedError;
    exports.DEFAULT_PUBLICATION_LIMITS = {
      // 20%. Chosen rather than measured — there is no history to measure against
      // yet — and deliberately not 100%: a number that permits anything is not a
      // guard. Operators can widen it per call for a known large retirement.
      maxShrinkFraction: 0.2,
      allowEmpty: false
    };
    function validateGeneration(shape, limits = exports.DEFAULT_PUBLICATION_LIMITS) {
      if (shape.status !== "building") {
        return {
          ok: false,
          code: "not_building",
          detail: `status is '${shape.status}'; only a generation under construction can be published`
        };
      }
      if (shape.eligibleCount === 0 && !limits.allowEmpty) {
        return {
          ok: false,
          code: "empty_catalogue",
          detail: "no eligible products. An import that retrieved nothing produces exactly this, so it is refused unless the caller states that an empty catalogue is intended"
        };
      }
      if (shape.liveCount > 0) {
        const removed = shape.liveCount - shape.eligibleCount;
        const fraction = removed / shape.liveCount;
        if (fraction > limits.maxShrinkFraction) {
          const pct = /* @__PURE__ */ __name((n) => `${(n * 100).toFixed(1)}%`, "pct");
          return {
            ok: false,
            code: "catalogue_cliff",
            detail: `would remove ${removed} of ${shape.liveCount} published products (${pct(fraction)}), over the ${pct(limits.maxShrinkFraction)} limit. A feed that failed looks like this`
          };
        }
      }
      return { ok: true };
    }
    __name(validateGeneration, "validateGeneration");
  }
});

// ../../services/catalog/dist/publication/publisher.js
var require_publisher = __commonJS({
  "../../services/catalog/dist/publication/publisher.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.GenerationPublisher = void 0;
    var d1_client_1 = require_d1_client();
    var generation_1 = require_generation();
    var BATCH = 40;
    var CANDIDATE_COLUMNS = 13;
    var PUBLISHED_COLUMNS = 12;
    var GenerationPublisher = class {
      static {
        __name(this, "GenerationPublisher");
      }
      db;
      constructor(db) {
        this.db = db;
      }
      /* ───────────────────────────── reading ───────────────────────────── */
      /** The generation the public is currently served, or null if nothing is. */
      async liveGeneration() {
        const row = await this.db.prepare("SELECT live_generation FROM catalog_publication_pointer WHERE id = 1").first();
        const value = row?.live_generation;
        return value === null || value === void 0 ? null : (0, d1_client_1.exactInteger)(value, "live_generation");
      }
      async getGeneration(generation) {
        const row = await this.db.prepare(`SELECT generation, status, started_at, completed_at, source_run_id,
                product_count, decided_by, detail
           FROM catalog_publication_generation WHERE generation = ?`).bind(generation).first();
        return row ? toGeneration(row) : null;
      }
      async listGenerations(limit = 20) {
        const out = await this.db.prepare(`SELECT generation, status, started_at, completed_at, source_run_id,
                product_count, decided_by, detail
           FROM catalog_publication_generation
          ORDER BY generation DESC LIMIT ?`).bind(limit).all();
        return out.results.map(toGeneration);
      }
      /** How many products the public catalogue holds at the live generation. */
      async publishedCount() {
        const live = await this.liveGeneration();
        if (live === null)
          return 0;
        const row = await this.db.prepare(`SELECT COUNT(*) AS n FROM catalog_published_product
          WHERE first_generation <= ?
            AND (last_generation IS NULL OR last_generation >= ?)`).bind(live, live).first();
        return (0, d1_client_1.exactInteger)(row?.n ?? 0, "publishedCount");
      }
      /* ──────────────────────────── building ──────────────────────────── */
      /**
       * Opens a generation.
       *
       * Concurrency is refused by the database: `publication_one_building` is a
       * partial unique index over status = 'building', so a second caller's INSERT
       * fails rather than racing. A lock held in memory would not survive the
       * process that took it.
       */
      /** The fingerprint of the generation the public is being served, if any. */
      async liveFingerprint() {
        const live = await this.liveGeneration();
        if (live === null)
          return null;
        const row = await this.db.prepare("SELECT catalogue_fingerprint FROM catalog_publication_generation WHERE generation = ?").bind(live).first();
        const value = row?.catalogue_fingerprint;
        return value === null || value === void 0 ? null : String(value);
      }
      /** Records what this generation's catalogue hashed to. */
      async setFingerprint(generation, fingerprint) {
        await this.db.prepare("UPDATE catalog_publication_generation SET catalogue_fingerprint = ? WHERE generation = ?").bind(fingerprint, generation).run();
      }
      async beginGeneration(options) {
        const next = await this.nextGenerationNumber();
        try {
          await this.db.prepare(`INSERT INTO catalog_publication_generation
             (generation, status, started_at, completed_at, source_run_id,
              product_count, decided_by, detail)
           VALUES (?, 'building', ?, NULL, ?, NULL, ?, ?)`).bind(next, options.at, options.sourceRunId ?? null, options.decidedBy ?? "automatic", options.detail ?? null).run();
        } catch (error) {
          if (isUniqueViolation(error)) {
            const building = await this.buildingGeneration();
            throw new generation_1.ConcurrentPublicationError(building?.generation ?? null);
          }
          throw error;
        }
        return next;
      }
      async buildingGeneration() {
        const row = await this.db.prepare(`SELECT generation, status, started_at, completed_at, source_run_id,
                product_count, decided_by, detail
           FROM catalog_publication_generation WHERE status = 'building'`).first();
        return row ? toGeneration(row) : null;
      }
      /**
       * Stages candidates for a generation. Re-staging the same product replaces
       * its row, so a build interrupted halfway can simply be run again.
       */
      async stageCandidates(generation, candidates) {
        if (candidates.length === 0)
          return;
        const statements = [];
        for (const group of chunk(candidates, Math.floor(100 / CANDIDATE_COLUMNS))) {
          const values = group.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
          const bound = [];
          for (const c of group) {
            bound.push(generation, c.productId, c.slug, c.title, c.brand, c.categorySlug, c.dataVerifiedAt, c.searchText, c.fromPrice ? c.fromPrice.amountMinor : null, c.fromPrice ? c.fromPrice.currency : null, c.offerCount, (0, d1_client_1.toInt)(c.eligible), c.reasonCode);
          }
          statements.push(this.db.prepare(`INSERT INTO catalog_publication_candidate
               (generation, product_id, slug, title, brand, category_slug,
                data_verified_at, search_text, from_price_minor, from_currency,
                offer_count, eligible, reason_code)
             VALUES ${values}
             ON CONFLICT (generation, product_id) DO UPDATE SET
               slug = excluded.slug,
               title = excluded.title,
               brand = excluded.brand,
               category_slug = excluded.category_slug,
               data_verified_at = excluded.data_verified_at,
               search_text = excluded.search_text,
               from_price_minor = excluded.from_price_minor,
               from_currency = excluded.from_currency,
               offer_count = excluded.offer_count,
               eligible = excluded.eligible,
               reason_code = excluded.reason_code`).bind(...bound));
        }
        await this.flush(statements);
      }
      /* ─────────────────────────── publishing ─────────────────────────── */
      async publish(generation, options) {
        const limits = options.limits ?? generation_1.DEFAULT_PUBLICATION_LIMITS;
        const record = await this.getGeneration(generation);
        if (!record) {
          throw new generation_1.GenerationRejectedError(generation, "unknown_generation", "no such generation");
        }
        const live = await this.liveGeneration();
        if (record.status === "live" && live === generation) {
          return {
            generation,
            publishedCount: await this.publishedCount(),
            opened: 0,
            closed: 0,
            refreshed: 0,
            unchanged: 0,
            previousGeneration: live,
            alreadyLive: true
          };
        }
        const eligibleCount = await this.countEligible(generation);
        if (record.status === "live" && live !== generation) {
          await this.commit(generation, eligibleCount, live, options);
          return {
            generation,
            publishedCount: await this.publishedCount(),
            opened: 0,
            closed: 0,
            refreshed: 0,
            unchanged: 0,
            previousGeneration: live,
            alreadyLive: false
          };
        }
        const liveCount = await this.publishedCount();
        const verdict = (0, generation_1.validateGeneration)({ generation, status: record.status, eligibleCount, liveCount }, limits);
        if (!verdict.ok) {
          throw new generation_1.GenerationRejectedError(generation, verdict.code, verdict.detail);
        }
        const diff = await this.diff(generation);
        const closes = diff.toClose.map((productId) => live === null ? this.db.prepare(`DELETE FROM catalog_published_product
                WHERE product_id = ? AND last_generation IS NULL`).bind(productId) : this.db.prepare(`UPDATE catalog_published_product
                  SET last_generation = ?
                WHERE product_id = ? AND last_generation IS NULL`).bind(live, productId));
        await this.flush(closes);
        await this.flush(this.openStatements(generation, options.at, diff.toOpen));
        await this.commit(generation, eligibleCount, live, options);
        await this.flush(diff.toRefresh.map((row) => this.db.prepare(`UPDATE catalog_published_product
                SET data_verified_at = ?
              WHERE product_id = ? AND last_generation IS NULL`).bind(row.dataVerifiedAt, row.productId)));
        return {
          generation,
          publishedCount: diff.toOpen.length + diff.unchanged,
          opened: diff.toOpen.length,
          closed: diff.toClose.length,
          refreshed: diff.toRefresh.length,
          unchanged: diff.unchanged,
          previousGeneration: live,
          alreadyLive: false
        };
      }
      /**
       * The three statements that make a generation visible, in one batch.
       *
       * Each one is idempotent and the pointer move is guarded by the generation
       * it expects to replace, so running this twice either finishes the work or
       * refuses. It never publishes twice, and never silently discards whoever
       * moved the pointer in between.
       */
      async commit(generation, productCount, expectedLive, options) {
        const guard = expectedLive === null ? "live_generation IS NULL" : "live_generation = ?";
        const decidedBy = options.decidedBy ?? "automatic";
        const pointerBindings = expectedLive === null ? [generation, options.at, decidedBy] : [generation, options.at, decidedBy, expectedLive];
        const results = await this.db.batch([
          this.db.prepare(`UPDATE catalog_publication_generation
              SET status = 'live', completed_at = ?, product_count = ?
            WHERE generation = ? AND status = 'building'`).bind(options.at, productCount, generation),
          this.db.prepare(`UPDATE catalog_publication_generation
              SET status = 'superseded'
            WHERE status = 'live' AND generation <> ?`).bind(generation),
          this.db.prepare(`UPDATE catalog_publication_pointer
              SET live_generation = ?, updated_at = ?, updated_by = ?
            WHERE id = 1 AND ${guard}`).bind(...pointerBindings)
        ]);
        if (Number(results[results.length - 1]?.meta?.changes ?? 0) !== 1) {
          throw new generation_1.PointerMovedError(expectedLive, generation);
        }
      }
      /**
       * Moves the pointer back to a generation that was live before.
       *
       * Nothing is reconstructed: the rows closed when that generation was
       * superseded are still inside its interval, so pointing at it again restores
       * exactly the catalogue it served.
       */
      async rollbackTo(generation, options) {
        const target = await this.getGeneration(generation);
        if (!target) {
          throw new generation_1.GenerationRejectedError(generation, "unknown_generation", "no such generation");
        }
        if (target.status !== "live" && target.status !== "superseded") {
          throw new generation_1.GenerationRejectedError(generation, "not_building", `status is '${target.status}'; only a generation that was published can be returned to`);
        }
        const from = await this.liveGeneration();
        if (from !== null && generation > from) {
          throw new generation_1.GenerationRejectedError(generation, "unknown_generation", `generation ${generation} is ahead of the live generation ${from}; rollback moves the pointer back, and rolling forward is publication`);
        }
        const guard = from === null ? "live_generation IS NULL" : "live_generation = ?";
        const bindings = from === null ? [generation, options.at, options.decidedBy] : [generation, options.at, options.decidedBy, from];
        const commit = [
          this.db.prepare(
            /*
             * completed_at has to be set here, not only the status. The ledger
             * carries CHECK ((status = 'building') = (completed_at IS NULL)), so
             * moving a generation that is still BUILDING to 'rolled_back' while
             * leaving completed_at NULL violates it — which is how this was
             * found, from the rollback-during-publish test rather than by
             * reading the migration.
             *
             * COALESCE so a generation that already finished keeps the time it
             * actually finished.
             */
            `UPDATE catalog_publication_generation
              SET status = 'rolled_back',
                  completed_at = COALESCE(completed_at, ?),
                  detail = ?
            WHERE generation > ? AND status IN ('live','building')`
          ).bind(options.at, options.detail ?? `rolled back to ${generation}`, generation),
          this.db.prepare(`UPDATE catalog_publication_generation SET status = 'live' WHERE generation = ?`).bind(generation),
          this.db.prepare(`UPDATE catalog_publication_pointer
              SET live_generation = ?, updated_at = ?, updated_by = ?
            WHERE id = 1 AND ${guard}`).bind(...bindings)
        ];
        const results = await this.db.batch(commit);
        if (Number(results[results.length - 1]?.meta?.changes ?? 0) !== 1) {
          throw new generation_1.PointerMovedError(from, generation);
        }
        await this.db.batch([
          this.db.prepare("DELETE FROM catalog_published_product WHERE first_generation > ?").bind(generation),
          this.db.prepare("DELETE FROM catalog_publication_candidate WHERE generation > ?").bind(generation)
        ]);
        return { from, to: generation, publishedCount: await this.publishedCount() };
      }
      /**
       * Abandons a generation under construction, with its candidates AND the
       * published rows it had already opened.
       *
       * THE OPENED ROWS ARE THE REASON THIS IS NOT JUST A STATUS CHANGE. A
       * generation that crashed after its open phase has rows with
       * last_generation IS NULL, invisible at the live generation but still
       * occupying `published_product_open` — so the NEXT generation's attempt to
       * open a row for the same product would be refused by that index. Leaving
       * them would make one failed publication poison every later one.
       *
       * Rows that generation CLOSED are left alone: a row closed at the live
       * generation is still inside the interval a reader at the live generation
       * asks for, so the public catalogue never saw the close.
       */
      async abandon(generation, options) {
        await this.db.batch([
          this.db.prepare("DELETE FROM catalog_publication_candidate WHERE generation = ?").bind(generation),
          this.db.prepare("DELETE FROM catalog_published_product WHERE first_generation = ?").bind(generation),
          this.db.prepare(`UPDATE catalog_publication_generation
              SET status = 'abandoned', completed_at = ?, detail = ?
            WHERE generation = ? AND status = 'building'`).bind(options.at, options.detail, generation)
        ]);
      }
      /* ─────────────────────────── retention ─────────────────────────── */
      /**
       * Deletes history older than the generations kept for rollback, with a hard
       * cap on how much one call may remove.
       *
       * The live generation is never touched, and neither is any generation a
       * published row still needs, because deleting those would break the foreign
       * keys the interval table depends on.
       */
      async prune(options) {
        if (options.keep < 1) {
          throw new RangeError("keep must be at least 1; keeping none removes rollback");
        }
        const live = await this.liveGeneration();
        if (live === null) {
          return {
            oldestKept: null,
            candidatesDeleted: 0,
            publishedDeleted: 0,
            generationsDeleted: 0,
            truncated: false
          };
        }
        const kept = await this.db.prepare(`SELECT generation FROM catalog_publication_generation
          WHERE generation <= ? ORDER BY generation DESC LIMIT ?`).bind(live, options.keep).all();
        const oldestKept = kept.results.length ? (0, d1_client_1.exactInteger)(kept.results[kept.results.length - 1].generation, "oldestKept") : live;
        let budget = options.maxDeletes;
        const spend = /* @__PURE__ */ __name(async (statement) => {
          if (budget <= 0)
            return 0;
          const out = await statement.run();
          const changes = Number(out.meta?.changes ?? 0);
          budget -= changes;
          return changes;
        }, "spend");
        const candidatesDeleted = await spend(this.db.prepare(`DELETE FROM catalog_publication_candidate
            WHERE generation < ?
              AND rowid IN (SELECT rowid FROM catalog_publication_candidate
                             WHERE generation < ? LIMIT ?)`).bind(oldestKept, oldestKept, budget));
        const publishedDeleted = await spend(this.db.prepare(`DELETE FROM catalog_published_product
            WHERE last_generation IS NOT NULL
              AND last_generation < ?
              AND rowid IN (SELECT rowid FROM catalog_published_product
                             WHERE last_generation IS NOT NULL AND last_generation < ?
                             LIMIT ?)`).bind(oldestKept, oldestKept, Math.max(budget, 0)));
        const generationsDeleted = await spend(this.db.prepare(`DELETE FROM catalog_publication_generation
            WHERE generation < ?
              AND generation NOT IN (SELECT first_generation FROM catalog_published_product)
              AND generation NOT IN (SELECT last_generation FROM catalog_published_product
                                      WHERE last_generation IS NOT NULL)
              AND generation NOT IN (SELECT generation FROM catalog_publication_candidate)
              AND generation <> COALESCE(
                    (SELECT live_generation FROM catalog_publication_pointer WHERE id = 1), -1)`).bind(oldestKept));
        return {
          oldestKept,
          candidatesDeleted,
          publishedDeleted,
          generationsDeleted,
          truncated: budget <= 0
        };
      }
      /* ──────────────────────────── internals ──────────────────────────── */
      async nextGenerationNumber() {
        const row = await this.db.prepare("SELECT COALESCE(MAX(generation), 0) AS n FROM catalog_publication_generation").first();
        return (0, d1_client_1.exactInteger)(row?.n ?? 0, "maxGeneration") + 1;
      }
      async countEligible(generation) {
        const row = await this.db.prepare("SELECT COUNT(*) AS n FROM catalog_publication_candidate WHERE generation = ? AND eligible = 1").bind(generation).first();
        return (0, d1_client_1.exactInteger)(row?.n ?? 0, "eligibleCount");
      }
      /**
       * What this generation changes relative to the live one.
       *
       * THE WHOLE POINT IS WHAT IS MISSING FROM THE RESULT: a product whose
       * published row already says what the candidate says appears in neither
       * list, so an unchanged catalogue costs no writes at all. That is why
       * publication can run twice a day on the free tier.
       */
      async diff(generation) {
        const candidates = await this.db.prepare(`SELECT product_id, slug, title, brand, category_slug, data_verified_at,
                search_text, from_price_minor, from_currency, offer_count,
                eligible, reason_code
           FROM catalog_publication_candidate
          WHERE generation = ? AND eligible = 1`).bind(generation).all();
        const open = await this.db.prepare(`SELECT product_id, slug, title, brand, category_slug, data_verified_at,
                search_text, from_price_minor, from_currency, offer_count
           FROM catalog_published_product
          WHERE last_generation IS NULL`).all();
        const published = new Map(open.results.map((r) => [String(r.product_id), r]));
        const toOpen = [];
        const toClose = [];
        const toRefresh = [];
        let unchanged = 0;
        for (const row of candidates.results) {
          const candidate = toCandidate(row);
          const existing = published.get(candidate.productId);
          published.delete(candidate.productId);
          if (!existing) {
            toOpen.push(candidate);
          } else if (differs(existing, candidate)) {
            toClose.push(candidate.productId);
            toOpen.push(candidate);
          } else {
            unchanged += 1;
            if (String(existing.data_verified_at) !== candidate.dataVerifiedAt) {
              toRefresh.push({
                productId: candidate.productId,
                dataVerifiedAt: candidate.dataVerifiedAt
              });
            }
          }
        }
        for (const productId of published.keys())
          toClose.push(productId);
        return { toOpen, toClose, toRefresh, unchanged };
      }
      openStatements(generation, at, rows) {
        const statements = [];
        for (const group of chunk(rows, Math.floor(100 / PUBLISHED_COLUMNS))) {
          const values = group.map(() => "(?,?,?,?,?,?,?,?,?,?,?,?)").join(",");
          const bound = [];
          for (const c of group) {
            bound.push(c.productId, generation, null, at, c.slug, c.title, c.brand, c.categorySlug, c.dataVerifiedAt, c.searchText, c.fromPrice ? c.fromPrice.amountMinor : null, c.fromPrice ? c.fromPrice.currency : null);
          }
          statements.push(this.db.prepare(
            /*
             * DO NOTHING on the PRIMARY KEY ONLY, not `INSERT OR IGNORE`.
             *
             * Re-running the open phase must insert nothing the second time —
             * that is the idempotence this relies on. But OR IGNORE swallows
             * EVERY constraint violation, including the partial unique index
             * that guarantees one open row per product. If that index were
             * ever hit, OR IGNORE would quietly drop the product from the
             * catalogue; naming the conflict target makes it raise instead.
             */
            `INSERT INTO catalog_published_product
               (product_id, first_generation, last_generation, published_at,
                slug, title, brand, category_slug, data_verified_at, search_text,
                from_price_minor, from_currency)
             VALUES ${values}
             ON CONFLICT (product_id, first_generation) DO NOTHING`
          ).bind(...bound));
        }
        for (const group of chunk(rows, 50)) {
          for (const c of group) {
            statements.push(this.db.prepare(`UPDATE catalog_published_product SET offer_count = ?
                WHERE product_id = ? AND first_generation = ?`).bind(c.offerCount, c.productId, generation));
          }
        }
        return statements;
      }
      async flush(statements) {
        for (let i = 0; i < statements.length; i += BATCH) {
          await this.db.batch(statements.slice(i, i + BATCH));
        }
      }
    };
    exports.GenerationPublisher = GenerationPublisher;
    function chunk(items, size) {
      const out = [];
      const step = Math.max(1, size);
      for (let i = 0; i < items.length; i += step)
        out.push(items.slice(i, i + step));
      return out;
    }
    __name(chunk, "chunk");
    var text = /* @__PURE__ */ __name((value) => value === null || value === void 0 ? null : String(value), "text");
    function toGeneration(row) {
      return {
        generation: (0, d1_client_1.exactInteger)(row.generation, "generation"),
        status: String(row.status),
        startedAt: String(row.started_at),
        completedAt: text(row.completed_at),
        sourceRunId: text(row.source_run_id),
        productCount: row.product_count === null || row.product_count === void 0 ? null : (0, d1_client_1.exactInteger)(row.product_count, "product_count"),
        decidedBy: String(row.decided_by),
        detail: text(row.detail)
      };
    }
    __name(toGeneration, "toGeneration");
    function toCandidate(row) {
      const minor = row.from_price_minor;
      return {
        productId: String(row.product_id),
        slug: String(row.slug),
        title: String(row.title),
        brand: text(row.brand),
        categorySlug: text(row.category_slug),
        dataVerifiedAt: String(row.data_verified_at),
        searchText: String(row.search_text),
        fromPrice: minor === null || minor === void 0 ? null : {
          amountMinor: (0, d1_client_1.exactInteger)(minor, "from_price_minor"),
          currency: String(row.from_currency)
        },
        offerCount: (0, d1_client_1.exactInteger)(row.offer_count ?? 0, "offer_count"),
        eligible: (0, d1_client_1.fromInt)(row.eligible ?? 1),
        reasonCode: String(row.reason_code ?? "eligible")
      };
    }
    __name(toCandidate, "toCandidate");
    function differs(existing, candidate) {
      const minor = existing.from_price_minor;
      return String(existing.slug) !== candidate.slug || String(existing.title) !== candidate.title || text(existing.brand) !== candidate.brand || text(existing.category_slug) !== candidate.categorySlug || String(existing.search_text) !== candidate.searchText || (minor === null || minor === void 0 ? null : (0, d1_client_1.exactInteger)(minor, "from_price_minor")) !== (candidate.fromPrice ? candidate.fromPrice.amountMinor : null) || text(existing.from_currency) !== (candidate.fromPrice ? candidate.fromPrice.currency : null) || (0, d1_client_1.exactInteger)(existing.offer_count ?? 0, "offer_count") !== candidate.offerCount;
    }
    __name(differs, "differs");
    function isUniqueViolation(error) {
      const message = error instanceof Error ? error.message : String(error);
      return /UNIQUE constraint failed/i.test(message);
    }
    __name(isUniqueViolation, "isUniqueViolation");
  }
});

// ../../services/catalog/dist/freshness.js
var require_freshness = __commonJS({
  "../../services/catalog/dist/freshness.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.MAX_EXPORT_SPREAD_MS = exports.MAX_CLOCK_SKEW_MS = exports.MAX_FEED_AGE_MS = void 0;
    exports.feedExportedAt = feedExportedAt;
    exports.feedExportWindow = feedExportWindow;
    exports.assessFeedWindow = assessFeedWindow;
    exports.assessFeedFreshness = assessFeedFreshness;
    exports.isReleasable = isReleasable;
    exports.describeFreshness = describeFreshness;
    exports.MAX_FEED_AGE_MS = 48 * 60 * 60 * 1e3;
    exports.MAX_CLOCK_SKEW_MS = 5 * 60 * 1e3;
    exports.MAX_EXPORT_SPREAD_MS = 60 * 60 * 1e3;
    function feedExportedAt(rows) {
      let newest = Number.NEGATIVE_INFINITY;
      for (const row of rows) {
        const raw = row.fields.lastUpdated;
        if (raw === "")
          continue;
        const t = new Date(raw).getTime();
        if (Number.isNaN(t))
          continue;
        if (t > newest)
          newest = t;
      }
      return newest === Number.NEGATIVE_INFINITY ? null : new Date(newest).toISOString();
    }
    __name(feedExportedAt, "feedExportedAt");
    function feedExportWindow(rows) {
      let oldest = Number.POSITIVE_INFINITY;
      let newest = Number.NEGATIVE_INFINITY;
      let timestamped = 0;
      for (const row of rows) {
        const raw = row.fields.lastUpdated;
        if (raw === "")
          continue;
        const t = new Date(raw).getTime();
        if (Number.isNaN(t))
          continue;
        timestamped += 1;
        if (t < oldest)
          oldest = t;
        if (t > newest)
          newest = t;
      }
      if (timestamped === 0) {
        return {
          oldestAt: null,
          newestAt: null,
          spreadMs: 0,
          rowsTotal: rows.length,
          rowsTimestamped: 0
        };
      }
      return {
        oldestAt: new Date(oldest).toISOString(),
        newestAt: new Date(newest).toISOString(),
        spreadMs: newest - oldest,
        rowsTotal: rows.length,
        rowsTimestamped: timestamped
      };
    }
    __name(feedExportWindow, "feedExportWindow");
    function assessFeedWindow(window, now, maxAgeMs = exports.MAX_FEED_AGE_MS) {
      if (window.rowsTotal === 0 || window.rowsTimestamped === 0 || window.oldestAt === null) {
        return { kind: "absent" };
      }
      if (window.rowsTimestamped < window.rowsTotal) {
        return {
          kind: "incomplete",
          rowsMissing: window.rowsTotal - window.rowsTimestamped,
          rowsTotal: window.rowsTotal
        };
      }
      if (window.spreadMs > exports.MAX_EXPORT_SPREAD_MS) {
        return {
          kind: "inconsistent",
          spreadMs: window.spreadMs,
          oldestAt: window.oldestAt,
          newestAt: window.newestAt
        };
      }
      return assessFeedFreshness(window.oldestAt, now, maxAgeMs);
    }
    __name(assessFeedWindow, "assessFeedWindow");
    function assessFeedFreshness(exportedAt, now, maxAgeMs = exports.MAX_FEED_AGE_MS) {
      if (exportedAt === null || exportedAt === void 0 || exportedAt.trim() === "") {
        return { kind: "absent" };
      }
      const exported = new Date(exportedAt).getTime();
      if (Number.isNaN(exported))
        return { kind: "unparsable" };
      const nowMs = now.getTime();
      if (Number.isNaN(nowMs))
        return { kind: "unparsable" };
      const ageMs = nowMs - exported;
      if (ageMs < -exports.MAX_CLOCK_SKEW_MS) {
        return { kind: "future", exportedAt, skewMs: -ageMs };
      }
      const effectiveAge = Math.max(ageMs, 0);
      if (effectiveAge > maxAgeMs) {
        return { kind: "stale", exportedAt, ageMs: effectiveAge };
      }
      return { kind: "fresh", exportedAt, ageMs: effectiveAge };
    }
    __name(assessFeedFreshness, "assessFeedFreshness");
    function isReleasable(freshness) {
      return freshness.kind === "fresh";
    }
    __name(isReleasable, "isReleasable");
    var HOUR_MS = 60 * 60 * 1e3;
    function hours(ms) {
      return `${(ms / HOUR_MS).toFixed(1)}h`;
    }
    __name(hours, "hours");
    function describeFreshness(freshness, maxAgeMs = exports.MAX_FEED_AGE_MS) {
      switch (freshness.kind) {
        case "fresh":
          return `feed exported ${freshness.exportedAt} (${hours(freshness.ageMs)} old, limit ${hours(maxAgeMs)})`;
        case "stale":
          return `feed is ${hours(freshness.ageMs)} old, older than the ${hours(maxAgeMs)} limit (exported ${freshness.exportedAt})`;
        case "future":
          return `feed is dated ${hours(freshness.skewMs)} in the future (exported ${freshness.exportedAt}), beyond the ${Math.round(exports.MAX_CLOCK_SKEW_MS / 6e4)}-minute clock-skew tolerance`;
        case "unparsable":
          return "feed export timestamp could not be read as an instant";
        case "absent":
          return "feed carries no export timestamp";
        case "incomplete":
          return `${freshness.rowsMissing} of ${freshness.rowsTotal} rows carry no readable timestamp, so the feed cannot be dated as a whole`;
        case "inconsistent":
          return `row timestamps span ${hours(freshness.spreadMs)} (${freshness.oldestAt} to ${freshness.newestAt}), too wide for one export \u2014 LAST_UPDATED is not dating the generation run`;
      }
    }
    __name(describeFreshness, "describeFreshness");
  }
});

// ../../services/catalog/dist/product/classify.js
var require_classify = __commonJS({
  "../../services/catalog/dist/product/classify.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.slugifyCategory = slugifyCategory;
    exports.classifyFromProductType = classifyFromProductType;
    exports.normaliseSpecification = normaliseSpecification;
    function slugifyCategory(name) {
      return name.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    }
    __name(slugifyCategory, "slugifyCategory");
    function classifyFromProductType(productType) {
      if (productType === null || productType.trim() === "") {
        return { categorySlug: null, path: [], reason: "no_product_type" };
      }
      const names = productType.split(">").map((part) => part.trim()).filter((part) => part !== "");
      if (names.length === 0) {
        return { categorySlug: null, path: [], reason: "no_product_type" };
      }
      const path = [];
      let parentSlug = null;
      for (const name of names) {
        const own = slugifyCategory(name);
        if (own === "")
          continue;
        const slug = parentSlug === null ? own : `${parentSlug}/${own}`;
        path.push({ slug, name, parentSlug });
        parentSlug = slug;
      }
      if (path.length === 0) {
        return { categorySlug: null, path: [], reason: "no_product_type" };
      }
      return { categorySlug: path[path.length - 1].slug, path, reason: "classified" };
    }
    __name(classifyFromProductType, "classifyFromProductType");
    var UNITS = /* @__PURE__ */ new Set([
      "mm",
      "cm",
      "m",
      "in",
      "ft",
      "mg",
      "g",
      "kg",
      "oz",
      "lb",
      "ml",
      "l",
      "floz",
      "mw",
      "w",
      "kw",
      "mah",
      "wh",
      "v",
      "a",
      "hz",
      "khz",
      "mhz",
      "ghz",
      "kb",
      "mb",
      "gb",
      "tb",
      "db",
      "ohm",
      "px",
      "ppi",
      "dpi",
      "h",
      "min",
      "s",
      "ms",
      "%"
    ]);
    function normaliseSpecification(label, value) {
      const trimmedLabel = label.trim();
      const trimmedValue = value.trim();
      const plain = {
        label: trimmedLabel,
        value: trimmedValue,
        valueNum: null,
        unit: null
      };
      if (trimmedLabel === "" || trimmedValue === "")
        return plain;
      const match = /^(-?\d+(?:[.,]\d+)?)\s*([a-zA-Z%]{1,4})?$/.exec(trimmedValue);
      if (!match)
        return plain;
      const magnitude = Number(match[1].replace(",", "."));
      if (!Number.isFinite(magnitude))
        return plain;
      const unit = match[2] === void 0 ? null : match[2].toLowerCase();
      if (unit !== null && !UNITS.has(unit)) {
        return plain;
      }
      return { label: trimmedLabel, value: trimmedValue, valueNum: magnitude, unit };
    }
    __name(normaliseSpecification, "normaliseSpecification");
  }
});

// ../../services/catalog/dist/feed/cj-shopping-feed.js
var require_cj_shopping_feed = __commonJS({
  "../../services/catalog/dist/feed/cj-shopping-feed.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.SHOPPING_FEED_NO_FEE_COLUMN = void 0;
    exports.parseShoppingFeed = parseShoppingFeed;
    var COLUMN_CANDIDATES = {
      id: ["id", "offer_id", "sku"],
      gtin: ["gtin", "upc", "ean"],
      mpn: ["mpn"],
      brand: ["brand", "manufacturer"],
      title: ["title", "name"],
      description: ["description"],
      price: ["price"],
      salePrice: ["sale_price"],
      availability: ["availability"],
      condition: ["condition"],
      link: ["link", "product_url", "buy_url"],
      imageLink: ["image_link", "image_url"],
      lastUpdated: ["last_updated"],
      productType: ["product_type", "google_product_category_name", "google_product_category"],
      // CJ splits the Google `shipping` attribute across several structured
      // columns instead of emitting a packed one, so all the shapes are tried.
      shippingPacked: [
        "shipping",
        "shipping(country:region:service:price)",
        "shipping(country:postal_code:service:price)",
        "shipping(country:location_id:service:price)",
        "shipping(country:location_group_name:service:price)"
      ],
      shippingPrice: ["shipping(price)"],
      shippingCountry: ["shipping(country)"]
    };
    var LOGICAL_FIELDS = Object.keys(COLUMN_CANDIDATES);
    function splitDelimited(source, delimiter) {
      const rows = [];
      let row = [];
      let field = "";
      let inQuotes = false;
      for (let i = 0; i < source.length; i += 1) {
        const char = source[i];
        if (inQuotes) {
          if (char === '"') {
            if (source[i + 1] === '"') {
              field += '"';
              i += 1;
            } else {
              inQuotes = false;
            }
          } else {
            field += char;
          }
          continue;
        }
        if (char === '"') {
          inQuotes = true;
        } else if (char === delimiter) {
          row.push(field);
          field = "";
        } else if (char === "\n") {
          row.push(field);
          rows.push(row);
          row = [];
          field = "";
        } else if (char !== "\r") {
          field += char;
        }
      }
      if (field !== "" || row.length > 0) {
        row.push(field);
        rows.push(row);
      }
      return rows;
    }
    __name(splitDelimited, "splitDelimited");
    function parseShoppingFeed(text, options = {}) {
      if (typeof text !== "string") {
        throw new TypeError("parseShoppingFeed expects the feed as a string");
      }
      const delimiter = options.delimiter ?? "	";
      const body = text.charCodeAt(0) === 65279 ? text.slice(1) : text;
      const lines = splitDelimited(body, delimiter);
      if (lines.length === 0) {
        return {
          headers: [],
          columnCount: 0,
          rows: [],
          malformed: [],
          missingColumns: LOGICAL_FIELDS
        };
      }
      const headers = lines[0].map((h) => h.trim());
      const columnCount = headers.length;
      const indexByHeader = /* @__PURE__ */ new Map();
      headers.forEach((header, index) => {
        const key = header.toLowerCase();
        if (!indexByHeader.has(key))
          indexByHeader.set(key, index);
      });
      const columnIndex = {};
      const missingColumns = [];
      for (const field of LOGICAL_FIELDS) {
        const found = COLUMN_CANDIDATES[field].find((name) => indexByHeader.has(name));
        if (found === void 0) {
          columnIndex[field] = -1;
          missingColumns.push(field);
        } else {
          columnIndex[field] = indexByHeader.get(found);
        }
      }
      const rows = [];
      const malformed = [];
      for (let i = 1; i < lines.length; i += 1) {
        const cells = lines[i];
        const rowNumber = i + 1;
        if (cells.every((c) => c.trim() === "")) {
          malformed.push({ rowNumber, reason: "blank-line", columns: cells.length });
          continue;
        }
        if (cells.length !== columnCount) {
          malformed.push({ rowNumber, reason: "column-count-mismatch", columns: cells.length });
          continue;
        }
        const fields = {};
        for (const field of LOGICAL_FIELDS) {
          const index = columnIndex[field];
          fields[field] = index === -1 ? "" : (cells[index] ?? "").trim();
        }
        rows.push({ rowNumber, fields });
      }
      return { headers, columnCount, rows, malformed, missingColumns };
    }
    __name(parseShoppingFeed, "parseShoppingFeed");
    exports.SHOPPING_FEED_NO_FEE_COLUMN = "Shopping (Google Format) defines no mandatory-fee column; checkout fees are unknown";
  }
});

// ../../services/catalog/dist/catalog-guard.js
var require_catalog_guard = __commonJS({
  "../../services/catalog/dist/catalog-guard.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.isValidGtin = isValidGtin;
    exports.isHttpsUrl = isHttpsUrl;
    exports.buildCatalog = buildCatalog;
    var offer_1 = require_offer();
    var money_1 = require_money();
    var cj_shopping_feed_1 = require_cj_shopping_feed();
    var MERCHANT_ID = /^[a-z0-9][a-z0-9-]*$/;
    var SOURCE_FEED = /^[A-Za-z0-9:_.-]+$/;
    var MAX_CLOCK_SKEW_MS = 48 * 60 * 60 * 1e3;
    var AVAILABILITY = {
      "in stock": "in_stock",
      in_stock: "in_stock",
      "out of stock": "out_of_stock",
      out_of_stock: "out_of_stock",
      preorder: "preorder",
      backorder: "backorder"
    };
    var CONDITION = {
      new: "new",
      refurbished: "refurbished",
      used: "used"
    };
    function isValidGtin(value) {
      if (!/^\d{8}$|^\d{12}$|^\d{13}$|^\d{14}$/.test(value))
        return false;
      const digits = [...value].map(Number);
      const check = digits.pop();
      const sum = digits.reverse().reduce((total, digit, index) => total + digit * (index % 2 === 0 ? 3 : 1), 0);
      return (10 - sum % 10) % 10 === check;
    }
    __name(isValidGtin, "isValidGtin");
    var HTTPS_URL = /^https:\/\/[^\s/?#\x00-\x1f]+(?:[/?#][^\s\x00-\x1f]*)?$/;
    function isHttpsUrl(value) {
      return HTTPS_URL.test(value);
    }
    __name(isHttpsUrl, "isHttpsUrl");
    function readShipping(row, currency, sourceFeed) {
      const splitPrice = row.fields.shippingPrice;
      const splitCountry = row.fields.shippingCountry.toUpperCase();
      if (splitPrice !== "") {
        const parsed = (0, money_1.parseBareAmount)(splitPrice, currency);
        if (parsed.ok && /^[A-Z]{2}$/.test(splitCountry)) {
          return (0, offer_1.verifiedShipping)(parsed.money, splitCountry, `${sourceFeed}#SHIPPING(PRICE)`);
        }
        return (0, offer_1.missingShipping)(parsed.ok ? "provider stated a shipping price with no destination country" : "provider shipping price could not be read as an amount");
      }
      const packed = row.fields.shippingPacked;
      if (packed === "") {
        return (0, offer_1.missingShipping)("provider feed carries no shipping value for this offer");
      }
      const entries = packed.split(/[,;]/).map((entry) => entry.trim()).filter((entry) => entry !== "");
      for (const entry of entries) {
        const parts = entry.split(":").map((part) => part.trim());
        const country = (parts[0] ?? "").toUpperCase();
        const amount = parts[parts.length - 1] ?? "";
        if (!/^[A-Z]{2}$/.test(country))
          continue;
        const parsed = (0, money_1.parseBareAmount)(amount, currency);
        if (!parsed.ok)
          continue;
        if (country === "US" || entries.length === 1) {
          return (0, offer_1.verifiedShipping)(parsed.money, country, `${sourceFeed}#shipping`);
        }
      }
      return (0, offer_1.missingShipping)("provider shipping value states no usable country and amount pair");
    }
    __name(readShipping, "readShipping");
    function buildCatalog(parse, source) {
      if (!MERCHANT_ID.test(source.merchantId)) {
        throw new TypeError("invalid merchantId: expected lower-case kebab-case");
      }
      if (!SOURCE_FEED.test(source.sourceFeed)) {
        throw new TypeError("invalid sourceFeed label: use a plain provenance token, not a URL");
      }
      const feedSnapshot = new Date(source.feedSnapshotAt);
      if (Number.isNaN(feedSnapshot.getTime())) {
        throw new TypeError("invalid feedSnapshotAt: expected an ISO-8601 instant");
      }
      const now = source.now ?? /* @__PURE__ */ new Date();
      const offers = [];
      const rejected = [];
      const seen = /* @__PURE__ */ new Set();
      for (const row of parse.rows) {
        const reasons = [];
        const f = row.fields;
        const merchantOfferId = f.id;
        if (merchantOfferId === "")
          reasons.push("missing-offer-id");
        if (f.title === "")
          reasons.push("missing-title");
        if (f.brand === "")
          reasons.push("missing-brand");
        const gtin = isValidGtin(f.gtin) ? f.gtin : null;
        const mpn = f.mpn === "" ? null : f.mpn;
        if (gtin === null && !(f.brand !== "" && mpn !== null))
          reasons.push("weak-identity");
        const price = (0, money_1.parseFeedMoney)(f.price);
        let listPrice = null;
        if (!price.ok) {
          reasons.push("invalid-price");
        } else if (price.money.amountMinor <= 0) {
          reasons.push("non-positive-price");
        } else {
          listPrice = price.money;
        }
        let salePrice = null;
        if (f.salePrice !== "") {
          const sale = (0, money_1.parseFeedMoney)(f.salePrice);
          if (!sale.ok) {
            reasons.push("invalid-sale-price");
          } else if (sale.money.amountMinor <= 0) {
            reasons.push("invalid-sale-price");
          } else if (listPrice !== null && sale.money.currency !== listPrice.currency) {
            reasons.push("price-currency-mismatch");
          } else {
            salePrice = sale.money;
          }
        }
        const availability = AVAILABILITY[f.availability.toLowerCase()];
        if (availability === void 0)
          reasons.push("invalid-availability");
        const condition = CONDITION[f.condition.toLowerCase()];
        if (condition === void 0)
          reasons.push("invalid-condition");
        if (!isHttpsUrl(f.link))
          reasons.push("invalid-product-url");
        if (!isHttpsUrl(f.imageLink))
          reasons.push("invalid-image-url");
        const snapshotRaw = f.lastUpdated === "" ? source.feedSnapshotAt : f.lastUpdated;
        const snapshot = new Date(snapshotRaw);
        if (Number.isNaN(snapshot.getTime())) {
          reasons.push("invalid-snapshot-timestamp");
        } else if (snapshot.getTime() - now.getTime() > MAX_CLOCK_SKEW_MS) {
          reasons.push("future-snapshot-timestamp");
        }
        if (merchantOfferId !== "" && seen.has(merchantOfferId)) {
          reasons.push("duplicate-offer-id");
        }
        if (reasons.length > 0 || listPrice === null || availability === void 0 || condition === void 0) {
          rejected.push({
            rowNumber: row.rowNumber,
            merchantOfferId: merchantOfferId === "" ? null : merchantOfferId,
            reasons
          });
          continue;
        }
        seen.add(merchantOfferId);
        const mandatoryFees = {
          kind: "UNKNOWN",
          reason: cj_shopping_feed_1.SHOPPING_FEED_NO_FEE_COLUMN
        };
        offers.push({
          offerId: `${source.merchantId}:${merchantOfferId}`,
          merchantId: source.merchantId,
          merchantOfferId,
          gtin,
          mpn,
          brand: f.brand,
          title: f.title,
          listPrice,
          salePrice,
          availability,
          condition,
          productUrl: f.link,
          imageUrl: f.imageLink,
          shipping: readShipping(row, listPrice.currency, source.sourceFeed),
          mandatoryFees,
          // Verbatim, trimmed, or null. The feed was already parsing this column
          // and then dropping it, which is why no product could be classified.
          productType: f.productType.trim() === "" ? null : f.productType.trim(),
          snapshotAt: snapshot.toISOString(),
          sourceFeed: source.sourceFeed
        });
      }
      return { offers, rejected };
    }
    __name(buildCatalog, "buildCatalog");
  }
});

// ../../services/catalog/dist/product/identity.js
var require_identity = __commonJS({
  "../../services/catalog/dist/product/identity.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.normaliseBrand = normaliseBrand;
    exports.normaliseMpn = normaliseMpn;
    exports.toGtin14 = toGtin14;
    exports.productIdentity = productIdentity;
    exports.secondaryBrandMpnKey = secondaryBrandMpnKey;
    var catalog_guard_1 = require_catalog_guard();
    var LEGAL_SUFFIXES = /* @__PURE__ */ new Set([
      "inc",
      "llc",
      "ltd",
      "limited",
      "gmbh",
      "corp",
      "corporation",
      "co",
      "company",
      "plc",
      "sa",
      "sas",
      "bv",
      "nv",
      "ag",
      "ab",
      "oy",
      "as",
      "pty",
      "srl",
      "spa",
      "kg",
      "kk"
    ]);
    function normaliseBrand(raw) {
      const folded = raw.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
      if (folded === "")
        return "";
      const words = folded.split(" ");
      while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1])) {
        words.pop();
      }
      return words.join(" ");
    }
    __name(normaliseBrand, "normaliseBrand");
    function normaliseMpn(raw) {
      return raw.toUpperCase().replace(/[^A-Z0-9]+/g, "");
    }
    __name(normaliseMpn, "normaliseMpn");
    function toGtin14(validGtin) {
      const digits = validGtin.replace(/\D/g, "");
      if (digits.length > 14) {
        throw new RangeError(`not a GTIN: ${digits.length} digits`);
      }
      return digits.padStart(14, "0");
    }
    __name(toGtin14, "toGtin14");
    function productIdentity(offer) {
      if (offer.gtin !== null && (0, catalog_guard_1.isValidGtin)(offer.gtin)) {
        return { basis: "gtin", key: toGtin14(offer.gtin), confidence: "high" };
      }
      const brand = normaliseBrand(offer.brand);
      const mpn = offer.mpn === null ? "" : normaliseMpn(offer.mpn);
      if (brand !== "" && mpn !== "") {
        return { basis: "brand_mpn", key: `${brand}|${mpn}`, confidence: "medium" };
      }
      return {
        basis: null,
        key: null,
        confidence: null,
        reason: offer.gtin === null ? "no_gtin_no_mpn" : "invalid_gtin_no_mpn"
      };
    }
    __name(productIdentity, "productIdentity");
    function secondaryBrandMpnKey(offer) {
      const brand = normaliseBrand(offer.brand);
      const mpn = offer.mpn === null ? "" : normaliseMpn(offer.mpn);
      if (brand === "" || mpn === "")
        return null;
      return `${brand}|${mpn}`;
    }
    __name(secondaryBrandMpnKey, "secondaryBrandMpnKey");
  }
});

// ../../services/catalog/dist/product/match.js
var require_match = __commonJS({
  "../../services/catalog/dist/product/match.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.matchOffers = matchOffers;
    var identity_1 = require_identity();
    function matchOffers(offers) {
      const gtinsByBrandMpn = /* @__PURE__ */ new Map();
      for (const offer of offers) {
        const identity = (0, identity_1.productIdentity)(offer);
        if (identity.basis !== "gtin")
          continue;
        const alias = (0, identity_1.secondaryBrandMpnKey)(offer);
        if (alias === null)
          continue;
        const seen = gtinsByBrandMpn.get(alias) ?? /* @__PURE__ */ new Set();
        seen.add(identity.key);
        gtinsByBrandMpn.set(alias, seen);
      }
      const ambiguous = /* @__PURE__ */ new Set();
      const gtinForBrandMpn = /* @__PURE__ */ new Map();
      for (const [alias, gtins] of gtinsByBrandMpn) {
        if (gtins.size > 1)
          ambiguous.add(alias);
        else
          gtinForBrandMpn.set(alias, [...gtins][0]);
      }
      const drafts = /* @__PURE__ */ new Map();
      const unmatched = [];
      const reject = /* @__PURE__ */ __name((offer, reason, detail) => unmatched.push({
        offerId: offer.id,
        merchantId: offer.merchantId,
        merchantOfferId: offer.merchantOfferId,
        reason,
        detail
      }), "reject");
      for (const offer of offers) {
        const identity = (0, identity_1.productIdentity)(offer);
        if (identity.basis === null) {
          reject(offer, "no_identifier", identity.reason === "invalid_gtin_no_mpn" ? "the GTIN failed its check digit and there is no brand + MPN to fall back to" : "no GTIN and no brand + MPN");
          continue;
        }
        let productKey = identity.key;
        let basis = identity.basis;
        let confidence = identity.confidence;
        if (identity.basis === "brand_mpn") {
          if (ambiguous.has(identity.key)) {
            reject(offer, "ambiguous_identity", `brand + MPN '${identity.key}' is claimed by more than one GTIN, so this offer cannot be attached to a product without guessing which`);
            continue;
          }
          const viaGtin = gtinForBrandMpn.get(identity.key);
          if (viaGtin !== void 0) {
            productKey = viaGtin;
            basis = "gtin";
            confidence = "medium";
          }
        }
        const draft = drafts.get(productKey) ?? {
          basis,
          confidence,
          offerIds: [],
          aliasKeys: /* @__PURE__ */ new Set(),
          merchants: /* @__PURE__ */ new Map()
        };
        const already = draft.merchants.get(offer.merchantId);
        if (already !== void 0 && already !== offer.merchantOfferId) {
          reject(offer, "duplicate_within_merchant", `${offer.merchantId} already lists this product as '${already}'`);
          continue;
        }
        draft.merchants.set(offer.merchantId, offer.merchantOfferId);
        if (!draft.offerIds.includes(offer.id))
          draft.offerIds.push(offer.id);
        const alias = (0, identity_1.secondaryBrandMpnKey)(offer);
        if (alias !== null && alias !== productKey)
          draft.aliasKeys.add(alias);
        if (basis === "gtin")
          draft.basis = "gtin";
        if (confidence === "medium" && draft.confidence === "high")
          draft.confidence = "medium";
        drafts.set(productKey, draft);
      }
      const products = [...drafts.entries()].map(([productKey, draft]) => ({
        productKey,
        basis: draft.basis,
        confidence: draft.confidence,
        offerIds: draft.offerIds,
        aliasKeys: [...draft.aliasKeys].sort()
      })).sort((a, b) => a.productKey < b.productKey ? -1 : a.productKey > b.productKey ? 1 : 0);
      return { products, unmatched, ambiguousKeys: [...ambiguous].sort() };
    }
    __name(matchOffers, "matchOffers");
  }
});

// ../../services/catalog/dist/product/ranking.js
var require_ranking = __commonJS({
  "../../services/catalog/dist/product/ranking.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.storedAsOffer = storedAsOffer;
    exports.rankOffers = rankOffers;
    var offer_1 = require_offer();
    function storedAsOffer(stored) {
      const provenance = `${stored.sourceFeed}#${stored.merchantOfferId}`;
      const shipping = stored.shippingVerified && stored.shippingCost !== null && stored.shippingDestination !== null ? (0, offer_1.verifiedShipping)(stored.shippingCost, stored.shippingDestination, `stored:${provenance}`) : (0, offer_1.missingShipping)(stored.shippingVerified ? (
        // Unreachable through the store, which refuses to hold it: the
        // schema CHECKs pair the flag with the figure in both
        // directions. Treated as unverified rather than trusted, because
        // a half-known cost must never become a total.
        "stored offer claims verified shipping without a figure or destination"
      ) : "the source feed states no shipping cost");
      const mandatoryFees = stored.feesVerified && stored.feesTotal !== null ? { kind: "VERIFIED", total: stored.feesTotal, evidence: `stored:${provenance}` } : { kind: "UNKNOWN", reason: "the source feed has no column for mandatory fees" };
      return {
        offerId: stored.id,
        merchantId: stored.merchantId,
        merchantOfferId: stored.merchantOfferId,
        gtin: stored.gtin,
        mpn: stored.mpn,
        brand: stored.brand,
        title: stored.title,
        listPrice: stored.listPrice,
        salePrice: stored.salePrice,
        availability: stored.availability,
        condition: stored.condition,
        productUrl: stored.productUrl,
        imageUrl: stored.imageUrl,
        shipping,
        mandatoryFees,
        productType: stored.productType,
        snapshotAt: stored.snapshotAt,
        sourceFeed: stored.sourceFeed
      };
    }
    __name(storedAsOffer, "storedAsOffer");
    function rankOffers(offers) {
      const assessed = offers.map((stored) => {
        const offer = storedAsOffer(stored);
        return {
          offerId: stored.id,
          merchantId: stored.merchantId,
          delivered: (0, offer_1.deliveredCost)(offer),
          item: (0, offer_1.itemPrice)(offer),
          eligibility: (0, offer_1.deliveredPriceRankingEligibility)(offer)
        };
      });
      const eligible = assessed.filter((o) => o.eligibility.eligible && o.delivered.kind === "VERIFIED");
      const unranked = assessed.filter((o) => !(o.eligibility.eligible && o.delivered.kind === "VERIFIED"));
      const ranked = [...eligible].sort((a, b) => {
        const left = a.delivered;
        const right = b.delivered;
        if (left.total.currency !== right.total.currency) {
          return left.total.currency < right.total.currency ? -1 : 1;
        }
        if (left.total.amountMinor !== right.total.amountMinor) {
          return left.total.amountMinor - right.total.amountMinor;
        }
        return a.merchantId < b.merchantId ? -1 : a.merchantId > b.merchantId ? 1 : 0;
      });
      if (ranked.length === 0) {
        return { ranked, unranked, fromDelivered: null, fromReason: "no_eligible_offer" };
      }
      const currencies = new Set(ranked.map((o) => o.delivered.total.currency));
      if (currencies.size > 1) {
        return { ranked, unranked, fromDelivered: null, fromReason: "mixed_currency" };
      }
      return {
        ranked,
        unranked,
        fromDelivered: ranked[0].delivered.total,
        fromReason: "cheapest_verified_delivered_cost"
      };
    }
    __name(rankOffers, "rankOffers");
  }
});

// ../../services/catalog/dist/product/build.js
var require_build = __commonJS({
  "../../services/catalog/dist/product/build.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.ELIGIBLE = void 0;
    exports.buildProducts = buildProducts;
    exports.productSlug = productSlug;
    var freshness_1 = require_freshness();
    var classify_1 = require_classify();
    var identity_1 = require_identity();
    var match_1 = require_match();
    var ranking_1 = require_ranking();
    exports.ELIGIBLE = "eligible";
    function buildProducts(input) {
      const maxAgeMs = input.maxAgeMs ?? freshness_1.MAX_FEED_AGE_MS;
      const nowMs = input.now.getTime();
      const byId = new Map(input.offers.map((o) => [o.id, o]));
      const match = (0, match_1.matchOffers)(input.offers);
      const products = match.products.map((group) => {
        const offers = group.offerIds.map((id) => byId.get(id)).filter((o) => o !== void 0);
        const active = offers.filter((o) => o.state === "active");
        const approved = active.filter((o) => input.approvedMerchants.has(o.merchantId));
        const fresh = approved.filter((o) => {
          const seen = Date.parse(o.lastSeenAt);
          return Number.isFinite(seen) && nowMs - seen <= maxAgeMs;
        });
        const pool = fresh.length > 0 ? fresh : approved.length > 0 ? approved : active.length > 0 ? active : offers;
        const representative = [...pool].sort((a, b) => a.lastSeenAt < b.lastSeenAt ? 1 : a.lastSeenAt > b.lastSeenAt ? -1 : 0)[0];
        const ranking = (0, ranking_1.rankOffers)(fresh);
        const productType = findFirst(input.productTypeByOfferId, group.offerIds) ?? representative.productType ?? firstStatedProductType(pool);
        const classification = (0, classify_1.classifyFromProductType)(productType);
        const variantGroupId = findFirst(input.variantGroupByOfferId, group.offerIds) ?? null;
        let eligible = true;
        let reasonCode = exports.ELIGIBLE;
        if (active.length === 0) {
          eligible = false;
          reasonCode = "no_active_offer";
        } else if (approved.length === 0) {
          eligible = false;
          reasonCode = "merchant_not_approved";
        } else if (fresh.length === 0) {
          eligible = false;
          reasonCode = "stale_data";
        }
        const brand = representative.brand.trim() === "" ? null : representative.brand.trim();
        return {
          productKey: group.productKey,
          basis: group.basis,
          confidence: group.confidence,
          slug: productSlug(representative.title, group.productKey),
          title: representative.title,
          brand,
          brandNormalised: brand === null ? null : (0, identity_1.normaliseBrand)(brand) || null,
          categorySlug: classification.categorySlug,
          categoryPath: classification.path,
          gtin: representative.gtin,
          mpn: representative.mpn,
          variantGroupId,
          offerIds: group.offerIds,
          ranking,
          // The listing price is the cheapest VERIFIED delivered cost or nothing.
          // An item price presented as a "from" price is the half-truth the whole
          // delivered-cost machinery exists to refuse.
          fromPrice: ranking.fromDelivered,
          dataVerifiedAt: newestSeen(pool),
          searchText: searchTextFor(representative.title, brand, classification.path),
          eligible,
          reasonCode
        };
      });
      const eligibleCount = products.filter((p) => p.eligible).length;
      return {
        products,
        unmatched: match.unmatched,
        ambiguousKeys: match.ambiguousKeys,
        counts: {
          offers: input.offers.length,
          products: products.length,
          eligible: eligibleCount,
          withheld: products.length - eligibleCount,
          unmatched: match.unmatched.length
        }
      };
    }
    __name(buildProducts, "buildProducts");
    function findFirst(source, offerIds) {
      if (source === void 0)
        return null;
      for (const id of offerIds) {
        const value = source.get(id);
        if (value !== void 0 && value.trim() !== "")
          return value;
      }
      return null;
    }
    __name(findFirst, "findFirst");
    function firstStatedProductType(offers) {
      for (const offer of offers) {
        if (offer.productType !== null && offer.productType.trim() !== "")
          return offer.productType;
      }
      return null;
    }
    __name(firstStatedProductType, "firstStatedProductType");
    function newestSeen(offers) {
      let newest = offers[0].lastSeenAt;
      for (const offer of offers)
        if (offer.lastSeenAt > newest)
          newest = offer.lastSeenAt;
      return newest;
    }
    __name(newestSeen, "newestSeen");
    function productSlug(title, productKey) {
      const base = title.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 72).replace(/-+$/, "");
      const suffix = productKey.replace(/[^a-zA-Z0-9]+/g, "").slice(-12).toLowerCase();
      return base === "" ? suffix : `${base}-${suffix}`;
    }
    __name(productSlug, "productSlug");
    function searchTextFor(title, brand, path) {
      const parts = [title, brand ?? "", ...path.map((c) => c.name)];
      return parts.join(" ").normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    }
    __name(searchTextFor, "searchTextFor");
  }
});

// node-built-in-modules:node:crypto
import libDefault from "node:crypto";
var require_node_crypto = __commonJS({
  "node-built-in-modules:node:crypto"(exports, module) {
    module.exports = libDefault;
  }
});

// ../../services/catalog/dist/publication/fingerprint.js
var require_fingerprint = __commonJS({
  "../../services/catalog/dist/publication/fingerprint.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.catalogueFingerprint = catalogueFingerprint;
    var node_crypto_1 = require_node_crypto();
    function line(candidate) {
      return [
        candidate.productId,
        candidate.slug,
        candidate.title,
        candidate.brand ?? "",
        candidate.categorySlug ?? "",
        candidate.dataVerifiedAt,
        candidate.searchText,
        candidate.fromPrice ? String(candidate.fromPrice.amountMinor) : "",
        candidate.fromPrice ? candidate.fromPrice.currency : "",
        String(candidate.offerCount),
        candidate.eligible ? "1" : "0",
        candidate.reasonCode
      ].join("");
    }
    __name(line, "line");
    function catalogueFingerprint(candidates, rulesVersion) {
      const eligible = candidates.filter((candidate) => candidate.eligible).map(line).sort();
      const hash = (0, node_crypto_1.createHash)("sha256");
      hash.update(`rules:${rulesVersion}
`);
      hash.update(`count:${eligible.length}
`);
      for (const entry of eligible) {
        hash.update(entry);
        hash.update("\n");
      }
      return hash.digest("hex");
    }
    __name(catalogueFingerprint, "catalogueFingerprint");
  }
});

// ../../services/catalog/dist/automation/catalog-store.js
var require_catalog_store = __commonJS({
  "../../services/catalog/dist/automation/catalog-store.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.CatalogD1 = void 0;
    exports.productIdOf = productIdOf;
    var d1_client_1 = require_d1_client();
    var str = /* @__PURE__ */ __name((value) => String(value), "str");
    var nullable = /* @__PURE__ */ __name((value) => value === null || value === void 0 ? null : String(value), "nullable");
    var CatalogD1 = class {
      static {
        __name(this, "CatalogD1");
      }
      db;
      constructor(db) {
        this.db = db;
      }
      /* ───────────────────────────── config ───────────────────────────── */
      async automationConfig() {
        const row = await this.db.prepare("SELECT paused, paused_reason, auto_publish, environment FROM catalog_automation_config WHERE id = 1").first();
        if (!row) {
          return {
            paused: true,
            pausedReason: "catalog_automation_config has no row 1; the schema is not initialised",
            autoPublish: false,
            // The strictest reading of an unknown database, for the same reason
            // the pause above is true: nobody has said this is safe.
            environment: "production"
          };
        }
        const environment = nullable(row.environment);
        return {
          paused: (0, d1_client_1.fromInt)(row.paused),
          pausedReason: nullable(row.paused_reason),
          autoPublish: (0, d1_client_1.fromInt)(row.auto_publish),
          // An unrecognised value is treated as production. A typo in a config
          // column must not be the thing that lets fixtures onto a live site.
          environment: environment === "development" || environment === "staging" ? environment : "production"
        };
      }
      /** Merchants whose relationship is approved. Nothing else may be published. */
      async approvedMerchants() {
        const out = await this.db.prepare("SELECT id FROM catalog_merchant WHERE relationship = 'approved'").all();
        return new Set(out.results.map((r) => r.id));
      }
      async merchants() {
        const out = await this.db.prepare("SELECT id, name, relationship FROM catalog_merchant ORDER BY id").all();
        return out.results.map((row) => ({
          id: str(row.id),
          name: str(row.name),
          relationship: str(row.relationship)
        }));
      }
      /* ───────────────────────────── offers ───────────────────────────── */
      /**
       * Every offer the catalogue knows, active or not.
       *
       * INACTIVE ONES ARE INCLUDED ON PURPOSE. The pipeline has to be able to say
       * `no_active_offer` about a product it still knows, which it cannot do from
       * a query that already filtered them out — and a product silently absent is
       * exactly the kind of absence this project insists on being able to explain.
       */
      async allOffers() {
        const out = await this.db.prepare(`SELECT id, merchant_id, merchant_offer_id, gtin, mpn, brand, title,
                list_price_minor, sale_price_minor, currency, availability, condition,
                product_url, image_url,
                shipping_verified, shipping_cost_minor, shipping_destination,
                fees_verified, fees_total_minor, product_type,
                snapshot_at, source_feed, first_seen_run, last_seen_run, last_seen_at,
                state, inactive_since
           FROM catalog_merchant_offer`).all();
        return out.results.map((row) => {
          const currency = str(row.currency);
          const minor = /* @__PURE__ */ __name((value, field) => value === null || value === void 0 ? null : { amountMinor: (0, d1_client_1.exactInteger)(value, field), currency }, "minor");
          return {
            id: str(row.id),
            merchantId: str(row.merchant_id),
            merchantOfferId: str(row.merchant_offer_id),
            gtin: nullable(row.gtin),
            mpn: nullable(row.mpn),
            brand: str(row.brand),
            title: str(row.title),
            listPrice: {
              amountMinor: (0, d1_client_1.exactInteger)(row.list_price_minor, "list_price_minor"),
              currency
            },
            salePrice: minor(row.sale_price_minor, "sale_price_minor"),
            availability: str(row.availability),
            condition: str(row.condition),
            productUrl: str(row.product_url),
            imageUrl: str(row.image_url),
            shippingVerified: (0, d1_client_1.fromInt)(row.shipping_verified),
            shippingCost: minor(row.shipping_cost_minor, "shipping_cost_minor"),
            shippingDestination: nullable(row.shipping_destination),
            feesVerified: (0, d1_client_1.fromInt)(row.fees_verified),
            feesTotal: minor(row.fees_total_minor, "fees_total_minor"),
            productType: nullable(row.product_type),
            snapshotAt: str(row.snapshot_at),
            sourceFeed: str(row.source_feed),
            firstSeenRun: str(row.first_seen_run),
            lastSeenRun: str(row.last_seen_run),
            lastSeenAt: str(row.last_seen_at),
            state: str(row.state),
            inactiveSince: nullable(row.inactive_since)
          };
        });
      }
      /* ──────────────────────── products and links ──────────────────────── */
      /**
       * Writes the products, their categories, brands and offer links.
       *
       * Everything here is an upsert keyed on something derived from the data, so
       * running it twice writes the same rows rather than new ones. That is what
       * makes an interrupted automation run safe to repeat.
       */
      async upsertProducts(products, at) {
        if (products.length === 0)
          return 0;
        const statements = [];
        const categories = /* @__PURE__ */ new Map();
        const brands = /* @__PURE__ */ new Map();
        for (const product of products) {
          for (const category of product.categoryPath)
            categories.set(category.slug, category);
          if (product.brandNormalised !== null && product.brand !== null) {
            brands.set(product.brandNormalised, product.brand);
          }
        }
        for (const category of [...categories.values()].sort((a, b) => a.slug.length - b.slug.length || (a.slug < b.slug ? -1 : 1))) {
          statements.push(this.db.prepare(`INSERT INTO catalog_category (slug, name, parent_slug) VALUES (?, ?, ?)
             ON CONFLICT (slug) DO UPDATE SET name = excluded.name`).bind(category.slug, category.name, category.parentSlug));
        }
        for (const [normalised, display] of brands) {
          statements.push(this.db.prepare(`INSERT INTO catalog_brand (normalised, display) VALUES (?, ?)
             ON CONFLICT (normalised) DO UPDATE SET display = excluded.display`).bind(normalised, display));
        }
        for (const product of products) {
          statements.push(this.db.prepare(`INSERT INTO catalog_product
               (id, slug, title, brand, brand_normalised, category_slug,
                gtin, mpn, variant_group_id, summary, created_at, updated_at)
             VALUES (?,?,?,?,?,?,?,?,?,NULL,?,?)
             ON CONFLICT (id) DO UPDATE SET
               slug = excluded.slug,
               title = excluded.title,
               brand = excluded.brand,
               brand_normalised = excluded.brand_normalised,
               category_slug = excluded.category_slug,
               gtin = excluded.gtin,
               mpn = excluded.mpn,
               variant_group_id = excluded.variant_group_id,
               updated_at = excluded.updated_at`).bind(productIdOf(product), product.slug, product.title, product.brand, product.brandNormalised, product.categorySlug, product.gtin, product.mpn, product.variantGroupId, at, at));
          statements.push(this.db.prepare("DELETE FROM catalog_product_offer WHERE product_id = ?").bind(productIdOf(product)));
          for (const offerId of product.offerIds) {
            statements.push(this.db.prepare(`INSERT INTO catalog_product_offer
                 (product_id, offer_id, match_basis, confidence, matched_at)
               VALUES (?,?,?,?,?)
               ON CONFLICT (product_id, offer_id) DO UPDATE SET
                 match_basis = excluded.match_basis,
                 confidence = excluded.confidence,
                 matched_at = excluded.matched_at`).bind(productIdOf(product), offerId, product.basis, product.confidence, at));
          }
        }
        await this.flush(statements);
        return products.length;
      }
      /**
       * Records why each product is or is not public.
       *
       * ONLY ON CHANGE. The decision log is append-only and a row per product per
       * cycle would grow by the catalogue size twice a day while saying the same
       * thing — so a decision is written when it DIFFERS from the last one
       * recorded for that product, which is also the only time it is interesting.
       */
      async recordDecisions(products, at, rulesVersion) {
        if (products.length === 0)
          return 0;
        const latest = await this.db.prepare(`SELECT d.product_id, d.published, d.reason_code
           FROM catalog_publication_decision AS d
           JOIN (
                  SELECT product_id, MAX(decided_at) AS newest
                    FROM catalog_publication_decision
                   GROUP BY product_id
                ) AS m
             ON m.product_id = d.product_id AND m.newest = d.decided_at`).all();
        const previous = new Map(latest.results.map((row) => [
          str(row.product_id),
          `${(0, d1_client_1.fromInt)(row.published) ? 1 : 0}:${str(row.reason_code)}`
        ]));
        const statements = [];
        for (const product of products) {
          const id = productIdOf(product);
          const signature = `${product.eligible ? 1 : 0}:${product.reasonCode}`;
          if (previous.get(id) === signature)
            continue;
          statements.push(this.db.prepare(
            /*
             * ON CONFLICT, because the id is `<product>@<instant>` and a
             * RETRY AT THE SAME INSTANT IS NOT AN ERROR.
             *
             * Without this, re-running a cycle after a refused publication
             * crashed the entire run on
             * `UNIQUE constraint failed: catalog_publication_decision.id` —
             * found by doing exactly that against staging. A cron that fires
             * twice in the same minute, or an operator retrying a rejected
             * generation, would hit it in production.
             *
             * A conflict here means "this product, this instant", so
             * overwriting is the only sensible reading: it is the same
             * decision being recorded again, not a second one.
             */
            `INSERT INTO catalog_publication_decision
               (id, product_id, decided_at, published, reason_code, detail, decided_by, rules_version)
             VALUES (?,?,?,?,?,?,'automatic',?)
             ON CONFLICT (id) DO UPDATE SET
               published = excluded.published,
               reason_code = excluded.reason_code,
               detail = excluded.detail,
               rules_version = excluded.rules_version`
          ).bind(`${id}@${at}`, id, at, (0, d1_client_1.toInt)(product.eligible), product.reasonCode, `confidence=${product.confidence} basis=${product.basis} offers=${product.offerIds.length}`, rulesVersion));
        }
        await this.flush(statements);
        return statements.length;
      }
      /** The newest decision per product, for the dashboard and for tests. */
      async latestDecisions(limit = 200) {
        const out = await this.db.prepare(`SELECT product_id, decided_at, published, reason_code
           FROM catalog_publication_decision
          ORDER BY decided_at DESC, product_id ASC LIMIT ?`).bind(limit).all();
        return out.results.map((row) => ({
          productId: str(row.product_id),
          published: (0, d1_client_1.fromInt)(row.published),
          reasonCode: str(row.reason_code),
          at: str(row.decided_at)
        }));
      }
      async flush(statements) {
        const BATCH = 40;
        for (let i = 0; i < statements.length; i += BATCH) {
          await this.db.batch(statements.slice(i, i + BATCH));
        }
      }
    };
    exports.CatalogD1 = CatalogD1;
    function productIdOf(product) {
      return `${product.basis}:${product.productKey}`;
    }
    __name(productIdOf, "productIdOf");
  }
});

// ../../services/catalog/dist/automation/publish-catalogue.js
var require_publish_catalogue = __commonJS({
  "../../services/catalog/dist/automation/publish-catalogue.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.PUBLICATION_RULES_VERSION = void 0;
    exports.publishCatalogue = publishCatalogue;
    var build_1 = require_build();
    var generation_1 = require_generation();
    var fingerprint_1 = require_fingerprint();
    var publisher_1 = require_publisher();
    var catalog_store_1 = require_catalog_store();
    exports.PUBLICATION_RULES_VERSION = "2026-11-26.1";
    async function publishCatalogue(db, options) {
      const at = options.now.toISOString();
      const store = new catalog_store_1.CatalogD1(db);
      const publisher = new publisher_1.GenerationPublisher(db);
      const empty = {
        offers: 0,
        products: 0,
        eligible: 0,
        withheld: 0,
        unmatched: 0,
        decisionsRecorded: 0
      };
      const config = await store.automationConfig();
      if (config.paused) {
        return {
          ran: false,
          skipped: "automation_paused",
          skippedDetail: config.pausedReason,
          counts: empty,
          generation: null,
          outcome: null,
          rejected: null,
          products: [],
          fingerprint: null
        };
      }
      const inProgress = await publisher.buildingGeneration();
      if (inProgress !== null) {
        return {
          ran: false,
          skipped: "generation_in_progress",
          skippedDetail: `generation ${inProgress.generation} has been building since ${inProgress.startedAt}; publish or abandon it before starting another`,
          counts: empty,
          generation: inProgress.generation,
          outcome: null,
          rejected: null,
          products: [],
          fingerprint: null
        };
      }
      const [offers, approvedMerchants] = await Promise.all([
        store.allOffers(),
        store.approvedMerchants()
      ]);
      const built = (0, build_1.buildProducts)({
        offers,
        approvedMerchants,
        now: options.now
      });
      await store.upsertProducts(built.products, at);
      const decisionsRecorded = await store.recordDecisions(built.products, at, exports.PUBLICATION_RULES_VERSION);
      const counts = { ...built.counts, decisionsRecorded };
      const candidates = built.products.map((product) => ({
        productId: (0, catalog_store_1.productIdOf)(product),
        slug: product.slug,
        title: product.title,
        brand: product.brand,
        categorySlug: product.categorySlug,
        dataVerifiedAt: product.dataVerifiedAt,
        searchText: product.searchText,
        fromPrice: product.fromPrice,
        offerCount: product.offerIds.length,
        eligible: product.eligible,
        reasonCode: product.reasonCode
      }));
      const fingerprint = (0, fingerprint_1.catalogueFingerprint)(candidates, exports.PUBLICATION_RULES_VERSION);
      if (!config.autoPublish || options.dryRun === true) {
        return {
          ran: true,
          skipped: config.autoPublish ? null : "auto_publish_disabled",
          skippedDetail: options.dryRun === true ? "dry run: everything computed and recorded, pointer not moved" : "auto_publish is off; decisions were recorded but nothing was published",
          counts,
          generation: null,
          outcome: null,
          rejected: null,
          products: built.products,
          fingerprint
        };
      }
      const live = await publisher.liveFingerprint();
      if (live !== null && live === fingerprint) {
        return {
          ran: true,
          skipped: "catalogue_unchanged",
          skippedDetail: "the complete eligible catalogue is identical to the live generation, including freshness, merchant approval and the rules version; no generation was created",
          counts,
          generation: null,
          outcome: null,
          rejected: null,
          products: built.products,
          fingerprint
        };
      }
      let generation;
      try {
        generation = await publisher.beginGeneration({ at, decidedBy: options.decidedBy });
      } catch (error) {
        if (error instanceof generation_1.ConcurrentPublicationError) {
          return {
            ran: true,
            skipped: "generation_in_progress",
            skippedDetail: error.message,
            counts,
            generation: error.existingGeneration,
            outcome: null,
            rejected: null,
            products: built.products,
            fingerprint
          };
        }
        throw error;
      }
      await publisher.stageCandidates(generation, candidates);
      try {
        const outcome = await publisher.publish(generation, {
          at,
          limits: options.limits,
          decidedBy: options.decidedBy
        });
        await publisher.setFingerprint(generation, fingerprint);
        return {
          ran: true,
          skipped: null,
          skippedDetail: null,
          counts,
          generation,
          outcome,
          rejected: null,
          products: built.products,
          fingerprint
        };
      } catch (error) {
        if (error instanceof generation_1.GenerationRejectedError) {
          await publisher.abandon(generation, { at, detail: `${error.code}: ${error.message}` });
          return {
            ran: true,
            skipped: null,
            skippedDetail: null,
            counts,
            generation,
            outcome: null,
            rejected: { code: error.code, detail: error.message },
            products: built.products,
            fingerprint
          };
        }
        throw error;
      }
    }
    __name(publishCatalogue, "publishCatalogue");
  }
});

// node-built-in-modules:node:zlib
import libDefault2 from "node:zlib";
var require_node_zlib = __commonJS({
  "node-built-in-modules:node:zlib"(exports, module) {
    module.exports = libDefault2;
  }
});

// ../../services/catalog/dist/feed/archive.js
var require_archive = __commonJS({
  "../../services/catalog/dist/feed/archive.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.ArchiveError = exports.MAX_COMPRESSION_RATIO = exports.MAX_ENTRY_BYTES = exports.MAX_ARCHIVE_BYTES = void 0;
    exports.isSafeEntryName = isSafeEntryName;
    exports.readZipMembers = readZipMembers;
    exports.readDelimitedPayload = readDelimitedPayload;
    var node_crypto_1 = require_node_crypto();
    var node_zlib_1 = require_node_zlib();
    exports.MAX_ARCHIVE_BYTES = 64 * 1024 * 1024;
    exports.MAX_ENTRY_BYTES = 256 * 1024 * 1024;
    exports.MAX_COMPRESSION_RATIO = 1e3;
    var ArchiveError = class extends Error {
      static {
        __name(this, "ArchiveError");
      }
      failure;
      constructor(failure, detail) {
        super(detail ? `${failure}: ${detail}` : failure);
        this.name = "ArchiveError";
        this.failure = failure;
      }
    };
    exports.ArchiveError = ArchiveError;
    var EOCD_SIGNATURE = 101010256;
    var CENTRAL_SIGNATURE = 33639248;
    var LOCAL_SIGNATURE = 67324752;
    function isSafeEntryName(name) {
      if (name.length === 0 || name.length > 512)
        return false;
      if (name.includes("\0") || name.includes("\\"))
        return false;
      if (name.startsWith("/"))
        return false;
      if (/^[a-zA-Z]:/.test(name))
        return false;
      return !name.split("/").some((segment) => segment === "..");
    }
    __name(isSafeEntryName, "isSafeEntryName");
    function findEndOfCentralDirectory(buf) {
      const min = Math.max(0, buf.length - (22 + 65535));
      for (let i = buf.length - 22; i >= min; i -= 1) {
        if (buf.readUInt32LE(i) === EOCD_SIGNATURE)
          return i;
      }
      return -1;
    }
    __name(findEndOfCentralDirectory, "findEndOfCentralDirectory");
    function readZipMembers(archive) {
      if (archive.length > exports.MAX_ARCHIVE_BYTES)
        throw new ArchiveError("archive-too-large");
      if (archive.length < 22)
        throw new ArchiveError("not-a-zip", "shorter than an empty archive");
      const eocd = findEndOfCentralDirectory(archive);
      if (eocd < 0)
        throw new ArchiveError("not-a-zip", "no end-of-central-directory record");
      const entryCount = archive.readUInt16LE(eocd + 10);
      let offset = archive.readUInt32LE(eocd + 16);
      const members = [];
      for (let i = 0; i < entryCount; i += 1) {
        if (offset + 46 > archive.length)
          throw new ArchiveError("truncated", "central directory");
        if (archive.readUInt32LE(offset) !== CENTRAL_SIGNATURE) {
          throw new ArchiveError("not-a-zip", "bad central-directory signature");
        }
        const method = archive.readUInt16LE(offset + 10);
        const crc32 = archive.readUInt32LE(offset + 16);
        const compressedSize = archive.readUInt32LE(offset + 20);
        const uncompressedSize = archive.readUInt32LE(offset + 24);
        const nameLength = archive.readUInt16LE(offset + 28);
        const extraLength = archive.readUInt16LE(offset + 30);
        const commentLength = archive.readUInt16LE(offset + 32);
        const localOffset = archive.readUInt32LE(offset + 42);
        const name = archive.toString("utf8", offset + 46, offset + 46 + nameLength);
        offset += 46 + nameLength + extraLength + commentLength;
        if (name.endsWith("/"))
          continue;
        if (!isSafeEntryName(name))
          throw new ArchiveError("unsafe-entry-name");
        if (uncompressedSize > exports.MAX_ENTRY_BYTES)
          throw new ArchiveError("entry-too-large", name);
        if (compressedSize > 0 && uncompressedSize / compressedSize > exports.MAX_COMPRESSION_RATIO) {
          throw new ArchiveError("compression-ratio-exceeded", name);
        }
        if (localOffset + 30 > archive.length)
          throw new ArchiveError("truncated", "local header");
        if (archive.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) {
          throw new ArchiveError("not-a-zip", "bad local-header signature");
        }
        const localNameLength = archive.readUInt16LE(localOffset + 26);
        const localExtraLength = archive.readUInt16LE(localOffset + 28);
        const dataStart = localOffset + 30 + localNameLength + localExtraLength;
        const dataEnd = dataStart + compressedSize;
        if (dataEnd > archive.length)
          throw new ArchiveError("truncated", name);
        const raw = archive.subarray(dataStart, dataEnd);
        let bytes;
        if (method === 0) {
          bytes = Buffer.from(raw);
        } else if (method === 8) {
          try {
            bytes = (0, node_zlib_1.inflateRawSync)(raw, { maxOutputLength: exports.MAX_ENTRY_BYTES });
          } catch (cause) {
            const code = cause?.code;
            throw new ArchiveError(code === "ERR_BUFFER_TOO_LARGE" ? "entry-too-large" : "truncated", name);
          }
        } else {
          throw new ArchiveError("unsupported-compression", `method ${method}`);
        }
        if (bytes.length > exports.MAX_ENTRY_BYTES)
          throw new ArchiveError("entry-too-large", name);
        if (crc32 !== 0 && crc32OfBuffer(bytes) !== crc32) {
          throw new ArchiveError("checksum-mismatch", name);
        }
        members.push({ name, bytes });
      }
      return members;
    }
    __name(readZipMembers, "readZipMembers");
    var CRC_TABLE = (() => {
      const table = new Int32Array(256);
      for (let n = 0; n < 256; n += 1) {
        let c = n;
        for (let k = 0; k < 8; k += 1)
          c = c & 1 ? 3988292384 ^ c >>> 1 : c >>> 1;
        table[n] = c;
      }
      return table;
    })();
    function crc32OfBuffer(buf) {
      let c = 0 ^ -1;
      for (let i = 0; i < buf.length; i += 1) {
        c = c >>> 8 ^ CRC_TABLE[(c ^ buf[i]) & 255];
      }
      return (c ^ -1) >>> 0;
    }
    __name(crc32OfBuffer, "crc32OfBuffer");
    function isDelimitedName(name) {
      return /\.(txt|tsv|csv)$/i.test(name);
    }
    __name(isDelimitedName, "isDelimitedName");
    function readDelimitedPayload(archive) {
      if (!looksLikeZip(archive)) {
        let plain = archive.toString("utf8");
        if (plain.charCodeAt(0) === 65279)
          plain = plain.slice(1);
        if (plain.trim() === "")
          throw new ArchiveError("no-delimited-member");
        return {
          memberName: "(unarchived)",
          text: plain,
          sha256: (0, node_crypto_1.createHash)("sha256").update(plain, "utf8").digest("hex")
        };
      }
      const delimited = readZipMembers(archive).filter((m) => isDelimitedName(m.name));
      if (delimited.length === 0)
        throw new ArchiveError("no-delimited-member");
      if (delimited.length > 1) {
        throw new ArchiveError("multiple-delimited-members", String(delimited.length));
      }
      const member = delimited[0];
      let text = member.bytes.toString("utf8");
      if (text.charCodeAt(0) === 65279)
        text = text.slice(1);
      return {
        memberName: member.name,
        text,
        sha256: (0, node_crypto_1.createHash)("sha256").update(text, "utf8").digest("hex")
      };
    }
    __name(readDelimitedPayload, "readDelimitedPayload");
    function looksLikeZip(bytes) {
      return bytes.length >= 4 && bytes[0] === 80 && bytes[1] === 75 && bytes[2] === 3 && bytes[3] === 4;
    }
    __name(looksLikeZip, "looksLikeZip");
  }
});

// ../../services/catalog/dist/store/failure-reason.js
var require_failure_reason = __commonJS({
  "../../services/catalog/dist/store/failure-reason.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.PG_IN_FAILED_TRANSACTION = exports.PG_CHECK_VIOLATION = exports.PG_UNIQUE_VIOLATION = void 0;
    exports.driverErrorOf = driverErrorOf;
    exports.safeFailureReason = safeFailureReason;
    exports.PG_UNIQUE_VIOLATION = "23505";
    exports.PG_CHECK_VIOLATION = "23514";
    exports.PG_IN_FAILED_TRANSACTION = "25P02";
    function driverErrorOf(error) {
      if (typeof error !== "object" || error === null)
        return null;
      const candidate = error;
      return typeof candidate.code === "string" ? candidate : null;
    }
    __name(driverErrorOf, "driverErrorOf");
    function safeFailureReason(error) {
      const driver = driverErrorOf(error);
      if (driver) {
        return driver.constraint ? `database ${driver.code} (${driver.constraint})` : `database ${driver.code}`;
      }
      if (error instanceof Error)
        return error.name;
      return "unknown error";
    }
    __name(safeFailureReason, "safeFailureReason");
  }
});

// ../../services/catalog/dist/store/in-memory-offer-store.js
var require_in_memory_offer_store = __commonJS({
  "../../services/catalog/dist/store/in-memory-offer-store.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.InMemoryOfferStore = void 0;
    var offer_store_1 = require_offer_store();
    var InMemoryOfferStore = class _InMemoryOfferStore {
      static {
        __name(this, "InMemoryOfferStore");
      }
      /** key: `${merchantId}\u0000${merchantOfferId}` — the DDL's unique index. */
      offers = /* @__PURE__ */ new Map();
      runs = /* @__PURE__ */ new Map();
      history = [];
      /** (offerId, importRunId) pairs already written — the once-per-run index. */
      historySeen = /* @__PURE__ */ new Set();
      quarantine = [];
      static key(merchantId, merchantOfferId) {
        return `${merchantId}\0${merchantOfferId}`;
      }
      async listOffers(merchantId) {
        return [...this.offers.values()].filter((o) => o.merchantId === merchantId);
      }
      async findOffer(merchantId, merchantOfferId) {
        return this.offers.get(_InMemoryOfferStore.key(merchantId, merchantOfferId)) ?? null;
      }
      async findAppliedRun(merchantId, contentSha256) {
        for (const run of this.runs.values()) {
          if (run.merchantId === merchantId && run.contentSha256 === contentSha256 && run.status === "applied") {
            return run;
          }
        }
        return null;
      }
      async beginRun(run) {
        if (this.runs.has(run.id))
          throw new Error(`duplicate import run id: ${run.id}`);
        this.runs.set(run.id, { ...run, finishedAt: null });
      }
      /**
       * One unit of work, by snapshot-and-restore.
       *
       * Copying four collections is affordable at this size (225 offers a day) and
       * is the only way a Map-backed fake can offer the rollback the port now
       * promises. The snapshot is shallow because every stored value is treated as
       * immutable — adapters replace rows, they never mutate them in place.
       */
      async applyRun(work) {
        const snapshot = {
          offers: new Map(this.offers),
          runs: new Map(this.runs),
          history: [...this.history],
          historySeen: new Set(this.historySeen),
          quarantine: [...this.quarantine]
        };
        try {
          return await work(this);
        } catch (error) {
          this.offers = snapshot.offers;
          this.runs = snapshot.runs;
          this.history = snapshot.history;
          this.historySeen = snapshot.historySeen;
          this.quarantine = snapshot.quarantine;
          throw error;
        }
      }
      async finishRun(id, patch) {
        const existing = this.runs.get(id);
        if (!existing)
          throw new Error(`unknown import run: ${id}`);
        if (patch.status === "applied") {
          const clash = await this.findAppliedRun(existing.merchantId, existing.contentSha256);
          if (clash && clash.id !== id) {
            throw new offer_store_1.DuplicateApplyError(existing.merchantId, existing.contentSha256);
          }
        }
        this.runs.set(id, { ...existing, ...patch, finishedAt: patch.finishedAt ?? nowIso() });
      }
      async upsertOffer(offer) {
        this.offers.set(_InMemoryOfferStore.key(offer.merchantId, offer.merchantOfferId), offer);
      }
      async markInactive(offerIds, at, runId) {
        const wanted = new Set(offerIds);
        for (const [key, offer] of this.offers) {
          if (!wanted.has(offer.id))
            continue;
          this.offers.set(key, {
            ...offer,
            state: "inactive",
            // The first absence is what is recorded; later ones do not reset it.
            inactiveSince: offer.inactiveSince ?? at,
            lastSeenRun: offer.lastSeenRun,
            lastSeenAt: offer.lastSeenAt
          });
          void runId;
        }
      }
      async appendPriceHistory(entries) {
        for (const entry of entries) {
          const dedupeKey = `${entry.offerId}::${entry.importRunId}`;
          if (this.historySeen.has(dedupeKey))
            continue;
          this.historySeen.add(dedupeKey);
          this.history.push(entry);
        }
      }
      async listPriceHistory(offerId) {
        return this.history.filter((h) => h.offerId === offerId).sort((a, b) => a.observedAt.localeCompare(b.observedAt));
      }
      async recordQuarantine(entries) {
        this.quarantine.push(...entries);
      }
      async listQuarantine(importRunId) {
        return this.quarantine.filter((q) => q.importRunId === importRunId);
      }
      async listRuns(merchantId) {
        return [...this.runs.values()].filter((r) => r.merchantId === merchantId).sort((a, b) => a.startedAt.localeCompare(b.startedAt));
      }
      /** Test helper: total history rows, for asserting a re-import adds none. */
      get priceHistoryCount() {
        return this.history.length;
      }
    };
    exports.InMemoryOfferStore = InMemoryOfferStore;
    function nowIso() {
      return (/* @__PURE__ */ new Date()).toISOString();
    }
    __name(nowIso, "nowIso");
  }
});

// ../../services/catalog/dist/store/postgres/connection.js
var require_connection = __commonJS({
  "../../services/catalog/dist/store/postgres/connection.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.PG_UNIQUE_VIOLATION = exports.PG_CHECK_VIOLATION = exports.safeFailureReason = exports.pgErrorOf = void 0;
    exports.withTransaction = withTransaction;
    async function withTransaction(pool, work) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await work(client);
        await client.query("COMMIT");
        return result;
      } catch (error) {
        try {
          await client.query("ROLLBACK");
        } catch {
        }
        throw error;
      } finally {
        client.release();
      }
    }
    __name(withTransaction, "withTransaction");
    var failure_reason_1 = require_failure_reason();
    Object.defineProperty(exports, "pgErrorOf", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.driverErrorOf;
    }, "get") });
    Object.defineProperty(exports, "safeFailureReason", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.safeFailureReason;
    }, "get") });
    Object.defineProperty(exports, "PG_CHECK_VIOLATION", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.PG_CHECK_VIOLATION;
    }, "get") });
    Object.defineProperty(exports, "PG_UNIQUE_VIOLATION", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.PG_UNIQUE_VIOLATION;
    }, "get") });
  }
});

// node-built-in-modules:node:fs/promises
import libDefault3 from "node:fs/promises";
var require_promises = __commonJS({
  "node-built-in-modules:node:fs/promises"(exports, module) {
    module.exports = libDefault3;
  }
});

// node-built-in-modules:node:path
import libDefault4 from "node:path";
var require_node_path = __commonJS({
  "node-built-in-modules:node:path"(exports, module) {
    module.exports = libDefault4;
  }
});

// ../../services/catalog/dist/store/postgres/migration-runner.js
var require_migration_runner = __commonJS({
  "../../services/catalog/dist/store/postgres/migration-runner.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.CatalogMigrationRunner = void 0;
    var promises_1 = require_promises();
    var node_path_1 = require_node_path();
    var connection_1 = require_connection();
    var MIGRATION_FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;
    var CatalogMigrationRunner = class {
      static {
        __name(this, "CatalogMigrationRunner");
      }
      pool;
      migrationsDir;
      constructor(pool, migrationsDir) {
        this.pool = pool;
        this.migrationsDir = migrationsDir;
      }
      /** Applies anything outstanding and returns the versions applied by this call. */
      async migrate() {
        await this.ensureLedger();
        const applied = new Set((await this.applied()).map((m) => m.version));
        const pending = (await this.available()).filter((v) => !applied.has(v));
        for (const version of pending) {
          const sql = await (0, promises_1.readFile)((0, node_path_1.join)(this.migrationsDir, `${version}.sql`), "utf8");
          await (0, connection_1.withTransaction)(this.pool, async (tx) => {
            await tx.query(sql);
            await tx.query(`INSERT INTO catalog.schema_migration (version) VALUES ($1)
             ON CONFLICT (version) DO NOTHING`, [version]);
          });
        }
        return pending;
      }
      async applied() {
        await this.ensureLedger();
        const result = await this.pool.query("SELECT version, applied_at FROM catalog.schema_migration ORDER BY version");
        return result.rows.map((row) => ({ version: row.version, appliedAt: row.applied_at }));
      }
      /** Migration file names (without `.sql`), in application order. */
      async available() {
        const entries = await (0, promises_1.readdir)(this.migrationsDir);
        return entries.filter((name) => MIGRATION_FILE.test(name)).map((name) => name.replace(/\.sql$/, "")).sort((a, b) => a.localeCompare(b));
      }
      /**
       * The ledger must exist before the first migration can be recorded, and the
       * first migration is what creates the schema — so bootstrap both with
       * statements that are safe to repeat.
       */
      async ensureLedger() {
        await this.pool.query("CREATE SCHEMA IF NOT EXISTS catalog");
        await this.pool.query(`CREATE TABLE IF NOT EXISTS catalog.schema_migration (
         version    text        PRIMARY KEY,
         applied_at timestamptz NOT NULL DEFAULT now()
       )`);
      }
    };
    exports.CatalogMigrationRunner = CatalogMigrationRunner;
  }
});

// ../../services/catalog/dist/store/postgres/postgres-offer-store.js
var require_postgres_offer_store = __commonJS({
  "../../services/catalog/dist/store/postgres/postgres-offer-store.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.PostgresOfferStore = exports.PostgresOfferWriter = void 0;
    var offer_store_1 = require_offer_store();
    var connection_1 = require_connection();
    var APPLIED_ONCE_INDEX = "import_run_applied_once";
    function minorUnits(raw) {
      const value = typeof raw === "number" ? raw : Number(raw);
      if (!Number.isSafeInteger(value)) {
        throw new Error(`stored amount is not a safe integer: ${raw}`);
      }
      return value;
    }
    __name(minorUnits, "minorUnits");
    function money(amount, currency) {
      return { amountMinor: minorUnits(amount), currency };
    }
    __name(money, "money");
    function iso(value) {
      return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
    }
    __name(iso, "iso");
    function isoOrNull(value) {
      return value === null ? null : iso(value);
    }
    __name(isoOrNull, "isoOrNull");
    function toStored(row) {
      return {
        id: row.id,
        merchantId: row.merchant_id,
        merchantOfferId: row.merchant_offer_id,
        gtin: row.gtin,
        mpn: row.mpn,
        brand: row.brand,
        title: row.title,
        listPrice: money(row.list_price_minor, row.currency),
        salePrice: row.sale_price_minor === null ? null : money(row.sale_price_minor, row.currency),
        availability: row.availability,
        condition: row.condition,
        productUrl: row.product_url,
        imageUrl: row.image_url,
        shippingVerified: row.shipping_verified,
        shippingCost: row.shipping_cost_minor === null ? null : money(row.shipping_cost_minor, row.currency),
        shippingDestination: row.shipping_destination,
        feesVerified: row.fees_verified,
        feesTotal: row.fees_total_minor === null ? null : money(row.fees_total_minor, row.currency),
        productType: row.product_type,
        snapshotAt: iso(row.snapshot_at),
        sourceFeed: row.source_feed,
        firstSeenRun: row.first_seen_run,
        lastSeenRun: row.last_seen_run,
        lastSeenAt: iso(row.last_seen_at),
        state: row.state === "inactive" ? "inactive" : "active",
        inactiveSince: isoOrNull(row.inactive_since)
      };
    }
    __name(toStored, "toStored");
    function toRun(row) {
      return {
        id: row.id,
        merchantId: row.merchant_id,
        sourceFeed: row.source_feed,
        contentSha256: row.content_sha256,
        feedExportedAt: isoOrNull(row.feed_exported_at),
        startedAt: iso(row.started_at),
        finishedAt: isoOrNull(row.finished_at),
        status: row.status,
        rowsTotal: row.rows_total,
        offersAdded: row.offers_added,
        offersRemoved: row.offers_removed,
        offersUpdated: row.offers_updated,
        offersUnchanged: row.offers_unchanged,
        rowsQuarantined: row.rows_quarantined,
        skipReason: row.skip_reason
      };
    }
    __name(toRun, "toRun");
    var RUN_COLUMNS = `id, merchant_id, source_feed, content_sha256, feed_exported_at,
  started_at, finished_at, status, rows_total, offers_added, offers_removed,
  offers_updated, offers_unchanged, rows_quarantined, skip_reason`;
    var PostgresOfferWriter = class {
      static {
        __name(this, "PostgresOfferWriter");
      }
      db;
      constructor(db) {
        this.db = db;
      }
      async upsertOffer(offer) {
        if (offer.salePrice !== null && offer.salePrice.currency !== offer.listPrice.currency) {
          throw new Error(`offer ${offer.merchantOfferId} mixes ${offer.listPrice.currency} and ${offer.salePrice.currency}`);
        }
        await this.db.query(`INSERT INTO catalog.merchant_offer (
         id, merchant_id, merchant_offer_id, gtin, mpn, brand, title,
         list_price_minor, sale_price_minor, currency, availability, condition,
         product_url, image_url, shipping_verified, shipping_cost_minor, shipping_destination, fees_verified, fees_total_minor,
         product_type,
         snapshot_at, source_feed, first_seen_run, last_seen_run, last_seen_at,
         state, inactive_since
       ) VALUES (
         $1, $2, $3, $4, $5, $6, $7,
         $8, $9, $10, $11, $12,
         $13, $14, $15, $16, $17, $18, $19,
         $20, $21, $22, $23, $24, $25,
         $26, $27
       )
       ON CONFLICT (merchant_id, merchant_offer_id) DO UPDATE SET
         gtin              = EXCLUDED.gtin,
         mpn               = EXCLUDED.mpn,
         brand             = EXCLUDED.brand,
         title             = EXCLUDED.title,
         list_price_minor  = EXCLUDED.list_price_minor,
         sale_price_minor  = EXCLUDED.sale_price_minor,
         currency          = EXCLUDED.currency,
         availability      = EXCLUDED.availability,
         condition         = EXCLUDED.condition,
         product_url       = EXCLUDED.product_url,
         image_url         = EXCLUDED.image_url,
         shipping_verified = EXCLUDED.shipping_verified,
         shipping_cost_minor  = EXCLUDED.shipping_cost_minor,
         shipping_destination = EXCLUDED.shipping_destination,
         fees_verified     = EXCLUDED.fees_verified,
         fees_total_minor  = EXCLUDED.fees_total_minor,
         product_type      = EXCLUDED.product_type,
         snapshot_at       = EXCLUDED.snapshot_at,
         source_feed       = EXCLUDED.source_feed,
         last_seen_run     = EXCLUDED.last_seen_run,
         last_seen_at      = EXCLUDED.last_seen_at,
         state             = EXCLUDED.state,
         inactive_since    = EXCLUDED.inactive_since`, [
          offer.id,
          offer.merchantId,
          offer.merchantOfferId,
          offer.gtin,
          offer.mpn,
          offer.brand,
          offer.title,
          offer.listPrice.amountMinor,
          offer.salePrice?.amountMinor ?? null,
          offer.listPrice.currency,
          offer.availability,
          offer.condition,
          offer.productUrl,
          offer.imageUrl,
          offer.shippingVerified,
          offer.shippingCost?.amountMinor ?? null,
          offer.shippingDestination,
          offer.feesVerified,
          offer.feesTotal?.amountMinor ?? null,
          offer.productType,
          offer.snapshotAt,
          offer.sourceFeed,
          offer.firstSeenRun,
          offer.lastSeenRun,
          offer.lastSeenAt,
          offer.state,
          offer.inactiveSince
        ]);
      }
      async markInactive(offerIds, at, runId) {
        if (offerIds.length === 0)
          return;
        void runId;
        await this.db.query(
          `UPDATE catalog.merchant_offer
          SET state = 'inactive',
              inactive_since = COALESCE(inactive_since, $2::timestamptz)
        WHERE id = ANY($1::text[])`,
          // COALESCE, not assignment: the FIRST absence is the fact worth keeping,
          // and a product absent for a week must not look like it went away today.
          [[...offerIds], at]
        );
      }
      async appendPriceHistory(entries) {
        for (const entry of entries) {
          await this.db.query(`INSERT INTO catalog.offer_price_history (
           offer_id, import_run_id, observed_at, list_price_minor, sale_price_minor,
           currency, change_kind
         ) VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (offer_id, import_run_id) DO NOTHING`, [
            entry.offerId,
            entry.importRunId,
            entry.observedAt,
            entry.listPrice.amountMinor,
            entry.salePrice?.amountMinor ?? null,
            entry.listPrice.currency,
            entry.changeKind
          ]);
        }
      }
      async recordQuarantine(entries) {
        for (const entry of entries) {
          await this.db.query(`INSERT INTO catalog.quarantined_row (
           import_run_id, merchant_id, row_number, merchant_offer_id, reasons
         ) VALUES ($1, $2, $3, $4, $5::text[])`, [
            entry.importRunId,
            entry.merchantId,
            entry.rowNumber,
            entry.merchantOfferId,
            [...entry.reasons]
          ]);
        }
      }
      async finishRun(id, patch) {
        const found = await this.db.query("SELECT merchant_id, content_sha256 FROM catalog.import_run WHERE id = $1", [id]);
        if (found.rows.length === 0)
          throw new Error(`unknown import run: ${id}`);
        const { merchant_id: merchantId, content_sha256: sha } = found.rows[0];
        try {
          await this.db.query(`UPDATE catalog.import_run
            SET status           = $2,
                finished_at      = COALESCE($3::timestamptz, now()),
                rows_total       = COALESCE($4, rows_total),
                offers_added     = COALESCE($5, offers_added),
                offers_removed   = COALESCE($6, offers_removed),
                offers_updated   = COALESCE($7, offers_updated),
                offers_unchanged = COALESCE($8, offers_unchanged),
                rows_quarantined = COALESCE($9, rows_quarantined),
                skip_reason      = COALESCE($10, skip_reason)
          WHERE id = $1`, [
            id,
            patch.status,
            patch.finishedAt ?? null,
            patch.rowsTotal ?? null,
            patch.offersAdded ?? null,
            patch.offersRemoved ?? null,
            patch.offersUpdated ?? null,
            patch.offersUnchanged ?? null,
            patch.rowsQuarantined ?? null,
            patch.skipReason ?? null
          ]);
        } catch (error) {
          const pg = (0, connection_1.pgErrorOf)(error);
          if (pg?.code === connection_1.PG_UNIQUE_VIOLATION && pg.constraint === APPLIED_ONCE_INDEX) {
            throw new offer_store_1.DuplicateApplyError(merchantId, sha);
          }
          throw error;
        }
      }
    };
    exports.PostgresOfferWriter = PostgresOfferWriter;
    var PostgresOfferStore = class extends PostgresOfferWriter {
      static {
        __name(this, "PostgresOfferStore");
      }
      pool;
      constructor(pool) {
        super(pool);
        this.pool = pool;
      }
      async applyRun(work) {
        return (0, connection_1.withTransaction)(this.pool, (tx) => work(new PostgresOfferWriter(tx)));
      }
      async beginRun(run) {
        await this.db.query(`INSERT INTO catalog.import_run (
         id, merchant_id, source_feed, content_sha256, feed_exported_at,
         started_at, status, rows_total
       ) VALUES ($1, $2, $3, $4, $5, $6, 'started', $7)`, [
          run.id,
          run.merchantId,
          run.sourceFeed,
          run.contentSha256,
          run.feedExportedAt,
          run.startedAt,
          run.rowsTotal
        ]);
      }
      async listOffers(merchantId) {
        const result = await this.db.query(`SELECT * FROM catalog.merchant_offer
        WHERE merchant_id = $1
        ORDER BY merchant_offer_id`, [merchantId]);
        return result.rows.map(toStored);
      }
      async findOffer(merchantId, merchantOfferId) {
        const result = await this.db.query(`SELECT * FROM catalog.merchant_offer
        WHERE merchant_id = $1 AND merchant_offer_id = $2`, [merchantId, merchantOfferId]);
        return result.rows.length === 0 ? null : toStored(result.rows[0]);
      }
      async findAppliedRun(merchantId, contentSha256) {
        const result = await this.db.query(`SELECT ${RUN_COLUMNS} FROM catalog.import_run
        WHERE merchant_id = $1 AND content_sha256 = $2 AND status = 'applied'`, [merchantId, contentSha256]);
        return result.rows.length === 0 ? null : toRun(result.rows[0]);
      }
      async listRuns(merchantId) {
        const result = await this.db.query(`SELECT ${RUN_COLUMNS} FROM catalog.import_run
        WHERE merchant_id = $1
        ORDER BY started_at, id`, [merchantId]);
        return result.rows.map(toRun);
      }
      async listPriceHistory(offerId) {
        const result = await this.db.query(`SELECT offer_id, import_run_id, observed_at, list_price_minor,
              sale_price_minor, currency, change_kind
         FROM catalog.offer_price_history
        WHERE offer_id = $1
        ORDER BY observed_at, id`, [offerId]);
        return result.rows.map((row) => ({
          offerId: row.offer_id,
          importRunId: row.import_run_id,
          observedAt: iso(row.observed_at),
          listPrice: money(row.list_price_minor, row.currency),
          salePrice: row.sale_price_minor === null ? null : money(row.sale_price_minor, row.currency),
          changeKind: row.change_kind
        }));
      }
      async listQuarantine(importRunId) {
        const result = await this.db.query(`SELECT import_run_id, merchant_id, row_number, merchant_offer_id, reasons
         FROM catalog.quarantined_row
        WHERE import_run_id = $1
        ORDER BY row_number`, [importRunId]);
        return result.rows.map((row) => ({
          importRunId: row.import_run_id,
          merchantId: row.merchant_id,
          rowNumber: row.row_number,
          merchantOfferId: row.merchant_offer_id,
          reasons: row.reasons
        }));
      }
    };
    exports.PostgresOfferStore = PostgresOfferStore;
  }
});

// ../../services/catalog/dist/sync/reconcile.js
var require_reconcile = __commonJS({
  "../../services/catalog/dist/sync/reconcile.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.priceChangeKind = priceChangeKind;
    exports.reconcile = reconcile;
    function sameMoney(a, b) {
      if (a === null || b === null)
        return a === b;
      return a.amountMinor === b.amountMinor && a.currency === b.currency;
    }
    __name(sameMoney, "sameMoney");
    function priceChangeKind(previous, incoming) {
      const listMoved = !sameMoney(previous.listPrice, incoming.listPrice);
      const saleMoved = !sameMoney(previous.salePrice, incoming.salePrice);
      if (listMoved && saleMoved)
        return "both";
      if (listMoved)
        return "list";
      if (saleMoved)
        return "sale";
      return null;
    }
    __name(priceChangeKind, "priceChangeKind");
    function diffFields(previous, incoming) {
      const changed = [];
      if (previous.title !== incoming.title)
        changed.push("title");
      if (previous.brand !== incoming.brand)
        changed.push("brand");
      if (previous.gtin !== incoming.gtin)
        changed.push("gtin");
      if (previous.mpn !== incoming.mpn)
        changed.push("mpn");
      if (!sameMoney(previous.listPrice, incoming.listPrice))
        changed.push("listPrice");
      if (!sameMoney(previous.salePrice, incoming.salePrice))
        changed.push("salePrice");
      if (previous.availability !== incoming.availability)
        changed.push("availability");
      if (previous.condition !== incoming.condition)
        changed.push("condition");
      if (previous.imageUrl !== incoming.imageUrl)
        changed.push("imageUrl");
      if (previous.productUrl !== incoming.productUrl)
        changed.push("productUrl");
      if (previous.shippingVerified !== (incoming.shipping.kind === "VERIFIED")) {
        changed.push("shippingVerified");
      }
      if (previous.feesVerified !== (incoming.mandatoryFees.kind === "VERIFIED")) {
        changed.push("feesVerified");
      }
      return changed;
    }
    __name(diffFields, "diffFields");
    function reconcile(stored, incoming) {
      const before = new Map(stored.map((o) => [o.merchantOfferId, o]));
      const seen = /* @__PURE__ */ new Set();
      const added = [];
      const updated = [];
      const unchanged = [];
      const trackingRefreshed = [];
      for (const offer of incoming) {
        seen.add(offer.merchantOfferId);
        const previous = before.get(offer.merchantOfferId);
        if (!previous) {
          added.push(offer);
          continue;
        }
        const changedFields = diffFields(previous, offer);
        if (changedFields.length === 0) {
          unchanged.push(previous);
          continue;
        }
        const change = {
          merchantOfferId: offer.merchantOfferId,
          previous,
          incoming: offer,
          changedFields,
          priceChange: priceChangeKind(previous, offer)
        };
        updated.push(change);
        if (changedFields.length === 1 && changedFields[0] === "productUrl") {
          trackingRefreshed.push(change);
        }
      }
      const removed = stored.filter((o) => o.state === "active" && !seen.has(o.merchantOfferId));
      return { added, removed, updated, unchanged, trackingRefreshed };
    }
    __name(reconcile, "reconcile");
  }
});

// ../../services/catalog/dist/retrieval/url-guard.js
var require_url_guard = __commonJS({
  "../../services/catalog/dist/retrieval/url-guard.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.UnsafeFeedUrlError = void 0;
    exports.redactUrl = redactUrl;
    exports.assertFetchableUrl = assertFetchableUrl;
    exports.isPublicAddress = isPublicAddress;
    var ALLOWED_PROTOCOLS = /* @__PURE__ */ new Set(["https:"]);
    var UnsafeFeedUrlError = class extends Error {
      static {
        __name(this, "UnsafeFeedUrlError");
      }
      url;
      reason;
      constructor(url, reason) {
        super(`refusing to fetch ${redactUrl(url)}: ${reason}`);
        this.url = url;
        this.reason = reason;
        this.name = "UnsafeFeedUrlError";
      }
    };
    exports.UnsafeFeedUrlError = UnsafeFeedUrlError;
    function redactUrl(raw) {
      try {
        const u = new URL(raw);
        u.username = "";
        u.password = "";
        for (const key of [...u.searchParams.keys()])
          u.searchParams.set(key, "REDACTED");
        return u.toString();
      } catch {
        return "<unparseable url>";
      }
    }
    __name(redactUrl, "redactUrl");
    function assertFetchableUrl(raw) {
      let url;
      try {
        url = new URL(raw);
      } catch {
        throw new UnsafeFeedUrlError(raw, "not a URL");
      }
      if (!ALLOWED_PROTOCOLS.has(url.protocol)) {
        throw new UnsafeFeedUrlError(raw, `protocol ${url.protocol} is not allowed (a feed carries credentials and tracking URLs, so it must be https)`);
      }
      if (url.username !== "" || url.password !== "") {
        throw new UnsafeFeedUrlError(raw, "credentials in the URL; use a credential reference instead");
      }
      if (url.hostname === "") {
        throw new UnsafeFeedUrlError(raw, "no host");
      }
      const literal = parseIpLiteral(url.hostname);
      if (literal && !isPublicAddress(literal)) {
        throw new UnsafeFeedUrlError(raw, `${url.hostname} is not a public address`);
      }
      const host = url.hostname.toLowerCase().replace(/\.$/, "");
      if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".internal")) {
        throw new UnsafeFeedUrlError(raw, `${host} is not a public host`);
      }
      return url;
    }
    __name(assertFetchableUrl, "assertFetchableUrl");
    function parseIpLiteral(hostname) {
      if (hostname.startsWith("[") && hostname.endsWith("]")) {
        return { family: 6, address: hostname.slice(1, -1) };
      }
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname)) {
        return { family: 4, address: hostname };
      }
      return null;
    }
    __name(parseIpLiteral, "parseIpLiteral");
    function isPublicAddress(addr) {
      if (addr.family === 4)
        return isPublicIpv4(addr.address);
      return isPublicIpv6(addr.address.toLowerCase());
    }
    __name(isPublicAddress, "isPublicAddress");
    function isPublicIpv4(address) {
      const parts = address.split(".").map((p) => Number(p));
      if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) {
        return false;
      }
      const [a, b] = parts;
      if (a === 0)
        return false;
      if (a === 10)
        return false;
      if (a === 127)
        return false;
      if (a === 169 && b === 254)
        return false;
      if (a === 172 && b >= 16 && b <= 31)
        return false;
      if (a === 192 && b === 168)
        return false;
      if (a === 192 && b === 0)
        return false;
      if (a === 100 && b >= 64 && b <= 127)
        return false;
      if (a >= 224)
        return false;
      return true;
    }
    __name(isPublicIpv4, "isPublicIpv4");
    function isPublicIpv6(address) {
      if (address === "::" || address === "::1")
        return false;
      if (address.startsWith("fe80"))
        return false;
      if (/^f[cd]/.test(address))
        return false;
      if (address.startsWith("ff"))
        return false;
      const mapped = address.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
      if (mapped)
        return isPublicIpv4(mapped[1]);
      return true;
    }
    __name(isPublicIpv6, "isPublicIpv6");
  }
});

// node-built-in-modules:node:stream/promises
import libDefault5 from "node:stream/promises";
var require_promises2 = __commonJS({
  "node-built-in-modules:node:stream/promises"(exports, module) {
    module.exports = libDefault5;
  }
});

// node-built-in-modules:node:stream
import libDefault6 from "node:stream";
var require_node_stream = __commonJS({
  "node-built-in-modules:node:stream"(exports, module) {
    module.exports = libDefault6;
  }
});

// ../../services/catalog/dist/retrieval/limits.js
var require_limits = __commonJS({
  "../../services/catalog/dist/retrieval/limits.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.FeedTooLargeError = exports.DEFAULT_LIMITS = void 0;
    exports.readWithLimit = readWithLimit;
    exports.isGzip = isGzip;
    exports.isZip = isZip;
    exports.gunzipWithLimit = gunzipWithLimit;
    exports.expandIfCompressed = expandIfCompressed;
    var node_zlib_1 = require_node_zlib();
    var promises_1 = require_promises2();
    var node_stream_1 = require_node_stream();
    exports.DEFAULT_LIMITS = {
      /** The compressed bytes we will accept off the wire. */
      maxDownloadBytes: 256 * 1024 * 1024,
      /** The bytes we will accept AFTER expansion. */
      maxExpandedBytes: 1024 * 1024 * 1024,
      /**
       * The largest expansion factor we will tolerate.
       *
       * A real CSV of product rows gzips to roughly 5-15x. A ratio in the hundreds
       * or thousands is not a catalogue, it is a bomb: 10GB of zeroes compresses
       * to about 10MB. This catches that while the stream is still running, long
       * before `maxExpandedBytes` would.
       */
      maxExpansionRatio: 200
    };
    var FeedTooLargeError = class extends Error {
      static {
        __name(this, "FeedTooLargeError");
      }
      detail;
      constructor(detail) {
        super(`feed refused: ${detail}`);
        this.detail = detail;
        this.name = "FeedTooLargeError";
      }
    };
    exports.FeedTooLargeError = FeedTooLargeError;
    async function readWithLimit(stream, maxBytes) {
      const chunks = [];
      let total = 0;
      const reader = stream.getReader();
      try {
        for (; ; ) {
          const { done, value } = await reader.read();
          if (done)
            break;
          total += value.byteLength;
          if (total > maxBytes) {
            await reader.cancel().catch(() => {
            });
            throw new FeedTooLargeError(`download exceeded ${maxBytes} bytes (stopped at ${total}) \u2014 raise the limit deliberately if a provider really is this big`);
          }
          chunks.push(Buffer.from(value));
        }
      } finally {
        reader.releaseLock();
      }
      return Buffer.concat(chunks, total);
    }
    __name(readWithLimit, "readWithLimit");
    function isGzip(buffer) {
      return buffer.length >= 2 && buffer[0] === 31 && buffer[1] === 139;
    }
    __name(isGzip, "isGzip");
    function isZip(buffer) {
      return buffer.length >= 4 && buffer[0] === 80 && buffer[1] === 75 && buffer[2] === 3 && buffer[3] === 4;
    }
    __name(isZip, "isZip");
    async function gunzipWithLimit(input, limits = exports.DEFAULT_LIMITS) {
      const out = [];
      let expanded = 0;
      const gunzip = (0, node_zlib_1.createGunzip)();
      gunzip.on("data", (chunk) => {
        expanded += chunk.byteLength;
        if (expanded > limits.maxExpandedBytes) {
          gunzip.destroy(new FeedTooLargeError(`expanded past ${limits.maxExpandedBytes} bytes`));
          return;
        }
        const ratio = expanded / input.length;
        if (ratio > limits.maxExpansionRatio) {
          gunzip.destroy(new FeedTooLargeError(`expansion ratio ${ratio.toFixed(0)}x exceeds ${limits.maxExpansionRatio}x (${input.length} compressed bytes produced ${expanded}) \u2014 this is the shape of a decompression bomb, not a catalogue`));
          return;
        }
        out.push(chunk);
      });
      await (0, promises_1.pipeline)(node_stream_1.Readable.from(input), gunzip);
      return Buffer.concat(out, expanded);
    }
    __name(gunzipWithLimit, "gunzipWithLimit");
    async function expandIfCompressed(body, limits = exports.DEFAULT_LIMITS) {
      if (!isGzip(body))
        return body;
      return gunzipWithLimit(body, limits);
    }
    __name(expandIfCompressed, "expandIfCompressed");
  }
});

// ../../services/catalog/dist/retrieval/feed-source.js
var require_feed_source = __commonJS({
  "../../services/catalog/dist/retrieval/feed-source.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.UnsupportedTransportError = void 0;
    exports.cleanSecret = cleanSecret;
    exports.envCredentialResolver = envCredentialResolver;
    exports.isImplemented = isImplemented;
    exports.isFixtureTransport = isFixtureTransport;
    exports.validateFeedSource = validateFeedSource;
    exports.isDue = isDue;
    function cleanSecret(value) {
      if (value === void 0)
        return void 0;
      const cleaned = value.replace(/^﻿/, "").trim();
      return cleaned === "" ? void 0 : cleaned;
    }
    __name(cleanSecret, "cleanSecret");
    function envCredentialResolver(env = process.env) {
      return async (ref) => cleanSecret(env[ref]);
    }
    __name(envCredentialResolver, "envCredentialResolver");
    function isImplemented(transport) {
      return transport === "https" || transport === "api" || transport === "fixture";
    }
    __name(isImplemented, "isImplemented");
    function isFixtureTransport(transport) {
      return transport === "fixture";
    }
    __name(isFixtureTransport, "isFixtureTransport");
    var UnsupportedTransportError = class extends Error {
      static {
        __name(this, "UnsupportedTransportError");
      }
      transport;
      constructor(transport) {
        super(`transport "${transport}" is declared but not implemented. It is refused rather than skipped, because a feed source that silently never runs looks exactly like one that runs and finds nothing.`);
        this.transport = transport;
        this.name = "UnsupportedTransportError";
      }
    };
    exports.UnsupportedTransportError = UnsupportedTransportError;
    function validateFeedSource(source) {
      const problems = [];
      if (isFixtureTransport(source.transport) && source.enabled && !source.id.startsWith("fixture-")) {
        problems.push('a fixture source id must start with "fixture-"');
      }
      if (!source.id.trim())
        problems.push("id is empty");
      if (!source.merchantId.trim())
        problems.push("merchantId is empty");
      if (!Number.isFinite(source.schedule.everyMinutes) || source.schedule.everyMinutes < 1) {
        problems.push("schedule.everyMinutes must be at least 1");
      }
      if (source.auth && source.auth.kind !== "none" && !source.credentialRef) {
        problems.push(`auth kind "${source.auth.kind}" needs a credentialRef`);
      }
      if (source.credentialRef && /[^A-Za-z0-9_.-]/.test(source.credentialRef)) {
        problems.push("credentialRef must be the NAME of a secret (letters, digits, _ . -), not the secret itself");
      }
      return problems;
    }
    __name(validateFeedSource, "validateFeedSource");
    function isDue(source, lastSuccessAt, now) {
      if (!source.enabled)
        return false;
      if (!lastSuccessAt)
        return true;
      const minutes = source.schedule.minIntervalMinutes ?? source.schedule.everyMinutes;
      return now.getTime() - lastSuccessAt.getTime() >= minutes * 6e4;
    }
    __name(isDue, "isDue");
  }
});

// node-built-in-modules:node:dns/promises
import libDefault7 from "node:dns/promises";
var require_promises3 = __commonJS({
  "node-built-in-modules:node:dns/promises"(exports, module) {
    module.exports = libDefault7;
  }
});

// ../../services/catalog/dist/retrieval/cj-feed.js
var require_cj_feed = __commonJS({
  "../../services/catalog/dist/retrieval/cj-feed.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.FEED_HEADERS = exports.CjConfigError = exports.USER_AGENT = exports.CJ_CALL_BUDGET_PER_5_MIN = exports.CJ_QUERY_URL = void 0;
    exports.parseCjFeedConfig = parseCjFeedConfig;
    exports.feedSummaryQuery = feedSummaryQuery;
    exports.catalogQuery = catalogQuery;
    exports.renderShoppingFeed = renderShoppingFeed;
    exports.retrieveCjFeed = retrieveCjFeed;
    var node_crypto_1 = require_node_crypto();
    exports.CJ_QUERY_URL = "https://ads.api.cj.com/query";
    exports.CJ_CALL_BUDGET_PER_5_MIN = 500;
    exports.USER_AGENT = "HonestTotal-Catalog/1.0";
    var CjConfigError = class extends Error {
      static {
        __name(this, "CjConfigError");
      }
    };
    exports.CjConfigError = CjConfigError;
    function parseCjFeedConfig(authDetail) {
      if (authDetail === null || authDetail === void 0 || authDetail.trim() === "") {
        throw new CjConfigError("this source has no auth_detail, so there is no companyId or adId");
      }
      let raw;
      try {
        raw = JSON.parse(authDetail);
      } catch {
        throw new CjConfigError("auth_detail is not JSON");
      }
      if (typeof raw !== "object" || raw === null) {
        throw new CjConfigError("auth_detail is not an object");
      }
      const record = raw;
      if (record.provider !== "cj") {
        throw new CjConfigError(`auth_detail.provider is ${String(record.provider)}, not "cj"`);
      }
      const text = /* @__PURE__ */ __name((key, required) => {
        const value = record[key];
        if (value === void 0 || value === null || value === "") {
          if (required)
            throw new CjConfigError(`auth_detail.${key} is required`);
          return void 0;
        }
        if (typeof value !== "string" && typeof value !== "number") {
          throw new CjConfigError(`auth_detail.${key} must be a string`);
        }
        return String(value);
      }, "text");
      return {
        provider: "cj",
        companyId: text("companyId", true),
        adId: text("adId", true),
        advertiserId: text("advertiserId", false),
        pid: text("pid", false)
      };
    }
    __name(parseCjFeedConfig, "parseCjFeedConfig");
    function feedSummaryQuery(config) {
      const partners = config.advertiserId === void 0 ? "" : `, partnerIds: ["${escapeGraphql(config.advertiserId)}"]`;
      return `{ productFeeds(companyId: "${escapeGraphql(config.companyId)}"${partners}) { totalCount count resultList { adId feedName advertiserId advertiserName productCount advertiserCountry currency language lastUpdated sourceFeedType } } }`;
    }
    __name(feedSummaryQuery, "feedSummaryQuery");
    function catalogQuery(config) {
      const linkCode = config.pid === void 0 ? "" : ` linkCode(pid: "${escapeGraphql(config.pid)}") { clickUrl }`;
      return `subscription { shoppingProductCatalog(companyId: "${escapeGraphql(config.companyId)}", adId: "${escapeGraphql(config.adId)}") { id title description brand gtin mpn availability condition link imageLink lastUpdated productType targetCountry serviceableAreas isDeleted price { amount currency } salePrice { amount currency } shipping { country region service price { amount currency } }${linkCode} } }`;
    }
    __name(catalogQuery, "catalogQuery");
    function escapeGraphql(value) {
      if (/["\\\n\r]/.test(value)) {
        throw new CjConfigError(`"${value}" contains a character an identifier may not contain`);
      }
      return value;
    }
    __name(escapeGraphql, "escapeGraphql");
    exports.FEED_HEADERS = [
      "ID",
      "TITLE",
      "DESCRIPTION",
      "BRAND",
      "GTIN",
      "MPN",
      "PRICE",
      "SALE_PRICE",
      "AVAILABILITY",
      "CONDITION",
      "LINK",
      "IMAGE_LINK",
      "LAST_UPDATED",
      "PRODUCT_TYPE",
      "SHIPPING(COUNTRY:REGION:SERVICE:PRICE)",
      "SHIPPING(PRICE)",
      "SHIPPING(COUNTRY)"
    ];
    function money(value) {
      if (value === null || value === void 0)
        return "";
      const amount = value.amount;
      if (amount === null || amount === void 0 || amount === "")
        return "";
      const currency = (value.currency ?? "").trim();
      return currency === "" ? String(amount) : `${String(amount)} ${currency}`;
    }
    __name(money, "money");
    function field(value) {
      if (!/["\t\r\n]/.test(value))
        return value;
      return `"${value.replace(/"/g, '""')}"`;
    }
    __name(field, "field");
    function renderShoppingFeed(products, options = {}) {
      const lines = [exports.FEED_HEADERS.join("	")];
      for (const product of products) {
        if (product.isDeleted === true)
          continue;
        const productType = Array.isArray(product.productType) ? product.productType.join(" > ") : product.productType ?? "";
        const shipping = product.shipping ?? null;
        const shippingPrice = money(shipping?.price);
        const packed = shipping === null ? "" : [
          shipping.country ?? "",
          shipping.region ?? "",
          shipping.service ?? "",
          shippingPrice
        ].join(":");
        lines.push([
          product.id ?? "",
          product.title ?? "",
          product.description ?? "",
          product.brand ?? "",
          product.gtin ?? "",
          product.mpn ?? "",
          money(product.price),
          money(product.salePrice),
          product.availability ?? "",
          product.condition ?? "",
          // The tracking link when a pid was configured, the landing page
          // otherwise. Never both, and never a link this module invented.
          product.linkCode?.clickUrl ?? product.link ?? "",
          product.imageLink ?? "",
          options.exportedAt ?? product.lastUpdated ?? "",
          productType,
          packed === ":::" ? "" : packed,
          shippingPrice,
          shipping?.country ?? ""
        ].map((value) => field(String(value))).join("	"));
      }
      return `${lines.join("\n")}
`;
    }
    __name(renderShoppingFeed, "renderShoppingFeed");
    var DEFAULT_TIMEOUT_MS = 12e4;
    var DEFAULT_MAX_BYTES = 256 * 1024 * 1024;
    async function retrieveCjFeed(config, options) {
      const now = options.now ?? (() => /* @__PURE__ */ new Date());
      const doFetch = options.fetchImpl ?? fetch;
      const at = /* @__PURE__ */ __name(() => now().toISOString(), "at");
      if (options.token.trim() === "") {
        return {
          status: "failed",
          reason: "no personal access token was resolved for this source",
          retryable: false,
          fetchedAt: at(),
          attempts: 0
        };
      }
      const post = /* @__PURE__ */ __name(async (query) => {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
        try {
          return await doFetch(exports.CJ_QUERY_URL, {
            method: "POST",
            headers: {
              // The token, and nothing that identifies the operator.
              authorization: `Bearer ${options.token}`,
              "content-type": "application/json",
              accept: "application/json",
              /*
               * A NAME FOR THIS CLIENT, because a request with no User-Agent is a
               * request many gateways refuse. Workers sends none by default, and
               * the first requests that actually reached CJ from the production
               * Worker came back 403 while the identical request from a laptop
               * had just succeeded.
               *
               * Generic on purpose: the product's name and a version, never the
               * operator's address or anything else about who is running it.
               */
              "user-agent": exports.USER_AGENT
            },
            body: JSON.stringify({ query }),
            signal: controller.signal,
            /*
             * `manual`, NOT `error`. Workers refuses `redirect: "error"` outright —
             * "won't be implemented since it does not make sense at the edge" — and
             * the request throws before it is sent. Measured in production: 25
             * consecutive retrieval failures, every one of them a TypeError from
             * the runtime rather than anything CJ said.
             *
             * The intent is unchanged and is enforced below instead: a redirect is
             * REFUSED, never followed. This request carries a bearer token in a
             * header, and following a redirect would hand that token to whatever
             * host the response named.
             */
            redirect: "manual"
          });
        } finally {
          clearTimeout(timer);
        }
      }, "post");
      let summary;
      try {
        summary = await post(feedSummaryQuery(config));
      } catch (error) {
        return {
          status: "failed",
          reason: `the feed summary request failed: ${message(error)}`,
          retryable: true,
          fetchedAt: at(),
          attempts: 1
        };
      }
      if (isRedirect(summary.status)) {
        return {
          status: "failed",
          reason: `CJ redirected the feed summary (${summary.status}); a token is never followed elsewhere`,
          retryable: false,
          fetchedAt: at(),
          attempts: 1
        };
      }
      if (!summary.ok) {
        await logProviderRefusal("feed summary", summary);
        return {
          status: "failed",
          reason: `CJ answered ${summary.status} to the feed summary`,
          retryable: summary.status >= 500 || summary.status === 429,
          fetchedAt: at(),
          attempts: 1
        };
      }
      const summaryBody = await summary.json();
      if (summaryBody.errors !== void 0 && summaryBody.errors.length > 0) {
        return {
          status: "failed",
          reason: `CJ refused the feed summary: ${summaryBody.errors[0]?.message ?? "no message"}`,
          retryable: false,
          fetchedAt: at(),
          attempts: 1
        };
      }
      const feeds = summaryBody.data?.productFeeds?.resultList ?? [];
      const feed = feeds.find((row) => String(row.adId) === config.adId);
      if (feed === void 0) {
        return {
          status: "failed",
          reason: `feed ${config.adId} is not in this publisher's product feed list (${feeds.length} feed(s) visible) \u2014 the relationship may have changed`,
          retryable: false,
          fetchedAt: at(),
          attempts: 1
        };
      }
      const lastUpdated = feed.lastUpdated === void 0 ? void 0 : String(feed.lastUpdated);
      if (lastUpdated !== void 0 && options.previous?.lastModified === lastUpdated) {
        return {
          status: "unchanged",
          validators: { ...options.previous, lastModified: lastUpdated },
          fetchedAt: at(),
          attempts: 1
        };
      }
      let catalogue;
      try {
        catalogue = await post(catalogQuery(config));
      } catch (error) {
        return {
          status: "failed",
          reason: `the catalogue request failed: ${message(error)}`,
          retryable: true,
          fetchedAt: at(),
          attempts: 2
        };
      }
      if (isRedirect(catalogue.status)) {
        return {
          status: "failed",
          reason: `CJ redirected the catalogue request (${catalogue.status}); a token is never followed elsewhere`,
          retryable: false,
          fetchedAt: at(),
          attempts: 2
        };
      }
      if (!catalogue.ok) {
        await logProviderRefusal("catalogue request", catalogue);
        return {
          status: "failed",
          reason: `CJ answered ${catalogue.status} to the catalogue request`,
          retryable: catalogue.status >= 500 || catalogue.status === 429,
          fetchedAt: at(),
          attempts: 2
        };
      }
      const text = await readWithLimit(catalogue, options.maxBytes ?? DEFAULT_MAX_BYTES);
      if (text === null) {
        return {
          status: "failed",
          reason: "the catalogue response exceeded the size limit",
          retryable: false,
          fetchedAt: at(),
          attempts: 2
        };
      }
      let parsed;
      try {
        parsed = JSON.parse(text);
      } catch {
        return {
          status: "failed",
          reason: "the catalogue response was not JSON",
          retryable: true,
          fetchedAt: at(),
          attempts: 2
        };
      }
      if (parsed.errors !== void 0 && parsed.errors.length > 0) {
        return {
          status: "failed",
          reason: `CJ refused the catalogue: ${parsed.errors[0]?.message ?? "no message"}`,
          retryable: false,
          fetchedAt: at(),
          attempts: 2
        };
      }
      const products = parsed.data?.shoppingProductCatalog;
      if (products === void 0) {
        return {
          status: "failed",
          reason: "the catalogue response carried no shoppingProductCatalog",
          retryable: false,
          fetchedAt: at(),
          attempts: 2
        };
      }
      const body = Buffer.from(renderShoppingFeed(products, lastUpdated === void 0 ? {} : { exportedAt: lastUpdated }), "utf8");
      const sha256 = (0, node_crypto_1.createHash)("sha256").update(renderShoppingFeed(products), "utf8").digest("hex");
      const validators = { lastModified: lastUpdated, sha256 };
      if (options.previous?.sha256 !== void 0 && options.previous.sha256 === sha256) {
        return { status: "unchanged", validators, fetchedAt: at(), attempts: 2 };
      }
      return { status: "fetched", body, validators, fetchedAt: at(), attempts: 2 };
    }
    __name(retrieveCjFeed, "retrieveCjFeed");
    async function readWithLimit(response, maxBytes) {
      const declared = Number(response.headers.get("content-length") ?? "0");
      if (Number.isFinite(declared) && declared > maxBytes)
        return null;
      const body = response.body;
      if (body === null)
        return "";
      const reader = body.getReader();
      const chunks = [];
      let total = 0;
      for (; ; ) {
        const { done, value } = await reader.read();
        if (done)
          break;
        if (value === void 0)
          continue;
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel();
          return null;
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks.map((chunk) => Buffer.from(chunk))).toString("utf8");
    }
    __name(readWithLimit, "readWithLimit");
    function message(error) {
      return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    }
    __name(message, "message");
    function isRedirect(status) {
      return status >= 300 && status < 400;
    }
    __name(isRedirect, "isRedirect");
    async function logProviderRefusal(what, response) {
      let said = "(no body)";
      try {
        said = (await response.text()).slice(0, 300).replace(/\s+/g, " ").trim() || "(empty)";
      } catch {
        said = "(unreadable)";
      }
      console.error(`cj ${what} refused ${response.status}: ${said}`);
    }
    __name(logProviderRefusal, "logProviderRefusal");
  }
});

// ../../services/catalog/dist/retrieval/retrieve.js
var require_retrieve = __commonJS({
  "../../services/catalog/dist/retrieval/retrieve.js"(exports) {
    "use strict";
    var __createBinding = exports && exports.__createBinding || (Object.create ? (function(o, m, k, k2) {
      if (k2 === void 0) k2 = k;
      var desc = Object.getOwnPropertyDescriptor(m, k);
      if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
        desc = { enumerable: true, get: /* @__PURE__ */ __name(function() {
          return m[k];
        }, "get") };
      }
      Object.defineProperty(o, k2, desc);
    }) : (function(o, m, k, k2) {
      if (k2 === void 0) k2 = k;
      o[k2] = m[k];
    }));
    var __setModuleDefault = exports && exports.__setModuleDefault || (Object.create ? (function(o, v) {
      Object.defineProperty(o, "default", { enumerable: true, value: v });
    }) : function(o, v) {
      o["default"] = v;
    });
    var __importStar = exports && exports.__importStar || /* @__PURE__ */ (function() {
      var ownKeys = /* @__PURE__ */ __name(function(o) {
        ownKeys = Object.getOwnPropertyNames || function(o2) {
          var ar = [];
          for (var k in o2) if (Object.prototype.hasOwnProperty.call(o2, k)) ar[ar.length] = k;
          return ar;
        };
        return ownKeys(o);
      }, "ownKeys");
      return function(mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) {
          for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        }
        __setModuleDefault(result, mod);
        return result;
      };
    })();
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.backoffMs = backoffMs;
    exports.parseRetryAfter = parseRetryAfter;
    exports.retrieveFeed = retrieveFeed;
    var promises_1 = require_promises3();
    var limits_1 = require_limits();
    var feed_source_1 = require_feed_source();
    var url_guard_1 = require_url_guard();
    var cj_feed_1 = require_cj_feed();
    var DEFAULTS = {
      timeoutMs: 6e4,
      maxAttempts: 4,
      maxRedirects: 3
    };
    var sleep = /* @__PURE__ */ __name((ms) => new Promise((r) => setTimeout(r, ms)), "sleep");
    var REDIRECT_STATUSES = /* @__PURE__ */ new Set([301, 302, 303, 307, 308]);
    function isRetryableStatus(status) {
      return status === 408 || status === 429 || status >= 500 && status <= 599;
    }
    __name(isRetryableStatus, "isRetryableStatus");
    function backoffMs(attempt, random = Math.random) {
      const base = Math.min(3e4, 1e3 * 2 ** (attempt - 1));
      return Math.floor(base * random());
    }
    __name(backoffMs, "backoffMs");
    function parseRetryAfter(value, now) {
      if (!value)
        return null;
      const seconds = Number(value.trim());
      if (Number.isFinite(seconds) && seconds >= 0)
        return Math.min(seconds, 3600) * 1e3;
      const when = Date.parse(value);
      if (Number.isNaN(when))
        return null;
      return Math.max(0, Math.min(when - now.getTime(), 36e5));
    }
    __name(parseRetryAfter, "parseRetryAfter");
    async function assertPublicHost(hostname, lookupImpl) {
      if (/^\d{1,3}(\.\d{1,3}){3}$/.test(hostname) || hostname.includes(":"))
        return;
      const addresses = await lookupImpl(hostname, { all: true });
      if (addresses.length === 0) {
        throw new Error(`${hostname} resolved to no addresses`);
      }
      for (const a of addresses) {
        const family = a.family === 6 ? 6 : 4;
        if (!(0, url_guard_1.isPublicAddress)({ family, address: a.address })) {
          throw new Error(`${hostname} resolves to ${a.address}, which is not a public address \u2014 refusing (this is what an SSRF attempt looks like)`);
        }
      }
    }
    __name(assertPublicHost, "assertPublicHost");
    async function buildRequest(source, url, previous, resolveCredential) {
      const headers = new Headers({
        // A generic client name. The provider gets a way to identify the software,
        // not the operator: nothing here identifies a person or a project.
        "user-agent": "feed-retriever/1.0",
        accept: "*/*",
        "accept-encoding": "gzip"
      });
      if (previous?.etag)
        headers.set("if-none-match", previous.etag);
      if (previous?.lastModified)
        headers.set("if-modified-since", previous.lastModified);
      const target = new URL(url.toString());
      const auth = source.auth ?? { kind: "none" };
      if (auth.kind !== "none") {
        if (!source.credentialRef)
          throw new Error(`${source.id}: auth configured with no credentialRef`);
        if (!resolveCredential)
          throw new Error(`${source.id}: no credential resolver supplied`);
        const secret = await resolveCredential(source.credentialRef);
        if (!secret) {
          throw new Error(`${source.id}: credential "${source.credentialRef}" is not set. The reference is configuration; the secret is deployment.`);
        }
        if (auth.kind === "bearer")
          headers.set("authorization", `Bearer ${secret}`);
        else if (auth.kind === "basic") {
          headers.set("authorization", `Basic ${Buffer.from(`${auth.username}:${secret}`).toString("base64")}`);
        } else if (auth.kind === "query") {
          target.searchParams.set(auth.parameter, secret);
        }
      }
      return { url: target, headers };
    }
    __name(buildRequest, "buildRequest");
    async function attemptOnce(source, options, previous) {
      const fetchImpl = options.fetchImpl ?? fetch;
      const lookupImpl = options.lookupImpl ?? promises_1.lookup;
      const maxRedirects = options.maxRedirects ?? DEFAULTS.maxRedirects;
      let current = (0, url_guard_1.assertFetchableUrl)(source.url);
      for (let hop = 0; hop <= maxRedirects; hop += 1) {
        await assertPublicHost(current.hostname, lookupImpl);
        const { url, headers } = await buildRequest(source, current, previous, options.resolveCredential);
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULTS.timeoutMs);
        let response;
        try {
          response = await fetchImpl(url, {
            method: "GET",
            headers,
            redirect: "manual",
            signal: controller.signal
          });
        } finally {
          clearTimeout(timer);
        }
        if (REDIRECT_STATUSES.has(response.status)) {
          const location = response.headers.get("location");
          if (!location)
            throw new Error(`redirect with no location from ${(0, url_guard_1.redactUrl)(current.toString())}`);
          current = (0, url_guard_1.assertFetchableUrl)(new URL(location, current).toString());
          continue;
        }
        return response;
      }
      throw new Error(`too many redirects from ${(0, url_guard_1.redactUrl)(source.url)}`);
    }
    __name(attemptOnce, "attemptOnce");
    async function retrieveFeed(source, options = {}) {
      const now = options.now ?? (() => /* @__PURE__ */ new Date());
      const limits = options.limits ?? limits_1.DEFAULT_LIMITS;
      const maxAttempts = options.maxAttempts ?? DEFAULTS.maxAttempts;
      const doSleep = options.sleepImpl ?? sleep;
      const previous = options.previous;
      if ((0, feed_source_1.isFixtureTransport)(source.transport)) {
        if (!options.allowFixtures) {
          return {
            status: "failed",
            reason: "the fixture transport reads a local file and is refused unless the caller explicitly passes allowFixtures. It is for demonstrations and tests, never production.",
            retryable: false,
            fetchedAt: now().toISOString(),
            attempts: 0
          };
        }
        try {
          const { readFile } = await Promise.resolve().then(() => __importStar(require_promises()));
          const { createHash } = await Promise.resolve().then(() => __importStar(require_node_crypto()));
          const raw = await readFile(source.url.replace(/^file:\/\//, ""));
          const body = await (0, limits_1.expandIfCompressed)(raw, limits);
          const sha256 = createHash("sha256").update(body).digest("hex");
          if (previous?.sha256 === sha256) {
            return {
              status: "unchanged",
              validators: { sha256 },
              fetchedAt: now().toISOString(),
              attempts: 1
            };
          }
          return {
            status: "fetched",
            body,
            validators: { sha256 },
            fetchedAt: now().toISOString(),
            attempts: 1
          };
        } catch (error) {
          return {
            status: "failed",
            reason: `fixture unreadable: ${error instanceof Error ? error.message : String(error)}`,
            retryable: false,
            fetchedAt: now().toISOString(),
            attempts: 1
          };
        }
      }
      if (source.transport === "api" && declaresProvider(source.providerDetail, "cj")) {
        let config;
        try {
          config = (0, cj_feed_1.parseCjFeedConfig)(source.providerDetail ?? null);
        } catch (error) {
          return {
            status: "failed",
            reason: `cj source misconfigured: ${error instanceof Error ? error.message : String(error)}`,
            retryable: false,
            fetchedAt: now().toISOString(),
            attempts: 0
          };
        }
        let token;
        try {
          token = await resolveToken(source, options.resolveCredential);
        } catch (error) {
          return {
            status: "failed",
            reason: error instanceof Error ? error.message : String(error),
            retryable: false,
            fetchedAt: now().toISOString(),
            attempts: 0
          };
        }
        return (0, cj_feed_1.retrieveCjFeed)(config, {
          token,
          previous,
          now,
          ...options.fetchImpl === void 0 ? {} : { fetchImpl: options.fetchImpl },
          ...options.timeoutMs === void 0 ? {} : { timeoutMs: options.timeoutMs },
          maxBytes: limits.maxDownloadBytes
        });
      }
      if (!(0, feed_source_1.isImplemented)(source.transport)) {
        const error = new feed_source_1.UnsupportedTransportError(source.transport);
        return {
          status: "failed",
          reason: error.message,
          retryable: false,
          fetchedAt: now().toISOString(),
          attempts: 0
        };
      }
      let attempts = 0;
      let lastReason = "no attempt was made";
      let lastRetryable = false;
      while (attempts < maxAttempts) {
        attempts += 1;
        try {
          const response = await attemptOnce(source, options, previous);
          if (response.status === 304) {
            return {
              status: "unchanged",
              validators: previous ?? {},
              fetchedAt: now().toISOString(),
              attempts
            };
          }
          if (!response.ok) {
            lastRetryable = isRetryableStatus(response.status);
            lastReason = `provider answered ${response.status} ${response.statusText}`.trim();
            if (!lastRetryable)
              break;
            const after = parseRetryAfter(response.headers.get("retry-after"), now());
            if (attempts < maxAttempts)
              await doSleep(after ?? backoffMs(attempts));
            continue;
          }
          if (!response.body) {
            lastReason = "provider answered 200 with no body";
            lastRetryable = true;
            if (attempts < maxAttempts)
              await doSleep(backoffMs(attempts));
            continue;
          }
          const raw = await (0, limits_1.readWithLimit)(response.body, limits.maxDownloadBytes);
          const body = await (0, limits_1.expandIfCompressed)(raw, limits);
          const { createHash } = await Promise.resolve().then(() => __importStar(require_node_crypto()));
          const sha256 = createHash("sha256").update(body).digest("hex");
          const validators = {
            etag: response.headers.get("etag") ?? void 0,
            lastModified: response.headers.get("last-modified") ?? void 0,
            sha256
          };
          if (previous?.sha256 && previous.sha256 === sha256) {
            return { status: "unchanged", validators, fetchedAt: now().toISOString(), attempts };
          }
          return { status: "fetched", body, validators, fetchedAt: now().toISOString(), attempts };
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          lastRetryable = !(error instanceof limits_1.FeedTooLargeError) && !message.includes("refusing to fetch") && !message.includes("not a public address");
          lastReason = message;
          if (!lastRetryable)
            break;
          if (attempts < maxAttempts)
            await doSleep(backoffMs(attempts));
        }
      }
      return {
        status: "failed",
        reason: lastReason,
        retryable: lastRetryable,
        fetchedAt: now().toISOString(),
        attempts
      };
    }
    __name(retrieveFeed, "retrieveFeed");
    function declaresProvider(detail, provider) {
      if (detail === void 0 || detail.trim() === "")
        return false;
      try {
        const parsed = JSON.parse(detail);
        return typeof parsed === "object" && parsed !== null && parsed.provider === provider;
      } catch {
        return false;
      }
    }
    __name(declaresProvider, "declaresProvider");
    async function resolveToken(source, resolve) {
      if (source.credentialRef === null || source.credentialRef === void 0) {
        throw new Error(`${source.id}: an api source needs a credentialRef naming its token`);
      }
      if (resolve === void 0) {
        throw new Error(`${source.id}: no credential resolver supplied`);
      }
      const token = (0, feed_source_1.cleanSecret)(await resolve(source.credentialRef));
      if (token === void 0 || token === "") {
        throw new Error(`${source.id}: credential "${source.credentialRef}" is not set. Set it as a Worker secret; it is never read from the database.`);
      }
      return token;
    }
    __name(resolveToken, "resolveToken");
  }
});

// ../../services/catalog/dist/retrieval/sync-command.js
var require_sync_command = __commonJS({
  "../../services/catalog/dist/retrieval/sync-command.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.summarise = summarise;
    exports.validateSources = validateSources;
    exports.runSync = runSync;
    var scheduler_1 = require_scheduler();
    var feed_source_1 = require_feed_source();
    var jsonLog = /* @__PURE__ */ __name((event) => {
      process.stdout.write(`${JSON.stringify(event)}
`);
    }, "jsonLog");
    function summarise(outcomes) {
      const by = /* @__PURE__ */ __name((o) => outcomes.filter((x) => x.outcome === o).length, "by");
      return {
        total: outcomes.length,
        imported: by("imported"),
        unchanged: by("unchanged"),
        skipped: by("skipped"),
        failed: by("failed"),
        failing: outcomes.filter((o) => o.outcome === "failed").map((o) => ({ sourceId: o.sourceId, reason: o.reason }))
      };
    }
    __name(summarise, "summarise");
    function validateSources(sources, allowFixtures) {
      const problems = [];
      const seen = /* @__PURE__ */ new Set();
      for (const source of sources) {
        for (const problem of (0, feed_source_1.validateFeedSource)(source)) {
          problems.push(`${source.id}: ${problem}`);
        }
        if (seen.has(source.id))
          problems.push(`${source.id}: duplicate source id`);
        seen.add(source.id);
        if ((0, feed_source_1.isFixtureTransport)(source.transport) && source.enabled && !allowFixtures) {
          problems.push(`${source.id}: a fixture source is enabled but fixtures are not permitted in this run`);
        }
      }
      return problems;
    }
    __name(validateSources, "validateSources");
    async function runSync(sources, store, state, options = {}) {
      const now = options.now ?? (() => /* @__PURE__ */ new Date());
      const log2 = options.log ?? jsonLog;
      const started = now();
      const deadlineMs = options.deadlineMs ?? 10 * 6e4;
      const deadlineAt = started.getTime() + deadlineMs;
      const problems = validateSources(sources, options.allowFixtures === true);
      if (problems.length > 0) {
        log2({ event: "sync.invalid_config", at: started.toISOString(), problems });
        return {
          report: {
            startedAt: started.toISOString(),
            finishedAt: now().toISOString(),
            considered: sources.length,
            outcomes: []
          },
          health: summarise([]),
          exitCode: 2,
          deadlineHit: false
        };
      }
      const runnable = sources.filter((s) => s.enabled);
      log2({
        event: "sync.start",
        at: started.toISOString(),
        sources: sources.length,
        enabled: runnable.length,
        fixtures: runnable.filter((s) => (0, feed_source_1.isFixtureTransport)(s.transport)).map((s) => s.id),
        deadlineMs,
        force: options.force === true
      });
      let deadlineHit = false;
      const admitted = [];
      for (const source of runnable) {
        if (now().getTime() >= deadlineAt) {
          deadlineHit = true;
          log2({ event: "sync.deadline", at: now().toISOString(), deferred: source.id });
          continue;
        }
        admitted.push(source);
      }
      const report = await (0, scheduler_1.runCycle)(admitted, store, state, {
        now,
        concurrency: options.concurrency,
        force: options.force === true,
        ...options.retrieve ? { retrieve: options.retrieve } : {},
        retrieveOptions: { ...options.retrieveOptions, allowFixtures: options.allowFixtures }
      });
      for (const outcome of report.outcomes) {
        log2({
          event: "sync.source",
          sourceId: outcome.sourceId,
          merchantId: outcome.merchantId,
          outcome: outcome.outcome,
          reason: outcome.reason,
          attempts: outcome.attempts,
          ...outcome.counts ?? {}
        });
      }
      const health = summarise(report.outcomes);
      log2({
        event: "sync.finish",
        at: now().toISOString(),
        deadlineHit,
        ...health,
        failing: health.failing
      });
      return {
        report,
        health,
        // A failed source is an alert. A skipped or unchanged one is not.
        exitCode: health.failed > 0 ? 1 : 0,
        deadlineHit
      };
    }
    __name(runSync, "runSync");
  }
});

// ../../services/catalog/dist/public/read.js
var require_read = __commonJS({
  "../../services/catalog/dist/public/read.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.PublicCatalogue = void 0;
    var d1_client_1 = require_d1_client();
    var LIVE_WINDOW = "first_generation <= ? AND (last_generation IS NULL OR last_generation >= ?)";
    var LIST_COLUMNS = "product_id, slug, title, brand, category_slug, data_verified_at, from_price_minor, from_currency, offer_count";
    var DEFAULT_LIMIT = 48;
    var MAX_LIMIT = 100;
    var PublicCatalogue = class {
      static {
        __name(this, "PublicCatalogue");
      }
      db;
      constructor(db) {
        this.db = db;
      }
      /** The generation the public is being served, or null if nothing is. */
      async liveGeneration() {
        const row = await this.db.prepare("SELECT live_generation FROM catalog_publication_pointer WHERE id = 1").first();
        const value = row?.live_generation;
        return value === null || value === void 0 ? null : (0, d1_client_1.exactInteger)(value, "live_generation");
      }
      async list(query = {}) {
        const live = await this.liveGeneration();
        const limit = clamp(query.limit);
        const offset = Math.max(0, Math.floor(query.offset ?? 0));
        if (live === null) {
          return { items: [], total: 0, limit, offset, generation: null };
        }
        const where = [LIVE_WINDOW];
        const bind = [live, live];
        if (query.category) {
          where.push("(category_slug = ? OR category_slug LIKE ?)");
          bind.push(query.category, `${escapeLike(query.category)}/%`);
        }
        if (query.brand) {
          where.push("brand = ?");
          bind.push(query.brand);
        }
        if (query.q && query.q.trim() !== "") {
          const terms = normaliseQuery(query.q).split(" ").filter((term) => term !== "");
          if (terms.length === 0) {
            return { items: [], total: 0, limit, offset, generation: live };
          }
          for (const term of terms.slice(0, 8)) {
            where.push("search_text LIKE ? ESCAPE '\\'");
            bind.push(`%${escapeLike(term)}%`);
          }
        }
        const clause = where.join(" AND ");
        const order = orderBy(query.sort);
        const counted = await this.db.prepare(`SELECT COUNT(*) AS n FROM catalog_published_product WHERE ${clause}`).bind(...bind).first();
        const rows = await this.db.prepare(`SELECT ${LIST_COLUMNS} FROM catalog_published_product
          WHERE ${clause} ORDER BY ${order} LIMIT ? OFFSET ?`).bind(...bind, limit, offset).all();
        return {
          items: rows.results.map(toPublished),
          total: (0, d1_client_1.exactInteger)(counted?.n ?? 0, "total"),
          limit,
          offset,
          generation: live
        };
      }
      /** The categories that actually have published products, with counts. */
      async categories() {
        const live = await this.liveGeneration();
        if (live === null)
          return [];
        const rows = await this.db.prepare(`SELECT p.category_slug AS slug, COALESCE(c.name, p.category_slug) AS name,
                COUNT(*) AS n
           FROM catalog_published_product AS p
           LEFT JOIN catalog_category AS c ON c.slug = p.category_slug
          WHERE ${LIVE_WINDOW} AND p.category_slug IS NOT NULL
          GROUP BY p.category_slug, name
          ORDER BY name`).bind(live, live).all();
        return rows.results.map((row) => ({
          slug: String(row.slug),
          name: String(row.name),
          count: (0, d1_client_1.exactInteger)(row.n, "count")
        }));
      }
      /** The brands that actually have published products, with counts. */
      async brands() {
        const live = await this.liveGeneration();
        if (live === null)
          return [];
        const rows = await this.db.prepare(`SELECT brand, COUNT(*) AS n FROM catalog_published_product
          WHERE ${LIVE_WINDOW} AND brand IS NOT NULL
          GROUP BY brand ORDER BY brand`).bind(live, live).all();
        return rows.results.map((row) => ({
          brand: String(row.brand),
          count: (0, d1_client_1.exactInteger)(row.n, "count")
        }));
      }
      /**
       * One product by slug, with its offers.
       *
       * THE OFFER QUERY IS GATED TWICE. The product must be inside the live
       * window, and each offer must still be active and belong to an APPROVED
       * merchant — because an offer row outlives the publication that included it,
       * and a merchant whose approval was withdrawn this morning must not still
       * be linked from a page published last night.
       */
      async bySlug(slug) {
        const live = await this.liveGeneration();
        if (live === null)
          return null;
        const row = await this.db.prepare(`SELECT ${LIST_COLUMNS} FROM catalog_published_product
          WHERE slug = ? AND ${LIVE_WINDOW} LIMIT 1`).bind(slug, live, live).first();
        if (!row)
          return null;
        const productId = String(row.product_id);
        const offers = await this.db.prepare(`SELECT o.id, o.merchant_id, m.name AS merchant_name, o.merchant_offer_id,
                o.list_price_minor, o.sale_price_minor, o.currency,
                o.availability, o.condition, o.product_url,
                o.shipping_verified, o.shipping_cost_minor, o.shipping_destination,
                o.fees_verified, o.fees_total_minor, o.last_seen_at,
                m.affiliate_url, m.destination_url, m.relationship
           FROM catalog_product_offer AS po
           JOIN catalog_merchant_offer AS o ON o.id = po.offer_id
           JOIN catalog_merchant AS m ON m.id = o.merchant_id
          WHERE po.product_id = ?
            AND o.state = 'active'
            AND m.relationship = 'approved'
          ORDER BY o.merchant_id`).bind(productId).all();
        const specifications = await this.db.prepare(`SELECT label, value FROM catalog_specification
          WHERE product_id = ? ORDER BY position, label`).bind(productId).all();
        const history = await this.db.prepare(`SELECT h.offer_id, h.observed_at, h.list_price_minor, h.sale_price_minor, h.currency
           FROM catalog_offer_price_history AS h
           JOIN catalog_product_offer AS po ON po.offer_id = h.offer_id
          WHERE po.product_id = ?
          ORDER BY h.observed_at DESC
          LIMIT 50`).bind(productId).all();
        return {
          ...toPublished(row),
          offers: offers.results.map(toPublicOffer),
          specifications: specifications.results.map((spec) => ({
            label: String(spec.label),
            value: String(spec.value)
          })),
          priceHistory: history.results.map((entry) => {
            const currency = String(entry.currency);
            return {
              offerId: String(entry.offer_id),
              observedAt: String(entry.observed_at),
              listPrice: {
                amountMinor: (0, d1_client_1.exactInteger)(entry.list_price_minor, "list_price_minor"),
                currency
              },
              salePrice: entry.sale_price_minor === null || entry.sale_price_minor === void 0 ? null : {
                amountMinor: (0, d1_client_1.exactInteger)(entry.sale_price_minor, "sale_price_minor"),
                currency
              }
            };
          })
        };
      }
      /** Counts for a status page. Reads only the published side. */
      async summary() {
        const live = await this.liveGeneration();
        if (live === null) {
          return {
            generation: null,
            products: 0,
            categories: 0,
            brands: 0,
            newestVerifiedAt: null
          };
        }
        const row = await this.db.prepare(`SELECT COUNT(*) AS products,
                COUNT(DISTINCT category_slug) AS categories,
                COUNT(DISTINCT brand) AS brands,
                MAX(data_verified_at) AS newest
           FROM catalog_published_product WHERE ${LIVE_WINDOW}`).bind(live, live).first();
        return {
          generation: live,
          products: (0, d1_client_1.exactInteger)(row?.products ?? 0, "products"),
          categories: (0, d1_client_1.exactInteger)(row?.categories ?? 0, "categories"),
          brands: (0, d1_client_1.exactInteger)(row?.brands ?? 0, "brands"),
          newestVerifiedAt: row?.newest === null || row?.newest === void 0 ? null : String(row.newest)
        };
      }
    };
    exports.PublicCatalogue = PublicCatalogue;
    function clamp(limit) {
      if (limit === void 0 || !Number.isFinite(limit))
        return DEFAULT_LIMIT;
      return Math.min(MAX_LIMIT, Math.max(1, Math.floor(limit)));
    }
    __name(clamp, "clamp");
    function orderBy(sort) {
      switch (sort) {
        case "freshest":
          return "data_verified_at DESC, title ASC";
        case "cheapest":
          return "from_price_minor IS NULL, from_price_minor ASC, title ASC";
        case "title":
        default:
          return "title ASC";
      }
    }
    __name(orderBy, "orderBy");
    function escapeLike(value) {
      return value.replace(/[\\%_]/g, (char) => `\\${char}`);
    }
    __name(escapeLike, "escapeLike");
    function normaliseQuery(value) {
      return value.normalize("NFKD").replace(/\p{M}+/gu, "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    }
    __name(normaliseQuery, "normaliseQuery");
    function toPublished(row) {
      const minor = row.from_price_minor;
      return {
        productId: String(row.product_id),
        slug: String(row.slug),
        title: String(row.title),
        brand: row.brand === null || row.brand === void 0 ? null : String(row.brand),
        categorySlug: row.category_slug === null || row.category_slug === void 0 ? null : String(row.category_slug),
        dataVerifiedAt: String(row.data_verified_at),
        fromPrice: minor === null || minor === void 0 ? null : {
          amountMinor: (0, d1_client_1.exactInteger)(minor, "from_price_minor"),
          currency: String(row.from_currency)
        },
        offerCount: (0, d1_client_1.exactInteger)(row.offer_count ?? 0, "offer_count")
      };
    }
    __name(toPublished, "toPublished");
    function toPublicOffer(row) {
      const currency = String(row.currency);
      const money = /* @__PURE__ */ __name((value, field) => value === null || value === void 0 ? null : { amountMinor: (0, d1_client_1.exactInteger)(value, field), currency }, "money");
      const list = { amountMinor: (0, d1_client_1.exactInteger)(row.list_price_minor, "list_price_minor"), currency };
      const sale = money(row.sale_price_minor, "sale_price_minor");
      const item = sale !== null && sale.amountMinor < list.amountMinor ? sale : list;
      const shippingVerified = row.shipping_verified === 1 || row.shipping_verified === true;
      const feesVerified = row.fees_verified === 1 || row.fees_verified === true;
      const shippingCost = money(row.shipping_cost_minor, "shipping_cost_minor");
      const feesTotal = money(row.fees_total_minor, "fees_total_minor");
      const deliveredTotal = shippingVerified && feesVerified && shippingCost !== null && feesTotal !== null && shippingCost.currency === currency && feesTotal.currency === currency ? {
        amountMinor: item.amountMinor + shippingCost.amountMinor + feesTotal.amountMinor,
        currency
      } : null;
      const affiliate = row.affiliate_url;
      const destination = row.destination_url;
      return {
        offerId: String(row.id),
        merchantId: String(row.merchant_id),
        merchantName: row.merchant_name === null || row.merchant_name === void 0 ? null : String(row.merchant_name),
        merchantOfferId: String(row.merchant_offer_id),
        itemPrice: item,
        availability: String(row.availability),
        condition: String(row.condition),
        destinationUrl: affiliate !== null && affiliate !== void 0 && String(affiliate) !== "" ? String(affiliate) : destination !== null && destination !== void 0 && String(destination) !== "" ? String(destination) : String(row.product_url),
        shippingVerified,
        shippingCost,
        shippingDestination: row.shipping_destination === null || row.shipping_destination === void 0 ? null : String(row.shipping_destination),
        feesVerified,
        deliveredTotal,
        lastSeenAt: String(row.last_seen_at)
      };
    }
    __name(toPublicOffer, "toPublicOffer");
  }
});

// ../../services/catalog/dist/automation/config-fingerprint.js
var require_config_fingerprint = __commonJS({
  "../../services/catalog/dist/automation/config-fingerprint.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.PROCESSOR_VERSION = void 0;
    exports.configFingerprint = configFingerprint;
    var node_crypto_1 = require_node_crypto();
    exports.PROCESSOR_VERSION = 1;
    function configFingerprint(config) {
      const parts = [
        `processor=${exports.PROCESSOR_VERSION}`,
        `transport=${config.transport}`,
        `url=${config.url}`,
        `format=${config.format}`,
        `authKind=${config.authKind ?? ""}`,
        `authDetail=${config.authDetail ?? ""}`,
        `credentialRef=${config.credentialRef ?? ""}`
      ];
      const canonical = parts.map((part) => part.replace(/\\/g, "\\\\").replace(/\n/g, "\\n")).join("\n");
      return (0, node_crypto_1.createHash)("sha256").update(canonical, "utf8").digest("hex");
    }
    __name(configFingerprint, "configFingerprint");
  }
});

// ../../services/catalog/dist/automation/feed-source-store.js
var require_feed_source_store = __commonJS({
  "../../services/catalog/dist/automation/feed-source-store.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.D1FeedSourceStore = void 0;
    exports.isFixtureSource = isFixtureSource;
    var d1_client_1 = require_d1_client();
    var config_fingerprint_js_1 = require_config_fingerprint();
    var text = /* @__PURE__ */ __name((value) => value === null || value === void 0 ? null : String(value), "text");
    function toRow(row) {
      const authKind = text(row.auth_kind);
      const authDetail = text(row.auth_detail);
      return {
        id: String(row.id),
        merchantId: String(row.merchant_id),
        transport: String(row.transport),
        url: String(row.url),
        format: String(row.format),
        schedule: {
          everyMinutes: Number(row.every_minutes),
          ...row.min_interval_minutes === null || row.min_interval_minutes === void 0 ? {} : { minIntervalMinutes: Number(row.min_interval_minutes) }
        },
        credentialRef: text(row.credential_ref),
        auth: toAuth(authKind, authDetail),
        // Carried whole as well as interpreted: `toAuth` reads the one field a
        // given auth kind needs, and an API transport needs the rest of it.
        ...authDetail === null ? {} : { providerDetail: authDetail },
        enabled: (0, d1_client_1.fromInt)(row.enabled),
        paused: (0, d1_client_1.fromInt)(row.paused),
        pausedReason: text(row.paused_reason),
        pausedAt: text(row.paused_at),
        lastSuccessAt: text(row.last_success_at),
        lastAttemptAt: text(row.last_attempt_at),
        validators: {
          ...text(row.etag) === null ? {} : { etag: String(row.etag) },
          ...text(row.last_modified) === null ? {} : { lastModified: String(row.last_modified) },
          ...text(row.payload_sha256) === null ? {} : { sha256: String(row.payload_sha256) }
        }
      };
    }
    __name(toRow, "toRow");
    function toAuth(kind, detail) {
      switch (kind) {
        case "bearer":
          return { kind: "bearer" };
        case "basic":
          return detail === null ? { kind: "none" } : { kind: "basic", username: detail };
        case "query":
          return detail === null ? { kind: "none" } : { kind: "query", parameter: detail };
        case "none":
        default:
          return { kind: "none" };
      }
    }
    __name(toAuth, "toAuth");
    function fingerprintedConfig(row) {
      return {
        transport: String(row.transport ?? ""),
        url: String(row.url ?? ""),
        format: String(row.format ?? ""),
        authKind: text(row.auth_kind),
        authDetail: text(row.auth_detail),
        credentialRef: text(row.credential_ref)
      };
    }
    __name(fingerprintedConfig, "fingerprintedConfig");
    var D1FeedSourceStore = class {
      static {
        __name(this, "D1FeedSourceStore");
      }
      db;
      constructor(db) {
        this.db = db;
      }
      /** Every source, whatever its state. For the dashboard. */
      async all() {
        const out = await this.db.prepare(`SELECT * FROM catalog_feed_source ORDER BY merchant_id, id`).all();
        return out.results.map(toRow);
      }
      /**
       * The sources a cycle may actually run: enabled AND not paused.
       *
       * Filtered in SQL rather than in the loop, so a paused source costs no
       * retrieval, no credential lookup and no quota — and so the filter cannot be
       * forgotten by a caller.
       */
      async runnable(environment = "development") {
        const out = await this.db.prepare(`SELECT * FROM catalog_feed_source
          WHERE enabled = 1 AND paused = 0
          ORDER BY merchant_id, id`).all();
        const rows = out.results.map(toRow);
        return environment === "production" ? rows.filter((row) => !isFixtureSource(row)) : rows;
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
      async fixtureSources() {
        return (await this.all()).filter(isFixtureSource);
      }
      /* ───────────────── the SourceStateStore contract ───────────────── */
      async get(sourceId) {
        const row = await this.db.prepare(`SELECT last_success_at, etag, last_modified, payload_sha256, config_fingerprint,
                transport, url, format, auth_kind, auth_detail, credential_ref
           FROM catalog_feed_source WHERE id = ?`).bind(sourceId).first();
        if (!row)
          return void 0;
        const lastSuccess = text(row.last_success_at);
        const current = (0, config_fingerprint_js_1.configFingerprint)(fingerprintedConfig(row));
        const stored = text(row.config_fingerprint);
        const reread = stored !== current;
        const validators = reread ? {} : {
          ...text(row.etag) === null ? {} : { etag: String(row.etag) },
          ...text(row.last_modified) === null ? {} : { lastModified: String(row.last_modified) },
          ...text(row.payload_sha256) === null ? {} : { sha256: String(row.payload_sha256) }
        };
        return {
          lastSuccessAt: lastSuccess === null ? null : new Date(lastSuccess),
          validators
        };
      }
      /**
       * The configuration this source would be read under right now.
       *
       * Read back from the row rather than passed in, so the fingerprint can
       * never describe a configuration different from the one in the database.
       */
      async currentFingerprint(sourceId) {
        const row = await this.db.prepare(`SELECT transport, url, format, auth_kind, auth_detail, credential_ref
           FROM catalog_feed_source WHERE id = ?`).bind(sourceId).first();
        return row ? (0, config_fingerprint_js_1.configFingerprint)(fingerprintedConfig(row)) : null;
      }
      /**
       * Persists what the cycle learned.
       *
       * COALESCE on the validators, not assignment. A 304 means "unchanged", and
       * the scheduler reports it with no new ETag — overwriting the stored one
       * with NULL would make the NEXT request unconditional, so the saving that
       * conditional requests exist for would evaporate after the first 304.
       */
      async set(sourceId, state) {
        const validators = state.validators ?? {};
        const fingerprint = await this.currentFingerprint(sourceId);
        await this.db.prepare(`UPDATE catalog_feed_source
            SET last_success_at    = COALESCE(?, last_success_at),
                etag               = COALESCE(?, etag),
                last_modified      = COALESCE(?, last_modified),
                payload_sha256     = COALESCE(?, payload_sha256),
                config_fingerprint = ?
          WHERE id = ?`).bind(state.lastSuccessAt === null ? null : state.lastSuccessAt.toISOString(), validators.etag ?? null, validators.lastModified ?? null, validators.sha256 ?? null, fingerprint, sourceId).run();
      }
      /** Every attempt, successful or not. This is what "last seen trying" means. */
      async recordAttempt(sourceId, at) {
        await this.db.prepare("UPDATE catalog_feed_source SET last_attempt_at = ? WHERE id = ?").bind(at, sourceId).run();
      }
      /* ───────────────────────── operator actions ───────────────────────── */
      /**
       * Pausing REQUIRES a reason — the schema enforces it too
       * (`CHECK (paused = 0 OR paused_reason IS NOT NULL)`). An unexplained pause
       * is the thing nobody can safely undo six weeks later.
       */
      async pause(sourceId, reason, at) {
        if (reason.trim() === "") {
          throw new TypeError("pausing a source needs a reason; an unexplained pause cannot be undone safely");
        }
        await this.db.prepare(`UPDATE catalog_feed_source SET paused = 1, paused_reason = ?, paused_at = ? WHERE id = ?`).bind(reason, at, sourceId).run();
      }
      async resume(sourceId) {
        await this.db.prepare(`UPDATE catalog_feed_source SET paused = 0, paused_reason = NULL, paused_at = NULL WHERE id = ?`).bind(sourceId).run();
      }
      async setEnabled(sourceId, enabled) {
        await this.db.prepare("UPDATE catalog_feed_source SET enabled = ? WHERE id = ?").bind((0, d1_client_1.toInt)(enabled), sourceId).run();
      }
      /** Upserts a source definition. Used by onboarding and by tests. */
      async upsert(source) {
        const statements = [
          this.db.prepare(`INSERT INTO catalog_feed_source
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
             enabled = excluded.enabled`).bind(source.id, source.merchantId, source.transport, source.url, source.format, source.schedule.everyMinutes, source.schedule.minIntervalMinutes ?? null, source.credentialRef, source.auth?.kind ?? "none", authDetailOf(source), (0, d1_client_1.toInt)(source.enabled), (0, d1_client_1.toInt)(source.paused), source.pausedReason, source.pausedAt, source.lastSuccessAt, source.lastAttemptAt, source.validators.etag ?? null, source.validators.lastModified ?? null, source.validators.sha256 ?? null)
        ];
        await this.db.batch(statements);
      }
    };
    exports.D1FeedSourceStore = D1FeedSourceStore;
    function authDetailOf(source) {
      const fromAuth = source.auth === void 0 ? null : source.auth.kind === "basic" ? source.auth.username : source.auth.kind === "query" ? source.auth.parameter : null;
      const provider = source.providerDetail ?? null;
      if (provider !== null && fromAuth !== null) {
        throw new Error(`a feed source cannot carry both providerDetail and ${source.auth?.kind} auth detail: auth_detail holds one value and they mean different things`);
      }
      return provider ?? fromAuth;
    }
    __name(authDetailOf, "authDetailOf");
    function isFixtureSource(source) {
      return source.transport === "fixture" || source.id.startsWith("fixture-") || source.merchantId.startsWith("fixture-");
    }
    __name(isFixtureSource, "isFixtureSource");
  }
});

// ../../services/catalog/dist/automation/watchdog.js
var require_watchdog = __commonJS({
  "../../services/catalog/dist/automation/watchdog.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.SHRINK_AT_LEAST = exports.SHRINK_SHARE = exports.SOURCE_FAILING_AFTER = exports.MISSED_CYCLE_AFTER_HOURS = void 0;
    exports.assess = assess;
    exports.plan = plan;
    exports.observe = observe;
    exports.recordHeartbeat = recordHeartbeat2;
    exports.runWatchdog = runWatchdog2;
    exports.boundEnvironment = boundEnvironment2;
    exports.MISSED_CYCLE_AFTER_HOURS = 14;
    exports.SOURCE_FAILING_AFTER = 3;
    exports.SHRINK_SHARE = 0.2;
    exports.SHRINK_AT_LEAST = 10;
    function assess(observation, now) {
      const conditions = [];
      if (observation.lastScheduledCycleAt === null) {
        conditions.push({
          key: "missed-cron",
          kind: "missed_cron",
          severity: "critical",
          detail: "no scheduled cycle has ever been recorded: either the runner has never been deployed with a cron, or it has never reached the database"
        });
      } else {
        const last = Date.parse(observation.lastScheduledCycleAt);
        if (Number.isNaN(last)) {
          conditions.push({
            key: "missed-cron",
            kind: "missed_cron",
            severity: "critical",
            detail: `the newest scheduled cycle has an unreadable timestamp: ${observation.lastScheduledCycleAt}`
          });
        } else {
          const hours = (now.getTime() - last) / 36e5;
          if (hours >= exports.MISSED_CYCLE_AFTER_HOURS) {
            conditions.push({
              key: "missed-cron",
              kind: "missed_cron",
              severity: "critical",
              detail: `the last scheduled cycle was ${hours.toFixed(1)} hours ago (${observation.lastScheduledCycleAt}); the schedule is twice a day, so anything past ${exports.MISSED_CYCLE_AFTER_HOURS} hours means a window was missed`
            });
          }
        }
      }
      if (observation.lastScheduledOutcome === "failed") {
        conditions.push({
          key: "cycle-failed",
          kind: "cycle_failed",
          severity: "critical",
          detail: `the most recent scheduled cycle (${observation.lastScheduledCycleAt ?? "unknown time"}) finished with outcome "failed"`
        });
      }
      for (const source of observation.sources) {
        if (source.consecutiveFailures < exports.SOURCE_FAILING_AFTER)
          continue;
        conditions.push({
          key: `source-failing:${source.id}`,
          kind: "source_failing",
          severity: source.consecutiveFailures >= exports.SOURCE_FAILING_AFTER * 2 ? "critical" : "warning",
          detail: `${source.id} has failed ${source.consecutiveFailures} times in a row` + (source.lastFailureReason === null ? "" : `: ${source.lastFailureReason}`)
        });
      }
      const seen = observation.lastImport;
      if (seen && seen.offersActiveBefore > 0) {
        const share = seen.offersRemoved / seen.offersActiveBefore;
        if (seen.offersRemoved >= exports.SHRINK_AT_LEAST && share >= exports.SHRINK_SHARE) {
          const percent = (share * 100).toFixed(1);
          conditions.push({
            key: "catalogue-shrank",
            kind: "catalogue_shrank",
            /*
             * A WARNING, NOT CRITICAL, and the distinction is honest rather than
             * cautious. Nothing is broken that anyone here can fix: the provider
             * sent fewer rows and the pipeline did exactly as it was told. What
             * this says is "a human should look at why", which is what a warning
             * is for. Half the catalogue going is a different matter.
             */
            severity: share >= 0.5 ? "critical" : "warning",
            detail: `the import at ${seen.at} removed ${seen.offersRemoved} of ${seen.offersActiveBefore} active offers (${percent}%), which every other signal reports as a successful cycle \u2014 ordinary churn here is under 3%`
          });
        }
      }
      return conditions;
    }
    __name(assess, "assess");
    function plan(conditions, stored) {
      const open = new Set(stored.filter((alert) => alert.resolvedAt === null).map((alert) => alert.key));
      const current = new Set(conditions.map((condition) => condition.key));
      const raise = [];
      const refresh = [];
      for (const condition of conditions) {
        if (open.has(condition.key))
          refresh.push(condition);
        else
          raise.push(condition);
      }
      const resolve = [...open].filter((key) => !current.has(key));
      return { raise, refresh, resolve };
    }
    __name(plan, "plan");
    async function observe(db) {
      const cycle = await db.prepare(`SELECT started_at, outcome FROM catalog_sync_cycle
        WHERE trigger = 'scheduled' ORDER BY started_at DESC LIMIT 1`).first();
      const sources = await db.prepare(`SELECT id, consecutive_failures, last_failure_reason
         FROM catalog_feed_source WHERE enabled = 1 AND paused = 0`).all();
      const imported = await db.prepare(`SELECT started_at, offers_removed, offers_added, offers_updated, offers_unchanged
         FROM catalog_import_run
        WHERE status = 'applied'
          AND (offers_added + offers_removed + offers_updated + offers_unchanged) > 0
        ORDER BY started_at DESC LIMIT 1`).first();
      const removed = Number(imported?.offers_removed ?? 0);
      const before = removed + Number(imported?.offers_updated ?? 0) + Number(imported?.offers_unchanged ?? 0);
      return {
        lastScheduledCycleAt: cycle?.started_at ?? null,
        lastScheduledOutcome: cycle?.outcome ?? null,
        lastImport: imported === null ? null : { at: imported.started_at, offersRemoved: removed, offersActiveBefore: before },
        sources: sources.results.map((row) => ({
          id: row.id,
          consecutiveFailures: Number(row.consecutive_failures ?? 0),
          lastFailureReason: row.last_failure_reason
        }))
      };
    }
    __name(observe, "observe");
    async function recordHeartbeat2(db, now, open, outcome) {
      await db.prepare(`INSERT INTO catalog_watchdog_run (id, last_checked_at, conditions_open, outcome)
       VALUES (1, ?, ?, ?)
       ON CONFLICT (id) DO UPDATE SET
         last_checked_at = excluded.last_checked_at,
         conditions_open = excluded.conditions_open,
         outcome = excluded.outcome`).bind(now.toISOString(), open, outcome).run();
    }
    __name(recordHeartbeat2, "recordHeartbeat");
    async function runWatchdog2(db, now) {
      const stamp = now.toISOString();
      const observation = await observe(db);
      const conditions = assess(observation, now);
      const stored = await db.prepare("SELECT key, resolved_at, seen_count FROM catalog_alert").all();
      const decided = plan(conditions, stored.results.map((row) => ({
        key: row.key,
        resolvedAt: row.resolved_at,
        seenCount: Number(row.seen_count ?? 0)
      })));
      for (const condition of decided.raise) {
        await db.prepare(`INSERT INTO catalog_alert
           (key, kind, severity, first_seen_at, last_seen_at, seen_count, resolved_at, detail, notified_at)
         VALUES (?,?,?,?,?,1,NULL,?,NULL)
         ON CONFLICT (key) DO UPDATE SET
           kind = excluded.kind,
           severity = excluded.severity,
           first_seen_at = excluded.first_seen_at,
           last_seen_at = excluded.last_seen_at,
           seen_count = 1,
           resolved_at = NULL,
           detail = excluded.detail,
           notified_at = NULL`).bind(condition.key, condition.kind, condition.severity, stamp, stamp, condition.detail).run();
      }
      for (const condition of decided.refresh) {
        await db.prepare(`UPDATE catalog_alert
            SET last_seen_at = ?, seen_count = seen_count + 1, severity = ?, detail = ?
          WHERE key = ?`).bind(stamp, condition.severity, condition.detail, condition.key).run();
      }
      for (const key of decided.resolve) {
        await db.prepare("UPDATE catalog_alert SET resolved_at = ?, last_seen_at = ? WHERE key = ?").bind(stamp, stamp, key).run();
      }
      const openRow = await db.prepare("SELECT COUNT(*) AS n FROM catalog_alert WHERE resolved_at IS NULL").first();
      const open = Number(openRow?.n ?? 0);
      await recordHeartbeat2(db, now, open, "checked");
      return {
        raised: decided.raise,
        refreshed: decided.refresh.length,
        resolved: decided.resolve,
        open
      };
    }
    __name(runWatchdog2, "runWatchdog");
    async function boundEnvironment2(db) {
      const row = await db.prepare("SELECT environment FROM catalog_automation_config WHERE id = 1").first();
      return row?.environment ?? null;
    }
    __name(boundEnvironment2, "boundEnvironment");
  }
});

// ../../services/catalog/dist/automation/quota.js
var require_quota = __commonJS({
  "../../services/catalog/dist/automation/quota.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.CycleMeter = exports.FREE_TIER = void 0;
    exports.utcDay = utcDay;
    exports.assessBudget = assessBudget;
    exports.meteredD1 = meteredD1;
    exports.FREE_TIER = {
      dailyWrites: 1e5,
      // A tenth. Ten full cycles a day is far more than the two the schedule
      // calls for, so this bites only when one cycle is unexpectedly expensive —
      // which is exactly when it should.
      maxCycleFraction: 0.1,
      // 5,000: enough for a publication of several thousand products plus the
      // pointer move, measured at roughly 5 writes per newly published product.
      reserve: 5e3
    };
    function utcDay(at) {
      return at.toISOString().slice(0, 10);
    }
    __name(utcDay, "utcDay");
    function assessBudget(usage, limits = exports.FREE_TIER) {
      const spent = Math.max(usage.estimatedWrites, usage.authoritativeWrites ?? 0);
      const remaining = Math.max(0, limits.dailyWrites - spent);
      if (remaining <= 0) {
        return {
          allowed: false,
          reason: "daily_exhausted",
          remaining: 0,
          detail: `${spent} of ${limits.dailyWrites} rows written today; the allowance resets at UTC midnight`
        };
      }
      if (remaining <= limits.reserve) {
        return {
          allowed: false,
          reason: "reserve_only",
          remaining,
          detail: `${remaining} rows remain, at or below the ${limits.reserve} reserved for publication and operator action. Starting an import now could leave a generation staged with no allowance to publish it`
        };
      }
      return {
        allowed: true,
        remaining,
        cycleCap: Math.min(remaining - limits.reserve, Math.floor(limits.dailyWrites * limits.maxCycleFraction))
      };
    }
    __name(assessBudget, "assessBudget");
    var CycleMeter = class {
      static {
        __name(this, "CycleMeter");
      }
      cap;
      written = 0;
      read = 0;
      requests = 0;
      constructor(cap) {
        this.cap = cap;
      }
      /*
       * `rows_written` is D1's own figure and includes index entries. When it is
       * absent — an older runtime, or a transport that does not report it — the
       * fallback is `changes`, which counts table rows only and is therefore a
       * FLOOR rather than the true cost.
       *
       * The fallback matters more than it looks. Reading a missing field as zero
       * would make a busy cycle appear free, and a budget that silently believes
       * it has spent nothing is no budget at all. An undercount refuses too late;
       * a zero never refuses.
       */
      record(meta) {
        this.requests += 1;
        const written = meta?.rows_written ?? meta?.changes ?? 0;
        this.written += Number(written);
        this.read += Number(meta?.rows_read ?? 0);
      }
      get rowsWritten() {
        return this.written;
      }
      get rowsRead() {
        return this.read;
      }
      get statements() {
        return this.requests;
      }
      /** True once the cap is reached. Checked BETWEEN sources, never mid-import. */
      get exhausted() {
        return this.written >= this.cap;
      }
      get remaining() {
        return Math.max(0, this.cap - this.written);
      }
    };
    exports.CycleMeter = CycleMeter;
    function meteredD1(db, meter) {
      const wrapStatement = /* @__PURE__ */ __name((statement) => new Proxy(statement, {
        get(target, property, receiver) {
          if (property === "bind") {
            return (...values) => wrapStatement(target.bind(...values));
          }
          if (property === "all") {
            return async () => {
              const out = await target.all();
              meter.record(out.meta);
              return out;
            };
          }
          if (property === "run") {
            return async () => {
              const out = await target.run();
              meter.record(out.meta);
              return out;
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        }
      }), "wrapStatement");
      return new Proxy(db, {
        get(target, property, receiver) {
          if (property === "prepare") {
            return (sql) => wrapStatement(target.prepare(sql));
          }
          if (property === "batch") {
            return async (statements) => {
              const out = await target.batch(statements);
              for (const result of out)
                meter.record(result?.meta);
              return out;
            };
          }
          const value = Reflect.get(target, property, receiver);
          return typeof value === "function" ? value.bind(target) : value;
        }
      });
    }
    __name(meteredD1, "meteredD1");
  }
});

// ../../services/catalog/dist/retrieval/cj-relationship.js
var require_cj_relationship = __commonJS({
  "../../services/catalog/dist/retrieval/cj-relationship.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.CJ_ADVERTISER_LOOKUP_URL = void 0;
    exports.verifyAdvertiserRelationship = verifyAdvertiserRelationship;
    exports.CJ_ADVERTISER_LOOKUP_URL = "https://advertiser-lookup.api.cj.com/v2/advertiser-lookup";
    async function verifyAdvertiserRelationship(options) {
      const now = options.now ?? (() => /* @__PURE__ */ new Date());
      const checkedAt = now().toISOString();
      const doFetch = options.fetchImpl ?? fetch;
      if (options.token.trim() === "") {
        return {
          ok: false,
          reason: "no personal access token was provided",
          advertiser: null,
          checkedAt
        };
      }
      const url = new URL(exports.CJ_ADVERTISER_LOOKUP_URL);
      url.searchParams.set("requestor-cid", options.requestorCid);
      url.searchParams.set("advertiser-ids", options.advertiserId);
      let response;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 3e4);
      try {
        response = await doFetch(url.toString(), {
          headers: { authorization: `Bearer ${options.token}`, accept: "application/xml" },
          signal: controller.signal,
          // `manual`, not `error`: Workers does not implement `error` and throws
          // before sending. A redirect is still refused below rather than
          // followed — this request carries a bearer token.
          redirect: "manual"
        });
      } catch (error) {
        return {
          ok: false,
          reason: `the lookup failed: ${error instanceof Error ? error.message : String(error)}`,
          advertiser: null,
          checkedAt
        };
      } finally {
        clearTimeout(timer);
      }
      if (response.status >= 300 && response.status < 400) {
        return {
          ok: false,
          reason: `CJ redirected the advertiser lookup (${response.status}); a token is never followed elsewhere`,
          advertiser: null,
          checkedAt
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          reason: `CJ answered ${response.status} to the advertiser lookup`,
          advertiser: null,
          checkedAt
        };
      }
      const advertiser = firstAdvertiser(await response.text(), options.advertiserId);
      if (advertiser === null) {
        return {
          ok: false,
          reason: `advertiser ${options.advertiserId} was not in the lookup response`,
          advertiser: null,
          checkedAt
        };
      }
      if (advertiser.relationshipStatus !== "joined") {
        return {
          ok: false,
          reason: `relationship-status is "${advertiser.relationshipStatus ?? "absent"}", not "joined"`,
          advertiser,
          checkedAt
        };
      }
      if (advertiser.accountStatus !== "active") {
        return {
          ok: false,
          reason: `account-status is "${advertiser.accountStatus ?? "absent"}", not "active"`,
          advertiser,
          checkedAt
        };
      }
      return {
        ok: true,
        advertiser,
        checkedAt,
        evidence: `CJ Advertiser Lookup ${checkedAt}: advertiser ${advertiser.advertiserId} (${advertiser.advertiserName ?? "unnamed"}) relationship-status=joined account-status=active`
      };
    }
    __name(verifyAdvertiserRelationship, "verifyAdvertiserRelationship");
    function firstAdvertiser(xml, wanted) {
      for (const block of xml.split(/<advertiser>/i).slice(1)) {
        const advertiserId = tag(block, "advertiser-id");
        if (advertiserId === null)
          continue;
        if (advertiserId !== wanted)
          continue;
        return {
          advertiserId,
          advertiserName: tag(block, "advertiser-name"),
          relationshipStatus: lower(tag(block, "relationship-status")),
          accountStatus: lower(tag(block, "account-status")),
          programUrl: tag(block, "program-url")
        };
      }
      return null;
    }
    __name(firstAdvertiser, "firstAdvertiser");
    function tag(block, name) {
      const match = new RegExp(`<${name}>([^<]*)</${name}>`, "i").exec(block);
      return match === null ? null : match[1].trim();
    }
    __name(tag, "tag");
    function lower(value) {
      return value === null ? null : value.toLowerCase();
    }
    __name(lower, "lower");
  }
});

// ../../services/catalog/dist/retrieval/cj-commission.js
var require_cj_commission = __commonJS({
  "../../services/catalog/dist/retrieval/cj-commission.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.commissionQuery = commissionQuery;
    exports.fetchCommissionReport = fetchCommissionReport;
    exports.describeCommissionReport = describeCommissionReport;
    var cj_feed_1 = require_cj_feed();
    var DATE = /^\d{4}-\d{2}-\d{2}$/;
    function commissionQuery(publisherCid, from, to) {
      return `{
  publisherCommissions(forPublishers: ["${publisherCid}"], sincePostingDate: "${from}T00:00:00Z", beforePostingDate: "${to}T23:59:59Z") {
    count
    payloadComplete
    records {
      saleAmountPubCurrency
      pubCommissionAmountPubCurrency
      pubCommissionCurrency
      actionStatus
    }
  }
}`;
    }
    __name(commissionQuery, "commissionQuery");
    function parseAmount(value) {
      if (typeof value === "number")
        return Number.isFinite(value) ? value : null;
      if (typeof value !== "string" || value.trim() === "")
        return null;
      const parsed = Number(value);
      return Number.isFinite(parsed) ? parsed : null;
    }
    __name(parseAmount, "parseAmount");
    async function fetchCommissionReport(query) {
      const now = query.now ?? (() => /* @__PURE__ */ new Date());
      const checkedAt = now().toISOString();
      const doFetch = query.fetchImpl ?? fetch;
      const bounds = { from: query.from, to: query.to, checkedAt };
      if (query.token.trim() === "") {
        return {
          state: "unknown",
          /*
           * The state this account is in today, and the reason it is spelled out
           * rather than reported as zero: there is no evidence either way.
           */
          reason: "no CJ reporting credential is configured, so no commission data has been requested \u2014 this is not evidence of zero earnings",
          ...bounds
        };
      }
      if (!DATE.test(query.from) || !DATE.test(query.to)) {
        return {
          state: "unknown",
          reason: `the reporting window is not two YYYY-MM-DD dates: ${query.from}..${query.to}`,
          ...bounds
        };
      }
      if (query.from > query.to) {
        return {
          state: "unknown",
          reason: `the reporting window ends before it starts: ${query.from}..${query.to}`,
          ...bounds
        };
      }
      let response;
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), query.timeoutMs ?? 3e4);
      try {
        response = await doFetch(cj_feed_1.CJ_QUERY_URL, {
          method: "POST",
          headers: {
            authorization: `Bearer ${query.token}`,
            "content-type": "application/json",
            "user-agent": cj_feed_1.USER_AGENT
          },
          body: JSON.stringify({ query: commissionQuery(query.publisherCid, query.from, query.to) }),
          signal: controller.signal
        });
      } catch (error) {
        return {
          state: "unknown",
          reason: `the request to CJ failed: ${error.message}`,
          ...bounds
        };
      } finally {
        clearTimeout(timer);
      }
      if (!response.ok) {
        return {
          state: "unknown",
          /*
           * The status is enough to act on and the body is not quoted: a CJ error
           * body can echo the request, and the request carries the token.
           */
          reason: `CJ answered HTTP ${response.status}`,
          ...bounds
        };
      }
      let body;
      try {
        body = await response.json();
      } catch (error) {
        return {
          state: "unknown",
          reason: `CJ's answer was not JSON: ${error.message}`,
          ...bounds
        };
      }
      const envelope = body;
      if (Array.isArray(envelope.errors) && envelope.errors.length > 0) {
        const first = envelope.errors[0];
        const message = typeof first?.message === "string" ? first.message : "no message given";
        return { state: "unknown", reason: `CJ returned an error: ${message}`, ...bounds };
      }
      const block = envelope.data?.publisherCommissions;
      if (block === void 0 || block === null) {
        return {
          state: "unknown",
          reason: "CJ's answer contained no publisherCommissions block",
          ...bounds
        };
      }
      if (block.payloadComplete === false) {
        return {
          state: "unknown",
          reason: "CJ reported the payload as incomplete, so these records are not a total",
          ...bounds
        };
      }
      const records = block.records;
      if (!Array.isArray(records)) {
        return {
          state: "unknown",
          reason: "CJ's answer carried no records array",
          ...bounds
        };
      }
      let saleTotal = 0;
      let commissionTotal = 0;
      const currencies = /* @__PURE__ */ new Set();
      for (const entry of records) {
        const sale = parseAmount(entry.saleAmountPubCurrency);
        const commission = parseAmount(entry.pubCommissionAmountPubCurrency);
        const currency2 = entry.pubCommissionCurrency;
        if (sale === null || commission === null) {
          return {
            state: "unknown",
            reason: "a commission record carried an amount that is not a number",
            ...bounds
          };
        }
        if (typeof currency2 !== "string" || currency2.trim() === "") {
          return {
            state: "unknown",
            reason: "a commission record carried no currency",
            ...bounds
          };
        }
        saleTotal += sale;
        commissionTotal += commission;
        currencies.add(currency2.trim().toUpperCase());
      }
      if (currencies.size > 1) {
        return {
          state: "unknown",
          reason: `the window mixes currencies (${[...currencies].sort().join(", ")}), which cannot be summed`,
          ...bounds
        };
      }
      const currency = currencies.size === 1 ? [...currencies][0] : "USD";
      return {
        state: "known",
        totals: {
          commissionCount: records.length,
          saleAmount: { amount: saleTotal, currency },
          commissionAmount: { amount: commissionTotal, currency }
        },
        ...bounds
      };
    }
    __name(fetchCommissionReport, "fetchCommissionReport");
    function describeCommissionReport(report) {
      if (report.state === "unknown") {
        return `${report.from}..${report.to}: NOT KNOWN \u2014 ${report.reason}`;
      }
      const { commissionCount, saleAmount, commissionAmount } = report.totals;
      if (commissionCount === 0) {
        return `${report.from}..${report.to}: no commissions recorded (CJ asked and answered \u2014 a measured zero, not missing data)`;
      }
      return `${report.from}..${report.to}: ${commissionCount} commission(s), sales ${saleAmount.amount.toFixed(2)} ${saleAmount.currency}, commission ${commissionAmount.amount.toFixed(2)} ${commissionAmount.currency}`;
    }
    __name(describeCommissionReport, "describeCommissionReport");
  }
});

// ../../services/catalog/dist/index.js
var require_dist = __commonJS({
  "../../services/catalog/dist/index.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.UnsafeFeedUrlError = exports.redactUrl = exports.isPublicAddress = exports.assertFetchableUrl = exports.importFeedArchive = exports.priceChangeKind = exports.reconcile = exports.PostgresOfferWriter = exports.PostgresOfferStore = exports.CatalogMigrationRunner = exports.withTransaction = exports.InMemoryOfferStore = exports.PG_UNIQUE_VIOLATION = exports.PG_IN_FAILED_TRANSACTION = exports.PG_CHECK_VIOLATION = exports.safeFailureReason = exports.driverErrorOf = exports.toStoredOffer = exports.DuplicateApplyError = exports.MAX_ENTRY_BYTES = exports.MAX_COMPRESSION_RATIO = exports.MAX_ARCHIVE_BYTES = exports.ArchiveError = exports.isSafeEntryName = exports.readZipMembers = exports.readDelimitedPayload = exports.isValidGtin = exports.isHttpsUrl = exports.buildCatalog = exports.MAX_FEED_AGE_MS = exports.MAX_EXPORT_SPREAD_MS = exports.MAX_CLOCK_SKEW_MS = exports.isReleasable = exports.feedExportWindow = exports.feedExportedAt = exports.describeFreshness = exports.assessFeedWindow = exports.assessFeedFreshness = exports.SHOPPING_FEED_NO_FEE_COLUMN = exports.parseShoppingFeed = exports.verifiedShipping = exports.missingShipping = exports.itemPrice = exports.deliveredPriceRankingEligibility = exports.deliveredCost = exports.parseFeedMoney = exports.parseBareAmount = exports.minorUnitExponent = exports.minMoney = exports.addMoney = void 0;
    exports.storedAsOffer = exports.rankOffers = exports.matchOffers = exports.slugifyCategory = exports.normaliseSpecification = exports.classifyFromProductType = exports.toGtin14 = exports.secondaryBrandMpnKey = exports.productIdentity = exports.normaliseMpn = exports.normaliseBrand = exports.productSlug = exports.buildProducts = exports.ELIGIBLE = exports.validateGeneration = exports.PointerMovedError = exports.GenerationRejectedError = exports.DEFAULT_PUBLICATION_LIMITS = exports.ConcurrentPublicationError = exports.GenerationPublisher = exports.rowsPerStatement = exports.exactInteger = exports.chunkForBinding = exports.MAX_BOUND_PARAMS = exports.D1OfferStore = exports.isFixtureTransport = exports.validateSources = exports.summarise = exports.runSync = exports.sourceFeedKey = exports.runCycle = exports.lastSuccessFor = exports.isAlreadyRunning = exports.InMemorySourceState = exports.retrieveFeed = exports.parseRetryAfter = exports.backoffMs = exports.validateFeedSource = exports.UnsupportedTransportError = exports.isImplemented = exports.isDue = exports.envCredentialResolver = exports.cleanSecret = exports.readWithLimit = exports.isZip = exports.isGzip = exports.gunzipWithLimit = exports.expandIfCompressed = exports.FeedTooLargeError = exports.DEFAULT_LIMITS = void 0;
    exports.fetchCommissionReport = exports.describeCommissionReport = exports.commissionQuery = exports.verifyAdvertiserRelationship = exports.CJ_ADVERTISER_LOOKUP_URL = exports.retrieveCjFeed = exports.renderShoppingFeed = exports.parseCjFeedConfig = exports.feedSummaryQuery = exports.catalogQuery = exports.CjConfigError = exports.CJ_QUERY_URL = exports.utcDay = exports.meteredD1 = exports.assessBudget = exports.FREE_TIER = exports.CycleMeter = exports.boundEnvironment = exports.SOURCE_FAILING_AFTER = exports.SHRINK_SHARE = exports.SHRINK_AT_LEAST = exports.MISSED_CYCLE_AFTER_HOURS = exports.runWatchdog = exports.recordHeartbeat = exports.plan = exports.observe = exports.assess = exports.PROCESSOR_VERSION = exports.configFingerprint = exports.isFixtureSource = exports.D1FeedSourceStore = exports.runSyncCycle = exports.recentCycles = exports.QuotaD1 = exports.PublicCatalogue = exports.catalogueFingerprint = exports.productIdOf = exports.CatalogD1 = exports.publishCatalogue = exports.PUBLICATION_RULES_VERSION = void 0;
    var money_1 = require_money();
    Object.defineProperty(exports, "addMoney", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return money_1.addMoney;
    }, "get") });
    Object.defineProperty(exports, "minMoney", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return money_1.minMoney;
    }, "get") });
    Object.defineProperty(exports, "minorUnitExponent", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return money_1.minorUnitExponent;
    }, "get") });
    Object.defineProperty(exports, "parseBareAmount", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return money_1.parseBareAmount;
    }, "get") });
    Object.defineProperty(exports, "parseFeedMoney", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return money_1.parseFeedMoney;
    }, "get") });
    var offer_1 = require_offer();
    Object.defineProperty(exports, "deliveredCost", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.deliveredCost;
    }, "get") });
    Object.defineProperty(exports, "deliveredPriceRankingEligibility", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.deliveredPriceRankingEligibility;
    }, "get") });
    Object.defineProperty(exports, "itemPrice", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.itemPrice;
    }, "get") });
    Object.defineProperty(exports, "missingShipping", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.missingShipping;
    }, "get") });
    Object.defineProperty(exports, "verifiedShipping", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.verifiedShipping;
    }, "get") });
    var cj_shopping_feed_1 = require_cj_shopping_feed();
    Object.defineProperty(exports, "parseShoppingFeed", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_shopping_feed_1.parseShoppingFeed;
    }, "get") });
    Object.defineProperty(exports, "SHOPPING_FEED_NO_FEE_COLUMN", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_shopping_feed_1.SHOPPING_FEED_NO_FEE_COLUMN;
    }, "get") });
    var freshness_1 = require_freshness();
    Object.defineProperty(exports, "assessFeedFreshness", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.assessFeedFreshness;
    }, "get") });
    Object.defineProperty(exports, "assessFeedWindow", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.assessFeedWindow;
    }, "get") });
    Object.defineProperty(exports, "describeFreshness", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.describeFreshness;
    }, "get") });
    Object.defineProperty(exports, "feedExportedAt", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.feedExportedAt;
    }, "get") });
    Object.defineProperty(exports, "feedExportWindow", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.feedExportWindow;
    }, "get") });
    Object.defineProperty(exports, "isReleasable", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.isReleasable;
    }, "get") });
    Object.defineProperty(exports, "MAX_CLOCK_SKEW_MS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.MAX_CLOCK_SKEW_MS;
    }, "get") });
    Object.defineProperty(exports, "MAX_EXPORT_SPREAD_MS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.MAX_EXPORT_SPREAD_MS;
    }, "get") });
    Object.defineProperty(exports, "MAX_FEED_AGE_MS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return freshness_1.MAX_FEED_AGE_MS;
    }, "get") });
    var catalog_guard_1 = require_catalog_guard();
    Object.defineProperty(exports, "buildCatalog", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return catalog_guard_1.buildCatalog;
    }, "get") });
    Object.defineProperty(exports, "isHttpsUrl", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return catalog_guard_1.isHttpsUrl;
    }, "get") });
    Object.defineProperty(exports, "isValidGtin", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return catalog_guard_1.isValidGtin;
    }, "get") });
    var archive_1 = require_archive();
    Object.defineProperty(exports, "readDelimitedPayload", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return archive_1.readDelimitedPayload;
    }, "get") });
    Object.defineProperty(exports, "readZipMembers", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return archive_1.readZipMembers;
    }, "get") });
    Object.defineProperty(exports, "isSafeEntryName", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return archive_1.isSafeEntryName;
    }, "get") });
    Object.defineProperty(exports, "ArchiveError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return archive_1.ArchiveError;
    }, "get") });
    Object.defineProperty(exports, "MAX_ARCHIVE_BYTES", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return archive_1.MAX_ARCHIVE_BYTES;
    }, "get") });
    Object.defineProperty(exports, "MAX_COMPRESSION_RATIO", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return archive_1.MAX_COMPRESSION_RATIO;
    }, "get") });
    Object.defineProperty(exports, "MAX_ENTRY_BYTES", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return archive_1.MAX_ENTRY_BYTES;
    }, "get") });
    var offer_store_1 = require_offer_store();
    Object.defineProperty(exports, "DuplicateApplyError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_store_1.DuplicateApplyError;
    }, "get") });
    Object.defineProperty(exports, "toStoredOffer", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_store_1.toStoredOffer;
    }, "get") });
    var failure_reason_1 = require_failure_reason();
    Object.defineProperty(exports, "driverErrorOf", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.driverErrorOf;
    }, "get") });
    Object.defineProperty(exports, "safeFailureReason", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.safeFailureReason;
    }, "get") });
    Object.defineProperty(exports, "PG_CHECK_VIOLATION", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.PG_CHECK_VIOLATION;
    }, "get") });
    Object.defineProperty(exports, "PG_IN_FAILED_TRANSACTION", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.PG_IN_FAILED_TRANSACTION;
    }, "get") });
    Object.defineProperty(exports, "PG_UNIQUE_VIOLATION", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return failure_reason_1.PG_UNIQUE_VIOLATION;
    }, "get") });
    var in_memory_offer_store_1 = require_in_memory_offer_store();
    Object.defineProperty(exports, "InMemoryOfferStore", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return in_memory_offer_store_1.InMemoryOfferStore;
    }, "get") });
    var connection_1 = require_connection();
    Object.defineProperty(exports, "withTransaction", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return connection_1.withTransaction;
    }, "get") });
    var migration_runner_1 = require_migration_runner();
    Object.defineProperty(exports, "CatalogMigrationRunner", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return migration_runner_1.CatalogMigrationRunner;
    }, "get") });
    var postgres_offer_store_1 = require_postgres_offer_store();
    Object.defineProperty(exports, "PostgresOfferStore", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return postgres_offer_store_1.PostgresOfferStore;
    }, "get") });
    Object.defineProperty(exports, "PostgresOfferWriter", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return postgres_offer_store_1.PostgresOfferWriter;
    }, "get") });
    var reconcile_1 = require_reconcile();
    Object.defineProperty(exports, "reconcile", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return reconcile_1.reconcile;
    }, "get") });
    Object.defineProperty(exports, "priceChangeKind", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return reconcile_1.priceChangeKind;
    }, "get") });
    var import_feed_1 = require_import_feed();
    Object.defineProperty(exports, "importFeedArchive", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return import_feed_1.importFeedArchive;
    }, "get") });
    var url_guard_1 = require_url_guard();
    Object.defineProperty(exports, "assertFetchableUrl", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return url_guard_1.assertFetchableUrl;
    }, "get") });
    Object.defineProperty(exports, "isPublicAddress", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return url_guard_1.isPublicAddress;
    }, "get") });
    Object.defineProperty(exports, "redactUrl", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return url_guard_1.redactUrl;
    }, "get") });
    Object.defineProperty(exports, "UnsafeFeedUrlError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return url_guard_1.UnsafeFeedUrlError;
    }, "get") });
    var limits_1 = require_limits();
    Object.defineProperty(exports, "DEFAULT_LIMITS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return limits_1.DEFAULT_LIMITS;
    }, "get") });
    Object.defineProperty(exports, "FeedTooLargeError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return limits_1.FeedTooLargeError;
    }, "get") });
    Object.defineProperty(exports, "expandIfCompressed", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return limits_1.expandIfCompressed;
    }, "get") });
    Object.defineProperty(exports, "gunzipWithLimit", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return limits_1.gunzipWithLimit;
    }, "get") });
    Object.defineProperty(exports, "isGzip", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return limits_1.isGzip;
    }, "get") });
    Object.defineProperty(exports, "isZip", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return limits_1.isZip;
    }, "get") });
    Object.defineProperty(exports, "readWithLimit", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return limits_1.readWithLimit;
    }, "get") });
    var feed_source_1 = require_feed_source();
    Object.defineProperty(exports, "cleanSecret", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_1.cleanSecret;
    }, "get") });
    Object.defineProperty(exports, "envCredentialResolver", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_1.envCredentialResolver;
    }, "get") });
    Object.defineProperty(exports, "isDue", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_1.isDue;
    }, "get") });
    Object.defineProperty(exports, "isImplemented", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_1.isImplemented;
    }, "get") });
    Object.defineProperty(exports, "UnsupportedTransportError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_1.UnsupportedTransportError;
    }, "get") });
    Object.defineProperty(exports, "validateFeedSource", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_1.validateFeedSource;
    }, "get") });
    var retrieve_1 = require_retrieve();
    Object.defineProperty(exports, "backoffMs", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return retrieve_1.backoffMs;
    }, "get") });
    Object.defineProperty(exports, "parseRetryAfter", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return retrieve_1.parseRetryAfter;
    }, "get") });
    Object.defineProperty(exports, "retrieveFeed", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return retrieve_1.retrieveFeed;
    }, "get") });
    var scheduler_1 = require_scheduler();
    Object.defineProperty(exports, "InMemorySourceState", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return scheduler_1.InMemorySourceState;
    }, "get") });
    Object.defineProperty(exports, "isAlreadyRunning", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return scheduler_1.isAlreadyRunning;
    }, "get") });
    Object.defineProperty(exports, "lastSuccessFor", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return scheduler_1.lastSuccessFor;
    }, "get") });
    Object.defineProperty(exports, "runCycle", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return scheduler_1.runCycle;
    }, "get") });
    Object.defineProperty(exports, "sourceFeedKey", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return scheduler_1.sourceFeedKey;
    }, "get") });
    var sync_command_1 = require_sync_command();
    Object.defineProperty(exports, "runSync", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_command_1.runSync;
    }, "get") });
    Object.defineProperty(exports, "summarise", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_command_1.summarise;
    }, "get") });
    Object.defineProperty(exports, "validateSources", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_command_1.validateSources;
    }, "get") });
    var feed_source_2 = require_feed_source();
    Object.defineProperty(exports, "isFixtureTransport", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_2.isFixtureTransport;
    }, "get") });
    var d1_offer_store_1 = require_d1_offer_store();
    Object.defineProperty(exports, "D1OfferStore", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_offer_store_1.D1OfferStore;
    }, "get") });
    var d1_client_1 = require_d1_client();
    Object.defineProperty(exports, "MAX_BOUND_PARAMS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_client_1.MAX_BOUND_PARAMS;
    }, "get") });
    Object.defineProperty(exports, "chunkForBinding", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_client_1.chunkForBinding;
    }, "get") });
    Object.defineProperty(exports, "exactInteger", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_client_1.exactInteger;
    }, "get") });
    Object.defineProperty(exports, "rowsPerStatement", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_client_1.rowsPerStatement;
    }, "get") });
    var publisher_1 = require_publisher();
    Object.defineProperty(exports, "GenerationPublisher", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return publisher_1.GenerationPublisher;
    }, "get") });
    var generation_1 = require_generation();
    Object.defineProperty(exports, "ConcurrentPublicationError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.ConcurrentPublicationError;
    }, "get") });
    Object.defineProperty(exports, "DEFAULT_PUBLICATION_LIMITS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.DEFAULT_PUBLICATION_LIMITS;
    }, "get") });
    Object.defineProperty(exports, "GenerationRejectedError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.GenerationRejectedError;
    }, "get") });
    Object.defineProperty(exports, "PointerMovedError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.PointerMovedError;
    }, "get") });
    Object.defineProperty(exports, "validateGeneration", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.validateGeneration;
    }, "get") });
    var build_1 = require_build();
    Object.defineProperty(exports, "ELIGIBLE", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return build_1.ELIGIBLE;
    }, "get") });
    Object.defineProperty(exports, "buildProducts", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return build_1.buildProducts;
    }, "get") });
    Object.defineProperty(exports, "productSlug", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return build_1.productSlug;
    }, "get") });
    var identity_1 = require_identity();
    Object.defineProperty(exports, "normaliseBrand", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.normaliseBrand;
    }, "get") });
    Object.defineProperty(exports, "normaliseMpn", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.normaliseMpn;
    }, "get") });
    Object.defineProperty(exports, "productIdentity", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.productIdentity;
    }, "get") });
    Object.defineProperty(exports, "secondaryBrandMpnKey", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.secondaryBrandMpnKey;
    }, "get") });
    Object.defineProperty(exports, "toGtin14", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.toGtin14;
    }, "get") });
    var classify_1 = require_classify();
    Object.defineProperty(exports, "classifyFromProductType", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return classify_1.classifyFromProductType;
    }, "get") });
    Object.defineProperty(exports, "normaliseSpecification", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return classify_1.normaliseSpecification;
    }, "get") });
    Object.defineProperty(exports, "slugifyCategory", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return classify_1.slugifyCategory;
    }, "get") });
    var match_1 = require_match();
    Object.defineProperty(exports, "matchOffers", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return match_1.matchOffers;
    }, "get") });
    var ranking_1 = require_ranking();
    Object.defineProperty(exports, "rankOffers", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return ranking_1.rankOffers;
    }, "get") });
    Object.defineProperty(exports, "storedAsOffer", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return ranking_1.storedAsOffer;
    }, "get") });
    var publish_catalogue_1 = require_publish_catalogue();
    Object.defineProperty(exports, "PUBLICATION_RULES_VERSION", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return publish_catalogue_1.PUBLICATION_RULES_VERSION;
    }, "get") });
    Object.defineProperty(exports, "publishCatalogue", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return publish_catalogue_1.publishCatalogue;
    }, "get") });
    var catalog_store_1 = require_catalog_store();
    Object.defineProperty(exports, "CatalogD1", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return catalog_store_1.CatalogD1;
    }, "get") });
    Object.defineProperty(exports, "productIdOf", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return catalog_store_1.productIdOf;
    }, "get") });
    var fingerprint_1 = require_fingerprint();
    Object.defineProperty(exports, "catalogueFingerprint", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return fingerprint_1.catalogueFingerprint;
    }, "get") });
    var read_1 = require_read();
    Object.defineProperty(exports, "PublicCatalogue", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return read_1.PublicCatalogue;
    }, "get") });
    var sync_cycle_1 = require_sync_cycle();
    Object.defineProperty(exports, "QuotaD1", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_cycle_1.QuotaD1;
    }, "get") });
    Object.defineProperty(exports, "recentCycles", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_cycle_1.recentCycles;
    }, "get") });
    Object.defineProperty(exports, "runSyncCycle", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_cycle_1.runSyncCycle;
    }, "get") });
    var feed_source_store_1 = require_feed_source_store();
    Object.defineProperty(exports, "D1FeedSourceStore", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_store_1.D1FeedSourceStore;
    }, "get") });
    Object.defineProperty(exports, "isFixtureSource", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_store_1.isFixtureSource;
    }, "get") });
    var config_fingerprint_1 = require_config_fingerprint();
    Object.defineProperty(exports, "configFingerprint", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return config_fingerprint_1.configFingerprint;
    }, "get") });
    Object.defineProperty(exports, "PROCESSOR_VERSION", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return config_fingerprint_1.PROCESSOR_VERSION;
    }, "get") });
    var watchdog_1 = require_watchdog();
    Object.defineProperty(exports, "assess", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.assess;
    }, "get") });
    Object.defineProperty(exports, "observe", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.observe;
    }, "get") });
    Object.defineProperty(exports, "plan", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.plan;
    }, "get") });
    Object.defineProperty(exports, "recordHeartbeat", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.recordHeartbeat;
    }, "get") });
    Object.defineProperty(exports, "runWatchdog", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.runWatchdog;
    }, "get") });
    Object.defineProperty(exports, "MISSED_CYCLE_AFTER_HOURS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.MISSED_CYCLE_AFTER_HOURS;
    }, "get") });
    Object.defineProperty(exports, "SHRINK_AT_LEAST", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.SHRINK_AT_LEAST;
    }, "get") });
    Object.defineProperty(exports, "SHRINK_SHARE", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.SHRINK_SHARE;
    }, "get") });
    Object.defineProperty(exports, "SOURCE_FAILING_AFTER", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.SOURCE_FAILING_AFTER;
    }, "get") });
    Object.defineProperty(exports, "boundEnvironment", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.boundEnvironment;
    }, "get") });
    var quota_1 = require_quota();
    Object.defineProperty(exports, "CycleMeter", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.CycleMeter;
    }, "get") });
    Object.defineProperty(exports, "FREE_TIER", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.FREE_TIER;
    }, "get") });
    Object.defineProperty(exports, "assessBudget", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.assessBudget;
    }, "get") });
    Object.defineProperty(exports, "meteredD1", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.meteredD1;
    }, "get") });
    Object.defineProperty(exports, "utcDay", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.utcDay;
    }, "get") });
    var cj_feed_1 = require_cj_feed();
    Object.defineProperty(exports, "CJ_QUERY_URL", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.CJ_QUERY_URL;
    }, "get") });
    Object.defineProperty(exports, "CjConfigError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.CjConfigError;
    }, "get") });
    Object.defineProperty(exports, "catalogQuery", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.catalogQuery;
    }, "get") });
    Object.defineProperty(exports, "feedSummaryQuery", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.feedSummaryQuery;
    }, "get") });
    Object.defineProperty(exports, "parseCjFeedConfig", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.parseCjFeedConfig;
    }, "get") });
    Object.defineProperty(exports, "renderShoppingFeed", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.renderShoppingFeed;
    }, "get") });
    Object.defineProperty(exports, "retrieveCjFeed", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.retrieveCjFeed;
    }, "get") });
    var cj_relationship_1 = require_cj_relationship();
    Object.defineProperty(exports, "CJ_ADVERTISER_LOOKUP_URL", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_relationship_1.CJ_ADVERTISER_LOOKUP_URL;
    }, "get") });
    Object.defineProperty(exports, "verifyAdvertiserRelationship", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_relationship_1.verifyAdvertiserRelationship;
    }, "get") });
    var cj_commission_1 = require_cj_commission();
    Object.defineProperty(exports, "commissionQuery", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_commission_1.commissionQuery;
    }, "get") });
    Object.defineProperty(exports, "describeCommissionReport", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_commission_1.describeCommissionReport;
    }, "get") });
    Object.defineProperty(exports, "fetchCommissionReport", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_commission_1.fetchCommissionReport;
    }, "get") });
  }
});

// ../../services/catalog/dist/sync/import-feed.js
var require_import_feed = __commonJS({
  "../../services/catalog/dist/sync/import-feed.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.importFeedArchive = importFeedArchive;
    var node_crypto_1 = require_node_crypto();
    var index_1 = require_dist();
    var archive_1 = require_archive();
    var failure_reason_1 = require_failure_reason();
    var reconcile_1 = require_reconcile();
    var offer_store_1 = require_offer_store();
    async function importFeedArchive(archive, store, options) {
      const now = options.now ?? /* @__PURE__ */ new Date();
      const at = now.toISOString();
      const payload = (0, archive_1.readDelimitedPayload)(archive);
      const alreadyApplied = await store.findAppliedRun(options.merchantId, payload.sha256);
      const parse = (0, index_1.parseShoppingFeed)(payload.text);
      const window = (0, index_1.feedExportWindow)(parse.rows);
      const exportedAt = (0, index_1.feedExportedAt)(parse.rows);
      const freshness = (0, index_1.assessFeedWindow)(window, now);
      const runId = (0, node_crypto_1.randomUUID)();
      await store.beginRun({
        id: runId,
        merchantId: options.merchantId,
        sourceFeed: options.sourceFeed,
        contentSha256: payload.sha256,
        feedExportedAt: exportedAt,
        startedAt: at,
        rowsTotal: parse.rows.length,
        offersAdded: null,
        offersRemoved: null,
        offersUpdated: null,
        offersUnchanged: null,
        rowsQuarantined: null,
        skipReason: null,
        status: "started"
      });
      const readRun = /* @__PURE__ */ __name(async () => {
        const runs = await store.listRuns(options.merchantId);
        return runs.find((r) => r.id === runId);
      }, "readRun");
      const finish = /* @__PURE__ */ __name(async (status, patch = {}) => {
        await store.finishRun(runId, { status, finishedAt: (/* @__PURE__ */ new Date()).toISOString(), ...patch });
        return readRun();
      }, "finish");
      if (alreadyApplied) {
        const run = await finish("skipped_duplicate", {
          skipReason: `payload already applied in run ${alreadyApplied.id}`
        });
        return { run, applied: false, reconciliation: null, quarantined: 0, freshness: freshness.kind };
      }
      if (!(0, index_1.isReleasable)(freshness) && options.allowStale !== true) {
        const run = await finish("skipped_stale", { skipReason: `feed freshness: ${freshness.kind}` });
        return { run, applied: false, reconciliation: null, quarantined: 0, freshness: freshness.kind };
      }
      const built = (0, index_1.buildCatalog)(parse, {
        merchantId: options.merchantId,
        sourceFeed: options.sourceFeed,
        feedSnapshotAt: exportedAt ?? at,
        now
      });
      const stored = await store.listOffers(options.merchantId);
      const result = (0, reconcile_1.reconcile)(stored, built.offers);
      const quarantine = built.rejected.map((row) => ({
        importRunId: runId,
        merchantId: options.merchantId,
        rowNumber: row.rowNumber,
        merchantOfferId: row.merchantOfferId,
        reasons: row.reasons
      }));
      try {
        await store.applyRun(async (tx) => {
          const history = [];
          for (const offer of result.added) {
            const row = (0, offer_store_1.toStoredOffer)(offer, { id: runId, at }, null);
            await tx.upsertOffer(row);
            history.push({
              offerId: row.id,
              importRunId: runId,
              observedAt: at,
              listPrice: offer.listPrice,
              salePrice: offer.salePrice,
              changeKind: "initial"
            });
          }
          for (const change of result.updated) {
            const row = (0, offer_store_1.toStoredOffer)(change.incoming, { id: runId, at }, change.previous);
            await tx.upsertOffer(row);
            if (change.priceChange) {
              history.push({
                offerId: row.id,
                importRunId: runId,
                observedAt: at,
                listPrice: change.incoming.listPrice,
                salePrice: change.incoming.salePrice,
                changeKind: change.priceChange
              });
            }
          }
          for (const previous of result.unchanged) {
            await tx.upsertOffer({
              ...previous,
              lastSeenRun: runId,
              lastSeenAt: at,
              state: "active",
              inactiveSince: null
            });
          }
          if (result.removed.length > 0) {
            await tx.markInactive(result.removed.map((o) => o.id), at, runId);
          }
          await tx.appendPriceHistory(history);
          await tx.recordQuarantine(quarantine);
          await tx.finishRun(runId, {
            status: "applied",
            finishedAt: (/* @__PURE__ */ new Date()).toISOString(),
            offersAdded: result.added.length,
            offersRemoved: result.removed.length,
            offersUpdated: result.updated.length,
            offersUnchanged: result.unchanged.length,
            rowsQuarantined: quarantine.length
          });
        });
      } catch (error) {
        if (error instanceof offer_store_1.DuplicateApplyError) {
          const run = await finish("skipped_duplicate", {
            skipReason: "payload applied concurrently by another run"
          });
          return {
            run,
            applied: false,
            reconciliation: null,
            quarantined: 0,
            freshness: freshness.kind
          };
        }
        await finish("failed", { skipReason: (0, failure_reason_1.safeFailureReason)(error) });
        throw error;
      }
      return {
        run: await readRun(),
        applied: true,
        reconciliation: result,
        quarantined: quarantine.length,
        freshness: freshness.kind
      };
    }
    __name(importFeedArchive, "importFeedArchive");
  }
});

// ../../services/catalog/dist/retrieval/scheduler.js
var require_scheduler = __commonJS({
  "../../services/catalog/dist/retrieval/scheduler.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.InMemorySourceState = void 0;
    exports.isAlreadyRunning = isAlreadyRunning;
    exports.sourceFeedKey = sourceFeedKey;
    exports.lastSuccessFor = lastSuccessFor;
    exports.runCycle = runCycle;
    var import_feed_1 = require_import_feed();
    var feed_source_1 = require_feed_source();
    var retrieve_1 = require_retrieve();
    var DEFAULTS = { concurrency: 2, staleRunMinutes: 30 };
    async function isAlreadyRunning(store, source, now, staleRunMinutes) {
      const runs = await store.listRuns(source.merchantId);
      const cutoff = now.getTime() - staleRunMinutes * 6e4;
      return runs.some((run) => run.status === "started" && run.sourceFeed === sourceFeedKey(source) && Date.parse(run.startedAt) > cutoff);
    }
    __name(isAlreadyRunning, "isAlreadyRunning");
    function sourceFeedKey(source) {
      return source.id;
    }
    __name(sourceFeedKey, "sourceFeedKey");
    async function lastSuccessFor(store, source) {
      const runs = await store.listRuns(source.merchantId);
      const applied = runs.filter((r) => r.status === "applied" && r.sourceFeed === sourceFeedKey(source)).map((r) => Date.parse(r.finishedAt ?? r.startedAt)).filter((t) => Number.isFinite(t));
      if (applied.length === 0)
        return null;
      return new Date(Math.max(...applied));
    }
    __name(lastSuccessFor, "lastSuccessFor");
    async function withConcurrency(limit, tasks) {
      const results = new Array(tasks.length);
      let next = 0;
      const workers = Array.from({ length: Math.max(1, Math.min(limit, tasks.length)) }, async () => {
        for (; ; ) {
          const index = next;
          next += 1;
          if (index >= tasks.length)
            return;
          results[index] = await tasks[index]();
        }
      });
      await Promise.all(workers);
      return results;
    }
    __name(withConcurrency, "withConcurrency");
    async function runCycle(sources, store, state, options = {}) {
      const now = options.now ?? (() => /* @__PURE__ */ new Date());
      const concurrency = options.concurrency ?? DEFAULTS.concurrency;
      const staleRunMinutes = options.staleRunMinutes ?? DEFAULTS.staleRunMinutes;
      const retrieve = options.retrieve ?? retrieve_1.retrieveFeed;
      const cycleStarted = now().toISOString();
      const tasks = sources.map((source) => async () => {
        const startedAt = now().toISOString();
        const base = {
          sourceId: source.id,
          merchantId: source.merchantId,
          startedAt,
          attempts: 0
        };
        const done = /* @__PURE__ */ __name((outcome, reason, extra = {}) => ({ ...base, finishedAt: now().toISOString(), outcome, reason, ...extra }), "done");
        try {
          const known = await state.get(source.id);
          const lastSuccess = known?.lastSuccessAt ?? await lastSuccessFor(store, source);
          if (!source.enabled)
            return done("skipped", "source is disabled");
          if (!options.force && !(0, feed_source_1.isDue)(source, lastSuccess, now())) {
            return done("skipped", "not due yet");
          }
          if (await isAlreadyRunning(store, source, now(), staleRunMinutes)) {
            return done("skipped", "an import for this source is already running");
          }
          const result = await retrieve(source, {
            ...options.retrieveOptions,
            previous: known?.validators,
            now
          });
          if (result.status === "failed") {
            return done("failed", `retrieval failed: ${result.reason}`, { attempts: result.attempts });
          }
          if (result.status === "unchanged") {
            await state.set(source.id, { lastSuccessAt: lastSuccess, validators: result.validators });
            return done("unchanged", "provider reports no change", { attempts: result.attempts });
          }
          let imported;
          try {
            imported = await (0, import_feed_1.importFeedArchive)(result.body, store, {
              merchantId: source.merchantId,
              sourceFeed: sourceFeedKey(source),
              now: now()
            });
          } catch (error) {
            return done("failed", `import threw: ${error instanceof Error ? error.message : String(error)}`, {
              attempts: result.attempts
            });
          }
          await state.set(source.id, {
            lastSuccessAt: imported.applied ? now() : lastSuccess,
            validators: result.validators
          });
          if (!imported.applied) {
            return done("unchanged", imported.run.skipReason ?? `not applied (${imported.run.status})`, {
              attempts: result.attempts
            });
          }
          const r = imported.reconciliation;
          return done("imported", `applied (${imported.freshness})`, {
            attempts: result.attempts,
            counts: {
              added: r?.added.length ?? 0,
              removed: r?.removed.length ?? 0,
              updated: r?.updated.length ?? 0,
              unchanged: r?.unchanged.length ?? 0,
              quarantined: imported.quarantined
            }
          });
        } catch (error) {
          return done("failed", error instanceof Error ? error.message : String(error));
        }
      });
      const outcomes = await withConcurrency(concurrency, tasks);
      return {
        startedAt: cycleStarted,
        finishedAt: now().toISOString(),
        considered: sources.length,
        outcomes
      };
    }
    __name(runCycle, "runCycle");
    var InMemorySourceState = class {
      static {
        __name(this, "InMemorySourceState");
      }
      #byId = /* @__PURE__ */ new Map();
      async get(sourceId) {
        return this.#byId.get(sourceId);
      }
      async set(sourceId, state) {
        this.#byId.set(sourceId, state);
      }
    };
    exports.InMemorySourceState = InMemorySourceState;
  }
});

// ../../services/catalog/dist/automation/sync-cycle.js
var require_sync_cycle = __commonJS({
  "../../services/catalog/dist/automation/sync-cycle.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.QuotaD1 = void 0;
    exports.runSyncCycle = runSyncCycle;
    exports.recentCycles = recentCycles;
    var scheduler_1 = require_scheduler();
    var publisher_1 = require_publisher();
    var d1_offer_store_1 = require_d1_offer_store();
    var catalog_store_1 = require_catalog_store();
    var feed_source_store_1 = require_feed_source_store();
    var publish_catalogue_1 = require_publish_catalogue();
    var quota_1 = require_quota();
    async function runSyncCycle(db, options) {
      const at = options.now.toISOString();
      const id = `cycle-${at}-${options.trigger}`;
      const limits = options.budget ?? quota_1.FREE_TIER;
      const catalog = new catalog_store_1.CatalogD1(db);
      const quota = new QuotaD1(db);
      const finish = /* @__PURE__ */ __name(async (outcome, detail2, extra = {}, meter2) => {
        const cost = meter2 ? { rowsWritten: meter2.rowsWritten, rowsRead: meter2.rowsRead, statements: meter2.statements } : { rowsWritten: 0, rowsRead: 0, statements: 0 };
        await recordCycle(db, {
          id,
          startedAt: at,
          finishedAt: new Date(Math.max(options.now.getTime(), Date.now())).toISOString(),
          trigger: options.trigger,
          outcome,
          retrieval: extra.retrieval ?? null,
          generation: extra.publication?.outcome?.generation ?? null,
          cost,
          detail: detail2
        });
        if (meter2 && (meter2.rowsWritten > 0 || meter2.rowsRead > 0)) {
          await quota.add((0, quota_1.utcDay)(options.now), meter2.rowsWritten, meter2.rowsRead, at);
        }
        return {
          id,
          outcome,
          detail: detail2,
          budget: extra.budget ?? {
            allowed: false,
            reason: "daily_exhausted",
            remaining: 0,
            detail: ""
          },
          retrieval: extra.retrieval ?? null,
          publication: extra.publication ?? null,
          pruned: extra.pruned ?? null,
          cost
        };
      }, "finish");
      const config = await catalog.automationConfig();
      if (config.paused) {
        return finish("paused", config.pausedReason);
      }
      const claimed = await claimSyncRequests(db, at);
      const usage = await quota.usage((0, quota_1.utcDay)(options.now));
      const verdict = (0, quota_1.assessBudget)(usage, limits);
      if (!verdict.allowed) {
        return finish("budget_exhausted", verdict.detail, { budget: verdict });
      }
      const meter = new quota_1.CycleMeter(verdict.cycleCap);
      const metered = (0, quota_1.meteredD1)(db, meter);
      const sources = new feed_source_store_1.D1FeedSourceStore(metered);
      const store = new d1_offer_store_1.D1OfferStore(metered);
      let runnable;
      try {
        runnable = await sources.runnable(config.environment);
      } catch (error) {
        return finish("failed", `could not read the feed sources: ${error.message}`, {
          budget: verdict
        });
      }
      let retrieval = null;
      const withheldFixtures = config.environment === "production" ? (await sources.fixtureSources()).length : 0;
      if (runnable.length > 0) {
        retrieval = await (0, scheduler_1.runCycle)(runnable, store, sources, {
          ...options.scheduler,
          now: /* @__PURE__ */ __name(() => options.now, "now")
        });
        await recordHealth(metered, retrieval, at);
      }
      if (meter.exhausted) {
        return finish("budget_exhausted", `retrieval used the whole cycle allowance of ${verdict.cycleCap} rows; publication deferred to the next cycle`, { budget: verdict, retrieval }, meter);
      }
      if (options.importOnly === true) {
        return finish("ran", "import only; publication was not attempted", { budget: verdict, retrieval }, meter);
      }
      let publication;
      try {
        publication = await (0, publish_catalogue_1.publishCatalogue)(metered, {
          now: options.now,
          limits: options.publishLimits,
          decidedBy: `scheduler:${options.trigger}`
        });
      } catch (error) {
        return finish("failed", `publication threw: ${error.message}`, {
          budget: verdict,
          retrieval
        }, meter);
      }
      let pruned = null;
      if (publication.outcome !== null && !meter.exhausted) {
        try {
          pruned = await new publisher_1.GenerationPublisher(metered).prune({
            keep: 5,
            maxDeletes: Math.min(2e3, meter.remaining)
          });
        } catch (error) {
          pruned = null;
          console.warn(`prune failed, which is not fatal: ${error.message}`);
        }
      }
      const fixtureNote = withheldFixtures > 0 ? `${withheldFixtures} fixture source(s) were refused because this database says environment=production` : null;
      const publicationNote = publication.rejected ? `publication refused: ${publication.rejected.code}` : publication.skipped ? `publication skipped: ${publication.skipped}` : null;
      const detail = [fixtureNote, publicationNote].filter((part) => part !== null).join("; ") || null;
      await settleSyncRequests(metered, claimed, id, at, "done");
      return finish("ran", detail, { budget: verdict, retrieval, publication, pruned }, meter);
    }
    __name(runSyncCycle, "runSyncCycle");
    async function claimSyncRequests(db, at) {
      const queued = await db.prepare("SELECT id FROM catalog_sync_request WHERE status = 'queued' ORDER BY requested_at LIMIT 20").all();
      const ids = queued.results.map((row) => String(row.id));
      if (ids.length === 0)
        return [];
      await db.batch(ids.map((requestId) => db.prepare("UPDATE catalog_sync_request SET status = 'claimed', claimed_at = ? WHERE id = ? AND status = 'queued'").bind(at, requestId)));
      return ids;
    }
    __name(claimSyncRequests, "claimSyncRequests");
    async function settleSyncRequests(db, ids, cycleId, at, status) {
      if (ids.length === 0)
        return;
      await db.batch(ids.map((requestId) => db.prepare("UPDATE catalog_sync_request SET status = ?, finished_at = ?, cycle_id = ? WHERE id = ?").bind(status, at, cycleId, requestId)));
    }
    __name(settleSyncRequests, "settleSyncRequests");
    var QuotaD1 = class {
      static {
        __name(this, "QuotaD1");
      }
      db;
      constructor(db) {
        this.db = db;
      }
      async usage(day) {
        const row = await this.db.prepare(`SELECT day, estimated_writes, estimated_reads, authoritative_writes,
                authoritative_at, cycles
           FROM catalog_quota_usage WHERE day = ?`).bind(day).first();
        if (!row) {
          return {
            day,
            estimatedWrites: 0,
            estimatedReads: 0,
            authoritativeWrites: null,
            authoritativeAt: null,
            cycles: 0
          };
        }
        return {
          day: String(row.day),
          estimatedWrites: Number(row.estimated_writes ?? 0),
          estimatedReads: Number(row.estimated_reads ?? 0),
          authoritativeWrites: row.authoritative_writes === null || row.authoritative_writes === void 0 ? null : Number(row.authoritative_writes),
          authoritativeAt: row.authoritative_at === null || row.authoritative_at === void 0 ? null : String(row.authoritative_at),
          cycles: Number(row.cycles ?? 0)
        };
      }
      /** Adds this cycle's cost. Accumulates, because a day has many cycles. */
      async add(day, writes, reads, at) {
        await this.db.prepare(`INSERT INTO catalog_quota_usage
           (day, estimated_writes, estimated_reads, cycles, updated_at)
         VALUES (?,?,?,1,?)
         ON CONFLICT (day) DO UPDATE SET
           estimated_writes = estimated_writes + excluded.estimated_writes,
           estimated_reads  = estimated_reads + excluded.estimated_reads,
           cycles           = cycles + 1,
           updated_at       = excluded.updated_at`).bind(day, writes, reads, at).run();
      }
      /**
       * Records Cloudflare's own figure.
       *
       * Kept apart from the estimate rather than replacing it: the estimate is
       * current and blind, this is complete and late, and a reader needs to be
       * able to see both and the gap between them.
       */
      async recordAuthoritative(day, writes, at) {
        await this.db.prepare(`INSERT INTO catalog_quota_usage (day, authoritative_writes, authoritative_at, updated_at)
         VALUES (?,?,?,?)
         ON CONFLICT (day) DO UPDATE SET
           authoritative_writes = excluded.authoritative_writes,
           authoritative_at = excluded.authoritative_at,
           updated_at = excluded.updated_at`).bind(day, writes, at, at).run();
      }
      async recent(days = 14) {
        const out = await this.db.prepare(`SELECT day, estimated_writes, estimated_reads, authoritative_writes,
                authoritative_at, cycles
           FROM catalog_quota_usage ORDER BY day DESC LIMIT ?`).bind(days).all();
        return out.results.map((row) => ({
          day: String(row.day),
          estimatedWrites: Number(row.estimated_writes ?? 0),
          estimatedReads: Number(row.estimated_reads ?? 0),
          authoritativeWrites: row.authoritative_writes === null || row.authoritative_writes === void 0 ? null : Number(row.authoritative_writes),
          authoritativeAt: row.authoritative_at === null || row.authoritative_at === void 0 ? null : String(row.authoritative_at),
          cycles: Number(row.cycles ?? 0)
        }));
      }
    };
    exports.QuotaD1 = QuotaD1;
    async function recordCycle(db, entry) {
      const outcomes = entry.retrieval?.outcomes ?? [];
      await db.prepare(`INSERT INTO catalog_sync_cycle
         (id, started_at, finished_at, trigger, outcome,
          sources_considered, sources_imported, sources_unchanged, sources_failed,
          rows_written, rows_read, generation, detail)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT (id) DO UPDATE SET
         finished_at = excluded.finished_at,
         outcome = excluded.outcome,
         sources_considered = excluded.sources_considered,
         sources_imported = excluded.sources_imported,
         sources_unchanged = excluded.sources_unchanged,
         sources_failed = excluded.sources_failed,
         rows_written = excluded.rows_written,
         rows_read = excluded.rows_read,
         generation = excluded.generation,
         detail = excluded.detail`).bind(entry.id, entry.startedAt, entry.finishedAt, entry.trigger, entry.outcome, entry.retrieval?.considered ?? 0, outcomes.filter((o) => o.outcome === "imported").length, outcomes.filter((o) => o.outcome === "unchanged").length, outcomes.filter((o) => o.outcome === "failed").length, entry.cost.rowsWritten, entry.cost.rowsRead, entry.generation, entry.detail).run();
    }
    __name(recordCycle, "recordCycle");
    async function recordHealth(db, report, at) {
      const statements = report.outcomes.map((outcome) => outcome.outcome === "failed" ? db.prepare(`UPDATE catalog_feed_source
                SET consecutive_failures = consecutive_failures + 1,
                    last_failure_at = ?, last_failure_reason = ?, last_attempt_at = ?
              WHERE id = ?`).bind(at, outcome.reason.slice(0, 500), at, outcome.sourceId) : db.prepare(`UPDATE catalog_feed_source
                SET consecutive_failures = 0, last_attempt_at = ?
              WHERE id = ?`).bind(at, outcome.sourceId));
      const BATCH = 40;
      for (let i = 0; i < statements.length; i += BATCH) {
        await db.batch(statements.slice(i, i + BATCH));
      }
    }
    __name(recordHealth, "recordHealth");
    async function recentCycles(db, limit = 20) {
      const out = await db.prepare(`SELECT id, started_at, finished_at, trigger, outcome, rows_written, generation, detail
         FROM catalog_sync_cycle ORDER BY started_at DESC LIMIT ?`).bind(limit).all();
      return out.results.map((row) => ({
        id: String(row.id),
        startedAt: String(row.started_at),
        finishedAt: row.finished_at === null || row.finished_at === void 0 ? null : String(row.finished_at),
        trigger: String(row.trigger),
        outcome: String(row.outcome),
        rowsWritten: Number(row.rows_written ?? 0),
        generation: row.generation === null || row.generation === void 0 ? null : Number(row.generation),
        detail: row.detail === null || row.detail === void 0 ? null : String(row.detail)
      }));
    }
    __name(recentCycles, "recentCycles");
  }
});

// ../../services/catalog/dist/worker.js
var require_worker = __commonJS({
  "../../services/catalog/dist/worker.js"(exports) {
    "use strict";
    Object.defineProperty(exports, "__esModule", { value: true });
    exports.CJ_QUERY_URL = exports.PublicCatalogue = exports.utcDay = exports.meteredD1 = exports.assessBudget = exports.FREE_TIER = exports.CycleMeter = exports.isFixtureSource = exports.D1FeedSourceStore = exports.runSyncCycle = exports.recentCycles = exports.QuotaD1 = exports.catalogueFingerprint = exports.productIdOf = exports.CatalogD1 = exports.publishCatalogue = exports.PUBLICATION_RULES_VERSION = exports.toGtin14 = exports.productIdentity = exports.normaliseMpn = exports.normaliseBrand = exports.slugifyCategory = exports.normaliseSpecification = exports.classifyFromProductType = exports.storedAsOffer = exports.rankOffers = exports.matchOffers = exports.productSlug = exports.buildProducts = exports.ELIGIBLE = exports.validateGeneration = exports.PointerMovedError = exports.GenerationRejectedError = exports.DEFAULT_PUBLICATION_LIMITS = exports.ConcurrentPublicationError = exports.GenerationPublisher = exports.DuplicateApplyError = exports.rowsPerStatement = exports.exactInteger = exports.chunkForBinding = exports.MAX_BOUND_PARAMS = exports.D1OfferStore = exports.minorUnitExponent = exports.minMoney = exports.addMoney = exports.verifiedShipping = exports.missingShipping = exports.itemPrice = exports.deliveredPriceRankingEligibility = exports.deliveredCost = void 0;
    exports.SOURCE_FAILING_AFTER = exports.SHRINK_SHARE = exports.SHRINK_AT_LEAST = exports.MISSED_CYCLE_AFTER_HOURS = exports.runWatchdog = exports.recordHeartbeat = exports.plan = exports.observe = exports.boundEnvironment = exports.assess = exports.fetchCommissionReport = exports.describeCommissionReport = exports.commissionQuery = exports.cleanSecret = exports.verifyAdvertiserRelationship = exports.CJ_ADVERTISER_LOOKUP_URL = exports.retrieveCjFeed = exports.renderShoppingFeed = exports.parseCjFeedConfig = exports.feedSummaryQuery = exports.catalogQuery = exports.CjConfigError = void 0;
    var offer_1 = require_offer();
    Object.defineProperty(exports, "deliveredCost", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.deliveredCost;
    }, "get") });
    Object.defineProperty(exports, "deliveredPriceRankingEligibility", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.deliveredPriceRankingEligibility;
    }, "get") });
    Object.defineProperty(exports, "itemPrice", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.itemPrice;
    }, "get") });
    Object.defineProperty(exports, "missingShipping", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.missingShipping;
    }, "get") });
    Object.defineProperty(exports, "verifiedShipping", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_1.verifiedShipping;
    }, "get") });
    var money_1 = require_money();
    Object.defineProperty(exports, "addMoney", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return money_1.addMoney;
    }, "get") });
    Object.defineProperty(exports, "minMoney", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return money_1.minMoney;
    }, "get") });
    Object.defineProperty(exports, "minorUnitExponent", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return money_1.minorUnitExponent;
    }, "get") });
    var d1_offer_store_1 = require_d1_offer_store();
    Object.defineProperty(exports, "D1OfferStore", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_offer_store_1.D1OfferStore;
    }, "get") });
    var d1_client_1 = require_d1_client();
    Object.defineProperty(exports, "MAX_BOUND_PARAMS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_client_1.MAX_BOUND_PARAMS;
    }, "get") });
    Object.defineProperty(exports, "chunkForBinding", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_client_1.chunkForBinding;
    }, "get") });
    Object.defineProperty(exports, "exactInteger", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_client_1.exactInteger;
    }, "get") });
    Object.defineProperty(exports, "rowsPerStatement", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return d1_client_1.rowsPerStatement;
    }, "get") });
    var offer_store_1 = require_offer_store();
    Object.defineProperty(exports, "DuplicateApplyError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return offer_store_1.DuplicateApplyError;
    }, "get") });
    var publisher_1 = require_publisher();
    Object.defineProperty(exports, "GenerationPublisher", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return publisher_1.GenerationPublisher;
    }, "get") });
    var generation_1 = require_generation();
    Object.defineProperty(exports, "ConcurrentPublicationError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.ConcurrentPublicationError;
    }, "get") });
    Object.defineProperty(exports, "DEFAULT_PUBLICATION_LIMITS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.DEFAULT_PUBLICATION_LIMITS;
    }, "get") });
    Object.defineProperty(exports, "GenerationRejectedError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.GenerationRejectedError;
    }, "get") });
    Object.defineProperty(exports, "PointerMovedError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.PointerMovedError;
    }, "get") });
    Object.defineProperty(exports, "validateGeneration", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return generation_1.validateGeneration;
    }, "get") });
    var build_1 = require_build();
    Object.defineProperty(exports, "ELIGIBLE", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return build_1.ELIGIBLE;
    }, "get") });
    Object.defineProperty(exports, "buildProducts", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return build_1.buildProducts;
    }, "get") });
    Object.defineProperty(exports, "productSlug", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return build_1.productSlug;
    }, "get") });
    var match_1 = require_match();
    Object.defineProperty(exports, "matchOffers", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return match_1.matchOffers;
    }, "get") });
    var ranking_1 = require_ranking();
    Object.defineProperty(exports, "rankOffers", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return ranking_1.rankOffers;
    }, "get") });
    Object.defineProperty(exports, "storedAsOffer", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return ranking_1.storedAsOffer;
    }, "get") });
    var classify_1 = require_classify();
    Object.defineProperty(exports, "classifyFromProductType", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return classify_1.classifyFromProductType;
    }, "get") });
    Object.defineProperty(exports, "normaliseSpecification", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return classify_1.normaliseSpecification;
    }, "get") });
    Object.defineProperty(exports, "slugifyCategory", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return classify_1.slugifyCategory;
    }, "get") });
    var identity_1 = require_identity();
    Object.defineProperty(exports, "normaliseBrand", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.normaliseBrand;
    }, "get") });
    Object.defineProperty(exports, "normaliseMpn", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.normaliseMpn;
    }, "get") });
    Object.defineProperty(exports, "productIdentity", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.productIdentity;
    }, "get") });
    Object.defineProperty(exports, "toGtin14", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return identity_1.toGtin14;
    }, "get") });
    var publish_catalogue_1 = require_publish_catalogue();
    Object.defineProperty(exports, "PUBLICATION_RULES_VERSION", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return publish_catalogue_1.PUBLICATION_RULES_VERSION;
    }, "get") });
    Object.defineProperty(exports, "publishCatalogue", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return publish_catalogue_1.publishCatalogue;
    }, "get") });
    var catalog_store_1 = require_catalog_store();
    Object.defineProperty(exports, "CatalogD1", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return catalog_store_1.CatalogD1;
    }, "get") });
    Object.defineProperty(exports, "productIdOf", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return catalog_store_1.productIdOf;
    }, "get") });
    var fingerprint_1 = require_fingerprint();
    Object.defineProperty(exports, "catalogueFingerprint", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return fingerprint_1.catalogueFingerprint;
    }, "get") });
    var sync_cycle_1 = require_sync_cycle();
    Object.defineProperty(exports, "QuotaD1", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_cycle_1.QuotaD1;
    }, "get") });
    Object.defineProperty(exports, "recentCycles", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_cycle_1.recentCycles;
    }, "get") });
    Object.defineProperty(exports, "runSyncCycle", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return sync_cycle_1.runSyncCycle;
    }, "get") });
    var feed_source_store_1 = require_feed_source_store();
    Object.defineProperty(exports, "D1FeedSourceStore", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_store_1.D1FeedSourceStore;
    }, "get") });
    Object.defineProperty(exports, "isFixtureSource", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_store_1.isFixtureSource;
    }, "get") });
    var quota_1 = require_quota();
    Object.defineProperty(exports, "CycleMeter", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.CycleMeter;
    }, "get") });
    Object.defineProperty(exports, "FREE_TIER", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.FREE_TIER;
    }, "get") });
    Object.defineProperty(exports, "assessBudget", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.assessBudget;
    }, "get") });
    Object.defineProperty(exports, "meteredD1", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.meteredD1;
    }, "get") });
    Object.defineProperty(exports, "utcDay", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return quota_1.utcDay;
    }, "get") });
    var read_1 = require_read();
    Object.defineProperty(exports, "PublicCatalogue", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return read_1.PublicCatalogue;
    }, "get") });
    var cj_feed_1 = require_cj_feed();
    Object.defineProperty(exports, "CJ_QUERY_URL", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.CJ_QUERY_URL;
    }, "get") });
    Object.defineProperty(exports, "CjConfigError", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.CjConfigError;
    }, "get") });
    Object.defineProperty(exports, "catalogQuery", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.catalogQuery;
    }, "get") });
    Object.defineProperty(exports, "feedSummaryQuery", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.feedSummaryQuery;
    }, "get") });
    Object.defineProperty(exports, "parseCjFeedConfig", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.parseCjFeedConfig;
    }, "get") });
    Object.defineProperty(exports, "renderShoppingFeed", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.renderShoppingFeed;
    }, "get") });
    Object.defineProperty(exports, "retrieveCjFeed", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_feed_1.retrieveCjFeed;
    }, "get") });
    var cj_relationship_1 = require_cj_relationship();
    Object.defineProperty(exports, "CJ_ADVERTISER_LOOKUP_URL", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_relationship_1.CJ_ADVERTISER_LOOKUP_URL;
    }, "get") });
    Object.defineProperty(exports, "verifyAdvertiserRelationship", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_relationship_1.verifyAdvertiserRelationship;
    }, "get") });
    var feed_source_1 = require_feed_source();
    Object.defineProperty(exports, "cleanSecret", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return feed_source_1.cleanSecret;
    }, "get") });
    var cj_commission_1 = require_cj_commission();
    Object.defineProperty(exports, "commissionQuery", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_commission_1.commissionQuery;
    }, "get") });
    Object.defineProperty(exports, "describeCommissionReport", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_commission_1.describeCommissionReport;
    }, "get") });
    Object.defineProperty(exports, "fetchCommissionReport", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return cj_commission_1.fetchCommissionReport;
    }, "get") });
    var watchdog_1 = require_watchdog();
    Object.defineProperty(exports, "assess", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.assess;
    }, "get") });
    Object.defineProperty(exports, "boundEnvironment", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.boundEnvironment;
    }, "get") });
    Object.defineProperty(exports, "observe", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.observe;
    }, "get") });
    Object.defineProperty(exports, "plan", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.plan;
    }, "get") });
    Object.defineProperty(exports, "recordHeartbeat", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.recordHeartbeat;
    }, "get") });
    Object.defineProperty(exports, "runWatchdog", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.runWatchdog;
    }, "get") });
    Object.defineProperty(exports, "MISSED_CYCLE_AFTER_HOURS", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.MISSED_CYCLE_AFTER_HOURS;
    }, "get") });
    Object.defineProperty(exports, "SHRINK_AT_LEAST", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.SHRINK_AT_LEAST;
    }, "get") });
    Object.defineProperty(exports, "SHRINK_SHARE", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.SHRINK_SHARE;
    }, "get") });
    Object.defineProperty(exports, "SOURCE_FAILING_AFTER", { enumerable: true, get: /* @__PURE__ */ __name(function() {
      return watchdog_1.SOURCE_FAILING_AFTER;
    }, "get") });
  }
});

// src/worker.ts
var import_worker = __toESM(require_worker());
var REQUIRED_ENVIRONMENT = "production";
function log(line) {
  console.log(JSON.stringify(line));
}
__name(log, "log");
var worker_default = {
  async scheduled(event, env) {
    const at = new Date(event.scheduledTime).toISOString();
    const db = env.CATALOG;
    let environment;
    try {
      environment = await (0, import_worker.boundEnvironment)(db);
    } catch (error) {
      log({
        at,
        cron: event.cron,
        outcome: "refused",
        detail: `cannot read the environment: ${error.message}`
      });
      return;
    }
    if (environment !== REQUIRED_ENVIRONMENT) {
      log({
        at,
        cron: event.cron,
        outcome: "refused",
        detail: `the bound database says environment=${String(environment)}`
      });
      try {
        await (0, import_worker.recordHeartbeat)(db, new Date(event.scheduledTime), 0, "refused");
      } catch (error) {
        log({
          at,
          cron: event.cron,
          outcome: "heartbeat-failed",
          detail: error.message
        });
      }
      return;
    }
    try {
      const result = await (0, import_worker.runWatchdog)(db, new Date(event.scheduledTime));
      log({
        at,
        cron: event.cron,
        outcome: "checked",
        raised: result.raised.map((condition) => condition.key),
        refreshed: result.refreshed,
        resolved: result.resolved,
        open: result.open,
        /*
         * The details of what was raised go in the log as well as the table.
         * A watchdog whose findings are only in a database nobody can reach
         * yet has found nothing, as far as anyone is concerned.
         */
        detail: result.raised.map((condition) => condition.detail)
      });
    } catch (error) {
      log({
        at,
        cron: event.cron,
        outcome: "failed",
        detail: error.message
      });
      throw error;
    }
  }
};
export {
  worker_default as default
};
//# sourceMappingURL=worker.js.map
