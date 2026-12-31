"""Provenance manifest, model hashes and the promotion gates of the score fit.

`fit-verbindungs-score.py` re-exports every name here.
"""

import hashlib
import importlib.metadata
import json
import platform
from dataclasses import dataclass, replace
from pathlib import Path

import numpy as np

try:
    from ml_resources import resource_manifest
    from fit_verbindungs_score_features import (
        ARRIVAL_FEATURES, TRANSFER_FEATURES, arrival_matrix, transfer_matrix,
    )
    from fit_verbindungs_score_metrics import apply_platt
    from fit_verbindungs_score_model import predict_serialized
    from fit_verbindungs_score_sources import SourceFile
except ModuleNotFoundError as error:
    # Only a missing sibling means the scripts directory is not on sys.path;
    # a missing third-party package (duckdb, sklearn) must surface under its own name.
    if error.name != "ml_resources" and not str(error.name).startswith("fit_verbindungs_score_"):
        raise
    from scripts.ml_resources import resource_manifest
    from scripts.fit_verbindungs_score_features import (
        ARRIVAL_FEATURES, TRANSFER_FEATURES, arrival_matrix, transfer_matrix,
    )
    from scripts.fit_verbindungs_score_metrics import apply_platt
    from scripts.fit_verbindungs_score_model import predict_serialized
    from scripts.fit_verbindungs_score_sources import SourceFile

MODEL_SCHEMA_VERSION = 2
MAX_ARTIFACT_BYTES = 500_000
LOCKED_RUNTIME = {
    "python": "3.13.15",
    "duckdb": "1.5.5",
    "joblib": "1.5.3",
    "narwhals": "2.25.0",
    "numpy": "2.5.2",
    "scikit-learn": "1.9.0",
    "scipy": "1.18.1",
    "threadpoolctl": "3.6.0",
}
# The entry script and every module it is split into. A change to any of them
# can change the fitted payload, so the manifest hashes all of them together.
TRAINING_CODE_FILES = (
    "fit-verbindungs-score.py",
    "fit_verbindungs_score_sources.py",
    "fit_verbindungs_score_features.py",
    "fit_verbindungs_score_model.py",
    "fit_verbindungs_score_metrics.py",
    "fit_verbindungs_score_promotion.py",
    "fit_verbindungs_score_months.py",
)


def training_code_sha256() -> str:
    """One SHA-256 over the training code files, in `TRAINING_CODE_FILES` order."""
    hasher = hashlib.sha256()
    for name in TRAINING_CODE_FILES:
        hasher.update(Path(__file__).with_name(name).read_bytes())
    return hasher.hexdigest()


def dependency_versions() -> dict[str, str]:
    """Runtime versions that materially affect the fitted numeric payload."""
    return {
        package: (
            platform.python_version()
            if package == "python"
            else importlib.metadata.version(package)
        )
        for package in LOCKED_RUNTIME
    }


def runtime_matches_lock() -> bool:
    return dependency_versions() == LOCKED_RUNTIME


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def canonical_json(payload: object) -> bytes:
    return json.dumps(
        payload,
        ensure_ascii=True,
        sort_keys=True,
        separators=(",", ":"),
        allow_nan=False,
    ).encode("utf8")


def model_content(payload: dict[str, object]) -> dict[str, object]:
    """Fields whose exact bytes define the predictions made on the device."""
    keys = (
        "von",
        "bis",
        "mindestUmstiegMinuten",
        "umstieg",
        "ankunft",
        "ankunftsfenster",
        "korrektur",
        "korrekturNachMonat",
    )
    return {key: payload[key] for key in keys if key in payload}


def model_hash(payload: dict[str, object]) -> str:
    return sha256_bytes(canonical_json(model_content(payload)))


def verify_model_hash(payload: dict[str, object]) -> bool:
    manifest = payload.get("manifest")
    return isinstance(manifest, dict) and manifest.get("modelSha256") == model_hash(
        payload
    )


def first_day_after_months(month: str, count: int) -> str:
    year, number = (int(part) for part in month.split("-"))
    zero_based = year * 12 + number - 1 + count
    return f"{zero_based // 12:04d}-{zero_based % 12 + 1:02d}-01"


def attach_manifest(
    payload: dict[str, object],
    *,
    sources: dict[str, SourceFile],
    loaded_months: list[str],
    dependencies: dict[str, str] | None = None,
) -> None:
    """Attach deterministic data, code, dependency and freshness provenance."""
    files = [
        {
            "month": month,
            "revision": sources[month].revision,
            "sha256": sources[month].sha256,
            "downloadSha256": sources[month].download_sha256,
            "bytes": sources[month].size,
            "transformedRows": sources[month].row_count,
            "transformedHash": sources[month].row_hash,
        }
        for month in loaded_months
        if month in sources
    ]
    lock = Path(__file__).with_name("score-model-requirements.lock")
    payload["manifest"] = {
        "schemaVersion": MODEL_SCHEMA_VERSION,
        "modelSha256": model_hash(payload),
        "modelBytes": len(canonical_json(model_content(payload))),
        "trainingCodeSha256": training_code_sha256(),
        "resourcePolicy": resource_manifest(),
        "dependencyLockSha256": sha256_bytes(lock.read_bytes())
        if lock.exists()
        else None,
        "dependencies": dependencies or dependency_versions(),
        "data": {
            "source": "piebro/deutsche-bahn-data/monthly_processed_data",
            "license": "CC-BY-4.0",
            "pinned": len(files) == len(loaded_months)
            and all(
                sources[month].row_count is not None
                and sources[month].row_hash is not None
                and sources[month].download_sha256 == sources[month].sha256
                for month in loaded_months
            ),
            "files": files,
        },
        # Monthly source updates make a model four months behind its last
        # training month stale. This is a warning date, never a silent refit.
        "staleAfter": first_day_after_months(str(payload["bis"]), 4),
    }


def write_candidate(payload: dict[str, object], path: Path) -> int:
    """Atomically write only the explicitly named path, using canonical JSON."""
    encoded = canonical_json(payload)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.tmp")
    temporary.write_bytes(encoded)
    temporary.replace(path)
    return len(encoded)


@dataclass(frozen=True)
class PromotionEvidence:
    """Provenance facts the promotion gates rule on besides the metrics."""

    candidate_through: str
    baseline_through: str
    artifact_bytes: int
    pinned_data: bool = True
    same_model: bool = False
    baseline_has_manifest: bool = True
    locked_runtime: bool = True
    current_sources: bool = True

    def with_artifact_bytes(self, artifact_bytes: int) -> "PromotionEvidence":
        return replace(self, artifact_bytes=artifact_bytes)


def promotion_report(
    candidate: dict[str, float],
    baseline: dict[str, float],
    evidence: PromotionEvidence,
) -> dict[str, object]:
    """Apply predeclared same-holdout quality, provenance and size gates."""

    def gate(name: str, passed: bool, detail: str) -> dict[str, object]:
        return {"name": name, "passed": bool(passed), "detail": detail}

    artifact_bytes = evidence.artifact_bytes
    gates = [
        gate(
            "locked-runtime",
            evidence.locked_runtime,
            "Python and every resolved ML dependency match the committed lock",
        ),
        gate(
            "pinned-data",
            evidence.pinned_data,
            "every training parquet has revision and SHA-256",
        ),
        gate(
            "current-sources",
            evidence.current_sources,
            "cache identities match the currently published immutable files",
        ),
        gate(
            "new-training-data",
            evidence.candidate_through > evidence.baseline_through
            or not evidence.baseline_has_manifest,
            f"candidate {evidence.candidate_through}; "
            f"production {evidence.baseline_through}; "
            f"first verified manifest migration={not evidence.baseline_has_manifest}; "
            f"identical model={evidence.same_model}",
        ),
        gate(
            "brier-regression",
            candidate["brier"] <= baseline["brier"] + 0.0005,
            f"{candidate['brier']:.6f} <= {baseline['brier'] + 0.0005:.6f}",
        ),
        gate(
            "log-loss-regression",
            candidate["logLoss"] <= baseline["logLoss"] + 0.001,
            f"{candidate['logLoss']:.6f} <= {baseline['logLoss'] + 0.001:.6f}",
        ),
        gate(
            "auc-regression",
            candidate["rocAuc"] >= baseline["rocAuc"] - 0.002,
            f"{candidate['rocAuc']:.6f} >= {baseline['rocAuc'] - 0.002:.6f}",
        ),
        gate(
            "calibration",
            candidate["calibrationError"]
            <= max(3.0, baseline["calibrationError"] + 0.5),
            "candidate <= max(3.0 points, production + 0.5 points)",
        ),
        gate(
            "transfer-bands",
            candidate["worstTransferBand"]
            <= max(3.0, baseline["worstTransferBand"] + 0.5),
            "candidate <= max(3.0 points, production + 0.5 points)",
        ),
        gate(
            "artifact-size",
            artifact_bytes <= MAX_ARTIFACT_BYTES,
            f"{artifact_bytes} <= {MAX_ARTIFACT_BYTES} bytes",
        ),
    ]
    if "arrivalBrier" in candidate and "arrivalBrier" in baseline:
        gates.extend(
            [
                gate(
                    "direct-arrival-brier",
                    candidate["arrivalBrier"] <= baseline["arrivalBrier"] + 0.0005,
                    "direct-segment arrival Brier may regress by at most 0.0005",
                ),
                gate(
                    "direct-arrival-log-loss",
                    candidate["arrivalLogLoss"] <= baseline["arrivalLogLoss"] + 0.001,
                    "direct-segment arrival log loss may regress by at most 0.001",
                ),
                gate(
                    "direct-arrival-auc",
                    candidate["arrivalRocAuc"] >= baseline["arrivalRocAuc"] - 0.002,
                    "direct-segment arrival ROC AUC may regress by at most 0.002",
                ),
            ]
        )
    return {
        "eligible": all(bool(item["passed"]) for item in gates),
        "evaluationProtocol": "same-holdout",
        "candidate": candidate,
        "production": baseline,
        "gates": gates,
    }


def corrected_scores(
    scores: np.ndarray,
    months: np.ndarray | None,
    payload: dict[str, object],
    part: str,
) -> np.ndarray:
    """Apply an artifact's correction the way the app does.

    A row's travel month selects its seasonal correction from
    `korrekturNachMonat`; a month without one uses the pooled `korrektur`.
    Without either the raw probability stands. Rows need a month only when the
    artifact carries seasonal corrections.
    """
    pooled = (payload.get("korrektur") or {}).get(part)
    monthly = payload.get("korrekturNachMonat") or {}
    result = scores
    if pooled:
        result = apply_platt(
            scores, float(pooled["skalierung"]), float(pooled["verschiebung"])
        )
    if monthly:
        if months is None:
            raise ValueError("seasonal corrections need the travel month of every row")
        result = np.array(result, dtype=float, copy=True)
        month_keys = np.array([str(month)[5:7] for month in months])
        for key, entry in monthly.items():
            mask = month_keys == key
            if mask.any():
                result[mask] = apply_platt(
                    scores[mask],
                    float(entry[part]["skalierung"]),
                    float(entry[part]["verschiebung"]),
                )
    return result


def artifact_scores(
    payload: dict[str, object],
    rows: dict[str, np.ndarray],
    min_transfer: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Evaluate a shipped artifact on the candidate's exact holdout rows."""
    transfer = payload["umstieg"]
    if transfer["merkmale"] != list(TRANSFER_FEATURES):
        raise ValueError("production transfer feature contract differs from candidate")
    transfer_scores = corrected_scores(
        predict_serialized(transfer, transfer_matrix(rows, min_transfer)),
        rows.get("month"),
        payload,
        "umstieg",
    )
    arrival_scores = artifact_arrival_scores(payload, rows)
    return transfer_scores, arrival_scores


def artifact_arrival_scores(
    payload: dict[str, object], rows: dict[str, np.ndarray]
) -> np.ndarray:
    arrival = payload["ankunft"]
    if arrival["merkmale"] != list(ARRIVAL_FEATURES):
        raise ValueError("production arrival feature contract differs from candidate")
    return corrected_scores(
        predict_serialized(arrival, arrival_matrix(rows)),
        rows.get("month"),
        payload,
        "ankunft",
    )
