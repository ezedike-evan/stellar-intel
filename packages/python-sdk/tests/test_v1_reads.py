import pytest

from stellarintel import (
    StellarIntelApiError,
    StellarIntelClient,
    StellarIntelDecodeError,
    StellarIntelRequestError,
)

BASE_URL = "https://example.test"
THRESHOLDS = {"maxStalenessSeconds": 3600, "maxDeviationBps": 300}


def verdict(anchor, passes, reasons):
    return {
        "anchorId": anchor,
        "passes": passes,
        "reasons": reasons,
        "checks": {"clean": passes, "fresh": True, "fairlyPriced": passes},
        "record": {
            "anchorId": anchor,
            "status": "ok" if passes else "down",
            "checkedAt": None,
            "priceDeviationBps": 12,
            "priceCorridor": "usdc-brl",
        },
        "thresholds": THRESHOLDS,
        "evaluatedAt": "2026-12-22T00:00:00.000Z",
        "source": "offchain",
    }


ALLOWANCE = {
    "corridor": "usdc-brl",
    "evaluatedAt": "2026-12-22T00:00:00.000Z",
    "thresholds": THRESHOLDS,
    "passing": [verdict("a", True, [])],
    "failing": [verdict("b", False, [{"code": "ANCHOR_UNHEALTHY", "detail": "down"}])],
}
QUERY = f"{BASE_URL}/api/v1/anchors/passing?corridor=usdc-brl&maxDeviationBps=300"
PLAIN = f"{BASE_URL}/api/v1/anchors/passing?corridor=usdc-brl"


def client(**kwargs):
    return StellarIntelClient(base_url=BASE_URL, **kwargs)


def test_parses_passing_and_failing(httpx_mock):
    httpx_mock.add_response(url=QUERY, json=ALLOWANCE)
    result = client().get_passing_anchors("usdc-brl", max_deviation_bps=300)

    assert result.passing[0].record.price_deviation_bps == 12
    assert result.failing[0].reasons[0].code == "ANCHOR_UNHEALTHY"
    assert result.failing[0].checks.fairly_priced is False


def test_error_envelope_is_not_retried(httpx_mock, no_sleep):
    httpx_mock.add_response(
        url=PLAIN, status_code=400, json={"error": {"code": "validation_error", "message": "no"}}
    )
    with pytest.raises(StellarIntelApiError) as caught:
        client().get_passing_anchors("usdc-brl")
    assert (caught.value.code, caught.value.status_code) == ("validation_error", 400)
    assert no_sleep == []


def test_retries_then_succeeds(httpx_mock, no_sleep):
    httpx_mock.add_response(url=PLAIN, status_code=503)
    httpx_mock.add_response(url=PLAIN, status_code=429, headers={"Retry-After": "2"})
    httpx_mock.add_response(url=PLAIN, json=ALLOWANCE)

    assert client().get_passing_anchors("usdc-brl").corridor == "usdc-brl"
    assert no_sleep == [0.5, 2.0]


def test_reference_rate(httpx_mock):
    httpx_mock.add_response(
        url=f"{BASE_URL}/api/v1/corridors/usdc-brl/reference",
        json={
            "corridor": "usdc-brl",
            "sellAsset": "USDC",
            "fiat": "BRL",
            "price": "5.8",
            "source": "fx",
            "detail": {"k": 1},
            "fetchedAt": "2026-12-22T00:00:00.000Z",
        },
    )
    reference = client().get_corridor_reference("usdc-brl")
    assert (reference.price, reference.detail) == (5.8, {"k": 1})


def test_bad_bodies(httpx_mock):
    httpx_mock.add_response(url=PLAIN, status_code=500, text="boom")
    with pytest.raises(StellarIntelRequestError):
        client(max_retries=0).get_passing_anchors("usdc-brl")

    httpx_mock.add_response(url=PLAIN, json={})
    with pytest.raises(StellarIntelDecodeError):
        client().get_passing_anchors("usdc-brl")
