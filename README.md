# Stellar Intel

[![License: MIT](https://img.shields.io/github/license/Ezedike-Evan/stellar-intel?style=flat-square)](LICENSE)
[![CI](https://img.shields.io/github/actions/workflow/status/Ezedike-Evan/stellar-intel/ci.yml?branch=main&style=flat-square&label=ci)](https://github.com/Ezedike-Evan/stellar-intel/actions/workflows/ci.yml)
[![Coverage](https://img.shields.io/codecov/c/github/Ezedike-Evan/stellar-intel?style=flat-square)](https://codecov.io/gh/Ezedike-Evan/stellar-intel)
[![Deployed on Vercel](https://img.shields.io/badge/deploy-vercel-000?style=flat-square&logo=vercel)](https://stellar-intel.vercel.app)
[![Conventional Commits](https://img.shields.io/badge/commits-conventional-fe5196?style=flat-square&logo=conventionalcommits)](https://www.conventionalcommits.org)

**A public health and reputation record for Stellar off-ramp anchors — with a
non-custodial execution path built on it.**

Stellar Intel probes every registered anchor several times a day and writes
down what it finds: whether the endpoint answered, whether its `stellar.toml`
still parses, whether the issuer still matches the asset on-chain, and whether
a quote was available. Those observations accumulate into a published,
method-documented reputation score, and the same interface lets you settle an
off-ramp as a signed intent without this project ever holding your funds.

The record comes first because it is the part that works without anyone's
cooperation. Built for users sending money home across Africa, Latin America
and Southeast Asia via Stellar anchors — and for anyone who has to choose an
anchor and would rather not do it on faith.

<p align="center">
  <em>Live demo → <a href="https://stellar-intel.vercel.app">stellar-intel.vercel.app</a></em>
</p>

---

## Table of contents

- [Live on testnet](#live-on-testnet)
- [What is new for Full Orbit](#what-is-new-for-full-orbit)
- [Why this exists](#why-this-exists)
- [Tech stack](#tech-stack)
- [How to run](#how-to-run)
- [Environment variables](#environment-variables)
- [Documentation](#documentation)
- [Contributing](#contributing)
- [Contributors](#contributors)
- [License](#license)

---

## Live on testnet

The health record is a Soroban contract on Stellar testnet. There is no mainnet contract yet; see
[docs/MAINNET_LAUNCH.md](docs/MAINNET_LAUNCH.md).

**Contract:** [`CADWP7R2B7YRDDXPHZUKTETSH3YP2BOMNR5KOWES75JAW3ISKEYINVGP`](https://stellar.expert/explorer/testnet/contract/CADWP7R2B7YRDDXPHZUKTETSH3YP2BOMNR5KOWES75JAW3ISKEYINVGP)

Three cash-outs of 5 testnet USDC were paid through the app to the Stellar test anchor. A test script
signed them in place of the Freighter extension.

| Date (UTC)        | Payment                                                                                                                                                      |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 2026-12-24, 20:07 | [`b9d0a8cd…`](https://stellar.expert/explorer/testnet/tx/b9d0a8cded4e76e87fccd697f710bcbe29bdf2cdc3329b636bd0d8f5acb2a2e2)                                   |
| 2026-12-24, 21:41 | [`197a5995…`](https://stellar.expert/explorer/testnet/tx/197a5995dd1068b8ae7d0cabef0d135b9bbd15566ecd37f9c491958d5d1010b7)                                   |
| 2026-12-25, 13:06 | [`62067f07…`](https://stellar.expert/explorer/testnet/tx/62067f074b37bd188a411804173de4f13da98b1109f0968396cf204304fc35e6), after reading the contract above |

---

## What is new for Full Orbit

Stellar Intel existed before the hackathon. The work below was merged from 15 December 2026 on;
[everything since the last earlier commit](https://github.com/Ezedike-Evan/stellar-intel/compare/103a151e689a82e8ca94ed150e01294e9d6187f8...dev)
is one comparison.

- **A check before you pay.** The app checks an anchor's health and price before a cash-out and again before
  signing. A confirmed fault stops the payment; anything it cannot verify needs your consent
  ([#2629](https://github.com/Ezedike-Evan/stellar-intel/pull/2629)).
- **A health record on-chain.** Each anchor's record now holds a status and the time it was checked, plus its
  price against the market when the anchor gives a firm quote, on a new testnet contract
  ([#2619](https://github.com/Ezedike-Evan/stellar-intel/pull/2619),
  [#2637](https://github.com/Ezedike-Evan/stellar-intel/pull/2637)).
- **A complete testnet cash-out,** on the anchor's page or inside the app
  ([#2634](https://github.com/Ezedike-Evan/stellar-intel/pull/2634),
  [#2639](https://github.com/Ezedike-Evan/stellar-intel/pull/2639)).
- **Bad prices never rank best.** Quotes far from the market rate are flagged
  ([#2582](https://github.com/Ezedike-Evan/stellar-intel/pull/2582)).
- **The same check for agents,** as an MCP tool that lists the anchors passing right now
  ([#2589](https://github.com/Ezedike-Evan/stellar-intel/pull/2589)).

**Unfinished, or a stand-in:**

- The contract is on testnet only and has not had an outside audit.
- No cash-out outcomes are published on-chain yet, so reputation scores read "no data". The health records are
  real.
- The testnet cash-outs went to the Stellar test anchor, which pays out no real money.
- `testnet-broken-anchor` is broken on purpose, to show a refusal.
- Cash-out inside the app is on for testnet builds and off for mainnet, including the live site.

---

## Why this exists

Moving a dollar from a wallet in San Francisco to a bank account in Lagos, Buenos
Aires, or Manila is still a small act of faith. Rates drift between the quote
and the signature, anchors fail silently, and the user finds out forty minutes
later when nothing lands. Every serious stablecoin corridor has the same three
unsolved problems: **which anchor is actually cheapest right now**, **will it
honour the quote**, and **is it up**.

Nobody publishes the answers. An anchor's `stellar.toml` says what it supports;
it does not say whether that was true this morning. Stellar Intel answers the
third question directly and the first two as the data allows.

1. **The record.** <!-- fleet:start -->**13 registered anchors** across 10 corridors in 7 countries, probed several times a day across four signals — uptime, quote availability, issuer mismatch, TOML integrity. The directory lists 19 routable and 9 health-only operators.<!-- fleet:end --> Samples accumulate; the scoring method is published in
   [`docs/ANCHOR_REPUTATION.md`](docs/ANCHOR_REPUTATION.md), and small samples
   are labelled as small rather than averaged into confidence they have not
   earned.
2. **The execution path.** An off-ramp expressed as a signed **intent** —
   _"withdraw $100 USDC to this NGN account, at or better than this rate,
   before this deadline"_ — routed to an anchor that can satisfy it and ranked
   on landed value rather than headline rate.
3. **The agent surface.** An MCP server exposes the same primitives the web UI
   uses, so an agent can read the record and execute against it.

Non-custodial by construction: every leg is signed by the user, the anchor
takes custody under SEP-24, Stellar enforces atomicity. We never touch funds.

**One honest caveat, because it changes what (2) means today.** Firm SEP-38
quotes are scarce on the live network: as of 2026-08-05, one of the then-seven
registered anchors (fewer today, after MyKobo's delisting on 2026-09-06) advertises a quote server at all, and it does not quote the
corridor it is registered for. Ranking across firm quotes is a capability that
becomes real as anchors adopt SEP-38, not one that is real today. The evidence,
and what is measured in the meantime, is in
[`docs/POSITIONING.md`](docs/POSITIONING.md).

What this is and is not lives in
[**docs/POSITIONING.md**](docs/POSITIONING.md); the request/quote/sign/settle
flow and the Soroban oracle wiring live in
[**docs/ARCHITECTURE.md**](docs/ARCHITECTURE.md).

---

## Tech stack

| Layer         | Technology                       |
| ------------- | -------------------------------- |
| Framework     | Next.js 16, React 19, TypeScript |
| Styling       | Tailwind CSS v4                  |
| Data fetching | SWR                              |
| Blockchain    | `@stellar/stellar-sdk` v17       |
| Deployment    | Vercel                           |

---

## How to run

**Prerequisites:** Node.js 22 or 24 (the versions CI tests), npm. On other versions `npm install` may have to
compile `better-sqlite3`, which needs C++ build tools.

```bash
# Clone the repository
git clone https://github.com/Ezedike-Evan/stellar-intel.git
cd stellar-intel

# Install dependencies
npm install

# Copy the example environment file. It runs on testnet as it is.
cp .env.example .env.local

# Start the development server
npm run dev
```

The app will be available at `http://localhost:3000`.

```bash
# Type-check the codebase
npm run typecheck

# Lint
npm run lint

# Production build
npm run build
```

---

## Environment Variables

Copy `.env.example` to `.env.local` and set the following variables. The server
validates these at boot in `lib/env.ts` and fails fast on a missing or
malformed required value.

| Variable                         | Required | Default                                      | Description                                                               |
| -------------------------------- | -------- | -------------------------------------------- | ------------------------------------------------------------------------- |
| `NEXT_PUBLIC_STELLAR_NETWORK`    | Yes      | `mainnet`                                    | Stellar network (`mainnet`, `testnet` or `futurenet`).                    |
| `NEXT_PUBLIC_HORIZON_URL`        | Yes      | `https://horizon.stellar.org`                | Horizon server URL.                                                       |
| `NEXT_PUBLIC_USDC_ISSUER`        | Yes      | —                                            | USDC issuer public key (`G…`, 56 chars). Validated; no default.           |
| `NEXT_PUBLIC_STELLAR_EXPERT_URL` | No       | `https://api.stellar.expert/explorer/public` | Stellar Expert API base for transaction links.                            |
| `NEXT_PUBLIC_APP_NAME`           | Yes      | —                                            | Display name used in the UI. Validated; no default (boot fails if unset). |
| `ADMIN_SECRET_KEY`               | Yes\*    | —                                            | \*Required only to access `/admin/disputes` and admin API routes.         |

`.env.example` points at the Stellar testnet. To run on mainnet instead, set:

```bash
NEXT_PUBLIC_STELLAR_NETWORK=mainnet
NEXT_PUBLIC_HORIZON_URL=https://horizon.stellar.org
NEXT_PUBLIC_USDC_ISSUER=GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN
NEXT_PUBLIC_STELLAR_EXPERT_URL=https://api.stellar.expert/explorer/public
```

A testnet build offers only the Stellar test anchor (USDC to USD, 1 to 10 USDC) and signs
only for testnet. Set Freighter to Testnet to use it.

### Server-side / production

`.env.example` also assigns the variables below. Where Required is not No, it names the part of
the stack that needs the variable.

| Variable                             | Required            | Description                                                                                                                               |
| ------------------------------------ | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `NEXT_PUBLIC_INTENT_FLOW`            | No                  | Feature flag: the signed-intent off-ramp path is off unless set to `true`.                                                                |
| `NEXT_PUBLIC_REQUIRE_KEY_FOR_WRITES` | No                  | Feature flag: require a caller key with write scope for intents, reputation appends, and disputes.                                        |
| `MCP_MAX_INTENT_AMOUNT`              | No                  | Largest source amount an agent may prepare or execute in one MCP call. A per-key `maxIntentAmount` can only lower it. Unset means no cap. |
| `CALLER_TOKEN_SECRET`                | No                  | HMAC-SHA256 secret (32+ random characters) for signed short-lived caller tokens. Caller tokens are disabled while it is unset.            |
| `ROUTING_STRATEGY`                   | No                  | Router selection strategy: `first-match` (default) or `scored` (multi-factor solver).                                                     |
| `FEE_BUDGET_PCT`                     | No                  | Router fee budget as a percentage of the amount, e.g. `1` for 1%. `lib/env.ts` uses `100` when unset.                                     |
| `SOROSWAP_API_KEY`                   | Swap hops           | Soroswap aggregator API key for the swap hop connector, which throws `SoroswapConfigError` when it is unset.                              |
| `CRON_SECRET`                        | Reputation pipeline | Shared secret required by the cron-triggered routes (publisher tick, reconcile, refresh).                                                 |
| `REPUTATION_BACKEND`                 | No                  | Reputation store backend: `sqlite` (default) or `postgres`.                                                                               |
| `DATABASE_URL`                       | Reputation pipeline | Postgres connection string for the reputation store. Setting it implies the postgres backend.                                             |
| `LOG_LEVEL`                          | No                  | Pino log level: `trace`, `debug`, `info`, `warn` or `error` (default `info`).                                                             |
| `METRICS_RESET_WINDOW_MS`            | No                  | Metrics rolling-window length in milliseconds (default `3600000`, one hour).                                                              |
| `ORACLE_CONTRACT_ID`                 | Publisher           | Soroban reputation oracle contract address, required by `scripts/init-oracle-registry.ts` and the publisher.                              |
| `STELLAR_NETWORK`                    | Publisher           | Network the publisher signs against: `mainnet` or `testnet`. No default, since it signs real transactions.                                |
| `NEXT_PUBLIC_ORACLE_RECORD_NETWORK`  | Record reads        | Network the health record contract lives on: `testnet` (default) or `mainnet`.                                                            |
| `PUBLISHER_SECRET`                   | Publisher           | Secret key of an account registered as a publisher on the oracle contract, required by the publisher CLI and `/api/publisher/tick`.       |

[`docs/ARCHITECTURE.md` §11](docs/ARCHITECTURE.md#11-environment-variable-schema) is the
exhaustive list, including the optional variables left commented out in `.env.example`.

---

## Developer Portal

The interactive developer portal — with API reference, quickstart guides,
authentication docs, SDK documentation, and a live API playground — is at
[**stellar-intel.vercel.app/docs**](https://stellar-intel.vercel.app/docs).

## Documentation

The full doc surface lives under [`docs/`](docs/). Start with:

| Document                                               | What it covers                                                                                                                     |
| ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------- |
| [docs/POSITIONING.md](docs/POSITIONING.md)             | What this is and is not; ROZO and SDF Anchor Directory, with checkable evidence.                                                   |
| [docs/PROPOSAL.md](docs/PROPOSAL.md)                   | Longer-form project thesis: what this is for, what it stopped claiming, and how it is sequenced.                                   |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)           | System diagram, intent router, Soroban oracle, MCP/agent surface, SEP-10/24/38 flow.                                               |
| [docs/ROADMAP.md](docs/ROADMAP.md)                     | Milestone waves v1.0 → v6, with tickable per-wave scope.                                                                           |
| [docs/INTENT_API.md](docs/INTENT_API.md)               | Intent schema, signing rules, replay protection, `curl` + TS snippets.                                                             |
| [docs/ONRAMP.md](docs/ONRAMP.md)                       | On-ramp (fiat → Stellar) flow: indicative quotes, trustlines, claimable balances, limits, KYC.                                     |
| [docs/GRAPHQL_API.md](docs/GRAPHQL_API.md)             | Additive GraphQL surface over the same REST v1 resources — schema, example queries, error shape.                                   |
| [docs/ANCHOR_REPUTATION.md](docs/ANCHOR_REPUTATION.md) | Scoring methodology, composite formula, dispute process.                                                                           |
| [docs/ORACLE_SPEC.md](docs/ORACLE_SPEC.md)             | Soroban contract interface, consumer examples, publisher whitelist policy.                                                         |
| [docs/ORACLE_MIGRATION.md](docs/ORACLE_MIGRATION.md)   | v1 → v2 corridor storage migration: runbook, idempotency, and the v1 compatibility guarantee.                                      |
| [docs/MCP.md](docs/MCP.md)                             | Tool list, hosted `POST /api/mcp` endpoint, local `npx tsx scripts/mcp/server.ts` dev server, example prompts, agent-safety notes. |
| [docs/AGENT_POSITIONING.md](docs/AGENT_POSITIONING.md) | How agent builders should route between Stellar Intel (anchors/fiat exit) and ROZO (chains).                                       |
| [docs/SECURITY.md](docs/SECURITY.md)                   | Non-custodial guarantee, key handling, disclosure email, supply-chain policy.                                                      |
| [docs/FAQ.md](docs/FAQ.md)                             | "Is this custodial?", "what if an anchor fails?", "how are we different?".                                                         |

---

## Contributing

Contributions are welcome. Please read [CONTRIBUTING.md](CONTRIBUTING.md) before
opening a pull request.

All contributors are expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

Good places to start:

- Issues tagged [`good-first-issue`](https://github.com/Ezedike-Evan/stellar-intel/labels/good-first-issue) — scoped, unblocked, reviewer-ready.
- Issues tagged [`help-wanted`](https://github.com/Ezedike-Evan/stellar-intel/labels/help-wanted) — larger tickets actively looking for owners.
- Anchor integrations — see [docs/ANCHOR_ONBOARDING.md](docs/ANCHOR_ONBOARDING.md).

---

## Contributors

Thanks to everyone who has shipped code, docs, designs, or anchor integrations
for Stellar Intel.

<!-- Contributors table — maintained manually; every merged contributor is added a row. -->

<table>
  <tr>
    <td align="center" width="140">
      <a href="https://github.com/Ezedike-Evan">
        <img src="https://github.com/Ezedike-Evan.png?size=100" width="80" height="80" alt="Evan Ezedike" /><br />
        <sub><b>Evan Ezedike</b></sub>
      </a><br />
      <sub>Creator &amp; maintainer</sub><br />
      <sub>💻 📖 🏗️ 🚧</sub>
    </td>
    <td align="center" width="140">
      <a href="https://github.com/Ezedike-Evan/stellar-intel/blob/main/CONTRIBUTING.md">
        <img src="https://avatars.githubusercontent.com/u/0?v=4&size=100" width="80" height="80" alt="Your name here" style="opacity:0.5" /><br />
        <sub><b>Your name here</b></sub>
      </a><br />
      <sub>Open a PR →</sub>
    </td>
  </tr>
</table>

Emoji key follows the [all-contributors](https://allcontributors.org/docs/en/emoji-key)
spec: 💻 code · 📖 docs · 🎨 design · 🏗️ infrastructure · 🚧 maintenance · 🔌 anchor integration.

---

## License

[MIT](LICENSE)
