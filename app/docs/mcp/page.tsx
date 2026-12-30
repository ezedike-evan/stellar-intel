import type { Metadata } from 'next';
import { CodeBlock } from '@/components/docs/CodeBlock';

export const metadata: Metadata = {
  title: 'MCP Tool Docs',
  description:
    'Use Stellar Intel through AI agents via the Model Context Protocol — install @stellarintel/mcp, run the stdio server, and let agents price off-ramp routes without holding signing keys.',
};

export default function McpPage() {
  return (
    <div className="space-y-8">
      <div>
        <h1 className="text-3xl font-bold text-primary-text">MCP Tool Docs</h1>
        <p className="mt-2 text-lg text-secondary-text">
          Use Stellar Intel through AI agents via the Model Context Protocol (MCP) server.
        </p>
      </div>

      <section id="hosted-endpoint" className="space-y-4">
        <h2 className="text-xl font-semibold text-primary-text">Hosted endpoint</h2>
        <p className="text-secondary-text">
          The deployed app serves the MCP server directly over Streamable HTTP, so a client needs a
          URL and nothing else — no clone, no npm install, no local process:
        </p>
        <CodeBlock language="text" code={`https://stellar-intel.vercel.app/api/mcp`} />
        <CodeBlock
          language="json"
          code={`{
  "mcpServers": {
    "stellar-intel": {
      "type": "http",
      "url": "https://stellar-intel.vercel.app/api/mcp"
    }
  }
}`}
        />
        <p className="text-sm text-secondary-text">
          The endpoint is stateless: send JSON-RPC over <code>POST</code> with{' '}
          <code>Accept: application/json, text/event-stream</code>; there is no{' '}
          <code>Mcp-Session-Id</code> to track. It is built from the same{' '}
          <code>createServer()</code> in <code>lib/mcp/server.ts</code> as the package and the stdio
          dev server, so it serves the same eight tools, prompts and resources as the package.
          Requests are rate-limited to 60 per minute per IP.
        </p>
      </section>

      {/* Not-yet-published notice */}
      <section className="rounded-xl border border-amber-500/30 bg-amber-50 p-6 dark:bg-amber-950/20">
        <h2 className="flex items-center gap-2 text-lg font-semibold text-amber-900 dark:text-amber-200">
          <svg
            className="h-5 w-5 shrink-0"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d="M12 2L1 21h22L12 2zm1 14h-2v2h2v-2zm0-7h-2v5h2V9z" />
          </svg>
          The MCP package is not published yet
        </h2>
        <p className="mt-2 text-sm text-amber-800 dark:text-amber-300">
          <code className="text-xs">@stellarintel/mcp</code> is not yet on npm — running{' '}
          <code className="text-xs">npm install @stellarintel/mcp</code> returns 404 today. Use the{' '}
          <a href="#hosted-endpoint" className="font-medium underline underline-offset-2">
            hosted endpoint
          </a>{' '}
          above, or run the server from this repository (see{' '}
          <a href="#installation" className="font-medium underline underline-offset-2">
            Installation
          </a>{' '}
          below).
        </p>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-primary-text">Overview</h2>
        <p className="text-secondary-text">
          The MCP server exposes Stellar Intel&apos;s off-ramp routing and anchor intelligence to
          MCP-capable agents over stdio or streamable HTTP. It reuses the same routing and
          canonical-hashing logic as the web app.
        </p>
        <p className="text-secondary-text">
          The server ships as <code className="text-accent">@stellarintel/mcp</code>, which is not
          yet published to npm. It runs from this repository today.
        </p>
      </section>

      <section id="installation" className="space-y-4">
        <h2 className="text-xl font-semibold text-primary-text">Installation</h2>
        <p className="text-secondary-text">
          The package is not on npm yet, so install it from this repository:
        </p>
        <CodeBlock
          language="bash"
          code={`git clone https://github.com/ezedike-evan/stellar-intel
cd stellar-intel
npm install`}
        />
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-primary-text">Running the Server</h2>
        <CodeBlock
          language="bash"
          code={`# Build and run the MCP package over stdio (from the repo root)
npm run build --workspace=@stellarintel/mcp   # tsc -> dist/
npm start --workspace=@stellarintel/mcp       # node dist/packages/mcp/src/index.js

# Streamable HTTP instead of stdio — binds http://127.0.0.1:3000/mcp
npx tsx packages/mcp/src/index.ts --transport http --port 3000

# In-repo dev server (stdio only)
npx tsx scripts/mcp/server.ts`}
        />
        <p className="text-sm text-secondary-text">
          Point any MCP-capable client (Claude Desktop, an agent framework, etc.) at the{' '}
          <code>tsx</code> command as a stdio server, or at the <code>/mcp</code> URL when using the
          HTTP transport. The <code>intel.anchor.*</code> tools call the Stellar Intel HTTP API at{' '}
          <code>NEXT_PUBLIC_APP_URL</code> (default <code>http://localhost:3000</code>), so they
          need a running app instance.
        </p>
      </section>

      <section className="space-y-6">
        <h2 className="text-xl font-semibold text-primary-text">Available Tools</h2>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.offramp.quote
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Returns the best net-received quote for a corridor + amount. The rate is sourced from
            the routed anchor&apos;s current price (SEP-38 firm quote, falling back to SEP-24/SEP-6
            fee-adjusted live FX) — it can return <code>RATE_UNAVAILABLE</code> if the anchor cannot
            currently be quoted.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <CodeBlock
                language="json"
                code={`{
  "from": "USDC",
  "to": "NGN",
  "amount": "100"
}`}
              />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output</h4>
              <CodeBlock
                language="json"
                code={`{
  "anchor": "cowrie",
  "quoteId": "<64-hex sha256>",
  "netReceived": "156800",
  "expiresAt": "2026-…Z"
}`}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.offramp.prepare
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Returns an <strong>unsigned</strong> intent envelope plus an unsigned Stellar
            transaction for an agent to sign. The <code>intentHash</code> is the canonical SHA-256
            hash the agent signs.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <p className="mb-2 text-xs text-secondary-text">
                An off-ramp intent without a signature:
              </p>
              <CodeBlock
                language="json"
                code={`{
  "type": "offramp",
  "sourceAsset": "USDC",
  "destinationAsset": "NGN",
  "amount": "100",
  "sender": "GABC…",
  "recipient": "GBDEST…"
}`}
              />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output</h4>
              <CodeBlock
                language="json"
                code={`{
  "unsignedEnvelope": {
    "intent": { … },
    "intentHash": "<sha256-hex>"
  },
  "unsignedTx": "<base64-xdr>"
}`}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.execute
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Carries a prepared intent through to execution.{' '}
            <strong>Stellar Intel never signs anything</strong> — the calling agent signs the{' '}
            <code>intentHash</code> and the <code>unsignedTx</code> from{' '}
            <code>intel.offramp.prepare</code> with its own wallet before calling this tool. The
            server verifies the signed material still matches the prepared intent, then submits the
            transaction to Horizon; any mismatch is rejected before anything reaches the network.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <CodeBlock
                language="json"
                code={`{
  "unsignedEnvelope": {
    "intent": { "type": "offramp", … },
    "intentHash": "<64-hex sha256>"
  },
  "signature": "<base64 ed25519 sig over intentHash>",
  "signedTx": "<base64 signed transaction XDR>"
}`}
              />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output</h4>
              <CodeBlock
                language="json"
                code={`{
  "status": "submitted",
  "hash": "<64-hex tx hash>",
  "ledger": 12345,
  "corridorId": "usdc-ngn",
  "anchorId": "cowrie"
}`}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.anchor.reputation
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Returns 7/30/90-day rolling percentile scorecards for an anchor. Each scorecard shows
            state (<code>ok</code> or <code>insufficient_data</code>), sample size, fill rate,
            settlement latency percentiles (p50/p95), and slippage percentiles (p50/p95).
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <CodeBlock language="json" code={`{ "anchor": "cowrie" }`} />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output (abridged)</h4>
              <CodeBlock
                language="json"
                code={`{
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
    }
  }
}`}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.anchor.sla
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Returns 30-day trailing p50/p95/p99 settle latency for an anchor, overall and per
            corridor, with breach status and a daily p95 series. The state is{' '}
            <code>insufficient_data</code> until 30 completed withdrawals exist, and p99 is null
            below 100.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <CodeBlock
                language="json"
                code={`{ "anchor": "moneygram", "corridor": "usdc-ngn" }`}
              />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output (abridged)</h4>
              <CodeBlock
                language="json"
                code={`{
  "anchorId": "moneygram",
  "windowDays": 30,
  "thresholds": { "p95Ms": 900000, "p99Ms": 3600000 },
  "overall": {
    "sla": { "state": "ok", "p50Ms": 60000, "p95Ms": 240000, "p99Ms": 610000 },
    "breach": { "status": "within", "breaches": [] }
  },
  "history": [{ "day": "2026-11-01", "p95Ms": 230000, "sampleSize": 6 }]
}`}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.anchor.health
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Returns the current status, consecutive failure count, degraded flag, last check
            timestamp, last error message, and staleness flag for a given anchor domain and optional
            asset.
          </p>

          <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <CodeBlock
                language="json"
                code={`{
  "domain": "api.anclap.com",
  "asset": "ARS"
}`}
              />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output</h4>
              <CodeBlock
                language="json"
                code={`{
  "anchorId": "anclap",
  "status": "healthy",
  "consecutiveFailures": 0,
  "degraded": false,
  "lastCheckedAt": "2026-…Z",
  "lastError": null,
  "stale": false
}`}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.probe.coverage
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Answers whether the reputation data is trustworthy yet, so an agent can check before
            believing a score. Same payload as <code>GET /api/reputation/probe-coverage</code> for
            the same moment. Takes no input.
          </p>

          <div className="mt-4">
            <h4 className="mb-2 text-sm font-medium text-primary-text">Output (abridged)</h4>
            <CodeBlock
              language="json"
              code={`{
  "thresholdDays": 90,
  "asOfDay": "2026-…",
  "fleetThresholdMet": false,
  "daysUntilFleetThreshold": 47,
  "anchors": [
    { "anchorId": "cowrie", "continuousDays": 43, "thresholdMet": false }
  ]
}`}
            />
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.leaderboard
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Ranks anchors by corridor, delegating to <code>GET /api/reputation/leaderboard</code>.
            Each entry carries its standing label and the measured/unmeasured distinction the raw
            API expresses as <code>n === 0</code>. Omit the corridor to rank every registered anchor
            globally.
          </p>

          <div className="mt-4">
            <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
            <CodeBlock
              language="json"
              code={`{
  "corridor": "usdc-ngn"
}`}
            />
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.corridors
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Lists every corridor Stellar Intel currently surfaces, with its id, display name, source
            asset, destination fiat currency, country, and the anchors that serve it. Call it before
            any tool that takes a corridor id rather than guessing one. Flag-gated corridors that
            the UI hides are omitted. Takes no input.
          </p>

          <div className="mt-4">
            <h4 className="mb-2 text-sm font-medium text-primary-text">Output (abridged)</h4>
            <CodeBlock
              language="json"
              code={`{
  "count": 6,
  "corridors": [
    {
      "id": "usdc-ngn",
      "displayName": "Nigeria (USDC → NGN)",
      "from": "USDC",
      "fromIssuer": "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
      "fromPeg": "USD",
      "to": "NGN",
      "countryCode": "NG",
      "countryName": "Nigeria",
      "anchors": [
        { "id": "cowrie", "name": "Cowrie", "homeDomain": "cowrie.exchange" }
      ]
    }
  ]
}`}
            />
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.anchor.passes
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Whether one anchor passes the cash-out allowance check right now: clean, fresh and
            fairly priced. Call it just before paying.
          </p>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <CodeBlock language="json" code={`{ "anchor": "zeam" }`} />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output (abridged)</h4>
              <CodeBlock
                language="json"
                code={`{
  "anchorId": "zeam",
  "passes": false,
  "reasons": [
    { "code": "PRICE_OFF_MARKET", "detail": "quote is -9690 bps from market on usdc-brl, limit 500" }
  ],
  "checks": { "clean": true, "fresh": true, "fairlyPriced": false },
  "source": "offchain"
}`}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.anchors.passing
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Which anchors on a corridor pass that check, best priced first, and why the others do
            not. Use it to choose whom to pay.
          </p>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <CodeBlock language="json" code={`{ "corridor": "usdc-brl" }`} />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output (abridged)</h4>
              <CodeBlock
                language="json"
                code={`{
  "corridor": "usdc-brl",
  "passing": [{ "anchorId": "anchor-a", "passes": true, "reasons": [] }],
  "failing": [{ "anchorId": "zeam", "passes": false, "reasons": [{ "code": "PRICE_OFF_MARKET" }] }]
}`}
              />
            </div>
          </div>
        </div>

        <div className="rounded-xl border border-border p-5">
          <h3 className="flex items-center gap-2 text-lg font-semibold text-primary-text">
            <span className="rounded bg-accent-subtle px-2 py-0.5 text-xs font-medium text-accent">
              TOOL
            </span>
            intel.record.contract
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Where the on-chain anchor health record lives and how to read it yourself. Takes no
            input.
          </p>

          <div className="mt-4 grid gap-4 md:grid-cols-2">
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Input</h4>
              <CodeBlock language="json" code={`{}`} />
            </div>
            <div>
              <h4 className="mb-2 text-sm font-medium text-primary-text">Output (abridged)</h4>
              <CodeBlock
                language="json"
                code={`{
  "network": "testnet",
  "contractId": "CADWP7R2B7YRDDXPHZUKTETSH3YP2BOMNR5KOWES75JAW3ISKEYINVGP"
}`}
              />
            </div>
          </div>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-primary-text">Prompts</h2>
        <p className="text-secondary-text">
          The server also registers three prompts, so an agent can start from an intent instead of
          assembling the tool calls itself.
        </p>
        <div className="rounded-xl border border-border p-5">
          <h3 className="text-lg font-semibold text-primary-text">intel.offramp.choose-anchor</h3>
          <p className="mt-2 text-sm text-secondary-text">
            Arguments <code>{'{ from, to }'}</code>. Compares the anchors available on a corridor so
            the agent can pick one before quoting.
          </p>
        </div>
        <div className="rounded-xl border border-border p-5">
          <h3 className="text-lg font-semibold text-primary-text">
            intel.offramp.quote-and-prepare
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Arguments <code>{'{ from, to, amount, sender, recipient }'}</code>. Walks quote →
            prepare → execute, leaving the signature to the agent.
          </p>
        </div>
        <div className="rounded-xl border border-border p-5">
          <h3 className="text-lg font-semibold text-primary-text">
            intel.allowance.check-before-pay
          </h3>
          <p className="mt-2 text-sm text-secondary-text">
            Arguments <code>{'{ from, to, amount }'}</code>. Shortlists passing anchors, quotes,
            re-checks just before paying, and stops with reasons when nothing passes.
          </p>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-primary-text">Security Model</h2>
        <div className="rounded-xl border border-border bg-bg-subtle p-5">
          <p className="text-sm text-secondary-text">
            <strong>Non-custodial by design.</strong> The MCP server never holds signing keys. It
            can <em>prepare</em> intents and unsigned transactions, and <code>intel.execute</code>{' '}
            only <em>verifies</em> material the sender&apos;s own wallet has already signed — the
            intent hash and the transaction itself — before submitting to Horizon. Nothing can be
            spent without a signature produced outside this server, and signed material that no
            longer matches the prepared intent is rejected.
          </p>
        </div>
      </section>

      <section className="space-y-4">
        <h2 className="text-xl font-semibold text-primary-text">Testing</h2>
        <p className="text-secondary-text">Tests are located in the main app repository:</p>
        <CodeBlock
          language="bash"
          code={`# Unit tests
npm run test -- tests/mcp-offramp.spec.ts

# E2E tests (spawns server + real MCP client, stdio and HTTP)
npm run test -- tests/mcp-e2e.spec.ts tests/mcp-http-e2e.spec.ts`}
        />
      </section>

      <section className="rounded-xl border border-border bg-bg-subtle p-6">
        <h2 className="text-lg font-semibold text-primary-text">Related resources</h2>
        <ul className="mt-3 space-y-2 text-sm">
          <li>
            <a
              href="https://github.com/ezedike-evan/stellar-intel/blob/main/docs/MCP.md"
              target="_blank"
              rel="noopener noreferrer"
              className="text-accent hover:underline"
            >
              MCP docs in repository →
            </a>
          </li>
          <li>
            <a href="/docs/quickstart" className="text-accent hover:underline">
              Quickstart guide →
            </a>
          </li>
        </ul>
      </section>
    </div>
  );
}
