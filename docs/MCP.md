# Stellar Intel — MCP Server

**Last reviewed:** 2026-10-25

The MCP server exposes Stellar Intel's off-ramp routing and anchor
intelligence to MCP-capable agents over stdio or streamable HTTP. It lives in
[`scripts/mcp`](../scripts/mcp) (in-repo dev server) and
[`packages/mcp`](../packages/mcp) (the `@stellarintel/mcp` package — **not
yet published to npm**), and both reuse the same routing + canonical-hashing
logic as the web app (`lib/mcp/offramp.ts`).

The entry points expose the full tool set:

| Tool                      | `/api/mcp` (hosted) | `packages/mcp` | `scripts/mcp/server.ts` (dev) |
| ------------------------- | ------------------- | -------------- | ----------------------------- |
| `intel.offramp.quote`     | ✓                   | ✓              | ✓                             |
| `intel.offramp.prepare`   | ✓                   | ✓              | ✓                             |
| `intel.execute`           | ✓                   | ✓              | ✓                             |
| `intel.anchor.reputation` | ✓                   | ✓              | ✓                             |
| `intel.anchor.sla`        | ✓                   | ✓              | ✓                             |
| `intel.anchor.health`     | ✓                   | ✓              | ✓                             |
| `intel.probe.coverage`    | ✓                   | ✓              | ✓                             |
| `intel.leaderboard`       | ✓                   | ✓              | ✓                             |
| `intel.corridors`         | ✓                   | ✓              | ✓                             |
| `intel.record.contract`   | ✓                   | ✓              | ✓                             |
| `intel.anchor.passes`     | ✓                   | ✓              | ✓                             |
| `intel.anchors.passing`   | ✓                   | ✓              | ✓                             |
| `intel.onramp.quote`      | ✓                   | ✓              | ✓                             |
| `intel.onramp.prepare`    | ✓                   | ✓              | ✓                             |

The on-ramp tools are registered by the shared `lib/mcp` server, so every
entry point has them. See [On-ramp tools](#on-ramp-tools) below.

**Scope:** Stellar Intel abstracts anchors, not chains. These tools answer
"what's my best fiat exit price, and which Stellar anchor should I trust to
execute it" — not "move this value across chains." For cross-chain pay/bridge
intents, an agent should reach for ROZO instead. See
[docs/AGENT_POSITIONING.md](AGENT_POSITIONING.md) for the full comparison.

## Hosted endpoint (nothing to install)

The deployed app serves the MCP server directly, so a client needs a URL and
nothing else — no clone, no npm install, no local process:

```
https://stellar-intel.vercel.app/api/mcp
```

```json
{
  "mcpServers": {
    "stellar-intel": {
      "type": "http",
      "url": "https://stellar-intel.vercel.app/api/mcp"
    }
  }
}
```

It is a **stateless** Streamable HTTP endpoint: every request carries its own
context and there is no `Mcp-Session-Id` to track, which is what suits a
serverless function with no instance affinity between calls. Send JSON-RPC over
`POST` with `Accept: application/json, text/event-stream`. `GET` and `DELETE`
answer `405` — `GET` would otherwise open a standalone SSE stream that nothing
closes, and this server never initiates messages.

The endpoint is served by [`app/api/mcp/route.ts`](../app/api/mcp/route.ts),
which builds its server from the canonical `createServer()` in
[`lib/mcp/server.ts`](../lib/mcp/server.ts) shared with the stdio dev server
and the `@stellarintel/mcp` package, so they cannot drift apart. Requests are
rate-limited to 60 per minute per IP.

**It serves ten tools** — the eight off-ramp and discovery tools plus the two
on-ramp tools — alongside prompts and the anchor health ledger resource across
all transports.

## Authentication, scopes and limits

### Client configuration

Clients authenticate against the hosted endpoint by passing an `Authorization` header in their MCP client configuration:

```json
{
  "mcpServers": {
    "stellar-intel": {
      "type": "http",
      "url": "https://stellar-intel.vercel.app/api/mcp",
      "headers": {
        "Authorization": "Bearer sik_0123456789abcdef_..."
      }
    }
  }
}
```

While an API key (`sik_…`) can be passed directly, it is strongly recommended to use a short-lived caller token minted via `POST /api/v1/auth/token`. Tokens are capped at a 15-minute maximum lifetime, inherit a restricted subset of the minting key's scopes, and cannot mint further tokens. Passing short-lived tokens to autonomous agents bounds the blast radius if an agent is prompt-injected or compromised.

### Tool scopes

Every tool call on the hosted endpoint requires a specific scope. Keys and short-lived tokens are restricted to their granted permissions:

| Tool                      | Scope           | Description                                                            |
| ------------------------- | --------------- | ---------------------------------------------------------------------- |
| `intel.offramp.quote`     | `quotes:read`   | Read indicative and firm off-ramp quotes across registered anchors     |
| `intel.offramp.prepare`   | `intents:write` | Build an unsigned off-ramp intent and payment transaction              |
| `intel.execute`           | `intents:write` | Validate and broadcast a signed transaction (or dry run via `dryRun`)  |
| `intel.probe.coverage`    | `quotes:read`   | Inspect automated quote-probe coverage across anchors                  |
| `intel.anchor.reputation` | `quotes:read`   | Fetch rolling fill rates, latencies, and scorecards                    |
| `intel.anchor.sla`        | `quotes:read`   | 30-day settle-time percentiles and SLA breach status for an anchor     |
| `intel.anchor.health`     | `quotes:read`   | Live health and probe outcomes for an anchor                           |
| `intel.leaderboard`       | `quotes:read`   | Reputation leaderboard across anchors                                  |
| `intel.corridors`         | `quotes:read`   | Supported corridors, assets, and active anchors                        |
| `intel.anchor.passes`     | `quotes:read`   | Whether an anchor passes the cash-out allowance check now, and why not |
| `intel.anchors.passing`   | `quotes:read`   | Which anchors on a corridor pass the allowance check, with reasons     |
| `intel.record.contract`   | `quotes:read`   | Where the on-chain health record lives and how to read it              |
| `intel.onramp.quote`      | `quotes:read`   | Indicative quotes and fees for fiat-to-crypto deposits                 |
| `intel.onramp.prepare`    | `intents:write` | Build an unsigned on-ramp deposit intent                               |

### Error codes and `_meta` payloads

When a call cannot be completed due to authorization or policy constraints, the tool returns an error result (`isError: true`) with structured metadata under reserved `_meta` keys:

- `INSUFFICIENT_SCOPE`: The caller key or token does not hold the scope required by the tool. Structured error details are provided under `_meta['stellarintel/auth']` (including `{ code: "INSUFFICIENT_SCOPE", tool, requiredScope }`).
- `AMOUNT_OVER_CAP`: The intent amount exceeds the global spending cap (`MCP_MAX_INTENT_AMOUNT`) or the key's configured `maxIntentAmount`. The call is rejected before transaction construction or submission.
- `RATE_LIMITED`: The request exceeds the per-minute rate limit for the caller's tier. Detailed reset timing is provided under `_meta['stellarintel/rateLimit']` (including `{ code: "RATE_LIMITED", tool, retryAfter, limit, resetAt }`).

### Caller tiers and daily quotas

Rate limits and capacity scale with caller identity tiers:

- **Anonymous** (1× baseline): 60 requests per minute per IP. No daily quota.
- **Standard** (5× baseline): 300 requests per minute, counted per key, and 50,000 requests per day.
- **Partner** (20× baseline): 1,200 requests per minute, counted per key, and 500,000 requests per day.

Daily quotas are shared across all API surfaces (REST v1, MCP, and GraphQL). Callers can check active counters and remaining quotas with `GET /api/v1/usage`.

### Dry-run execution (`intel.execute`)

`intel.execute` supports pre-flight transaction verification without submitting to Horizon:

- Supplying `dryRun: true` runs all signature, account, fee, and timebound assertions without broadcasting to the network.
- When valid, it returns `{ status: "verified", hash, ledger: null, corridorId, anchorId }` instead of status `"submitted"`.

### Audit logging

All hosted MCP tool invocations are recorded in the append-only audit log:

- Fields recorded: tool name (`action`), caller ID (`callerId`), scope used (`scope`), intent hash (`intentHash`), and execution outcome (`ok`, `denied`, `rate_limited`, `error`).
- Parameters and secrets: tool arguments, destination addresses, and payment payloads are **never** audited or persisted.

## Running it yourself

> **Note:** `@stellarintel/mcp` is **not yet published to npm** —
> `npm install @stellarintel/mcp` currently 404s. The package name is
> reserved in `packages/mcp/package.json`; until it is published, run the
> server from a clone of this repository as shown below.

All commands start from a checkout:

```bash
git clone https://github.com/ezedike-evan/stellar-intel.git
cd stellar-intel
npm install
```

### stdio (default)

```bash
# Full tool set, from the workspace package
npx tsx packages/mcp/src/index.ts

# In-repo dev server (off-ramp tools only, stdio only)
npx tsx scripts/mcp/server.ts
```

Point any MCP-capable client at either `tsx` command as a stdio server.

### Streamable HTTP

The same tool set is served over streamable HTTP behind a flag; stdio stays
the default:

```bash
npx tsx packages/mcp/src/index.ts --transport http --host 127.0.0.1 --port 3000
```

This binds `http://<host>:<port>/mcp`; point an MCP client at that URL.
Sessions are managed per agent (each initialization gets its own session ID),
so multiple hosted agents can use the server concurrently. The in-repo dev
server at [`scripts/mcp/server.ts`](../scripts/mcp/server.ts) is stdio-only.

This self-hosted mode is **stateful**, unlike the hosted endpoint above: it
runs its own long-lived `node:http` server, so it can hold a session per agent.
Reach for it when you want the server on your own infrastructure; otherwise the
hosted endpoint needs no process at all.

The server applies safe mainnet defaults for the `NEXT_PUBLIC_*` config values,
so an agent does not need the web app's `.env` to invoke it. The two
`intel.anchor.*` tools additionally call the Stellar Intel HTTP API at
`NEXT_PUBLIC_APP_URL` (default `http://localhost:3000`), so they need a
running app instance — `npm run dev` locally, or point `NEXT_PUBLIC_APP_URL`
at a deployed instance.

## Tools

### `intel.offramp.quote` (#135)

Returns the best net-received quote for a corridor + amount. Annotated
`readOnlyHint: true` — it never submits anything.

- **Input:** `{ from: string, to: string, amount: string }`
- **Output:** `{ anchor, quoteId, netReceived, expiresAt, source, indicative }`

`source` says where the rate came from: `sep38` is a firm quote the anchor commits
to; `sep24-fee`, `sep6-info` and `sep6-fee` are estimates built from the anchor's
published fees. `indicative` is `false` only for `sep38`. When it is `true`,
`netReceived` can move before the payout, so do not present it to a user as a
guarantee.

```jsonc
// input
{ "from": "USDC", "to": "NGN", "amount": "100" }
// output
{
  "anchor": "cowrie",
  "quoteId": "<64-hex sha256>",
  "netReceived": "156800",
  "expiresAt": "2026-…Z",
  "source": "sep24-fee",
  "indicative": true
}
```

### `intel.offramp.prepare` (#136)

Returns an **unsigned** intent envelope plus an unsigned Stellar transaction for
an agent to sign. The `intentHash` is the canonical SHA-256 the agent signs.
Annotated `readOnlyHint: true` — nothing is submitted on-chain until
`intel.execute` is called.

- **Input:** an off-ramp intent without a signature
  `{ type: "offramp", sourceAsset, destinationAsset, amount, sender, recipient }`
- **Output:** `{ unsignedEnvelope: { intent, intentHash }, unsignedTx }`

`unsignedTx` is built from the sender's real account, so its sequence number is
the network's current one plus one and it can be signed and submitted as
returned; it is valid for five minutes. That means `prepare` reads the
sender's account from Horizon. A sender with no account on the network is
rejected with `SENDER_NOT_FOUND`; any other failure to read it is
`TX_BUILD_FAILED`.

#### Routing and payment accounts

`quote`, `prepare` and `execute` all route a corridor the same way the web
intent API does (`lib/intent/anchor-accounts.ts`): the anchors registered for
the corridor in `constants/anchors.ts`, narrowed to those with an
operator-verified Stellar receiving account in `ANCHOR_PAYMENT_ACCOUNTS`
(JSON, anchor id to account), first match in registry order. The server has
**no built-in payout addresses**. A corridor with no registered anchor, or no
verified account for one, returns `NO_ROUTE` and no transaction is built.
`intel.execute` resolves the corridor again at submission time and rejects
(`TX_MISMATCH`) a payment whose destination is not a currently verified
account for it.

Self-hosting the server, set `ANCHOR_PAYMENT_ACCOUNTS` for every corridor you
want `prepare`/`execute` to serve. Check each address against Horizon and the
anchor's own published details first: a wrong address is a payment to a
stranger.

### `intel.execute` (#819)

Annotated `destructiveHint: true, idempotentHint: false` — it is the only
tool in this server's `tools/list` marked destructive, since it is the one
that actually submits a transaction to Horizon. Carries a prepared intent
through to signed execution. **Stellar Intel never
signs anything here** — the non-custodial invariant holds all the way through:
the calling agent signs `unsignedEnvelope.intentHash` (an off-chain attestation
of consent) and the `unsignedTx` from `intel.offramp.prepare` (a real Stellar
transaction signature) with its own wallet, entirely outside this server. This
tool only verifies the signed material still matches the intent it was
prepared for, then submits the transaction to Horizon.

Verification, in order: the `intentHash` is recomputed from `intent` and must
match; `signature` must verify against `intentHash` under `intent.sender`'s
public key (see the accepted signature forms below); the decoded `signedTx` must be signed, sourced from
`intent.sender`, carry exactly one payment operation to the routed anchor
account for `intent.amount`/`intent.sourceAsset`, and memo-hash `intentHash`.
Its fee must be at most 100,000 stroops, and it must carry an expiry
(`timeBounds.maxTime`) that has not passed and is no more than 15 minutes away.
Any mismatch is rejected (`TX_MISMATCH`) before anything reaches Horizon.

- **Input:**
  `{ unsignedEnvelope: { intent, intentHash }, signature, signedTx, dryRun? }` — the
  exact `unsignedEnvelope` from `intel.offramp.prepare`, a base64 ed25519
  signature over `intentHash` from the sender's key, and the base64 XDR of
  `unsignedTx` after the sender has signed it. Optional `dryRun: true` performs
  every verification check without broadcasting the transaction to Horizon. The signature is accepted in
  the same two forms as the web app: over the 32 raw bytes the hex
  `intentHash` decodes to (`Keypair.sign`), or SEP-53 (`Keypair.signMessage`,
  which is what a wallet's `signMessage` produces). A signature over the
  hash's UTF-8 bytes is deprecated; it is still accepted, and each use is
  logged as `mcp_legacy_signature_format`.
- **Output:** `{ status: "submitted" | "verified", hash, ledger: number | null, corridorId, anchorId }`. When `dryRun: true` is passed, `status` is `"verified"` and `ledger` is `null`.

```jsonc
// input
{
  "unsignedEnvelope": { "intent": { "type": "offramp", "..." }, "intentHash": "<64-hex>" },
  "signature": "<base64 ed25519 sig over intentHash (raw bytes or SEP-53)>",
  "signedTx": "<base64 signed transaction XDR>",
  "dryRun": false // optional, true to verify without broadcasting
}
// output (submitted)
{
  "status": "submitted",
  "hash": "<64-hex tx hash>",
  "ledger": 12345,
  "corridorId": "usdc-ngn",
  "anchorId": "cowrie"
}
// output (dryRun: true)
{
  "status": "verified",
  "hash": "<64-hex tx hash>",
  "ledger": null,
  "corridorId": "usdc-ngn",
  "anchorId": "cowrie"
}
```

Only the off-ramp intent surface is supported today, matching `quote`/`prepare`
above. Per #819, broader intent types (beyond off-ramp) are deferred until the
universal intent collapse work lands, so the tool doesn't ship off-ramp-only
assumptions baked into a wider surface prematurely.

### `intel.anchor.reputation`

Returns 7/30/90-day rolling percentile scorecards for an anchor, fetched from
the Stellar Intel API (`/api/reputation/{anchor}`).

- **Input:** `{ anchor: string }` — anchor identifier (e.g. `cowrie`,
  `moneygram`)
- **Output:** `{ anchorId, scorecards }` where `scorecards` maps each window
  (`7`, `30`, `90`) to either an `ok` scorecard
  (`{ state: "ok", window, sampleSize, fillRate, settleMs: { p50, p95 }, slippage: { p50, p95 }, computedAt, lastPublisherTxTimestamp }`)
  or `{ state: "insufficient_data", window, sampleSize, computedAt, lastPublisherTxTimestamp }`
  when the window has too few samples to score.

```jsonc
// input
{ "anchor": "cowrie" }
// output (abridged)
{
  "anchorId": "cowrie",
  "scorecards": {
    "7": {
      "state": "ok",
      "window": 7,
      "sampleSize": 42,
      "fillRate": 0.97,
      "settleMs": { "p50": 41000, "p95": 92000 },
      "slippage": { "p50": 0.001, "p95": 0.004 },
      "computedAt": "2026-…Z",
      "lastPublisherTxTimestamp": "2026-…Z"
    },
    "30": { "state": "insufficient_data", "window": 30, "sampleSize": 3, "computedAt": "2026-…Z", "lastPublisherTxTimestamp": null }
  }
}
```

### `intel.anchor.sla`

Returns 30-day trailing p50/p95/p99 settle latency for an anchor, overall and per corridor, with breach status and a daily p95 series. Fetched from the Stellar Intel API (`/api/reputation/{anchor}/sla`).
`state` is `insufficient_data` until 30 completed withdrawals exist, and `p99Ms`
is `null` below 100.

- **Input:** `{ anchor: string, corridor?: string }`: anchor identifier (e.g.
  `moneygram`) and an optional corridor to restrict the per-corridor entries to
- **Output:** the `ExecutionSlaReport`: `{ anchorId, windowDays, computedAt,
thresholds: { p95Ms, p99Ms }, overall: { sla, breach }, corridors: [{ corridor,
sla, breach }], history: [{ day, p95Ms, sampleSize }] }`, where `breach.status`
  is `within`, `breach` or `unknown`

```jsonc
// input
{ "anchor": "moneygram", "corridor": "usdc-ngn" }
// output (abridged)
{
  "anchorId": "moneygram",
  "windowDays": 30,
  "thresholds": { "p95Ms": 900000, "p99Ms": 3600000 },
  "overall": {
    "sla": { "state": "ok", "sampleSize": 120, "p50Ms": 60000, "p95Ms": 240000, "p99Ms": 610000 },
    "breach": { "status": "within", "breaches": [] }
  },
  "corridors": [{ "corridor": "usdc-ngn", "sla": { "state": "ok", "…": "…" }, "breach": { "status": "within", "breaches": [] } }],
  "history": [{ "day": "2026-11-01", "p95Ms": 230000, "sampleSize": 6 }]
}
```

### `intel.anchor.health`

Returns the current health of an anchor, fetched from the Stellar Intel API
(`/api/v1/anchors/{id}/health`). The anchor is looked up by home or service
domain; passing an `asset` the anchor does not support is an error.

- **Input:** `{ domain: string, asset?: string }` — anchor domain (e.g.
  `api.anclap.com`) and an optional asset code to check (e.g. `USDC`, `NGN`)
- **Output:**
  `{ anchorId, status, consecutiveFailures, degraded, lastCheckedAt, lastError, stale }`

```jsonc
// input
{ "domain": "api.anclap.com", "asset": "ARS" }
// output
{
  "anchorId": "anclap",
  "status": "healthy",
  "consecutiveFailures": 0,
  "degraded": false,
  "lastCheckedAt": "2026-…Z",
  "lastError": null,
  "stale": false
}
```

### `intel.probe.coverage` (#1046)

Answers "is the reputation data trustworthy yet" before an agent believes a
score. Same payload as `GET /api/reputation/probe-coverage` for the same
moment, read straight from the reputation store.

- **Input:** none
- **Output:** `{ thresholdDays, asOfDay, computedAt, fleetThresholdMet,
daysUntilFleetThreshold, anchors[] }`, where each `anchors[]` entry carries
  that anchor's `continuousDays`, `coveredDays`, `daysUntilThreshold`,
  `thresholdMet` and any coverage `gaps`.

```jsonc
// output (abridged)
{
  "thresholdDays": 90,
  "asOfDay": "2026-…",
  "fleetThresholdMet": false,
  "daysUntilFleetThreshold": 47,
  "anchors": [{ "anchorId": "cowrie", "continuousDays": 43, "thresholdMet": false }],
}
```

### `intel.leaderboard` (#1044)

Ranks anchors by corridor, delegating to `GET /api/reputation/leaderboard`
rather than reimplementing the ranking. Entries are annotated with the
human-readable standing label and the measured/unmeasured distinction the raw
API carries as `n === 0`. Like the `intel.anchor.*` tools it needs a running
app instance at `NEXT_PUBLIC_APP_URL`.

- **Input:** `{ corridor?: string }` — a corridor ID such as `usdc-ngn`;
  omitting it ranks every registered anchor globally
- **Output:** the leaderboard rows, each with its score, sample size,
  `measured` flag and standing label

### `intel.corridors`

Lists every corridor Stellar Intel currently surfaces, with its id, display name,
source asset, destination fiat currency, country, and the anchors that serve it.
Call this before any tool that takes a corridor id rather than guessing one.
Flag-gated corridors hidden in the UI are omitted.

- **Input:** none
- **Output:** `{ count: number, corridors: CorridorSummary[] }`

### On-ramp tools

Both on-ramp tools are annotated `readOnlyHint: true` and use the same
field names as an on-ramp intent ([`docs/INTENT_API.md`](INTENT_API.md)).
They are implemented in [`lib/mcp/onramp.ts`](../lib/mcp/onramp.ts).

- **`intel.onramp.quote`** — the best indicative deposit estimate across the
  anchors that serve the corridor.
  **Input:** `{ sourceAsset, destinationAsset, amount }`, where `sourceAsset`
  is the fiat the user pays (e.g. `NGN`), `destinationAsset` the Stellar asset
  code received (e.g. `USDC`) and `amount` the fiat amount. There is no
  `depositMethod` argument: published SEP-24 fees do not vary by method.
  **Output:** `{ anchor, anchorName, asset, estimatedReceived, exchangeRate,
corridorId, fiatAmount, indicative: true, source, alternatives }`, where
  `source` is `sep38` or `sep24-fee`. The figure is an estimate from the
  anchor's published fees and a reference price — never a firm quote, so there
  is no `quoteId` or `expiresAt`. See [docs/ONRAMP.md](ONRAMP.md) for what
  "indicative" means. Errors: `NO_ROUTE` (no corridor serves the pair),
  `INVALID_AMOUNT`, and `RATE_UNAVAILABLE` (no anchor could be priced).
- **`intel.onramp.prepare`** — the unsigned on-ramp intent, its hash, and
  where the user finishes the deposit. **Input:** an `OnrampIntent` without a
  signature. **Output:** `{ unsignedEnvelope: { intent, intentHash },
corridorId, handoffUrl, nextStep }`. `handoffUrl` is the Stellar Intel
  `/onramp` page for the corridor and amount, not the anchor's own deposit
  page: that page only exists after a SEP-10 login signed by the user's wallet,
  which an agent cannot do. No anchor is contacted.

**There is no on-ramp execute tool, by design: on-ramp KYC is browser-only.**
Unlike the off-ramp `intel.execute`, an on-ramp cannot be completed by signing
and submitting a Stellar transaction. The user must authenticate with the
anchor (SEP-10) and complete identity verification and payment inside the
anchor's hosted SEP-24 page. An agent can quote and prepare; the human
finishes the deposit. Stellar Intel never sees the KYC data or the fiat leg.

## Prompts

The server also registers two prompts (#1048), so an agent can start from
an intent rather than assembling the tool calls itself:

- **`intel.offramp.choose-anchor`** — arguments `{ from, to }`. Compares the
  anchors available on a corridor so the agent can pick one before quoting.
- **`intel.offramp.quote-and-prepare`** — arguments
  `{ from, to, amount, sender, recipient }`. Walks quote → prepare → execute,
  leaving the signature to the agent.

## Resources

- **`stellarintel://anchor-health/ledger`** — exposes raw public ledger health
  probe records directly as a structured JSON resource.

## Tests

- `tests/mcp-offramp.spec.ts` — unit tests for the off-ramp tool cores,
  including the acceptance check that the returned envelope signs correctly
  with a provided keypair (#136).
- `tests/mcp-e2e.spec.ts` — spawns the server as a subprocess and exercises the
  tools through a real MCP client, asserting valid responses and a clean exit
  (#137).
- `tests/mcp-http-e2e.spec.ts` — the same end-to-end pass over the streamable
  HTTP transport.

```bash
npm run test -- tests/mcp-offramp.spec.ts tests/mcp-e2e.spec.ts tests/mcp-http-e2e.spec.ts
```

## Allowance check

An anchor passes when its record is:

- **clean**: its health status is `ok`;
- **fresh**: checked within `maxStalenessSeconds` (default 3600);
- **fairly priced**: its own SEP-38 quote is within `maxDeviationBps` of market
  (default 500). An estimate we derive from published fees never counts.

Reason codes: `ANCHOR_UNKNOWN`, `ANCHOR_UNHEALTHY`, `RECORD_STALE`,
`PRICE_REJECTED` (the anchor's quote contradicts itself), `PRICE_OFF_MARKET`,
`PRICE_UNKNOWN`. The verdict is computed off chain today
(`source: "offchain"`); `intel.record.contract` says how to read the on-chain
record.
