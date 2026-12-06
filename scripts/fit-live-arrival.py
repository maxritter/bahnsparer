"""Fit a local uncertainty bound around DB's current arrival prognosis.

The model never replaces DB's prognosis.  It learns how final arrival delay
varied from comparable forecast states and provides a conservative p90 for the
live journey companion.  Alarm, passenger-rights and rescue logic continue to
read DB's own time.
"""

from __future__ import annotations

import argparse
import gc
import hashlib
import importlib.util
import json
import sys
import time
from pathlib import Path

import duckdb
import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

ROOT = Path(__file__).resolve().parent.parent


def load_module(name: str, path: Path) -> object:
    """Load a sibling script whose filename is not a Python identifier."""
    spec = importlib.util.spec_from_file_location(name, path)
    if not spec or not spec.loader:
        raise RuntimeError(f"could not load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


FIT = load_module("fit_verbindungs_score_live", ROOT / "scripts" / "fit-verbindungs-score.py")
ARRIVAL = load_module("experiment_arrival_window_live", ROOT / "scripts" / "experiment-arrival-window.py")

# The first full readout showed that DB's own continuously refreshed prognosis
# is already materially better at and after the planned arrival.  The local
# model adds value only before then, so the runtime contract is deliberately
# narrower instead of replacing a stronger live signal.  The artifact records
# this post-readout scope correction explicitly.
HORIZONS = (15, 30, 60, 120, 360)
FEATURES = (
    "forecastDelay",
    "minutesUntilScheduledArrival",
    "plannedElapsed",
    "destinationStopIndex",
    "arrivalHour",
    "isWeekend",
    "isRegional",
)
TRAIN_MAX = FIT.sample_cap(4_000_000)
CALIBRATION_MAX = FIT.sample_cap(1_000_000)
VALIDATION_MAX = FIT.sample_cap(1_000_000)
FINAL_MAX = FIT.sample_cap(2_000_000)
MAX_ARTIFACT_BYTES = 175_000
MIN_RELATIVE_MAE_GAIN = 0.01
MAX_SEGMENT_REGRESSION = 0.05
MIN_SEGMENT_ROWS = 2_000
MIN_DELAY_SECONDS = -30 * 60
MAX_DELAY_SECONDS = 12 * 60 * 60


def snapshot_freshness(horizon: int) -> int:
    """Maximum minutes between a requested cutoff and its sampled snapshot."""
    if horizon <= 60:
        return 30
    if horizon == 120:
        return 60
    return 120


def discover_files(source_root: Path) -> list[Path]:
    """Use available 2024/2025 daily files except mixed-timetable December."""
    files = []
    for year in (2024, 2025):
        files.extend(
            path
            for path in sorted((source_root / str(year)).glob(f"{year}-??-??.parquet"))
            if path.stem[5:7] != "12"
        )
    if not files:
        raise ValueError(f"no forecast-history Parquets found below {source_root}")
    return files


# Each horizon adds two forecast columns and one UNION branch. A horizon is
# an integer from HORIZONS, so it also names those columns (`f_15`, `u_15`);
# FIT.render_sql accepts only integers and fixed fragments for `$` slots.
FORECAST_FIELDS_SQL = (
    "arg_max(delay, update_timestamp) FILTER (WHERE update_timestamp <= time_schedule"
    " - INTERVAL '$horizon minutes' AND NOT is_cancelled) AS f_$horizon, "
    "arg_max(update_timestamp, update_timestamp) FILTER (WHERE update_timestamp <= time_schedule"
    " - INTERVAL '$horizon minutes' AND NOT is_cancelled) AS u_$horizon"
)
HORIZON_EXAMPLES_SQL = """SELECT service_date, service_month, trip_id, category, is_regional,
                    stop_sequence, elapsed, arrival_hour, weekend, actual,
                    $horizon::DOUBLE AS horizon, f_$horizon AS forecast
                FROM events
                WHERE actual IS NOT NULL AND f_$horizon IS NOT NULL
                    AND date_diff('minute', u_$horizon,
                        schedule - INTERVAL '$horizon minutes')
                        BETWEEN 0 AND $freshness"""
# Values are bound: the actual-delay bounds and the Parquet file list.
EXAMPLES_SQL = """
        WITH events AS (
            SELECT
                regexp_extract(filename, '[0-9]{4}-[0-9]{2}-[0-9]{2}')
                    AS service_date,
                regexp_extract(filename, '[0-9]{4}-[0-9]{2}') AS service_month,
                trip_id, stop_sequence,
                arg_max(category, update_timestamp) AS category,
                bool_or(is_regional) AS is_regional,
                max(time_schedule) AS schedule,
                max(hour(time_schedule)) AS arrival_hour,
                max((isodow(time_schedule) >= 6)::INT) AS weekend,
                max(coalesce(date_diff('minute', initial_scheduled_departure,
                    time_schedule), 0)) AS elapsed,
                max(delay) FILTER (
                    WHERE is_final AND NOT is_cancelled
                        AND update_timestamp >= time_schedule
                        AND delay BETWEEN ? AND ?
                ) AS actual,
                $forecast_fields
            FROM read_parquet(?, filename=true, union_by_name=true)
            WHERE is_arrival
                AND (
                    (category IN ('ICE','IC','EC') AND hash(trip_id, stop_sequence) % 5 = 0)
                    OR (is_regional AND hash(trip_id, stop_sequence) % 100 = 0)
                    OR (NOT is_regional AND category NOT IN ('ICE','IC','EC')
                        AND hash(trip_id, stop_sequence) % 50 = 0)
                )
            GROUP BY service_date, service_month, trip_id, stop_sequence
        ), examples AS (
            $examples
        )
        SELECT service_date, service_month,
            forecast / 60.0 AS forecast_delay,
            horizon,
            elapsed::DOUBLE AS planned_elapsed,
            stop_sequence::DOUBLE AS destination_stop_index,
            arrival_hour::DOUBLE AS arrival_hour,
            weekend::DOUBLE AS weekend,
            is_regional::INT::DOUBLE AS regional,
            actual / 60.0 AS actual_delay
        FROM examples
        ORDER BY service_date, trip_id, stop_sequence, horizon
    """


def examples_query() -> str:
    """The extraction query for every horizon in HORIZONS."""
    if any(not isinstance(horizon, int) or horizon <= 0 for horizon in HORIZONS):
        raise ValueError("HORIZONS must be positive whole minutes")
    fields = [FIT.render_sql(FORECAST_FIELDS_SQL, horizon=horizon) for horizon in HORIZONS]
    unions = [
        FIT.render_sql(
            HORIZON_EXAMPLES_SQL, horizon=horizon, freshness=snapshot_freshness(horizon)
        )
        for horizon in HORIZONS
    ]
    return FIT.render_sql(
        EXAMPLES_SQL,
        forecast_fields=FIT.join_sql(", ", fields),
        examples=FIT.join_sql(" UNION ALL ", unions),
    )


def query_examples(files: list[Path]) -> dict[str, np.ndarray]:
    """Extract deterministic, stratified forecast states at fixed horizons."""
    paths = [str(path) for path in files]
    connection = duckdb.connect()
    connection.execute("SET threads=8")
    FIT.configure_duckdb(connection)
    try:
        return connection.execute(
            examples_query(), [MIN_DELAY_SECONDS, MAX_DELAY_SECONDS, paths]
        ).fetchnumpy()
    finally:
        connection.close()


def excluded_days(manifest_path: Path) -> set[str]:
    """Read importer completeness decisions; missing manifest fails closed."""
    if not manifest_path.exists():
        raise ValueError(f"import manifest does not exist: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf8"))
    result = set()
    for year in manifest["years"]:
        result.update(year["missingDays"])
        result.update(year["excludedDays"])
    return result


def matrix(rows: dict[str, np.ndarray]) -> np.ndarray:
    """Runtime feature order shared with the TypeScript evaluator."""
    return np.column_stack(
        [
            rows["forecast_delay"].astype(float),
            rows["horizon"].astype(float),
            rows["planned_elapsed"].astype(float),
            rows["destination_stop_index"].astype(float),
            rows["arrival_hour"].astype(float),
            rows["weekend"].astype(float),
            rows["regional"].astype(float),
        ]
    )


def deterministic_sample(indexes: np.ndarray, maximum: int) -> np.ndarray:
    """Bound fits without changing the selected rows between runs."""
    if len(indexes) <= maximum:
        return indexes
    generator = np.random.default_rng(17)
    return np.sort(generator.choice(indexes, maximum, replace=False))


def split_indexes(
    rows: dict[str, np.ndarray], excluded: set[str]
) -> dict[str, np.ndarray]:
    """Freeze training, calibration, selection and final time slices."""
    days = np.array([str(value) for value in rows["service_date"]])
    months = np.array([str(value) for value in rows["service_month"]])
    valid = ~np.isin(days, list(excluded))
    return {
        "train": deterministic_sample(
            np.flatnonzero(valid & (months <= "2025-05")), TRAIN_MAX
        ),
        "train2025": deterministic_sample(
            np.flatnonzero(valid & (months >= "2025-01") & (months <= "2025-05")),
            TRAIN_MAX,
        ),
        "calibration": deterministic_sample(
            np.flatnonzero(valid & (months == "2025-06")), CALIBRATION_MAX
        ),
        "validation": deterministic_sample(
            np.flatnonzero(valid & (months >= "2025-07") & (months <= "2025-08")),
            VALIDATION_MAX,
        ),
        "final": deterministic_sample(
            np.flatnonzero(valid & (months >= "2025-09") & (months <= "2025-11")),
            FINAL_MAX,
        ),
    }


def fit_pair(
    values: np.ndarray, labels: np.ndarray, max_iter: int, max_leaf_nodes: int
) -> tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor]:
    """Fit median and p90 models with the existing compact tree family."""
    models = []
    for quantile in (0.5, 0.9):
        model = HistGradientBoostingRegressor(
            loss="quantile",
            quantile=quantile,
            max_iter=max_iter,
            max_leaf_nodes=max_leaf_nodes,
            learning_rate=0.1,
            l2_regularization=1,
            random_state=17,
        )
        model.fit(values, labels)
        models.append(model)
    return models[0], models[1]


def conformal_offset(
    model: HistGradientBoostingRegressor,
    values: np.ndarray,
    labels: np.ndarray,
) -> float:
    """One-sided finite-sample p90 correction learned only on June."""
    predictions = model.predict(values)
    return float(ARRIVAL.conformal_offset(labels, predictions, coverage=0.9))


def calibrated_db_offset(
    forecast: np.ndarray, labels: np.ndarray, quantile: float
) -> float:
    """Fair constant correction baseline learned on the calibration month."""
    return float(np.quantile(labels - forecast, quantile, method="higher"))


def metrics(
    labels: np.ndarray, p50: np.ndarray, p90: np.ndarray
) -> dict[str, float]:
    """Proper quantile scores and the arrival metrics a traveller feels."""
    return {
        "p50Mae": float(np.mean(np.abs(labels - p50))),
        "p50Pinball": float(np.mean(np.maximum(0.5 * (labels - p50), -0.5 * (labels - p50)))),
        "p90Pinball": float(np.mean(np.maximum(0.9 * (labels - p90), -0.1 * (labels - p90)))),
        "p90Coverage": float(np.mean(labels <= p90)),
        "meanError": float(np.mean(p50 - labels)),
    }


def predictions(
    models: tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor],
    values: np.ndarray,
    offset: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Apply the same p90 ordering contract as the app runtime."""
    p50 = models[0].predict(values)
    p90 = models[1].predict(values) + offset
    return p50, np.maximum(p50, p90)


def segment_report(
    rows: dict[str, np.ndarray], indexes: np.ndarray, labels: np.ndarray,
    candidate: tuple[np.ndarray, np.ndarray], baseline: tuple[np.ndarray, np.ndarray]
) -> list[dict[str, object]]:
    """Catch gains bought by sacrificing one useful horizon or train class."""
    report = []
    definitions = []
    horizons = rows["horizon"][indexes].astype(int)
    regional = rows["regional"][indexes].astype(int)
    for horizon in HORIZONS:
        definitions.append((f"horizon-{horizon}", horizons == horizon))
    definitions.extend((("regional", regional == 1), ("long-distance", regional == 0)))
    for name, mask in definitions:
        count = int(mask.sum())
        if count < MIN_SEGMENT_ROWS:
            continue
        candidate_mae = float(np.mean(np.abs(labels[mask] - candidate[0][mask])))
        baseline_mae = float(np.mean(np.abs(labels[mask] - baseline[0][mask])))
        regression = candidate_mae / baseline_mae - 1 if baseline_mae else 0.0
        report.append(
            {
                "segment": name,
                "n": count,
                "candidateMae": candidate_mae,
                "baselineMae": baseline_mae,
                "relativeChange": regression,
            }
        )
    return report


def gate_report(
    candidate: dict[str, float], baseline: dict[str, float],
    segments: list[dict[str, object]], artifact_bytes: int
) -> dict[str, object]:
    """Promotion gates fixed before the September-November readout."""
    gates = [
        {
            "name": "p50-mae",
            "passed": candidate["p50Mae"] <= baseline["p50Mae"] * (1 - MIN_RELATIVE_MAE_GAIN),
            "detail": f"{candidate['p50Mae']:.4f} vs {baseline['p50Mae']:.4f}",
        },
        {
            "name": "p90-coverage",
            "passed": 0.89 <= candidate["p90Coverage"] <= 0.91,
            "detail": f"{100 * candidate['p90Coverage']:.2f}%",
        },
        {
            "name": "segments",
            "passed": all(float(segment["relativeChange"]) <= MAX_SEGMENT_REGRESSION for segment in segments),
            "detail": f"worst {100 * max((float(segment['relativeChange']) for segment in segments), default=0):.2f}%",
        },
        {
            "name": "artifact-size",
            "passed": artifact_bytes <= MAX_ARTIFACT_BYTES,
            "detail": f"{artifact_bytes} <= {MAX_ARTIFACT_BYTES} bytes",
        },
    ]
    return {"eligible": all(bool(gate["passed"]) for gate in gates), "gates": gates}


def serialized_model(
    models: tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor],
    offset: float,
) -> dict[str, object]:
    """Small runtime payload understood by score.ts."""
    return {
        "schemaVersion": 1,
        "target": "arrival-delay-minutes-from-live-db-forecast",
        "merkmale": list(FEATURES),
        "horizons": list(HORIZONS),
        "p50": ARRIVAL.serialize_regressor(models[0]),
        "p90": ARRIVAL.serialize_regressor(models[1]),
        "p90OffsetMinutes": round(offset, 6),
        "runtimeContract": {
            "p90AtLeastP50": True,
            "dbForecastRemainsPrimary": True,
        },
    }


def evaluate_candidate(
    rows: dict[str, np.ndarray], indexes: dict[str, np.ndarray],
    parameters: tuple[int, int], train_key: str
) -> tuple[dict[str, object], tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor], float]:
    """Fit one candidate and evaluate it on July-August."""
    values = matrix(rows)
    labels = rows["actual_delay"].astype(float)
    models = fit_pair(
        values[indexes[train_key]], labels[indexes[train_key]], *parameters
    )
    calibration = indexes["calibration"]
    offset = conformal_offset(models[1], values[calibration], labels[calibration])
    validation = indexes["validation"]
    candidate_predictions = predictions(models, values[validation], offset)
    raw = values[validation, 0]
    calibration_forecast = values[calibration, 0]
    median_offset = calibrated_db_offset(calibration_forecast, labels[calibration], 0.5)
    p90_offset = calibrated_db_offset(calibration_forecast, labels[calibration], 0.9)
    baseline_predictions = (raw + median_offset, raw + p90_offset)
    candidate_metrics = metrics(labels[validation], *candidate_predictions)
    baseline_metrics = metrics(labels[validation], *baseline_predictions)
    segments = segment_report(
        rows, validation, labels[validation], candidate_predictions, baseline_predictions
    )
    model = serialized_model(models, offset)
    gates = gate_report(
        candidate_metrics, baseline_metrics, segments,
        len(FIT.canonical_json(model)),
    )
    return (
        {
            "configuration": f"hist-gradient-{parameters[0]}x{parameters[1]}",
            "trainingPopulation": train_key,
            "metrics": candidate_metrics,
            "baseline": baseline_metrics,
            "segments": segments,
            "gates": gates,
            "p90OffsetMinutes": offset,
        },
        models,
        offset,
    )


def require_nonempty_splits(indexes: dict[str, np.ndarray]) -> None:
    for name, values in indexes.items():
        if len(values) == 0:
            sys.exit(f"no rows in {name} split")


ModelPair = tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor]


def compare_2025_only_ablation(
    rows: dict[str, np.ndarray],
    indexes: dict[str, np.ndarray],
    selected: dict,
    models: ModelPair,
    offset: float,
) -> tuple[dict, bool, dict, ModelPair, float]:
    """Refit the selected configuration on 2025 only and keep the better median."""
    ablation, ablation_models, ablation_offset = evaluate_candidate(
        rows,
        indexes,
        tuple(
            int(value)
            for value in selected["configuration"].split("-")[-1].split("x")
        ),
        "train2025",
    )
    use_full_training = float(selected["metrics"]["p50Mae"]) <= float(
        ablation["metrics"]["p50Mae"]
    )
    if use_full_training:
        return ablation, True, selected, models, offset
    return ablation, False, ablation, ablation_models, ablation_offset


def main() -> None:
    FIT.require_guarded_run()
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--source-root", type=Path,
        default=ROOT / "ml" / "data" / "bahn-vorhersage"
    )
    parser.add_argument(
        "--import-manifest", type=Path,
        default=ROOT / "ml" / "runs" / "bahn-vorhersage-import.json"
    )
    parser.add_argument(
        "--candidate-output", type=Path,
        default=ROOT / "ml" / "runs" / "live-arrival-candidate.json"
    )
    parser.add_argument(
        "--production-output", type=Path,
        default=ROOT / "app" / "src" / "data" / "live-arrival-model.json"
    )
    parser.add_argument("--promote", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    args = parser.parse_args()
    if args.promote and args.dry_run:
        parser.error("--promote and --dry-run are mutually exclusive")

    started = time.monotonic()
    files = discover_files(args.source_root)
    rows = query_examples(files)
    excluded = excluded_days(args.import_manifest)
    indexes = split_indexes(rows, excluded)
    require_nonempty_splits(indexes)
    print(
        "examples " + " ".join(f"{name}={len(values):,}" for name, values in indexes.items()),
        flush=True,
    )

    candidates = []
    fitted = []
    for parameters in ((64, 15), (100, 15)):
        result, models, offset = evaluate_candidate(rows, indexes, parameters, "train")
        candidates.append(result)
        fitted.append((models, offset))
        print(json.dumps(result, indent=2), flush=True)

    selected_index = min(
        range(len(candidates)),
        key=lambda index: (
            not bool(candidates[index]["gates"]["eligible"]),
            float(candidates[index]["metrics"]["p50Mae"]),
            float(candidates[index]["metrics"]["p90Pinball"]),
        ),
    )
    selected = candidates[selected_index]
    models, offset = fitted[selected_index]

    available_years = sorted({int(path.stem[:4]) for path in files})
    if 2024 in available_years:
        ablation, use_full_training, selected, models, offset = compare_2025_only_ablation(
            rows, indexes, selected, models, offset
        )
    else:
        ablation = {
            "status": "not-run",
            "reason": "no retained 2024 forecast-history source",
        }
        use_full_training = False

    values = matrix(rows)
    labels = rows["actual_delay"].astype(float)
    final = indexes["final"]
    final_candidate_predictions = predictions(models, values[final], offset)
    calibration = indexes["calibration"]
    median_offset = calibrated_db_offset(values[calibration, 0], labels[calibration], 0.5)
    baseline_p90_offset = calibrated_db_offset(values[calibration, 0], labels[calibration], 0.9)
    final_baseline_predictions = (
        values[final, 0] + median_offset,
        values[final, 0] + baseline_p90_offset,
    )
    final_metrics = metrics(labels[final], *final_candidate_predictions)
    final_baseline = metrics(labels[final], *final_baseline_predictions)
    final_segments = segment_report(
        rows, final, labels[final], final_candidate_predictions, final_baseline_predictions
    )
    model = serialized_model(models, offset)
    sample = values[final[:1000]]
    np.testing.assert_allclose(
        ARRIVAL.predict_serialized_regressor(model["p50"], sample),
        models[0].predict(sample),
        rtol=0,
        atol=1e-12,
    )
    np.testing.assert_allclose(
        ARRIVAL.predict_serialized_regressor(model["p90"], sample),
        models[1].predict(sample),
        rtol=0,
        atol=1e-12,
    )
    final_gates = gate_report(
        final_metrics, final_baseline, final_segments, len(FIT.canonical_json(model))
    )
    model_bytes = FIT.canonical_json(model)
    import_manifest = json.loads(args.import_manifest.read_text(encoding="utf8"))
    source_years = available_years if use_full_training else [2025]
    used_sources = [
        source
        for source in import_manifest["sources"]
        if int(str(source["month"])[:4]) in source_years
        and str(source["month"])[5:7] != "12"
    ]
    used_manifest = {
        "schemaVersion": import_manifest["schemaVersion"],
        "sourceYears": source_years,
        "sources": used_sources,
    }
    source_manifest_bytes = FIT.canonical_json(used_manifest)
    manifest_hash = hashlib.sha256(source_manifest_bytes).hexdigest()
    used_files = [
        path for path in files if int(path.stem[:4]) in source_years
    ]
    payload = {
        **model,
        "evaluation": {
            "protocol": {
                "training": "2024-01..11 plus 2025-01..05" if use_full_training else "2025-01..05",
                "calibration": ["2025-06"],
                "selection": ["2025-07", "2025-08"],
                "final": ["2025-09", "2025-10", "2025-11"],
                "finalUsedForSelection": False,
                "scopeCorrectionAfterFirstFinalReadout": {
                    "removedHorizons": [-60, -30, 0],
                    "reason": "DB prognosis was more accurate at and after planned arrival",
                    "modelFamilyChanged": False,
                },
                "rows": {name: len(values) for name, values in indexes.items()},
            },
            "candidates": candidates,
            "ablation2025Only": ablation,
            "selected": selected["configuration"],
            "final": {
                "metrics": final_metrics,
                "baseline": final_baseline,
                "segments": final_segments,
                "gates": final_gates,
            },
        },
        "manifest": {
            "source": "bahn-vorhersage/parsed-train-delays",
            "sourceYears": source_years,
            "sourceFiles": len(used_files),
            "importManifestSha256": manifest_hash,
            "trainingCodeSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "resourcePolicy": FIT.resource_manifest(),
            "dependencyLockSha256": hashlib.sha256(
                (ROOT / "scripts" / "score-model-requirements.lock").read_bytes()
            ).hexdigest(),
            "modelSha256": hashlib.sha256(model_bytes).hexdigest(),
            "modelBytes": len(model_bytes),
        },
    }
    print(json.dumps(payload["evaluation"]["final"], indent=2), flush=True)
    print(f"elapsedSeconds={time.monotonic() - started:.1f}", flush=True)
    if not args.dry_run:
        args.candidate_output.parent.mkdir(parents=True, exist_ok=True)
        args.candidate_output.write_bytes(FIT.canonical_json(payload) + b"\n")
        args.candidate_output.with_name("live-arrival-source-manifest.json").write_bytes(
            source_manifest_bytes + b"\n"
        )
    if args.promote:
        if not bool(final_gates["eligible"]):
            sys.exit("live arrival candidate failed promotion gates")
        args.production_output.write_bytes(FIT.canonical_json(payload) + b"\n")
        print(f"promoted {args.production_output}", flush=True)
    gc.collect()


if __name__ == "__main__":
    main()
