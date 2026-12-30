# Anchor Onboarding

**Last reviewed:** 2026-12-22

Listing on Stellar Intel is **carrot, not stick**: we aggregate your quotes,
publish your track record to a public reputation oracle, and never custody user
funds. There is no listing fee and no exclusivity ask.

Both anchor operators and community integrators use this process. To start, open an
[🔌 Anchor onboarding issue](https://github.com/Ezedike-Evan/stellar-intel/issues/new?template=anchor-onboard.yml)
([`.github/ISSUE_TEMPLATE/anchor-onboard.yml`](../.github/ISSUE_TEMPLATE/anchor-onboard.yml)).

## What we validate

From your `stellar.toml` at `https://{domain}/.well-known/stellar.toml`:

- **SEP-1** — the toml parses, declares your asset under `[[CURRENCIES]]`, and
  carries a `SIGNING_KEY`.
- **SEP-10** — `WEB_AUTH_ENDPOINT` present (web authentication).
- A transfer rail (one of):
  - **SEP-24** — `TRANSFER_SERVER_SEP0024` (interactive hosted withdraw). The
    default, fully supported execution path today. Required by the nightly probe
    only when your registry entry's `seps` includes `sep24` — see
    [What the probes require](#what-the-probes-require).
  - **SEP-6** — `TRANSFER_SERVER` (programmatic withdraw). **Accepted** for
    onboarding and rate comparison, subject to the caveats below; full SEP-6 +
    SEP-12 execution is rolling out — see [`docs/SEP_COMPLIANCE.md`](SEP_COMPLIANCE.md).
    A SEP-6-only anchor must advertise `TRANSFER_SERVER`.
  - **SEP-31** — `DIRECT_PAYMENT_SERVER`. Detected as a transfer capability;
    there is no SEP-31 flow in the app today.
- **SEP-38** — `ANCHOR_QUOTE_SERVER` for firm quotes. Optional today; required
  from v1.1, and required for the quote-latency and quote-drift probes to record
  anything for you. Without it you get an indicative rate (live FX × your
  published fee).

Capability detection is exact: a SEP is treated as supported **if and only if**
its toml key is present. The mapping lives in
[`lib/stellar/sep1.ts`](../lib/stellar/sep1.ts) and is locked by
[`tests/anchors.invariants.spec.ts`](../tests/anchors.invariants.spec.ts), so a
registry entry claiming a SEP your toml does not advertise fails CI:

| Registry `seps` claim | `stellar.toml` key that backs it |
| --------------------- | -------------------------------- |
| `sep6`                | `TRANSFER_SERVER`                |
| `sep10`               | `WEB_AUTH_ENDPOINT`              |
| `sep24`               | `TRANSFER_SERVER_SEP0024`        |
| `sep31`               | `DIRECT_PAYMENT_SERVER`          |
| `sep38`               | `ANCHOR_QUOTE_SERVER`            |

The broader fleet is classified by
[`scripts/anchor-survey.mjs`](../scripts/anchor-survey.mjs). Domains the survey
could not resolve are tracked, with a monthly recheck and promotion criteria, in
[`docs/ANCHOR_FLEET_RECHECK.md`](ANCHOR_FLEET_RECHECK.md); domains with no
transfer rail at all are catalogued in
[`docs/anchors/exclusions.md`](anchors/exclusions.md).

## What the probes require

Four automated checks run against a listed anchor. They decide whether your
listing stays visible, so build the toml to satisfy them.

### 1. Nightly TOML validator — decides whether you stay visible

[`scripts/validate-anchors.mjs`](../scripts/validate-anchors.mjs), run by the
`anchor-health-ledger` job in
[`.github/workflows/nightly.yml`](../.github/workflows/nightly.yml) and locally
with `npm run validate:anchors`. For each registered anchor it fetches
`https://{serviceDomain ?? homeDomain}/.well-known/stellar.toml` and requires:

- the probe domain to be a plain public hostname — dot-separated labels with an
  alphabetic TLD. Ports, paths, IP literals, `localhost` and userinfo are
  rejected before the fetch is made;
- **HTTP 200 within 15 seconds**, following redirects;
- a line-anchored **`TRANSFER_SERVER_SEP0024 =`** in the body, but only when your
  registry entry's `seps` includes `sep24`. `probeDomain` does not check for
  SEP-24 otherwise, so a SEP-6-only anchor passes on the 200 alone. It must still
  advertise **`TRANSFER_SERVER`**, which backs its `sep6` claim and is enforced
  in CI rather than nightly (see the SEP-to-key table in
  [What we validate](#what-we-validate)).

> **Earlier behaviour.** Before the validator made the SEP-24 check conditional
> on `seps`, every anchor had to advertise `TRANSFER_SERVER_SEP0024`, so
> SEP-6-only anchors such as Cowrie failed nightly with
> `missing TRANSFER_SERVER_SEP0024 (SEP-24)` and latched `degraded`. That no
> longer applies.

A `degraded` anchor is **not quoted or routed**, but it stays visible: the rate
tables name it with the reason it is failing, and a corridor with no other working
anchor stays in the menus, marked "down". It returns to quotes on its own once the
nightly check passes again. See
`getAnchorsByCorridorId` and `getFailingAnchorsByCorridorId` in
[`lib/stellar/anchors.ts`](../lib/stellar/anchors.ts).

The job opens a pull request against `main` with the refreshed ledger rather than
pushing directly, so a status change is reviewable.

### 2. Asset-issuer integrity — same run, warning only

Your `[[CURRENCIES]]` must advertise your registered asset code under the
registered issuer:

```toml
[[CURRENCIES]]
code = "USDC"
issuer = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"
```

A trusted code published under a different issuer is a look-alike asset. It is
reported as a `::warning::` in the nightly run and logged at runtime by
`validateAnchorAssetIssuer`; it never sets `degraded`. The registry's canonical
issuer still governs the SEP-38 asset identifiers we send you, so a mismatch
means your quotes are being requested for an asset you are not advertising.

### 3. Registry guard — runs on every pull request

`npm run check:registry`
([`scripts/check-registry.mjs`](../scripts/check-registry.mjs), the
`registry guard` job in CI) asserts that your `serviceDomain` **or** `homeDomain`
appears in the committed survey snapshot's `transferCapableDomains`. If the
public directory lists you under an issuer-only domain while your SEP endpoints
live on a service subdomain the survey does not crawl (or the anchor sits outside
the stellar.expert `anchor` tag), the entry needs an `ALLOWLIST` exception with a
written reason — MoneyGram is the canonical case — until the multi-source survey
snapshot includes them.

### 4. Reputation probes — how your score bootstraps

[`lib/reputation/probe.ts`](../lib/reputation/probe.ts) writes samples into the
probe health ledger (see [the two health ledgers](#the-two-health-ledgers)):

- **Uptime probe** (`kind: 'uptime'`) — resolves your `stellar.toml` through the
  same SEP-1 helper the runtime uses, recording reachability and round-trip
  latency. Failures are classified `dns`, `tls`, `http`, `timeout` or `unknown`.
- **Quote-latency and quote-drift probes** (`kind: 'quote'`) — require
  `ANCHOR_QUOTE_SERVER` and a working SEP-38 `GET /price` for
  `sell_asset=stellar:{assetCode}:{assetIssuer}`,
  `buy_asset=iso4217:{corridor currency}` and `context=sep31`, returning a
  positive `total_price` (or `price`). Without a quote server these record
  nothing for you, and your `quoteLatencyByCorridor` stays empty everywhere it is
  surfaced. A quote more than `QUOTE_DRIFT_THRESHOLD_PERCENT` (default 3%) from
  the cross-anchor median for the same corridor is flagged — informational only,
  never an auto-exclusion.

## The two health ledgers

"Health ledger" refers to two different, complementary records. They are easy to
confuse and are not interchangeable.

|                        | **Anchor health ledger**                                                                                                                         | **Probe health ledger**                                                                             |
| ---------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| Where                  | [`constants/anchor-health.json`](../constants/anchor-health.json), committed to the repo                                                         | The reputation store (SQLite in dev, Postgres in prod)                                              |
| Written by             | `scripts/validate-anchors.mjs`, once per nightly run                                                                                             | `lib/reputation/probe.ts`, via `recordProbeSample`                                                  |
| Shape                  | `{ thresholdNights, updatedAt, anchors: { [anchorId]: { consecutiveFailures, degraded, lastCheckedAt, lastStatus, lastError, switchedOff? } } }` | `ProbeLedgerRow` — `{ domain, kind, corridor, reachable, latencyMs, failureType, error, probedAt }` |
| Keyed by               | Anchor **id**                                                                                                                                    | Anchor **domain** (plus corridor, on `quote` rows)                                                  |
| Read by                | `getAnchorHealth`, `isAnchorDegraded`, `getDegradedAnchorIds` in [`lib/stellar/anchors.ts`](../lib/stellar/anchors.ts)                           | `queryProbeSamples`, `computeLatencyPercentiles`, `quoteLatencyPercentiles`                         |
| Effect on your listing | `degraded: true` stops quotes; you stay listed                                                                                                   | None directly — it bootstraps reputation signals                                                    |
| Retention              | Rewritten in full each run; anchors no longer in the registry are pruned; a switched-off anchor keeps its last entry, marked `switchedOff`       | `PROBE_RETENTION_DAYS` = 90, compacted by `compactProbes`                                           |

Both feed the SDF Anchor Directory export
([`docs/ANCHOR_DIRECTORY_CONTRIBUTION.md`](ANCHOR_DIRECTORY_CONTRIBUTION.md)):
the anchor ledger supplies `status`, `lastStatus`, `lastError` and
`consecutiveFailures`; the probe ledger supplies `uptime`, `avgLatencyMs` and
`quoteLatencyByCorridor`.

**A new anchor does not need a hand-written ledger entry.** The validator
rebuilds `constants/anchor-health.json` from `constants/anchors.ts` on its next
run, adding your id and pruning anchors that have left the registry. Until then
your id is simply absent: `getAnchorHealth` returns `undefined` and
`isAnchorDegraded` is `false`, so a new listing is visible immediately rather
than hidden until first probed. In the SDF export that same absence reads as
`status: "unknown"`, not `healthy` or `degraded`.

## What gets registered

Once validated, your anchor is added to
[`constants/anchors.ts`](../constants/anchors.ts) — the single source of truth,
re-exported verbatim by `lib/stellar/anchors.ts`. The entry is an `Anchor`
([`types/index.ts`](../types/index.ts)):

| Field                 | Required       | Notes                                                                                                                                                                                                                                               |
| --------------------- | -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `id`                  | ✅             | Stable, lower-case. The key for the health ledger, the leaderboard, the SDF export and the on-chain oracle — changing it discards your reputation history.                                                                                          |
| `name`                | ✅             | Display name in the rate table.                                                                                                                                                                                                                     |
| `homeDomain`          | ✅             | Domain hosting `stellar.toml`. Plain public hostname only.                                                                                                                                                                                          |
| `serviceDomain`       |                | Set when SEP endpoints live elsewhere; every probe and the runtime resolve `serviceDomain ?? homeDomain`.                                                                                                                                           |
| `corridors`           | ✅             | Corridor **ids** from `CORRIDORS`, e.g. `usdc-ngn` — never display names.                                                                                                                                                                           |
| `assetCode`           | ✅             | Primary asset (used for issuer validation and fixtures); each corridor's own asset comes from `CORRIDORS`. `USDT` entries are ignored by the live rate path unless `NEXT_PUBLIC_USDT_ENABLED` is set.                                               |
| `assetIssuer`         | ✅             | Issuer account, or the `USDC_ISSUER` constant (the validator resolves that reference from `NEXT_PUBLIC_USDC_ISSUER`).                                                                                                                               |
| `seps`                | ✅ in practice | Declared capabilities. See the warning below.                                                                                                                                                                                                       |
| `unverifiedCorridors` |                | Subset of `corridors` whose payout currency has not been confirmed on any live `/info` response; still routable, but flagged to users.                                                                                                              |
| `sep31Corridors`      |                | Corridors this anchor serves ONLY as a SEP-31 receiving anchor. Tracked for the record, never routed (SEP-31 needs a bilateral sending-anchor agreement). Must NOT also appear in `corridors`.                                                      |
| `retiredCorridors`    |                | Corridors this anchor served and is switched off on: never quoted, routed or started, but records already made still read. Needs `retiredNotice` and `retiredSourceUrl`; see [delisted anchors](anchors/delisted.md#switched-off-still-registered). |
| `healthChecksOff`     |                | `true` stops every health probe and live test for an anchor that cannot be probed at all; each report names it as switched off and its ledger entry is kept. Needs `retiredCorridors`. Delete it to resume probing.                                 |
| `depositEnabled`      |                | `false` when the anchor's own `/info` deposit map is empty/disabled for its asset; default (`undefined`) means enabled.                                                                                                                             |
| `metadata`            |                | Operator regions / KYC model / fee model. Defined on the type, but not written inline today — see the flat-entry constraint below.                                                                                                                  |

> **`seps` is not optional in practice.** `transferCapable()` is
> `anchor.seps?.some(sep => ROUTABLE_SEPS.includes(sep)) ?? false`. An entry with
> no `seps` — or with only `sep10` / `sep38` — is silently excluded from
> `getAnchorsByCorridorId`, so the anchor never reaches a corridor selector or
> the rate engine, and nothing errors. Declare at least one of `sep6` or `sep24` for
> routed off-ramp anchors; SEP-31-only anchors are tracked for health but never routed,
> and must use `corridors: []` plus `sep31Corridors`.

> **Keep the entry flat.** `scripts/validate-anchors.mjs` and
> `scripts/check-registry.mjs` isolate anchor objects with a brace-free
> `\{[^{}]*\}` scan, which keeps them dependency-free but means they do not
> tolerate nested braces. An entry containing an inline object literal (for
> example `metadata: { ... }`) is not matched as a block, so the anchor is
> **silently skipped**: never probed, never in the health ledger, never checked
> by the registry guard, and nothing is printed. Corridor and `seps` arrays are
> fine — they use `[ ]`. Keep each field on its own line as a quoted literal;
> `assetIssuer: USDC_ISSUER` is the one bare identifier both parsers handle.

### Corridors

Corridors define the source asset and destination fiat pair. Each corridor is registered in `CORRIDORS` in [`constants/anchors.ts`](../constants/anchors.ts):

- **ID convention**: `<asset>-<fiat>` in lower-case (e.g. `usdc-ngn`, `ngnt-ngn`, `arst-ars`, `brl-brl`, `ars-ars`, `pen-pen`).
- **Required fields**:
  - `id`: Corridor identifier (e.g. `'arst-ars'`).
  - `from`: On-chain asset code (e.g. `'ARST'`).
  - `fromIssuer`: Issuer G-address of the on-chain asset sold on this corridor (`null` only for native XLM).
  - `fromPeg`: ISO 4217 code of the currency the on-chain asset is pegged to (e.g. `'USD'` for USDC, `'BRL'` for the nTokens BRL token, `'ARS'` for ARST).
  - `to`: Destination fiat currency code (e.g. `'NGN'`, `'ARS'`).
  - `countryCode`: ISO 3166-1 alpha-2 country code (e.g. `'NG'`, `'AR'`).
  - `countryName`: Display country name (e.g. `'Nigeria'`, `'Argentina'`).
- **One corridor per (code, issuer) pair**: If multiple issuers exist for the same asset code, each distinct (code, issuer) combination represents a separate corridor.
- Corridors must already exist in `CORRIDORS` before an anchor can list them in its `corridors` array.

`usdc-zar` and `usdc-xof` are v1.1 corridors: they stay hidden until `NEXT_PUBLIC_V11_CORRIDORS=on` **and** an
anchor serves them. Issuer-only domains (no transfer rail) are not listed as
off-ramp anchors.

Match the existing entries' comment style, which records what was verified and
when:

```ts
// ngnc.online: NGN fiat corridor — SEP-24 deposit/withdraw enabled for the NGNC token.
// Verified 2026-09-23. TOML: TRANSFER_SERVER_SEP0024 present.
// /info: deposit [NGNC] (min 20,000), withdraw [NGNC] (min 10,000).
// Serves the ngnc-ngn corridor for Nigeria.
```

Surveyed-and-rejected domains get the same treatment as a comment in place of an
entry (see the finclusive.com comment in `constants/anchors.ts`), so a settled
decision is not re-litigated later.

### Before you open the pull request

```bash
npm run check:registry                    # registry guard — also its own CI job
npm run validate:anchors -- --dry-run     # nightly probe, without writing the ledger
npm run test                              # invariants, corridor coverage, discovery
npm run typecheck && npm run lint && npm run format:check
```

Confirm your anchor actually appears in the table `validate:anchors --dry-run`
prints. A missing row means the parser skipped your entry — check the flat-entry
constraint above. Do not hand-edit `constants/anchor-health.json` or
`scripts/anchor-survey.snapshot.json`; both are generated, and the next run
overwrites them.

## Watch-only anchors

A **watch-only anchor** is registered in `constants/anchors.ts` so Stellar Intel probes its `stellar.toml` and health signals on each sweep and records the history on its health record, while **never quoting, routing, or counting the anchor as routable**.

### When to choose watch-only

Choose the watch-only path when an operator publishes a working `stellar.toml` and transfer SEP endpoints, but:

- does not yet serve a corridor supported by the Stellar Intel router, or
- wants an observable public uptime and TOML-integrity record before enabling live routing.

### Entry shape and flat-entry constraint

A watch-only entry lives in `ANCHORS` in [`constants/anchors.ts`](../constants/anchors.ts) with `corridors: []` and `seps` matching the exact SEP keys advertised in its `stellar.toml`.

The entry is marked `watchOnly: true`. MyKobo's, as registered:

```ts
{
  id: 'mykobo',
  name: 'MyKobo',
  homeDomain: 'mykobo.co',
  corridors: [],
  watchOnly: true,
  assetCode: 'EURC',
  assetIssuer: 'GAQRF3UGHBT6JYQZ7YSUYCIYWAF4T2SAA5237Q5LIQYJOHHFAWDXZ7NM',
  seps: ['sep6', 'sep10', 'sep24', 'sep31'],
},
```

Just like routable entries, **keep the entry flat** (no nested object literals anywhere inside the entry) so `scripts/validate-anchors.mjs` and `scripts/check-registry.mjs` do not silently skip the anchor during their `\{[^{}]*\}` scan.

### Which checks apply

- **Applies:** nightly TOML validator (`npm run validate:anchors`), registry guard (`npm run check:registry`), and the uptime / TOML-integrity / issuer-match health probes.
- **Does not apply:** quote comparison, corridor routing, and deposit/routing checks that require at least one configured corridor.

### Moving from watch-only to routable

To promote a watch-only entry to a routable listing, add its verified corridor IDs to `corridors` (registering any new corridor in `CORRIDORS` first) and satisfy every routable check in [What gets registered](#what-gets-registered).

## Listed operators (issuer-only and crypto-only)

Not all operators on Stellar operate fiat ramps. Many reputable operators issue tokens or operate crypto-to-crypto rails on Stellar without offering fiat deposit or withdrawal. To provide transparency across the broader Stellar ecosystem without confusing users, these operators are catalogued in the **listed-anchor registry** (`constants/listed-anchors/`) and marked on the matching rows of the Anchor Directory (`/anchors/directory`): a row whose domain belongs to a listed operator carries its `listedAnchorId` and `listedKind`, and `crypto-rails` operators show a "Crypto only" badge. The directory does not read the registry directly, so an operator appears there only when its domain is in the survey results.

> **Listed operators are never quoted or routed.** Listed operators are excluded from corridor routing, rate queries, the swap/payment engine, and MCP tools. They are tracked for ecosystem visibility only.

### Decision rule: where does an operator belong?

- **`ANCHORS` (`constants/anchors.ts`)**: An operator with a live fiat withdraw rail (SEP-24 or SEP-6) that moves fiat off-chain.
- **`constants/listed-anchors/` with `kind: "issuer"`**: An operator whose `stellar.toml` publishes assets under `[[CURRENCIES]]` but provides no SEP-6 or SEP-24 transfer rails (no `TRANSFER_SERVER` or `TRANSFER_SERVER_SEP0024`).
- **`constants/listed-anchors/` with `kind: "crypto-rails"`**: An operator that offers SEP-6 or SEP-24 transfer rails, but those rails move exclusively crypto assets (e.g. BTC, ETH) with no fiat payout rails.

### File layout

Each listed operator has a consistent four-file layout, plus its issuer accounts in a shared snapshot (see [Issuer accounts must point back](#issuer-accounts-must-point-back)):

1. **`constants/listed-anchors/<id>.json`**: The metadata definition for the operator, matching the `<id>` of the file.
2. **`constants/listed-anchors/index.ts`**: The import and registration in the `RAW` array, sorted in alphabetical order.
3. **`tests/fixtures/listed/<id>.toml`**: An exact snapshot of the operator's `https://{domain}/.well-known/stellar.toml`. For `crypto-rails` operators, also include `<id>.<sep>-info.json` (e.g. `tests/fixtures/listed/<id>.sep6-info.json` or `<id>.sep24-info.json`) capturing the raw `/info` response.
4. **`tests/listed.<id>.spec.ts`**: The test specification verifying entry shape, domain resolution, fixture matching, asset inventory, and separation from `ANCHORS`.

### Schema and field tables

#### `ListedAnchor`

| Field                | Type                 | Required | Description                                                                                                       |
| -------------------- | -------------------- | :------: | ----------------------------------------------------------------------------------------------------------------- |
| `id`                 | `string`             |    ✅    | Stable, lower-case identifier matching the JSON file name (e.g. `'vnx'`).                                         |
| `name`               | `string`             |    ✅    | Human-readable display name of the operator.                                                                      |
| `kind`               | `ListedAnchorKind`   |    ✅    | `'issuer'` or `'crypto-rails'`.                                                                                   |
| `domains`            | `string[]`           |    ✅    | Public hostname(s) owned by the operator. `domains[0]` is the primary domain the TOML fixture was retrieved from. |
| `orgUrl`             | `string \| null`     |    ✅    | Operator website/organization URL, or `null`.                                                                     |
| `verifiedAt`         | `string`             |    ✅    | Date the operator's TOML was checked, in `YYYY-MM-DD` format.                                                     |
| `assets`             | `ListedAsset[]`      |    ✅    | List of assets published in the operator's `stellar.toml` `[[CURRENCIES]]`.                                       |
| `cryptoRails`        | `ListedCryptoRail[]` |          | Array of transfer rail definitions (required for `kind: "crypto-rails"`).                                         |
| `registeredAnchorId` | `string`             |          | Identifier of a corresponding anchor in `ANCHORS` if operated by the same organization (e.g. `'moneygram'`).      |
| `note`               | `string`             |          | Optional context or notes about the operator or listing decision.                                                 |

#### `ListedAsset`

| Field             | Type                          | Required | Description                                                                                                                                                 |
| ----------------- | ----------------------------- | :------: | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `code`            | `string`                      |    ✅    | Stellar asset code as defined in `stellar.toml`.                                                                                                            |
| `issuer`          | `string`                      |    ✅    | G-address of the asset issuer account.                                                                                                                      |
| `anchorAssetType` | `Sep1AnchorAssetType \| null` |    ✅    | Mirrors `anchor_asset_type` from TOML (`'fiat'`, `'crypto'`, `'nft'`, `'stock'`, `'bond'`, `'commodity'`, `'realestate'`, `'other'`), or `null` if omitted. |
| `anchorAsset`     | `string \| null`              |    ✅    | Mirrors `anchor_asset` identifier from TOML, or `null` if omitted.                                                                                          |

#### `ListedCryptoRail`

| Field            | Type                | Required | Description                                                  |
| ---------------- | ------------------- | :------: | ------------------------------------------------------------ |
| `sep`            | `'sep6' \| 'sep24'` |    ✅    | The SEP protocol implemented by this rail.                   |
| `transferServer` | `string`            |    ✅    | Base URL of the transfer server endpoint.                    |
| `depositAssets`  | `string[]`          |    ✅    | Enabled deposit asset codes from the `/info` endpoint.       |
| `withdrawAssets` | `string[]`          |    ✅    | Enabled withdraw asset codes from the `/info` endpoint.      |
| `withdrawTypes`  | `string[]`          |    ✅    | Sorted union of `types` keys across enabled withdraw assets. |

### Issuer accounts must point back

A `stellar.toml` can name any account, so on its own it does not show that the domain issued the asset. Every listed asset, in `issuer` and `crypto-rails` listings alike, must therefore have an issuer account that points back: its on-chain `home_domain` must be one of the listing's `domains`.

- **There are no exceptions.** An asset whose issuer account points elsewhere, or has no `home_domain`, is not listed.
- **Matching is exact.** `www.example.com`, `example.com` and `assets.example.com` are three different domains, and case counts. Put the domain the account actually names in `domains`.
- **The values are a dated snapshot.** CI makes no network calls: it reads [`tests/fixtures/listed/issuer-home-domains.json`](../tests/fixtures/listed/issuer-home-domains.json), recorded from Horizon mainnet on its `recordedAt` date. It does not notice later on-chain changes.

When you add, change or remove a listing, record the values again and commit the result:

```bash
node scripts/record-listed-home-domains.mjs
```

### Guard rules

The listed registry is protected by automated tests in CI:

1. **`listedRegistryViolations`** ([`lib/stellar/listed-anchors.ts`](../lib/stellar/listed-anchors.ts), enforced by `tests/listed-anchors.registry.spec.ts`):
   - **Unique ID**: Listed operator `id` values must be unique across all entries.
   - **No collision with `ANCHORS`**: A listed `id` must not match any `id` in `ANCHORS`.
   - **No domain collisions**: Domains in `domains` must not appear across multiple listed operators, and must not collide with any `homeDomain` or `serviceDomain` in `ANCHORS`.
   - **Valid `registeredAnchorId`**: When `registeredAnchorId` is present, it must reference an existing anchor in `ANCHORS`.
   - **Unique assets**: Each `(code, issuer)` asset pair can belong to only one listed operator.
2. **`fixtureMismatches`** ([`lib/stellar/listed-anchors.ts`](../lib/stellar/listed-anchors.ts), enforced in each `tests/listed.<id>.spec.ts`):
   - Compares the `assets` declared in `<id>.json` against the parsed `[[CURRENCIES]]` in `tests/fixtures/listed/<id>.toml`.
   - Rejects any missing assets, unexpected extra assets, or mismatched `anchorAssetType` / `anchorAsset` values.
3. **`homeDomainViolations`** ([`lib/stellar/listed-anchors.ts`](../lib/stellar/listed-anchors.ts), enforced by `tests/listed-anchors.home-domain.spec.ts`):
   - Fails any listed asset whose issuer account has no recorded `home_domain`, or one that is not in the listing's `domains`.
   - The spec also fails if the snapshot holds an account that no listing uses.

### What is never listed

Not every TOML or asset on the network is accepted into the registry. The following are never listed:

- **Memecoins and joke tokens**: Tokens with no functional backing or institutional operator.
- **Impersonation TOMLs**: Domains that copy or mimic other projects' assets or TOML data.
- **Empty TOMLs**: Files containing no `[[CURRENCIES]]` declarations.

When an operator or domain is rejected for these reasons, it is not added to `constants/listed-anchors/`. Instead, the exclusion decision and reason are documented by the maintainers in [`docs/anchors/exclusions.md`](anchors/exclusions.md).

## SEP-6 acceptance caveats

SEP-6 anchors are acceptable for onboarding when they advertise a valid
`TRANSFER_SERVER` endpoint and can provide a usable rate signal.

- We accept SEP-6 anchors for quote/rate comparison now (Tier 3 in
  [`lib/stellar/server-rates.ts`](../lib/stellar/server-rates.ts): live FX × the
  SEP-6 `/info` fee), and they carry an **Indicative** badge in the comparison UI.
- Cash-outs inside the app use SEP-6 and SEP-12
  ([`lib/stellar/sep6-withdraw.ts`](../lib/stellar/sep6-withdraw.ts)). They are on
  for testnet builds and off for mainnet until one has been completed with a
  mainnet anchor. Your SEP-6 and SEP-12 servers must allow cross-origin requests,
  as both standards require: the browser talks to them directly.
- The nightly probe requires `TRANSFER_SERVER_SEP0024` only when the registry
  entry's `seps` includes `sep24`, so a SEP-6-only anchor passes it without
  advertising SEP-24 — see [What the probes require](#1-nightly-toml-validator--decides-whether-you-stay-visible).
- Anchors supporting both SEP-6 and SEP-24 should be documented in the SEP
  compliance matrix so maintainers can tell the execution path apart. Where both
  are present, the SEP-24 hosted flow is preferred for execution.

Use [`docs/SEP_COMPLIANCE.md`](SEP_COMPLIANCE.md) as the canonical matrix for
SEP-6 vs SEP-24 capability and rollout status.

## Home domain vs service domain

List the domain that hosts your `stellar.toml`. Your **issuer/home domain** is
often distinct from the **service subdomain** that hosts SEP endpoints (e.g.
MoneyGram: `mgusd.moneygram.com` is issuer-only; `stellar.moneygram.com` runs the
SEP-24 service). Where they differ, the registry carries both: `homeDomain` and
an optional `serviceDomain`.

Every probe resolves `serviceDomain ?? homeDomain`, so **point `serviceDomain` at
the toml that advertises your live transfer and auth servers**. Getting this
wrong is the most common way a healthy anchor ends up flagged `degraded`.

## Reputation & disputes

Every quote, fill, failure, and settlement latency for your anchor is written to a
public reputation oracle with your anchor id attached
([`docs/ANCHOR_REPUTATION.md`](ANCHOR_REPUTATION.md)). New anchors start with a
bootstrap confidence band and accrue a live score from real outcomes. You agree to
respond to disputes within five business days.

> **Reputation accrual:** Newly onboarded anchors begin in a bootstrap phase with
> **no composite score** — the scorecard reports `insufficient_data` rather than a
> synthetic seed value. See
> [Anchor Reputation: Bootstrap to Live](./ANCHOR_REPUTATION.md#new-anchor-reputation-bootstrap-to-live)
> for how reputation accrues and when live status is reached.

## Non-custody

Stellar Intel never holds user funds, keys, or fiat
([`docs/NON_CUSTODY.md`](NON_CUSTODY.md)). You handle user custody and KYC via your
own SEP flow.

## Checklist

- [ ] `stellar.toml` live at `https://{serviceDomain ?? homeDomain}/.well-known/stellar.toml` and parses cleanly (`curl` + `jq`).
- [ ] It answers **HTTP 200 in under 15 s** — the nightly probe's timeout.
- [ ] SEP-1 (`[[CURRENCIES]]` + `SIGNING_KEY`) + SEP-10 (`WEB_AUTH_ENDPOINT`) + a transfer rail advertised.
- [ ] `TRANSFER_SERVER_SEP0024` present if `seps` includes `sep24`; otherwise `TRANSFER_SERVER` present.
- [ ] `[[CURRENCIES]]` advertises your registered `assetCode` under your registered `assetIssuer` — no look-alike.
- [ ] Every SEP claimed in `seps` is backed by its toml key, and at least one of `sep6` / `sep24` / `sep31` is claimed.
- [ ] `serviceDomain` supplied whenever SEP endpoints are not on the home domain.
- [ ] Registry entry is flat — no nested object literal anywhere in it.
- [ ] Corridors named by their registry ids, and the fee/rate model documented in the onboarding issue (or `corridors: []` for a watch-only listing).
- [ ] `ANCHOR_QUOTE_SERVER` supplied if you want firm quotes and quote-latency samples (required from v1.1).
- [ ] Technical contact who can answer toml/SEP-10/KYC questions within a day.
