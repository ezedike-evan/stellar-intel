import {
  OpenAPIRegistry,
  OpenApiGeneratorV31,
  extendZodWithOpenApi,
} from '@asteasolutions/zod-to-openapi';
import { z } from 'zod';
import { STELLAR_PUBKEY_PATTERN, AMOUNT_PATTERN, AMOUNT_7DP_PATTERN } from '@/lib/patterns';
import { ExecutionSlaReportSchema } from '@/lib/reputation/execution-sla';
import { API_SCOPES } from '@/lib/auth/api-keys';

extendZodWithOpenApi(z);

export const registry = new OpenAPIRegistry();

registry.registerComponent('securitySchemes', 'adminKey', {
  type: 'apiKey',
  in: 'header',
  name: 'x-admin-key',
  description: 'Server-side ADMIN_SECRET_KEY. Operator only.',
});

registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  description: 'CRON_SECRET. Vercel Cron and the operator only.',
});

registry.registerComponent('securitySchemes', 'callerKey', {
  type: 'http',
  scheme: 'bearer',
  description:
    'Caller API key (sik_…) or a short-lived caller token. Optional on public routes: anonymous calls are served at the anonymous tier.',
});

registry.registerComponent('securitySchemes', 'adminKey', {
  type: 'apiKey',
  in: 'header',
  name: 'x-admin-key',
  description: 'Server-side ADMIN_SECRET_KEY. Operator only.',
});

registry.registerComponent('securitySchemes', 'bearerAuth', {
  type: 'http',
  scheme: 'bearer',
  description: 'CRON_SECRET. Vercel Cron and the operator only.',
});

registry.registerComponent('securitySchemes', 'callerKey', {
  type: 'http',
  scheme: 'bearer',
  description:
    'Caller API key (sik_…) or a short-lived caller token. Optional on public routes: anonymous calls are served at the anonymous tier.',
});

// ─── Reusable param helpers ─────────────────────────────────────────────────

const CorridorPathParam = z.string().openapi({
  param: { name: 'corridor', in: 'path' },
  example: 'usdc-ngn',
  description: 'Corridor ID (e.g. usdc-ngn, usdc-kes)',
});

const AnchorPathParam = z.string().openapi({
  param: { name: 'anchor', in: 'path' },
  example: 'cowrie',
  description: 'Anchor ID from the registry',
});

const AmountQueryParam = z
  .string()
  .optional()
  .openapi({
    param: { name: 'amount', in: 'query' },
    example: '100',
    description: 'Amount to convert (positive decimal)',
  });

const CorridorQueryParam = z
  .string()
  .optional()
  .openapi({
    param: { name: 'corridor', in: 'query' },
    example: 'usdc-ngn',
    description: 'Filter by corridor ID',
  });

const WindowQueryParam = z
  .string()
  .optional()
  .openapi({
    param: { name: 'window', in: 'query' },
    example: '30d',
    description: 'Time window (7d, 30d, 90d)',
  });

// ─── Schemas ─────────────────────────────────────────────────────────────────

const OfframpIntentSchema = registry.register(
  'OfframpIntent',
  z.object({
    anchorId: z.string().min(1),
    corridorId: z.string().min(1),
    amount: z.string().regex(AMOUNT_7DP_PATTERN),
    publicKey: z.string().regex(STELLAR_PUBKEY_PATTERN),
  })
);

const SignedIntentEnvelopeSchema = registry.register(
  'SignedIntentEnvelope',
  z.object({
    intent: OfframpIntentSchema,
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    signature: z.string().min(1),
    publicKey: z.string().regex(STELLAR_PUBKEY_PATTERN),
  })
);

registry.register(
  'IntentV1',
  z.object({
    id: z.string().min(1),
    from: z.string().min(1).describe('Source asset identifier (e.g. "stellar:USDC:GA5...")'),
    to: z.string().min(1).describe('Destination fiat identifier (e.g. "iso4217:NGN")'),
    amount: z.string().regex(AMOUNT_PATTERN),
    floor: z.string().regex(AMOUNT_PATTERN),
    deadline: z.string().describe('RFC 3339 datetime after which the intent must not execute'),
    recipient: z.string().min(1),
    nonce: z
      .string()
      .regex(/^[0-9a-f]{32}$/i)
      .describe('128-bit random hex for replay protection'),
    metadata: z.record(z.string(), z.unknown()).optional(),
  })
);

const OfframpRouteSchema = registry.register(
  'OfframpRoute',
  z.object({
    anchorId: z.string(),
    anchorDomain: z.string(),
    corridorId: z.string(),
    estimatedFee: z.string(),
    estimatedReceived: z.string(),
  })
);

const OfframpIntentResponseSchema = registry.register(
  'OfframpIntentResponse',
  z.object({
    route: OfframpRouteSchema,
    unsignedTx: z.string().describe('XDR-encoded unsigned Stellar transaction'),
    quoteId: z.string().describe('Hex-encoded SHA-256 quote identifier'),
  })
);

const ApiErrorSchema = registry.register(
  'ApiError',
  z.object({
    code: z.string().describe('Machine-readable error code'),
    message: z.string().describe('Human-readable error description'),
    retryAfter: z
      .number()
      .optional()
      .describe('Seconds until the client may retry. Only present for code === "RATE_LIMITED"'),
  })
);

const IntentRequestSchema = registry.register(
  'IntentRequest',
  z.object({
    type: z.literal('offramp'),
    sourceAsset: z.string().min(1),
    destinationAsset: z.string().min(1),
    amount: z.string().regex(AMOUNT_PATTERN),
    sender: z.string().min(1).describe('Stellar public key of the sender'),
    recipient: z.string().min(1).describe('Destination address for the payout'),
    nonce: z
      .string()
      .regex(/^[0-9a-f]{32}$/i)
      .optional()
      .describe('128-bit random hex, required for replay protection when the intent is signed'),
    deadline: z
      .string()
      .optional()
      .describe(
        'RFC 3339 datetime after which the intent must not execute; required when the intent is signed'
      ),
  })
);

const anchorNetworkField = z
  .enum(['mainnet', 'testnet'])
  .describe(
    'Network the anchor operates on. Records about mainnet anchors and testnet anchors are never mixed.'
  );

const networkQueryParam = z
  .enum(['mainnet', 'testnet'])
  .optional()
  .describe('Network to return. Defaults to mainnet; testnet rows are never returned without it.');

const AnchorHealthResponseSchema = registry.register(
  'AnchorHealthResponse',
  z.object({
    anchorId: z.string().describe('Unique anchor identifier'),
    network: anchorNetworkField,
    status: z
      .enum(['ok', 'fail', 'unknown', 'stale'])
      .describe(
        'Current health status: ok, fail, unknown (never checked), or stale (last check >24h ago)'
      ),
    consecutiveFailures: z.number().describe('Consecutive nightly validation failures'),
    degraded: z
      .boolean()
      .describe('True when anchor is auto-flagged degraded after repeated failures'),
    lastCheckedAt: z
      .string()
      .nullable()
      .describe('ISO timestamp of the last nightly check, or null if never checked'),
    lastError: z
      .string()
      .nullable()
      .describe('Failure reason from the last check, or null on success'),
    stale: z.boolean().describe('True when the last probe is older than 24 hours'),
    switchedOff: z
      .boolean()
      .describe(
        'True when the anchor is switched off and its health checks are too. It is then stale by design: the other fields are its last real check, kept as a record and no longer refreshed'
      ),
  })
);

// Suppress unused-variable warnings — schemas are referenced only via the registry
void SignedIntentEnvelopeSchema;

const AnchorRateSchema = registry.register(
  'AnchorRate',
  z.object({
    anchorId: z.string(),
    anchorName: z.string(),
    corridorId: z.string(),
    fee: z.string(),
    feeType: z.string(),
    exchangeRate: z.string(),
    totalReceived: z.string(),
    updatedAt: z.string(),
    source: z.string(),
    expiresAt: z.string().optional(),
    quoteId: z.string().optional(),
    unverifiedPayout: z.boolean().optional(),
    marketDeviationBps: z
      .number()
      .int()
      .optional()
      .describe('Signed basis points of exchangeRate against the reference mid'),
    marketReferenceRate: z
      .number()
      .optional()
      .describe('Fiat per unit of the sold asset used as the reference mid'),
    offMarket: z
      .boolean()
      .optional()
      .describe(
        'True when the quote is more than 20% from the reference mid; such a rate is never bestRateId'
      ),
    quoteRejected: z
      .string()
      .optional()
      .describe(
        "Why the anchor's own quote was refused; the row is then an estimate and never bestRateId"
      ),
    settleP95Ms: z.number().optional(),
    settleSampleSize: z.number().int().optional(),
  })
);

const RateComparisonSchema = registry.register(
  'RateComparison',
  z.object({
    corridorId: z.string(),
    rates: z.array(AnchorRateSchema),
    pending: z.boolean(),
    bestRateId: z.string().nullable(),
    errors: z
      .array(z.object({ anchorId: z.string(), anchorName: z.string(), reason: z.string() }))
      .optional(),
  })
);

const DepositRateSchema = registry.register(
  'DepositRate',
  z.object({
    anchorId: z.string(),
    anchorName: z.string(),
    corridorId: z.string(),
    asset: z
      .string()
      .describe('SEP-38 identifier of the credited asset: stellar:CODE:ISSUER or stellar:native'),
    fiatAmount: z.number().describe("Fiat the user pays, in units of the corridor's fiat currency"),
    fee: z
      .number()
      .nullable()
      .describe('Flat fee in units of the credited asset; null when none is published'),
    feeType: z.string(),
    exchangeRate: z
      .number()
      .nullable()
      .describe('Effective asset credited per 1 fiat unit, net of fees; null when unreachable'),
    totalReceived: z.number().nullable(),
    minAmount: z
      .number()
      .optional()
      .describe("Deposit lower bound from the anchor's SEP-24 /info, in asset units"),
    maxAmount: z
      .number()
      .optional()
      .describe("Deposit upper bound from the anchor's SEP-24 /info, in asset units"),
    source: z.enum(['sep38', 'sep24-fee', 'unavailable']),
    referenceSource: z
      .string()
      .optional()
      .describe('Names the reference price behind the estimate'),
    updatedAt: z.string(),
  })
);

const DepositRateComparisonSchema = registry.register(
  'DepositRateComparison',
  z.object({
    corridorId: z.string(),
    direction: z.literal('deposit'),
    rates: z.array(DepositRateSchema),
    bestRateId: z.string(),
    errors: z.array(z.object({ anchorId: z.string(), anchorName: z.string(), reason: z.string() })),
  })
);

const DisputeRecordSchema = registry.register(
  'DisputeRecord',
  z.object({
    id: z.string(),
    ref: z.string(),
    intentHash: z.string(),
    publicKey: z.string(),
    anchorId: z.string(),
    reason: z.string(),
    category: z.string(),
    level: z.string(),
    levelDeadline: z.string(),
    disputed: z.boolean(),
    createdAt: z.string(),
  })
);

const DisputeAdminSchema = registry.register(
  'DisputeAdmin',
  z.object({
    id: z.string(),
    intentHash: z.string(),
    publicKey: z.string(),
    anchorId: z.string(),
    reason: z.string(),
    status: z.enum(['open', 'accepted', 'rejected']),
    createdAt: z.string(),
    resolvedAt: z.string().nullable(),
    category: z.string(),
    level: z.string(),
    levelDeadline: z.string(),
    subjectKind: z.string(),
    subjectRef: z.string().nullable(),
    appealedAt: z.string().nullable(),
  })
);

const AdjudicationEntrySchema = registry.register(
  'AdjudicationEntry',
  z.object({
    seq: z.number().int().describe('1-based sequential entry number in the hash chain'),
    disputeRef: z.string().describe('Public dispute reference identifier'),
    anchorId: z.string().describe('Identifier of the anchor involved'),
    category: z
      .string()
      .describe(
        'Dispute category (e.g. wrong_amount, not_received, delayed, wrong_account, refund_missing, other)'
      ),
    level: z.string().describe('Dispute ladder level (e.g. anchor, review, appeal)'),
    action: z
      .string()
      .describe('Adjudication action (filed, escalated, accepted, rejected, appealed)'),
    rationale: z.string().describe('Public rationale for the decision'),
    decidedAt: z.string().describe('ISO 8601 timestamp of when the action was decided'),
    prevHash: z.string().describe('SHA-256 hash of previous entry or 64 zeros for genesis'),
    entryHash: z.string().describe('SHA-256 hash of this entry canonical representation'),
  })
);

const AdjudicationSummarySchema = registry.register(
  'AdjudicationSummary',
  z.object({
    filed: z.number().int().describe('Total number of distinct disputes filed'),
    resolved: z.number().int().describe('Total number of resolved disputes (accepted or rejected)'),
    accepted: z.number().int().describe('Number of disputes accepted'),
    rejected: z.number().int().describe('Number of disputes rejected'),
    open: z.number().int().describe('Number of disputes currently open'),
    appealed: z.number().int().describe('Number of disputes with at least one appeal action'),
  })
);

const AdjudicationLogResponseSchema = registry.register(
  'AdjudicationLogResponse',
  z.object({
    entries: z.array(AdjudicationEntrySchema).describe('Adjudication entries matching the query'),
    head: z
      .object({
        seq: z.number().int(),
        entryHash: z.string(),
      })
      .nullable()
      .describe('Latest entry in the adjudication log, or null if empty'),
    verification: z
      .object({
        ok: z.boolean(),
        length: z.number().int().optional(),
        head: z.string().optional(),
        brokenAtSeq: z.number().int().optional(),
        reason: z.string().optional(),
      })
      .describe('Hash chain verification result across all entries'),
    summary: AdjudicationSummarySchema.describe('Summary statistics across all disputes'),
    hashFormat: z
      .string()
      .describe('Canonical hash format descriptor, e.g. stellar-intel/adjudication/v1'),
  })
);

const LeaderboardEntrySchema = registry.register(
  'LeaderboardEntry',
  z.object({
    anchor_id: z.string(),
    network: anchorNetworkField,
    composite: z.number(),
    fill_rate: z.number(),
    settle_p50: z.number(),
    slippage_p50: z.number(),
    n: z.number(),
    onChain: z.any().nullable(),
  })
);

const LeaderboardResponseSchema = registry.register(
  'LeaderboardResponse',
  z.object({
    leaderboard: z.array(LeaderboardEntrySchema),
    corridor: z.string().nullable(),
    generatedAt: z.string(),
  })
);

const PublisherHealthSchema = registry.register(
  'PublisherHealth',
  z.object({
    lastRun: z.string().nullable(),
    lastBatchSize: z.number().nullable(),
    lastError: z.string().nullable(),
    staleSinceMs: z.number().nullable(),
  })
);

const SlippageComplianceSchema = registry.register(
  'SlippageCompliance',
  z.object({
    window: z
      .union([z.literal(30), z.literal(90), z.literal('all')])
      .describe('Evaluation window in days or "all"'),
    eligibleIntents: z.number().int().describe('Total withdraw intents settled in the window'),
    breaches: z.number().int().describe('Total slippage breaches detected in the window'),
    verifiedBreaches: z.number().int().describe('Total verified breaches in the window'),
    compliancePct: z
      .number()
      .nullable()
      .describe(
        'Percentage of withdraws meeting slippage floor (0-100), null if eligibleIntents is 0'
      ),
    gate: z
      .object({
        targetPct: z.number().describe('Target compliance percentage required to pass gate (99.0)'),
        minIntents: z.number().int().describe('Minimum number of eligible intents required (100)'),
        met: z.boolean().describe('Whether the release gate criteria are met'),
      })
      .describe('V3 release gate compliance criteria'),
  })
);

const MetricsSnapshotSchema = registry.register(
  'MetricsSnapshot',
  z.object({
    intents: z.object({
      success: z.number(),
      errorTotal: z.number(),
      errors: z.record(z.string(), z.number()),
    }),
    anchorLatency: z.record(
      z.string(),
      z.object({
        p50Ms: z.number(),
        p95Ms: z.number(),
        sampleCount: z.number(),
      })
    ),
    ratesCache: z.object({ hits: z.number(), misses: z.number() }),
    publisherHealth: PublisherHealthSchema,
    slippageCompliance: SlippageComplianceSchema.nullable().describe(
      'Slippage compliance metrics for 30-day window, or null if store is unavailable'
    ),
  })
);

const RefundAckPaymentSchema = registry.register(
  'RefundAckPayment',
  z.object({
    id: z.string().min(1).max(128).describe('Payment identifier'),
    idType: z.enum(['stellar', 'external']).describe('Type of payment identifier'),
    amount: z.string().regex(AMOUNT_PATTERN).max(40).describe('Amount refunded in this payment'),
  })
);

const RefundAckPayloadSchema = registry.register(
  'RefundAckPayload',
  z.object({
    type: z.literal('refund-ack').describe('Payload type discriminator'),
    version: z.literal(1).describe('Payload format version'),
    intentHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe('64-hex SHA-256 intent hash'),
    anchorId: z.string().min(1).max(64).describe('Anchor identifier'),
    account: z
      .string()
      .regex(STELLAR_PUBKEY_PATTERN)
      .describe('Stellar public key of acknowledging user'),
    amountRefunded: z.string().regex(AMOUNT_PATTERN).max(40).describe('Total amount refunded'),
    refundFee: z.string().regex(AMOUNT_PATTERN).max(40).describe('Total refund fee deducted'),
    payments: z.array(RefundAckPaymentSchema).max(20).describe('Individual refund payments'),
  })
);

const RefundAckRequestBodySchema = registry.register(
  'RefundAckRequestBody',
  z.object({
    ack: RefundAckPayloadSchema,
    signature: z
      .string()
      .min(1)
      .max(256)
      .describe('Cryptographic signature over the canonical refund-ack payload hash'),
  })
);

const RefundAckResponseSchema = registry.register(
  'RefundAckResponse',
  z.object({
    id: z.string().describe('Refund case identifier'),
    intentHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe('Intent hash for the refund case'),
    status: z.literal('acknowledged').describe('Status of the refund case'),
    acknowledgedAt: z.string().describe('ISO 8601 timestamp when acknowledged'),
    onChainCheck: z
      .enum(['verified', 'mismatch', 'unverifiable'])
      .nullable()
      .describe('On-chain verification status'),
  })
);

// Suppress unused-variable warnings
void SignedIntentEnvelopeSchema;
void AnchorRateSchema;
void DisputeRecordSchema;
void DisputeAdminSchema;
void AdjudicationEntrySchema;
void AdjudicationSummarySchema;
void AdjudicationLogResponseSchema;
void LeaderboardResponseSchema;
void PublisherHealthSchema;
void MetricsSnapshotSchema;
void RefundAckRequestBodySchema;
void RefundAckResponseSchema;

// ─── Route registrations ─────────────────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/rates/{corridor}',
  summary: 'Get live rates for a corridor',
  description:
    'Returns live SEP-38 firm quotes (with SEP-24/SEP-6 fallback) for every integrated anchor serving the given corridor. Results are cached for 15 seconds.',
  tags: ['Rates'],
  request: {
    params: z.object({ corridor: CorridorPathParam }),
    query: z.object({
      amount: AmountQueryParam,
      forceRefresh: z
        .string()
        .optional()
        .openapi({ param: { name: 'forceRefresh', in: 'query' }, description: 'Bypass cache' }),
    }),
  },
  responses: {
    200: {
      description: 'Rate comparison for the corridor',
      content: { 'application/json': { schema: RateComparisonSchema } },
    },
    400: {
      description: 'Unknown corridor or invalid amount',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/deposit-rates/{corridor}',
  summary: 'Get indicative deposit (on-ramp) estimates for a corridor',
  description:
    'Returns per-anchor SEP-24 deposit estimates for the given corridor: fiat in, asset credited net of published fees, with per-anchor failures isolated into `errors`. ' +
    'Every figure is indicative; the anchor sets the firm conversion inside its interactive deposit flow.',
  tags: ['Rates'],
  request: {
    params: z.object({ corridor: CorridorPathParam }),
    query: z.object({
      amount: z
        .string()
        .optional()
        .openapi({
          param: { name: 'amount', in: 'query' },
          example: '150000',
          description: 'Fiat amount to deposit (positive decimal); defaults to 100',
        }),
      asset: z
        .string()
        .optional()
        .openapi({
          param: { name: 'asset', in: 'query' },
          example: 'stellar:USDC:GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN',
          description: "SEP-38 asset identifier to credit; defaults to the corridor's asset",
        }),
    }),
  },
  responses: {
    200: {
      description: 'Deposit estimates for the corridor',
      content: { 'application/json': { schema: DepositRateComparisonSchema } },
    },
    400: {
      description: 'Unknown corridor or invalid amount',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    502: {
      description: 'The deposit estimate could not be computed',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/intent/offramp',
  summary: 'Submit an off-ramp intent',
  description:
    'Resolves an anchor route for the given asset corridor, builds an unsigned Stellar payment transaction, and returns a quote ID. ' +
    'Every response carries an `API-Version` header and `X-RateLimit-Limit` / `X-RateLimit-Remaining` / `X-RateLimit-Reset` headers. ' +
    'Send an `Idempotency-Key` header to safely retry: a repeated key within 24h replays the original response ' +
    '(flagged with `Idempotency-Replayed: true`) instead of re-executing the request. Only 200 and 400 responses are cached under a key; ' +
    'a 500 is never cached, so a retry with the same key will try again.',
  tags: ['Intent'],
  request: {
    headers: z.object({
      'Idempotency-Key': z
        .string()
        .optional()
        .describe(
          'Client-generated key. A repeated value within 24h replays the original response.'
        ),
    }),
    body: {
      required: true,
      content: { 'application/json': { schema: IntentRequestSchema } },
    },
  },
  responses: {
    201: {
      description: 'Route resolved and unsigned transaction built',
      content: { 'application/json': { schema: OfframpIntentResponseSchema } },
    },
    400: {
      description: 'Validation error or no route found',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    500: {
      description: 'Transaction build failure',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/anchors/{id}/health',
  summary: 'Get anchor health status',
  description:
    "Returns the anchor's current health status, last-probe timestamp, and score breakdown. Returns 'unknown' or 'stale' when probes haven't run recently — honest degradation rather than fabricated data. Required scope: quotes:read.",
  tags: ['Anchors'],
  security: [{}, { callerKey: [] }],
  request: {
    params: z.object({
      id: z.string().min(1).describe('Anchor identifier (e.g. moneygram, cowrie, anclap)'),
    }),
    query: z.object({ network: networkQueryParam }),
  },
  responses: {
    200: {
      description: 'Anchor health status',
      content: { 'application/json': { schema: AnchorHealthResponseSchema } },
    },
    400: {
      description: 'Invalid anchor ID or `network` value',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Anchor not found on the requested network',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limit exceeded',
      content: {
        'application/json': {
          schema: z.object({
            error: z.string(),
            retryAfter: z.number(),
          }),
        },
      },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/anchors/{id}/badge.svg',
  summary: 'Embeddable anchor status badge (SVG)',
  description:
    'A small SVG badge with the anchor name, its status and the date of the last check, for an anchor or wallet to show on its own page or README. Status is `working` (last nightly check passed and is under 48 hours old), `degraded` (last check failed), `down` (the anchor is flagged degraded after repeated failures) or `unknown` (no entry, or the last check is missing or older than 48 hours). It reads the nightly health ledger, the same source as `/api/v1/anchors/{id}/health`, and is not the on-chain record status. Served as `image/svg+xml` with `nosniff` and a restrictive Content-Security-Policy, so it is safe as an `<img src>`. Embed: `![status](https://stellar-intel.vercel.app/api/v1/anchors/cowrie/badge.svg)`. An unknown id returns a 404 badge reading "unknown anchor". No authentication.',
  tags: ['Anchors'],
  security: [{}],
  request: {
    params: z.object({
      id: z.string().min(1).describe('Anchor identifier (e.g. moneygram, cowrie, anclap)'),
    }),
  },
  responses: {
    200: {
      description: 'The status badge',
      content: { 'image/svg+xml': { schema: z.string() } },
    },
    404: {
      description: 'Unknown anchor: a badge reading "unknown anchor"',
      content: { 'image/svg+xml': { schema: z.string() } },
    },
    429: {
      description: 'Rate limit exceeded',
      content: { 'text/plain': { schema: z.string() } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/anchors/{id}/price-history',
  summary: 'Get anchor SEP-38 price history',
  description:
    'Returns recorded SEP-38 price observations for an anchor corridor, downsampled to at most 500 points (evenly spaced; first and last retained). Required scope: quotes:read.',
  tags: ['Anchors'],
  security: [{}, { callerKey: [] }],
  request: {
    params: z.object({
      id: z.string().min(1).describe('Anchor identifier'),
    }),
    query: z.object({
      corridor: z
        .string()
        .optional()
        .openapi({
          param: { name: 'corridor', in: 'query' },
          description: 'Corridor id served by the anchor (default: first corridor)',
        }),
      days: z.coerce
        .number()
        .int()
        .min(1)
        .max(90)
        .optional()
        .openapi({
          param: { name: 'days', in: 'query' },
          description: 'Lookback window in days, 1–90 (default 7)',
          example: 7,
        }),
    }),
  },
  responses: {
    200: {
      description: 'Price history series',
      content: {
        'application/json': {
          schema: z.object({
            anchorId: z.string(),
            corridor: z.string(),
            points: z.array(
              z.object({
                observedAt: z.string(),
                price: z.string(),
                totalPrice: z.string(),
                source: z.string(),
                referenceMid: z
                  .string()
                  .nullable()
                  .describe('Market reference rate stored with the sample, or null'),
                deviationBps: z
                  .number()
                  .nullable()
                  .describe(
                    'Signed basis points of the fiat received per unit sold, fees included, against the reference mid at that moment; negative means below market; null when no reference was stored'
                  ),
              })
            ),
          }),
        },
      },
    },
    400: {
      description: 'Invalid params or corridor not served',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Unknown anchor',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limit exceeded',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    503: {
      description: 'Quote store unavailable',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});
const OnrampQuoteRateSchema = z.object({
  anchorId: z.string(),
  anchorName: z.string(),
  corridorId: z.string(),
  asset: z.string().describe('SEP-38 identifier of the credited asset'),
  fiatAmount: z.number().describe('Fiat the user pays'),
  fee: z.number().nullable().describe('Flat fee in units of the credited asset'),
  feeType: z.enum(['flat', 'percent', 'combined']),
  exchangeRate: z.number().nullable().describe('Asset credited per 1 fiat unit, net of fees'),
  totalReceived: z.number().nullable(),
  assetAmount: z
    .number()
    .optional()
    .describe('Asset units the fiat buys before fees; the figure minAmount/maxAmount apply to'),
  minAmount: z.number().optional().describe('Anchor deposit minimum, in asset units'),
  maxAmount: z.number().optional().describe('Anchor deposit maximum, in asset units'),
  source: z.enum(['sep38', 'sep24-fee', 'unavailable']),
  referenceSource: z.string().optional(),
  updatedAt: z.string().describe('ISO 8601 timestamp'),
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/onramp/quote',
  summary: 'Get indicative deposit (on-ramp) quotes',
  description:
    'Returns an indicative estimate per anchor for depositing a fiat amount into a Stellar asset. SEP-24 publishes deposit fees but the anchor sets the final conversion inside its interactive deposit window, so every figure is an estimate. Required scope: quotes:read.',
  tags: ['On-ramp'],
  security: [{}, { callerKey: [] }],
  request: {
    query: z.object({
      corridor: z.string().openapi({
        param: { name: 'corridor', in: 'query' },
        description: 'Corridor id, for example usdc-ngn',
        example: 'usdc-ngn',
      }),
      amount: z.string().openapi({
        param: { name: 'amount', in: 'query' },
        description: 'Fiat amount to deposit: a positive decimal with at most 7 decimal places',
        example: '10000',
      }),
      asset: z
        .string()
        .optional()
        .openapi({
          param: { name: 'asset', in: 'query' },
          description: 'Restrict rows to one SEP-38 asset (stellar:CODE:ISSUER)',
        }),
      type: z
        .enum(['bank_account', 'cash', 'mobile_money'])
        .optional()
        .openapi({
          param: { name: 'type', in: 'query' },
          description: 'Funding method (default bank_account)',
        }),
    }),
  },
  responses: {
    200: {
      description: 'Deposit estimates per anchor',
      content: {
        'application/json': {
          schema: z.object({
            corridorId: z.string(),
            direction: z.literal('deposit'),
            rates: z.array(OnrampQuoteRateSchema),
            bestRateId: z.string(),
            errors: z.array(
              z.object({ anchorId: z.string(), anchorName: z.string(), reason: z.string() })
            ),
            indicative: z.literal(true),
            disclaimer: z.string(),
          }),
        },
      },
    },
    400: {
      description: 'Unknown corridor or invalid amount, asset or type',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limit exceeded',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    502: {
      description: 'Anchor rate lookup failed',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/anchors/{id}/quote-gap',
  summary: 'Get how far an anchor lands from the rate it quoted',
  description:
    'Signed gap between the rate shown before execution and the rate that landed, over completed, ' +
    'undisputed withdrawals in the window. Negative means users received less than quoted. ' +
    'Stands in for SEP-38 firm quotes, which most anchors do not offer. Null statistics mean no samples. Required scope: quotes:read.',
  tags: ['Anchors'],
  security: [{}, { callerKey: [] }],
  request: {
    params: z.object({
      id: z.string().min(1).describe('Anchor identifier'),
    }),
    query: z.object({
      window: z.coerce
        .number()
        .optional()
        .openapi({
          param: { name: 'window', in: 'query' },
          description: 'Lookback window in days: 7, 30 or 90 (default 30)',
          example: 30,
        }),
    }),
  },
  responses: {
    200: {
      description: 'Quote-gap statistics',
      content: {
        'application/json': {
          schema: z.object({
            anchorId: z.string(),
            basis: z.string().describe('How the rates being compared are defined'),
            sampleCount: z.number().int(),
            meanGapPct: z.number().nullable().describe('Mean signed gap, percent'),
            p50GapPct: z.number().nullable().describe('Median signed gap, percent'),
            p95AbsGapPct: z.number().nullable().describe('95th percentile of the absolute gap'),
            worseCount: z.number().int().describe('Transactions that landed below the quote'),
            betterCount: z.number().int().describe('Transactions that landed above the quote'),
            windowDays: z.union([z.literal(7), z.literal(30), z.literal(90)]),
          }),
        },
      },
    },
    400: {
      description: 'Invalid window',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Unknown anchor',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limit exceeded',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    503: {
      description: 'Reputation store unavailable',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/sep38/readiness',
  summary: 'Get SEP-38 firm-quote readiness per anchor',
  description:
    'For each registered anchor: whether the operator declares SEP-38, whether its stellar.toml ' +
    'advertises a quote server, whether that server’s /info answers, and whether it lists the ' +
    'anchor’s registered asset. Checked live and cached for ten minutes. Required scope: quotes:read.',
  tags: ['Anchors'],
  security: [{}, { callerKey: [] }],
  responses: {
    200: {
      description: 'Readiness per anchor',
      content: {
        'application/json': {
          schema: z.object({
            anchors: z.array(
              z.object({
                anchorId: z.string(),
                declared: z.boolean().describe('The operator declares SEP-38 support'),
                quoteServer: z.string().nullable().describe('ANCHOR_QUOTE_SERVER from the toml'),
                infoReachable: z.boolean(),
                assets: z.array(z.string()).describe('SEP-38 asset identifiers listed'),
                sellsRegisteredAsset: z.boolean(),
                error: z.string().nullable(),
                checkedAt: z.string(),
              })
            ),
            generatedAt: z.string(),
          }),
        },
      },
    },
    429: {
      description: 'Rate limit exceeded',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/{anchor}',
  summary: 'Get anchor reputation',
  description:
    'Returns reputation data for a specific anchor. When a corridor query param is provided, returns per-corridor aggregates for 7/30/90-day windows. Without it, returns scorecards.',
  tags: ['Reputation'],
  request: {
    params: z.object({ anchor: AnchorPathParam }),
    query: z.object({
      corridor: CorridorQueryParam,
    }),
  },
  responses: {
    200: {
      description: 'Anchor reputation data',
      content: {
        'application/json': {
          schema: z.object({
            anchorId: z.string(),
            scorecards: z.any().optional(),
            windows: z.any().optional(),
            corridor: z.string().optional(),
            fetchedAt: z.string().optional(),
          }),
        },
      },
    },
    400: {
      description: 'Missing anchor param',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/{anchor}/history',
  summary: 'Get anchor history',
  description:
    'Returns bucketed outcome history for a specific anchor over a configurable time window.',
  tags: ['Reputation'],
  request: {
    params: z.object({ anchor: AnchorPathParam }),
    query: z.object({ window: WindowQueryParam }),
  },
  responses: {
    200: {
      description: 'Bucketed history data',
      content: { 'application/json': { schema: z.any() } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Unknown anchor',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/leaderboard',
  summary: 'Get reputation leaderboard',
  description:
    'Returns a ranked list of all anchors by composite reputation score. Optionally filter by corridor.',
  tags: ['Reputation'],
  request: {
    query: z.object({ corridor: CorridorQueryParam }),
  },
  responses: {
    200: {
      description: 'Leaderboard response',
      content: { 'application/json': { schema: LeaderboardResponseSchema } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/reputation/append',
  summary: 'Append outcome log row',
  description:
    'The single server-side write path for reputation outcome rows. The body must carry the ' +
    "sender's Stellar account (`publicKey`) and an Ed25519 signature by that account over " +
    '`intentHash` — raw over the 32 hash bytes, or SEP-53 over the hex string (what Freighter ' +
    '`signMessage` produces). `anchorId` must be a registered anchor and `corridor` one it ' +
    'serves. Appends are insert-only: a second POST for a known `intentHash` returns 409 and ' +
    'never changes the stored row. Rate-limited per client IP.',
  tags: ['Reputation'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            intentHash: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .openapi({ description: 'Lowercase hex SHA-256 of the canonical intent' }),
            anchorId: z.string().openapi({ example: 'cowrie' }),
            corridor: z.string().openapi({ example: 'usdc-ngn' }),
            quotedRate: z.string().regex(AMOUNT_PATTERN).openapi({ example: '1500.0' }),
            quotedAmount: z.string().regex(AMOUNT_PATTERN).openapi({ example: '100' }),
            outcome: z.enum(['completed', 'partial', 'refunded', 'expired', 'error']),
            deliveredRate: z.string().regex(AMOUNT_PATTERN).nullable().optional(),
            deliveredAmount: z.string().regex(AMOUNT_PATTERN).nullable().optional(),
            settleSeconds: z.number().int().min(0).max(7_776_000).nullable().optional(),
            stellarTransactionId: z
              .string()
              .regex(/^[0-9a-fA-F]{64}$/)
              .nullable()
              .optional(),
            publicKey: z
              .string()
              .regex(STELLAR_PUBKEY_PATTERN)
              .openapi({ description: 'The sender account that signed intentHash' }),
            signature: z
              .string()
              .openapi({ description: 'Base64 Ed25519 signature by publicKey over intentHash' }),
            minReceive: z.string().regex(AMOUNT_PATTERN).nullable().optional().openapi({
              description: 'Minimum receive floor amount signed in the outcome intent',
            }),
            outcomeIntent: z
              .object({
                type: z.literal('offramp-outcome'),
                sourceAsset: z.string(),
                destinationAsset: z.string(),
                amount: z.string(),
                sender: z.string(),
                recipient: z.string(),
                anchorId: z.string(),
                corridor: z.string(),
                transactionId: z.string(),
                minReceive: z.string(),
              })
              .optional()
              .openapi({ description: 'The exact outcome intent signed by sender' }),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Outcome appended and attested',
      content: {
        'application/json': {
          schema: z.object({
            ok: z.boolean(),
            intentHash: z.string(),
            attested: z.boolean(),
            slippage: z.enum(['not_applicable', 'met', 'breach', 'unrecorded']),
          }),
        },
      },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Missing signature, or the signature does not verify for publicKey',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'An outcome for this intentHash is already recorded',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/reputation/dispute',
  summary: 'Submit a reputation dispute',
  description:
    'Submits a dispute against an intent outcome. The request must be Ed25519-signed by the original sender.',
  tags: ['Reputation'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            intentHash: z.string(),
            publicKey: z.string(),
            signature: z.string(),
            anchorId: z.string(),
            reason: z.string(),
            category: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    201: {
      description: 'Dispute created',
      content: { 'application/json': { schema: DisputeRecordSchema } },
    },
    400: {
      description: 'Invalid request',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'Signature verification failed',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Conflict: open dispute already exists',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    422: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited (10/24h)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

export const DisputeLookupItemSchema = z.object({
  ref: z.string().describe('Public dispute reference identifier'),
  category: z.string().describe('Dispute category'),
  level: z.string().describe('Current dispute ladder level'),
  levelDeadline: z.string().describe('ISO 8601 deadline for current level'),
  status: z.enum(['open', 'accepted', 'rejected']).describe('Dispute status'),
  createdAt: z.string().describe('ISO 8601 timestamp when dispute was filed'),
  resolvedAt: z.string().nullable().describe('ISO 8601 timestamp when dispute was resolved'),
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/dispute',
  summary: 'Look up disputes for an intent',
  description:
    'Retrieves public dispute summaries for a given off-ramp intent hash. Returns newest first. Never includes personal data.',
  tags: ['Reputation'],
  request: {
    query: z.object({
      intentHash: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .openapi({
          param: { name: 'intentHash', in: 'query' },
          example: 'a'.repeat(64),
          description: 'Lowercase hex-encoded SHA-256 intent hash (64 chars)',
        }),
    }),
  },
  responses: {
    200: {
      description: 'List of disputes for the intent',
      content: {
        'application/json': {
          schema: z.object({
            disputes: z.array(DisputeLookupItemSchema),
          }),
        },
      },
    },
    422: {
      description: 'Invalid intentHash format',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

export const AppealResponseSchema = z.object({
  ref: z.string().describe('Dispute reference'),
  level: z.literal('appeal').describe('New dispute level'),
  levelDeadline: z.string().describe('ISO 8601 deadline for appeal'),
});

registry.registerPath({
  method: 'post',
  path: '/api/reputation/dispute/appeal',
  summary: 'Appeal a resolved dispute',
  description:
    'Appeals a resolved dispute (accepted or rejected) within the 14-day window. Must be signed by the original filer.',
  tags: ['Reputation'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            intentHash: z.string().regex(/^[0-9a-f]{64}$/),
            publicKey: z.string().regex(STELLAR_PUBKEY_PATTERN),
            signature: z.string(),
            ref: z.string().regex(/^[0-9a-f]{16}$/),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Appeal accepted and dispute reopened at appeal level',
      content: { 'application/json': { schema: AppealResponseSchema } },
    },
    400: {
      description: 'Invalid request body',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'Invalid signature or caller is not original filer',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Dispute not found',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Dispute not resolved or already appealed',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    410: {
      description: 'Appeal window closed (past 14 days)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    422: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/sep6/withdraw',
  summary: 'SEP-6 withdraw proxy',
  description:
    'Proxies a SEP-6 withdrawal request to the specified anchor transfer server. Runs server-side to avoid CORS issues.',
  tags: ['SEP-6'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            transferServer: z.string().url(),
            assetCode: z.string(),
            account: z.string(),
            amount: z.string().optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Anchor withdraw response (passthrough)',
      content: { 'application/json': { schema: z.any() } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    410: {
      description:
        'Withdrawals through this anchor are switched off (code WITHDRAWAL_SWITCHED_OFF)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/sep10/client-domain',
  summary: 'Co-sign a SEP-10 client_domain challenge',
  description:
    'Adds the server-held `client_domain` signature to a verified SEP-10 challenge so an anchor can attribute the session to us. ' +
    'The challenge is re-validated in full against the anchor’s published SIGNING_KEY (mainnet, sequence 0, anchor-signed, manage_data only, timebounds ≤ 24h) ' +
    'and must carry exactly one `client_domain` operation naming our domain and sourced by our signing key. This route is not a general-purpose signing oracle.',
  tags: ['SEP-10'],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            transaction: z.string().describe('Base64 SEP-10 challenge XDR from the anchor'),
            homeDomain: z
              .string()
              .describe('Home or service domain of a registered anchor the challenge is from'),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Challenge co-signed',
      content: {
        'application/json': {
          schema: z.object({
            transaction: z.string().describe('The challenge XDR with our client_domain signature'),
          }),
        },
      },
    },
    400: {
      description: 'Invalid request, unregistered anchor, or challenge failed validation',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    410: {
      description:
        'Withdrawals through this anchor are switched off (code WITHDRAWAL_SWITCHED_OFF)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    503: {
      description: 'Server client_domain signing is not configured',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/snapshot',
  summary: 'Get best-anchor snapshot',
  description:
    'Returns the best anchor per corridor for a given USDC amount. Used for the landing page teaser. Cached for 10 minutes.',
  tags: ['Rates'],
  request: {
    query: z.object({ amount: AmountQueryParam }),
  },
  responses: {
    200: {
      description: 'Best anchor snapshot',
      content: {
        'application/json': {
          schema: z.object({
            baseAmount: z.string(),
            corridors: z.array(z.object({ corridorId: z.string(), best: z.any().nullable() })),
          }),
        },
      },
    },
    400: {
      description: 'Invalid amount',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/metrics',
  summary: 'Get metrics snapshot',
  description:
    'Returns the in-process metrics snapshot including intent counters, anchor latency, and publisher health.',
  tags: ['System'],
  responses: {
    200: {
      description: 'Metrics snapshot',
      content: { 'application/json': { schema: MetricsSnapshotSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/publisher/health',
  summary: 'Get publisher health',
  description:
    'Returns the current publisher health status including last run time, batch size, and staleness.',
  tags: ['System'],
  responses: {
    200: {
      description: 'Publisher health status',
      content: { 'application/json': { schema: PublisherHealthSchema } },
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/publisher/tick',
  summary: 'Trigger publisher tick',
  description:
    'Triggers a batch of reputation outcome submissions to the Soroban oracle contract. Protected by CRON_SECRET. ' +
    'A mainnet tick is gated on 90 days of continuous probe coverage (#786); when the gate blocks, this still returns ' +
    '200 with `submitted: 0` and a `gate` object explaining the refusal, because a withheld batch is the gate working ' +
    'rather than an incident.',
  tags: ['System'],
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: 'Tick completed, or withheld by the publish gate',
      content: {
        'application/json': {
          schema: z.object({
            ok: z.boolean(),
            submitted: z.number(),
            skipped: z.number(),
            txHash: z.string().nullable(),
            corridorRatesPublished: z.number().optional(),
            gate: z
              .object({
                allowed: z.boolean(),
                reason: z.string(),
                thresholdDays: z.number().optional(),
                message: z.string().optional(),
                shortfall: z
                  .array(z.object({ anchorId: z.string(), continuousDays: z.number() }))
                  .optional(),
              })
              .optional(),
            tickedAt: z.string(),
          }),
        },
      },
    },
    401: {
      description: 'Unauthorized',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Tick already in progress',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    502: {
      description: 'There were health records to write and none was accepted; `error` says why',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/mcp',
  summary: 'MCP server (Streamable HTTP)',
  description:
    'Model Context Protocol server over the Streamable HTTP transport, so an MCP client can ' +
    'reach the off-ramp tools with a URL and nothing installed. Stateless: every request ' +
    'carries its own context and no Mcp-Session-Id is issued. The body is JSON-RPC 2.0, and ' +
    'Accept must include both application/json and text/event-stream. GET and DELETE return ' +
    '405 — this server never initiates messages, so there is no stream to open and no session ' +
    'to delete. See docs/MCP.md for the tool list and client configuration.',
  tags: ['System'],
  request: {
    body: {
      description: 'A JSON-RPC 2.0 request, e.g. an initialize handshake or tools/list.',
      content: {
        'application/json': {
          schema: z.object({
            jsonrpc: z.literal('2.0'),
            id: z.union([z.string(), z.number()]).optional(),
            method: z.string(),
            params: z.record(z.string(), z.unknown()).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'JSON-RPC result',
      content: {
        'application/json': {
          schema: z.object({
            jsonrpc: z.literal('2.0'),
            id: z.union([z.string(), z.number()]).nullable(),
            result: z.record(z.string(), z.unknown()).optional(),
            error: z.object({ code: z.number(), message: z.string() }).optional(),
          }),
        },
      },
    },
    406: { description: 'Accept header does not include text/event-stream' },
    415: { description: 'Content-Type is not application/json' },
    429: { description: 'Rate limit exceeded' },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/mcp/ping',
  summary: 'MCP health check',
  description: 'Simple health check / liveness probe for the MCP integration.',
  tags: ['System'],
  responses: {
    200: {
      description: 'OK',
      content: {
        'application/json': {
          schema: z.object({ ok: z.boolean() }),
        },
      },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/admin/disputes',
  summary: 'List disputes (admin)',
  description: 'Lists all disputes. Requires admin authentication.',
  tags: ['Admin'],
  security: [{ adminKey: [] }],
  responses: {
    200: {
      description: 'List of disputes',
      content: {
        'application/json': {
          schema: z.array(DisputeAdminSchema),
        },
      },
    },
    401: {
      description: 'Admin access required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/admin/disputes',
  summary: 'Resolve a dispute (admin)',
  description: 'Accepts or rejects a dispute. Requires admin authentication.',
  tags: ['Admin'],
  security: [{ adminKey: [] }],
  request: {
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            id: z.string(),
            action: z.enum(['accept', 'reject', 'escalate']),
            rationale: z.string().max(500).optional(),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Updated dispute',
      content: { 'application/json': { schema: DisputeAdminSchema } },
    },
    400: {
      description: 'Invalid request',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Admin access required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Dispute not found',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Conflict: dispute not open or cannot escalate',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/v1/public/scores',
  summary: 'Get public scores',
  description:
    'Returns public 30-day corridor reputation scores. Supports conditional GET with ETags.',
  tags: ['Reputation'],
  responses: {
    200: {
      description: 'Public scores array',
      content: {
        'application/json': {
          schema: z.array(
            z.object({
              anchorId: z.string(),
              corridor: z.string(),
              score30d: z.any(),
            })
          ),
        },
      },
    },
    304: {
      description: 'Not modified',
    },
    429: {
      description: 'Rate limited',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

// ─── Previously undocumented routes (#918) ───────────────────────────────────
//
// Thirteen of twenty-nine route files were absent from this registry while the
// description above claimed the hardening contract applied to "every response".
// A generated SDK built from the old spec would have covered just over half the
// API.

const RATE_LIMITED_429 = {
  description: 'Rate limited',
  content: { 'application/json': { schema: ApiErrorSchema } },
} as const;

const UNAUTHORIZED_401 = {
  description: 'Missing or invalid credentials',
  content: { 'application/json': { schema: ApiErrorSchema } },
} as const;

registry.registerPath({
  method: 'get',
  path: '/api/admin/audit/export',
  summary: 'Export audit log (admin)',
  description:
    'Export audit log events over a date range as NDJSON or CSV. Requires adminKey or callerKey with admin scope.',
  tags: ['Admin'],
  security: [{ adminKey: [] }, { callerKey: [] }],
  request: {
    query: z.object({
      from: z.string().openapi({ description: 'Start of ISO 8601 date range (inclusive)' }),
      to: z.string().openapi({ description: 'End of ISO 8601 date range (exclusive)' }),
      format: z
        .enum(['ndjson', 'csv'])
        .optional()
        .openapi({ description: 'Export format ("ndjson" or "csv", default "ndjson")' }),
      callerId: z
        .string()
        .optional()
        .openapi({ description: 'Filter by caller id (e.g. "anonymous" or "key:<16-hex>")' }),
    }),
  },
  responses: {
    200: {
      description: 'Audit log export stream',
      content: {
        'application/x-ndjson': {
          schema: z.string(),
        },
        'text/csv': {
          schema: z.string(),
        },
      },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Authentication required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'Forbidden',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/{anchor}/sla',
  summary: 'Get anchor execution SLA',
  description:
    'Returns trailing 30-day settlement SLA percentiles (nearest-rank, no trimming) for an anchor, requiring at least 30 completed samples (and 100 for p99), evaluated against breach thresholds.',
  tags: ['Reputation'],
  request: {
    params: z.object({ anchor: AnchorPathParam }),
    query: z.object({ corridor: CorridorQueryParam }),
  },
  responses: {
    200: {
      description: 'Execution SLA report',
      content: {
        'application/json': {
          schema: registry.register('ExecutionSlaReport', ExecutionSlaReportSchema),
        },
      },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Unknown anchor',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/graphql',
  summary: 'GraphQL endpoint',
  description:
    'Additive GraphQL surface over the same data the REST API serves (see docs/GRAPHQL_API.md). ' +
    'REST remains the source of truth documented here; the GraphQL schema is published separately.',
  tags: ['System'],
  responses: {
    200: {
      description: 'GraphQL result envelope',
      content: {
        'application/json': {
          schema: z.object({ data: z.any().optional(), errors: z.any().optional() }),
        },
      },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/intent',
  summary: 'Submit an intent (unversioned)',
  description:
    'Internal, unversioned intent endpoint. Prefer `POST /api/v1/intent/offramp`, which carries the ' +
    'v1 hardening contract and idempotency guarantees.',
  tags: ['Intent'],
  responses: {
    200: {
      description: 'Intent accepted',
      content: { 'application/json': { schema: OfframpIntentResponseSchema } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/v1/intent/offramp',
  summary: 'Submit an off-ramp intent (v1)',
  description:
    'The public v1 intent endpoint. Honours `Idempotency-Key`: a retried request replays the ' +
    'original response with `Idempotency-Replayed: true` rather than creating a second intent. Required scope: intents:write.',
  tags: ['Intent'],
  security: [{}, { callerKey: [] }],
  responses: {
    200: {
      description: 'Intent accepted',
      content: { 'application/json': { schema: OfframpIntentResponseSchema } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'Forbidden: insufficient scope',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

const OnrampIntentRequestSchema = registry.register(
  'OnrampIntentRequest',
  z.object({
    type: z.literal('onramp'),
    sourceAsset: z.string().min(1).describe('Fiat currency paid in, for example NGN'),
    destinationAsset: z.string().min(1).describe('Stellar asset bought, for example USDC'),
    amount: z.string().regex(AMOUNT_PATTERN).describe('Amount of sourceAsset to spend'),
    sender: z.string().min(1).describe('Payer reference on the fiat rail (not a Stellar account)'),
    destination: z.string().describe('Stellar public key credited when the deposit completes'),
    depositMethod: z.enum(['bank_transfer', 'cash', 'mobile_money', 'card']),
    memo: z.string().optional().describe('Memo for pooled-account anchors; needs memoType'),
    memoType: z.enum(['text', 'id', 'hash']).optional(),
    signature: z.string().optional().describe('Optional attestation; send with publicKey'),
    publicKey: z.string().optional().describe('Signer of the optional attestation'),
  })
);

const OnrampIntentResponseSchema = registry.register(
  'OnrampIntentResponse',
  z.object({
    route: z.object({
      anchorId: z.string(),
      anchorDomain: z.string(),
      corridorId: z.string(),
      asset: z.string().describe('SEP-38 identifier of the asset credited'),
      estimatedFee: z.string(),
      estimatedReceived: z.string(),
      indicative: z.literal(true),
    }),
    intentHash: z.string().describe('Hex-encoded SHA-256 of the canonical intent'),
    handoffUrl: z
      .string()
      .describe('Relative path into /onramp, where the interactive deposit runs in a browser'),
    unsignedChangeTrustXdr: z
      .string()
      .nullable()
      .describe('Base64 changeTrust transaction to sign, or null when a trustline already exists'),
  })
);

registry.registerPath({
  method: 'post',
  path: '/api/v1/intent/onramp',
  summary: 'Submit an on-ramp intent (v1)',
  description:
    'Routes a deposit intent to the best indicative anchor and returns the /onramp handoff URL, ' +
    'plus an unsigned changeTrust XDR when the destination account has no trustline. No anchor ' +
    'session is opened: KYC and the interactive deposit run in the browser. Honours ' +
    '`Idempotency-Key` like the off-ramp endpoint. Required scope: intents:write.',
  tags: ['Intent'],
  security: [{}, { callerKey: [] }],
  request: {
    headers: z.object({
      'Idempotency-Key': z
        .string()
        .optional()
        .describe('Client-generated key. A repeated value replays the original response.'),
    }),
    body: {
      required: true,
      content: { 'application/json': { schema: OnrampIntentRequestSchema } },
    },
  },
  responses: {
    200: {
      description: 'Route resolved',
      content: { 'application/json': { schema: OnrampIntentResponseSchema } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Attestation signature did not verify',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'Forbidden: insufficient scope',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'No anchor serves this corridor',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    422: {
      description: 'The destination account does not exist on Stellar',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
    503: {
      description: 'No deposit rate is available right now',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/health',
  summary: 'Service health (v1)',
  description:
    'Liveness and dependency status for the public v1 surface. Required scope: quotes:read.',
  tags: ['System'],
  security: [{}, { callerKey: [] }],
  responses: {
    200: {
      description: 'Health snapshot',
      content: { 'application/json': { schema: z.object({ status: z.string() }).passthrough() } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/usage',
  summary: 'Caller usage (v1)',
  description:
    "The caller's own tier, scopes, daily quota and current per-minute windows, read without spending quota on the counted buckets. Any caller may read its own usage.",
  tags: ['System'],
  responses: {
    200: {
      description: 'Usage snapshot',
      content: {
        'application/json': {
          schema: z
            .object({
              caller: z.object({
                kind: z.string(),
                keyPrefix: z.string().nullable(),
                tier: z.string(),
                scopes: z.array(z.string()),
              }),
              quota: z
                .object({
                  limit: z.number(),
                  used: z.number(),
                  resetAt: z.string(),
                })
                .nullable(),
              windows: z.array(
                z.object({ bucket: z.string(), used: z.number(), resetAt: z.string() })
              ),
            })
            .passthrough(),
        },
      },
    },
    401: UNAUTHORIZED_401,
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/status',
  summary: 'API version and deprecation status',
  description:
    'Current API version, the supported version window, and any announced deprecations — the "Status page" announcement channel in docs/VERSIONING.md.',
  tags: ['System'],
  responses: {
    200: {
      description: 'Status snapshot',
      content: {
        'application/json': {
          schema: z.object({
            version: z.string(),
            supported_versions: z.array(z.string()),
            announced_deprecations: z.array(
              z.object({
                version: z.string(),
                supersededAt: z.string(),
                sunsetAt: z.string(),
              })
            ),
          }),
        },
      },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/actuarial',
  summary: 'Actuarial progress report',
  description:
    'Progress toward statistically meaningful anchor scoring, combining settled outcomes with probe observations.',
  tags: ['Reputation'],
  responses: {
    200: {
      description: 'Actuarial progress report',
      content: { 'application/json': { schema: z.object({}).passthrough() } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/probe-coverage',
  summary: 'Probe coverage report',
  description:
    'How much probe history has accumulated per anchor, and how that compares with the 90-day ' +
    'mainnet-readiness window.',
  tags: ['Reputation'],
  responses: {
    200: {
      description: 'Probe coverage report',
      content: { 'application/json': { schema: z.object({}).passthrough() } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/sdf-export',
  summary: 'Anchor health export for the SDF Anchor Directory',
  description: 'Anchor health data in the shape SDF’s Anchor Directory consumes.',
  tags: ['Reputation'],
  responses: {
    200: {
      description: 'Export payload',
      content: { 'application/json': { schema: z.object({}).passthrough() } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/reputation/refresh',
  summary: 'Run the probe sweep',
  description:
    'Cron-triggered. Probes every registered anchor across all four dimensions and persists the ' +
    'samples. Returns 500 when a sweep probes anchors but persists nothing. Protected by CRON_SECRET.',
  tags: ['System'],
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: 'Sweep completed',
      content: {
        'application/json': {
          schema: z.object({
            ok: z.boolean(),
            refreshedAt: z.string(),
            probed: z.object({}).passthrough(),
          }),
        },
      },
    },
    401: UNAUTHORIZED_401,
    409: { description: 'A refresh is already in progress' },
    500: {
      description: 'Sweep persisted no samples',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/corridors/{corridor}/volume-savings',
  summary: 'Get cumulative volume and fees saved for a corridor',
  description:
    'Reads the on-chain volume/savings oracle for one corridor: cumulative USDC routed, USDC ' +
    'saved against the baseline rate, and the settlement count behind both. Amounts are ' +
    'microUSDC. Served from the contract, so the aggregate is checkable without trusting this ' +
    "app's own database. Zeroes are returned when the corridor has no on-chain entry yet. Required scope: quotes:read.",
  tags: ['Rates'],
  security: [{}, { callerKey: [] }],
  request: {
    params: z.object({
      corridor: z.string().min(1).describe('Corridor identifier (e.g. usdc-ngn)'),
    }),
  },
  responses: {
    200: {
      description: 'Cumulative volume and savings',
      content: {
        'application/json': {
          schema: z.object({
            corridor: z.string(),
            volumeUsdc: z.number(),
            savingsUsdc: z.number(),
            settlementCount: z.number(),
            updatedAt: z.number(),
          }),
        },
      },
    },
    400: {
      description: 'Invalid corridor ID',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
    500: {
      description: 'Oracle read failed',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const CorridorReferenceSchema = registry.register(
  'CorridorReference',
  z.object({
    corridor: z.string().describe('Corridor identifier (e.g. usdc-brl)'),
    sellAsset: z.string().describe("SEP-38 identifier of the corridor's sold asset"),
    fiat: z.string().describe('ISO 4217 code of the payout currency'),
    price: z.number().describe("Fiat units per 1 unit of the corridor's sold asset"),
    source: z
      .enum(['fx', 'sdex+fx'])
      .describe('fx = a fiat reference rate; sdex+fx = a Stellar order-book mid converted with it'),
    detail: z.string().describe('How the price was derived, in words'),
    fetchedAt: z.string().describe('When the reference was read (ISO 8601)'),
    asOfMinute: z
      .string()
      .describe('Start of the UTC minute the reference was looked up in (ISO 8601)'),
  })
);

registry.registerPath({
  method: 'get',
  path: '/api/v1/corridors/{corridor}/reference',
  summary: "Get a corridor's market reference rate",
  description:
    'The reference rate our "off market" and "fairly priced" verdicts compare anchors with, for one ' +
    'corridor: fiat per unit of the sold asset, where it came from, and when it was read. Published ' +
    'so a verdict can be checked against an independent source. Returns 502 when no reference is ' +
    'available. Required scope: quotes:read.',
  tags: ['Rates'],
  security: [{}, { callerKey: [] }],
  request: {
    params: z.object({
      corridor: z.string().min(1).describe('Corridor identifier (e.g. usdc-brl)'),
    }),
  },
  responses: {
    200: {
      description: 'The corridor reference rate',
      content: { 'application/json': { schema: CorridorReferenceSchema } },
    },
    400: {
      description: 'Invalid corridor ID',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
    502: {
      description: 'No reference rate is available right now',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const AnchorHealthLedgerArtifactSchema = registry.register(
  'AnchorHealthLedgerArtifact',
  z.object({
    network: anchorNetworkField,
    version: z
      .string()
      .describe(
        'The YYYY-MM-DD this ledger describes, taken from its own updatedAt. Two responses with the same version and network carry the same ledger.'
      ),
    requestedDate: z
      .string()
      .nullable()
      .describe('The date that was asked for, or null when the latest was asked for'),
    source: z
      .enum(['committed', 'git-history'])
      .describe(
        'committed = the file this deployment was built with (the source of truth); git-history = a past revision of that same file'
      ),
    commit: z
      .string()
      .nullable()
      .describe('Commit the ledger was read from; null for the committed file'),
    ledger: z
      .object({
        thresholdNights: z
          .number()
          .describe('Consecutive nightly failures before an anchor is flagged degraded'),
        updatedAt: z.string().nullable().describe('ISO timestamp the ledger was written'),
        anchors: z
          .record(
            z.string(),
            z.object({
              consecutiveFailures: z.number(),
              degraded: z.boolean(),
              lastCheckedAt: z.string().nullable(),
              lastStatus: z.string(),
              lastError: z.string().nullable(),
              switchedOff: z
                .boolean()
                .optional()
                .describe(
                  'true when the anchor is switched off and no longer probed: the fields above are its last real check'
                ),
            })
          )
          .describe('One health record per tracked anchor, keyed by anchor id'),
      })
      .describe(
        'The ledger from constants/anchor-health.json, with anchors limited to the requested network'
      ),
  })
);

registry.registerPath({
  method: 'get',
  path: '/api/v1/anchor-health/ledger',
  summary: 'Get the anchor health ledger for a date',
  description:
    'Publishes the nightly anchor health ledger as a dated artifact. Without `date`, returns the ' +
    'ledger this deployment was built with. With `date` (YYYY-MM-DD), returns the ledger as it ' +
    'stood on that date, resolved from the git history of `constants/anchor-health.json` — so the ' +
    'series is fetchable without cloning the repository. The committed file remains the source of ' +
    'truth; nothing is mirrored server-side. A dated response is immutable and cached as such. Required scope: quotes:read.',
  tags: ['Anchors'],
  security: [{}, { callerKey: [] }],
  request: {
    query: z.object({
      date: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}$/)
        .optional()
        .describe('Ledger date to retrieve, YYYY-MM-DD. Omit for the latest.'),
      network: networkQueryParam,
    }),
  },
  responses: {
    200: {
      description: 'The anchor health ledger for the requested date',
      content: { 'application/json': { schema: AnchorHealthLedgerArtifactSchema } },
    },
    400: {
      description: 'Malformed date or invalid `network` value',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'No ledger exists on or before the requested date',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
    502: {
      description: 'The ledger history could not be read',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const AnchorCensusRowSchema = registry.register(
  'AnchorCensusRow',
  z.object({
    domain: z.string(),
    network: anchorNetworkField,
    tier: z.enum(['routable', 'health-only', 'listed']),
    seps: z.object({
      sep6: z.boolean(),
      sep24: z.boolean(),
      sep31: z.boolean(),
      sep38: z.boolean(),
      sep10: z.boolean(),
    }),
    withdrawAssets: z.array(z.string()),
    depositAssets: z.array(z.string()),
    receiveAssets: z.array(z.string()),
    sources: z.array(z.string()),
    registeredAnchorId: z
      .string()
      .nullable()
      .describe('Matching constants/anchors.ts id, matched on home or service domain'),
    listedAnchorId: z.string().nullable(),
    listedKind: z.enum(['issuer', 'crypto-rails']).nullable(),
    capabilities: z
      .object({
        sep6: z.boolean(),
        sep10: z.boolean(),
        sep12: z.boolean(),
        sep24: z.boolean(),
        sep31: z.boolean(),
        sep38: z.boolean(),
        sep45: z.boolean(),
      })
      .nullable()
      .describe('SEP endpoints the stellar.toml advertises; null if not yet surveyed'),
    fiat: z.enum(['fiat', 'crypto-only', 'unknown']),
    fiatAssets: z.array(z.string()),
    checkedAt: z.string(),
  })
);

const AnchorCensusResponseSchema = registry.register(
  'AnchorCensusResponse',
  z.object({
    generatedAt: z.string().nullable(),
    network: anchorNetworkField,
    counts: z.object({
      routable: z.number(),
      healthOnly: z.number(),
      listed: z.number(),
      excluded: z.number(),
    }),
    rows: z.array(AnchorCensusRowSchema),
  })
);

registry.registerPath({
  method: 'get',
  path: '/api/v1/anchors/census',
  summary: 'Get the anchor census',
  description:
    'Serves the committed anchor census (constants/anchor-census-rows.json), covering every surveyed ' +
    'anchor — routable, health-only, or merely listed — not only the anchors registered for ' +
    'routing. Optionally filtered to a single tier. The survey only covers mainnet, so ' +
    '`network=testnet` returns no rows. Required scope: quotes:read.',
  tags: ['Anchors'],
  security: [{}, { callerKey: [] }],
  request: {
    query: z.object({
      tier: z
        .enum(['routable', 'health-only', 'listed'])
        .optional()
        .describe('Restrict the response to one tier. Omit for every row.'),
      fiat: z
        .enum(['fiat', 'crypto-only', 'unknown'])
        .optional()
        .describe('Restrict to anchors by what backs their currencies. Omit for every row.'),
      network: networkQueryParam,
    }),
  },
  responses: {
    200: {
      description: 'The anchor census, optionally filtered by tier',
      content: { 'application/json': { schema: AnchorCensusResponseSchema } },
    },
    400: {
      description: 'Invalid `tier`, `fiat` or `network` value',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

const AllowanceVerdictResponseSchema = registry.register(
  'AllowanceVerdict',
  z.object({
    anchorId: z.string(),
    passes: z.boolean().describe('True only when the record is clean, fresh and fairly priced'),
    reasons: z.array(
      z.object({
        code: z
          .enum([
            'ANCHOR_UNKNOWN',
            'ANCHOR_UNHEALTHY',
            'RECORD_STALE',
            'PRICE_REJECTED',
            'PRICE_OFF_MARKET',
            'PRICE_UNKNOWN',
          ])
          .describe('Why the anchor does not pass'),
        detail: z.string(),
      })
    ),
    checks: z.object({ clean: z.boolean(), fresh: z.boolean(), fairlyPriced: z.boolean() }),
    record: z
      .object({
        anchorId: z.string(),
        status: z.enum(['ok', 'degraded', 'down', 'unknown']),
        checkedAt: z.string().nullable(),
        priceDeviationBps: z.number().nullable(),
        priceCorridor: z.string().nullable(),
        quoteRejected: z.string().optional().describe("Why the anchor's own quote was refused"),
      })
      .nullable(),
    thresholds: z.object({ maxStalenessSeconds: z.number(), maxDeviationBps: z.number() }),
    evaluatedAt: z.string(),
    source: z.literal('offchain').describe('The verdict is computed off chain'),
  })
);

const CorridorAllowanceResponseSchema = registry.register(
  'CorridorAllowance',
  z.object({
    corridor: z.string(),
    evaluatedAt: z.string(),
    thresholds: z.object({ maxStalenessSeconds: z.number(), maxDeviationBps: z.number() }),
    passing: z.array(AllowanceVerdictResponseSchema),
    failing: z.array(AllowanceVerdictResponseSchema),
  })
);

registry.registerPath({
  method: 'get',
  path: '/api/v1/anchors/passing',
  summary: 'List the anchors on a corridor that pass the allowance check',
  description:
    'Which anchors on a corridor the cash-out allowance would let an agent pay now, best priced ' +
    'first, and why the others are refused. Required scope: quotes:read.',
  tags: ['Anchors'],
  security: [{}, { callerKey: [] }],
  request: {
    query: z.object({
      corridor: z.string().describe('Corridor id, e.g. usdc-brl'),
      maxStalenessSeconds: z.number().int().min(60).max(604800).optional(),
      maxDeviationBps: z.number().int().min(0).max(10000).optional(),
    }),
  },
  responses: {
    200: {
      description: 'Passing and failing anchors with reasons',
      content: { 'application/json': { schema: CorridorAllowanceResponseSchema } },
    },
    400: {
      description: 'Missing or unknown corridor, or a threshold out of range',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/disputes/log',
  summary: 'Get the public dispute adjudication log',
  description:
    'Serves the public, append-only, hash-chained dispute adjudication log, along with ' +
    'verification status and summary counts. Required scope: quotes:read.',
  tags: ['Reputation'],
  security: [{}, { callerKey: [] }],
  request: {
    query: z.object({
      afterSeq: z
        .string()
        .optional()
        .openapi({
          param: { name: 'afterSeq', in: 'query' },
          example: '0',
          description:
            'Return entries strictly after this sequence number (integer >= 0, default 0)',
        }),
      limit: z
        .string()
        .optional()
        .openapi({
          param: { name: 'limit', in: 'query' },
          example: '200',
          description: 'Maximum number of entries to return (1-500, default 200)',
        }),
    }),
  },
  responses: {
    200: {
      description: 'The adjudication log entries and chain verification',
      content: { 'application/json': { schema: AdjudicationLogResponseSchema } },
    },
    400: {
      description: 'Invalid afterSeq or limit parameters',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/reconcile-volume-savings',
  summary: 'Reconcile volume and savings against the on-chain oracle',
  description:
    'Cron-triggered. Re-derives per-corridor volume and savings from the outcome log and ' +
    'compares them against the on-chain totals, reporting any discrepancy rather than ' +
    'silently diverging. Protected by CRON_SECRET.',
  tags: ['System'],
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: 'Reconciliation completed',
      content: { 'application/json': { schema: z.object({}).passthrough() } },
    },
    401: UNAUTHORIZED_401,
    500: {
      description: 'Reconciliation failed',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/reputation/reconcile',
  summary: 'Reconcile settled outcomes against Horizon',
  description: 'Cron-triggered reconciliation of pending outcome rows. Protected by CRON_SECRET.',
  tags: ['System'],
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: 'Reconciliation completed',
      content: { 'application/json': { schema: z.object({}).passthrough() } },
    },
    401: UNAUTHORIZED_401,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/reputation/dispute-sweep',
  summary: 'Escalate overdue disputes',
  description:
    'Cron-triggered. Moves every open dispute that sat at the anchor response rung past its ' +
    '72-hour deadline to maintainer review and records the move in the public adjudication log. ' +
    'Disputes already at review or appeal are left for a human to decide. Protected by CRON_SECRET.',
  tags: ['System'],
  security: [{ bearerAuth: [] }],
  responses: {
    200: {
      description: 'Sweep completed',
      content: {
        'application/json': {
          schema: z.object({
            scanned: z.number(),
            escalated: z.number(),
          }),
        },
      },
    },
    401: UNAUTHORIZED_401,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/admin/cache/invalidate',
  summary: 'Invalidate cached rates',
  description: 'Drops cached rate comparisons for one anchor or all of them. Admin only.',
  tags: ['System'],
  security: [{ adminKey: [] }],
  responses: {
    200: {
      description: 'Cache invalidated',
      content: { 'application/json': { schema: z.object({}).passthrough() } },
    },
    401: UNAUTHORIZED_401,
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/webhooks/subscriptions',
  summary: 'List webhook subscriptions',
  description: 'Admin only. See docs/WEBHOOKS.md for the delivery and signing contract.',
  tags: ['System'],
  security: [{ adminKey: [] }],
  responses: {
    200: {
      description: 'Subscriptions',
      content: { 'application/json': { schema: z.array(z.object({}).passthrough()) } },
    },
    401: UNAUTHORIZED_401,
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/webhooks/subscriptions',
  summary: 'Create a webhook subscription',
  description:
    'Admin only. Returns the per-subscription HMAC signing secret once, at creation time.',
  tags: ['System'],
  security: [{ adminKey: [] }],
  responses: {
    201: {
      description: 'Subscription created',
      content: { 'application/json': { schema: z.object({}).passthrough() } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: UNAUTHORIZED_401,
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/webhooks/subscriptions/{id}',
  summary: 'Delete a webhook subscription',
  description: 'Admin only.',
  tags: ['System'],
  security: [{ adminKey: [] }],
  responses: {
    204: { description: 'Deleted' },
    401: UNAUTHORIZED_401,
    404: {
      description: 'Unknown subscription',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/webhooks/failures',
  summary: 'List dead-lettered webhook deliveries',
  description:
    'Admin only. Deliveries that exhausted their retries and were dead-lettered (see docs/WEBHOOKS.md).',
  tags: ['System'],
  security: [{ adminKey: [] }],
  responses: {
    200: {
      description: 'Dead-lettered deliveries',
      content: { 'application/json': { schema: z.array(z.object({}).passthrough()) } },
    },
    401: UNAUTHORIZED_401,
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/webhooks/deliveries',
  summary: 'List webhook delivery records',
  description:
    'Admin only. Returns webhook delivery records filtered by status, subscription, or event, newest first.',
  tags: ['System'],
  request: {
    query: z.object({
      status: z
        .enum(['success', 'failed', 'dead_letter'])
        .optional()
        .openapi({
          param: { name: 'status', in: 'query' },
          example: 'dead_letter',
          description: 'Filter by delivery status (success, failed, dead_letter)',
        }),
      subscriptionId: z
        .string()
        .min(1)
        .max(100)
        .optional()
        .openapi({
          param: { name: 'subscriptionId', in: 'query' },
          example: 'sub-1',
          description: 'Filter by subscription ID',
        }),
      eventId: z
        .string()
        .min(1)
        .max(100)
        .optional()
        .openapi({
          param: { name: 'eventId', in: 'query' },
          example: 'evt-1',
          description: 'Filter by event ID',
        }),
      limit: z.coerce
        .number()
        .int()
        .min(1)
        .max(500)
        .optional()
        .openapi({
          param: { name: 'limit', in: 'query' },
          example: 100,
          description: 'Maximum number of deliveries to return (1-500, default 100)',
        }),
    }),
  },
  responses: {
    200: {
      description: 'Webhook delivery records',
      content: { 'application/json': { schema: z.array(z.object({}).passthrough()) } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: UNAUTHORIZED_401,
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/webhooks/deliveries/{id}/redeliver',
  summary: 'Resend a logged webhook delivery',
  description:
    'Admin only. Sends the stored event of one logged delivery to its subscription again, with the original event `id` and idempotency key, so a consumer that already processed it de-duplicates. The attempt is logged as a new delivery record. A 202 means the attempt was made, not that the subscriber accepted it. See docs/WEBHOOKS.md.',
  tags: ['System'],
  security: [{ adminKey: [] }],
  request: {
    params: z.object({
      id: z
        .string()
        .min(1)
        .describe('Delivery record id, as listed by GET /api/webhooks/deliveries'),
    }),
  },
  responses: {
    202: {
      description: 'The delivery was attempted again and logged',
      content: {
        'application/json': {
          schema: z.object({
            redelivered: z.literal(true),
            eventId: z.string().describe('Id of the event that was resent'),
            subscriptionId: z.string().describe('Subscription it was sent to'),
          }),
        },
      },
    },
    403: {
      description: 'Missing or invalid admin key',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Unknown delivery id (`NOT_FOUND`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description:
        'The subscription no longer subscribes to the event kind (`EVENT_KIND_UNSUBSCRIBED`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    410: {
      description:
        'The event is not in the event store (`EVENT_NOT_RETAINED`), or the subscription was deleted (`SUBSCRIPTION_DELETED`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/refunds/ack',
  summary: 'Record user-signed refund acknowledgement',
  description:
    'Secured write route to record a user-signed refund acknowledgement for an owed or refunded case. ' +
    'The server validates that only the original transfer signer can acknowledge, verifies the cryptographic signature over the canonical payload hash, and confirms the refunded amount does not exceed the paid amount.',
  tags: ['Refunds'],
  request: {
    body: {
      content: {
        'application/json': {
          schema: RefundAckRequestBodySchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Refund acknowledgement recorded',
      content: {
        'application/json': {
          schema: RefundAckResponseSchema,
        },
      },
    },
    400: {
      description: 'Invalid JSON',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: UNAUTHORIZED_401,
    403: {
      description: 'Signer mismatch',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'No refund case found',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Case already acknowledged',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    422: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

const RecurringControlSchema = registry.register(
  'RecurringControl',
  z.object({
    type: z.literal('recurring-control'),
    action: z.enum(['pause', 'resume', 'cancel']),
    authorizationId: z.string().uuid(),
    sender: z.string().regex(STELLAR_PUBKEY_PATTERN),
    sourceAsset: z.string().min(1),
    destinationAsset: z.string().min(1),
    amount: z.string().regex(AMOUNT_PATTERN),
    nonce: z.string().regex(/^[0-9a-f]{32}$/),
    deadline: z.string().datetime(),
  })
);

const RecurringControlRequestBodySchema = registry.register(
  'RecurringControlRequestBody',
  z.object({
    control: RecurringControlSchema,
    signature: z.string().min(1),
    publicKey: z.string().regex(STELLAR_PUBKEY_PATTERN),
  })
);

const RecurringControlResponseSchema = registry.register(
  'RecurringControlResponse',
  z.object({
    id: z.string().uuid(),
    status: z.enum(['active', 'paused', 'cancelled']),
    state: z.object({}).passthrough(),
  })
);

registry.registerPath({
  method: 'post',
  path: '/api/recurring/{id}/control',
  summary: 'Pause, resume or cancel a standing authorization',
  description:
    'Applies a signed control message with replay protection to a standing authorization.',
  tags: ['Intent'],
  request: {
    params: z.object({
      id: z
        .string()
        .uuid()
        .openapi({
          param: { name: 'id', in: 'path' },
          description: 'Standing authorization ID (UUID)',
        }),
    }),
    body: {
      content: {
        'application/json': {
          schema: RecurringControlRequestBodySchema,
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Control action applied',
      content: {
        'application/json': {
          schema: RecurringControlResponseSchema,
        },
      },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: UNAUTHORIZED_401,
    403: {
      description: 'Forbidden - signer or terms mismatch',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Not found or standing authorization not found',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    409: {
      description: 'Invalid transition or replay detected',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    410: {
      description: 'Deadline expired',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

// ─── Spec builder ────────────────────────────────────────────────────────────

const PublicRefundCaseSchema = registry.register(
  'PublicRefundCase',
  z.object({
    id: z.string(),
    intentHash: z.string(),
    reason: z.enum([
      'anchor_refunded',
      'anchor_error_after_payment',
      'expired_after_payment',
      'slippage_breach',
    ]),
    anchorId: z.string(),
    corridor: z.string(),
    direction: z.enum(['withdraw', 'deposit']),
    amountPaid: z.string(),
    status: z.enum(['owed', 'refunded', 'acknowledged']),
    amountRefunded: z.string().nullable(),
    refundFee: z.string().nullable(),
    payments: z.array(
      z.object({
        id: z.string(),
        idType: z.enum(['stellar', 'external']),
        amount: z.string(),
        fee: z.string(),
      })
    ),
    openedAt: z.string(),
    refundedAt: z.string().nullable(),
    acknowledgedAt: z.string().nullable(),
    onChainCheck: z
      .string()
      .nullable()
      .describe('verified, mismatch or unverifiable; null when no on-chain check was made'),
  })
);

const IntentHashPathParam = z.string().openapi({
  param: { name: 'intentHash', in: 'path' },
  example: 'a3f1c2d4e5b60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90',
  description: 'Lowercase hex SHA-256 intent hash (64 characters)',
});

registry.registerPath({
  method: 'get',
  path: '/api/refunds/{intentHash}',
  summary: 'Look up refund cases for an intent',
  description:
    'Read-only lookup of the refund cases tracked for one intent, oldest first. An intent with ' +
    'no cases returns an empty list, not 404. Only non-sensitive fields are returned; the signer ' +
    'account and the acknowledgement proof are never exposed, and there is no lookup by account. ' +
    'Responses are sent with Cache-Control: no-store.',
  tags: ['Refunds'],
  request: {
    params: z.object({ intentHash: IntentHashPathParam }),
  },
  responses: {
    200: {
      description: 'Refund cases for the intent',
      content: {
        'application/json': {
          schema: z.object({
            intentHash: z.string(),
            cases: z.array(PublicRefundCaseSchema),
          }),
        },
      },
    },
    400: {
      description: 'intentHash is not a lowercase 64-character hex string',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

// ─── Slippage breaches (Issue #2106) ──────────────────────────────────────────

const SlippageOnChainEvidenceSchema = registry.register(
  'SlippageOnChainEvidence',
  z.object({
    txHash: z.string().describe('Stellar transaction hash'),
    ledger: z.number().int().describe('Ledger sequence number'),
    closedAt: z.string().describe('Ledger close time (ISO 8601)'),
    successful: z.boolean().describe('Whether transaction succeeded'),
    from: z.string().describe('Source account public key'),
    to: z.string().describe('Destination account public key'),
    assetCode: z.string().describe('Asset code transferred'),
    assetIssuer: z.string().nullable().describe('Asset issuer public key'),
    amount: z.string().describe('Amount transferred'),
    memoType: z.string().describe('Memo type'),
    memo: z.string().nullable().describe('Memo text or hash'),
  })
);

const SlippageEvidenceSchema = registry.register(
  'SlippageEvidence',
  z.object({
    v: z.literal(1).describe('Evidence schema version'),
    networkPassphrase: z.string().describe('Stellar network passphrase'),
    intentHash: z.string().describe('SHA-256 hash of the canonical intent'),
    anchorId: z.string().describe('Anchor identifier'),
    corridor: z.string().describe('Corridor identifier'),
    signerAccount: z.string().describe('Signer Stellar account public key'),
    minReceive: z.string().describe('Floor amount signed by user'),
    anchorReported: z.object({
      anchorTransactionId: z.string().nullable(),
      amountOut: z.string(),
      reportedBy: z.literal('sender'),
    }),
    shortfall: z.string().describe('Shortfall amount'),
    shortfallBps: z.number().int().describe('Shortfall in basis points'),
    onChain: SlippageOnChainEvidenceSchema.nullable(),
    detectedAt: z.string().describe('ISO 8601 timestamp when breach was detected'),
  })
);

const PublicSlippageBreachSummarySchema = registry.register(
  'PublicSlippageBreachSummary',
  z.object({
    intentHash: z.string().describe('SHA-256 hash of the canonical intent'),
    anchorId: z.string().describe('Anchor identifier'),
    corridor: z.string().describe('Corridor identifier'),
    minReceive: z.string().describe('Minimum receive amount signed in intent'),
    amountOut: z.string().describe('Delivered amount reported by anchor'),
    shortfall: z.string().describe('Amount by which delivery fell short of floor'),
    shortfallBps: z.number().int().describe('Shortfall in basis points (1/100th of 1%)'),
    status: z.enum(['detected', 'verified', 'rejected']).describe('Breach status'),
    rejectionReason: z.string().nullable().describe('Reason for rejection if status is rejected'),
    stellarTransactionId: z.string().nullable().describe('Stellar transaction hash'),
    evidenceHash: z.string().describe('SHA-256 hash of the canonical evidence JSON'),
    detectedAt: z.string().describe('ISO 8601 timestamp when breach was detected'),
    verifiedAt: z
      .string()
      .nullable()
      .describe('ISO 8601 timestamp when breach was verified/rejected'),
  })
);

registry.registerPath({
  method: 'get',
  path: '/api/v1/slippage-breaches',
  summary: 'List slippage breaches',
  description:
    'Returns a list of detected slippage breaches, newest first. Excludes sensitive signerAccount, recipient and raw evidence.',
  tags: ['Reputation'],
  request: {
    query: z.object({
      anchorId: z
        .string()
        .optional()
        .openapi({
          param: { name: 'anchorId', in: 'query' },
          description: 'Filter by anchor identifier',
        }),
      status: z
        .enum(['detected', 'verified', 'rejected'])
        .optional()
        .openapi({
          param: { name: 'status', in: 'query' },
          description: 'Filter by breach status',
        }),
      limit: z.coerce
        .number()
        .optional()
        .openapi({
          param: { name: 'limit', in: 'query' },
          description: 'Maximum number of breaches to return (1-500, default 100)',
          example: 100,
        }),
    }),
  },
  responses: {
    200: {
      description: 'List of slippage breaches',
      content: {
        'application/json': {
          schema: z.object({
            breaches: z.array(PublicSlippageBreachSummarySchema),
          }),
        },
      },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
    503: {
      description: 'Store unavailable',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/v1/slippage-breaches/{intentHash}',
  summary: 'Get slippage breach detail',
  description:
    'Returns detailed information about a slippage breach, including full evidence and canonical evidence JSON string for independent SHA-256 verification.',
  tags: ['Reputation'],
  request: {
    params: z.object({
      intentHash: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .openapi({
          param: { name: 'intentHash', in: 'path' },
          description: '64-character lowercase hex SHA-256 intent hash',
        }),
    }),
  },
  responses: {
    200: {
      description: 'Slippage breach detail with evidence',
      content: {
        'application/json': {
          schema: PublicSlippageBreachSummarySchema.extend({
            evidence: SlippageEvidenceSchema,
            canonicalEvidence: z
              .string()
              .describe('Canonical JSON representation of evidence for SHA-256 verification'),
          }),
        },
      },
    },
    400: {
      description: 'Invalid intentHash format',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Breach not found',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
    503: {
      description: 'Store unavailable',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

void SlippageComplianceSchema;

// ─── Slippage compliance (Issue #2108) ────────────────────────────────────────

registry.registerPath({
  method: 'get',
  path: '/api/v1/slippage-compliance',
  summary: 'Get slippage compliance metrics',
  description:
    'Returns slippage compliance metrics and release gate status for the specified rolling window (30, 90 days, or all).',
  tags: ['Reputation'],
  request: {
    query: z.object({
      window: z
        .enum(['30', '90', 'all'])
        .optional()
        .openapi({
          param: { name: 'window', in: 'query' },
          description: 'Evaluation window: 30, 90, or all (default 30)',
          example: '30',
        }),
    }),
  },
  responses: {
    200: {
      description: 'Slippage compliance metrics and release gate status',
      content: {
        'application/json': {
          schema: SlippageComplianceSchema,
        },
      },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
    503: {
      description: 'Store unavailable',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

// ─── Refund release gate (Issue #2121) ────────────────────────────────────────

const RefundGateMetricsSchema = registry.register(
  'RefundGateMetrics',
  z.object({
    windowDays: z.number().int().describe('Trailing window in days (30)'),
    since: z.string().describe('ISO start of the window; cases opened at or after it count'),
    generatedAt: z.string().describe('ISO instant the metric was computed'),
    opened: z.number().int().describe('Refund cases opened in the window'),
    owed: z.number().int().describe('Cases the anchor still owes'),
    refunded: z.number().int().describe('Cases the anchor refunded, not yet acknowledged'),
    acknowledged: z.number().int().describe('Cases the user acknowledged'),
    awaitingAck: z
      .number()
      .int()
      .describe('Refunded cases still within the 72-hour acknowledgement grace period'),
    unsignaled: z
      .number()
      .int()
      .describe('Refunded cases past the 72-hour grace period with no acknowledgement'),
    overdueOwed: z.number().int().describe('Owed cases opened more than 7 days ago'),
    gatePassing: z.boolean().describe('True when unsignaled is 0 (the v3 release gate)'),
  })
);

registry.registerPath({
  method: 'get',
  path: '/api/v1/refunds/summary',
  summary: 'Get the unsignaled-refund release-gate metric',
  description:
    'Counts of the refund cases opened in the trailing 30 days, classified by status. A refunded case counts as unsignaled once it is more than 72 hours past its refund (or opening) with no acknowledgement; the v3 release gate passes when that count is 0. Counts only: no accounts, intent hashes or amounts. Cached for 60 seconds.',
  tags: ['Reputation'],
  responses: {
    200: {
      description: 'Refund release-gate metric',
      content: { 'application/json': { schema: RefundGateMetricsSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

// ─── Admin caller keys (AGS006) ──────────────────────────────────────────────

const ApiKeyRecordSchema = registry.register(
  'ApiKeyRecord',
  z.object({
    keyId: z.string().describe('16 lowercase hex characters'),
    displayPrefix: z.string().describe('sik_<keyId>; safe to show instead of the key'),
    name: z.string(),
    scopes: z.array(z.enum(['quotes:read', 'intents:write', 'reputation:write', 'admin'])),
    tier: z.enum(['standard', 'partner']),
    maxIntentAmount: z.string().nullable().describe('Per-key intent amount cap, or null'),
    createdAt: z.string(),
    expiresAt: z.string().nullable(),
    revokedAt: z.string().nullable(),
    lastUsedAt: z.string().nullable(),
  })
);

const CreatedApiKeySchema = registry.register(
  'CreatedApiKey',
  z.object({
    key: z.string().describe('The raw caller key. Returned once, at creation, and never again.'),
    keyId: z.string(),
    displayPrefix: z.string(),
    name: z.string(),
    scopes: z.array(z.enum(['quotes:read', 'intents:write', 'reputation:write', 'admin'])),
    tier: z.enum(['standard', 'partner']),
    maxIntentAmount: z.string().nullable(),
    createdAt: z.string(),
    expiresAt: z.string().nullable(),
  })
);

const CreateApiKeyRequestSchema = registry.register(
  'CreateApiKeyRequest',
  z.object({
    name: z.string().min(1).max(80).describe('Human label for the key holder'),
    scopes: z
      .array(z.enum(['quotes:read', 'intents:write', 'reputation:write', 'admin']))
      .min(1)
      .describe('Non-empty, no duplicates'),
    tier: z.enum(['standard', 'partner']).optional().describe('Defaults to standard'),
    expiresInDays: z.number().int().min(1).max(365).optional(),
    maxIntentAmount: z.string().regex(AMOUNT_PATTERN).optional(),
  })
);

registry.registerPath({
  method: 'post',
  path: '/api/admin/keys',
  summary: 'Issue a caller API key (admin)',
  description:
    'Issues a caller key and returns the raw key exactly once, at creation. Only the SHA-256 hash ' +
    'is stored. Authenticated by ADMIN_SECRET_KEY only — a caller key with the `admin` scope cannot ' +
    'mint keys.',
  tags: ['Admin'],
  security: [{ adminKey: [] }],
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: CreateApiKeyRequestSchema } },
    },
  },
  responses: {
    201: {
      description: 'Caller key issued. The response is not cacheable.',
      content: { 'application/json': { schema: CreatedApiKeySchema } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'Admin key required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/admin/keys',
  summary: 'List caller API keys (admin)',
  description: 'Lists issued caller keys newest first, without their hashes.',
  tags: ['Admin'],
  security: [{ adminKey: [] }],
  responses: {
    200: {
      description: 'Caller keys, newest first',
      content: { 'application/json': { schema: z.array(ApiKeyRecordSchema) } },
    },
    403: {
      description: 'Admin key required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'delete',
  path: '/api/admin/keys/{keyId}',
  summary: 'Revoke a caller API key (admin)',
  description:
    'Revokes a caller key immediately. Answers 404 for an unknown or already revoked key.',
  tags: ['Admin'],
  security: [{ adminKey: [] }],
  request: {
    params: z.object({
      keyId: z
        .string()
        .regex(/^[0-9a-f]{16}$/)
        .describe('16 lowercase hex characters'),
    }),
  },
  responses: {
    204: { description: 'Key revoked' },
    400: {
      description: 'Malformed keyId',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'Admin key required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: {
      description: 'Unknown or already revoked key',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'post',
  path: '/api/intent/status',
  summary: 'Observe anchor transaction status',
  description:
    'Observes the current settlement status of a SEP-24 or SEP-6 transaction server-side. Forwards the caller-provided SEP-10 JWT for a single read of the anchor transfer server without storing or logging it. Tracks status transitions to support webhook notifications.',
  tags: ['Intent'],
  request: {
    headers: z.object({
      authorization: z.string().describe('Bearer <jwt> containing SEP-10 authentication token'),
    }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            anchorId: z.string().describe('Registered anchor ID'),
            transferServer: z.string().describe('HTTPS URL of the anchor transfer server'),
            transactionId: z.string().min(1).max(200).describe('Anchor transaction ID'),
            protocol: z.enum(['sep24', 'sep6']).describe('Transfer protocol used'),
            direction: z.enum(['withdraw', 'deposit']).describe('Transaction direction'),
            intentHash: z
              .string()
              .regex(/^[0-9a-f]{64}$/)
              .optional()
              .describe('64-hex canonical intent hash'),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'Status observation recorded',
      content: {
        'application/json': {
          schema: z.object({
            status: z.string().describe('Current status reported by the anchor'),
            previous: z
              .string()
              .nullable()
              .describe('Previous status observed by the server, or null if first observation'),
            changed: z
              .boolean()
              .describe('Whether the status changed since the last server observation'),
            terminal: z.boolean().describe('Whether the current status is terminal'),
          }),
        },
      },
    },
    400: {
      description: 'Validation error or transfer server not allowed',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'Bearer authorization token required',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: {
      description: 'Rate limit exceeded',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    502: {
      description: 'Upstream anchor returned an error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

const TokenExchangeRequestSchema = registry.register(
  'TokenExchangeRequest',
  z.object({
    scopes: z
      .array(z.enum(API_SCOPES))
      .min(1)
      .optional()
      .describe(
        "Unique scopes to carry; each must be held by the key. Defaults to all of the key's scopes."
      ),
    ttlSeconds: z
      .number()
      .int()
      .min(60)
      .max(900)
      .optional()
      .describe('Token lifetime in seconds (60-900, default 900)'),
  })
);

const TokenExchangeResponseSchema = registry.register(
  'TokenExchangeResponse',
  z.object({
    token: z.string().describe('Compact HS256 JWT; send as `Authorization: Bearer <token>`'),
    tokenType: z.literal('Bearer'),
    expiresIn: z.number().int().describe('Seconds until the token expires'),
    expiresAt: z.string().describe('ISO 8601 expiry time'),
    scopes: z.array(z.enum(API_SCOPES)).describe('Scopes the token carries'),
    tier: z.string().describe('Rate-limit tier of the minting key'),
  })
);

registry.registerPath({
  method: 'post',
  path: '/api/v1/auth/token',
  summary: 'Exchange an API key for a short-lived token (v1)',
  description:
    "Mints a token of at most 15 minutes carrying a subset of the calling key's scopes, for " +
    'handing to an agent. Requires an API key: tokens and anonymous calls cannot mint tokens. ' +
    'The response is sent with `Cache-Control: no-store`.',
  tags: ['Auth'],
  security: [{ callerKey: [] }],
  request: {
    body: {
      required: false,
      content: { 'application/json': { schema: TokenExchangeRequestSchema } },
    },
  },
  responses: {
    200: {
      description: 'Token issued',
      content: { 'application/json': { schema: TokenExchangeResponseSchema } },
    },
    400: {
      description: 'Validation error',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'An API key is required (`api_key_required`), or the credential is invalid',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description: 'A requested scope is not held by the key (`insufficient_scope`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
    503: {
      description: 'Caller tokens are not enabled on this deployment (`tokens_unavailable`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
  },
});

// ─── Standing authorizations (REC007) ─────────────────────────────────────────
//
// Behind NEXT_PUBLIC_RECURRING_INTENTS. With the flag off every route answers
// 404 `NOT_FOUND`, the same as a route that does not exist.

const RECURRING_FLAG_NOTE =
  'Behind the `NEXT_PUBLIC_RECURRING_INTENTS` flag: with it off the route returns 404 `NOT_FOUND`.';

const StandingAuthorizationTermsDoc = registry.register(
  'StandingAuthorizationTerms',
  z.object({
    type: z.literal('recurring-authorization'),
    version: z.literal(1),
    sender: z.string().regex(STELLAR_PUBKEY_PATTERN).describe('Stellar public key of the sender'),
    corridorId: z
      .string()
      .describe('Corridor id, equal to `sourceAsset-destinationAsset` lowercased'),
    sourceAsset: z.string(),
    destinationAsset: z.string(),
    amount: z.string().regex(AMOUNT_PATTERN).describe('Amount per execution'),
    perPeriodCap: z.string().regex(AMOUNT_PATTERN).describe('Most that may be sent per period'),
    period: z.enum(['daily', 'weekly', 'biweekly', 'monthly']),
    startAt: z.string().describe('ISO 8601 start; at most 24 hours in the past when submitted'),
    stopAt: z.string().describe('ISO 8601 stop; in the future, at most 366 days after startAt'),
    anchorAllowlist: z
      .array(z.string())
      .min(1)
      .max(10)
      .describe('Registered anchors that serve the corridor'),
    nonce: z.string().regex(/^[0-9a-f]{32}$/),
  })
);

const SignedStandingAuthorizationDoc = registry.register(
  'SignedStandingAuthorization',
  z.object({
    terms: StandingAuthorizationTermsDoc,
    termsHash: z
      .string()
      .regex(/^[0-9a-f]{64}$/)
      .describe('SHA-256 of the canonical JSON of terms'),
    signature: z
      .string()
      .describe('Base64 Ed25519 signature over the hash bytes, or a SEP-53 signMessage envelope'),
    publicKey: z.string().regex(STELLAR_PUBKEY_PATTERN).describe('Must equal terms.sender'),
  })
);

const DueReminderDoc = registry.register(
  'DueReminder',
  z.object({
    authorizationId: z.string(),
    cycleNumber: z.number().int(),
    periodIndex: z.number().int(),
    periodStart: z.string(),
    periodEnd: z.string(),
    corridorId: z.string(),
    sourceAsset: z.string(),
    destinationAsset: z.string(),
    amount: z.string().describe('Amount due this period, capped by what is left of the cap'),
    remainingCap: z.string(),
    anchorAllowlist: z.array(z.string()),
    termsHash: z.string(),
  })
);

const AuthorizationStateDoc = registry.register(
  'StandingAuthorizationState',
  z.object({
    phase: z.enum([
      'scheduled',
      'due',
      'confirmed_this_period',
      'unavailable',
      'cap_reached',
      'paused',
      'cancelled',
      'completed',
    ]),
    due: DueReminderDoc.nullable(),
    nextDueAt: z.string().nullable(),
    missedPeriods: z.number().int(),
  })
);

const StandingExecutionDoc = registry.register(
  'StandingExecution',
  z.object({
    id: z.string(),
    authorizationId: z.string(),
    cycleNumber: z.number().int(),
    periodIndex: z.number().int(),
    amount: z.string(),
    anchorId: z.string(),
    intentHash: z.string(),
    transactionId: z.string().nullable(),
    status: z.enum(['confirmed', 'rejected']),
    rejectCode: z.string().nullable(),
    createdAt: z.string(),
  })
);

// REC012: the read route joins each confirmed execution to its outcome row.
const ExecutionSettlementDoc = registry.register(
  'StandingExecutionSettlement',
  z.object({
    outcome: z.enum(['completed', 'partial', 'refunded', 'expired', 'error']),
    deliveredAmount: z
      .string()
      .nullable()
      .describe('Amount delivered, backfilled by the reconciler; null until then'),
    reconciledAt: z.string().nullable(),
    stellarTransactionId: z.string().nullable(),
  })
);

const StandingExecutionWithSettlementDoc = registry.register(
  'StandingExecutionWithSettlement',
  StandingExecutionDoc.extend({
    settlement: ExecutionSettlementDoc.nullable().describe(
      'The outcome recorded under intentHash. Null for rejected executions, when no outcome ' +
        'is recorded yet, when no durable store is configured, when the lookup fails, and for ' +
        'executions older than the newest 50'
    ),
  })
);

const RECURRING_NOT_FOUND_404 = {
  description: 'Not found, or the recurring-intents flag is off (`NOT_FOUND`)',
  content: { 'application/json': { schema: ApiErrorSchema } },
} as const;

registry.registerPath({
  method: 'post',
  path: '/api/recurring',
  summary: 'Create a standing authorization',
  description:
    'Stores a signed standing authorization after verifying the signature over its terms and ' +
    'checking policy: a real corridor, allowlisted anchors that serve it, an amount within the ' +
    'per-period cap and a bounded window. The returned id is a random UUID that only the ' +
    'creator learns; it is the read capability for `GET /api/recurring/{id}`. ' +
    RECURRING_FLAG_NOTE,
  tags: ['Intent'],
  request: {
    body: {
      required: true,
      content: { 'application/json': { schema: SignedStandingAuthorizationDoc } },
    },
  },
  responses: {
    201: {
      description: 'Standing authorization created',
      content: {
        'application/json': {
          schema: z.object({
            id: z.string().describe('Authorization id (UUID)'),
            termsHash: z.string(),
            state: AuthorizationStateDoc,
          }),
        },
      },
    },
    400: {
      description: 'Body is not JSON (`INVALID_JSON`) or fails validation (`VALIDATION_ERROR`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description:
        'termsHash does not match the terms, or the signature does not verify (`UNAUTHORIZED`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: RECURRING_NOT_FOUND_404,
    409: {
      description: 'The same document was already submitted (`DUPLICATE_AUTHORIZATION`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    422: {
      description:
        'Terms outside policy: `UNKNOWN_CORRIDOR`, `ANCHOR_NOT_IN_CORRIDOR`, `AMOUNT_EXCEEDS_CAP`, ' +
        '`STOP_IN_PAST`, `START_TOO_OLD` or `WINDOW_TOO_LONG`',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/recurring/{id}',
  summary: 'Read a standing authorization',
  description:
    'Returns the terms, status, computed state and execution history of one standing ' +
    'authorization. Each confirmed execution in the newest 50 carries the settlement result ' +
    'recorded in the reputation outcome log under its intentHash, or null when there is none ' +
    'yet. The signature is not returned. ' +
    RECURRING_FLAG_NOTE,
  tags: ['Intent'],
  request: {
    params: z.object({
      id: z.string().describe('Authorization id (UUID) returned by POST /api/recurring'),
    }),
  },
  responses: {
    200: {
      description: 'Standing authorization',
      content: {
        'application/json': {
          schema: z.object({
            id: z.string(),
            termsHash: z.string(),
            terms: StandingAuthorizationTermsDoc,
            status: z.enum(['active', 'paused', 'cancelled']),
            state: AuthorizationStateDoc,
            executions: z.array(StandingExecutionWithSettlementDoc),
          }),
        },
      },
    },
    404: RECURRING_NOT_FOUND_404,
    429: RATE_LIMITED_429,
  },
});

registry.registerPath({
  method: 'get',
  path: '/api/recurring/due',
  summary: 'List due reminders for standing authorizations',
  description:
    'Returns a reminder for each listed authorization whose current period is due. Unknown ids ' +
    'are skipped silently; there is no way to list authorizations by key. ' +
    RECURRING_FLAG_NOTE,
  tags: ['Intent'],
  request: {
    query: z.object({
      ids: z.string().openapi({
        param: { name: 'ids', in: 'query' },
        description: 'Comma-separated authorization ids (UUIDs), at most 20',
      }),
    }),
  },
  responses: {
    200: {
      description: 'Due reminders',
      content: {
        'application/json': { schema: z.object({ reminders: z.array(DueReminderDoc) }) },
      },
    },
    400: {
      description: 'ids missing, more than 20, or not all UUIDs (`VALIDATION_ERROR`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: RECURRING_NOT_FOUND_404,
    429: RATE_LIMITED_429,
  },
});

// ─── Standing-order executions (REC009) ───────────────────────────────────────

const RecurringExecutionIntentDoc = registry.register(
  'RecurringExecutionIntent',
  z.object({
    type: z.literal('offramp-outcome'),
    sourceAsset: z.string(),
    destinationAsset: z.string(),
    amount: z.string().regex(AMOUNT_PATTERN),
    sender: z.string().regex(STELLAR_PUBKEY_PATTERN).describe('Must equal terms.sender'),
    recipient: z.string(),
    anchorId: z.string().describe('Must be on the standing order allowlist'),
    corridor: z.string(),
    transactionId: z.string().max(200).describe('SEP-24 transaction id of the payment'),
    recurringAuthorizationId: z.string().uuid().describe('Must equal the path id'),
    cycleNumber: z.number().int().min(1).describe('The cycle that is due now'),
    minReceive: z.string().regex(AMOUNT_PATTERN).optional(),
  })
);

registry.registerPath({
  method: 'post',
  path: '/api/recurring/{id}/executions',
  summary: 'Confirm a due standing-order payment',
  description:
    'Confirms the due cycle of a standing authorization with one signature over an ' +
    '`offramp-outcome` intent that names the authorization and the cycle. The payment is ' +
    'checked against the signed terms (cap, stop date, allowlist, corridor); a breach is ' +
    'recorded as a rejected execution and answered with 422. Resending a body that was ' +
    'already recorded returns that record with 200. ' +
    RECURRING_FLAG_NOTE,
  tags: ['Intent'],
  request: {
    params: z.object({
      id: z.string().describe('Authorization id (UUID) returned by POST /api/recurring'),
    }),
    body: {
      required: true,
      content: {
        'application/json': {
          schema: z.object({
            intent: RecurringExecutionIntentDoc,
            signature: z
              .string()
              .describe(
                'Base64 Ed25519 signature over the intent hash bytes, or a SEP-53 signMessage envelope'
              ),
            publicKey: z.string().regex(STELLAR_PUBKEY_PATTERN),
          }),
        },
      },
    },
  },
  responses: {
    200: {
      description: 'This intent was already recorded; the existing record is returned',
      content: {
        'application/json': {
          schema: z.object({ execution: StandingExecutionDoc, state: AuthorizationStateDoc }),
        },
      },
    },
    201: {
      description: 'Execution confirmed',
      content: {
        'application/json': {
          schema: z.object({ execution: StandingExecutionDoc, state: AuthorizationStateDoc }),
        },
      },
    },
    400: {
      description: 'Body is not JSON or fails validation (`VALIDATION_ERROR`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    401: {
      description: 'The signature does not verify (`UNAUTHORIZED`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    403: {
      description:
        'The intent names another authorization, or the signer is not the sender (`FORBIDDEN`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    404: RECURRING_NOT_FOUND_404,
    409: {
      description:
        'No payment is due (`NOT_DUE`, the phase is in the message), the cycle is not the due ' +
        'one (`CYCLE_MISMATCH`), or the cycle is already confirmed (`DUPLICATE_CYCLE`)',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    422: {
      description:
        'Outside the signed terms and recorded as rejected: `ANCHOR_NOT_ALLOWED`, ' +
        '`PERIOD_CAP_EXCEEDED`, `CORRIDOR_MISMATCH`, `ASSET_MISMATCH`, `NOT_STARTED`, ' +
        '`STOP_DATE_PASSED` or `AUTHORIZATION_INACTIVE`',
      content: { 'application/json': { schema: ApiErrorSchema } },
    },
    429: RATE_LIMITED_429,
  },
});

export function buildOpenApiSpec() {
  const generator = new OpenApiGeneratorV31(registry.definitions);
  return generator.generateDocument({
    openapi: '3.1.0',
    info: {
      title: 'Stellar Intel API',
      // Keep in sync with API_VERSION in lib/api/response.ts.
      version: '1.3.0',
      description: [
        'Intent router and anchor rate aggregation API for the Stellar Intel platform.',
        '',
        '## Public v1 surface',
        '',
        'The stable, supported surface is namespaced under `/api/v1/...`; unversioned',
        'routes are internal and may change without notice. Every v1 response follows',
        'the hardening contract (see `lib/api/v1.ts`):',
        '',
        '- **Error envelope** — errors return `{ "error": { "code", "message", "requestId" } }`.',
        '- **Rate-limit headers** — `X-RateLimit-Limit`, `X-RateLimit-Remaining`,',
        '  `X-RateLimit-Reset` on every response; `Retry-After` on a `429`.',
        '- **Idempotency** — send an `Idempotency-Key` header on mutating endpoints',
        '  (e.g. `POST /api/v1/intent/offramp`); a retried request replays the original',
        '  response (`Idempotency-Replayed: true`) instead of creating a second intent.',
      ].join('\n'),
      contact: {
        name: 'Stellar Intel',
        url: 'https://github.com/ezedike-evan/stellar-intel',
      },
    },
    servers: [
      { url: 'https://stellar-intel.vercel.app/api/v1', description: 'Production (public v1)' },
      {
        url: 'https://stellar-intel.vercel.app',
        description: 'Production (internal, unversioned)',
      },
      { url: 'http://localhost:3000', description: 'Development' },
    ],
  });
}
