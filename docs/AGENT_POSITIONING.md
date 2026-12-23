# Agent Positioning: Stellar Intel vs. ROZO

**Last reviewed:** 2026-12-23

Both surfaces are consumed by AI agents over MCP, and both touch
cross-border money movement — but they abstract different problems. An
agent (or the person wiring one up) choosing between them should be able
to tell in one read which tool answers which question.

## The short version

- **ROZO** abstracts **chains**. It answers "how do I pay or settle this
  asset from A to B" — intents that move value across chains. Their own
  IntentPay documentation describes ROZO-owned prefunded inventory rather than
  a named bridge; see [`POSITIONING.md`](POSITIONING.md) for sources, and do
  not differentiate on the rail, which is an implementation detail.
- **Stellar Intel** abstracts **anchors**. It answers "what will I actually
  receive if I exit this asset to fiat, and which anchor should I trust to
  do it" — quote comparison, execution, and trust scoring across Stellar
  SEP-24/38 anchors.

If the question is "move this value across chains," that's ROZO. If the
question is "what's my best fiat exit price, and is this anchor reliable,"
that's Stellar Intel.

## Why the distinction matters for agent builders

An agent that only sees two MCP servers with vaguely similar-sounding
off-ramp/payment tools has no way to route correctly without reading
external docs. Mis-routing here isn't cosmetic — picking the wrong tool
means either quoting a bridge as if it were a fiat off-ramp, or trying to
move cross-chain value through a tool that only understands Stellar
anchors. The tool descriptions themselves (see
[docs/MCP.md](MCP.md) and the `lib/mcp/tools/*.ts` registrations) carry
this framing so an agent can disambiguate at the point of tool selection,
without needing this document as context. The same tools are served over hosted
Streamable HTTP at `/api/mcp` ([`app/api/mcp/route.ts`](../app/api/mcp/route.ts)),
with no install required.

## Side by side

|                      | ROZO                                  | Stellar Intel                                                         |
| -------------------- | ------------------------------------- | --------------------------------------------------------------------- |
| Abstracts            | Chains                                | Anchors                                                               |
| Core question        | "Pay/bridge this across chains"       | "Best fiat exit price + anchor trust"                                 |
| Primitive            | Cross-chain payment/settlement intent | Off-ramp quote + intent, scored against anchor reputation             |
| Output an agent gets | A cross-chain settlement              | `netReceived`, `anchor`, trust/reputation signal, unsigned tx to sign |

## The cash-out allowance flow

1. **The agent** asks `intel.anchors.passing` (argument `corridor`, e.g.
   `usdc-brl`) for the anchors that pass, or calls `intel.anchor.passes`
   (argument `anchor`) to check one. Both take optional `maxStalenessSeconds`
   (default 3600) and `maxDeviationBps` (default 500). The verdict is computed
   off chain today, by [`lib/reputation/allowance.ts`](../lib/reputation/allowance.ts).
2. **The agent** selects an anchor and requests payment through the user's
   Warden allowance, a smart account the user controls.
3. **Warden** runs `__check_auth` and reads the anchor's on-chain health record.
   It refuses authorization unless the record is clean, fresh, and its price is
   within the allowance's threshold.
4. **The user's account** pays the anchor directly. Stellar Intel never holds
   the user's keys or funds ([non-custody boundary](NON_CUSTODY.md)).
5. **The agent or user** can verify the record: `intel.record.contract` (no
   arguments) returns the network, contract id, RPC endpoint, a
   `stellar.expert` explorer link and a command that reads the record directly.

Stellar Intel publishes the health record; Warden enforces the allowance
against it; the user holds the keys and controls the account. The MCP tools are
registered in [`lib/mcp/server.ts`](../lib/mcp/server.ts) and their definitions
live under [`lib/mcp/tools/`](../lib/mcp/tools/).

## Where this shows up in this repo

- [docs/MCP.md](MCP.md) — MCP server tool list, carries the same framing.
- [`app/api/mcp/route.ts`](../app/api/mcp/route.ts) — hosted Streamable HTTP endpoint serving the same tool set.
- [`lib/mcp/tools/quote.ts`](../lib/mcp/tools/quote.ts) and
  [`lib/mcp/tools/prepare.ts`](../lib/mcp/tools/prepare.ts) — the
  `intel.offramp.quote` / `intel.offramp.prepare` tool descriptions state the
  anchor/fiat-exit scope inline, for agents that only see the tool
  descriptions and never read this file.
- [docs/ROADMAP.md](ROADMAP.md) — v4 agent-surface milestones.

Related: [#794](https://github.com/ezedike-evan/stellar-intel/issues/794)
(epic).
