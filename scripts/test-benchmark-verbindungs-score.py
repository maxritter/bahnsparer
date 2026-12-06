import contextlib
import importlib
import importlib.util
import io
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np
from sklearn.dummy import DummyClassifier
from threadpoolctl import threadpool_limits

SCRIPT = Path(__file__).with_name("benchmark-verbindungs-score.py")
SPEC = importlib.util.spec_from_file_location("benchmark_verbindungs_score", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class BenchmarkPopulationTest(unittest.TestCase):
    def test_uses_direct_segments_for_the_arrival_training_population(self) -> None:
        journeys = {"held": object()}
        direct = {"on_time": object()}
        connection = object()
        with (
            patch.object(MODULE.FIT, "build_feature_table") as build,
            patch.object(MODULE.FIT, "journey_rows", return_value=journeys) as journey_rows,
            patch.object(
                MODULE.FIT, "arrival_segment_rows", return_value=direct
            ) as arrival_rows,
        ):
            result = MODULE.populations(connection, ["2025-01"], ["2025-07"])

        self.assertEqual(result, (journeys, direct))
        build.assert_called_once_with(connection, ["2025-01"])
        journey_rows.assert_called_once_with(
            connection, ["2025-07"], MODULE.FIT.MIN_TRANSFER_MINUTES
        )
        arrival_rows.assert_called_once_with(connection, ["2025-07"])

    def test_seasonal_features_use_the_clock_available_on_each_population(self) -> None:
        journey_hour, _journey_month = MODULE.seasonal(
            {"month": np.array(["2025-07"]), "conn_hour": np.array([8])}
        )
        arrival_hour, _arrival_month = MODULE.seasonal(
            {"month": np.array(["2025-07"]), "dest_hour": np.array([18])}
        )

        self.assertFalse(np.array_equal(journey_hour, arrival_hour))

    def test_seasonal_features_encode_the_cycle_so_december_neighbours_january(
        self,
    ) -> None:
        hour, month = MODULE.seasonal(
            {
                "month": np.array(["2025-01", "2025-07", "2025-12"]),
                "conn_hour": np.array([0, 12, 23]),
            }
        )

        np.testing.assert_allclose(month[0], [0.0, 1.0], atol=1e-12)
        np.testing.assert_allclose(month[1], [0.0, -1.0], atol=1e-12)
        january_to_december = np.linalg.norm(month[0] - month[2])
        january_to_july = np.linalg.norm(month[0] - month[1])
        self.assertLess(january_to_december, january_to_july)
        np.testing.assert_allclose(hour[0], [0.0, 1.0], atol=1e-12)
        np.testing.assert_allclose(hour[1], [0.0, -1.0], atol=1e-12)
        np.testing.assert_allclose(np.hypot(hour[:, 0], hour[:, 1]), 1.0)


def synthetic_rows(count: int, seed: int) -> dict[str, np.ndarray]:
    """Journey-shaped rows that also serve as direct-arrival rows."""
    rng = np.random.default_rng(seed)
    gap = rng.integers(5, 60, count).astype(float)
    p90 = rng.uniform(5, 25, count)
    punct = rng.uniform(60, 99, count)
    held = rng.uniform(size=count) < 1 / (1 + np.exp(-(gap - 5 - p90) / 8))
    on_time = rng.uniform(size=count) < punct / 100
    return {
        "planned_gap": gap,
        "feeder_ar_p90": p90,
        "feeder_ar_punct": punct,
        "feeder_canc": rng.uniform(0, 4, count),
        "conn_dp_punct": rng.uniform(60, 99, count),
        "conn_canc": rng.uniform(0, 4, count),
        "conn_hour": rng.integers(0, 24, count),
        "conn_weekend": rng.integers(0, 2, count),
        "dest_ar_punct": punct,
        "dest_ar_p90": rng.uniform(5, 25, count),
        "dest_canc": rng.uniform(0, 4, count),
        "dest_hour": rng.integers(0, 24, count),
        "dest_weekend": rng.integers(0, 2, count),
        "held": held,
        "on_time": on_time,
        "month": np.array(["2025-07"] * count),
    }


class FeatureMatrixTest(unittest.TestCase):
    def test_base_matrices_are_the_production_fit_matrices(self) -> None:
        rows = synthetic_rows(30, 1)

        np.testing.assert_array_equal(
            MODULE.base_transfer(rows, 5), MODULE.FIT.transfer_matrix(rows, 5)
        )
        np.testing.assert_array_equal(
            MODULE.base_arrival(rows, 5), MODULE.FIT.arrival_matrix(rows)
        )

    def test_seasonal_transfer_swaps_in_cyclic_clock_and_buffer_bands(self) -> None:
        rows = synthetic_rows(60, 2)
        rows["planned_gap"] = np.array([5.0, 9.0, 10.0, 14.0, 15.0, 19.0, 20.0, 29.0, 30.0, 59.0] * 6)

        matrix = MODULE.seasonal_transfer(rows, 5)

        self.assertEqual(matrix.shape, (60, 8 + 2 + 1 + 2 + 4))
        bands = matrix[:10, -4:]
        self.assertEqual(
            bands.tolist(),
            [
                [1, 0, 0, 0],
                [1, 0, 0, 0],
                [0, 1, 0, 0],
                [0, 1, 0, 0],
                [0, 0, 1, 0],
                [0, 0, 1, 0],
                [0, 0, 0, 1],
                [0, 0, 0, 1],
                [0, 0, 0, 0],
                [0, 0, 0, 0],
            ],
        )
        base = MODULE.FIT.transfer_matrix(rows, 5)
        np.testing.assert_array_equal(matrix[:, :8], base[:, :8])
        # The raw hour column is replaced by sine/cosine, never kept beside them.
        self.assertFalse(np.any(np.all(matrix == base[:, [8]], axis=0)))

    def test_seasonal_arrival_keeps_the_arrival_columns_but_encodes_time(self) -> None:
        rows = synthetic_rows(20, 3)

        matrix = MODULE.seasonal_arrival(rows, 5)
        base = MODULE.FIT.arrival_matrix(rows)

        self.assertEqual(matrix.shape, (20, 3 + 2 + 1 + 2))
        np.testing.assert_array_equal(matrix[:, :3], base[:, :3])
        np.testing.assert_array_equal(matrix[:, 5], base[:, 4])


class CandidateDefinitionTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.threads = threadpool_limits(limits=1)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.threads.restore_original_limits()

    def test_every_candidate_builds_fresh_estimators_that_fit_and_predict(self) -> None:
        rows = synthetic_rows(300, 4)
        labels = rows["held"].astype(int)
        for candidate in MODULE.CANDIDATES:
            with self.subTest(candidate=candidate.name):
                first, second = candidate.estimator(), candidate.estimator()
                self.assertIsNot(first, second)
                if candidate.transfer_monotone:
                    first.set_params(monotonic_cst=list(candidate.transfer_monotone))
                matrix = candidate.transfer_matrix(rows, 5)
                first.fit(matrix, labels)
                probabilities = first.predict_proba(matrix)[:, 1]
                self.assertEqual(probabilities.shape, (300,))
                self.assertTrue(np.all((probabilities >= 0) & (probabilities <= 1)))

    def test_candidate_names_are_unique_and_the_floor_comes_first(self) -> None:
        names = [candidate.name for candidate in MODULE.CANDIDATES]

        self.assertEqual(len(names), len(set(names)))
        self.assertEqual(names[0], "linear")
        self.assertEqual(names[3], "hist-gradient")

    def test_only_the_large_candidate_constrains_the_transfer_buffer(self) -> None:
        constrained = {
            candidate.name: candidate.transfer_monotone
            for candidate in MODULE.CANDIDATES
            if candidate.transfer_monotone
        }

        self.assertEqual(
            constrained, {"hist-gradient-200x31": MODULE.FIT.TRANSFER_MONOTONE}
        )

    def test_large_gradient_boosting_reads_the_production_fit_constants(self) -> None:
        model = MODULE.gradient_boosting_large()

        self.assertEqual(model.max_iter, MODULE.FIT.TREE_MAX_ITER)
        self.assertEqual(model.max_leaf_nodes, MODULE.FIT.TREE_MAX_LEAF_NODES)
        self.assertEqual(model.learning_rate, MODULE.FIT.TREE_LEARNING_RATE)
        self.assertEqual(model.l2_regularization, MODULE.FIT.TREE_L2_REGULARIZATION)
        self.assertEqual(model.random_state, MODULE.FIT.TREE_RANDOM_STATE)

    def test_the_comparison_floor_keeps_the_frozen_shipped_configuration(self) -> None:
        model = MODULE.gradient_boosting()

        self.assertEqual(
            (model.max_iter, model.max_leaf_nodes, model.l2_regularization),
            (100, 15, 1),
        )

    def test_scaled_logistic_standardises_before_the_regression(self) -> None:
        pipeline = MODULE.scaled_logistic()

        self.assertEqual(
            [type(step).__name__ for _, step in pipeline.steps],
            ["StandardScaler", "LogisticRegression"],
        )
        self.assertEqual(MODULE.logistic().random_state, MODULE.LOGISTIC_RANDOM_STATE)


class BenchmarkMeasureTest(unittest.TestCase):
    def test_error_is_the_row_weighted_mean_absolute_calibration_gap(self) -> None:
        scores = np.array([0.05] * 100 + [0.95] * 100)
        labels = np.array([1] * 10 + [0] * 90 + [1] * 90 + [0] * 10)

        # Both bands are off by exactly five points.
        self.assertAlmostEqual(MODULE.error(scores, labels), 5.0)

    def test_error_agrees_with_the_production_calibration_gap(self) -> None:
        rows = synthetic_rows(2000, 5)
        scores = rows["feeder_ar_punct"] / 100
        labels = rows["held"].astype(int)

        self.assertAlmostEqual(
            MODULE.error(scores, labels),
            MODULE.FIT.weighted_calibration_gap(
                MODULE.FIT.calibration_table(scores, labels)
            ),
        )

    def test_worst_transfer_band_matches_the_production_transfer_report(self) -> None:
        rng = np.random.default_rng(6)
        count = 4000
        gaps = rng.integers(0, 45, count).astype(float)
        scores = rng.uniform(0.3, 0.9, count)
        labels = (rng.uniform(size=count) < scores - 0.05).astype(int)

        self.assertGreater(MODULE.worst_transfer_band(scores, labels, gaps), 0.0)
        self.assertAlmostEqual(
            MODULE.worst_transfer_band(scores, labels, gaps),
            MODULE_METRICS.evaluation_metrics(
                scores,
                np.ones(count),
                {"held": labels, "on_time": np.ones(count, dtype=int), "planned_gap": gaps},
            )["worstTransferBand"],
        )

    def test_worst_transfer_band_skips_bands_below_five_hundred_rows(self) -> None:
        gaps = np.array([5.0] * 499 + [12.0] * 600)
        scores = np.array([0.99] * 499 + [0.80] * 600)
        labels = np.array([0] * 499 + [1] * 480 + [0] * 120)

        self.assertAlmostEqual(MODULE.worst_transfer_band(scores, labels, gaps), 0.0)


MODULE_METRICS = importlib.import_module(MODULE.FIT.evaluation_metrics.__module__)


class BenchmarkMainTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        # Tiny fits spend their time spinning idle OpenMP workers otherwise;
        # the supervised production run is capped at a few threads as well.
        cls.threads = threadpool_limits(limits=1)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.threads.restore_original_limits()

    def fake_populations(self, calls: list[tuple[list[str], list[str]]]):
        def populations(_connection: object, feature_months: list[str], months: list[str]):
            calls.append((feature_months, months))
            seed = len(calls) * 13
            size = 240 if len(months) > 3 else 160
            return synthetic_rows(size, seed), synthetic_rows(size, seed + 1)

        return populations

    def run_main(
        self, *arguments: str, candidates: tuple | None = None
    ) -> tuple[str, list, list, list]:
        calls: list[tuple[list[str], list[str]]] = []
        opened: list[tuple[object, ...]] = []
        original_fit = MODULE.HistGradientBoostingClassifier.fit
        monotone: list[object] = []

        def recording_fit(estimator, matrix, labels, *args, **kwargs):
            monotone.append(estimator.monotonic_cst)
            return original_fit(estimator, matrix, labels, *args, **kwargs)

        def open_window(cache: Path, months: list[str]) -> object:
            opened.append((cache, months))
            return object()

        buffer = io.StringIO()
        with (
            patch.object(MODULE.FIT, "require_guarded_run"),
            patch.object(MODULE.FIT, "open_window", side_effect=open_window),
            patch.object(MODULE, "populations", self.fake_populations(calls)),
            patch.object(MODULE, "CANDIDATES", candidates or MODULE.CANDIDATES),
            patch.object(MODULE.HistGradientBoostingClassifier, "fit", recording_fit),
            patch.object(sys, "argv", ["benchmark-verbindungs-score.py", *arguments]),
            contextlib.redirect_stdout(buffer),
        ):
            MODULE.main()
        return buffer.getvalue(), calls, opened, monotone

    def test_main_ranks_candidates_on_validation_then_runs_the_final_test(self) -> None:
        output, calls, opened, monotone = self.run_main(
            "--cache", "/nonexistent/window.duckdb"
        )

        # The window request is the union of every fit, calibration and
        # validation month, once each and in order.
        self.assertEqual(len(opened), 1)
        self.assertEqual(opened[0][0], Path("/nonexistent/window.duckdb"))
        requested = opened[0][1]
        self.assertEqual(requested, sorted(set(requested)))
        for month in ("2024-01", "2025-05", "2025-06", "2025-07", "2025-08"):
            self.assertIn(month, requested)
        self.assertNotIn("2026-06", requested)

        validation_rows = [
            line
            for line in output.split("selected on")[0].splitlines()
            if line.split() and line.split()[0] in {c.name for c in MODULE.CANDIDATES}
        ]
        self.assertEqual(
            [line.split()[0] for line in validation_rows],
            [candidate.name for candidate in MODULE.CANDIDATES],
        )
        briers = {line.split()[0]: float(line.split()[1]) for line in validation_rows}
        selected = output.split("selected on 2025-07..2025-08: ")[1].splitlines()[0]
        self.assertEqual(selected, min(briers, key=briers.get))

        final_rows = [
            line.split()[0]
            for line in output.split("untouched final test")[1].splitlines()
            if line.split() and line.split()[0] in {c.name for c in MODULE.CANDIDATES}
        ]
        self.assertEqual(
            final_rows,
            list(dict.fromkeys(["linear", "hist-gradient", selected])),
        )
        self.assertIn("train=", output)

        # The frozen July-August 2025 validation never overlaps the fit months,
        # and the final test months are never used as features or training.
        validation_calls = [call for call in calls if call[1] == ["2025-07", "2025-08"]]
        self.assertEqual(len(validation_calls), 1)
        self.assertEqual(calls[-1][1], ["2026-06", "2026-07"])
        fitted_months = {month for feature, months in calls[:-1] for month in months}
        self.assertNotIn("2026-06", fitted_months)
        self.assertNotIn("2026-07", fitted_months)

        # Only the buffer-monotone candidate constrains its transfer model, and
        # it does so with the production constraint vector.
        constrained = [item for item in monotone if item is not None]
        self.assertTrue(constrained)
        self.assertTrue(
            all(item == list(MODULE.FIT.TRANSFER_MONOTONE) for item in constrained)
        )

    def test_a_selected_buffer_monotone_candidate_keeps_its_constraint_to_the_end(
        self,
    ) -> None:
        def chance() -> DummyClassifier:
            return DummyClassifier(strategy="prior", random_state=0)

        floor = [
            MODULE.Candidate(name, MODULE.base_transfer, MODULE.base_arrival, chance)
            for name in ("chance-a", "chance-b", "chance-c", "chance-d")
        ]
        large = MODULE.CANDIDATES[4]
        output, _, _, monotone = self.run_main(
            "--cache", "/x", candidates=(*floor, large)
        )

        # A model that learns something beats four that only know the base rate.
        self.assertIn("selected on 2025-07..2025-08: hist-gradient-200x31", output)
        final = output.split("untouched final test")[1]
        self.assertIn("hist-gradient-200x31", final)
        # Its TRANSFER model is constrained in the selection and again in the
        # final test; its arrival model never is.
        constrained = [item for item in monotone if item is not None]
        self.assertEqual(constrained, [list(MODULE.FIT.TRANSFER_MONOTONE)] * 2)
        self.assertEqual(monotone.count(None), 2)

    def test_the_cache_argument_is_required(self) -> None:
        stderr = io.StringIO()
        with (
            patch.object(MODULE.FIT, "require_guarded_run"),
            patch.object(MODULE.FIT, "open_window") as open_window,
            patch.object(sys, "argv", ["benchmark-verbindungs-score.py"]),
            contextlib.redirect_stderr(stderr),
            self.assertRaises(SystemExit) as stop,
        ):
            MODULE.main()

        self.assertEqual(stop.exception.code, 2)
        self.assertIn("--cache", stderr.getvalue())
        open_window.assert_not_called()

    def test_an_unsupervised_run_is_refused_before_touching_the_cache(self) -> None:
        with (
            patch.object(
                MODULE.FIT, "require_guarded_run", side_effect=SystemExit("needs approval")
            ),
            patch.object(MODULE.FIT, "open_window") as open_window,
            patch.object(sys, "argv", ["benchmark-verbindungs-score.py", "--cache", "x"]),
            self.assertRaisesRegex(SystemExit, "needs approval"),
        ):
            MODULE.main()

        open_window.assert_not_called()


if __name__ == "__main__":
    unittest.main()
