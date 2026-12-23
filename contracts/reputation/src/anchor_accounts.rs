//! Which anchor a payment account belongs to.
//!
//! An agent paying on Stellar sees an address, not an anchor id. The admin keeps
//! this map so the allowance can get from one to the other in a single read.

use soroban_sdk::{Address, Env, String};

use crate::storage::{self, DataKey};
use crate::{anchors, events, Error};

/// Map `account` to `anchor_id`. A no-op when it already maps there;
/// `AnchorAccountTaken` when it maps to another anchor.
pub fn set(env: &Env, caller: &Address, anchor_id: String, account: Address) -> Result<(), Error> {
    anchors::require_registered(env, &anchor_id)?;
    let key = DataKey::AnchorAccount(account.clone());
    match env.storage().persistent().get::<_, String>(&key) {
        Some(current) if current == anchor_id => return Ok(()),
        Some(_) => return Err(Error::AnchorAccountTaken),
        None => {}
    }
    env.storage().persistent().set(&key, &anchor_id);
    storage::extend_persistent(env, &key);
    events::anchor_account_set(env, caller, &account, &anchor_id);
    Ok(())
}

/// Remove the mapping for `account`, if there is one.
pub fn remove(env: &Env, caller: &Address, account: Address) {
    let key = DataKey::AnchorAccount(account.clone());
    if let Some(anchor_id) = env.storage().persistent().get::<_, String>(&key) {
        env.storage().persistent().remove(&key);
        events::anchor_account_removed(env, caller, &account, &anchor_id);
    }
}

/// One persistent read, no write.
pub fn get(env: &Env, account: Address) -> Option<String> {
    env.storage()
        .persistent()
        .get(&DataKey::AnchorAccount(account))
}

/// Extend the mapping's TTL, if there is one.
pub fn bump(env: &Env, account: Address) {
    let key = DataKey::AnchorAccount(account);
    if env.storage().persistent().has(&key) {
        storage::extend_persistent(env, &key);
    }
}
