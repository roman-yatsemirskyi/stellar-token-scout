#![no_std]
//! Token Scout attestation registry: an append-only, on-chain log of scam-check report hashes.
//! Each report is keyed by the SHA-256 of its canonical JSON. The first attester to record a
//! hash owns it; nobody (including the same attester) can overwrite it, so a record is a
//! tamper-evident proof "attester X issued this verdict at ledger N".
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, BytesN, Env, String, Symbol,
};

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Attestation {
    pub report_hash: BytesN<32>,
    pub asset_code: Symbol,
    /// Issuer G... address as text (kept as String so classic issuer accounts need no Address conversion).
    pub issuer: String,
    pub score: u32,
    pub verdict: Symbol,
    pub attester: Address,
    pub ledger: u32,
    pub timestamp: u64,
}

#[contracttype]
pub enum DataKey {
    Att(BytesN<32>),
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyRecorded = 1,
    ScoreOutOfRange = 2,
}

#[contract]
pub struct AttestationRegistry;

#[contractimpl]
impl AttestationRegistry {
    #[allow(deprecated)]
    /// Records an attestation. Requires the attester's signature; fails if the hash already exists.
    pub fn record(
        env: Env,
        report_hash: BytesN<32>,
        asset_code: Symbol,
        issuer: String,
        score: u32,
        verdict: Symbol,
        attester: Address,
    ) -> Result<(), Error> {
        attester.require_auth();
        if score > 100 {
            return Err(Error::ScoreOutOfRange);
        }
        let key = DataKey::Att(report_hash.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyRecorded);
        }
        let att = Attestation {
            report_hash: report_hash.clone(),
            asset_code: asset_code.clone(),
            issuer,
            score,
            verdict: verdict.clone(),
            attester: attester.clone(),
            ledger: env.ledger().sequence(),
            timestamp: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&key, &att);
        env.storage().persistent().extend_ttl(&key, 518_400, 3_110_400);
        env.events()
            .publish((symbol_short!("attest"), report_hash, attester), (asset_code, score, verdict));
        Ok(())
    }

    pub fn get(env: Env, report_hash: BytesN<32>) -> Option<Attestation> {
        env.storage().persistent().get(&DataKey::Att(report_hash))
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, testutils::Events, Env};

    fn setup() -> (Env, AttestationRegistryClient<'static>) {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register(AttestationRegistry, ());
        (env.clone(), AttestationRegistryClient::new(&env, &id))
    }
    fn h(env: &Env, b: u8) -> BytesN<32> {
        BytesN::from_array(env, &[b; 32])
    }
    const ISS: &str = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";

    #[test]
    fn records_and_reads_back() {
        let (env, c) = setup();
        let a = Address::generate(&env);
        c.record(&h(&env, 1), &symbol_short!("USDC"), &String::from_str(&env, ISS), &100, &symbol_short!("legit"), &a);
        let got = c.get(&h(&env, 1)).unwrap();
        assert_eq!(got.score, 100);
        assert_eq!(got.attester, a);
        assert_eq!(got.asset_code, symbol_short!("USDC"));
        assert_eq!(got.issuer, String::from_str(&env, ISS));
    }

    #[test]
    fn unknown_hash_is_none() {
        let (env, c) = setup();
        assert!(c.get(&h(&env, 9)).is_none());
    }

    #[test]
    fn emits_event() {
        let (env, c) = setup();
        let a = Address::generate(&env);
        c.record(&h(&env, 2), &symbol_short!("FOO"), &String::from_str(&env, ISS), &7, &symbol_short!("scam"), &a);
        assert_eq!(env.events().all().len(), 1);
    }

    #[test]
    fn cannot_overwrite_other_attesters_record() {
        let (env, c) = setup();
        let (a, b) = (Address::generate(&env), Address::generate(&env));
        c.record(&h(&env, 3), &symbol_short!("FOO"), &String::from_str(&env, ISS), &10, &symbol_short!("scam"), &a);
        let r = c.try_record(&h(&env, 3), &symbol_short!("FOO"), &String::from_str(&env, ISS), &99, &symbol_short!("legit"), &b);
        assert_eq!(r, Err(Ok(Error::AlreadyRecorded)));
        assert_eq!(c.get(&h(&env, 3)).unwrap().attester, a);
        assert_eq!(c.get(&h(&env, 3)).unwrap().score, 10);
    }

    #[test]
    fn same_attester_cannot_rewrite() {
        let (env, c) = setup();
        let a = Address::generate(&env);
        c.record(&h(&env, 4), &symbol_short!("FOO"), &String::from_str(&env, ISS), &10, &symbol_short!("scam"), &a);
        let r = c.try_record(&h(&env, 4), &symbol_short!("FOO"), &String::from_str(&env, ISS), &90, &symbol_short!("legit"), &a);
        assert_eq!(r, Err(Ok(Error::AlreadyRecorded)));
    }

    #[test]
    fn rejects_score_over_100() {
        let (env, c) = setup();
        let a = Address::generate(&env);
        let r = c.try_record(&h(&env, 5), &symbol_short!("FOO"), &String::from_str(&env, ISS), &101, &symbol_short!("legit"), &a);
        assert_eq!(r, Err(Ok(Error::ScoreOutOfRange)));
    }

    #[test]
    #[should_panic]
    fn requires_attester_auth() {
        let env = Env::default(); // no mock_all_auths
        let id = env.register(AttestationRegistry, ());
        let c = AttestationRegistryClient::new(&env, &id);
        let a = Address::generate(&env);
        c.record(&h(&env, 6), &symbol_short!("FOO"), &String::from_str(&env, ISS), &1, &symbol_short!("scam"), &a);
    }
}
