//! Per-anchor probe signals (#1398).

use reputation::AnchorStatus;
use reputation::{
    probe_signals::ProbeSignalsV1, storage::DataKey, Error, ReputationContract,
    ReputationContractClient,
};
use soroban_sdk::{
    testutils::{storage::Persistent as _, Address as _, Ledger as _},
    Address, Env, String,
};

const NOW: u64 = 1_766_000_000;
const NOW_MS: u64 = NOW * 1000;

struct Fixture<'a> {
    client: ReputationContractClient<'a>,
    admin: Address,
    publisher: Address,
    anchor: String,
}

fn setup(env: &Env) -> Fixture<'_> {
    env.mock_all_auths();
    env.ledger().set_timestamp(NOW);
    let admin = Address::generate(env);
    let contract_id = env.register(ReputationContract, (admin.clone(), admin.clone()));
    let client = ReputationContractClient::new(env, &contract_id);
    let publisher = Address::generate(env);
    let anchor = String::from_str(env, "cowrie");
    client.add_publisher(&admin, &publisher);
    client.register_anchor(&admin, &anchor);
    Fixture {
        client,
        admin,
        publisher,
        anchor,
    }
}

#[test]
fn publisher_can_publish_and_read() {
    let env = Env::default();
    let f = setup(&env);

    f.client.publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9800u32,
        &120u32,
        &450u32,
        &2u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );

    let stored = f.client.get_probe_signals(&f.anchor).unwrap();
    assert_eq!(stored.uptime_bps, 9800);
    assert_eq!(stored.p50_latency_ms, 120);
    assert_eq!(stored.p95_latency_ms, 450);
    assert_eq!(stored.drift_flag_count, 2);
    assert_eq!(stored.publisher, f.publisher);
    assert_eq!(stored.updated_at, env.ledger().timestamp());
}

#[test]
fn non_publisher_is_rejected() {
    let env = Env::default();
    let f = setup(&env);
    let stranger = Address::generate(&env);

    let res = f.client.try_publish_probe_signals(
        &stranger,
        &f.anchor,
        &9800u32,
        &120u32,
        &450u32,
        &0u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );

    assert_eq!(res, Err(Ok(Error::PublisherUnauthorized)));
    assert_eq!(f.client.get_probe_signals(&f.anchor), None);
}

#[test]
fn revoked_publisher_is_rejected() {
    let env = Env::default();
    let f = setup(&env);
    f.client.revoke_publisher(&f.admin, &f.publisher);

    let res = f.client.try_publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9800u32,
        &120u32,
        &450u32,
        &0u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );

    assert_eq!(res, Err(Ok(Error::PublisherUnauthorized)));
}

#[test]
fn uptime_over_10000_rejected() {
    let env = Env::default();
    let f = setup(&env);

    let res = f.client.try_publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &10_001u32,
        &120u32,
        &450u32,
        &0u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );

    assert_eq!(res, Err(Ok(Error::OutOfRange)));
    assert_eq!(f.client.get_probe_signals(&f.anchor), None);

    // The boundary itself is fine.
    f.client.publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &10_000u32,
        &120u32,
        &450u32,
        &0u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );
}

#[test]
fn p50_above_p95_rejected() {
    let env = Env::default();
    let f = setup(&env);

    let res = f.client.try_publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9800u32,
        &451u32,
        &450u32,
        &0u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );

    assert_eq!(res, Err(Ok(Error::OutOfRange)));

    // Equal is fine.
    f.client.publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9800u32,
        &450u32,
        &450u32,
        &0u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );
}

#[test]
fn zero_latency_sentinel_accepted() {
    let env = Env::default();
    let f = setup(&env);

    // Probed, never reachable: no latency to report.
    f.client.publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &0u32,
        &0u32,
        &0u32,
        &3u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );

    let stored = f.client.get_probe_signals(&f.anchor).unwrap();
    assert_eq!(
        (
            stored.uptime_bps,
            stored.p50_latency_ms,
            stored.p95_latency_ms
        ),
        (0, 0, 0)
    );
}

#[test]
fn unknown_anchor_reads_none() {
    let env = Env::default();
    let f = setup(&env);
    let unknown = String::from_str(&env, "never-probed");

    assert_eq!(f.client.get_probe_signals(&unknown), None);
}

#[test]
fn publish_overwrites_previous() {
    let env = Env::default();
    let f = setup(&env);

    f.client.publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9000u32,
        &100u32,
        &200u32,
        &1u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );
    f.client.publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9900u32,
        &80u32,
        &160u32,
        &0u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );

    let stored = f.client.get_probe_signals(&f.anchor).unwrap();
    assert_eq!(stored.uptime_bps, 9900);
    assert_eq!(stored.drift_flag_count, 0);
}

#[test]
fn an_unregistered_anchor_is_rejected() {
    let env = Env::default();
    let f = setup(&env);
    let invented = String::from_str(&env, "invented");

    let res = f.client.try_publish_probe_signals(
        &f.publisher,
        &invented,
        &9800u32,
        &120u32,
        &450u32,
        &0u32,
        &None,
        &AnchorStatus::Degraded,
        &NOW_MS,
    );

    assert_eq!(res, Err(Ok(Error::AnchorNotRegistered)));
    assert_eq!(f.client.get_probe_signals(&invented), None);
}

fn publish_with_deviation(f: &Fixture<'_>, deviation: Option<i32>) -> Result<(), Error> {
    match f.client.try_publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9800u32,
        &120u32,
        &450u32,
        &0u32,
        &deviation,
        &AnchorStatus::Degraded,
        &NOW_MS,
    ) {
        Ok(_) => Ok(()),
        Err(e) => Err(e.unwrap()),
    }
}

#[test]
fn price_deviation_round_trips_within_range() {
    let env = Env::default();
    let f = setup(&env);

    for value in [Some(-85), None, Some(10_000), Some(-10_000)] {
        assert_eq!(publish_with_deviation(&f, value), Ok(()));
        let stored = f.client.get_probe_signals(&f.anchor).unwrap();
        assert_eq!(stored.price_deviation_bps, value);
    }

    for value in [10_001, -10_001] {
        assert_eq!(
            publish_with_deviation(&f, Some(value)),
            Err(Error::OutOfRange)
        );
        let stored = f.client.get_probe_signals(&f.anchor).unwrap();
        assert_eq!(stored.price_deviation_bps, Some(-10_000));
    }
}

#[test]
fn a_legacy_record_reads_as_none_and_does_not_trap() {
    let env = Env::default();
    let f = setup(&env);
    env.as_contract(&f.client.address, || {
        env.storage().persistent().set(
            &DataKey::ProbeSignals(f.anchor.clone()),
            &ProbeSignalsV1 {
                uptime_bps: 9800,
                p50_latency_ms: 1,
                p95_latency_ms: 2,
                drift_flag_count: 0,
                updated_at: 5,
                publisher: f.publisher.clone(),
            },
        );
    });

    assert_eq!(f.client.get_probe_signals(&f.anchor), None);
}

fn publish_status(f: &Fixture<'_>, uptime: u32, status: AnchorStatus) -> Result<(), Error> {
    match f.client.try_publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &uptime,
        &0u32,
        &0u32,
        &0u32,
        &None,
        &status,
        &NOW_MS,
    ) {
        Ok(_) => Ok(()),
        Err(e) => Err(e.unwrap()),
    }
}

#[test]
fn status_round_trips_and_overwrites() {
    let env = Env::default();
    let f = setup(&env);

    for status in [AnchorStatus::Ok, AnchorStatus::Degraded, AnchorStatus::Down] {
        assert_eq!(publish_status(&f, 9800, status), Ok(()));
        assert_eq!(
            f.client.get_probe_signals(&f.anchor).unwrap().status,
            status
        );
    }
}

#[test]
fn no_uptime_is_never_ok() {
    let env = Env::default();
    let f = setup(&env);

    assert_eq!(
        publish_status(&f, 0, AnchorStatus::Ok),
        Err(Error::OutOfRange)
    );
    assert_eq!(publish_status(&f, 0, AnchorStatus::Down), Ok(()));
}

#[test]
fn status_discriminants_are_fixed() {
    assert_eq!(AnchorStatus::Ok as u32, 0);
    assert_eq!(AnchorStatus::Degraded as u32, 1);
    assert_eq!(AnchorStatus::Down as u32, 2);
}

fn publish_at(f: &Fixture<'_>, checked_at_ms: u64) -> Result<(), Error> {
    match f.client.try_publish_probe_signals(
        &f.publisher,
        &f.anchor,
        &9800u32,
        &120u32,
        &450u32,
        &0u32,
        &None,
        &AnchorStatus::Ok,
        &checked_at_ms,
    ) {
        Ok(_) => Ok(()),
        Err(e) => Err(e.unwrap()),
    }
}

#[test]
fn probe_time_is_bounded_by_ledger_time() {
    let env = Env::default();
    let f = setup(&env);

    assert_eq!(publish_at(&f, 0), Err(Error::OutOfRange));
    assert_eq!(publish_at(&f, NOW_MS - 5_000), Ok(()));
    assert_eq!(publish_at(&f, NOW_MS + 60_001), Err(Error::OutOfRange));
    assert_eq!(publish_at(&f, NOW_MS + 60_000), Ok(()));
}

#[test]
fn an_older_probe_cannot_replace_a_newer_one() {
    let env = Env::default();
    let f = setup(&env);
    assert_eq!(publish_at(&f, NOW_MS), Ok(()));

    assert_eq!(publish_at(&f, NOW_MS - 1), Err(Error::StaleProbeSignals));
    let stored = f.client.get_probe_signals(&f.anchor).unwrap();
    assert_eq!(stored.checked_at_ms, NOW_MS);
    // A retried write of the same probe is fine.
    assert_eq!(publish_at(&f, NOW_MS), Ok(()));
}

#[test]
fn an_overflowing_ledger_time_is_an_error_not_a_panic() {
    let env = Env::default();
    let f = setup(&env);
    env.ledger().set_timestamp(u64::MAX / 999);

    assert_eq!(publish_at(&f, 1), Err(Error::ArithmeticOverflow));
}

#[test]
fn get_status_follows_the_latest_record() {
    let env = Env::default();
    let f = setup(&env);
    assert_eq!(f.client.get_status(&f.anchor), None);

    for (checked_at, status) in [(NOW_MS - 1, AnchorStatus::Ok), (NOW_MS, AnchorStatus::Down)] {
        f.client.publish_probe_signals(
            &f.publisher,
            &f.anchor,
            &9800u32,
            &1u32,
            &2u32,
            &0u32,
            &Some(-85),
            &status,
            &checked_at,
        );
        let full = f.client.get_probe_signals(&f.anchor).unwrap();
        let view = f.client.get_status(&f.anchor).unwrap();
        assert_eq!(
            (
                view.status,
                view.price_deviation_bps,
                view.checked_at_ms,
                view.updated_at
            ),
            (
                full.status,
                full.price_deviation_bps,
                full.checked_at_ms,
                full.updated_at
            )
        );
    }
}

#[test]
fn get_status_does_not_bump_the_ttl() {
    let env = Env::default();
    let f = setup(&env);
    assert_eq!(publish_at(&f, NOW_MS), Ok(()));
    let key = DataKey::ProbeSignalsV2(f.anchor.clone());
    env.ledger().with_mut(|l| l.sequence_number += 1_000);
    let ttl = || {
        env.as_contract(&f.client.address, || {
            env.storage().persistent().get_ttl(&key)
        })
    };

    let before = ttl();
    f.client.get_status(&f.anchor);

    assert_eq!(ttl(), before);
}
