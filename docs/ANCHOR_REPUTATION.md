# Anchor Reputation

**Last reviewed:** 2026-12-22

Every quote, fill, failure, and settlement latency an anchor produces is recorded
as an **outcome**. Outcomes aggregate into a public, user-verifiable score. The
goal is carrot, not stick: an anchor earns a track record it can point to.

Source of truth: [`lib/reputation/`](../lib/reputation/),
[`types/reputation.ts`](../types/reputation.ts), the
`/api/reputation/*` routes, and the Soroban contract in
[`contracts/reputation/`](../contracts/reputation/) (see
[`docs/ORACLE_SPEC.md`](ORACLE_SPEC.md)).

## Two records, never added together

This project keeps two separate records about an anchor, and the difference
between them is the difference between what we watched and what a user lived
through.

|          | **Health**                                               | **Reputation**                       |
| -------- | -------------------------------------------------------- | ------------------------------------ |
| Measures | What we observed by probing                              | What happened when someone settled   |
| Signals  | uptime, quote availability, issuer match, TOML integrity | fill rate, settlement time, slippage |
| Source   | `probe_samples`, written on each probe sweep             | `outcome_log`, written on settlement |
| Needs    | nothing from the anchor or the user                      | real completed transactions          |
| Method   | `lib/reputation/health.ts`                               | `lib/reputation/composite.ts`        |

Health **never contributes to the composite score**. An anchor can be perfectly
healthy and still carry no reputation score at all, and that is the honest
reading: it has not performed badly, it has not been observed performing.

Both are published. Anything that reports one is labelled with which one it is —
the leaderboard response carries an explicit
`basis: { reputation: 'execution-outcomes', health: 'probe-observations' }`.

## Probe-derived health

Defined in [`lib/reputation/health.ts`](../lib/reputation/health.ts). Every
registered anchor is probed on each sweep (target every fifteen minutes; the measured
cadence is shown on this page) across four signals, each
stored as a `ProbeKind` row in `probe_samples`, keyed by the anchor's probe
domain (`serviceDomain ?? homeDomain`):

| Signal             | `ProbeKind`       | What it checks                                                     |
| ------------------ | ----------------- | ------------------------------------------------------------------ |
| Uptime             | `uptime`          | The anchor's `stellar.toml` resolves and is reachable.             |
| Quote availability | `quote`           | A SEP-38 quote round-trip returns a quote.                         |
| Issuer match       | `issuer-mismatch` | The issuer the anchor advertises still matches the asset on-chain. |
| TOML integrity     | `toml-integrity`  | The `stellar.toml` still parses and validates.                     |

The health score is a weighted mean over the signals that were **actually
sampled**, with the weights renormalised across exactly those:

```
healthScore = Σ wᵢ · successRateᵢ ÷ Σ wᵢ      (over signals with samples > 0)

HEALTH_WEIGHTS = { uptime: 0.4, quoteAvailability: 0.2,
                   issuerMatch: 0.2, tomlIntegrity: 0.2,
                   depositAvailability: 0 }
```

Uptime carries the most weight because it is the signal a user feels first: an
anchor that does not answer cannot be used at any price.

`depositAvailability` is reported next to the four scored signals and has weight 0:
the SEP-24 deposit probe (one sample per deposit asset, stored as kind `deposit`)
says whether an anchor has switched deposits off while withdrawals keep working, which
is a different question from whether it is healthy to withdraw through today. Its rows
are also left out of the sample count, the score threshold and the probing streak, so
the withdraw-side numbers read the same with or without a deposit sweep. A disabled
deposit is a verdict about the anchor; a deposit probe that could not complete is not.

### A check that could not complete is not a failure by the anchor

For the two comparison signals — issuer match and TOML integrity — a probe row
counts only if it either succeeded or produced that signal's own verdict:
`mismatch` for the issuer check, `integrity` for the TOML check. A row that
failed for any other reason means the check never reached a verdict, and it is
excluded from the signal's counts entirely and reported separately as
`incomplete`.

This is not a technicality. MoneyGram's issuer check has 583 rows in the ledger,
zero successes, and has never once returned `mismatch` — every failure is
`unknown`, meaning the check did not complete. Counting those as failures would
publish "issuer match: 0%" about a real company on a public page, which is an
accusation the data does not support. The probe layer already draws this
distinction; `probeIssuerMismatch` documents that an unreachable result "covers
both a genuine mismatch … and a probe that could not complete".

Uptime and quote availability are liveness observations rather than comparisons,
so every failure counts for those two: a request that did not come back is the
answer, whatever the transport reason.

Two further rules follow from the renormalisation, and both are deliberate:

- **A signal that was never sampled scores nothing, not zero.** If the quote
  sweep has not run for an anchor, that anchor has not failed quote
  availability — the question was not asked. Its `successRate` is `null`, and
  the UI prints `not sampled` rather than `0%`.
- **Below `MIN_HEALTH_SAMPLES` (12, roughly one hour of probing) no score is
  published.** The signals are still reported, because they are observations
  and they are true; the state is `insufficient_data` and `healthScore` is
  `null`.

`observedDays` and `continuousDays` come from the same
`buildProbeCoverageReport` that backs `GET /api/reputation/probe-coverage`, so
the two surfaces cannot disagree. A streak whose last observation is older than
yesterday is reported as `0` — an anchor last probed a week ago is not on a
seven-day run.

## Price check

An anchor's quoted rate is compared with a market reference.

**Reference mid** (`lib/fx/reference-mid.ts`, `referenceMidPrice`):

- USDC is taken as 1 USD and converted with the USD to fiat rate (`source: 'fx'`).
- A fiat-pegged asset uses the rate from its peg to the fiat (`source: 'fx'`).
- Any other asset uses the SDEX order book mid against USDC, then USD to fiat
  (`source: 'sdex+fx'`). A spread wider than `MAX_SPREAD_RATIO` (5%) is refused.

**Two FX sources** (`lib/fx/rates.ts`): open.er-api and currency-api. Either one
alone is enough. When both answer and differ by more than
`FX_MAX_SOURCE_DISAGREEMENT` (3%), neither is used and there is no reference.
Each source is cached for 10 minutes.

**Deviation** (`lib/fx/deviation.ts`): `(quoted - reference) / reference` in
basis points. Negative means the user receives less than market. For a recorded
SEP-38 price the quoted rate is `1 / total_price`, fees included. Example: a
`total_price` of 0.185 USDC per BRL is 5.405 BRL per USDC; against a reference
of 5.8 that is -681 bps.

**Limits applied:**

- `OFF_MARKET_DEVIATION_BPS` (2000): a quote beyond it is marked off market and
  not ranked as best.
- `DEFAULT_ALLOWANCE_THRESHOLDS.maxDeviationBps` (500,
  `lib/reputation/allowance.ts`): beyond it the allowance check refuses the
  anchor. Only the anchor's own SEP-38 quote counts: our
  estimates are built from the reference itself. Without one it refuses with
  `PRICE_UNKNOWN`, and with `PRICE_REJECTED` when the quote contradicts itself.

**On every probe run** (`probePriceDeviation`, `lib/reputation/probe.ts`): each
SEP-38 anchor's `/price` for 100 units is compared with the reference mid, per
corridor, as `buy_amount / sell_amount` (`priceDeviationBps`,
`lib/reputation/price-sanity.ts`). The signed basis points are stored in the
`value` of a `price` probe row, and a row beyond `PRICE_DEVIATION_LIMIT_BPS`
(500, `lib/reputation/thresholds.ts`) is recorded as a mismatch. When there is no
reference the row has no value and is not held against the anchor. These rows do
not change any score.

**Inverted quotes** (`detectQuoteInversion`, `lib/reputation/price-sanity.ts`):
SEP-38 `price` is sell units per buy unit, so the buy amount should be near
`sell / price`. A quote is inverted when `buy_amount` is within 2% of
`sell_amount x price` and more than 50% away from `sell / price`. Zeam's capture
for 100 USDC to BRL (`price` 0.17, `buy_amount` 17, where about 588 was
expected) is recorded as `quote inverted: ...`, even without a reference rate.

**What this cannot see:** fees charged outside the quote, the difference between
an indicative and a firm quote, and corridors with no FX source.

## Composite score

Defined in [`lib/reputation/composite.ts`](../lib/reputation/composite.ts):

```
score = fillRate × (1 − slippage) ÷ (settleSeconds / NORM_SETTLE_SECONDS)
```

- `fillRate` — fraction of quotes that settled, `[0, 1]`.
- `slippage` — fractional gap between quoted and delivered value, `[0, 1]`.
- `settleSeconds` — median settlement time; floored at `MIN_SETTLE_SECONDS` (1).
- `NORM_SETTLE_SECONDS = 300` — the "baseline fast" reference.

A score of **1.0** = perfect fill, zero slippage, settled at exactly the 300 s
reference. **> 1.0** = faster than reference. Higher is better.

### Two known divergences between this document and the code

Stated here rather than left for a reader to discover, because a published
method that does not match the running code is worse than no published method.

1. **The leaderboard does not rank on the formula above.** `composite()` is the
   formula published here and written on-chain. The corridor leaderboard, the
   standings page and `lib/reputation/scores.ts` all rank on
   `weightedComposite()` instead — a clamped `0.4 × fill + 0.3 × (1 −
slippage/0.05) + 0.3 × (1 − settle/300)` bounded to `[0, 1]`. The two produce
   different orderings. `lib/reputation/composite.ts` acknowledges the split in
   its own comments; the choice is still open (the follow-up to #917).
2. **`state` flips at one outcome, not thirty.** `MIN_SAMPLES = 1` in
   `lib/reputation/aggregate.ts` is what moves a scorecard from
   `insufficient_data` to `ok`. `MIN_OUTCOMES_THRESHOLD = 30` is a _display_
   threshold only — it gates the "Collecting Data" notice in the UI. The
   progression table below describes the display threshold.

## Score bands

[`lib/reputation/bands.ts`](../lib/reputation/bands.ts) maps a raw score to a band
via `SCORE_THRESHOLDS` (`getScoreBand` / `getBandLabel`) so the UI can render
confidence labels rather than raw floats.

## Storage

The reputation store is pluggable (`lib/reputation/store.ts`):

- **Dev** — SQLite ([`lib/reputation/sqlite.ts`](../lib/reputation/sqlite.ts)).
- **Prod** — Postgres ([`lib/reputation/postgres.ts`](../lib/reputation/postgres.ts)).

Aggregation, bucketing, reconciliation, locking, and PII redaction live alongside
(`aggregate.ts`, `buckets.ts`, `reconcile.ts`, `lock.ts`, `redact.ts`). Migrations
are in `lib/reputation/migrations/`.

## API

| Method & path                                        | Purpose                                                                                                                        |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `GET /api/reputation/actuarial`                      | settlement-SLA actuarial accumulation (#813).                                                                                  |
| `GET /api/reputation/leaderboard?corridor=…`         | Ranked anchors (optionally per-corridor).                                                                                      |
| `GET /api/reputation/probe-coverage`                 | 90-day probe-accumulation progress JSON.                                                                                       |
| `GET /api/reputation/[anchor]`                       | Current score + bands for one anchor.                                                                                          |
| `GET /api/reputation/[anchor]/history?window=…`      | Historical score series.                                                                                                       |
| `POST /api/reputation/append`                        | Append a signed outcome tuple.                                                                                                 |
| `POST /api/reputation/dispute`                       | File a dispute against an outcome.                                                                                             |
| `GET\|POST /api/reputation/reconcile`                | Reconcile aggregates (maintenance).                                                                                            |
| `GET\|POST /api/reputation/reconcile-volume-savings` | Reconciles DB volume and savings against on-chain stats.                                                                       |
| `GET\|POST /api/reputation/refresh`                  | Refresh materialized aggregates.                                                                                               |
| `GET /api/reputation/sdf-export`                     | Candidate export for SDF's Anchor Directory — see [`docs/ANCHOR_DIRECTORY_CONTRIBUTION.md`](ANCHOR_DIRECTORY_CONTRIBUTION.md). |

Outcomes are signed and replayable, so a dispute resolves on evidence, not
opinion. Admin-only review is gated by `ADMIN_SECRET_KEY` via
`/api/admin/disputes`.

### Write path: `POST /api/reputation/append`

This route is the only way an outcome row enters the store from outside, and an
accepted row feeds anchor scores and, through the publisher, the on-chain oracle.
It is strict about what it accepts:

- **Signed by the sender.** The body carries the sender's Stellar account
  (`publicKey`, `G…`) and `signature`, an Ed25519 signature by that account over
  `intentHash`. The server checks it with `verifyIntentSignature`
  ([`lib/intent/verify.ts`](../lib/intent/verify.ts), the same helper the dispute
  route uses), which accepts a raw signature over the 32 hash bytes or a SEP-53
  signature over the hex string, which is what Freighter's `signMessage` produces.
  A missing or non-verifying signature gets **401**. The off-ramp page hashes an
  intent that binds the SEP-24 transaction id to the wallet, anchor and corridor,
  and signs it with Freighter when execution starts.
- **Bounded fields.** `anchorId` must be in the registry
  ([`constants/anchors.ts`](../constants/anchors.ts)) and `corridor` must be one that
  anchor serves. `intentHash` and `stellarTransactionId` are 64-character hex hashes,
  amounts and rates are non-negative decimals under fixed ceilings, and
  `settleSeconds` is capped at 90 days. Anything else gets **400**. Server-managed
  columns (`createdAt`, reconcile, dispute and publish state) are not accepted from
  the client at all.
- **Insert-only.** Both backends insert with `ON CONFLICT (intent_hash) DO NOTHING`.
  A second POST for a known `intentHash` gets **409**, including a byte-identical
  retry, and the stored row is never rewritten. It cannot change an outcome, move a
  row to another signer, or clear `published_at` and send the row back through the
  publisher.
- **Rate-limited** per client IP (`enforceRateLimit`, 20 requests per window).

Each stored row records `attested` and `signer_account` (migration
[`006_outcome_attestation.sql`](../lib/reputation/migrations/006_outcome_attestation.sql),
also applied inline by both drivers). `ReputationStore.query()` returns only
attested rows unless a caller passes `includeUnattested: true`, so every score,
leaderboard, coverage and actuarial read skips unattested rows. The publisher's
pending scan, corridor-rate derivation and median-rate lookup filter on
`attested = TRUE` too. Rows written before the migration default to unattested and
stop counting. Server-side seeds (`lib/reputation/seed.ts`) write straight to the
store as unattested rows and never go through the public route. Probe samples are a
separate table and are unaffected.

## On-chain mirror

The same outcomes are written to the Soroban reputation contract for permissionless
reads. The contract interface (`submit_outcome`, anchor registry, admin) is
specified in [`docs/ORACLE_SPEC.md`](ORACLE_SPEC.md). Mainnet deployment is a
roadmap gate (see [`docs/MAINNET_LAUNCH.md`](MAINNET_LAUNCH.md), the 90-day probe window and the audit).

## Disputes

The account that attested an outcome can dispute it, and a maintainer accepts or
rejects the dispute. See [`DISPUTES.md`](DISPUTES.md) for who can file, how
resolution works and which routes are involved.

---

## New Anchor Reputation: Bootstrap to Live

When an anchor is first onboarded to the fleet, it has no transaction history. This
section explains how the reputation system handles this cold-start period.

Source of truth:
[`lib/reputation/thresholds.ts`](../lib/reputation/thresholds.ts),
[`lib/reputation/aggregate.ts`](../lib/reputation/aggregate.ts),
[`lib/reputation/bands.ts`](../lib/reputation/bands.ts), and the
[`ScorecardCard`](../components/offramp/ScorecardCard.tsx) component.

### Bootstrap Phase

On onboarding, a new anchor has **no composite score** — the system does not
assign a synthetic seed value. Instead, the scorecard enters an
`insufficient_data` state, and the UI displays a **"Collecting Data"** notice
that tells consumers the anchor is still being evaluated.

During bootstrap:

- `compositeScore` is `null` — no score is computed or displayed
- The scorecard `state` field is `"insufficient_data"` (see
  [`Scorecard` type](../lib/reputation/aggregate.ts))
- Score bands (green / amber / red) are not assigned
- The UI shows the number of remaining outcomes needed and an estimated time
  to reach the threshold
  ([`ScorecardCard`](../components/offramp/ScorecardCard.tsx))

**Example bootstrap API response** (`GET /api/reputation/[anchor]`):

| Field            | Value                 |
| ---------------- | --------------------- |
| `state`          | `"insufficient_data"` |
| `sampleSize`     | `0`                   |
| `compositeScore` | `null`                |
| `scoreBand`      | _(not assigned)_      |

### Accruing Reputation

As the anchor processes transactions, each terminal outcome (completed,
partial, refunded, expired, or error) is appended to the outcome log
([`types/reputation.ts`](../types/reputation.ts)). Rolling scorecards
aggregate these outcomes over 7-, 30-, and 90-day windows.

The composite score formula
([`lib/reputation/composite.ts`](../lib/reputation/composite.ts)) combines the
three factors as:

```
composite = fillRate × (1 − slippage) ÷ (settleSeconds / 300)
```

A score of `1.0` means a perfect fill, zero slippage, at exactly the 300-second
reference settle time; values above `1.0` indicate faster-than-reference
settlement. Aggregation over each window uses a **flat window** — every
transaction in the window contributes with equal weight, with no exponential
decay or recency bias ([`lib/reputation/aggregate.ts`](../lib/reputation/aggregate.ts)).

**Progression toward live status:**

| Outcomes | Scorecard `state`   | Score Band          | Phase     |
| -------- | ------------------- | ------------------- | --------- |
| 0        | `insufficient_data` | _(none)_            | bootstrap |
| 1–29     | `insufficient_data` | _(none)_            | bootstrap |
| 30+      | `ok`                | green / amber / red | live      |

The threshold of **30 outcomes** is defined by `MIN_OUTCOMES_THRESHOLD` in
[`lib/reputation/thresholds.ts`](../lib/reputation/thresholds.ts) and can be
overridden with the `NEXT_PUBLIC_MIN_OUTCOMES` environment variable.

### Live Status

An anchor graduates to **live** status when it has accumulated at least
**`MIN_OUTCOMES_THRESHOLD`** (default **30**) terminal outcomes within the
scorecard window. At that point:

- The scorecard `state` becomes `"ok"` and exposes full metrics: `fillRate`,
  `settleMs` (p50 / p95), and `slippage` (p50 / p95). (Note: Scorecard `settleMs` percentiles are computed via weighted interpolation with MAD outlier trimming for scoring; for public execution SLA benchmarks and breach evaluations without trimming, see [Execution SLA in SETTLEMENT_SLA.md](SETTLEMENT_SLA.md#execution-sla-public-settle-time-percentiles).)
- A composite score is computed and mapped to a
  [score band](../lib/reputation/bands.ts):

  | Band  | Score range | Label             |
  | ----- | ----------- | ----------------- |
  | green | ≥ 95        | Excellent         |
  | amber | 80 – 94     | Needs Improvement |
  | red   | < 80        | Critical          |

- The reputation score is fully evidence-based and trusted by downstream
  consumers for routing and risk decisions

### What Consumers Should Do During Bootstrap

If your integration reads anchor reputation scores, inspect the scorecard
`state` field before acting on the score:

- **`"insufficient_data"`** — the anchor is still in bootstrap. Treat it as
  unscored; apply wider risk tolerances or defer high-value routing decisions
  until enough outcomes have been recorded.
- **`"ok"`** — the anchor has a live, evidence-based score. Use the
  `compositeScore` and score band with standard confidence.

You can also call
[`hasEnoughData(outcomesCount)`](../lib/reputation/thresholds.ts) and
[`estimateTimeToThreshold(outcomesCount)`](../lib/reputation/thresholds.ts)
to programmatically check readiness and display a progress indicator in your
UI, as the built-in
[`ScorecardCard`](../components/offramp/ScorecardCard.tsx) does.
