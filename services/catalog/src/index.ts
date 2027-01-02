export type { AuditEvidence } from './automation/watchdog.js';
/*
 * Exported from BOTH entrypoints, which is not redundancy. INC-0001: esbuild
 * resolves a named export this file omits to `undefined` rather than failing,
 * so the Worker typechecks, dry-runs and deploys, then throws on the first
 * call. The watchdog Worker imports from worker.js; the tests import from
 * index.js.
 */
export {
  analyseIdentityPairs,
  describeIdentityPair,
  identityConditions,
  identityPairKey,
  orderPair,
  readIdentityPairs,
} from './automation/identity-evidence.js';
export type {
  GenerationPublication,
  IdentityConfidence,
  IdentityPairFinding,
  IdentityPairInput,
  IdentityPairRead,
  PublishedSide,
} from './automation/identity-evidence.js';
export {
  AUDITED_PATHS,
  auditPublicClaims,
  catalogueTruth,
  countClaims,
} from './automation/content-audit.js';
export type {
  AuditDb,
  AuditInput,
  CatalogueTruth,
  PageFetcher,
} from './automation/content-audit.js';
export {
  CJ_COMMISSION_URL,
  USD_BY_FIELD_DEFINITION,
  recordCommissionReportSql,
  redactSecrets,
  refusalDetail,
} from './retrieval/cj-commission.js';
export {
  CJ_IMAGE_FIELD_NOTE,
  CJ_PROGRAM_TERMS_URL,
  IMAGE_TERM_WORDS,
  assessImagePermission,
  fetchProgramTerms,
} from './retrieval/cj-program-terms.js';
export type {
  ImagePermissionVerdict,
  ProgramCommission,
  ProgramTermsOptions,
  ProgramTermsReading,
} from './retrieval/cj-program-terms.js';
export {
  alertDestinationRef,
  buildPayload as buildAlertPayload,
  type EmailTransport,
  buildAlertEmail,
  buildRecoveryEmail,
  buildRecoveryPayload,
  deliverAlerts,
  isEmailAddress,
  destinationIsAcceptable,
  httpsPoster,
  recoveredAlerts,
  undeliveredAlerts,
} from './automation/alert-delivery.js';
export type {
  AlertPayload,
  DeliveryOutcome,
  Poster,
  RecoveredAlert,
  RecoveryPayload,
  UndeliveredAlert,
} from './automation/alert-delivery.js';
// services/catalog — Catalog & Offer (TypeScript)
//
// P0.3 increment 1: the canonical offer schema, the authorized-feed adapter,
// and the validation guard that stands between them. Still NO ingestion
// scheduler, no persistence, no API surface, and nothing wired into the web
// app — those are later increments.
//
// Legitimacy boundary unchanged (ADR-0001, ADR-0010): offers enter only through
// an authorized feed adapter, never by scraping, and this module holds no
// provider credentials. Money is integer minor-units throughout (NFR-CONS-01).
//
// The invariant worth knowing before using any of this: shipping that the
// provider did not state stays MISSING. It is never zero, and an offer whose
// delivered cost is unknown is never eligible for delivered-price ranking.

export {
  addMoney,
  minMoney,
  minorUnitExponent,
  parseBareAmount,
  parseFeedMoney,
  type Money,
  type MoneyParseFailure,
  type MoneyParseResult,
} from './money';

export {
  deliveredCost,
  deliveredPriceRankingEligibility,
  itemPrice,
  missingShipping,
  verifiedShipping,
  type Availability,
  type DeliveredCost,
  type DeliveredCostComponent,
  type ItemCondition,
  type MandatoryFees,
  type Offer,
  type RankingEligibility,
  type ShippingCost,
} from './offer';

export {
  parseShoppingFeed,
  SHOPPING_FEED_NO_FEE_COLUMN,
  type LogicalField,
  type MalformedReason,
  type MalformedRow,
  type ParseOptions,
  type RawShoppingRow,
  type ShoppingFeedParse,
} from './feed/cj-shopping-feed';

export {
  assessFeedFreshness,
  assessFeedWindow,
  describeFreshness,
  feedExportedAt,
  feedExportWindow,
  isReleasable,
  MAX_CLOCK_SKEW_MS,
  MAX_EXPORT_SPREAD_MS,
  MAX_FEED_AGE_MS,
  type FeedExportWindow,
  type FeedFreshness,
} from './freshness';

export {
  buildCatalog,
  isHttpsUrl,
  isValidGtin,
  type CatalogBuild,
  type CatalogSource,
  type RejectedRow,
  type RejectionReason,
} from './catalog-guard';

export {
  readDelimitedPayload,
  readZipMembers,
  isSafeEntryName,
  ArchiveError,
  MAX_ARCHIVE_BYTES,
  MAX_COMPRESSION_RATIO,
  MAX_ENTRY_BYTES,
  type ArchiveFailure,
  type ArchiveMember,
  type DelimitedPayload,
} from './feed/archive';

export {
  DuplicateApplyError,
  toStoredOffer,
  type ImportRun,
  type ImportStatus,
  type OfferState,
  type OfferStore,
  type OfferWriter,
  type PriceChangeKind,
  type PriceHistoryEntry,
  type QuarantineEntry,
  type StoredOffer,
} from './store/offer-store';

export {
  driverErrorOf,
  safeFailureReason,
  PG_CHECK_VIOLATION,
  PG_IN_FAILED_TRANSACTION,
  PG_UNIQUE_VIOLATION,
  type DriverError,
} from './store/failure-reason';

export { InMemoryOfferStore } from './store/in-memory-offer-store';

/*
 * The Postgres adapter. Exported from the package root like every other
 * adapter, and safe to import anywhere: `pg` appears in these modules only in
 * `import type` position, so nothing here pulls a driver into a bundle that
 * does not construct a Pool itself.
 */
export { withTransaction, type SqlExecutor } from './store/postgres/connection';

export { CatalogMigrationRunner, type AppliedMigration } from './store/postgres/migration-runner';

export { PostgresOfferStore, PostgresOfferWriter } from './store/postgres/postgres-offer-store';

export {
  reconcile,
  priceChangeKind,
  type OfferChange,
  type Reconciliation,
} from './sync/reconcile';

export { importFeedArchive, type ImportOptions, type ImportResult } from './sync/import-feed';

/*
 * RETRIEVAL — going and getting the feed, which this package previously could
 * not do. An archive was handed to it; it fetched nothing. Everything here
 * exists to produce the Buffer `importFeedArchive` already knew how to use,
 * safely and on a schedule, from a source we do not control.
 */
export {
  assertFetchableUrl,
  isPublicAddress,
  redactUrl,
  UnsafeFeedUrlError,
} from './retrieval/url-guard';
export {
  DEFAULT_LIMITS,
  FeedTooLargeError,
  expandIfCompressed,
  gunzipWithLimit,
  isGzip,
  isZip,
  readWithLimit,
  type SizeLimits,
} from './retrieval/limits';
export {
  cleanSecret,
  envCredentialResolver,
  isDue,
  isImplemented,
  UnsupportedTransportError,
  validateFeedSource,
  type CredentialResolver,
  type FeedAuth,
  type FeedFormat,
  type FeedSchedule,
  type FeedSource,
  type FeedTransport,
} from './retrieval/feed-source';
export {
  backoffMs,
  parseRetryAfter,
  retrieveFeed,
  type FeedValidators,
  type RetrievalOutcome,
  type RetrieveOptions,
} from './retrieval/retrieve';
export {
  InMemorySourceState,
  isAlreadyRunning,
  lastSuccessFor,
  runCycle,
  sourceFeedKey,
  type CycleReport,
  type SchedulerOptions,
  type SourceOutcome,
  type SourceState,
  type SourceStateStore,
} from './retrieval/scheduler';
export {
  runSync,
  summarise,
  validateSources,
  type SourceHealth,
  type SyncOptions,
  type SyncResult,
} from './retrieval/sync-command';
export { isFixtureTransport } from './retrieval/feed-source';

/*
 * D1 — the second storage engine. The Postgres implementation stays; both
 * satisfy the same OfferStore contract and the same suite runs against each.
 */
export { D1OfferStore } from './store/d1/d1-offer-store';
export {
  MAX_BOUND_PARAMS,
  chunkForBinding,
  exactInteger,
  rowsPerStatement,
  type D1Like,
  type D1PreparedStatement,
  type D1Result,
} from './store/d1/d1-client';

/*
 * PUBLICATION. The one atomic step between a computed catalogue and a visible
 * one. `applyRun` is not atomic on D1; this is why that is survivable.
 */
export { GenerationPublisher, type PruneOptions, type PruneOutcome } from './publication/publisher';
export {
  ConcurrentPublicationError,
  // Not DEFAULT_LIMITS: retrieval/limits.ts already owns that name for feed
  // SIZE caps, and two unrelated "default limits" in one namespace is how a
  // caller ends up guarding a catalogue with a byte count.
  DEFAULT_PUBLICATION_LIMITS,
  GenerationRejectedError,
  PointerMovedError,
  validateGeneration,
  type Generation,
  type GenerationRejectionCode,
  type GenerationShape,
  type GenerationStatus,
  type PublicationCandidate,
  type PublishOutcome,
  type ValidationLimits,
} from './publication/generation';

/*
 * PRODUCT INTELLIGENCE. Offers in, publication candidates out. Identity comes
 * from a manufacturer's identifier or not at all; ambiguity is quarantined
 * rather than resolved. Delivered cost and ranking eligibility are the ones
 * already defined in offer.ts, reused rather than redefined.
 */
export {
  ELIGIBLE,
  buildProducts,
  productSlug,
  type BuildProductsInput,
  type BuildProductsResult,
  type IneligibleReason,
  type ProductDraft,
} from './product/build';
export {
  normaliseBrand,
  normaliseMpn,
  productIdentity,
  secondaryBrandMpnKey,
  toGtin14,
  type IdentityBasis,
  type MatchConfidence,
  type ProductIdentity,
} from './product/identity';
export {
  classifyFromProductType,
  normaliseSpecification,
  slugifyCategory,
  type Category,
  type Classification,
  type NormalisedSpecification,
} from './product/classify';
export {
  matchOffers,
  type MatchResult,
  type MatchableOffer,
  type ProductGroup,
  type UnmatchedOffer,
  type UnmatchedReason,
} from './product/match';
export { rankOffers, storedAsOffer, type OfferRanking, type RankedOffer } from './product/ranking';

/*
 * AUTOMATIC PUBLICATION. Offers already in the database become a public
 * catalogue with no per-product approval — and the pause, the approval gate
 * and the generation validator are what make that safe rather than reckless.
 */
export {
  PUBLICATION_RULES_VERSION,
  publishCatalogue,
  type PublishCatalogueOptions,
  type PublishCatalogueResult,
  type PublishSkipReason,
} from './automation/publish-catalogue';
export {
  CatalogD1,
  productIdOf,
  type AutomationConfig,
  type CatalogEnvironment,
  type MerchantRow,
} from './automation/catalog-store';
export { catalogueFingerprint } from './publication/fingerprint';

/*
 * THE PUBLIC READ PATH. The only code allowed to answer "what is published?",
 * and the only place the generation-interval filter exists — a second copy
 * would be a disclosure rather than a bug.
 */
export {
  PublicCatalogue,
  type ListQuery,
  type Page,
  type ProductDetail,
  type PublicOffer,
  type PublishedProduct,
} from './public/read';

/*
 * SCHEDULED SYNCHRONISATION against D1: feed sources read from the database
 * rather than from a deploy, a daily write budget that distinguishes a
 * measured estimate from Cloudflare's own figure, and a cycle log that records
 * the cycles it REFUSED as well as the ones it ran.
 */
export {
  QuotaD1,
  recentCycles,
  runSyncCycle,
  type CycleOutcome,
  type CycleTrigger,
  type SyncCycleOptions,
  type SyncCycleResult,
} from './automation/sync-cycle';
export {
  D1FeedSourceStore,
  isFixtureSource,
  type FeedSourceRow,
} from './automation/feed-source-store';

/*
 * The configuration fingerprint: whether we are still reading a feed the same
 * way, as distinct from whether the feed itself has changed.
 */
export {
  configFingerprint,
  PROCESSOR_VERSION,
  type FingerprintedConfig,
} from './automation/config-fingerprint';

/*
 * The watchdog: whether the pipeline is still running at all, asked from
 * outside it, because a cycle that never happened writes no record.
 */
export {
  assess,
  observe,
  plan,
  recordHeartbeat,
  readPriorRun,
  recordRunStarted,
  recordRunFailed,
  runWatchdog,
  MISSED_CYCLE_AFTER_HOURS,
  SHRINK_AT_LEAST,
  SHRINK_SHARE,
  SOURCE_FAILING_AFTER,
  type AlertCondition,
  type AlertPlan,
  type PipelineObservation,
  type PriorRun,
  type StoredAlert,
  type WatchdogResult,
  boundEnvironment,
} from './automation/watchdog';
export {
  CycleMeter,
  FREE_TIER,
  assessBudget,
  meteredD1,
  utcDay,
  type BudgetLimits,
  type BudgetUsage,
  type BudgetVerdict,
} from './automation/quota';

export {
  CJ_QUERY_URL,
  CjConfigError,
  catalogQuery,
  feedSummaryQuery,
  parseCjFeedConfig,
  renderShoppingFeed,
  retrieveCjFeed,
  type CjFeedConfig,
  type CjProduct,
} from './retrieval/cj-feed';
export {
  CJ_ADVERTISER_LOOKUP_URL,
  isConfirmedLoss,
  verifyAdvertiserRelationship,
  type CjAdvertiser,
  type PermissionStatus,
  type RelationshipVerdict,
} from './retrieval/cj-relationship';

/*
 * Commission reporting, where ZERO AND UNKNOWN ARE DIFFERENT TYPES — both
 * render as "$0.00" in anything that stores a number, and one means the links
 * work while the other means nobody knows whether they do.
 */
export {
  commissionQuery,
  describeCommissionReport,
  fetchCommissionReport,
  type CommissionAmount,
  type CommissionQuery,
  type CommissionReport,
  type CommissionTotals,
} from './retrieval/cj-commission';

/*
 * Identity registry, STAGE 2: filling the tables 0025 created. Planning reads
 * and never writes, so the plan can be reviewed against production without
 * having changed it; applying refuses the whole batch if any URL would move.
 */
export {
  applyIdentityStage2,
  planIdentityStage2,
  type ApplyResult,
  type ApprovedMerge,
  type PlannedAlias,
  type PlannedMerge,
  type Refusal,
  type Stage2Input,
  type Stage2Plan,
} from './identity/stage2';
