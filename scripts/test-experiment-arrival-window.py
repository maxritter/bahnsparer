import contextlib
import importlib.util
import io
import json
import math
import os
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

import duckdb
import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

SCRIPT = Path(__file__).with_name("experiment-arrival-window.py")
SPEC = importlib.util.spec_from_file_location("experiment_arrival_window", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)
MONTHS = (
    [f"2024-{month:02d}" for month in range(7, 13)]
    + [f"2025-{month:02d}" for month in range(1, 13)]
    + [f"2026-{month:02d}" for month in range(1, 12)]
)
SELECTION = MODULE.CalibrationSlice(
    ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05"], ["2025-06"]
)


class FixedNow:
    """A clock in the 2026 timetable year (after the December 2025 change)."""

    @staticmethod
    def now() -> datetime:
        return datetime(2026, 11, 20, tzinfo=timezone.utc)


class ArrivalWindowExperimentTest(unittest.TestCase):
    def test_serialized_quantile_tree_reproduces_sklearn(self) -> None:
        matrix = np.arange(400, dtype=float).reshape(-1, 1)
        labels = np.sqrt(matrix[:, 0])
        model = HistGradientBoostingRegressor(
            loss="quantile",
            quantile=0.5,
            learning_rate=MODULE.QUANTILE_LEARNING_RATE,
            max_iter=20,
            random_state=17,
        ).fit(matrix, labels)
        serialized = MODULE.serialize_regressor(model)

        np.testing.assert_allclose(
            MODULE.predict_serialized_regressor(serialized, matrix),
            model.predict(matrix),
            rtol=0,
            atol=1e-12,
        )

    def test_artifact_prediction_applies_p90_offset_and_order_contract(self) -> None:
        rows = {
            "arrival_cancelled": np.array([False]),
            "dest_ar_punct": np.array([80.0]),
            "dest_ar_p90": np.array([10.0]),
            "dest_canc": np.array([1.0]),
            "dest_hour": np.array([12.0]),
            "dest_weekend": np.array([0.0]),
            "dest_ar_median": np.array([2.0]),
            "planned_duration": np.array([60.0]),
        }
        model = {
            "p50": {"basis": 5.0, "baeume": []},
            "p90": {"basis": 1.0, "baeume": []},
            "p90OffsetMinutes": 2.0,
        }

        p50, p90 = MODULE.artifact_predictions(model, rows)

        self.assertEqual(p50.tolist(), [5.0])
        self.assertEqual(p90.tolist(), [5.0])
        model["p90OffsetMinutes"] = 8.0
        _, p90 = MODULE.artifact_predictions(model, rows)
        self.assertEqual(p90.tolist(), [9.0])

    def test_metrics_measure_both_quantiles_coverage_and_crossing(self) -> None:
        labels = np.array([0.0, 2.0, 4.0, 8.0])
        metrics = MODULE.window_metrics(
            labels,
            np.array([0.0, 2.0, 4.0, 6.0]),
            np.array([2.0, 4.0, 8.0, 10.0]),
        )

        self.assertEqual(metrics["medianMae"], 0.5)
        self.assertEqual(metrics["p90Coverage"], 1.0)
        self.assertEqual(metrics["crossingRate"], 0.0)

    def test_conformal_offset_reaches_ninety_percent_without_target_leakage(
        self,
    ) -> None:
        calibration_labels = np.arange(1.0, 101.0)
        calibration_predictions = np.zeros(100)

        offset = MODULE.conformal_offset(
            calibration_labels, calibration_predictions, coverage=0.9
        )

        self.assertEqual(offset, 91.0)
        self.assertGreaterEqual(
            np.mean(calibration_labels <= calibration_predictions + offset), 0.9
        )

    def test_gates_require_improvement_coverage_order_and_segments(self) -> None:
        baseline = {
            "p50Pinball": 2.0,
            "p90Pinball": 1.0,
            "medianMae": 4.0,
            "p90Coverage": 0.85,
            "crossingRate": 0.0,
        }
        candidate = {
            "p50Pinball": 1.999,
            "p90Pinball": 0.999,
            "medianMae": 3.998,
            "p90Coverage": 0.909,
            "crossingRate": 0.0,
        }
        segments = [{"name": "day", "candidateWorstRatio": 1.02, "n": 5000}]

        accepted = MODULE.window_gate_report(
            candidate,
            baseline,
            segments,
            checks=MODULE.GateInputs(minimum_relative_improvement=0.0),
        )
        self.assertTrue(accepted["eligible"])

        candidate["crossingRate"] = 0.01
        candidate["p90Coverage"] = 0.80
        rejected = MODULE.window_gate_report(candidate, baseline, segments)
        self.assertFalse(rejected["eligible"])
        failed = {gate["name"] for gate in rejected["gates"] if not gate["passed"]}
        self.assertIn("quantile-order", failed)
        self.assertIn("p90-coverage", failed)

    def test_deployment_comparison_rejects_regression_on_same_holdout(self) -> None:
        deployed = {
            "p50Pinball": 2.0,
            "p90Pinball": 1.0,
            "medianMae": 4.0,
            "p90Coverage": 0.89,
            "crossingRate": 0.0,
        }
        improved = {
            "p50Pinball": 1.9,
            "p90Pinball": 0.9,
            "medianMae": 3.8,
            "p90Coverage": 0.90,
            "crossingRate": 0.0,
        }
        self.assertTrue(
            MODULE.deployment_comparison_report(improved, deployed)["eligible"]
        )

        regressed = {**improved, "p90Pinball": 1.01}
        report = MODULE.deployment_comparison_report(regressed, deployed)
        self.assertFalse(report["eligible"])
        self.assertIn(
            "deployed-p90-pinball",
            {gate["name"] for gate in report["gates"] if not gate["passed"]},
        )

    def test_deployable_artifact_has_runtime_shape_and_full_manifest(self) -> None:
        model = {
            "schemaVersion": 1,
            "target": "arrival-delay-minutes-given-not-cancelled",
            "merkmale": ["arrivalMedian"],
            "p50": {"basis": 1.0, "baeume": []},
            "p90": {"basis": 9.0, "baeume": []},
            "runtimeContract": {"p90AtLeastP50": True},
        }
        source = MODULE.FIT.SourceFile(
            month="2026-05",
            revision="revision",
            sha256="f" * 64,
            size=100,
            download_sha256="f" * 64,
            row_count=10,
            row_hash="123",
        )
        manifest = MODULE.deployment_manifest(
            model,
            {"2026-05": source},
            ["2026-05"],
            MODULE.HoldoutProtocol(
                training_through="2026-05",
                holdout=["2026-06", "2026-07"],
                selected_on=["2025-07", "2025-08"],
            ),
        )
        artifact = MODULE.deployable_artifact(model, manifest, {"p50Pinball": 1.0})

        self.assertEqual(artifact["p50"]["basis"], 1.0)
        self.assertEqual(artifact["manifest"]["data"]["files"][0]["rows"], 10)
        self.assertEqual(
            artifact["manifest"]["modelSha256"],
            MODULE.FIT.sha256_bytes(MODULE.FIT.canonical_json(model)),
        )

        with tempfile.TemporaryDirectory() as directory:
            output = Path(directory) / "arrival-window-model.json"
            MODULE.FIT.write_candidate(artifact, output)
            self.assertTrue(output.exists())

    def test_default_final_split_keeps_the_frozen_selection_calibration(self) -> None:
        with patch.object(MODULE.FIT, "datetime", FixedNow):
            split = MODULE.final_split(
                MONTHS, MODULE.FIT.DEFAULT_CALIBRATION_MODE, selection=SELECTION
            )
        windows, _calibration, holdout = MODULE.FIT.split_months(MONTHS, "2026-01", 2)

        self.assertEqual(MODULE.FIT.DEFAULT_CALIBRATION_MODE, "previous-summer")
        self.assertEqual(split.windows, windows)
        self.assertEqual(split.holdout, holdout)
        self.assertEqual(split.current_months, windows[0])
        self.assertIs(split.calibration, SELECTION)

    def test_recent_final_split_calibrates_on_the_last_pre_holdout_months(self) -> None:
        through = MODULE.FIT.months_through(MONTHS, "2026-09")
        with patch.object(MODULE.FIT, "datetime", FixedNow):
            split = MODULE.final_split(through, "recent", selection=SELECTION)

        self.assertEqual(split.holdout, ["2026-08", "2026-09"])
        self.assertEqual(split.windows[0], [f"2026-{month:02d}" for month in range(1, 6)])
        self.assertEqual(split.current_months, [f"2026-{month:02d}" for month in range(1, 8)])
        self.assertEqual(split.calibration.months, ["2026-06", "2026-07"])
        self.assertEqual(split.calibration.feature_months, split.windows[0])

    def test_final_split_rejects_unknown_mode_and_too_few_months(self) -> None:
        with patch.object(MODULE.FIT, "datetime", FixedNow):
            with self.assertRaisesRegex(ValueError, "unknown calibration mode"):
                MODULE.final_split(MONTHS, "bogus", selection=SELECTION)
            with self.assertRaisesRegex(ValueError, "not enough"):
                MODULE.final_split(["2026-01", "2026-02"], "recent", selection=SELECTION)


class Fixed:
    """A stand-in regressor that predicts one constant."""

    def __init__(self, value: float) -> None:
        self.value = value

    def predict(self, values: np.ndarray) -> np.ndarray:
        return np.full(len(values), float(self.value))


def synthetic_rows(count: int, seed: int, cancelled: int = 0) -> dict[str, np.ndarray]:
    """Arrival rows where the morning is punctual and the afternoon is late."""
    rng = np.random.default_rng(seed)
    hour = rng.integers(0, 24, count).astype(float)
    delay = np.where(hour < 12, 1.0, 9.0) + rng.normal(0, 1, count)
    arrival_cancelled = np.zeros(count, dtype=bool)
    arrival_cancelled[:cancelled] = True
    delay[:cancelled] = 1000.0
    return {
        "arrival_cancelled": arrival_cancelled,
        "dest_ar_punct": rng.uniform(70, 95, count),
        "dest_ar_p90": rng.uniform(3, 12, count),
        "dest_canc": rng.uniform(0, 0.05, count),
        "dest_hour": hour,
        "dest_weekend": rng.integers(0, 2, count).astype(float),
        "dest_ar_median": np.full(count, 2.0),
        "planned_duration": rng.uniform(30, 300, count),
        "dest_delay": delay,
    }


class WindowFeatureTest(unittest.TestCase):
    def test_matrix_puts_table_median_and_duration_after_the_arrival_features(self) -> None:
        rows = synthetic_rows(6, 1)
        values = MODULE.matrix(rows)

        self.assertEqual(values.shape, (6, len(MODULE.FEATURES)))
        self.assertEqual(MODULE.FEATURES[-2:], ("arrivalMedian", "plannedDuration"))
        np.testing.assert_array_equal(values[:, 0], rows["dest_ar_punct"])
        np.testing.assert_array_equal(values[:, 3], rows["dest_hour"])
        np.testing.assert_array_equal(values[:, 5], rows["dest_ar_median"])
        np.testing.assert_array_equal(values[:, 6], rows["planned_duration"])

    def test_cancelled_arrivals_are_never_usable(self) -> None:
        rows = synthetic_rows(5, 2, cancelled=2)
        self.assertEqual(MODULE.usable(rows).tolist(), [False, False, True, True, True])

    def test_deterministic_sample_keeps_small_sets_and_repeats_large_ones(self) -> None:
        small = np.array([True, False, True, True])
        self.assertEqual(MODULE.deterministic_sample(small, 3).tolist(), [0, 2, 3])

        large = np.ones(1000, dtype=bool)
        first = MODULE.deterministic_sample(large, 10)
        self.assertEqual(len(first), 10)
        self.assertEqual(len(set(first.tolist())), 10)
        self.assertEqual(first.tolist(), sorted(first.tolist()))
        self.assertEqual(first.tolist(), MODULE.deterministic_sample(large, 10).tolist())

    def test_baseline_predictions_are_the_destination_table_for_the_mask(self) -> None:
        rows = synthetic_rows(4, 3)
        mask = np.array([True, False, True, False])
        median, p90 = MODULE.baseline_predictions(rows, mask)
        np.testing.assert_array_equal(median, np.full(2, 2.0))
        np.testing.assert_array_equal(p90, rows["dest_ar_p90"][[0, 2]])

    def test_concatenate_joins_every_column_of_the_blocks(self) -> None:
        joined = MODULE.concatenate([synthetic_rows(3, 1), synthetic_rows(2, 2)])
        self.assertEqual(set(joined), set(synthetic_rows(1, 1)))
        self.assertTrue(all(len(column) == 5 for column in joined.values()))


class WindowSerializationTest(unittest.TestCase):
    def test_scalar_only_regressors_are_serialized(self) -> None:
        multi_output = SimpleNamespace(_predictors=[[object(), object()]])
        with self.assertRaisesRegex(ValueError, "scalar"):
            MODULE.serialize_regressor(multi_output)

    def test_predict_serialized_regressor_walks_thresholds_inclusively(self) -> None:
        serialized = {
            "basis": 1.0,
            "baeume": [[0, 5.0, 2.0, [1, 3.0, -1.0, 4.0]]],
        }
        values = np.array(
            [
                [5.0, 100.0],  # feature 0 equals the threshold: left leaf
                [5.1, 3.0],  # right branch, feature 1 equals its threshold: left
                [9.0, 3.5],  # right branch, right leaf
            ]
        )
        np.testing.assert_allclose(
            MODULE.predict_serialized_regressor(serialized, values), [3.0, 0.0, 5.0]
        )
        self.assertEqual(
            MODULE.predict_serialized_regressor({"basis": 2.5, "baeume": []}, values).tolist(),
            [2.5, 2.5, 2.5],
        )

    def test_include_missing_preserves_v1_four_tuples_by_default_and_matches_sklearn_with_nans(
        self,
    ) -> None:
        rng = np.random.default_rng(17)
        values = rng.normal(size=(400, 3))
        values[:140, 1] = np.nan
        labels = np.where(np.isnan(values[:, 1]), 12.0, values[:, 1] * 2.0) + values[:, 0]
        model = MODULE.HistGradientBoostingRegressor(
            loss="quantile",
            quantile=0.5,
            max_iter=12,
            max_leaf_nodes=7,
            random_state=17,
        ).fit(values, labels)

        def node_lengths(node: object) -> set[int]:
            if not isinstance(node, list):
                return set()
            return {len(node)} | node_lengths(node[2]) | node_lengths(node[3])

        default_serialized = MODULE.serialize_regressor(model)
        default_lengths = set().union(*(node_lengths(tree) for tree in default_serialized["baeume"]))
        self.assertEqual(default_lengths, {4})

        missing_serialized = MODULE.serialize_regressor(model, include_missing=True)
        missing_lengths = set().union(*(node_lengths(tree) for tree in missing_serialized["baeume"]))
        self.assertTrue(missing_lengths <= {4, 5})
        self.assertIn(5, missing_lengths)

        # Direct 5-tuple / 4-tuple NaN routing check.
        manual = {
            "basis": 0.0,
            "baeume": [
                [0, 1.0, 10.0, 20.0, 1],  # NaN goes left -> 10.0
                [0, 1.0, 1.0, 2.0],       # NaN goes right -> 2.0
            ],
        }
        np.testing.assert_allclose(
            MODULE.predict_serialized_regressor(manual, np.array([[np.nan], [0.5], [2.0]])),
            [12.0, 11.0, 22.0],
        )
        np.testing.assert_allclose(
            MODULE.predict_serialized_regressor(missing_serialized, values),
            model.predict(values),
            rtol=0,
            atol=1e-12,
        )
        json.dumps(missing_serialized, allow_nan=False)

    def test_infinite_missing_only_split_thresholds_serialize_as_strict_rfc8259_json(
        self,
    ) -> None:
        # Constant finite feature + informative NaN forces sklearn to emit +inf thresholds.
        values = np.zeros((300, 2), dtype=float)
        values[:150, 0] = np.nan
        values[:, 1] = np.linspace(0.0, 1.0, 300)
        labels = np.where(np.isnan(values[:, 0]), 25.0, 1.0)
        model = MODULE.HistGradientBoostingRegressor(
            loss="quantile",
            quantile=0.5,
            max_iter=10,
            max_leaf_nodes=7,
            random_state=17,
        ).fit(values, labels)

        has_inf_threshold = any(
            not bool(node["is_leaf"]) and math.isinf(float(node["num_threshold"]))
            for iteration in model._predictors
            for node in iteration[0].nodes
        )
        self.assertTrue(has_inf_threshold)

        serialized = MODULE.serialize_regressor(model, include_missing=True)
        # Strict RFC 8259 JSON: no Infinity / -Infinity / NaN tokens allowed.
        encoded = json.dumps(serialized, allow_nan=False)
        decoded = json.loads(encoded)
        np.testing.assert_allclose(
            MODULE.predict_serialized_regressor(decoded, values),
            model.predict(values),
            rtol=0,
            atol=1e-12,
        )

    def test_fitted_pair_round_trips_through_the_runtime_format(self) -> None:
        rows = synthetic_rows(300, 4)
        models = MODULE.fit_pair(rows, 10_000, max_iter=15, max_leaf_nodes=7)
        payload = MODULE.serialized_pair(models, 1.23456789)
        values = MODULE.matrix(rows)

        self.assertEqual(payload["schemaVersion"], 2)
        self.assertEqual(payload["merkmale"], list(MODULE.FEATURES))
        self.assertEqual(payload["p90OffsetMinutes"], 1.234568)
        self.assertEqual(payload["runtimeContract"], {"p90AtLeastP50": True})
        for key, model in (("p50", models[0]), ("p90", models[1])):
            np.testing.assert_allclose(
                MODULE.predict_serialized_regressor(payload[key], values),
                model.predict(values),
                rtol=0,
                atol=1e-12,
            )
        # The artifact's own prediction path orders p90 after p50 and adds the offset.
        p50, p90 = MODULE.artifact_predictions(payload, rows)
        self.assertTrue(np.all(p90 >= p50))
        np.testing.assert_allclose(
            p90,
            np.maximum(
                models[0].predict(values), models[1].predict(values) + 1.234568
            ),
        )


class WindowFitTest(unittest.TestCase):
    def test_fit_pair_trains_median_and_p90_on_usable_rows_only(self) -> None:
        rows = synthetic_rows(400, 5, cancelled=40)
        p50, p90 = MODULE.fit_pair(rows, 10_000, max_iter=20, max_leaf_nodes=7)

        self.assertEqual((p50.quantile, p90.quantile), (0.5, 0.9))
        self.assertEqual(p50.loss, "quantile")
        values = MODULE.matrix(rows)
        # Cancelled rows carry a 1000 minute label and must not leak into either fit.
        self.assertLess(float(np.max(p90.predict(values))), 50.0)
        self.assertGreater(
            float(np.mean(p90.predict(values))), float(np.mean(p50.predict(values)))
        )
        morning = rows["dest_hour"] < 12
        self.assertLess(
            float(np.mean(p50.predict(values)[morning])),
            float(np.mean(p50.predict(values)[~morning])),
        )

    def test_calibrate_p90_uses_only_usable_rows(self) -> None:
        rows = synthetic_rows(105, 6, cancelled=5)
        rows["dest_delay"][5:] = np.arange(1.0, 101.0)
        offset = MODULE.calibrate_p90(Fixed(0.0), rows)
        self.assertEqual(offset, 91.0)

    def test_model_predictions_add_the_offset_to_p90_only(self) -> None:
        rows = synthetic_rows(8, 7, cancelled=3)
        p50, p90 = MODULE.model_predictions((Fixed(2.0), Fixed(5.0)), rows, 1.5)
        self.assertEqual(p50.tolist(), [2.0] * 5)
        self.assertEqual(p90.tolist(), [6.5] * 5)

    def test_evaluate_scores_candidate_against_the_destination_table(self) -> None:
        rows = synthetic_rows(50, 8, cancelled=10)
        candidate, baseline, segments, predictions = MODULE.evaluate(
            (Fixed(2.0), Fixed(5.0)), rows, 1.0
        )
        mask = MODULE.usable(rows)
        labels = rows["dest_delay"][mask]

        self.assertEqual(len(predictions[0]), 40)
        self.assertEqual(candidate["p90Coverage"], float(np.mean(labels <= 6.0)))
        self.assertEqual(baseline["medianMae"], float(np.mean(np.abs(labels - 2.0))))
        self.assertEqual(candidate["crossingRate"], 0.0)
        # Fewer than 1000 rows per segment: nothing to report.
        self.assertEqual(segments, [])

    def test_evaluate_artifact_uses_the_runtime_shape(self) -> None:
        rows = synthetic_rows(20, 9, cancelled=4)
        model = {
            "p50": {"basis": 3.0, "baeume": []},
            "p90": {"basis": 1.0, "baeume": []},
            "p90OffsetMinutes": 0.0,
        }
        metrics = MODULE.evaluate_artifact(model, rows)
        labels = rows["dest_delay"][MODULE.usable(rows)]
        # The p90 below p50 is lifted to the median, so coverage equals the p50 share.
        self.assertEqual(metrics["p90Coverage"], float(np.mean(labels <= 3.0)))
        self.assertEqual(metrics["medianMae"], float(np.mean(np.abs(labels - 3.0))))
        self.assertEqual(metrics["crossingRate"], 0.0)

    def test_assemble_builds_features_then_reads_target_segments(self) -> None:
        calls: list[tuple] = []
        rows = {"dest_delay": np.array([1.0])}
        with patch.object(
            MODULE.FIT, "build_feature_table", lambda *args: calls.append(("build", *args))
        ), patch.object(
            MODULE.FIT,
            "arrival_segment_rows",
            lambda *args: calls.append(("rows", *args)) or rows,
        ):
            result = MODULE.assemble("connection", ["2025-01"], ["2025-02"])
        self.assertIs(result, rows)
        self.assertEqual(
            calls,
            [
                ("build", "connection", ["2025-01"]),
                ("rows", "connection", ["2025-02"]),
            ],
        )


class WindowSegmentTest(unittest.TestCase):
    def rows_for(self, hours: np.ndarray, durations: np.ndarray) -> dict[str, np.ndarray]:
        return {
            "dest_hour": hours.astype(float),
            "planned_duration": durations.astype(float),
        }

    def test_segments_below_one_thousand_rows_are_skipped(self) -> None:
        count = 1200
        rows = self.rows_for(np.full(count, 3), np.full(count, 100))
        rows["dest_hour"][:100] = 20  # evening has only 100 rows
        mask = np.ones(count, dtype=bool)
        labels = np.arange(count, dtype=float) % 10
        candidate = (labels.copy(), labels + 1)
        baseline = (labels + 1, labels + 2)

        report = MODULE.segment_report(rows, mask, labels, candidate, baseline)

        self.assertEqual(
            {entry["name"]: entry["n"] for entry in report},
            {"night": 1100, "duration-under-2h": 1200},
        )
        for entry in report:
            self.assertLess(entry["candidateWorstRatio"], 1.0)
            self.assertEqual(entry["candidate"]["medianMae"], 0.0)
            self.assertEqual(entry["baseline"]["medianMae"], 1.0)

    def test_worst_ratio_flags_a_segment_the_candidate_loses(self) -> None:
        count = 1000
        rows = self.rows_for(np.full(count, 14), np.full(count, 300))
        labels = np.zeros(count)
        candidate = (np.full(count, 2.0), np.full(count, 2.0))
        baseline = (np.full(count, 1.0), np.full(count, 1.0))

        report = MODULE.segment_report(
            rows, np.ones(count, dtype=bool), labels, candidate, baseline
        )

        self.assertEqual({entry["name"] for entry in report}, {"afternoon", "duration-4h-plus"})
        for entry in report:
            self.assertAlmostEqual(entry["candidateWorstRatio"], 2.0)

    def test_mask_restricts_the_segments_to_the_evaluated_rows(self) -> None:
        count = 2000
        rows = self.rows_for(np.full(count, 8), np.full(count, 180))
        mask = np.arange(count) < 1000
        labels = np.zeros(1000)
        zeros = (np.zeros(1000), np.zeros(1000))

        report = MODULE.segment_report(rows, mask, labels, zeros, zeros)

        self.assertEqual({entry["n"] for entry in report}, {1000})
        self.assertEqual({entry["name"] for entry in report}, {"morning", "duration-2h-to-4h"})
        # A perfect baseline must not divide by zero.
        for entry in report:
            self.assertEqual(entry["candidateWorstRatio"], 0.0)


class WindowGateTest(unittest.TestCase):
    baseline = {
        "p50Pinball": 2.0,
        "p90Pinball": 1.0,
        "medianMae": 4.0,
        "p90Coverage": 0.85,
        "crossingRate": 0.0,
    }

    def passing_candidate(self) -> dict[str, float]:
        return {
            "p50Pinball": 1.5,
            "p90Pinball": 0.8,
            "medianMae": 3.0,
            "p90Coverage": 0.90,
            "crossingRate": 0.0,
        }

    def failed(self, report: dict) -> set[str]:
        return {gate["name"] for gate in report["gates"] if not gate["passed"]}

    def test_a_clean_candidate_passes_every_gate(self) -> None:
        report = MODULE.window_gate_report(self.passing_candidate(), self.baseline, [])
        self.assertTrue(report["eligible"])
        self.assertEqual(
            [gate["name"] for gate in report["gates"]],
            [
                "locked-runtime", "pinned-data", "current-sources", "p50-pinball",
                "p90-pinball", "median-mae", "p90-coverage", "quantile-order",
                "segments", "artifact-size",
            ],
        )
        self.assertEqual(report["candidate"], self.passing_candidate())
        self.assertEqual(report["baseline"], self.baseline)

    def test_each_provenance_check_blocks_eligibility_on_its_own(self) -> None:
        for field, gate in (
            ("locked_runtime", "locked-runtime"),
            ("pinned_data", "pinned-data"),
            ("current_sources", "current-sources"),
        ):
            with self.subTest(gate=gate):
                report = MODULE.window_gate_report(
                    self.passing_candidate(),
                    self.baseline,
                    [],
                    checks=MODULE.GateInputs(**{field: False}),
                )
                self.assertFalse(report["eligible"])
                self.assertEqual(self.failed(report), {gate})

    def test_improvement_must_clear_the_required_margin(self) -> None:
        candidate = self.passing_candidate()
        candidate["p50Pinball"] = 2.0 * 0.996  # 0.4% better is below the 0.5% default
        report = MODULE.window_gate_report(candidate, self.baseline, [])
        self.assertEqual(self.failed(report), {"p50-pinball"})
        self.assertIn("0.5% better", report["gates"][3]["detail"])

        strict = MODULE.window_gate_report(
            candidate, self.baseline, [], checks=MODULE.GateInputs(minimum_relative_improvement=0.0)
        )
        self.assertTrue(strict["eligible"])
        self.assertIn("strictly better", strict["gates"][3]["detail"])

        equal = {**candidate, "p50Pinball": 2.0}
        self.assertEqual(
            self.failed(
                MODULE.window_gate_report(
                    equal, self.baseline, [], checks=MODULE.GateInputs(minimum_relative_improvement=0.0)
                )
            ),
            {"p50-pinball"},
        )

    def test_coverage_band_is_inclusive_at_89_and_91_percent(self) -> None:
        for coverage, expected in ((0.889, False), (0.89, True), (0.91, True), (0.911, False)):
            with self.subTest(coverage=coverage):
                candidate = {**self.passing_candidate(), "p90Coverage": coverage}
                report = MODULE.window_gate_report(candidate, self.baseline, [])
                self.assertEqual("p90-coverage" not in self.failed(report), expected)

    def test_quantile_crossing_allows_at_most_a_tenth_of_a_percent(self) -> None:
        for rate, expected in ((0.001, True), (0.0011, False)):
            with self.subTest(rate=rate):
                candidate = {**self.passing_candidate(), "crossingRate": rate}
                report = MODULE.window_gate_report(candidate, self.baseline, [])
                self.assertEqual("quantile-order" not in self.failed(report), expected)

    def test_a_segment_that_loses_five_percent_blocks_eligibility(self) -> None:
        ok = [{"candidateWorstRatio": 1.05}, {"candidateWorstRatio": 0.9}]
        self.assertTrue(
            MODULE.window_gate_report(self.passing_candidate(), self.baseline, ok)["eligible"]
        )
        bad = ok + [{"candidateWorstRatio": 1.051}]
        report = MODULE.window_gate_report(self.passing_candidate(), self.baseline, bad)
        self.assertEqual(self.failed(report), {"segments"})
        self.assertIn("1.051", report["gates"][8]["detail"])

    def test_artifact_size_is_only_checked_once_the_model_is_serialized(self) -> None:
        def report(size: int) -> dict:
            return MODULE.window_gate_report(
                self.passing_candidate(),
                self.baseline,
                [],
                checks=MODULE.GateInputs(artifact_bytes=size),
            )

        self.assertTrue(report(0)["eligible"])
        self.assertIn("not serialized yet", report(0)["gates"][-1]["detail"])
        self.assertTrue(report(MODULE.MAX_MODEL_BYTES)["eligible"])
        self.assertEqual(self.failed(report(MODULE.MAX_MODEL_BYTES + 1)), {"artifact-size"})

    def test_deployed_comparison_without_a_deployed_model_is_eligible(self) -> None:
        report = MODULE.deployment_comparison_report(self.passing_candidate(), None)
        self.assertEqual(report, {"eligible": True, "deployed": None, "gates": []})

    def test_deployed_comparison_checks_every_metric_on_the_same_holdout(self) -> None:
        deployed = {
            "p50Pinball": 2.0,
            "p90Pinball": 1.0,
            "medianMae": 4.0,
            "p90Coverage": 0.88,
            "crossingRate": 0.0,
        }
        equal = MODULE.deployment_comparison_report(dict(deployed), deployed)
        self.assertTrue(equal["eligible"])
        self.assertEqual(equal["deployed"], deployed)

        for metric, worse in (
            ("p50Pinball", 2.01), ("medianMae", 4.01), ("p90Coverage", 0.86),
        ):
            with self.subTest(metric=metric):
                report = MODULE.deployment_comparison_report(
                    {**deployed, metric: worse}, deployed
                )
                self.assertFalse(report["eligible"])
                self.assertEqual(len([g for g in report["gates"] if not g["passed"]]), 1)

        # Coverage moving closer to 90% from either side is fine.
        closer = MODULE.deployment_comparison_report({**deployed, "p90Coverage": 0.91}, deployed)
        self.assertTrue(closer["eligible"])

    def test_conformal_offset_rejects_invalid_calibration(self) -> None:
        labels = np.array([1.0, 2.0])
        for coverage in (0.0, 1.0, -0.1, 1.5):
            with self.subTest(coverage=coverage):
                with self.assertRaisesRegex(ValueError, "coverage"):
                    MODULE.conformal_offset(labels, np.zeros(2), coverage=coverage)
        with self.assertRaisesRegex(ValueError, "calibration rows"):
            MODULE.conformal_offset(np.array([]), np.array([]), coverage=0.9)

    def test_conformal_offset_clamps_the_rank_for_tiny_calibration_sets(self) -> None:
        # ceil((1 + 1) * 0.9) = 2 would exceed the single residual.
        self.assertEqual(
            MODULE.conformal_offset(np.array([5.0]), np.array([2.0]), coverage=0.9), 3.0
        )

    def test_window_metrics_count_crossings(self) -> None:
        metrics = MODULE.window_metrics(
            np.array([1.0, 1.0]), np.array([3.0, 0.0]), np.array([2.0, 2.0])
        )
        self.assertEqual(metrics["crossingRate"], 0.5)
        self.assertEqual(metrics["p90Coverage"], 1.0)


class WindowManifestTest(unittest.TestCase):
    def source(self, month: str, *, download: str | None = None) -> object:
        return MODULE.FIT.SourceFile(
            month=month,
            revision="rev-" + month,
            sha256="a" * 64,
            size=10,
            download_sha256=download or "a" * 64,
            row_count=5,
            row_hash="h",
        )

    def manifest(self, provenance: dict, loaded: list[str]) -> dict:
        return MODULE.deployment_manifest(
            {"p50": {"basis": 1.0, "baeume": []}},
            provenance,
            loaded,
            MODULE.HoldoutProtocol("2026-05", ["2026-06", "2026-07"], ["2025-07"]),
        )

    def test_manifest_records_protocol_staleness_and_pinned_files(self) -> None:
        manifest = self.manifest(
            {"2026-04": self.source("2026-04"), "2026-05": self.source("2026-05")},
            ["2026-04", "2026-05"],
        )
        self.assertTrue(manifest["data"]["pinned"])
        self.assertEqual([f["month"] for f in manifest["data"]["files"]], ["2026-04", "2026-05"])
        self.assertEqual(manifest["data"]["files"][0]["transformedHash"], "h")
        self.assertEqual(manifest["trainingThrough"], "2026-05")
        self.assertEqual(manifest["finalHoldout"], ["2026-06", "2026-07"])
        self.assertEqual(manifest["selectedOn"], ["2025-07"])
        self.assertEqual(manifest["staleAfter"], "2026-09-01")
        self.assertEqual(len(manifest["modelSha256"]), 64)
        self.assertEqual(len(manifest["trainingCodeSha256"]), 64)
        self.assertEqual(len(manifest["dependencyLockSha256"]), 64)

    def test_unpinned_when_a_download_hash_differs_or_a_month_has_no_provenance(self) -> None:
        mismatch = self.manifest({"2026-05": self.source("2026-05", download="b" * 64)}, ["2026-05"])
        self.assertFalse(mismatch["data"]["pinned"])

        missing = self.manifest({"2026-05": self.source("2026-05")}, ["2026-04", "2026-05"])
        self.assertFalse(missing["data"]["pinned"])
        self.assertEqual([f["month"] for f in missing["data"]["files"]], ["2026-05"])


class WindowMainTest(unittest.TestCase):
    """Run main() end to end on tiny synthetic rows and stubbed source data."""

    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        self.cache = root / "cache.duckdb"
        self.cache.write_bytes(b"")
        self.output = root / "runs" / "candidate.json"
        self.production = root / "production.json"
        self.calls: list[tuple[list[str], list[str]]] = []
        self.published_revision = "r1"
        self.cached_revision = "r1"
        self.locked = True
        self.local_cache = True

        self.connection = duckdb.connect()
        self.addCleanup(self.connection.close)
        self.connection.execute("CREATE TABLE stops (month VARCHAR)")
        self.connection.executemany("INSERT INTO stops VALUES (?)", [(month,) for month in MONTHS])

        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        fit = MODULE.FIT
        stack.enter_context(patch.object(fit, "require_guarded_run", lambda: None))
        stack.enter_context(patch.object(fit, "datetime", FixedNow))
        stack.enter_context(patch.object(fit, "open_window", self.open_window))
        stack.enter_context(
            patch.object(fit, "local_source_cache", lambda connection: self.local_cache)
        )
        stack.enter_context(patch.object(fit, "cached_sources", self.sources_for_cache))
        stack.enter_context(patch.object(fit, "available_sources", self.published_sources))
        stack.enter_context(patch.object(fit, "runtime_matches_lock", lambda: self.locked))
        stack.enter_context(patch.object(MODULE, "assemble", self.assemble))

    def open_window(self, cache, months, sources=None, **_):
        self.opened = (cache, months, sources)
        return self.connection

    def sources_for_cache(self, connection, months):
        return {m: self.make_source(m, self.cached_revision) for m in months}

    def published_sources(self):
        return {m: self.make_source(m, self.published_revision) for m in MONTHS}

    @staticmethod
    def make_source(month: str, revision: str):
        return MODULE.FIT.SourceFile(
            month=month, revision=revision, sha256="a" * 64, size=1,
            download_sha256="a" * 64, row_count=1, row_hash="h",
        )

    def assemble(self, connection, feature_months, target_months):
        self.calls.append((list(feature_months), list(target_months)))
        seed = sum(ord(c) for c in "".join(target_months))
        return synthetic_rows(120, seed, cancelled=6)

    def run_main(self, *arguments: str, production: bool = True) -> str:
        argv = ["experiment-arrival-window.py", "--cache", str(self.cache),
                "--output", str(self.output)]
        if production:
            argv += ["--production-output", str(self.production)]
        output = io.StringIO()
        with patch.object(sys, "argv", argv + list(arguments)):
            with contextlib.redirect_stdout(output):
                MODULE.main()
        return output.getvalue()

    def force_eligible(self):
        real = MODULE.window_gate_report

        def eligible(*args, **kwargs):
            report = real(*args, **kwargs)
            return {**report, "eligible": True}

        return patch.object(MODULE, "window_gate_report", eligible)

    def test_candidate_report_is_written_and_production_stays_untouched(self) -> None:
        printed = self.run_main()
        payload = json.loads(self.output.read_text())

        self.assertFalse(self.production.exists())
        self.assertIn("deployment eligible:", printed)
        self.assertEqual(
            set(payload),
            {"experimentProtocol", "validation", "selected", "final", "model", "manifest"},
        )
        protocol = payload["experimentProtocol"]
        self.assertEqual(protocol["selectedOn"], ["2025-07", "2025-08"])
        self.assertEqual(protocol["calibratedOn"], ["2025-06"])
        self.assertEqual(protocol["finalHoldout"], ["2026-10", "2026-11"])
        self.assertFalse(protocol["finalUsedForModelSelection"])
        self.assertEqual(
            [entry["candidate"] for entry in payload["validation"]],
            ["hist-gradient-64x15", "hist-gradient-100x15"],
        )
        self.assertIn(payload["selected"], {"hist-gradient-64x15", "hist-gradient-100x15"})
        self.assertEqual(payload["model"]["merkmale"], list(MODULE.FEATURES))
        self.assertEqual(
            payload["manifest"]["modelSha256"],
            MODULE.FIT.sha256_bytes(MODULE.FIT.canonical_json(payload["model"])),
        )
        self.assertEqual(payload["manifest"]["finalHoldout"], ["2026-10", "2026-11"])
        self.assertTrue(payload["manifest"]["data"]["pinned"])

    def test_final_fold_reads_features_before_the_holdout_only(self) -> None:
        self.run_main()
        windows = ["2026-0%d" % month for month in range(1, 10)]
        self.assertIn((windows, ["2026-10", "2026-11"]), self.calls)
        # Validation fold: the two fixed fit windows, then calibration and validation.
        first_window = self.calls[0][0]
        self.assertEqual(self.calls[0], (first_window, first_window))
        self.assertEqual(self.calls[2], (first_window, ["2025-06"]))
        self.assertEqual(self.calls[3], (first_window, ["2025-07", "2025-08"]))
        # Nothing may read features from the holdout months themselves.
        for features, _ in self.calls:
            self.assertFalse({"2026-10", "2026-11"} & set(features))

    def test_recent_calibration_learns_the_offset_on_the_last_pre_holdout_months(self) -> None:
        self.run_main("--calibration", "recent")
        payload = json.loads(self.output.read_text())

        self.assertEqual(payload["experimentProtocol"]["calibratedOn"], ["2026-08", "2026-09"])
        self.assertEqual(payload["final"]["calibrationMonths"], ["2026-08", "2026-09"])
        self.assertEqual(
            self.calls[-1],
            ([f"2026-0{month}" for month in range(1, 8)], ["2026-08", "2026-09"]),
        )

    def test_through_backtests_on_earlier_months(self) -> None:
        self.run_main("--through", "2026-09")
        payload = json.loads(self.output.read_text())
        self.assertEqual(payload["experimentProtocol"]["finalHoldout"], ["2026-08", "2026-09"])
        months = [entry["month"] for entry in payload["manifest"]["data"]["files"]]
        self.assertEqual(max(months), "2026-09")
        self.assertNotIn("2026-10", months)

    def test_missing_cache_downloads_the_published_window(self) -> None:
        self.cache.unlink()
        self.run_main()
        cache, months, sources = self.opened
        self.assertEqual(cache, self.cache)
        self.assertEqual(months, list(MONTHS))
        self.assertEqual(set(sources), set(MONTHS))

    def test_eligible_candidate_is_promoted_with_the_full_runtime_artifact(self) -> None:
        with self.force_eligible():
            printed = self.run_main("--promote")

        self.assertIn(f"{self.production}: promoted", printed)
        artifact = json.loads(self.production.read_text())
        candidate = json.loads(self.output.read_text())
        self.assertEqual(artifact["p50"], candidate["model"]["p50"])
        self.assertEqual(artifact["manifest"], candidate["manifest"])
        self.assertEqual(
            set(artifact["evaluation"]), {"selected", "protocol", "validation", "final"}
        )
        self.assertTrue(artifact["evaluation"]["protocol"]["deploymentEligible"])

    def test_failed_gates_write_the_candidate_but_refuse_promotion(self) -> None:
        self.locked = False
        with self.assertRaisesRegex(SystemExit, "runtime artifact unchanged"):
            self.run_main("--promote")

        self.assertFalse(self.production.exists())
        payload = json.loads(self.output.read_text())
        self.assertFalse(payload["experimentProtocol"]["deploymentEligible"])
        failed = {g["name"] for g in payload["final"]["gates"]["gates"] if not g["passed"]}
        self.assertIn("locked-runtime", failed)

    def test_stale_published_sources_block_eligibility(self) -> None:
        # A cache that does not pin local sources is compared with the live listing.
        self.local_cache = False
        self.published_revision = "r2"
        self.run_main()
        payload = json.loads(self.output.read_text())
        gates = {g["name"]: g["passed"] for g in payload["final"]["gates"]["gates"]}
        self.assertFalse(gates["current-sources"])
        self.assertFalse(payload["experimentProtocol"]["deploymentEligible"])

    def test_a_deployed_model_is_compared_on_the_same_holdout(self) -> None:
        # A deployed model that predicts the label mean cannot be beaten by chance.
        deployed = {
            "merkmale": list(MODULE.FEATURES),
            "p50": {"basis": 5.0, "baeume": []},
            "p90": {"basis": 100.0, "baeume": []},
            "p90OffsetMinutes": 0.0,
        }
        self.production.write_text(json.dumps(deployed))
        self.run_main()
        comparison = json.loads(self.output.read_text())["final"]["deployedComparison"]

        self.assertEqual(
            {g["name"] for g in comparison["gates"]},
            {
                "deployed-p50-pinball",
                "deployed-p90-pinball",
                "deployed-median-mae",
                "deployed-p90-coverage",
            },
        )
        self.assertEqual(
            set(comparison["deployed"]),
            {"p50Pinball", "p90Pinball", "medianMae", "p90Coverage", "crossingRate"},
        )
        # The huge deployed p90 over-covers; a calibrated candidate is closer to 90%.
        self.assertEqual(comparison["deployed"]["p90Coverage"], 1.0)
        coverage_gate = next(g for g in comparison["gates"] if g["name"] == "deployed-p90-coverage")
        self.assertTrue(coverage_gate["passed"])

    def test_a_deployed_model_with_another_feature_contract_stops_the_run(self) -> None:
        self.production.write_text(json.dumps({"merkmale": ["other"]}))
        with self.assertRaisesRegex(SystemExit, "different feature contract"):
            self.run_main()
        self.assertFalse(self.output.exists())

    def test_invalid_command_lines_are_rejected_before_any_work(self) -> None:
        for arguments in (["--calibration", "bogus"], ["--bogus"]):
            with self.subTest(arguments=arguments):
                with contextlib.redirect_stderr(io.StringIO()):
                    with self.assertRaises(SystemExit) as raised:
                        self.run_main(*arguments)
                self.assertEqual(raised.exception.code, 2)
        self.assertEqual(self.calls, [])

        with patch.object(sys, "argv", ["experiment-arrival-window.py"]):
            with contextlib.redirect_stderr(io.StringIO()) as stderr:
                with self.assertRaises(SystemExit) as raised:
                    MODULE.main()
        self.assertEqual(raised.exception.code, 2)
        self.assertIn("--cache", stderr.getvalue())


class UnguardedRunTest(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "darwin", "the guard only applies on macOS")
    def test_main_refuses_to_run_without_the_ml_supervisor(self) -> None:
        environment = {
            key: value for key, value in os.environ.items() if not key.startswith("BAHNSPARER_ML")
        }
        with patch.dict(os.environ, environment, clear=True):
            with patch.object(sys, "argv", ["experiment-arrival-window.py", "--cache", "x"]):
                with self.assertRaisesRegex(SystemExit, "fresh approval"):
                    MODULE.main()


if __name__ == "__main__":
    unittest.main()
