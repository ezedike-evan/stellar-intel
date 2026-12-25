# Reputation Oracle — Soroban Contract Spec

**Last reviewed:** 2026-12-25

The reputation oracle is a Soroban smart contract that stores anchor outcomes
on-chain so any consumer can read an anchor's track record without Stellar Intel's
permission.

Source of truth: [`contracts/reputation/`](../contracts/reputation/)
(`Cargo.toml`, 14 source files in `src/`, and 14 test files in `tests/`).

> **Status.** The contract is implemented and unit-tested
> (`contracts/reputation/tests/`) and deployed to testnet at
> `CADWP7R2B7YRDDXPHZUKTETSH3YP2BOMNR5KOWES75JAW3ISKEYINVGP` (see
> `.deployments/testnet.json`), with `submitToOracle`
> (`packages/publisher/src/batch.ts`) wired against it. Mainnet deployment,
> multi-signer admin, and the public read SDK are roadmap gates — see
> [`docs/ROADMAP.md`](ROADMAP.md) Wave 2.1. Do not assume a live mainnet
> address yet.

## Contract

`ReputationContract` (`#[contract]` in `src/lib.rs`). Entrypoints:

### Outcomes — `src/outcome.rs`, `src/lib.rs`

```rust
pub fn submit_outcome(
    env: Env,
    publisher: Address,
    anchor_id: String,
    corridor: String,
    outcome_hash: String,
    settle_seconds: u64,
    success: bool,
) -> Result<(), Error>
```

Records a single anchor outcome (the on-chain mirror of an off-chain outcome
tuple — fill, slippage, settle latency). Writes are restricted to authorized
publishers via the admin gate.

### Probe signals — `src/probe_signals.rs`, `src/lib.rs`

One record per anchor, overwritten on each publish.

| Field                 | Type           | Unit and bounds                                                                                |
| --------------------- | -------------- | ---------------------------------------------------------------------------------------------- |
| `uptime_bps`          | `u32`          | Share of probes that reached the anchor, 0 to 10000                                            |
| `p50_latency_ms`      | `u32`          | Median latency in ms; never above `p95_latency_ms`                                             |
| `p95_latency_ms`      | `u32`          | 95th percentile latency in ms                                                                  |
| `drift_flag_count`    | `u32`          | SEP drift flags the anchor currently has                                                       |
| `updated_at`          | `u64`          | Ledger timestamp of the write, in seconds                                                      |
| `publisher`           | `Address`      | Who wrote it                                                                                   |
| `price_deviation_bps` | `Option<i32>`  | Quote against the market mid, -10000 to 10000; negative pays less. `None` is unknown, not fair |
| `status`              | `AnchorStatus` | `Ok = 0`, `Degraded = 1`, `Down = 2`. Only `Ok` is safe to pay                                 |
| `checked_at_ms`       | `u64`          | Unix time in ms when the probe ran. Judge freshness with this                                  |

- **Write:** `publish_probe_signals(publisher, anchor_id, uptime_bps, p50_latency_ms, p95_latency_ms, drift_flag_count, price_deviation_bps, status, checked_at_ms)`.
  Publisher only. `AnchorNotRegistered` for an unknown anchor. `OutOfRange` when
  `uptime_bps` exceeds 10000, p50 exceeds p95, the deviation is outside its
  bounds, `status` is `Ok` with zero uptime, or `checked_at_ms` is zero or more
  than 60 seconds ahead of the ledger. `StaleProbeSignals` when it is older than
  the stored record's (equal is accepted).
- **Read:** `get_probe_signals(anchor_id) -> Option<ProbeSignals>` returns the
  whole record. `get_status(anchor_id) -> Option<AnchorStatusView>` returns
  `status`, `price_deviation_bps`, `checked_at_ms` and `updated_at` in one read,
  without extending the TTL. `None` means never published or not yet migrated:
  treat it as unknown and refuse.
- `p50_latency_ms == 0 && p95_latency_ms == 0` means the anchor was probed and
  never answered. That differs from `None`, which means it was never probed.
- Every write emits `("probe", anchor_id)` with `(publisher, uptime_bps)`. A
  first record or a changed status also emits `("status", anchor_id)` with
  `(publisher, previous, current)`, where `previous` is `None` the first time
  (`src/events.rs`).

### Payment accounts — `src/anchor_accounts.rs`, `src/lib.rs`

Which anchor a payment address belongs to.

- `set_anchor_account(caller, anchor_id, account)`: admin only. The anchor must
  be registered; `AnchorAccountTaken` if the account maps to another anchor. To
  rotate, set the new account, then remove the old one.
- `remove_anchor_account(caller, account)`: admin only; fine if unmapped.
- `get_anchor_for_account(account) -> Option<String>`: anyone.
- `bump_anchor_account(account)`: anyone may extend the mapping's TTL.
- Events: `("acct_set", account)` and `("acct_rm", account)`, each with
  `(caller, anchor_id)`.

### Anchor registry — `src/anchors.rs`, `src/lib.rs`

```rust
pub fn list_anchors(env: Env) -> Vec<String>
pub fn register_anchor(env: Env, caller: Address, anchor_id: String) -> Result<(), Error>
```

### Admin — `src/admin.rs`, `src/lib.rs`

```rust
pub fn admin(env: Env) -> Option<Address>
pub fn propose_admin(env: Env, caller: Address, candidate: Address) -> Result<(), Error>
pub fn accept_admin(env: Env, candidate: Address) -> Result<(), Error>
pub fn cancel_admin_proposal(env: Env, caller: Address) -> Result<(), Error>
pub fn pending_admin(env: Env) -> Option<Address>
```

`require_admin` is the internal authorization check in `src/admin.rs` that guards `register_anchor`, publisher management, and migrations.

### Custody

There are **two independent authorities**, and conflating them is the mistake to
avoid:

| Authority         | Storage key                | Can do                                              |
| ----------------- | -------------------------- | --------------------------------------------------- |
| Operational admin | `DataKey::Admin`           | register anchors, add/revoke publishers, migrations |
| Upgrade admin     | `UpgradeKey::UpgradeAdmin` | replace the contract WASM                           |

**Multisig requires no contract change.** Both are `soroban_sdk::Address`
values, so either may be a Stellar account with several signers and a threshold;
`require_auth()` delegates the threshold check to the host. The two-step handoff
(`propose_admin` → `accept_admin`, with `cancel_admin_proposal`) means authority
is never transferred to an address that cannot sign.

What matters operationally is therefore _which accounts these are_, not what the
contract supports. Read it back rather than assuming:

```bash
npx tsx scripts/verify-oracle-read.mts
```

It prints the admin, the upgrade admin, the pending admin and the contract
version, and warns when the two authorities are the same account — one
compromised key that can both forge data and replace the code.

> **Current testnet state (checked 2026-12-25).** Redeployed on 2026-12-25 from
> the WASM that CI built (sha256
> `2b27361e0937a49498d90911a792ead5cfda2e9d139e1160f7b87299425f065f`).
> `contract_version` is `1`. The admin, the upgrade admin and the publisher are
> three different accounts. 14 anchors and 22 corridors are registered, and each
> anchor has a health record. No outcomes are published yet, so every score read
> returns "no data". The contract it replaces,
> `CCZ54NTEOVL2DKWCGJA5XHTHOGRDS7JHFKYWEC6QH2IMZLYNM3FBFKDG`, had the unauthenticated
> `set_corridor_metrics` write path fixed in #907: do not read it.

### Who can write what

Every state-changing entrypoint is gated. There are two gates, and which one
applies depends on whether the write is an operational data feed or a
governance action.

| Gate                                                         | Entrypoints                                                                                                                                                                                                                                                              |
| ------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Publisher** (`publishers::is_authorized` + `require_auth`) | `submit_outcome`, `set_corridor_metrics`, `publish_corridor_rate`, `add_volume_savings`, `publish_probe_signals`                                                                                                                                                         |
| **Admin** (`admin::require_admin`)                           | `register_anchor`, `add_publisher`, `revoke_publisher`, `reset_corridor_aggregate`, `reset_volume_savings`, `propose_admin`, `cancel_admin_proposal`, `migrate_corridor_v2`, `migrate_all_v2`, `set_anchor_account`, `remove_anchor_account`, `migrate_probe_signals_v2` |
| **Candidate self-auth**                                      | `accept_admin`                                                                                                                                                                                                                                                           |
| **Upgrade admin**                                            | `propose_upgrade`, `cancel_upgrade`, `upgrade` (7 days after `propose_upgrade`), `propose_upgrade_admin`, `cancel_upgrade_proposal`                                                                                                                                      |
| **Upgrade candidate self-auth**                              | `accept_upgrade_admin`                                                                                                                                                                                                                                                   |

`set_corridor_metrics`, `migrate_corridor_v2` and `migrate_all_v2` were
**unguarded** until #907 — they took no caller at all, so any account could
forge an anchor's score inputs or trigger a state migration. Adding the gate was
a breaking ABI change: all three now take a leading caller `Address` and return
`Result<(), Error>`.

## Consuming the oracle

Off-chain, read the same data through [`/api/reputation/*`](ANCHOR_REPUTATION.md).
On-chain, a consumer contract calls the read entrypoints directly. Existing
consumers and helpers include the TypeScript read helper (`lib/oracle/read.ts`),
a JavaScript example consumer (`examples/consumer-contract/read-oracle.mjs`),
and the Python SDK (`packages/python-sdk`).

## Building & testing

```bash
cd contracts/reputation
cargo test                                          # runs the whole suite
```

Deploying is its own section below — `scripts/deploy-oracle-testnet.ts` needs
two address env vars set first.

## Storage versions

The corridor aggregate exists in two shapes. Both are readable; **v1 keys are
never deleted**, so an existing reader keeps working across a migration with no
cutover window.

| Version | Read entrypoints                                         | Tuple                                                                 |
| ------- | -------------------------------------------------------- | --------------------------------------------------------------------- |
| v1      | `get_corridor_aggregate`, `get_score_for_corridor`       | `(fill_rate_bps, slippage_bps, settle_seconds_p50, n)`                |
| v2      | `get_corridor_aggregate_v2`, `get_score_for_corridor_v2` | `(fill_rate_bps, slippage_bps, composite_bps, settle_seconds_p50, n)` |

Migration is admin-gated and idempotent, via `migrate_corridor_v2` (one pair) or
`migrate_all_v2` (registered anchors × the compiled-in corridor list). The
runbook, including the corridor-list caveat and what a partial migration means,
is in [`ORACLE_MIGRATION.md`](ORACLE_MIGRATION.md).

Probe records also have two shapes, and only the current one is readable. After
an upgrade, `migrate_probe_signals_v2(caller, anchor_ids)` (admin only, at most
50 ids) rewrites legacy records as `Down` when uptime was 0 and `Degraded`
otherwise, never `Ok`, with no price deviation. It is idempotent, a newer publish
wins, and it returns how many it moved.

## Upgrade & governance

Publisher whitelist management and a two-step admin transfer are implemented;
see [`GOVERNANCE.md`](GOVERNANCE.md) for the custody runbook. The upgrade
authority (`upgrade_admin`) is bound by the constructor at deploy time — see
"Fresh deploy" below — and, since #963, **can be rotated** via
`propose_upgrade_admin` / `accept_upgrade_admin` (two-step, mirroring the
operational admin's `propose_admin` / `accept_admin`; see
[`GOVERNANCE.md`](GOVERNANCE.md) § "Contract upgrade governance"). Treat the
deployed contract (testnet) as admin-controlled and not yet
production-governed.

## Fresh deploy

There is no in-place way to bind `admin`/`upgrade_admin` after the fact, or to
seed a version stamp onto an already-deployed contract — both happen once,
atomically, in `__constructor`, at the moment `stellar contract deploy` runs.
So "the deployed contract is missing an authority" (#1149) is fixed by
deploying a new contract instance, not by invoking anything on the old one.
This necessarily means abandoning whatever on-chain state (outcomes, the
anchor registry) the old contract held — there is no migration path between
two different contract IDs.

```bash
export ORACLE_ADMIN_ADDRESS=G...          # operational admin
export ORACLE_UPGRADE_ADMIN_ADDRESS=G...  # upgrade admin — a *different* account (see "Custody" above)
export SOROBAN_SOURCE_ACCOUNT=...         # funded deployer, or set ADMIN_SECRET_KEY

npx tsx --tsconfig tsconfig.scripts.json scripts/deploy-oracle-testnet.ts
```

If `.deployments/testnet.json` already names a contract, the script refuses to
overwrite it unless `FORCE_REDEPLOY=true` is also set — the abandonment above
is deliberate and not the default.

To deploy the exact file CI tested, download the `reputation-wasm` artifact from
the CI run and point `WASM_PATH` at it.

Then, in order:

```bash
# The seed script loads the app's config, which needs these.
export NEXT_PUBLIC_STELLAR_NETWORK=testnet
export NEXT_PUBLIC_HORIZON_URL=https://horizon-testnet.stellar.org
export NEXT_PUBLIC_USDC_ISSUER=GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5
export NEXT_PUBLIC_APP_NAME="Stellar Intel"

# Register the anchors and corridors (constants/anchors.ts) on the new contract.
ORACLE_CONTRACT_ID=<new contract ID> ADMIN_SECRET_KEY=... \
  npx tsx --tsconfig tsconfig.scripts.json scripts/init-oracle-registry.ts

# Authorize the publisher, a third account. The contract refuses its records
# until this is done. PUBLISHER_SECRET must be this account's key.
stellar contract invoke --id <new contract ID> --source-account <admin identity> \
  --network testnet -- add_publisher --caller <admin G...> --publisher <publisher G...>

# Confirm no ::warning:: lines remain.
npx tsx scripts/verify-oracle-read.mts
```

`verify-oracle-read.mts` succeeding with no warnings and a non-empty anchor
list is the acceptance bar #1149 sets — `contract_version()` non-zero,
`upgrade_admin` set to an account distinct from `admin`, and the registry
non-empty.

## Related

- [`docs/ORACLE_MIGRATION.md`](ORACLE_MIGRATION.md) — the v1 → v2 storage
  migration runbook and compatibility guarantee.
- [`docs/ANCHOR_REPUTATION.md`](ANCHOR_REPUTATION.md) — the scoring methodology fed
  into outcomes.
- [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) — where the oracle sits in the system.
