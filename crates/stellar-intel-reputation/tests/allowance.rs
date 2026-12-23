use stellar_intel_reputation::{
    evaluate_allowance, AllowancePolicy, AnchorStatus, AnchorStatusView, Refusal,
};

const NOW: u64 = 1_800_000_000;

fn view(status: AnchorStatus, deviation: Option<i32>, age_seconds: u64) -> AnchorStatusView {
    AnchorStatusView {
        status,
        price_deviation_bps: deviation,
        checked_at_ms: (NOW - age_seconds) * 1000,
        updated_at: NOW,
    }
}

fn judge(view: AnchorStatusView) -> Result<(), Refusal> {
    evaluate_allowance(Some(&view), NOW, &AllowancePolicy::default())
}

#[test]
fn refuses_what_it_does_not_know_or_trust() {
    let policy = AllowancePolicy::default();
    assert_eq!(
        evaluate_allowance(None, NOW, &policy),
        Err(Refusal::AnchorUnknown)
    );
    for status in [AnchorStatus::Degraded, AnchorStatus::Down] {
        assert_eq!(
            judge(view(status, Some(0), 0)),
            Err(Refusal::AnchorUnhealthy)
        );
    }
    // Status is checked before age and price.
    assert_eq!(
        judge(view(AnchorStatus::Down, Some(9000), 100_000)),
        Err(Refusal::AnchorUnhealthy)
    );
}

#[test]
fn draws_the_staleness_line_after_the_limit() {
    assert_eq!(judge(view(AnchorStatus::Ok, Some(0), 3600)), Ok(()));
    assert_eq!(
        judge(view(AnchorStatus::Ok, Some(0), 3601)),
        Err(Refusal::RecordStale)
    );
    let mut ahead = view(AnchorStatus::Ok, Some(0), 0);
    ahead.checked_at_ms += 60_000;
    assert_eq!(judge(ahead), Ok(()));
}

#[test]
fn judges_the_price_in_both_directions() {
    assert_eq!(
        judge(view(AnchorStatus::Ok, None, 0)),
        Err(Refusal::PriceUnknown)
    );
    for bps in [500, -500] {
        assert_eq!(judge(view(AnchorStatus::Ok, Some(bps), 0)), Ok(()));
    }
    for bps in [501, -501, i32::MIN] {
        assert_eq!(
            judge(view(AnchorStatus::Ok, Some(bps), 0)),
            Err(Refusal::PriceOffMarket)
        );
    }
}
