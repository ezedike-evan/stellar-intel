"""Hand-written response types for the v1 read endpoints. Unknown keys are ignored."""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class AllowanceThresholds:
    max_staleness_seconds: int
    max_deviation_bps: int

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> AllowanceThresholds:
        return cls(int(data["maxStalenessSeconds"]), int(data["maxDeviationBps"]))


@dataclass(frozen=True)
class AllowanceReason:
    code: str
    detail: str

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> AllowanceReason:
        return cls(data["code"], data["detail"])


@dataclass(frozen=True)
class AllowanceChecks:
    clean: bool
    fresh: bool
    fairly_priced: bool

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> AllowanceChecks:
        return cls(bool(data["clean"]), bool(data["fresh"]), bool(data["fairlyPriced"]))


@dataclass(frozen=True)
class AllowanceRecord:
    anchor_id: str
    status: str
    checked_at: str | None
    price_deviation_bps: int | None
    price_corridor: str | None

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> AllowanceRecord:
        return cls(
            data["anchorId"],
            data["status"],
            data["checkedAt"],
            data["priceDeviationBps"],
            data["priceCorridor"],
        )


@dataclass(frozen=True)
class AllowanceVerdict:
    anchor_id: str
    passes: bool
    reasons: list[AllowanceReason]
    checks: AllowanceChecks
    record: AllowanceRecord | None
    thresholds: AllowanceThresholds
    evaluated_at: str
    source: str

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> AllowanceVerdict:
        record = data["record"]
        return cls(
            data["anchorId"],
            bool(data["passes"]),
            [AllowanceReason.from_dict(r) for r in data["reasons"]],
            AllowanceChecks.from_dict(data["checks"]),
            None if record is None else AllowanceRecord.from_dict(record),
            AllowanceThresholds.from_dict(data["thresholds"]),
            data["evaluatedAt"],
            data["source"],
        )


@dataclass(frozen=True)
class CorridorAllowance:
    corridor: str
    evaluated_at: str
    thresholds: AllowanceThresholds
    passing: list[AllowanceVerdict]
    failing: list[AllowanceVerdict]

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> CorridorAllowance:
        return cls(
            data["corridor"],
            data["evaluatedAt"],
            AllowanceThresholds.from_dict(data["thresholds"]),
            [AllowanceVerdict.from_dict(v) for v in data["passing"]],
            [AllowanceVerdict.from_dict(v) for v in data["failing"]],
        )


@dataclass(frozen=True)
class CorridorReference:
    corridor: str
    sell_asset: str
    fiat: str
    price: float
    source: str
    detail: Any
    fetched_at: str

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> CorridorReference:
        return cls(
            data["corridor"],
            data["sellAsset"],
            data["fiat"],
            float(data["price"]),
            data["source"],
            data.get("detail"),
            data["fetchedAt"],
        )
