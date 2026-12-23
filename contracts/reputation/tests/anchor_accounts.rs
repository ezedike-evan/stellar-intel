//! Payment account to anchor id map.

use reputation::{Error, ReputationContract, ReputationContractClient};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Events},
    vec, Address, Env, IntoVal, String,
};

struct Fixture<'a> {
    client: ReputationContractClient<'a>,
    admin: Address,
    cowrie: String,
    anclap: String,
    account: Address,
}

fn setup(env: &Env) -> Fixture<'_> {
    env.mock_all_auths();
    let admin = Address::generate(env);
    let contract_id = env.register(ReputationContract, (admin.clone(), admin.clone()));
    let client = ReputationContractClient::new(env, &contract_id);
    let cowrie = String::from_str(env, "cowrie");
    let anclap = String::from_str(env, "anclap");
    client.register_anchor(&admin, &cowrie);
    client.register_anchor(&admin, &anclap);
    Fixture {
        client,
        admin,
        cowrie,
        anclap,
        account: Address::generate(env),
    }
}

#[test]
fn admin_maps_an_account() {
    let env = Env::default();
    let f = setup(&env);

    f.client.set_anchor_account(&f.admin, &f.cowrie, &f.account);

    assert_eq!(
        env.events().all(),
        vec![
            &env,
            (
                f.client.address.clone(),
                (symbol_short!("acct_set"), f.account.clone()).into_val(&env),
                (f.admin.clone(), f.cowrie.clone()).into_val(&env),
            )
        ]
    );
    assert_eq!(
        f.client.get_anchor_for_account(&f.account),
        Some(f.cowrie.clone())
    );
}

#[test]
fn refuses_a_non_admin_and_an_unknown_anchor() {
    let env = Env::default();
    let f = setup(&env);
    let stranger = Address::generate(&env);

    assert_eq!(
        f.client
            .try_set_anchor_account(&stranger, &f.cowrie, &f.account),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        f.client.try_remove_anchor_account(&stranger, &f.account),
        Err(Ok(Error::Unauthorized))
    );
    assert_eq!(
        f.client
            .try_set_anchor_account(&f.admin, &String::from_str(&env, "invented"), &f.account),
        Err(Ok(Error::AnchorNotRegistered))
    );
    assert_eq!(f.client.get_anchor_for_account(&f.account), None);
}

#[test]
fn an_account_never_points_at_two_anchors() {
    let env = Env::default();
    let f = setup(&env);
    f.client.set_anchor_account(&f.admin, &f.cowrie, &f.account);

    assert_eq!(
        f.client
            .try_set_anchor_account(&f.admin, &f.anclap, &f.account),
        Err(Ok(Error::AnchorAccountTaken))
    );
    // Same anchor again is a no-op and says nothing.
    f.client.set_anchor_account(&f.admin, &f.cowrie, &f.account);
    assert_eq!(env.events().all(), vec![&env]);
    assert_eq!(
        f.client.get_anchor_for_account(&f.account),
        Some(f.cowrie.clone())
    );
}

#[test]
fn rotation_and_removal() {
    let env = Env::default();
    let f = setup(&env);
    let next = Address::generate(&env);
    f.client.set_anchor_account(&f.admin, &f.cowrie, &f.account);
    f.client.set_anchor_account(&f.admin, &f.cowrie, &next);

    f.client.remove_anchor_account(&f.admin, &f.account);
    assert_eq!(env.events().all().len(), 1);
    assert_eq!(f.client.get_anchor_for_account(&f.account), None);
    assert_eq!(
        f.client.get_anchor_for_account(&next),
        Some(f.cowrie.clone())
    );

    // Removing or bumping an unmapped account is harmless.
    f.client.remove_anchor_account(&f.admin, &f.account);
    assert_eq!(env.events().all(), vec![&env]);
    f.client.bump_anchor_account(&f.account);
}
