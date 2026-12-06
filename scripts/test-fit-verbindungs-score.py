import hashlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
import urllib.parse
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

import duckdb
import numpy as np

SCRIPT = Path(__file__).with_name("fit-verbindungs-score.py")
SPEC = importlib.util.spec_from_file_location("fit_verbindungs_score", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)
# The query builders read their file template, floors and caps from the topic
# modules the script is split into, so tests that shrink them set them there.
SOURCES = importlib.import_module(MODULE.open_window.__module__)
FEATURES = importlib.import_module(MODULE.journey_rows.__module__)
RECENT_MONTHS = (
    [f"2024-{month:02d}" for month in range(7, 13)]
    + [f"2025-{month:02d}" for month in range(1, 13)]
    + [f"2026-{month:02d}" for month in range(1, 12)]
)


class FixedNow:
    """A clock in the 2026 timetable year (after the December 2025 change)."""

    @staticmethod
    def now() -> datetime:
        return datetime(2026, 11, 20, tzinfo=timezone.utc)


class TrainingWindowTest(unittest.TestCase):
    def test_calibration_error_uses_the_models_mean_prediction_not_band_midpoint(
        self,
    ) -> None:
        table = MODULE.calibration_table(np.array([0.01, 0.02]), np.array([0, 0]))

        self.assertEqual(table[0]["predicted"], 1.5)
        self.assertAlmostEqual(MODULE.report_calibration(table), 1.5)

    def test_reports_proper_scoring_rules_and_discrimination(self) -> None:
        metrics = MODULE.quality_metrics(np.array([0.1, 0.9]), np.array([0, 1]))

        self.assertAlmostEqual(metrics["brier"], 0.01)
        self.assertAlmostEqual(metrics["logLoss"], -np.log(0.9))
        self.assertEqual(metrics["rocAuc"], 1.0)

    def test_serialized_gradient_trees_reproduce_sklearn_probabilities(self) -> None:
        matrix = np.arange(200, dtype=float).reshape(-1, 1)
        labels = (matrix[:, 0] >= 100).astype(int)
        model = MODULE.fit_tree(matrix, labels)
        serialized = MODULE.serialize_hist(model)

        np.testing.assert_allclose(
            MODULE.predict_serialized(serialized, matrix),
            model.predict_proba(matrix)[:, 1],
            rtol=0,
            atol=1e-12,
        )

    def test_transfer_model_is_monotone_along_the_buffer(self) -> None:
        """More planned buffer must never lower P(hold), even against noise.

        Trains on noisy synthetic data whose local inversions an unconstrained
        fit would learn, then walks a realistic ray - gap, slack against the
        feeder p90 and log slack rising together - and asserts the fitted
        probability never falls.
        """
        rng = np.random.default_rng(17)
        count = 4000
        gap = rng.uniform(5, 90, count)
        p90 = 12.0
        slack = gap - MODULE.MIN_TRANSFER_MINUTES
        matrix = np.column_stack(
            [
                np.full(count, 80.0),
                np.full(count, p90),
                np.full(count, 2.0),
                np.full(count, 85.0),
                np.full(count, 2.0),
                gap,
                slack - p90,
                np.log1p(np.maximum(0.0, slack)),
                rng.integers(0, 24, count).astype(float),
                rng.integers(0, 2, count).astype(float),
            ]
        )
        noisy = 1 / (1 + np.exp(-(slack - p90) / 6)) + rng.normal(0, 0.35, count)
        labels = (noisy > 0.5).astype(int)
        model = MODULE.fit_tree(matrix, labels, MODULE.TRANSFER_MONOTONE)

        ray_gap = np.linspace(5, 90, 200)
        ray_slack = ray_gap - MODULE.MIN_TRANSFER_MINUTES
        ray = np.column_stack(
            [
                np.full(200, 80.0),
                np.full(200, p90),
                np.full(200, 2.0),
                np.full(200, 85.0),
                np.full(200, 2.0),
                ray_gap,
                ray_slack - p90,
                np.log1p(np.maximum(0.0, ray_slack)),
                np.full(200, 9.0),
                np.zeros(200),
            ]
        )
        probabilities = model.predict_proba(ray)[:, 1]
        self.assertTrue(np.all(np.diff(probabilities) >= -1e-12))

    def test_uses_all_complete_timetable_years_except_validation_and_december(
        self,
    ) -> None:
        months = [
            "2024-07",
            "2024-08",
            "2024-09",
            "2024-10",
            "2024-11",
            "2024-12",
            "2025-01",
            "2025-02",
            "2025-03",
            "2025-04",
            "2025-05",
            "2025-06",
            "2025-07",
            "2025-08",
            "2025-09",
            "2025-10",
            "2025-11",
            "2025-12",
            "2026-01",
            "2026-02",
            "2026-03",
            "2026-04",
            "2026-05",
            "2026-06",
            "2026-07",
        ]

        windows, calibration, holdout = MODULE.split_months(
            months, current_first="2026-01", holdout_count=2
        )

        self.assertEqual(
            windows[0], ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"]
        )
        self.assertEqual(
            windows[1],
            [
                "2025-01",
                "2025-02",
                "2025-03",
                "2025-04",
                "2025-05",
                "2025-09",
                "2025-10",
                "2025-11",
            ],
        )
        self.assertEqual(
            windows[2], ["2024-07", "2024-08", "2024-09", "2024-10", "2024-11"]
        )
        self.assertEqual(calibration, ["2025-06", "2025-07", "2025-08"])
        self.assertEqual(holdout, ["2026-06", "2026-07"])
        fitted_months = [month for window in windows for month in window]
        self.assertNotIn("2024-12", fitted_months)
        self.assertNotIn("2025-12", fitted_months)
        self.assertEqual(
            MODULE.feature_months_before(windows[1], calibration),
            ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05"],
        )

    def test_recent_calibration_holds_the_last_pre_holdout_months_out_of_the_fit(
        self,
    ) -> None:
        months = RECENT_MONTHS

        windows, calibration, holdout = MODULE.split_months(
            MODULE.months_through(months, "2026-09"),
            current_first="2026-01",
            holdout_count=2,
            calibration_mode="recent",
        )

        self.assertEqual(windows[0], [f"2026-{month:02d}" for month in range(1, 6)])
        self.assertEqual(calibration, ["2026-06", "2026-07"])
        self.assertEqual(holdout, ["2026-08", "2026-09"])
        # The previous summer is no longer reserved and joins its year's fit.
        self.assertEqual(
            windows[1], [f"2025-{month:02d}" for month in range(1, 12)]
        )
        fitted_months = {month for window in windows for month in window}
        self.assertFalse(fitted_months & (set(calibration) | set(holdout)))
        self.assertEqual(
            MODULE.feature_months_before(windows[0], calibration), windows[0]
        )
        with self.assertRaises(ValueError):
            MODULE.split_months(
                months[:-7], "2026-01", 2, calibration_mode="recent"
            )
        with self.assertRaises(ValueError):
            MODULE.split_months(months, "2026-01", 2, calibration_mode="latest")

    def test_monthly_calibration_reserves_the_previous_year_without_december(
        self,
    ) -> None:
        windows, calibration, holdout = MODULE.split_months(
            RECENT_MONTHS, "2026-01", 2, calibration_mode="monthly"
        )
        self.assertEqual(holdout, ["2026-10", "2026-11"])
        self.assertEqual(calibration, [f"2025-{month:02d}" for month in range(1, 12)])
        self.assertEqual(windows[0], [f"2026-{month:02d}" for month in range(1, 10)])
        # 2025 calibrates only; 2024 still fits.
        self.assertEqual(windows[1], [f"2024-{month:02d}" for month in range(7, 12)])
        fitted = {month for window in windows for month in window}
        self.assertFalse(fitted & set(calibration))
        with self.assertRaisesRegex(ValueError, "too few months"):
            MODULE.split_months(
                ["2025-11", *RECENT_MONTHS[-11:]], "2026-01", 2, calibration_mode="monthly"
            )

    def test_older_year_calibration_keeps_the_previous_year_in_the_fit(self) -> None:
        windows, calibration, holdout = MODULE.split_months(
            RECENT_MONTHS, "2026-01", 2, calibration_mode="monthly-older-year"
        )
        self.assertEqual(holdout, ["2026-10", "2026-11"])
        self.assertEqual(calibration, [f"2024-{month:02d}" for month in range(7, 12)])
        # All of 2025 fits, its summer included; 2024 only calibrates.
        self.assertEqual(windows[1], [f"2025-{month:02d}" for month in range(1, 12)])
        self.assertEqual(len(windows), 2)

    def test_artifact_corrections_pick_the_travel_month_and_fall_back_to_pooled(
        self,
    ) -> None:
        promotion = importlib.import_module(MODULE.artifact_scores.__module__)
        scores = np.array([0.5, 0.5, 0.5])
        months = np.array(["2026-10", "2026-11", "2026-12"], dtype=object)
        payload = {
            "korrektur": {
                "umstieg": {"skalierung": 1.0, "verschiebung": 0.0},
                "ankunft": {"skalierung": 1.0, "verschiebung": 1.0},
            },
            "korrekturNachMonat": {
                "10": {
                    "umstieg": {"skalierung": 1.0, "verschiebung": 0.0},
                    "ankunft": {"skalierung": 1.0, "verschiebung": -1.0},
                },
            },
        }
        sigmoid = lambda value: 1 / (1 + np.exp(-value))  # noqa: E731
        corrected = promotion.corrected_scores(scores, months, payload, "ankunft")
        np.testing.assert_allclose(corrected, [sigmoid(-1), sigmoid(1), sigmoid(1)])
        np.testing.assert_allclose(
            promotion.corrected_scores(scores, months, {}, "ankunft"), scores
        )
        self.assertIn("korrekturNachMonat", MODULE.model_content(payload))

    def test_monthly_correction_payload_lists_every_calibrated_month(self) -> None:
        correction = {
            "umstieg": (0.9, 0.1),
            "ankunft": (1.0, -0.2),
            "monate": {
                "11": {"umstieg": (0.8, 0.3), "ankunft": (1.1, -0.1)},
                "01": {"umstieg": (0.95, 0.0), "ankunft": (1.0, 0.0)},
            },
        }
        payload = MODULE.correction_payload(correction)
        self.assertEqual(list(payload["korrekturNachMonat"]), ["01", "11"])
        self.assertEqual(
            payload["korrekturNachMonat"]["11"]["umstieg"],
            {"skalierung": 0.8, "verschiebung": 0.3},
        )
        self.assertEqual(
            payload["korrektur"]["ankunft"], {"skalierung": 1.0, "verschiebung": -0.2}
        )
        self.assertNotIn("korrekturNachMonat", MODULE.correction_payload(
            {"umstieg": (1.0, 0.0), "ankunft": (1.0, 0.0)}
        ))

    def test_default_calibration_keeps_the_previous_summer_configuration(
        self,
    ) -> None:
        self.assertEqual(MODULE.months_through(RECENT_MONTHS, None), RECENT_MONTHS)
        self.assertEqual(
            MODULE.split_months(RECENT_MONTHS, "2026-01", 2),
            MODULE.split_months(RECENT_MONTHS, "2026-01", 2, "previous-summer"),
        )
        arguments = ["fit.py"]
        with patch.object(sys, "argv", arguments):
            parsed = MODULE.parse_arguments()
        self.assertEqual(parsed.calibration, "previous-summer")
        self.assertIsNone(parsed.through)

        with patch.object(MODULE, "datetime", FixedNow):
            plan = MODULE.plan_months(RECENT_MONTHS, 2, previous_year=True)
            current_only = MODULE.plan_months(RECENT_MONTHS, 2, previous_year=False)
        self.assertEqual(plan.calibration_mode, "previous-summer")
        self.assertEqual(plan.calibration, ["2025-06", "2025-07", "2025-08"])
        self.assertEqual(plan.training, [f"2026-{month:02d}" for month in range(1, 10)])
        self.assertEqual(plan.holdout, ["2026-10", "2026-11"])
        # The shipped feature table and the correction features are what they were.
        self.assertEqual(plan.feature_months, plan.training)
        self.assertIs(plan.calibration_feature_window, plan.windows[1])
        self.assertEqual(current_only.windows, [plan.training])
        self.assertEqual(current_only.calibration, [])

    def test_recent_month_plan_ships_features_through_the_calibration_slice(
        self,
    ) -> None:
        with patch.object(MODULE, "datetime", FixedNow):
            plan = MODULE.plan_months(
                RECENT_MONTHS, 2, previous_year=False, calibration_mode="recent"
            )
        self.assertEqual(plan.training, [f"2026-{month:02d}" for month in range(1, 8)])
        self.assertEqual(plan.calibration, ["2026-08", "2026-09"])
        self.assertEqual(plan.feature_months, [f"2026-{month:02d}" for month in range(1, 10)])
        self.assertIs(plan.calibration_feature_window, plan.windows[0])
        self.assertEqual(len(plan.windows), 1)

    def test_rejects_a_cache_that_does_not_cover_the_requested_window(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            connection = duckdb.connect(str(cache))
            connection.execute("CREATE TABLE stops(month VARCHAR)")
            connection.execute("INSERT INTO stops VALUES ('2026-06')")
            connection.close()

            with self.assertRaisesRegex(
                SystemExit, "does not contain the requested months"
            ):
                MODULE.open_window(cache, ["2026-06", "2026-07"])

    def test_loads_split_arrival_and_departure_cancellations(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "data-test.parquet"
            writer = duckdb.connect()
            writer.execute(
                """COPY (
                    SELECT * FROM (VALUES
                        ('8000105', 'ICE', '100', TIMESTAMP '2026-07-01 08:00:00',
                            TIMESTAMP '2026-07-01 08:04:00', TIMESTAMP '2026-07-01 08:05:00',
                            TIMESTAMP '2026-07-01 08:09:00', true, false, 'ride-1', 1,
                            'ride-1-2607010800-1'),
                        ('8000261', 'ICE', '100', TIMESTAMP '2026-07-01 12:00:00',
                            TIMESTAMP '2026-07-01 12:02:00', TIMESTAMP '2026-07-01 12:05:00',
                            TIMESTAMP '2026-07-01 12:07:00', false, false, 'ride-1', 2,
                            'ride-1-2607010800-2')
                    ) AS source(
                        eva, train_type, train_number, arrival_planned_time,
                        arrival_change_time, departure_planned_time,
                        departure_change_time, arrival_is_canceled,
                        departure_is_canceled, train_line_ride_id,
                        train_line_station_num, id
                    )
                ) TO ? (FORMAT PARQUET)""",
                [str(source)],
            )
            writer.close()

            original_file = SOURCES.FILE
            SOURCES.FILE = str(Path(directory) / "data-%s.parquet")
            try:
                connection = MODULE.open_window(None, ["test"])
            finally:
                SOURCES.FILE = original_file

            self.assertEqual(
                connection.execute(
                    "SELECT is_canceled FROM stops ORDER BY seq"
                ).fetchall(),
                [(True,), (False,)],
            )

    def test_assembles_each_daily_train_run_once(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "data-test.parquet"
            writer = duckdb.connect()
            writer.execute(
                """COPY (
                    SELECT * FROM (VALUES
                        ('8000105', 'ICE', '100', TIMESTAMP '2026-07-01 08:00:00',
                            TIMESTAMP '2026-07-01 08:02:00', TIMESTAMP '2026-07-01 08:01:00',
                            TIMESTAMP '2026-07-01 08:03:00', false, false, 'feeder-line', 2,
                            'feeder-line-2607010800-2'),
                        ('8000105', 'ICE', '200', TIMESTAMP '2026-07-01 08:14:00',
                            TIMESTAMP '2026-07-01 08:14:00', TIMESTAMP '2026-07-01 08:15:00',
                            TIMESTAMP '2026-07-01 08:16:00', false, false, 'connector-line', 1,
                            'connector-line-2607010815-1'),
                        ('8000207', 'ICE', '200', TIMESTAMP '2026-07-01 09:00:00',
                            TIMESTAMP '2026-07-01 09:03:00', TIMESTAMP '2026-07-01 09:01:00',
                            TIMESTAMP '2026-07-01 09:04:00', false, false, 'connector-line', 2,
                            'connector-line-2607010815-2'),
                        ('8000261', 'ICE', '200', TIMESTAMP '2026-07-01 10:00:00',
                            TIMESTAMP '2026-07-01 10:04:00', TIMESTAMP '2026-07-01 10:01:00',
                            TIMESTAMP '2026-07-01 10:05:00', false, false, 'connector-line', 3,
                            'connector-line-2607010815-3'),
                        ('8000105', 'ICE', '100', TIMESTAMP '2026-07-02 08:00:00',
                            TIMESTAMP '2026-07-02 08:20:00', TIMESTAMP '2026-07-02 08:01:00',
                            TIMESTAMP '2026-07-02 08:21:00', false, false, 'feeder-line', 2,
                            'feeder-line-2607020800-2'),
                        ('8000105', 'ICE', '200', TIMESTAMP '2026-07-02 08:14:00',
                            TIMESTAMP '2026-07-02 08:14:00', TIMESTAMP '2026-07-02 08:15:00',
                            TIMESTAMP '2026-07-02 08:16:00', false, false, 'connector-line', 1,
                            'connector-line-2607020815-1'),
                        ('8000207', 'ICE', '200', TIMESTAMP '2026-07-02 09:00:00',
                            TIMESTAMP '2026-07-02 09:15:00', TIMESTAMP '2026-07-02 09:01:00',
                            TIMESTAMP '2026-07-02 09:16:00', false, false, 'connector-line', 2,
                            'connector-line-2607020815-2'),
                        ('8000261', 'ICE', '200', TIMESTAMP '2026-07-02 10:00:00',
                            TIMESTAMP '2026-07-02 10:20:00', TIMESTAMP '2026-07-02 10:01:00',
                            TIMESTAMP '2026-07-02 10:21:00', false, false, 'connector-line', 3,
                            'connector-line-2607020815-3')
                    ) AS source(
                        eva, train_type, train_number, arrival_planned_time,
                        arrival_change_time, departure_planned_time,
                        departure_change_time, arrival_is_canceled,
                        departure_is_canceled, train_line_ride_id,
                        train_line_station_num, id
                    )
                ) TO ? (FORMAT PARQUET)""",
                [str(source)],
            )
            writer.close()

            original_file = SOURCES.FILE
            original_minimum = FEATURES.MIN_OBSERVATIONS
            original_hub_minimum = FEATURES.HUB_MIN_LONG_DISTANCE_STOPS
            original_sample = FEATURES.MAX_FIT_ROWS
            SOURCES.FILE = str(Path(directory) / "data-%s.parquet")
            FEATURES.MIN_OBSERVATIONS = 1
            FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = 1
            FEATURES.MAX_FIT_ROWS = 100
            try:
                connection = MODULE.open_window(None, ["test"])
                MODULE.build_feature_table(connection, ["test"])
                rows = MODULE.journey_rows(connection, ["test"], 5)
            finally:
                SOURCES.FILE = original_file
                FEATURES.MIN_OBSERVATIONS = original_minimum
                FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = original_hub_minimum
                FEATURES.MAX_FIT_ROWS = original_sample

            self.assertEqual(len(rows["held"]), 2)
            self.assertEqual(sorted(rows["held"].astype(int).tolist()), [0, 1])
            self.assertEqual(sorted(rows["on_time"].astype(int).tolist()), [0, 1])
            self.assertEqual(sorted(rows["dest_delay"].astype(int).tolist()), [3, 20])
            self.assertEqual(
                sorted(rows["dest_ar_median"].astype(int).tolist()), [9, 12]
            )
            self.assertEqual(
                sorted(rows["planned_duration"].astype(int).tolist()), [45, 105]
            )
            self.assertEqual(rows["arrival_cancelled"].astype(int).tolist(), [0, 0])
            self.assertIn("8000207", rows["relation_destination_eva"].tolist())
            direct_rows = MODULE.arrival_segment_rows(connection, ["test"], 100)
            self.assertEqual(len(direct_rows["dest_delay"]), 2)
            self.assertTrue(
                all(
                    origin != destination
                    for origin, destination in zip(
                        direct_rows["relation_origin_eva"],
                        direct_rows["relation_destination_eva"],
                        strict=True,
                    )
                )
            )
            self.assertNotIn("held", direct_rows)
            feeder_p90 = connection.execute(
                "SELECT ar_p90 FROM features WHERE lookup_key = 'ICE100'"
            ).fetchone()[0]
            self.assertEqual(feeder_p90, 18)

            # The app falls back from a missing train row to the category at
            # that station. Evaluation must cover that same population rather
            # than quietly keeping only the best-measured individual trains.
            connection.execute(
                "DELETE FROM features WHERE lookup_key NOT IN ('ICE', 'IC', 'EC')"
            )
            fallback_rows = MODULE.journey_rows(connection, ["test"], 5)
            self.assertEqual(len(fallback_rows["held"]), 2)

            # Regional rows are keyed by station in the shipped table; their
            # fare-API categories do not match the source dataset's categories.
            connection.execute(
                "UPDATE stops SET train_type = 'RE' WHERE train_number = '200'"
            )
            FEATURES.MIN_OBSERVATIONS = 1
            FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = 1
            try:
                MODULE.build_feature_table(connection, ["test"])
            finally:
                FEATURES.MIN_OBSERVATIONS = original_minimum
                FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = original_hub_minimum
            connection.execute(
                "DELETE FROM features WHERE lookup_key IN ('RE200', 'RE')"
            )
            regional_rows = MODULE.journey_rows(connection, ["test"], 5)
            self.assertEqual(len(regional_rows["held"]), 2)

            original_feeder_sample = getattr(FEATURES, "MAX_FEEDER_ROWS", None)
            FEATURES.MAX_FEEDER_ROWS = 1
            try:
                sampled_rows = MODULE.journey_rows(connection, ["test"], 5)
            finally:
                if original_feeder_sample is None:
                    del FEATURES.MAX_FEEDER_ROWS
                else:
                    FEATURES.MAX_FEEDER_ROWS = original_feeder_sample
            self.assertEqual(len(sampled_rows["held"]), 1)

    def test_regional_feeders_join_the_fit_and_unscoreable_categories_do_not(
        self,
    ) -> None:
        """The app scores an RE feeder via the regional layer; an RJ never.

        `walk()` in delay-table.ts refuses the regional fallback for every
        LONG_DISTANCE category, and the dataset has train rows only for
        ICE/IC/EC - so an RJ feeder is unscoreable on the device and may not
        train the model either, while the RE feeder must.
        """
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "data-test.parquet"
            writer = duckdb.connect()
            writer.execute(
                """COPY (
                    SELECT * FROM (VALUES
                        ('8000105', 'RE', '4711', TIMESTAMP '2026-07-01 08:00:00',
                            TIMESTAMP '2026-07-01 08:02:00', TIMESTAMP '2026-07-01 08:03:00',
                            TIMESTAMP '2026-07-01 08:05:00', false, false, 're-line', 2,
                            're-line-2607010800-2'),
                        ('8000105', 'RJ', '63', TIMESTAMP '2026-07-01 08:01:00',
                            TIMESTAMP '2026-07-01 08:02:00', TIMESTAMP '2026-07-01 08:04:00',
                            TIMESTAMP '2026-07-01 08:06:00', false, false, 'rj-line', 2,
                            'rj-line-2607010801-2'),
                        ('8000105', 'ICE', '200', TIMESTAMP '2026-07-01 08:10:00',
                            TIMESTAMP '2026-07-01 08:10:00', TIMESTAMP '2026-07-01 08:15:00',
                            TIMESTAMP '2026-07-01 08:16:00', false, false, 'connector-line', 1,
                            'connector-line-2607010815-1'),
                        ('8000261', 'ICE', '200', TIMESTAMP '2026-07-01 10:00:00',
                            TIMESTAMP '2026-07-01 10:04:00', TIMESTAMP '2026-07-01 10:01:00',
                            TIMESTAMP '2026-07-01 10:05:00', false, false, 'connector-line', 2,
                            'connector-line-2607010815-2')
                    ) AS source(
                        eva, train_type, train_number, arrival_planned_time,
                        arrival_change_time, departure_planned_time,
                        departure_change_time, arrival_is_canceled,
                        departure_is_canceled, train_line_ride_id,
                        train_line_station_num, id
                    )
                ) TO ? (FORMAT PARQUET)""",
                [str(source)],
            )
            writer.close()

            original_file = SOURCES.FILE
            original_minimum = FEATURES.MIN_OBSERVATIONS
            original_hub_minimum = FEATURES.HUB_MIN_LONG_DISTANCE_STOPS
            SOURCES.FILE = str(Path(directory) / "data-%s.parquet")
            FEATURES.MIN_OBSERVATIONS = 1
            FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = 1
            try:
                connection = MODULE.open_window(None, ["test"])
                MODULE.build_feature_table(connection, ["test"])
                rows = MODULE.journey_rows(connection, ["test"], 5)
            finally:
                SOURCES.FILE = original_file
                FEATURES.MIN_OBSERVATIONS = original_minimum
                FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = original_hub_minimum

            # Exactly the RE -> ICE journey: the RJ pair is dropped for want of
            # features, exactly as the app cannot score it.
            self.assertEqual(len(rows["held"]), 1)
            self.assertEqual(rows["feeder_regional"].astype(int).tolist(), [1])
            regional_row = connection.execute(
                "SELECT ar_punct FROM features WHERE lookup_key = '*' "
                "AND eva = '8000105'"
            ).fetchone()
            self.assertIsNotNone(regional_row)
            self.assertEqual(int(rows["feeder_ar_punct"][0]), regional_row[0])

    def test_transfer_clock_is_the_connector_departure(self) -> None:
        """Training must read the clock the app supplies at serve time.

        `score.ts` feeds the transfer model the CONNECTOR departure hour and
        weekday and the arrival model the FINAL arrival - a feeder arriving
        23:50 Friday with a connector leaving 00:20 Saturday must train as
        hour 0 and weekend, not as hour 23 on a weekday.
        """
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory) / "data-test.parquet"
            writer = duckdb.connect()
            writer.execute(
                """COPY (
                    SELECT * FROM (VALUES
                        ('8000105', 'ICE', '100', TIMESTAMP '2026-07-03 23:50:00',
                            TIMESTAMP '2026-07-03 23:52:00', TIMESTAMP '2026-07-03 23:53:00',
                            TIMESTAMP '2026-07-03 23:55:00', false, false, 'feeder-line', 2,
                            'feeder-line-2607032350-2'),
                        ('8000105', 'ICE', '200', TIMESTAMP '2026-07-04 00:15:00',
                            TIMESTAMP '2026-07-04 00:15:00', TIMESTAMP '2026-07-04 00:20:00',
                            TIMESTAMP '2026-07-04 00:21:00', false, false, 'connector-line', 1,
                            'connector-line-2607040020-1'),
                        ('8000261', 'ICE', '200', TIMESTAMP '2026-07-04 05:00:00',
                            TIMESTAMP '2026-07-04 05:04:00', TIMESTAMP '2026-07-04 05:01:00',
                            TIMESTAMP '2026-07-04 05:05:00', false, false, 'connector-line', 2,
                            'connector-line-2607040020-2')
                    ) AS source(
                        eva, train_type, train_number, arrival_planned_time,
                        arrival_change_time, departure_planned_time,
                        departure_change_time, arrival_is_canceled,
                        departure_is_canceled, train_line_ride_id,
                        train_line_station_num, id
                    )
                ) TO ? (FORMAT PARQUET)""",
                [str(source)],
            )
            writer.close()

            original_file = SOURCES.FILE
            original_minimum = FEATURES.MIN_OBSERVATIONS
            original_hub_minimum = FEATURES.HUB_MIN_LONG_DISTANCE_STOPS
            SOURCES.FILE = str(Path(directory) / "data-%s.parquet")
            FEATURES.MIN_OBSERVATIONS = 1
            FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = 1
            try:
                connection = MODULE.open_window(None, ["test"])
                MODULE.build_feature_table(connection, ["test"])
                rows = MODULE.journey_rows(connection, ["test"], 5)
            finally:
                SOURCES.FILE = original_file
                FEATURES.MIN_OBSERVATIONS = original_minimum
                FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = original_hub_minimum

            self.assertEqual(len(rows["held"]), 1)
            # Saturday 00:20 departure: hour 0, weekend - not Friday 23:50.
            self.assertEqual(int(rows["conn_hour"][0]), 0)
            self.assertEqual(int(rows["conn_weekend"][0]), 1)
            # The arrival model reads the FINAL arrival at 05:00 Saturday.
            self.assertEqual(int(rows["dest_hour"][0]), 5)
            self.assertEqual(int(rows["dest_weekend"][0]), 1)


class ArtifactContractTest(unittest.TestCase):
    def model(self, *, brier: float = 0.20, trained_through: str = "2026-05") -> dict:
        payload = {
            "von": "2025-01",
            "bis": trained_through,
            "zurueckgehalten": ["2026-06", "2026-07"],
            "mindestUmstiegMinuten": 5,
            "umstieg": {
                "verfahren": "hist-gradient",
                "merkmale": [],
                "basis": 0,
                "baeume": [],
            },
            "ankunft": {
                "verfahren": "hist-gradient",
                "merkmale": [],
                "basis": 0,
                "baeume": [],
            },
            "kalibrierung": [],
            "kalibrierungsfehler": 2.0,
            "spreizung": 70.0,
            "umstiegsbaender": 1.5,
            "qualitaet": {"brier": brier, "logLoss": 0.60, "rocAuc": 0.72},
        }
        return payload

    def test_manifest_pins_sources_dependencies_and_model_hash(self) -> None:
        payload = self.model()
        sources = {
            "2026-05": MODULE.SourceFile(
                month="2026-05",
                revision="abc123",
                sha256="f" * 64,
                size=1234,
                download_sha256="f" * 64,
                row_count=10,
                row_hash="123456",
            )
        }

        MODULE.attach_manifest(
            payload,
            sources=sources,
            loaded_months=["2026-05"],
            dependencies={"python": "3.13.15", "scikit-learn": "1.9.0"},
        )

        manifest = payload["manifest"]
        self.assertEqual(manifest["schemaVersion"], 2)
        self.assertEqual(manifest["data"]["files"][0]["sha256"], "f" * 64)
        self.assertEqual(manifest["dependencies"]["scikit-learn"], "1.9.0")
        self.assertEqual(manifest["staleAfter"], "2026-09-01")
        self.assertTrue(MODULE.verify_model_hash(payload))

        payload["umstieg"]["basis"] = 0.5
        self.assertFalse(MODULE.verify_model_hash(payload))

    def test_cached_source_provenance_detects_transformed_row_tampering(self) -> None:
        connection = duckdb.connect()
        connection.execute(
            "CREATE TABLE stops(eva VARCHAR, train_type VARCHAR, train_number VARCHAR, "
            "ar_delay INT, dp_delay INT, is_canceled BOOLEAN, ride VARCHAR, seq INT, "
            "ap TIMESTAMP, dp TIMESTAMP, ac TIMESTAMP, dc TIMESTAMP, month VARCHAR)"
        )
        connection.execute(
            "INSERT INTO stops VALUES ('1', 'ICE', '1', 0, 0, false, 'r', 1, "
            "TIMESTAMP '2026-05-01', TIMESTAMP '2026-05-01', "
            "TIMESTAMP '2026-05-01', TIMESTAMP '2026-05-01', '2026-05')"
        )
        count, row_hash = MODULE.cache_month_fingerprint(connection, "2026-05")
        connection.execute(
            "CREATE TABLE cache_sources(month VARCHAR, revision VARCHAR, sha256 VARCHAR, "
            "size BIGINT, download_sha256 VARCHAR, row_count BIGINT, row_hash VARCHAR)"
        )
        connection.execute(
            "INSERT INTO cache_sources VALUES ('2026-05', 'revision', ?, 1, ?, ?, ?)",
            ["f" * 64, "f" * 64, count, row_hash],
        )
        self.assertIn("2026-05", MODULE.cached_sources(connection, ["2026-05"]))

        connection.execute("UPDATE stops SET ar_delay = 99")
        with self.assertRaisesRegex(SystemExit, "content fingerprint changed"):
            MODULE.cached_sources(connection, ["2026-05"])

    def test_downloaded_source_bytes_must_match_lfs_sha256(self) -> None:
        verified = b"verified parquet bytes"
        source = MODULE.SourceFile(
            month="2026-05",
            revision="revision",
            sha256=hashlib.sha256(verified).hexdigest(),
            size=len(verified),
        )
        with tempfile.TemporaryDirectory() as directory:
            with patch.object(
                MODULE.DOWNLOAD_OPENER, "open", return_value=io.BytesIO(verified)
            ):
                path, digest = MODULE.download_verified_source(source, Path(directory))
            self.assertEqual(path.read_bytes(), verified)
            self.assertEqual(digest, source.sha256)
            path.write_bytes(b"x" * len(verified))
            with self.assertRaisesRegex(SystemExit, "SHA-256 mismatch"):
                MODULE.download_verified_source(source, Path(directory))

        with (
            tempfile.TemporaryDirectory() as directory,
            patch.object(
                MODULE.DOWNLOAD_OPENER,
                "open",
                return_value=io.BytesIO(b"x" * len(verified)),
            ),
            self.assertRaisesRegex(SystemExit, "SHA-256 mismatch"),
        ):
            MODULE.download_verified_source(source, Path(directory))

    def test_downloads_refuse_every_scheme_but_https(self) -> None:
        # Built from parts: the refused URLs are inputs here, never fetched.
        for scheme in ("file", "http", "ftp"):
            url = urllib.parse.urlunsplit(
                (scheme, "example.invalid", "/data.parquet", "", "")
            )
            with (
                self.subTest(url=url),
                patch.object(MODULE.DOWNLOAD_OPENER, "open") as opener,
                self.assertRaisesRegex(ValueError, "non-HTTPS"),
            ):
                MODULE.open_https(url, timeout=1)
            opener.assert_not_called()

    def test_promotion_gates_compare_candidate_and_baseline_on_same_rows(self) -> None:
        candidate = {
            "brier": 0.1999,
            "logLoss": 0.599,
            "rocAuc": 0.721,
            "calibrationError": 2.1,
            "worstTransferBand": 1.6,
        }
        baseline = {
            "brier": 0.20,
            "logLoss": 0.60,
            "rocAuc": 0.72,
            "calibrationError": 2.0,
            "worstTransferBand": 1.5,
        }

        report = MODULE.promotion_report(
            candidate,
            baseline,
            MODULE.PromotionEvidence(
                candidate_through="2026-06",
                baseline_through="2026-05",
                artifact_bytes=400_000,
            ),
        )

        self.assertTrue(report["eligible"])
        self.assertEqual(report["evaluationProtocol"], "same-holdout")
        self.assertTrue(all(gate["passed"] for gate in report["gates"]))

    def test_promotion_rejects_regression_oversize_and_non_new_candidate(self) -> None:
        candidate = {
            "brier": 0.205,
            "logLoss": 0.62,
            "rocAuc": 0.70,
            "calibrationError": 4.0,
            "worstTransferBand": 4.0,
        }
        baseline = {
            "brier": 0.20,
            "logLoss": 0.60,
            "rocAuc": 0.72,
            "calibrationError": 2.0,
            "worstTransferBand": 1.5,
        }

        report = MODULE.promotion_report(
            candidate,
            baseline,
            MODULE.PromotionEvidence(
                candidate_through="2026-05",
                baseline_through="2026-05",
                artifact_bytes=700_000,
            ),
        )

        self.assertFalse(report["eligible"])
        failed = {gate["name"] for gate in report["gates"] if not gate["passed"]}
        self.assertIn("new-training-data", failed)
        self.assertIn("brier-regression", failed)
        self.assertIn("artifact-size", failed)

    def test_identical_model_can_receive_its_first_verified_manifest(self) -> None:
        metrics = {
            "brier": 0.20,
            "logLoss": 0.60,
            "rocAuc": 0.72,
            "calibrationError": 2.0,
            "worstTransferBand": 1.5,
        }

        report = MODULE.promotion_report(
            metrics,
            metrics,
            MODULE.PromotionEvidence(
                candidate_through="2026-05",
                baseline_through="2026-05",
                artifact_bytes=400_000,
                same_model=True,
                baseline_has_manifest=False,
            ),
        )

        self.assertTrue(report["eligible"])

    def test_improved_model_can_make_first_verified_manifest_migration(self) -> None:
        baseline = {
            "brier": 0.20,
            "logLoss": 0.60,
            "rocAuc": 0.72,
            "calibrationError": 2.0,
            "worstTransferBand": 1.5,
        }
        candidate = {**baseline, "brier": 0.199, "logLoss": 0.599}

        report = MODULE.promotion_report(
            candidate,
            baseline,
            MODULE.PromotionEvidence(
                candidate_through="2026-05",
                baseline_through="2026-05",
                artifact_bytes=400_000,
                same_model=False,
                baseline_has_manifest=False,
            ),
        )

        self.assertTrue(report["eligible"])

    def test_candidate_is_written_without_touching_production(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            candidate = root / "candidate.json"
            production = root / "production.json"
            production.write_text('{"sentinel":true}', encoding="utf8")

            MODULE.write_candidate(self.model(), candidate)

            self.assertEqual(json.loads(production.read_text()), {"sentinel": True})
            self.assertEqual(json.loads(candidate.read_text())["bis"], "2026-05")


if __name__ == "__main__":
    unittest.main()
