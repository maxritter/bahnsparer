import contextlib
import hashlib
import importlib.util
import io
import json
import math
import os
import re
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import duckdb
import numpy as np

SCRIPT = Path(__file__).with_name("fit-live-arrival.py")
SPEC = importlib.util.spec_from_file_location("fit_live_arrival", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class LiveArrivalFitTest(unittest.TestCase):
    def test_examples_query_binds_values_and_keeps_only_fresh_horizons(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "2024-01-02.parquet"
            duckdb.execute(
                """COPY (
                    SELECT 'trip-' || trip AS trip_id, 1 AS stop_sequence, 'ICE' AS category,
                        false AS is_regional, true AS is_arrival, false AS is_cancelled,
                        TIMESTAMP '2024-01-02 12:00:00' AS time_schedule,
                        TIMESTAMP '2024-01-02 10:00:00' AS initial_scheduled_departure,
                        snapshot.updated AS update_timestamp, snapshot.delay AS delay,
                        snapshot.final AS is_final
                    FROM range(200) trips(trip), (VALUES
                        (TIMESTAMP '2024-01-02 10:50:00', 120, false),
                        (TIMESTAMP '2024-01-02 12:05:00', 300, true)
                    ) snapshot(updated, delay, final)
                ) TO ? (FORMAT PARQUET)""",
                [str(source)],
            )
            rows = MODULE.query_examples([source])
        # Only the 60-minute horizon has a snapshot within its freshness window.
        self.assertGreater(len(rows["horizon"]), 0)
        self.assertEqual(set(rows["horizon"].tolist()), {60.0})
        self.assertEqual(set(rows["forecast_delay"].tolist()), {2.0})
        self.assertEqual(set(rows["actual_delay"].tolist()), {5.0})
        self.assertEqual(set(rows["service_date"].tolist()), {"2024-01-02"})

    def test_matrix_matches_runtime_feature_contract(self) -> None:
        rows = {
            "forecast_delay": np.array([4.0]),
            "horizon": np.array([60.0]),
            "planned_elapsed": np.array([180.0]),
            "destination_stop_index": np.array([12.0]),
            "arrival_hour": np.array([17.0]),
            "weekend": np.array([1.0]),
            "regional": np.array([0.0]),
        }
        np.testing.assert_array_equal(
            MODULE.matrix(rows), np.array([[4.0, 60.0, 180.0, 12.0, 17.0, 1.0, 0.0]])
        )

    def test_gate_requires_real_gain_coverage_segments_and_size(self) -> None:
        candidate = {"p50Mae": 4.8, "p90Coverage": 0.9}
        baseline = {"p50Mae": 5.0}
        segments = [{"relativeChange": 0.01}]
        report = MODULE.gate_report(candidate, baseline, segments, 100_000)
        self.assertTrue(report["eligible"])

        candidate["p50Mae"] = 4.99
        self.assertFalse(MODULE.gate_report(candidate, baseline, segments, 100_000)["eligible"])

    def test_runtime_orders_p90_after_p50(self) -> None:
        class Fixed:
            def __init__(self, value: float):
                self.value = value

            def predict(self, values: np.ndarray) -> np.ndarray:
                return np.full(len(values), self.value)

        p50, p90 = MODULE.predictions((Fixed(8), Fixed(5)), np.zeros((3, 7)), 0)
        np.testing.assert_array_equal(p50, np.full(3, 8))
        np.testing.assert_array_equal(p90, np.full(3, 8))


class Fixed:
    """A stand-in regressor that predicts one constant."""

    def __init__(self, value: float) -> None:
        self.value = value

    def predict(self, values: np.ndarray) -> np.ndarray:
        return np.full(len(values), float(self.value))


def synthetic_rows(
    days: dict[str, int], seed: int = 3, spread: float = 1.5
) -> dict[str, np.ndarray]:
    """Forecast states for the given service dates; the actual delay trails the forecast."""
    rng = np.random.default_rng(seed)
    dates = [date for date, count in days.items() for _ in range(count)]
    count = len(dates)
    forecast = rng.uniform(-2, 30, count)
    horizon = np.array([MODULE.HORIZONS[index % len(MODULE.HORIZONS)] for index in range(count)])
    return {
        "service_date": np.array(dates, dtype=object),
        "service_month": np.array([date[:7] for date in dates], dtype=object),
        "forecast_delay": forecast,
        "horizon": horizon.astype(float),
        "planned_elapsed": rng.uniform(30, 400, count),
        "destination_stop_index": rng.integers(1, 30, count).astype(float),
        "arrival_hour": rng.integers(0, 24, count).astype(float),
        "weekend": rng.integers(0, 2, count).astype(float),
        "regional": rng.integers(0, 2, count).astype(float),
        "actual_delay": 0.8 * forecast + 1.0 + rng.normal(0, spread, count),
    }


def tampered_evaluator(real, overrides: dict[int, tuple[bool, float, float]]):
    """Wrap evaluate_candidate so each configuration reports the given gate and errors.

    `overrides` maps the first model parameter (the tree-ensemble size) to
    (eligible, p50 MAE, p90 pinball loss).
    """

    def tampered(rows, indexes, parameters, train_key):
        result, models, offset = real(rows, indexes, parameters, train_key)
        eligible, mae, pinball = overrides[parameters[0]]
        result["gates"] = {**result["gates"], "eligible": eligible}
        result["metrics"] = {**result["metrics"], "p50Mae": mae, "p90Pinball": pinball}
        return result, models, offset

    return tampered


class ExtractionTest(unittest.TestCase):
    def write_parquet(
        self,
        path: Path,
        cancelled_before: str | None,
        snapshots: list[tuple[str, int, bool]],
        stop: int,
        schedule: str = "2024-01-02 12:00:00",
    ) -> None:
        """Write one parquet file; `cancelled_before` cancels snapshots updated before it."""
        connection = duckdb.connect()
        connection.execute(
            "CREATE TABLE snapshot(updated TIMESTAMP, delay INTEGER, final BOOLEAN)"
        )
        connection.executemany("INSERT INTO snapshot VALUES (?, ?, ?)", snapshots)
        connection.execute(
            """COPY (
                SELECT 'trip-' || $1::VARCHAR || '-' || trip AS trip_id,
                    $1::INTEGER AS stop_sequence,
                    'ICE' AS category, false AS is_regional, true AS is_arrival,
                    COALESCE(snapshot.updated < $2::TIMESTAMP, false) AS is_cancelled,
                    $3::TIMESTAMP AS time_schedule,
                    TIMESTAMP '2024-01-02 10:00:00' AS initial_scheduled_departure,
                    snapshot.updated AS update_timestamp, snapshot.delay AS delay,
                    snapshot.final AS is_final
                FROM range(400) trips(trip), snapshot
            ) TO $4 (FORMAT PARQUET)""",
            [stop, cancelled_before, schedule, str(path)],
        )
        connection.close()

    def extract(
        self, groups: list[tuple[list[tuple[str, int, bool]], str | None, int]]
    ) -> dict[str, np.ndarray]:
        with tempfile.TemporaryDirectory() as directory:
            files = []
            for index, (snapshots, cancelled_before, stop) in enumerate(groups):
                # One file per group, all named as the same service day.
                folder = Path(directory) / str(index)
                folder.mkdir()
                path = folder / "2024-01-02.parquet"
                self.write_parquet(path, cancelled_before, snapshots, stop)
                files.append(path)
            return MODULE.query_examples(files)

    def test_extraction_applies_horizon_freshness_cancellation_and_delay_bounds(self) -> None:
        final = ("2024-01-02 12:05:00", 300, True)
        rows = self.extract(
            [
                # 1: one forecast ten minutes before the 60 minute cutoff.
                ([("2024-01-02 10:50:00", 120, False), final], None, 1),
                # 2: actual delay of 13 hours is outside the plausible range.
                (
                    [
                        ("2024-01-02 10:50:00", 120, False),
                        ("2024-01-02 12:05:00", 46800, True),
                    ],
                    None,
                    2,
                ),
                # 3: the forecast snapshot itself is cancelled.
                ([("2024-01-02 10:50:00", 120, False), final], "2024-01-02 11:00:00", 3),
                # 4: the only forecast is far too old for any horizon.
                ([("2024-01-02 02:00:00", 120, False), final], None, 4),
                # 5: two forecasts before the cutoff; the latest one counts.
                (
                    [
                        ("2024-01-02 10:30:00", 60, False),
                        ("2024-01-02 10:50:00", 120, False),
                        final,
                    ],
                    None,
                    5,
                ),
                # 6: a late forecast five minutes before the 15 minute cutoff.
                ([("2024-01-02 11:40:00", 180, False), final], None, 6),
                # 7: no final observation, so the arrival has no actual delay yet.
                ([("2024-01-02 10:50:00", 120, False)], None, 7),
            ]
        )
        by_stop: dict[int, set[tuple[float, float, float]]] = {}
        for stop, horizon, forecast, actual in zip(
            rows["destination_stop_index"].tolist(),
            rows["horizon"].tolist(),
            rows["forecast_delay"].tolist(),
            rows["actual_delay"].tolist(),
        ):
            by_stop.setdefault(int(stop), set()).add((horizon, forecast, actual))

        self.assertEqual(by_stop[1], {(60.0, 2.0, 5.0)})
        self.assertNotIn(2, by_stop)
        self.assertNotIn(3, by_stop)
        self.assertNotIn(4, by_stop)
        self.assertEqual(by_stop[5], {(60.0, 2.0, 5.0)})
        self.assertEqual(by_stop[6], {(15.0, 3.0, 5.0)})
        self.assertNotIn(7, by_stop)

    def test_extraction_carries_the_calendar_and_planned_features(self) -> None:
        rows = self.extract(
            [
                (
                    [
                        ("2024-01-02 10:50:00", 0, False),
                        ("2024-01-02 12:05:00", 0, True),
                    ],
                    None,
                    9,
                )
            ]
        )
        self.assertGreater(len(rows["horizon"]), 0)
        self.assertEqual(set(rows["planned_elapsed"].tolist()), {120.0})
        self.assertEqual(set(rows["arrival_hour"].tolist()), {12.0})
        # 2024-01-02 is a Tuesday and the ICE row is not regional.
        self.assertEqual(set(rows["weekend"].tolist()), {0.0})
        self.assertEqual(set(rows["regional"].tolist()), {0.0})
        self.assertEqual(set(rows["destination_stop_index"].tolist()), {9.0})
        self.assertEqual(set(rows["service_month"].tolist()), {"2024-01"})

    def test_examples_query_names_every_horizon_with_its_freshness_window(self) -> None:
        query = MODULE.examples_query()
        self.assertEqual(query.count("UNION ALL"), len(MODULE.HORIZONS) - 1)
        for horizon in MODULE.HORIZONS:
            self.assertIn(f"f_{horizon}", query)
            self.assertIn(f"u_{horizon}", query)
        self.assertNotIn("$", query)

    def test_examples_query_rejects_non_positive_or_fractional_horizons(self) -> None:
        for horizons in ((0, 30), (15, -5), (15, 30.5), (15, "30")):
            with self.subTest(horizons=horizons):
                with patch.object(MODULE, "HORIZONS", horizons):
                    with self.assertRaisesRegex(ValueError, "positive whole minutes"):
                        MODULE.examples_query()


class SourceSelectionTest(unittest.TestCase):
    def touch(self, root: Path, *names: str) -> None:
        for name in names:
            folder = root / name[:4]
            folder.mkdir(exist_ok=True)
            (folder / name).write_bytes(b"")

    def test_snapshot_freshness_widens_with_the_horizon(self) -> None:
        self.assertEqual(
            {horizon: MODULE.snapshot_freshness(horizon) for horizon in (15, 30, 60, 120, 360)},
            {15: 30, 30: 30, 60: 30, 120: 60, 360: 120},
        )

    def test_discovery_skips_mixed_timetable_december_and_foreign_files(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            self.touch(
                root,
                "2025-03-04.parquet", "2024-12-05.parquet", "2024-01-02.parquet",
                "2025-12-31.parquet", "2025-11-30.parquet", "2024-1-2.parquet",
            )
            (root / "2023").mkdir()
            (root / "2023" / "2023-05-05.parquet").write_bytes(b"")
            (root / "2025" / "2025-03-04.csv").write_bytes(b"")
            files = MODULE.discover_files(root)
        self.assertEqual(
            [path.name for path in files],
            ["2024-01-02.parquet", "2025-03-04.parquet", "2025-11-30.parquet"],
        )

    def test_discovery_fails_loudly_when_nothing_is_there(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "no forecast-history Parquets"):
                MODULE.discover_files(Path(directory))
            self.touch(Path(directory), "2025-12-05.parquet")
            with self.assertRaisesRegex(ValueError, "no forecast-history Parquets"):
                MODULE.discover_files(Path(directory))

    def test_excluded_days_unions_missing_and_excluded_days_of_every_year(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "manifest.json"
            path.write_text(
                json.dumps(
                    {
                        "years": [
                            {"missingDays": ["2024-02-01"], "excludedDays": ["2024-03-01"]},
                            {"missingDays": [], "excludedDays": ["2024-03-01", "2025-04-04"]},
                        ]
                    }
                )
            )
            self.assertEqual(
                MODULE.excluded_days(path), {"2024-02-01", "2024-03-01", "2025-04-04"}
            )

    def test_a_missing_import_manifest_fails_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            with self.assertRaisesRegex(ValueError, "import manifest does not exist"):
                MODULE.excluded_days(Path(directory) / "missing.json")


class SplitTest(unittest.TestCase):
    def test_deterministic_sample_is_stable_sorted_and_bounded(self) -> None:
        indexes = np.arange(1000)
        small = np.array([4, 1, 7])
        self.assertIs(MODULE.deterministic_sample(small, 3), small)

        sample = MODULE.deterministic_sample(indexes, 25)
        self.assertEqual(len(sample), 25)
        self.assertEqual(len(set(sample.tolist())), 25)
        self.assertEqual(sample.tolist(), sorted(sample.tolist()))
        self.assertEqual(sample.tolist(), MODULE.deterministic_sample(indexes, 25).tolist())

    def test_splits_follow_the_frozen_calendar_and_drop_excluded_days(self) -> None:
        days = {
            "2024-03-05": 2, "2024-11-30": 1, "2024-12-05": 1,
            "2025-02-03": 3, "2025-02-10": 2, "2025-05-31": 1,
            "2025-06-01": 2, "2025-06-30": 1,
            "2025-07-01": 2, "2025-08-31": 1,
            "2025-09-01": 2, "2025-11-30": 1,
            "2025-12-01": 4,
        }
        rows = synthetic_rows(days)
        dates = rows["service_date"]
        indexes = MODULE.split_indexes(rows, {"2025-02-10"})

        def days_of(name: str) -> set[str]:
            return {str(dates[index]) for index in indexes[name]}

        self.assertEqual(
            days_of("train"),
            {"2024-03-05", "2024-11-30", "2024-12-05", "2025-02-03", "2025-05-31"},
        )
        self.assertEqual(days_of("train2025"), {"2025-02-03", "2025-05-31"})
        self.assertEqual(days_of("calibration"), {"2025-06-01", "2025-06-30"})
        self.assertEqual(days_of("validation"), {"2025-07-01", "2025-08-31"})
        self.assertEqual(days_of("final"), {"2025-09-01", "2025-11-30"})
        # Each row lands in at most one of the calibration, validation and final slices.
        used = [set(indexes[name].tolist()) for name in ("calibration", "validation", "final")]
        self.assertFalse(used[0] & used[1] or used[0] & used[2] or used[1] & used[2])

    def test_every_split_is_capped_deterministically(self) -> None:
        rows = synthetic_rows({"2025-02-03": 40, "2025-06-03": 40, "2025-07-03": 40, "2025-09-03": 40})
        with patch.object(MODULE, "TRAIN_MAX", 7), patch.object(
            MODULE, "CALIBRATION_MAX", 6
        ), patch.object(MODULE, "VALIDATION_MAX", 5), patch.object(MODULE, "FINAL_MAX", 4):
            first = MODULE.split_indexes(rows, set())
            second = MODULE.split_indexes(rows, set())
        self.assertEqual(
            {name: len(values) for name, values in first.items()},
            {"train": 7, "train2025": 7, "calibration": 6, "validation": 5, "final": 4},
        )
        for name in first:
            self.assertEqual(first[name].tolist(), second[name].tolist())

    def test_empty_splits_stop_the_run_with_the_split_name(self) -> None:
        MODULE.require_nonempty_splits({"train": np.array([1]), "final": np.array([2])})
        with self.assertRaisesRegex(SystemExit, "no rows in calibration split"):
            MODULE.require_nonempty_splits(
                {"train": np.array([1]), "calibration": np.array([], dtype=int)}
            )


class MetricsAndGateTest(unittest.TestCase):
    def test_calibrated_db_offset_uses_the_higher_empirical_quantile(self) -> None:
        labels = np.arange(1.0, 11.0)
        forecast = np.zeros(10)
        self.assertEqual(MODULE.calibrated_db_offset(forecast, labels, 0.5), 6.0)
        self.assertEqual(MODULE.calibrated_db_offset(forecast, labels, 0.9), 10.0)
        # The forecast is subtracted before the quantile is taken.
        self.assertEqual(MODULE.calibrated_db_offset(labels - 2.0, labels, 0.5), 2.0)

    def test_conformal_offset_reuses_the_arrival_window_correction(self) -> None:
        labels = np.arange(1.0, 101.0)
        self.assertEqual(MODULE.conformal_offset(Fixed(0.0), np.zeros((100, 7)), labels), 91.0)
        self.assertEqual(MODULE.conformal_offset(Fixed(10.0), np.zeros((100, 7)), labels), 81.0)

    def test_metrics_score_known_predictions(self) -> None:
        labels = np.array([0.0, 2.0, 4.0, 10.0])
        p50 = np.array([1.0, 2.0, 3.0, 4.0])
        p90 = np.array([2.0, 2.0, 6.0, 8.0])
        metrics = MODULE.metrics(labels, p50, p90)

        self.assertEqual(metrics["p50Mae"], (1 + 0 + 1 + 6) / 4)
        self.assertEqual(metrics["p50Pinball"], 0.5 * metrics["p50Mae"])
        self.assertEqual(metrics["meanError"], (1 + 0 - 1 - 6) / 4)
        self.assertEqual(metrics["p90Coverage"], 0.75)
        # Misses cost 0.9 per minute below the quantile, hits 0.1 per minute above.
        expected = (0.1 * 2 + 0.1 * 0 + 0.1 * 2 + 0.9 * 2) / 4
        self.assertAlmostEqual(metrics["p90Pinball"], expected)

    def test_predictions_apply_the_offset_before_ordering_p90_after_p50(self) -> None:
        values = np.zeros((2, 7))
        p50, p90 = MODULE.predictions((Fixed(3.0), Fixed(1.0)), values, 1.5)
        self.assertEqual(p50.tolist(), [3.0, 3.0])
        self.assertEqual(p90.tolist(), [3.0, 3.0])
        _, lifted = MODULE.predictions((Fixed(3.0), Fixed(1.0)), values, 5.0)
        self.assertEqual(lifted.tolist(), [6.0, 6.0])

    def test_segment_report_flags_regressions_per_horizon_and_train_class(self) -> None:
        rows = {
            "horizon": np.array([15.0] * 4 + [60.0] * 4),
            "regional": np.array([1.0, 1.0, 0.0, 0.0] * 2),
        }
        indexes = np.arange(8)
        labels = np.zeros(8)
        candidate = (np.array([2.0] * 4 + [1.0] * 4), np.zeros(8))
        baseline = (np.full(8, 1.0), np.zeros(8))
        with patch.object(MODULE, "MIN_SEGMENT_ROWS", 4):
            report = MODULE.segment_report(rows, indexes, labels, candidate, baseline)

        by_name = {entry["segment"]: entry for entry in report}
        self.assertEqual(set(by_name), {"horizon-15", "horizon-60", "regional", "long-distance"})
        self.assertEqual(by_name["horizon-15"]["relativeChange"], 1.0)
        self.assertEqual(by_name["horizon-60"]["relativeChange"], 0.0)
        self.assertEqual(by_name["regional"]["n"], 4)
        self.assertEqual(by_name["regional"]["candidateMae"], 1.5)
        self.assertEqual(by_name["regional"]["baselineMae"], 1.0)
        self.assertAlmostEqual(by_name["regional"]["relativeChange"], 0.5)

    def test_segment_report_skips_thin_segments_and_zero_baseline_error(self) -> None:
        rows = {"horizon": np.array([15.0] * 5 + [60.0]), "regional": np.zeros(6)}
        labels = np.zeros(6)
        zeros = (np.zeros(6), np.zeros(6))
        with patch.object(MODULE, "MIN_SEGMENT_ROWS", 5):
            report = MODULE.segment_report(rows, np.arange(6), labels, zeros, zeros)
        self.assertEqual({entry["segment"] for entry in report}, {"horizon-15", "long-distance"})
        self.assertTrue(all(math.isclose(entry["relativeChange"], 0.0) for entry in report))

    def test_default_minimum_segment_size_is_a_two_thousand_row_floor(self) -> None:
        rows = {"horizon": np.full(1999, 15.0), "regional": np.zeros(1999)}
        zeros = (np.zeros(1999), np.zeros(1999))
        self.assertEqual(
            MODULE.segment_report(rows, np.arange(1999), np.zeros(1999), zeros, zeros), []
        )

    def test_gate_report_names_each_failing_promotion_gate(self) -> None:
        baseline = {"p50Mae": 5.0}
        good = {"p50Mae": 4.0, "p90Coverage": 0.9}
        segments = [{"relativeChange": 0.0}]

        def failed(candidate, segments=segments, size=1000) -> set[str]:
            report = MODULE.gate_report(candidate, baseline, segments, size)
            return {gate["name"] for gate in report["gates"] if not gate["passed"]}

        self.assertEqual(failed(good), set())
        self.assertEqual(failed({**good, "p90Coverage": 0.88}), {"p90-coverage"})
        self.assertEqual(failed({**good, "p90Coverage": 0.92}), {"p90-coverage"})
        self.assertEqual(failed(good, [{"relativeChange": 0.051}]), {"segments"})
        self.assertEqual(failed(good, [{"relativeChange": 0.05}]), set())
        self.assertEqual(failed(good, size=MODULE.MAX_ARTIFACT_BYTES), set())
        self.assertEqual(failed(good, size=MODULE.MAX_ARTIFACT_BYTES + 1), {"artifact-size"})
        self.assertEqual(failed({"p50Mae": 5.0, "p90Coverage": 0.5}), {"p50-mae", "p90-coverage"})

    def test_gate_report_details_describe_the_measured_values(self) -> None:
        report = MODULE.gate_report(
            {"p50Mae": 4.0, "p90Coverage": 0.9}, {"p50Mae": 5.0}, [{"relativeChange": 0.02}], 321
        )
        details = {gate["name"]: gate["detail"] for gate in report["gates"]}
        self.assertEqual(details["p50-mae"], "4.0000 vs 5.0000")
        self.assertEqual(details["p90-coverage"], "90.00%")
        self.assertEqual(details["segments"], "worst 2.00%")
        self.assertIn("321 <=", details["artifact-size"])

    def test_gate_report_without_segments_reports_no_regression(self) -> None:
        report = MODULE.gate_report({"p50Mae": 1.0, "p90Coverage": 0.9}, {"p50Mae": 2.0}, [], 1)
        self.assertEqual(report["gates"][2]["detail"], "worst 0.00%")
        self.assertTrue(report["eligible"])


class FitTest(unittest.TestCase):
    def test_fit_pair_learns_median_and_p90_deterministically(self) -> None:
        rows = synthetic_rows({"2025-02-03": 300}, spread=3.0)
        values = MODULE.matrix(rows)
        labels = rows["actual_delay"]
        first = MODULE.fit_pair(values, labels, 30, 7)
        second = MODULE.fit_pair(values, labels, 30, 7)

        self.assertEqual((first[0].quantile, first[1].quantile), (0.5, 0.9))
        self.assertEqual(first[0].max_iter, 30)
        self.assertEqual(first[0].max_leaf_nodes, 7)
        np.testing.assert_array_equal(first[0].predict(values), second[0].predict(values))
        coverage = float(np.mean(labels <= first[1].predict(values)))
        median_coverage = float(np.mean(labels <= first[0].predict(values)))
        self.assertGreater(coverage, 0.8)
        self.assertGreater(coverage, median_coverage)

    def test_serialized_model_matches_the_runtime_contract_and_predictions(self) -> None:
        rows = synthetic_rows({"2025-02-03": 200})
        values = MODULE.matrix(rows)
        models = MODULE.fit_pair(values, rows["actual_delay"], 15, 7)
        payload = MODULE.serialized_model(models, 0.12345678)

        self.assertEqual(payload["schemaVersion"], 1)
        self.assertEqual(payload["target"], "arrival-delay-minutes-from-live-db-forecast")
        self.assertEqual(payload["merkmale"], list(MODULE.FEATURES))
        self.assertEqual(payload["horizons"], list(MODULE.HORIZONS))
        self.assertEqual(payload["p90OffsetMinutes"], 0.123457)
        self.assertEqual(
            payload["runtimeContract"],
            {"p90AtLeastP50": True, "dbForecastRemainsPrimary": True},
        )
        for key, model in (("p50", models[0]), ("p90", models[1])):
            np.testing.assert_allclose(
                MODULE.ARRIVAL.predict_serialized_regressor(payload[key], values),
                model.predict(values),
                rtol=0,
                atol=1e-12,
            )
        json.dumps(payload)

    def test_evaluate_candidate_fits_on_train_and_scores_the_validation_slice(self) -> None:
        rows = synthetic_rows({"2025-02-03": 200, "2025-06-03": 80, "2025-07-03": 80})
        dates = rows["service_date"]
        indexes = {
            "train": np.flatnonzero(dates == "2025-02-03"),
            "train2025": np.flatnonzero(dates == "2025-02-03"),
            "calibration": np.flatnonzero(dates == "2025-06-03"),
            "validation": np.flatnonzero(dates == "2025-07-03"),
        }
        with patch.object(MODULE, "MIN_SEGMENT_ROWS", 10):
            result, models, offset = MODULE.evaluate_candidate(rows, indexes, (20, 7), "train")

        self.assertEqual(result["configuration"], "hist-gradient-20x7")
        self.assertEqual(result["trainingPopulation"], "train")
        self.assertEqual(result["p90OffsetMinutes"], offset)
        self.assertEqual(
            set(result["metrics"]), {"p50Mae", "p50Pinball", "p90Pinball", "p90Coverage", "meanError"}
        )
        self.assertEqual(
            [gate["name"] for gate in result["gates"]["gates"]],
            ["p50-mae", "p90-coverage", "segments", "artifact-size"],
        )
        self.assertTrue(result["segments"])
        self.assertTrue(all(segment["n"] >= 10 for segment in result["segments"]))
        # DB's forecast plus a constant correction is the bar, and the model beats a
        # constant on data where the actual trails the forecast.
        self.assertLess(result["metrics"]["p50Mae"], result["baseline"]["p50Mae"] * 1.5)
        # The conformal offset makes calibration coverage reach 90% for the fitted p90.
        values = MODULE.matrix(rows)
        calibration = indexes["calibration"]
        covered = rows["actual_delay"][calibration] <= models[1].predict(values[calibration]) + offset
        self.assertGreaterEqual(float(np.mean(covered)), 0.9)
        json.dumps(result)


class AblationTest(unittest.TestCase):
    def selected(self, mae: float) -> dict:
        return {"configuration": "hist-gradient-100x15", "metrics": {"p50Mae": mae}}

    def run_ablation(self, selected_mae: float, ablation_mae: float):
        calls = []

        def fake(rows, indexes, parameters, train_key):
            calls.append((parameters, train_key))
            return {"configuration": "ablation", "metrics": {"p50Mae": ablation_mae}}, "ablation-models", 9.0

        with patch.object(MODULE, "evaluate_candidate", fake):
            result = MODULE.compare_2025_only_ablation(
                {}, {}, self.selected(selected_mae), "full-models", 1.0
            )
        return result, calls

    def test_full_history_is_kept_when_it_is_at_least_as_good(self) -> None:
        for selected_mae in (4.0, 5.0):
            with self.subTest(selected=selected_mae):
                (ablation, use_full, selected, models, offset), calls = self.run_ablation(
                    selected_mae, 5.0
                )
                self.assertTrue(use_full)
                self.assertEqual(selected["configuration"], "hist-gradient-100x15")
                self.assertEqual((models, offset), ("full-models", 1.0))
                self.assertEqual(ablation["configuration"], "ablation")
                self.assertEqual(calls, [((100, 15), "train2025")])

    def test_the_2025_only_refit_replaces_the_selection_when_clearly_better(self) -> None:
        (ablation, use_full, selected, models, offset), _ = self.run_ablation(5.0, 4.9)
        self.assertFalse(use_full)
        self.assertIs(selected, ablation)
        self.assertEqual((models, offset), ("ablation-models", 9.0))


class MainTest(unittest.TestCase):
    """Run main() on synthetic rows; the Parquet extraction itself is covered above."""

    DAYS = {
        "2024-03-05": 100, "2025-02-03": 100, "2025-02-10": 50,
        "2025-06-10": 80, "2025-07-08": 80, "2025-09-09": 80, "2025-12-05": 20,
    }

    def setUp(self) -> None:
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.source = self.root / "source"
        for name in (
            "2024/2024-03-05.parquet",
            "2025/2025-02-03.parquet",
            "2025/2025-12-05.parquet",
            "2025/2025-06-10.parquet",
        ):
            (self.source / name).parent.mkdir(parents=True, exist_ok=True)
            (self.source / name).write_bytes(b"")
        self.manifest = self.root / "import.json"
        self.write_manifest()
        self.candidate = self.root / "runs" / "live-arrival-candidate.json"
        self.production = self.root / "production" / "live-arrival-model.json"
        self.production.parent.mkdir()
        self.rows = synthetic_rows(self.DAYS)
        self.extracted: list[list[str]] = []

        stack = contextlib.ExitStack()
        self.addCleanup(stack.close)
        stack.enter_context(patch.object(MODULE.FIT, "require_guarded_run", lambda: None))
        stack.enter_context(patch.object(MODULE, "query_examples", self.query_examples))
        stack.enter_context(patch.object(MODULE, "MIN_SEGMENT_ROWS", 15))

    def write_manifest(self) -> None:
        self.manifest.write_text(
            json.dumps(
                {
                    "schemaVersion": 3,
                    "years": [
                        {"missingDays": [], "excludedDays": ["2025-02-10"]},
                        {"missingDays": [], "excludedDays": []},
                    ],
                    "sources": [
                        {"month": "2024-03", "sha256": "a"},
                        {"month": "2024-12", "sha256": "b"},
                        {"month": "2025-02", "sha256": "c"},
                        {"month": "2025-06", "sha256": "d"},
                        {"month": "2025-12", "sha256": "e"},
                        {"month": "2026-01", "sha256": "f"},
                    ],
                }
            )
        )

    def query_examples(self, files):
        self.extracted.append([path.name for path in files])
        return self.rows

    def run_main(self, *arguments: str) -> str:
        argv = [
            "fit-live-arrival.py",
            "--source-root", str(self.source),
            "--import-manifest", str(self.manifest),
            "--candidate-output", str(self.candidate),
            "--production-output", str(self.production),
            *arguments,
        ]
        output = io.StringIO()
        with patch.object(sys, "argv", argv):
            with contextlib.redirect_stdout(output):
                MODULE.main()
        return output.getvalue()

    def eligible_gates(self):
        real = MODULE.gate_report

        def eligible(*args, **kwargs):
            return {**real(*args, **kwargs), "eligible": True}

        return patch.object(MODULE, "gate_report", eligible)

    def test_dry_run_prints_the_readout_and_writes_nothing(self) -> None:
        printed = self.run_main("--dry-run")

        self.assertFalse(self.candidate.exists())
        self.assertFalse(self.candidate.parent.exists())
        self.assertFalse(self.production.exists())
        self.assertRegex(printed, r"examples train=\d+ train2025=\d+ calibration=80 validation=80 final=80")
        self.assertIn("elapsedSeconds=", printed)
        self.assertIn('"eligible"', printed)
        # Every non-December daily file is offered to the extraction, nothing else.
        self.assertEqual(
            self.extracted,
            [["2024-03-05.parquet", "2025-02-03.parquet", "2025-06-10.parquet"]],
        )

    def test_candidate_and_source_manifest_are_written_without_touching_production(self) -> None:
        self.run_main()
        payload = json.loads(self.candidate.read_text())
        source_bytes = self.candidate.with_name("live-arrival-source-manifest.json").read_bytes()
        source_manifest = json.loads(source_bytes)

        self.assertFalse(self.production.exists())
        self.assertTrue(self.candidate.read_bytes().endswith(b"\n"))
        self.assertEqual(payload["target"], "arrival-delay-minutes-from-live-db-forecast")
        self.assertEqual(payload["horizons"], list(MODULE.HORIZONS))
        protocol = payload["evaluation"]["protocol"]
        self.assertFalse(protocol["finalUsedForSelection"])
        self.assertEqual(protocol["calibration"], ["2025-06"])
        self.assertEqual(protocol["rows"]["calibration"], 80)
        self.assertEqual(
            [c["configuration"] for c in payload["evaluation"]["candidates"]],
            ["hist-gradient-64x15", "hist-gradient-100x15"],
        )
        self.assertEqual(payload["evaluation"]["final"]["gates"]["gates"][-1]["name"], "artifact-size")
        manifest = payload["manifest"]
        self.assertEqual(manifest["importManifestSha256"], hashlib.sha256(source_bytes.rstrip(b"\n")).hexdigest())
        self.assertEqual(manifest["trainingCodeSha256"], hashlib.sha256(SCRIPT.read_bytes()).hexdigest())
        self.assertEqual(manifest["sourceYears"], source_manifest["sourceYears"])
        self.assertEqual(manifest["modelBytes"], len(MODULE.FIT.canonical_json(
            {key: payload[key] for key in ("schemaVersion", "target", "merkmale", "horizons", "p50", "p90", "p90OffsetMinutes", "runtimeContract")}
        )))
        self.assertEqual(source_manifest["schemaVersion"], 3)
        # December months and months of unused years never appear as sources.
        months = [source["month"] for source in source_manifest["sources"]]
        self.assertNotIn("2024-12", months)
        self.assertNotIn("2025-12", months)
        self.assertNotIn("2026-01", months)

    def test_used_sources_follow_which_training_history_won_the_ablation(self) -> None:
        real = MODULE.compare_2025_only_ablation

        def forced(flag: bool):
            def compare(*args):
                ablation, _, selected, models, offset = real(*args)
                return ablation, flag, selected, models, offset
            return compare

        for flag, years, protocol, files in (
            (True, [2024, 2025], "2024-01..11 plus 2025-01..05", 3),
            (False, [2025], "2025-01..05", 2),
        ):
            with self.subTest(full_training=flag):
                with patch.object(MODULE, "compare_2025_only_ablation", forced(flag)):
                    self.run_main()
                payload = json.loads(self.candidate.read_text())
                source_manifest = json.loads(
                    self.candidate.with_name("live-arrival-source-manifest.json").read_text()
                )
                self.assertEqual(payload["manifest"]["sourceYears"], years)
                self.assertEqual(payload["manifest"]["sourceFiles"], files)
                self.assertEqual(payload["evaluation"]["protocol"]["training"], protocol)
                self.assertEqual(
                    {source["month"][:4] for source in source_manifest["sources"]},
                    {str(year) for year in years},
                )

    def test_without_2024_files_the_ablation_is_not_run(self) -> None:
        (self.source / "2024" / "2024-03-05.parquet").unlink()
        self.rows = synthetic_rows({k: v for k, v in self.DAYS.items() if not k.startswith("2024")})
        self.run_main()
        payload = json.loads(self.candidate.read_text())

        self.assertEqual(
            payload["evaluation"]["ablation2025Only"],
            {"status": "not-run", "reason": "no retained 2024 forecast-history source"},
        )
        self.assertEqual(payload["manifest"]["sourceYears"], [2025])
        self.assertEqual(payload["evaluation"]["protocol"]["training"], "2025-01..05")

    def test_selection_prefers_eligible_then_lower_error_then_lower_p90_loss(self) -> None:
        real = MODULE.evaluate_candidate
        (self.source / "2024" / "2024-03-05.parquet").unlink()
        self.rows = synthetic_rows({k: v for k, v in self.DAYS.items() if not k.startswith("2024")})

        cases = (
            # (eligible64, mae64, p90-64, eligible100, mae100, p90-100, winner)
            (False, 1.0, 1.0, True, 9.0, 9.0, "hist-gradient-100x15"),
            (True, 1.0, 1.0, True, 9.0, 9.0, "hist-gradient-64x15"),
            (True, 3.0, 5.0, True, 3.0, 4.0, "hist-gradient-100x15"),
            (False, 9.0, 1.0, False, 2.0, 9.0, "hist-gradient-100x15"),
        )
        for eligible64, mae64, pin64, eligible100, mae100, pin100, winner in cases:
            with self.subTest(winner=winner, eligible64=eligible64, mae64=mae64):
                tampered = tampered_evaluator(
                    real, {64: (eligible64, mae64, pin64), 100: (eligible100, mae100, pin100)}
                )
                with patch.object(MODULE, "evaluate_candidate", tampered):
                    self.run_main()
                payload = json.loads(self.candidate.read_text())
                chosen = next(
                    c for c in payload["evaluation"]["candidates"] if c["configuration"] == winner
                )
                self.assertEqual(payload["evaluation"]["selected"], winner)
                # The payload carries the selected candidate's own conformal offset.
                self.assertAlmostEqual(
                    payload["p90OffsetMinutes"], chosen["p90OffsetMinutes"], delta=1e-6
                )

    def test_promotion_is_refused_when_the_final_gates_fail(self) -> None:
        with patch.object(MODULE, "MAX_ARTIFACT_BYTES", 10):
            with self.assertRaisesRegex(SystemExit, "failed promotion gates"):
                self.run_main("--promote")

        self.assertFalse(self.production.exists())
        payload = json.loads(self.candidate.read_text())
        failed = [g["name"] for g in payload["evaluation"]["final"]["gates"]["gates"] if not g["passed"]]
        self.assertIn("artifact-size", failed)

    def test_eligible_candidate_is_promoted_byte_for_byte(self) -> None:
        with self.eligible_gates():
            printed = self.run_main("--promote")

        self.assertIn(f"promoted {self.production}", printed)
        self.assertEqual(self.production.read_bytes(), self.candidate.read_bytes())
        self.assertTrue(json.loads(self.production.read_text())["evaluation"]["final"]["gates"]["eligible"])

    def test_dry_run_never_promotes_even_when_every_gate_passes(self) -> None:
        with self.eligible_gates():
            printed = self.run_main("--dry-run")
        self.assertNotIn("promoted", printed)
        self.assertFalse(self.production.exists())
        self.assertFalse(self.candidate.exists())

    def test_promote_and_dry_run_cannot_be_combined(self) -> None:
        with contextlib.redirect_stderr(io.StringIO()) as stderr:
            with self.assertRaises(SystemExit) as raised:
                self.run_main("--promote", "--dry-run")
        self.assertEqual(raised.exception.code, 2)
        self.assertIn("mutually exclusive", stderr.getvalue())
        self.assertEqual(self.extracted, [])

    def test_a_missing_import_manifest_fails_before_any_fit(self) -> None:
        self.manifest.unlink()
        with self.assertRaisesRegex(ValueError, "import manifest does not exist"):
            self.run_main()
        self.assertFalse(self.candidate.exists())

    def test_missing_source_files_fail_before_extraction(self) -> None:
        for path in self.source.rglob("*.parquet"):
            path.unlink()
        with self.assertRaisesRegex(ValueError, "no forecast-history Parquets"):
            self.run_main()
        self.assertEqual(self.extracted, [])

    def test_an_empty_split_stops_the_run_instead_of_fitting_on_nothing(self) -> None:
        self.rows = synthetic_rows({k: v for k, v in self.DAYS.items() if not k.startswith("2025-09")})
        with self.assertRaisesRegex(SystemExit, "no rows in final split"):
            self.run_main()
        self.assertFalse(self.candidate.exists())

    def test_every_row_of_an_excluded_day_is_ignored(self) -> None:
        printed = self.run_main("--dry-run")
        match = re.search(r"train=(\d+) train2025=(\d+)", printed)
        # 2024-03-05 (100) + 2025-02-03 (100); the excluded 2025-02-10 rows (50)
        # and December 2025 (20) never train.
        self.assertEqual(int(match.group(1)), 200)
        self.assertEqual(int(match.group(2)), 100)


class UnguardedRunTest(unittest.TestCase):
    @unittest.skipUnless(sys.platform == "darwin", "the guard only applies on macOS")
    def test_main_refuses_to_run_without_the_ml_supervisor(self) -> None:
        environment = {
            key: value for key, value in os.environ.items() if not key.startswith("BAHNSPARER_ML")
        }
        with patch.dict(os.environ, environment, clear=True):
            with patch.object(sys, "argv", ["fit-live-arrival.py", "--dry-run"]):
                with self.assertRaisesRegex(SystemExit, "fresh approval"):
                    MODULE.main()

    def test_load_module_refuses_a_file_python_cannot_import(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "could not load"):
            MODULE.load_module("unloadable_script", Path("/nonexistent/script.unknown"))
        with self.assertRaises(FileNotFoundError):
            MODULE.load_module("missing_script", Path("/nonexistent/script.py"))


if __name__ == "__main__":
    unittest.main()
