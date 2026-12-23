//! Per-anchor probe signals, published on-chain.
//!
//! The publisher measures each anchor off-chain (uptime, latency, SEP drift)
//! and writes the result here as one typed record per anchor. It replaces the
//! publisher's "probe signals skipped - contract has no publish_probe_signals
//! entrypoint" fallback, so probe data now reaches the chain.
//!
//! Auth mirrors `corridor_rate::publish`: the caller must authorise the call and
//! be a whitelisted publisher. The anchor must be registered, as for outcomes.

use soroban_sdk::{contracttype, Address, Env, String};

use crate::storage::{self, DataKey};
use crate::{anchors, events, publishers, Error};

/// The publisher's verdict on an anchor. Only `Ok` is safe to pay.
#[contracttype]
#[repr(u32)]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AnchorStatus {
    /// Passing its checks: safe to pay.
    Ok = 0,
    /// Failing some checks: do not pay without a human looking.
    Degraded = 1,
    /// Not answering: do not pay.
    Down = 2,
}

/// Legacy layout stored under `DataKey::ProbeSignals`. Read only by the
/// migration (#2450); never written.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeSignalsV1 {
    pub uptime_bps: u32,
    pub p50_latency_ms: u32,
    pub p95_latency_ms: u32,
    pub drift_flag_count: u32,
    pub updated_at: u64,
    pub publisher: Address,
}

/// The latest probe signals for one anchor.
///
/// `p50_latency_ms == 0 && p95_latency_ms == 0` means "no reachable samples":
/// the anchor was probed and never answered, so there is no latency to report.
/// It is distinct from a missing record, which means it was never probed.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ProbeSignals {
    /// Share of probes that reached the anchor, in basis points (0-10000).
    pub uptime_bps: u32,
    pub p50_latency_ms: u32,
    pub p95_latency_ms: u32,
    /// How many SEP drift flags the anchor currently has.
    pub drift_flag_count: u32,
    /// Ledger timestamp of the write.
    pub updated_at: u64,
    pub publisher: Address,
    /// Signed deviation of the anchor's quote from the market mid, in basis
    /// points (-10000 to 10000). Negative means the user receives less than
    /// market. `None` means no usable quote or reference this round, which a
    /// consumer must treat as unknown, not as fair.
    pub price_deviation_bps: Option<i32>,
    pub status: AnchorStatus,
    /// Unix time in milliseconds when the publisher's probe ran. Set by the
    /// publisher, bounded by ledger time. Use this, not `updated_at`, to judge
    /// freshness.
    pub checked_at_ms: u64,
}

/// How far ahead of the ledger a publisher's probe clock may run.
pub const MAX_CLOCK_SKEW_MS: u64 = 60_000;

/// What an allowance decides on, without the rest of the record.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AnchorStatusView {
    pub status: AnchorStatus,
    pub price_deviation_bps: Option<i32>,
    pub checked_at_ms: u64,
    pub updated_at: u64,
}

const MAX_BPS: u32 = 10_000;
const MAX_DEVIATION_BPS: i32 = 10_000;

/// Publish (or overwrite) the probe signals for `anchor_id`. Publisher-only.
///
/// `OutOfRange` when `uptime_bps` exceeds 10000 or `p50_latency_ms` exceeds
/// `p95_latency_ms`, or `price_deviation_bps` is outside -10000..=10000;
/// `AnchorNotRegistered` for an unknown anchor.
#[allow(clippy::too_many_arguments)]
pub fn publish(
    env: &Env,
    publisher: &Address,
    anchor_id: String,
    uptime_bps: u32,
    p50_latency_ms: u32,
    p95_latency_ms: u32,
    drift_flag_count: u32,
    price_deviation_bps: Option<i32>,
    status: AnchorStatus,
    checked_at_ms: u64,
) -> Result<(), Error> {
    publishers::require_publisher(env, publisher)?;
    anchors::require_registered(env, &anchor_id)?;

    if uptime_bps > MAX_BPS || p50_latency_ms > p95_latency_ms {
        return Err(Error::OutOfRange);
    }
    if price_deviation_bps.is_some_and(|v| !(-MAX_DEVIATION_BPS..=MAX_DEVIATION_BPS).contains(&v)) {
        return Err(Error::OutOfRange);
    }
    // An anchor that answered no probe cannot be ok.
    if status == AnchorStatus::Ok && uptime_bps == 0 {
        return Err(Error::OutOfRange);
    }
    if checked_at_ms == 0 {
        return Err(Error::OutOfRange);
    }
    let latest_ms = env
        .ledger()
        .timestamp()
        .checked_mul(1000)
        .ok_or(Error::ArithmeticOverflow)?
        .checked_add(MAX_CLOCK_SKEW_MS)
        .ok_or(Error::ArithmeticOverflow)?;
    if checked_at_ms > latest_ms {
        return Err(Error::OutOfRange);
    }
    let key = DataKey::ProbeSignalsV2(anchor_id.clone());
    let previous: Option<ProbeSignals> = env.storage().persistent().get(&key);
    // Equal is accepted: a retried write of the same probe.
    if previous
        .as_ref()
        .is_some_and(|p| checked_at_ms < p.checked_at_ms)
    {
        return Err(Error::StaleProbeSignals);
    }

    let record = ProbeSignals {
        uptime_bps,
        p50_latency_ms,
        p95_latency_ms,
        drift_flag_count,
        updated_at: env.ledger().timestamp(),
        publisher: publisher.clone(),
        price_deviation_bps,
        status,
        checked_at_ms,
    };
    env.storage().persistent().set(&key, &record);
    storage::extend_persistent(env, &key);

    events::probe_signals(env, publisher, &anchor_id, uptime_bps);
    let previous_status = previous.map(|p| p.status);
    if previous_status != Some(status) {
        events::status_changed(env, publisher, &anchor_id, previous_status, status);
    }
    Ok(())
}

/// Read the latest probe signals for `anchor_id`, if any were published.
pub fn get(env: &Env, anchor_id: String) -> Option<ProbeSignals> {
    env.storage()
        .persistent()
        .get(&DataKey::ProbeSignalsV2(anchor_id))
}

/// One persistent read: no write, no TTL bump, no auth.
pub fn get_status(env: &Env, anchor_id: String) -> Option<AnchorStatusView> {
    get(env, anchor_id).map(|record| AnchorStatusView {
        status: record.status,
        price_deviation_bps: record.price_deviation_bps,
        checked_at_ms: record.checked_at_ms,
        updated_at: record.updated_at,
    })
}
