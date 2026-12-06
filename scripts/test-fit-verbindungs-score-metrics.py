"""Calibration, scoring rules and transfer-band figures of the score fit."""

import contextlib
import importlib.util
import io
import sys
import unittest
from pathlib import Path

import numpy as np

SCRIPT = Path(__file__).with_name("fit_verbindungs_score_metrics.py")
SPEC = importlib.util.spec_from_file_location("fit_verbindungs_score_metrics_under_test", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
METRICS = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = METRICS
SPEC.loader.exec_module(METRICS)


def captured(function, *arguments):
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        result = function(*arguments)
    return result, buffer.getvalue()


def logit(probability: np.ndarray) -> np.ndarray:
    return np.log(probability / (1 - probability))


class PlattTest(unittest.TestCase):
    def test_recovers_the_rescaling_that_generated_the_labels(self) -> None:
        # Labels are drawn from sigmoid(0.5 * logit(p) - 0.3): a model that is
        # over-confident by a factor of two and slightly too optimistic.
        rng = np.random.default_rng(3)
        scores = rng.uniform(0.05, 0.95, 40_000)
        truth = 1 / (1 + np.exp(-(0.5 * logit(scores) - 0.3)))
        labels = (rng.uniform(size=scores.size) < truth).astype(int)

        scale, offset = METRICS.platt(scores, labels)

        self.assertAlmostEqual(scale, 0.5, delta=0.05)
        self.assertAlmostEqual(offset, -0.3, delta=0.05)

    def test_a_calibrated_model_keeps_an_identity_like_correction(self) -> None:
        rng = np.random.default_rng(4)
        scores = rng.uniform(0.05, 0.95, 40_000)
        labels = (rng.uniform(size=scores.size) < scores).astype(int)

        scale, offset = METRICS.platt(scores, labels)

        self.assertAlmostEqual(scale, 1.0, delta=0.06)
        self.assertAlmostEqual(offset, 0.0, delta=0.06)

    def test_handles_degenerate_zero_and_one_scores_without_infinities(self) -> None:
        scores = np.array([0.0, 0.0, 1.0, 1.0, 0.5, 0.5])
        labels = np.array([0, 0, 1, 1, 0, 1])

        scale, offset = METRICS.platt(scores, labels)

        self.assertTrue(np.isfinite(scale) and np.isfinite(offset))
        self.assertGreater(scale, 0)

    def test_apply_platt_identity_leaves_scores_unchanged(self) -> None:
        scores = np.array([0.1, 0.5, 0.93])

        np.testing.assert_allclose(METRICS.apply_platt(scores, 1.0, 0.0), scores)

    def test_apply_platt_clips_so_extreme_scores_stay_finite_probabilities(self) -> None:
        corrected = METRICS.apply_platt(np.array([0.0, 1.0]), 1.0, 0.0)

        self.assertTrue(np.all(np.isfinite(corrected)))
        self.assertTrue(np.all((corrected > 0) & (corrected < 1)))
        self.assertLess(corrected[0], 1e-5)
        self.assertGreater(corrected[1], 1 - 1e-5)

    def test_apply_platt_is_monotone_and_offset_shifts_probability(self) -> None:
        scores = np.linspace(0.02, 0.98, 50)

        scaled = METRICS.apply_platt(scores, 0.5, 0.0)
        shifted = METRICS.apply_platt(scores, 1.0, 1.0)

        self.assertTrue(np.all(np.diff(scaled) > 0))
        self.assertTrue(np.all(shifted > scores))
        # Halving the logit scale pulls every probability toward one half.
        self.assertTrue(np.all(np.abs(scaled - 0.5) < np.abs(scores - 0.5)))

    def test_fitted_correction_applied_back_is_better_calibrated(self) -> None:
        rng = np.random.default_rng(5)
        scores = rng.uniform(0.05, 0.95, 20_000)
        truth = 1 / (1 + np.exp(-(0.5 * logit(scores) - 0.3)))
        labels = (rng.uniform(size=scores.size) < truth).astype(int)

        corrected = METRICS.apply_platt(scores, *METRICS.platt(scores, labels))

        before = METRICS.quality_metrics(scores, labels)["brier"]
        after = METRICS.quality_metrics(corrected, labels)["brier"]
        self.assertLess(after, before)


class CalibrationTableTest(unittest.TestCase):
    def test_band_edges_are_half_open_and_the_top_band_includes_one(self) -> None:
        scores = np.array([0.0, 0.0999, 0.1, 0.5, 0.8999, 0.9, 1.0])
        labels = np.array([0, 0, 1, 1, 1, 1, 1])

        table = METRICS.calibration_table(scores, labels)

        counts = {row["band"]: row["n"] for row in table}
        self.assertEqual(counts["0-9"], 2)
        self.assertEqual(counts["10-19"], 1)
        self.assertEqual(counts["50-59"], 1)
        self.assertEqual(counts["80-89"], 1)
        self.assertEqual(counts["90-99"], 2)
        self.assertEqual(sum(counts.values()), len(scores))

    def test_every_score_lands_in_exactly_one_band(self) -> None:
        rng = np.random.default_rng(6)
        scores = rng.uniform(0, 1, 5_000)
        labels = (rng.uniform(size=5_000) < scores).astype(int)

        table = METRICS.calibration_table(scores, labels)

        self.assertEqual(sum(row["n"] for row in table), 5_000)

    def test_reports_the_mean_prediction_and_observed_rate_in_percent(self) -> None:
        scores = np.array([0.42, 0.44, 0.46, 0.48])
        labels = np.array([1, 0, 0, 0])

        (row,) = METRICS.calibration_table(scores, labels)

        self.assertEqual(row["band"], "40-49")
        self.assertEqual(row["midpoint"], 45)
        self.assertEqual(row["predicted"], 45.0)
        self.assertEqual(row["observed"], 25.0)
        self.assertEqual(row["n"], 4)

    def test_empty_bands_are_left_out_and_bands_are_ordered_low_to_high(self) -> None:
        table = METRICS.calibration_table(np.array([0.95, 0.05]), np.array([1, 0]))

        self.assertEqual([row["band"] for row in table], ["0-9", "90-99"])

    def test_no_scores_gives_an_empty_table(self) -> None:
        self.assertEqual(
            METRICS.calibration_table(np.array([]), np.array([], dtype=int)), []
        )


class ReportCalibrationTest(unittest.TestCase):
    def test_returns_and_prints_the_n_weighted_absolute_gap(self) -> None:
        table = [
            {"band": "0-9", "midpoint": 5, "predicted": 5.0, "observed": 10.0, "n": 300},
            {"band": "90-99", "midpoint": 95, "predicted": 95.0, "observed": 93.0, "n": 100},
        ]

        error, output = captured(METRICS.report_calibration, table)

        self.assertAlmostEqual(error, (5 * 300 + 2 * 100) / 400)
        self.assertIn("0-9", output)
        self.assertIn("90-99", output)
        self.assertIn("4.25 points", output)

    def test_an_empty_table_reports_zero_error_instead_of_dividing_by_zero(self) -> None:
        error, output = captured(METRICS.report_calibration, [])

        self.assertEqual(error, 0.0)
        self.assertIn("0.00 points", output)

    def test_agrees_with_the_weighted_calibration_gap_helper(self) -> None:
        rng = np.random.default_rng(7)
        scores = rng.uniform(0, 1, 3_000)
        labels = (rng.uniform(size=3_000) < scores * 0.8).astype(int)
        table = METRICS.calibration_table(scores, labels)

        error, _ = captured(METRICS.report_calibration, table)

        self.assertAlmostEqual(error, METRICS.weighted_calibration_gap(table))


class GapAndSpreadTest(unittest.TestCase):
    def test_weighted_calibration_gap_weights_bands_by_row_count(self) -> None:
        table = [
            {"predicted": 10.0, "observed": 20.0, "n": 1},
            {"predicted": 50.0, "observed": 50.0, "n": 9},
        ]

        self.assertAlmostEqual(METRICS.weighted_calibration_gap(table), 1.0)

    def test_weighted_calibration_gap_is_not_signed(self) -> None:
        table = [
            {"predicted": 60.0, "observed": 50.0, "n": 1},
            {"predicted": 40.0, "observed": 50.0, "n": 1},
        ]

        self.assertAlmostEqual(METRICS.weighted_calibration_gap(table), 10.0)

    def test_populated_spread_ignores_thin_bands_at_either_end(self) -> None:
        table = [
            {"observed": 1.0, "n": 499},
            {"observed": 30.0, "n": 500},
            {"observed": 60.0, "n": 900},
            {"observed": 99.0, "n": 10},
        ]

        self.assertEqual(METRICS.populated_spread(table), 30.0)

    def test_populated_spread_is_zero_without_two_populated_bands(self) -> None:
        self.assertEqual(METRICS.populated_spread([]), 0.0)
        self.assertEqual(METRICS.populated_spread([{"observed": 50.0, "n": 5000}]), 0.0)
        self.assertEqual(
            METRICS.populated_spread(
                [{"observed": 50.0, "n": 499}, {"observed": 70.0, "n": 600}]
            ),
            0.0,
        )

    def test_rounded_metrics_keeps_every_key_at_four_decimals(self) -> None:
        self.assertEqual(
            METRICS.rounded_metrics({"brier": 0.123456789, "rocAuc": 0.99999}),
            {"brier": 0.1235, "rocAuc": 1.0},
        )


class QualityMetricsTest(unittest.TestCase):
    def test_a_perfect_ranking_scores_auc_one_and_a_reversed_one_zero(self) -> None:
        labels = np.array([0, 0, 1, 1])

        good = METRICS.quality_metrics(np.array([0.1, 0.2, 0.8, 0.9]), labels)
        bad = METRICS.quality_metrics(np.array([0.9, 0.8, 0.2, 0.1]), labels)

        self.assertEqual(good["rocAuc"], 1.0)
        self.assertEqual(bad["rocAuc"], 0.0)
        self.assertLess(good["brier"], bad["brier"])
        self.assertLess(good["logLoss"], bad["logLoss"])

    def test_uninformative_scores_sit_at_the_coin_flip_baseline(self) -> None:
        metrics = METRICS.quality_metrics(np.full(4, 0.5), np.array([0, 1, 0, 1]))

        self.assertAlmostEqual(metrics["brier"], 0.25)
        self.assertAlmostEqual(metrics["logLoss"], np.log(2))
        self.assertEqual(metrics["rocAuc"], 0.5)

    def test_a_single_class_has_no_auc(self) -> None:
        with self.assertRaises(ValueError):
            METRICS.quality_metrics(np.array([0.2, 0.8]), np.array([1, 1]))


def banded_population(
    count_per_band: dict[tuple[int, int], int],
    modelled: dict[tuple[int, int], float],
    observed: dict[tuple[int, int], float],
) -> tuple[np.ndarray, np.ndarray, np.ndarray]:
    gaps: list[float] = []
    scores: list[float] = []
    labels: list[int] = []
    for (low, high), count in count_per_band.items():
        gaps.extend([float(low)] * count)
        scores.extend([modelled[(low, high)]] * count)
        held = round(observed[(low, high)] * count)
        labels.extend([1] * held + [0] * (count - held))
    return np.array(scores), np.array(labels), np.array(gaps)


class TransferBandTest(unittest.TestCase):
    BANDS = [(0, 9), (10, 14), (15, 19), (20, 29), (30, 10_000)]

    def test_worst_gap_is_the_largest_band_difference_in_points(self) -> None:
        counts = {band: 1000 for band in self.BANDS}
        modelled = {band: 0.80 for band in self.BANDS}
        observed = {band: 0.80 for band in self.BANDS}
        observed[(15, 19)] = 0.72
        observed[(30, 10_000)] = 0.85
        scores, labels, gaps = banded_population(counts, modelled, observed)

        worst, output = captured(METRICS.report_transfer_bands, scores, labels, gaps)

        self.assertAlmostEqual(worst, 8.0)
        self.assertIn("15-19", output)
        self.assertIn("30+", output)
        self.assertIn("worst band gap: 8.00 points", output)

    def test_bands_under_five_hundred_rows_are_not_ruled_on(self) -> None:
        counts = {(0, 9): 499, (10, 14): 1000}
        modelled = {(0, 9): 0.99, (10, 14): 0.90}
        observed = {(0, 9): 0.10, (10, 14): 0.88}
        scores, labels, gaps = banded_population(counts, modelled, observed)

        worst, output = captured(METRICS.report_transfer_bands, scores, labels, gaps)

        self.assertAlmostEqual(worst, 2.0)
        self.assertIn("fewer than 500 observations, not ruled on", output)

    def test_every_band_empty_gives_zero(self) -> None:
        worst, output = captured(
            METRICS.report_transfer_bands,
            np.array([]),
            np.array([], dtype=int),
            np.array([]),
        )

        self.assertEqual(worst, 0.0)
        self.assertEqual(output.count("not ruled on"), 5)

    def test_gaps_between_band_edges_are_excluded_from_every_band(self) -> None:
        # 9.5 minutes falls between (0, 9) and (10, 14): no band claims it.
        scores = np.full(2000, 0.9)
        labels = np.zeros(2000, dtype=int)
        gaps = np.full(2000, 9.5)

        worst, _ = captured(METRICS.report_transfer_bands, scores, labels, gaps)

        self.assertEqual(worst, 0.0)


class EvaluationMetricsTest(unittest.TestCase):
    def rows(self, count: int = 1500, seed: int = 8) -> dict[str, np.ndarray]:
        rng = np.random.default_rng(seed)
        return {
            "held": rng.integers(0, 2, count),
            "on_time": rng.integers(0, 2, count),
            "planned_gap": rng.integers(0, 40, count),
        }

    def test_combines_journey_quality_calibration_and_worst_band(self) -> None:
        rows = self.rows()
        rng = np.random.default_rng(9)
        transfer = rng.uniform(0.2, 0.9, 1500)
        arrival = rng.uniform(0.2, 0.9, 1500)

        result = METRICS.evaluation_metrics(transfer, arrival, rows)

        journey_labels = (rows["held"] & rows["on_time"]).astype(int)
        expected = METRICS.quality_metrics(transfer * arrival, journey_labels)
        for key, value in expected.items():
            self.assertAlmostEqual(result[key], value)
        self.assertAlmostEqual(
            result["calibrationError"],
            METRICS.weighted_calibration_gap(
                METRICS.calibration_table(transfer * arrival, journey_labels)
            ),
        )
        self.assertEqual(
            set(result),
            {"brier", "logLoss", "rocAuc", "calibrationError", "worstTransferBand"},
        )

    def test_worst_band_matches_the_printed_transfer_band_report(self) -> None:
        rows = self.rows(count=4000, seed=10)
        rng = np.random.default_rng(11)
        transfer = rng.uniform(0.3, 0.9, 4000)

        result = METRICS.evaluation_metrics(transfer, np.full(4000, 0.9), rows)
        report_worst, _ = captured(
            METRICS.report_transfer_bands,
            transfer,
            rows["held"].astype(int),
            rows["planned_gap"].astype(float),
        )

        self.assertGreater(result["worstTransferBand"], 0.0)
        self.assertAlmostEqual(result["worstTransferBand"], report_worst)

    def test_a_perfectly_calibrated_transfer_term_has_no_band_gap(self) -> None:
        count = 2000
        held = np.array([1, 0] * (count // 2))
        rows = {
            "held": held,
            "on_time": np.ones(count, dtype=int),
            "planned_gap": np.full(count, 12),
        }

        result = METRICS.evaluation_metrics(
            np.full(count, 0.5), np.full(count, 0.5), rows
        )

        self.assertAlmostEqual(result["worstTransferBand"], 0.0)


if __name__ == "__main__":
    unittest.main()
