//! Legacy probe records moved to the current layout.

use reputation::{
    probe_signals::ProbeSignalsV1, storage::DataKey, AnchorStatus, Error, ReputationContract,
    ReputationContractClient,
};
use soroban_sdk::{testutils::Address as _, vec, Address, Env, String, Vec};

struct Fixture<'a> {
    client: ReputationContractClient<'a>,
    admin: Address,
    publisher: Address,
}

fn setup(env: &Env) -> Fixture<'_> {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let contract_id = env.register(ReputationContract, (admin.clone(), admin.clone()));
    let client = ReputationContractClient::new(env, &contract_id);
    let publisher = Address::generate(env);
    client.add_publisher(&admin, &publisher);
    Fixture {
        client,
        admin,
        publisher,
    }
}

fn seed(env: &Env, f: &Fixture<'_>, anchor: &str, uptime_bps: u32) -> String {
    let id = String::from_str(env, anchor);
    env.as_contract(&f.client.address, || {
        env.storage().persistent().set(
            &DataKey::ProbeSignals(id.clone()),
            &ProbeSignalsV1 {
                uptime_bps,
                p50_latency_ms: 1,
                p95_latency_ms: 2,
                drift_flag_count: 3,
                updated_at: 40,
                publisher: f.publisher.clone(),
            },
        );
    });
    id
}

fn has_legacy(env: &Env, f: &Fixture<'_>, id: &String) -> bool {
    env.as_contract(&f.client.address, || {
        env.storage()
            .persistent()
            .has(&DataKey::ProbeSignals(id.clone()))
    })
}

#[test]
fn migrates_conservatively_and_once() {
    let env = Env::default();
    let f = setup(&env);
    let up = seed(&env, &f, "cowrie", 9800);
    let down = seed(&env, &f, "anclap", 0);
    let ids = vec![
        &env,
        up.clone(),
        down.clone(),
        String::from_str(&env, "unknown"),
    ];

    assert_eq!(f.client.migrate_probe_signals_v2(&f.admin, &ids), 2);

    let record = f.client.get_probe_signals(&up).unwrap();
    assert_eq!(record.status, AnchorStatus::Degraded);
    assert_eq!(record.price_deviation_bps, None);
    assert_eq!(record.checked_at_ms, 40_000);
    assert_eq!(record.drift_flag_count, 3);
    assert_eq!(
        f.client.get_probe_signals(&down).unwrap().status,
        AnchorStatus::Down
    );
    assert!(!has_legacy(&env, &f, &up));

    assert_eq!(f.client.migrate_probe_signals_v2(&f.admin, &ids), 0);
    assert_eq!(f.client.get_probe_signals(&up), Some(record));
}

#[test]
fn a_newer_publish_wins() {
    let env = Env::default();
    let f = setup(&env);
    let id = String::from_str(&env, "cowrie");
    f.client.register_anchor(&f.admin, &id);
    f.client.publish_probe_signals(
        &f.publisher,
        &id,
        &9800u32,
        &1u32,
        &2u32,
        &0u32,
        &None,
        &AnchorStatus::Ok,
        &1u64,
    );
    let published = f.client.get_probe_signals(&id);
    seed(&env, &f, "cowrie", 0);

    assert_eq!(
        f.client
            .migrate_probe_signals_v2(&f.admin, &vec![&env, id.clone()]),
        0
    );
    assert_eq!(f.client.get_probe_signals(&id), published);
    assert!(!has_legacy(&env, &f, &id));
}

#[test]
fn refuses_a_big_batch_and_a_non_admin() {
    let env = Env::default();
    let f = setup(&env);
    let mut ids = Vec::new(&env);
    for _ in 0..51 {
        ids.push_back(String::from_str(&env, "cowrie"));
    }

    assert_eq!(
        f.client.try_migrate_probe_signals_v2(&f.admin, &ids),
        Err(Ok(Error::LimitReached))
    );
    assert_eq!(
        f.client
            .try_migrate_probe_signals_v2(&Address::generate(&env), &Vec::new(&env)),
        Err(Ok(Error::Unauthorized))
    );
}
