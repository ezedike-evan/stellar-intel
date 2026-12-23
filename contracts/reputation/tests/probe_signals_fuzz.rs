//! Seeded randomized fuzz tests for `publish_probe_signals` (#2509).

use reputation::AnchorStatus;
use reputation::{Error, ReputationContract, ReputationContractClient};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    Address, Env, String,
};

const SEED: u64 = 0x5EED_2509_F011_2026;
const CASES: usize = 2_000;
const AUTH_AND_UNREGISTERED_CASES: usize = 200;
const MAX_BPS: u32 = 10_000;

struct Xorshift64 {
    state: u64,
}

impl Xorshift64 {
    fn new(seed: u64) -> Self {
        assert!(seed != 0, "xorshift64 seed must be non-zero");
        Self { state: seed }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        self.state = x;
        x
    }

    fn next_u32(&mut self) -> u32 {
        (self.next_u64() >> 32) as u32
    }

    /// Pick uniformly from `{0, 1, 9999, 10000, 10001, u32::MAX, random}`.
    fn edge_biased_u32(&mut self) -> u32 {
        match self.next_u64() % 7 {
            0 => 0,
            1 => 1,
            2 => 9_999,
            3 => 10_000,
            4 => 10_001,
            5 => u32::MAX,
            _ => self.next_u32(),
        }
    }
}

struct Fixture<'a> {
    client: ReputationContractClient<'a>,
    publisher: Address,
    stranger: Address,
    anchor: String,
    unregistered: String,
}

fn setup(env: &Env) -> Fixture<'_> {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let contract_id = env.register(ReputationContract, (admin.clone(), admin.clone()));
    let client = ReputationContractClient::new(env, &contract_id);
    let publisher = Address::generate(env);
    let stranger = Address::generate(env);
    let anchor = String::from_str(env, "cowrie");
    let unregistered = String::from_str(env, "unregistered-anchor");
    client.add_publisher(&admin, &publisher);
    client.register_anchor(&admin, &anchor);
    Fixture {
        client,
        publisher,
        stranger,
        anchor,
        unregistered,
    }
}

#[test]
fn fuzz_publish_probe_signals_range_and_persistence() {
    let env = Env::default();
    let f = setup(&env);
    let mut rng = Xorshift64::new(SEED);

    for case in 0..CASES {
        let ts = 1_700_000_000u64 + case as u64;
        env.ledger().set_timestamp(ts);

        let uptime_bps = rng.edge_biased_u32();
        let p50 = rng.edge_biased_u32();
        let p95 = rng.edge_biased_u32();
        let drift = rng.edge_biased_u32();

        let before = f.client.get_probe_signals(&f.anchor);
        let expected_ok = uptime_bps <= MAX_BPS && p50 <= p95;

        let res = f.client.try_publish_probe_signals(
            &f.publisher,
            &f.anchor,
            &uptime_bps,
            &p50,
            &p95,
            &drift,
            &None,
            &AnchorStatus::Degraded,
            &(env.ledger().timestamp() * 1000),
        );

        if expected_ok {
            assert!(
                res.is_ok(),
                "seed={SEED:#x} case={case}: expected Ok for ({uptime_bps}, {p50}, {p95}, {drift}), got {res:?}"
            );

            let stored = f.client.get_probe_signals(&f.anchor).unwrap_or_else(|| {
                panic!("seed={SEED:#x} case={case}: expected stored ProbeSignals after Ok")
            });
            assert_eq!(
                stored.uptime_bps, uptime_bps,
                "seed={SEED:#x} case={case}: uptime_bps mismatch"
            );
            assert_eq!(
                stored.p50_latency_ms, p50,
                "seed={SEED:#x} case={case}: p50_latency_ms mismatch"
            );
            assert_eq!(
                stored.p95_latency_ms, p95,
                "seed={SEED:#x} case={case}: p95_latency_ms mismatch"
            );
            assert_eq!(
                stored.drift_flag_count, drift,
                "seed={SEED:#x} case={case}: drift_flag_count mismatch"
            );
            assert_eq!(
                stored.publisher, f.publisher,
                "seed={SEED:#x} case={case}: publisher mismatch"
            );
            assert_eq!(
                stored.updated_at, ts,
                "seed={SEED:#x} case={case}: updated_at mismatch"
            );
        } else {
            assert_eq!(
                res,
                Err(Ok(Error::OutOfRange)),
                "seed={SEED:#x} case={case}: expected OutOfRange for ({uptime_bps}, {p50}, {p95}, {drift}), got {res:?}"
            );

            let after = f.client.get_probe_signals(&f.anchor);
            assert_eq!(
                after, before,
                "seed={SEED:#x} case={case}: stored value changed after rejected call"
            );
        }
    }
}

#[test]
fn fuzz_publish_probe_signals_unauthorized_and_unregistered() {
    let env = Env::default();
    let f = setup(&env);
    let mut rng = Xorshift64::new(SEED ^ 0xA5A5_5A5A_1234_5678);

    // Seed an initial valid record so we can verify rejected calls leave storage untouched.
    env.ledger().set_timestamp(1_700_000_000);
    f.client.publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9_500u32,
        &100u32,
        &250u32,
        &1u32,
        &None,
        &AnchorStatus::Degraded,
        &(env.ledger().timestamp() * 1000),
    );
    let baseline = f.client.get_probe_signals(&f.anchor);

    for case in 0..AUTH_AND_UNREGISTERED_CASES {
        let ts = 1_700_010_000u64 + case as u64;
        env.ledger().set_timestamp(ts);

        let uptime_bps = rng.edge_biased_u32();
        let p50 = rng.edge_biased_u32();
        let p95 = rng.edge_biased_u32();
        let drift = rng.edge_biased_u32();

        // Any input from a non-publisher must fail with PublisherUnauthorized.
        let unauth = f.client.try_publish_probe_signals(
            &f.stranger,
            &f.anchor,
            &uptime_bps,
            &p50,
            &p95,
            &drift,
            &None,
            &AnchorStatus::Degraded,
            &(env.ledger().timestamp() * 1000),
        );
        assert_eq!(
            unauth,
            Err(Ok(Error::PublisherUnauthorized)),
            "seed={SEED:#x} case={case}: non-publisher expected PublisherUnauthorized for ({uptime_bps}, {p50}, {p95}, {drift}), got {unauth:?}"
        );
        assert_eq!(
            f.client.get_probe_signals(&f.anchor),
            baseline,
            "seed={SEED:#x} case={case}: non-publisher call mutated stored signals"
        );

        // Valid inputs for an unregistered anchor must fail with AnchorNotRegistered.
        let valid_uptime = uptime_bps % (MAX_BPS + 1);
        let (valid_p50, valid_p95) = if p50 <= p95 { (p50, p95) } else { (p95, p50) };
        let unreg = f.client.try_publish_probe_signals(
            &f.publisher,
            &f.unregistered,
            &valid_uptime,
            &valid_p50,
            &valid_p95,
            &drift,
            &None,
            &AnchorStatus::Degraded,
            &(env.ledger().timestamp() * 1000),
        );
        assert_eq!(
            unreg,
            Err(Ok(Error::AnchorNotRegistered)),
            "seed={SEED:#x} case={case}: unregistered anchor expected AnchorNotRegistered for ({valid_uptime}, {valid_p50}, {valid_p95}, {drift}), got {unreg:?}"
        );
        assert_eq!(
            f.client.get_probe_signals(&f.unregistered),
            None,
            "seed={SEED:#x} case={case}: unregistered anchor wrote storage"
        );
    }
}
