/**
 * SDL for the additive GraphQL surface. REST v1 (documented in
 * public/openapi.json) stays canonical — this schema covers the same
 * resources (anchors, health, rates, execution SLA, intents) as a convenience
 * surface for clients that want a single round trip, and resolves through the
 * exact same lib/ functions REST uses (see lib/graphql/resolvers.ts).
 */
export const typeDefs = /* GraphQL */ `
  type AllowanceReason {
    code: String!
    detail: String!
  }

  type AllowanceChecks {
    clean: Boolean!
    fresh: Boolean!
    fairlyPriced: Boolean!
  }

  type AllowanceThresholds {
    maxStalenessSeconds: Int!
    maxDeviationBps: Int!
  }

  type AllowanceRecord {
    anchorId: ID!
    status: String!
    checkedAt: String
    priceDeviationBps: Int
    priceCorridor: String
  }

  type AllowanceVerdict {
    anchorId: ID!
    passes: Boolean!
    reasons: [AllowanceReason!]!
    checks: AllowanceChecks!
    record: AllowanceRecord
    thresholds: AllowanceThresholds!
    evaluatedAt: String!
    source: String!
  }

  type CorridorAllowance {
    corridor: ID!
    evaluatedAt: String!
    thresholds: AllowanceThresholds!
    passing: [AllowanceVerdict!]!
    failing: [AllowanceVerdict!]!
  }

  type Query {
    "Which anchors on a corridor pass the cash-out allowance check now, and why the others do not."
    passing(corridor: ID!, maxStalenessSeconds: Int, maxDeviationBps: Int): CorridorAllowance!
    "A single anchor by id. Returns null if the id is unknown."
    anchor(id: ID!): Anchor
    "Anchors serving a corridor, or every known anchor when corridorId is omitted."
    anchors(corridorId: ID): [Anchor!]!
    "Live rate comparison for a corridor, resolved through the same cache REST's GET /api/rates/[corridor] uses."
    rates(
      corridor: ID!
      amount: String
      forceRefresh: Boolean @deprecated(reason: "Ignored. Rates are served from the shared cache.")
    ): RateComparison!
    "Aggregate system health: degraded anchors, publisher liveness, rolling rate-cache counters."
    health: HealthStatus!
    "Execution SLA: 30-day trailing p50/p95/p99 settle latency for an anchor, overall and per corridor. Null for an unknown anchor id."
    anchorSla(anchorId: ID!, corridorId: ID): AnchorSla
  }

  type Mutation {
    "Resolves an off-ramp intent to a route and an unsigned Stellar transaction, identical to POST /api/intent/offramp."
    submitOfframpIntent(input: OfframpIntentInput!): OfframpIntentResult!
  }

  type Anchor {
    id: ID!
    name: String!
    homeDomain: String!
    corridors: [String!]!
    assetCode: String!
    assetIssuer: String!
    seps: [String!]
    "True when the nightly validator has auto-flagged this anchor unhealthy."
    degraded: Boolean!
  }

  type AnchorRate {
    anchorId: ID!
    anchorName: String!
    corridorId: ID!
    fee: Float
    feeType: String!
    exchangeRate: Float
    totalReceived: Float
    updatedAt: String!
    source: String!
    expiresAt: String
    quoteId: String
    quoteStatus: String
  }

  type AnchorRateError {
    anchorId: ID!
    anchorName: String!
    reason: String!
  }

  type RateComparison {
    corridorId: ID!
    rates: [AnchorRate!]!
    bestRateId: String!
    errors: [AnchorRateError!]
  }

  type AnchorHealthStatus {
    anchorId: ID!
    degraded: Boolean!
    lastCheckedAt: String
    lastStatus: String
  }

  type PublisherHealth {
    lastRun: String
    lastBatchSize: Int
    lastError: String
    staleSinceMs: Int
  }

  type RatesCacheHealth {
    hits: Int!
    misses: Int!
  }

  type HealthStatus {
    degradedAnchors: [AnchorHealthStatus!]!
    publisher: PublisherHealth!
    ratesCache: RatesCacheHealth!
  }

  # Milliseconds are Float because GraphQL's Int is 32-bit.
  type ExecutionSla {
    state: String!
    windowDays: Int!
    windowStart: String!
    windowEnd: String!
    sampleSize: Int!
    terminalCount: Int!
    minSamples: Int!
    computedAt: String!
    p50Ms: Float
    p95Ms: Float
    p99Ms: Float
  }

  type SlaBreach {
    metric: String!
    observedMs: Float!
    thresholdMs: Float!
  }

  type SlaBreachAssessment {
    status: String!
    breaches: [SlaBreach!]!
  }

  type SlaThresholds {
    p95Ms: Float!
    p99Ms: Float!
  }

  type SlaEntry {
    sla: ExecutionSla!
    breach: SlaBreachAssessment!
  }

  type CorridorSlaEntry {
    corridor: ID!
    sla: ExecutionSla!
    breach: SlaBreachAssessment!
  }

  type SlaDailyPoint {
    day: String!
    p95Ms: Float
    sampleSize: Int!
  }

  type AnchorSla {
    anchorId: ID!
    windowDays: Int!
    computedAt: String!
    thresholds: SlaThresholds!
    overall: SlaEntry!
    corridors: [CorridorSlaEntry!]!
    history: [SlaDailyPoint!]!
  }

  input OfframpIntentInput {
    sourceAsset: String!
    destinationAsset: String!
    amount: String!
    sender: String!
    recipient: String!
  }

  type OfframpRoute {
    anchorId: ID!
    anchorDomain: String!
    corridorId: ID!
    estimatedFee: String!
    estimatedReceived: String!
  }

  type OfframpIntentResult {
    route: OfframpRoute!
    unsignedTx: String!
    quoteId: String!
  }
`;
