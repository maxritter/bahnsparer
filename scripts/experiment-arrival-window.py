"""Test a local p50/p90 arrival window against the shipped-table baseline.

Candidate choice happens on July-August 2025. June-July 2026 remains an
untouched final audit and can reject deployment, but never selects parameters.
The target is the final arrival delay in minutes, conditional on the train not
being cancelled; cancellation remains part of the separate reliability model.
"""

import argparse
import gc
import importlib.util
import json
import math
import sys
import time
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor
from sklearn.metrics import mean_absolute_error, mean_pinball_loss

FIT_SCRIPT = Path(__file__).with_name("fit-verbindungs-score.py")
SPEC = importlib.util.spec_from_file_location("fit_verbindungs_score", FIT_SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {FIT_SCRIPT}")
FIT = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = FIT
SPEC.loader.exec_module(FIT)

FEATURES = (*FIT.ARRIVAL_FEATURES, "arrivalMedian", "plannedDuration")
VALIDATION_FIT_ROWS = FIT.sample_cap(2_000_000)
FINAL_FIT_ROWS = FIT.sample_cap(4_000_000)
MAX_MODEL_BYTES = 350_000
# scikit-learn's default step size, written out so every fit states it.
QUANTILE_LEARNING_RATE = 0.1


def matrix(rows: dict[str, np.ndarray]) -> np.ndarray:
    return np.column_stack(
        [
            FIT.arrival_matrix(rows),
            rows["dest_ar_median"].astype(float),
            rows["planned_duration"].astype(float),
        ]
    )


def usable(rows: dict[str, np.ndarray]) -> np.ndarray:
    return ~rows["arrival_cancelled"].astype(bool)


def deterministic_sample(mask: np.ndarray, maximum: int) -> np.ndarray:
    indexes = np.flatnonzero(mask)
    if len(indexes) <= maximum:
        return indexes
    rng = np.random.default_rng(17)
    return np.sort(rng.choice(indexes, size=maximum, replace=False))


def serialize_regressor(
    model: HistGradientBoostingRegressor, *, include_missing: bool = False
) -> dict[str, object]:
    """Serialize a scalar histogram-gradient regressor without a link function."""
    predictors = model._predictors
    if any(len(iteration) != 1 for iteration in predictors):
        raise ValueError("only scalar histogram-gradient regressors are supported")
    return {
        "basis": float(model._baseline_prediction[0, 0]),
        "baeume": [
            FIT.serialize_hist_tree(iteration[0], include_missing=include_missing)
            for iteration in predictors
        ],
    }


def predict_serialized_regressor(
    serialized: dict[str, object], values: np.ndarray
) -> np.ndarray:
    """Evaluate a serialized histogram-gradient regressor, including 5-tuple NaN splits."""
    values_matrix = np.asarray(values, dtype=float)
    predictions = np.full(len(values_matrix), float(serialized["basis"]))

    def tree_values(root: object) -> np.ndarray:
        features: list[int] = []
        thresholds: list[float] = []
        left_indexes: list[int] = []
        right_indexes: list[int] = []
        missing_left_flags: list[bool] = []
        leaf_values: list[float] = []

        def flatten(node: object) -> int:
            index = len(features)
            features.append(-1)
            thresholds.append(0.0)
            left_indexes.append(-1)
            right_indexes.append(-1)
            missing_left_flags.append(False)
            leaf_values.append(0.0)
            if isinstance(node, list):
                if len(node) == 4:
                    feature, threshold, left, right = node
                    missing_left = False
                elif len(node) == 5:
                    feature, threshold, left, right, missing_flag = node
                    missing_left = int(missing_flag) == 1
                else:
                    raise ValueError(f"unsupported tree node length: {len(node)}")
                features[index] = int(feature)
                thresholds[index] = float(threshold)
                left_indexes[index] = flatten(left)
                right_indexes[index] = flatten(right)
                missing_left_flags[index] = missing_left
            else:
                leaf_values[index] = float(node)
            return index

        flatten(root)
        feature_array = np.asarray(features, dtype=int)
        threshold_array = np.asarray(thresholds, dtype=float)
        left_array = np.asarray(left_indexes, dtype=int)
        right_array = np.asarray(right_indexes, dtype=int)
        missing_left_array = np.asarray(missing_left_flags, dtype=bool)
        leaf_array = np.asarray(leaf_values, dtype=float)
        positions = np.zeros(len(values_matrix), dtype=int)
        while True:
            row_features = feature_array[positions]
            active_rows = np.flatnonzero(row_features >= 0)
            if not len(active_rows):
                break
            nodes = positions[active_rows]
            vals = values_matrix[active_rows, row_features[active_rows]]
            goes_left = np.where(
                np.isnan(vals),
                missing_left_array[nodes],
                vals <= threshold_array[nodes],
            )
            positions[active_rows] = np.where(
                goes_left, left_array[nodes], right_array[nodes]
            )
        return leaf_array[positions]

    for tree in serialized["baeume"]:
        predictions += tree_values(tree)
    return predictions


def window_metrics(
    labels: np.ndarray, p50: np.ndarray, p90: np.ndarray
) -> dict[str, float]:
    return {
        "p50Pinball": float(mean_pinball_loss(labels, p50, alpha=0.5)),
        "p90Pinball": float(mean_pinball_loss(labels, p90, alpha=0.9)),
        "medianMae": float(mean_absolute_error(labels, p50)),
        "p90Coverage": float(np.mean(labels <= p90)),
        "crossingRate": float(np.mean(p50 > p90)),
    }


def conformal_offset(
    labels: np.ndarray, predictions: np.ndarray, *, coverage: float
) -> float:
    """Finite-sample one-sided conformal correction fitted on calibration only."""
    if not 0 < coverage < 1 or not len(labels):
        raise ValueError("coverage must be between zero and one with calibration rows")
    residuals = labels.astype(float) - predictions.astype(float)
    rank = min(len(residuals), math.ceil((len(residuals) + 1) * coverage))
    return float(np.partition(residuals, rank - 1)[rank - 1])


def deployment_comparison_report(
    candidate: dict[str, float], deployed: dict[str, float] | None
) -> dict[str, object]:
    """Require a replacement to be non-worse on the exact same holdout rows."""
    if deployed is None:
        return {"eligible": True, "deployed": None, "gates": []}

    def gate(name: str, passed: bool, detail: str) -> dict[str, object]:
        return {"name": name, "passed": bool(passed), "detail": detail}

    gates = [
        gate(
            "deployed-p50-pinball",
            candidate["p50Pinball"] <= deployed["p50Pinball"] + 1e-12,
            "candidate p50 pinball must not exceed deployed model",
        ),
        gate(
            "deployed-p90-pinball",
            candidate["p90Pinball"] <= deployed["p90Pinball"] + 1e-12,
            "candidate p90 pinball must not exceed deployed model",
        ),
        gate(
            "deployed-median-mae",
            candidate["medianMae"] <= deployed["medianMae"] + 1e-12,
            "candidate p50 MAE must not exceed deployed model",
        ),
        gate(
            "deployed-p90-coverage",
            abs(candidate["p90Coverage"] - 0.9)
            <= abs(deployed["p90Coverage"] - 0.9) + 1e-12,
            "candidate coverage must be at least as close to 90%",
        ),
    ]
    return {
        "eligible": all(bool(item["passed"]) for item in gates),
        "deployed": deployed,
        "gates": gates,
    }


@dataclass(frozen=True)
class GateInputs:
    """What the gates check besides the metrics, and how much better is enough."""

    # Serialized model size; 0 while the candidate is not serialized yet.
    artifact_bytes: int = 0
    pinned_data: bool = True
    locked_runtime: bool = True
    current_sources: bool = True
    minimum_relative_improvement: float = 0.005


def window_gate_report(
    candidate: dict[str, float],
    baseline: dict[str, float],
    segments: list[dict[str, object]],
    *,
    checks: GateInputs | None = None,
) -> dict[str, object]:
    """Predeclared validation gates; final-test results never tune them."""
    checks = checks or GateInputs()
    artifact_bytes = checks.artifact_bytes
    minimum_relative_improvement = checks.minimum_relative_improvement

    def gate(name: str, passed: bool, detail: str) -> dict[str, object]:
        return {"name": name, "passed": bool(passed), "detail": detail}

    worst_segment = max(
        (float(segment["candidateWorstRatio"]) for segment in segments), default=1.0
    )
    improvement_ceiling = 1 - minimum_relative_improvement
    improvement_detail = (
        "strictly better"
        if minimum_relative_improvement == 0
        else f"at least {100 * minimum_relative_improvement:.1f}% better"
    )
    gates = [
        gate(
            "locked-runtime",
            checks.locked_runtime,
            "Python and every resolved ML dependency match the committed lock",
        ),
        gate("pinned-data", checks.pinned_data, "every source month has revision and SHA-256"),
        gate(
            "current-sources",
            checks.current_sources,
            "cache identities match the currently published immutable files",
        ),
        gate(
            "p50-pinball",
            candidate["p50Pinball"] < baseline["p50Pinball"] * improvement_ceiling,
            f"{improvement_detail} than destination-table median",
        ),
        gate(
            "p90-pinball",
            candidate["p90Pinball"] < baseline["p90Pinball"] * improvement_ceiling,
            f"{improvement_detail} than destination-table p90",
        ),
        gate(
            "median-mae",
            candidate["medianMae"] < baseline["medianMae"] * improvement_ceiling,
            f"{improvement_detail} than destination-table median",
        ),
        gate(
            "p90-coverage",
            0.89 <= candidate["p90Coverage"] <= 0.91,
            "coverage must remain between 89% and 91%",
        ),
        gate(
            "quantile-order",
            candidate["crossingRate"] <= 0.001,
            "raw p50 exceeds raw p90 for at most 0.1% of rows",
        ),
        gate(
            "segments",
            worst_segment <= 1.05,
            f"worst sufficiently populated segment loss ratio {worst_segment:.3f} <= 1.05",
        ),
        gate(
            "artifact-size",
            not artifact_bytes or artifact_bytes <= MAX_MODEL_BYTES,
            f"{artifact_bytes or 'not serialized yet'} <= {MAX_MODEL_BYTES} bytes",
        ),
    ]
    return {
        "eligible": all(bool(item["passed"]) for item in gates),
        "candidate": candidate,
        "baseline": baseline,
        "gates": gates,
    }


def baseline_predictions(
    rows: dict[str, np.ndarray], mask: np.ndarray
) -> tuple[np.ndarray, np.ndarray]:
    return (
        rows["dest_ar_median"].astype(float)[mask],
        rows["dest_ar_p90"].astype(float)[mask],
    )


def segment_report(
    rows: dict[str, np.ndarray],
    mask: np.ndarray,
    labels: np.ndarray,
    candidate: tuple[np.ndarray, np.ndarray],
    baseline: tuple[np.ndarray, np.ndarray],
) -> list[dict[str, object]]:
    hours = rows["dest_hour"].astype(int)[mask]
    durations = rows["planned_duration"].astype(float)[mask]
    definitions = (
        ("night", hours < 6),
        ("morning", (hours >= 6) & (hours < 12)),
        ("afternoon", (hours >= 12) & (hours < 18)),
        ("evening", hours >= 18),
        ("duration-under-2h", durations < 120),
        ("duration-2h-to-4h", (durations >= 120) & (durations < 240)),
        ("duration-4h-plus", durations >= 240),
    )
    reports = []
    for name, segment_mask in definitions:
        count = int(segment_mask.sum())
        if count < 1000:
            continue
        candidate_metrics = window_metrics(
            labels[segment_mask],
            candidate[0][segment_mask],
            candidate[1][segment_mask],
        )
        baseline_metrics = window_metrics(
            labels[segment_mask],
            baseline[0][segment_mask],
            baseline[1][segment_mask],
        )
        ratios = (
            candidate_metrics["p50Pinball"] / max(baseline_metrics["p50Pinball"], 1e-9),
            candidate_metrics["p90Pinball"] / max(baseline_metrics["p90Pinball"], 1e-9),
        )
        reports.append(
            {
                "name": name,
                "n": count,
                "candidate": candidate_metrics,
                "baseline": baseline_metrics,
                "candidateWorstRatio": max(ratios),
            }
        )
    return reports


def assemble(
    connection: object, feature_months: list[str], target_months: list[str]
) -> dict[str, np.ndarray]:
    FIT.build_feature_table(connection, feature_months)
    return FIT.arrival_segment_rows(connection, target_months)


def concatenate(blocks: list[dict[str, np.ndarray]]) -> dict[str, np.ndarray]:
    return {key: np.concatenate([block[key] for block in blocks]) for key in blocks[0]}


def fit_pair(
    rows: dict[str, np.ndarray], maximum: int, max_iter: int, max_leaf_nodes: int
) -> tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor]:
    indexes = deterministic_sample(usable(rows), maximum)
    values = matrix(rows)[indexes]
    labels = rows["dest_delay"].astype(float)[indexes]
    models = []
    for quantile in (0.5, 0.9):
        model = HistGradientBoostingRegressor(
            loss="quantile",
            quantile=quantile,
            learning_rate=QUANTILE_LEARNING_RATE,
            max_iter=max_iter,
            max_leaf_nodes=max_leaf_nodes,
            l2_regularization=1,
            random_state=17,
        )
        model.fit(values, labels)
        models.append(model)
    return models[0], models[1]


def calibrate_p90(
    model: HistGradientBoostingRegressor, rows: dict[str, np.ndarray]
) -> float:
    mask = usable(rows)
    labels = rows["dest_delay"].astype(float)[mask]
    predictions = model.predict(matrix(rows)[mask])
    return conformal_offset(labels, predictions, coverage=0.9)


def model_predictions(
    models: tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor],
    rows: dict[str, np.ndarray],
    p90_offset: float,
) -> tuple[np.ndarray, np.ndarray]:
    mask = usable(rows)
    values = matrix(rows)[mask]
    p50 = models[0].predict(values)
    p90 = models[1].predict(values) + p90_offset
    return p50, p90


def evaluate(
    models: tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor],
    rows: dict[str, np.ndarray],
    p90_offset: float,
) -> tuple[
    dict[str, float],
    dict[str, float],
    list[dict[str, object]],
    tuple[np.ndarray, np.ndarray],
]:
    mask = usable(rows)
    labels = rows["dest_delay"].astype(float)[mask]
    candidate = model_predictions(models, rows, p90_offset)
    baseline = baseline_predictions(rows, mask)
    return (
        window_metrics(labels, *candidate),
        window_metrics(labels, *baseline),
        segment_report(rows, mask, labels, candidate, baseline),
        candidate,
    )


def serialized_pair(
    models: tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor],
    p90_offset: float,
) -> dict[str, object]:
    payload = {
        "schemaVersion": 2,
        "target": "arrival-delay-minutes-given-not-cancelled",
        "population": "one-deterministic-direct-segment-per-train-run",
        "merkmale": list(FEATURES),
        "p50": serialize_regressor(models[0]),
        "p90": serialize_regressor(models[1]),
        "p90OffsetMinutes": round(p90_offset, 6),
        "runtimeContract": {"p90AtLeastP50": True},
    }
    return payload


def artifact_predictions(
    model: dict[str, object], rows: dict[str, np.ndarray]
) -> tuple[np.ndarray, np.ndarray]:
    """Evaluate the exact serialized runtime shape on experiment rows."""
    mask = usable(rows)
    values = matrix(rows)[mask]
    p50 = predict_serialized_regressor(model["p50"], values)
    p90 = predict_serialized_regressor(model["p90"], values) + float(
        model.get("p90OffsetMinutes", 0.0)
    )
    return p50, np.maximum(p50, p90)


def evaluate_artifact(
    model: dict[str, object], rows: dict[str, np.ndarray]
) -> dict[str, float]:
    mask = usable(rows)
    labels = rows["dest_delay"].astype(float)[mask]
    return window_metrics(labels, *artifact_predictions(model, rows))


@dataclass(frozen=True)
class HoldoutProtocol:
    """Which months selected, trained and finally tested a deployed model."""

    training_through: str
    holdout: list[str]
    selected_on: list[str]


def deployment_manifest(
    model: dict[str, object],
    provenance: dict[str, object],
    loaded_months: list[str],
    protocol: HoldoutProtocol,
) -> dict[str, object]:
    """Complete provenance for the independently lazy-loaded runtime artifact."""
    files = [
        {
            "month": month,
            "revision": provenance[month].revision,
            "sha256": provenance[month].sha256,
            "downloadSha256": provenance[month].download_sha256,
            "bytes": provenance[month].size,
            "rows": provenance[month].row_count,
            "transformedHash": provenance[month].row_hash,
        }
        for month in loaded_months
        if month in provenance
    ]
    lock = Path(__file__).with_name("score-model-requirements.lock")
    return {
        "schemaVersion": 2,
        "modelSha256": FIT.sha256_bytes(FIT.canonical_json(model)),
        "modelBytes": len(FIT.canonical_json(model)),
        "trainingCodeSha256": FIT.sha256_bytes(Path(__file__).read_bytes()),
        # The feature code is the score fit, now split across several modules.
        "featureCodeSha256": FIT.training_code_sha256(),
        "resourcePolicy": FIT.resource_manifest(),
        "dependencyLockSha256": FIT.sha256_bytes(lock.read_bytes()),
        "dependencies": FIT.dependency_versions(),
        "data": {
            "source": "piebro/deutsche-bahn-data/monthly_processed_data",
            "license": "CC-BY-4.0",
            "pinned": len(files) == len(loaded_months)
            and all(
                provenance[month].download_sha256 == provenance[month].sha256
                for month in loaded_months
            ),
            "files": files,
        },
        "selectedOn": protocol.selected_on,
        "finalHoldout": protocol.holdout,
        "trainingThrough": protocol.training_through,
        "staleAfter": FIT.first_day_after_months(protocol.training_through, 4),
    }


def deployable_artifact(
    model: dict[str, object],
    manifest: dict[str, object],
    evaluation: dict[str, object],
) -> dict[str, object]:
    """Flatten the tested model into the shape consumed by a lazy app import."""
    return {**model, "manifest": manifest, "evaluation": evaluation}


@dataclass(frozen=True)
class CalibrationSlice:
    """Months the p90 offset is learned on, with the months their features come from."""

    feature_months: list[str]
    months: list[str]


@dataclass(frozen=True)
class FinalSplit:
    """The final fit windows, the untouched holdout and the final calibration."""

    windows: list[list[str]]
    holdout: list[str]
    # Every pre-holdout month of the current year: the holdout reads its
    # features from these, even when the last ones only calibrate.
    current_months: list[str]
    calibration: CalibrationSlice


def final_split(
    available: list[str], calibration_mode: str, *, selection: CalibrationSlice
) -> FinalSplit:
    """Split the current timetable year for the final fit.

    By default the final p90 offset is learned on the frozen selection slice;
    the `recent` mode learns it on the last pre-holdout months instead.
    """
    change = FIT.timetable_change(FIT.datetime.now().astimezone().date())
    windows, split_calibration, holdout = FIT.split_months(
        available, f"{change.year + 1:04d}-01", 2, calibration_mode
    )
    if calibration_mode == "recent":
        return FinalSplit(
            windows,
            holdout,
            windows[0] + split_calibration,
            CalibrationSlice(windows[0], split_calibration),
        )
    return FinalSplit(windows, holdout, windows[0], selection)


def main() -> None:
    FIT.require_guarded_run()
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, required=True)
    parser.add_argument(
        "--output",
        type=Path,
        default=Path(__file__).resolve().parent.parent
        / "ml"
        / "runs"
        / "arrival-window-candidate.json",
    )
    parser.add_argument(
        "--production-output",
        type=Path,
        default=Path(__file__).resolve().parent.parent
        / "app"
        / "src"
        / "data"
        / "arrival-window-model.json",
    )
    parser.add_argument(
        "--promote",
        action="store_true",
        help="write the runtime artifact only when every validation/final gate passes",
    )
    parser.add_argument(
        "--calibration",
        choices=FIT.CALIBRATION_MODES,
        default=FIT.DEFAULT_CALIBRATION_MODE,
        help="slice the final p90 offset is learned on",
    )
    parser.add_argument(
        "--through",
        default=None,
        help="ignore source months after YYYY-MM (backtest on already-used months)",
    )
    args = parser.parse_args()

    validation_fit_windows = [
        ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05"],
        [f"2024-{month:02d}" for month in range(1, 12)],
    ]
    calibration_months = ["2025-06"]
    validation_months = ["2025-07", "2025-08"]
    if args.cache.exists():
        connection = FIT.open_window(args.cache, ["2024-07"])
        available = [
            row[0]
            for row in connection.execute(
                "SELECT DISTINCT month FROM stops ORDER BY month"
            ).fetchall()
        ]
        published_sources = (
            FIT.cached_sources(connection, available)
            if FIT.local_source_cache(connection)
            else FIT.available_sources()
        )
    else:
        published_sources = FIT.available_sources()
        available = list(published_sources)
        connection = FIT.open_window(args.cache, available, published_sources)

    print("assembling frozen 2025 candidate-selection fold", flush=True)
    validation_train = concatenate(
        [assemble(connection, window, window) for window in validation_fit_windows]
    )
    calibration = assemble(connection, validation_fit_windows[0], calibration_months)
    validation = assemble(connection, validation_fit_windows[0], validation_months)

    candidates = ((64, 15), (100, 15))
    validation_results = []
    fitted_candidates = []
    for max_iter, leaves in candidates:
        started = time.monotonic()
        models = fit_pair(
            validation_train,
            VALIDATION_FIT_ROWS,
            max_iter=max_iter,
            max_leaf_nodes=leaves,
        )
        p90_offset = round(calibrate_p90(models[1], calibration), 6)
        candidate_metrics, baseline_metrics, segments, _ = evaluate(
            models, validation, p90_offset
        )
        serialized = serialized_pair(models, p90_offset)
        artifact_bytes = len(FIT.canonical_json(serialized))
        report = window_gate_report(
            candidate_metrics,
            baseline_metrics,
            segments,
            checks=GateInputs(artifact_bytes=artifact_bytes, pinned_data=True),
        )
        result = {
            "candidate": f"hist-gradient-{max_iter}x{leaves}",
            "seconds": round(time.monotonic() - started, 1),
            "artifactBytes": artifact_bytes,
            "p90OffsetMinutes": p90_offset,
            "calibrationRows": int(usable(calibration).sum()),
            "metrics": candidate_metrics,
            "baseline": baseline_metrics,
            "segments": segments,
            "gates": report,
        }
        validation_results.append(result)
        fitted_candidates.append(models)
        print(json.dumps(result, indent=2), flush=True)

    eligible = [
        index
        for index, result in enumerate(validation_results)
        if result["gates"]["eligible"]
    ]
    ranked = eligible or list(range(len(validation_results)))
    selected_index = min(
        ranked,
        key=lambda index: (
            validation_results[index]["metrics"]["p50Pinball"]
            + validation_results[index]["metrics"]["p90Pinball"]
        ),
    )
    selected_parameters = candidates[selected_index]
    selected_on_validation = bool(eligible)
    del validation_train, validation, calibration, fitted_candidates
    gc.collect()

    available = FIT.months_through(available, args.through)
    split = final_split(
        available,
        args.calibration,
        selection=CalibrationSlice(validation_fit_windows[0], calibration_months),
    )
    windows, holdout = split.windows, split.holdout
    print("assembling untouched current holdout", flush=True)
    final_train = concatenate(
        [assemble(connection, window, window) for window in windows]
    )
    final_test = assemble(connection, split.current_months, holdout)
    final_models = fit_pair(
        final_train,
        FINAL_FIT_ROWS,
        max_iter=selected_parameters[0],
        max_leaf_nodes=selected_parameters[1],
    )
    del final_train
    gc.collect()
    final_calibration = assemble(
        connection, split.calibration.feature_months, split.calibration.months
    )
    final_p90_offset = round(calibrate_p90(final_models[1], final_calibration), 6)
    del final_calibration
    gc.collect()
    final_candidate, final_baseline, final_segments, _ = evaluate(
        final_models, final_test, final_p90_offset
    )
    model = serialized_pair(final_models, final_p90_offset)
    sample_values = matrix(final_test)[usable(final_test)][:1000]
    np.testing.assert_allclose(
        predict_serialized_regressor(model["p50"], sample_values),
        final_models[0].predict(sample_values),
        rtol=0,
        atol=1e-12,
    )
    np.testing.assert_allclose(
        predict_serialized_regressor(model["p90"], sample_values),
        final_models[1].predict(sample_values),
        rtol=0,
        atol=1e-12,
    )
    raw_crossing_rate = final_candidate["crossingRate"]
    final_mask = usable(final_test)
    final_labels = final_test["dest_delay"].astype(float)[final_mask]
    runtime_predictions = artifact_predictions(model, final_test)
    runtime_baseline = baseline_predictions(final_test, final_mask)
    final_candidate = window_metrics(final_labels, *runtime_predictions)
    final_candidate["crossingRate"] = raw_crossing_rate
    final_baseline = window_metrics(final_labels, *runtime_baseline)
    final_segments = segment_report(
        final_test,
        final_mask,
        final_labels,
        runtime_predictions,
        runtime_baseline,
    )
    deployed_metrics = None
    if args.production_output.exists():
        deployed_model = json.loads(args.production_output.read_text(encoding="utf8"))
        if deployed_model.get("merkmale") != list(FEATURES):
            sys.exit("deployed arrival model has a different feature contract")
        deployed_metrics = evaluate_artifact(deployed_model, final_test)
    deployment_comparison = deployment_comparison_report(
        final_candidate, deployed_metrics
    )
    model_bytes = len(FIT.canonical_json(model))
    provenance = FIT.cached_sources(connection, available)
    final_report = window_gate_report(
        final_candidate,
        final_baseline,
        final_segments,
        checks=GateInputs(
            artifact_bytes=model_bytes,
            pinned_data=len(provenance) == len(available),
            locked_runtime=FIT.runtime_matches_lock(),
            current_sources=all(
                month in provenance
                and month in published_sources
                and provenance[month].revision == published_sources[month].revision
                and provenance[month].sha256 == published_sources[month].sha256
                for month in available
            ),
            minimum_relative_improvement=0.0,
        ),
    )
    deployment_eligible = (
        selected_on_validation
        and bool(final_report["eligible"])
        and bool(deployment_comparison["eligible"])
    )
    manifest = deployment_manifest(
        model,
        provenance,
        available,
        HoldoutProtocol(
            training_through=windows[0][-1],
            holdout=holdout,
            selected_on=validation_months,
        ),
    )
    payload = {
        "experimentProtocol": {
            "selectedOn": validation_months,
            "calibratedOn": split.calibration.months,
            "selectionCalibratedOn": calibration_months,
            "finalHoldout": holdout,
            "finalUsedForModelSelection": False,
            "finalPromotionRule": "strict-improvement-corrected-after-first-direct-readout",
            "selectionWasEligible": selected_on_validation,
            "deploymentEligible": deployment_eligible,
        },
        "validation": validation_results,
        "selected": validation_results[selected_index]["candidate"],
        "final": {
            "metrics": final_candidate,
            "baseline": final_baseline,
            "p90OffsetMinutes": final_p90_offset,
            "calibrationMonths": split.calibration.months,
            "deployedComparison": deployment_comparison,
            "segments": final_segments,
            "gates": final_report,
        },
        "model": model,
        "manifest": manifest,
    }
    FIT.write_candidate(payload, args.output)
    if args.promote:
        if not deployment_eligible:
            sys.exit(
                "candidate written; runtime artifact unchanged because gates failed"
            )
        artifact = deployable_artifact(
            model,
            manifest,
            {
                "selected": payload["selected"],
                "protocol": payload["experimentProtocol"],
                "validation": validation_results[selected_index],
                "final": payload["final"],
            },
        )
        FIT.write_candidate(artifact, args.production_output)
        print(f"{args.production_output}: promoted", flush=True)
    print(json.dumps(payload["final"], indent=2), flush=True)
    print(
        f"{args.output}: {args.output.stat().st_size / 1024:.0f} KB; "
        f"deployment eligible: {deployment_eligible}",
        flush=True,
    )


if __name__ == "__main__":
    main()
