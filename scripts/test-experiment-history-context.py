import contextlib
import importlib.util
import io
import sys
import unittest
from collections import Counter
from pathlib import Path
from unittest.mock import MagicMock, patch

import numpy as np

SCRIPT = Path(__file__).with_name("experiment-history-context.py")
SPEC = importlib.util.spec_from_file_location("experiment_history_context", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def history(entries, *, label="held"):
    """Rows for (train, origin, destination, weekday, hour, outcome) tuples."""
    columns = list(zip(*entries, strict=True))
    return {
        "relation_train_key": np.array(columns[0]),
        "relation_origin_eva": np.array(columns[1]),
        "relation_destination_eva": np.array(columns[2]),
        "weekday": np.array(columns[3]),
        "hour_of_day": np.array(columns[4]),
        label: np.array(columns[5]),
    }


ROUTE = ("ICE 1", "A", "B")
OTHER = ("ICE 2", "A", "C")


def entries(route, weekday, hour, outcomes):
    return [(*route, weekday, hour, outcome) for outcome in outcomes]


class ContextualProbabilityTest(unittest.TestCase):
    def train(self):
        # Ten Monday-night trips all held; ten Monday-morning trips all missed.
        return history(
            entries(ROUTE, 0, 1, [1] * 10)
            + entries(ROUTE, 0, 5, [0] * 10)
            # The other route: five rows (enough for the relation level only).
            + entries(OTHER, 3, 9, [1, 1, 1, 0, 0])
            + [("ICE 3", "A", "D", 3, 9, 1)] * 4
        )

    def target(self, *queries):
        return history([(*route, weekday, hour, 0) for route, weekday, hour in queries])

    def test_each_row_uses_the_most_specific_level_with_enough_history(self) -> None:
        target = self.target(
            (ROUTE, 0, 2),   # weekday + four-hour band seen ten times
            (ROUTE, 0, 9),   # band 2 never seen: weekday level (20 rows)
            (ROUTE, 3, 2),   # weekday 3 never seen: relation + band level
            (ROUTE, 3, 9),   # neither seen: relation level
            (("ICE 9", "X", "Y"), 0, 2),  # unseen relation: training population
        )
        predictions, levels = MODULE.contextual_probabilities(self.train(), target, "held")
        self.assertEqual(
            levels,
            Counter({
                "relation_weekday_time": 1, "relation_weekday": 1, "relation_time": 1,
                "relation": 1, "population": 1,
            }),
        )
        upper = 1 - 1e-4
        self.assertAlmostEqual(predictions[0], upper)
        self.assertAlmostEqual(predictions[1], 0.5)
        self.assertAlmostEqual(predictions[2], upper)
        self.assertAlmostEqual(predictions[3], 0.5)
        # 10 + 3 + 4 of 29 training rows were held.
        self.assertAlmostEqual(predictions[4], 17 / 29)

    def test_history_floors_are_ten_for_context_levels_and_five_for_the_relation(self) -> None:
        train = history(
            entries(ROUTE, 0, 1, [1] * 9)
            + entries(OTHER, 1, 1, [1, 1, 1, 1, 0])
            + entries(("ICE 3", "A", "D"), 1, 1, [1, 1, 1, 0])
        )
        target = self.target((ROUTE, 0, 1), (OTHER, 1, 1), (("ICE 3", "A", "D"), 1, 1))
        predictions, levels = MODULE.contextual_probabilities(train, target, "held")
        # Nine rows are short of the ten-row floor; nine is also enough for the relation.
        self.assertEqual(levels, Counter({"relation": 2, "population": 1}))
        self.assertAlmostEqual(predictions[0], 1 - 1e-4)
        self.assertAlmostEqual(predictions[1], 0.8)
        # Four rows fall under the relation floor of five.
        self.assertAlmostEqual(predictions[2], 16 / 18)

    def test_labels_are_read_from_the_requested_column_only(self) -> None:
        train = history(entries(ROUTE, 0, 1, [1] * 10), label="on_time")
        train["held"] = np.zeros(10)
        target = history(entries(ROUTE, 0, 1, [0]), label="on_time")
        target["held"] = np.zeros(1)
        on_time, _ = MODULE.contextual_probabilities(train, target, "on_time")
        held, _ = MODULE.contextual_probabilities(train, target, "held")
        self.assertAlmostEqual(on_time[0], 1 - 1e-4)
        self.assertAlmostEqual(held[0], 1e-4)

    def test_predictions_never_reach_exactly_zero_or_one(self) -> None:
        train = history(entries(ROUTE, 0, 1, [0] * 12))
        predictions, _ = MODULE.contextual_probabilities(
            train, self.target((ROUTE, 0, 1)), "held"
        )
        self.assertEqual(predictions[0], 1e-4)

    def test_target_labels_do_not_leak_into_the_fitted_rates(self) -> None:
        train = history(entries(ROUTE, 0, 1, [1] * 10))
        positive = history(entries(ROUTE, 0, 1, [1]))
        negative = history(entries(ROUTE, 0, 1, [0]))
        np.testing.assert_array_equal(
            MODULE.contextual_probabilities(train, positive, "held")[0],
            MODULE.contextual_probabilities(train, negative, "held")[0],
        )

    def test_relation_key_is_the_train_and_both_stations(self) -> None:
        rows = history([("ICE 1", "8000105", "8000036", 0, 0, 1)])
        self.assertEqual(MODULE.relation(rows, 0), ("ICE 1", "8000105", "8000036"))


class MergeTest(unittest.TestCase):
    def test_blocks_are_concatenated_per_key(self) -> None:
        merged = MODULE.merge([
            {"a": np.array([1, 2]), "b": np.array([0.5, 0.6])},
            {"a": np.array([3]), "b": np.array([0.7])},
        ])
        np.testing.assert_array_equal(merged["a"], [1, 2, 3])
        np.testing.assert_array_equal(merged["b"], [0.5, 0.6, 0.7])


class RowsTest(unittest.TestCase):
    def test_feature_table_is_built_from_feature_months_and_read_for_the_target_months(self) -> None:
        connection = object()
        sentinel = {"held": np.array([1])}
        with patch.object(MODULE.FIT, "build_feature_table") as build, patch.object(
            MODULE.FIT, "journey_rows", return_value=sentinel
        ) as journeys:
            result = MODULE.rows(connection, ["2025-01", "2025-02"], ["2025-06"])
        build.assert_called_once_with(connection, ["2025-01", "2025-02"])
        journeys.assert_called_once_with(connection, ["2025-06"], MODULE.FIT.MIN_TRANSFER_MINUTES)
        self.assertIs(result, sentinel)


class MetricTest(unittest.TestCase):
    def test_calibration_error_is_the_count_weighted_band_gap(self) -> None:
        scores = np.array([0.15] * 4 + [0.95] * 6)
        labels = np.array([0, 0, 0, 1] + [1] * 6)
        # Band 10-19: predicted 15, observed 25 (gap 10, n=4); band 90-99: gap 5, n=6.
        self.assertAlmostEqual(MODULE.calibration_error(scores, labels), (10 * 4 + 5 * 6) / 10)

    def test_transfer_band_error_is_the_worst_populated_band_in_points(self) -> None:
        gaps = np.array([12] * 500 + [25] * 500 + [40] * 499)
        scores = np.array([0.9] * 500 + [0.5] * 500 + [0.99] * 499)
        labels = np.array([1.0] * 250 + [0.0] * 250 + [1.0] * 250 + [0.0] * 250 + [0.0] * 499)
        # 10-14: modelled 90 vs observed 50 = 40 points; 20-29: 0 points;
        # 30+ has 499 rows and is ignored although it would be 99 points off.
        self.assertAlmostEqual(MODULE.transfer_band_error(scores, labels, gaps), 40.0)

    def test_transfer_band_error_is_zero_without_a_populated_band(self) -> None:
        self.assertEqual(
            MODULE.transfer_band_error(np.array([0.9]), np.array([0]), np.array([12])), 0.0
        )

    def test_transfer_band_edges_belong_to_exactly_one_band(self) -> None:
        for gap, expected in ((9, 20.0), (10, 20.0), (14, 20.0), (15, 20.0), (29, 20.0), (30, 20.0)):
            with self.subTest(gap=gap):
                gaps = np.full(500, gap)
                self.assertAlmostEqual(
                    MODULE.transfer_band_error(np.full(500, 0.8), np.full(500, 0.6), gaps), expected
                )
        # A negative planned gap is below every band and never ruled on.
        self.assertEqual(
            MODULE.transfer_band_error(np.full(500, 0.8), np.full(500, 0.0), np.full(500, -1)), 0.0
        )


BASELINE = {"brier": 0.20, "logLoss": 0.60, "calibration": 1.0, "transferBand": 2.0}


def candidate(**changes):
    return {**{"brier": 0.19, "logLoss": 0.58, "calibration": 1.0, "transferBand": 2.0}, **changes}


class PassesTest(unittest.TestCase):
    def verdict(self, metrics, population_share=0.1):
        levels = Counter(population=int(100 * population_share))
        return MODULE.passes(BASELINE, metrics, levels, 100)

    def test_a_clear_improvement_passes_every_gate(self) -> None:
        ok, lines = self.verdict(candidate())
        self.assertTrue(ok)
        self.assertEqual(len(lines), 5)
        self.assertTrue(all(line.startswith("PASS ") for line in lines))

    def test_each_gate_can_fail_on_its_own(self) -> None:
        cases = {
            "Brier improves": candidate(brier=0.1991),
            "log loss improves": candidate(logLoss=0.598),
            "calibration degrades": candidate(calibration=1.26),
            "transfer bands degrade": candidate(transferBand=3.01),
        }
        for gate, metrics in cases.items():
            with self.subTest(gate=gate):
                ok, lines = self.verdict(metrics)
                self.assertFalse(ok)
                failed = [line for line in lines if line.startswith("FAIL")]
                self.assertEqual(len(failed), 1)
                self.assertIn(gate, failed[0])

    def test_gate_thresholds_are_inclusive_at_the_documented_edge(self) -> None:
        edge = candidate(brier=0.20 * 0.995, logLoss=0.60 * 0.995, calibration=1.25, transferBand=3.0)
        self.assertTrue(self.verdict(edge)[0])

    def test_thin_relation_history_fails_the_coverage_gate(self) -> None:
        ok, lines = self.verdict(candidate(), population_share=0.31)
        self.assertFalse(ok)
        self.assertEqual(sum(line.startswith("FAIL") for line in lines), 1)
        self.assertIn("covers at least 70%", [line for line in lines if line.startswith("FAIL")][0])
        self.assertTrue(self.verdict(candidate(), population_share=0.30)[0])


def synthetic_rows(count, seed):
    """Journey rows with every column the baseline and context models read."""
    generator = np.random.default_rng(seed)
    gap = generator.integers(0, 40, count)
    hour = generator.integers(0, 24, count)
    feeder = generator.uniform(0.4, 1.0, count)
    destination = generator.uniform(0.4, 1.0, count)
    held = (generator.uniform(size=count) < 0.3 + 0.6 * feeder * np.minimum(gap, 20) / 20).astype(int)
    on_time = (generator.uniform(size=count) < destination).astype(int)
    return {
        "relation_train_key": generator.choice(["ICE 1", "ICE 2", "ICE 3"], count),
        "relation_origin_eva": np.full(count, "A"),
        "relation_destination_eva": generator.choice(["B", "C"], count),
        "weekday": generator.integers(0, 7, count),
        "hour_of_day": hour,
        "held": held,
        "on_time": on_time,
        "planned_gap": gap,
        "feeder_ar_punct": feeder,
        "feeder_ar_p90": generator.uniform(0, 15, count),
        "feeder_canc": generator.uniform(0, 0.05, count),
        "conn_dp_punct": generator.uniform(0.4, 1.0, count),
        "conn_canc": generator.uniform(0, 0.05, count),
        "conn_hour": hour,
        "conn_weekend": generator.integers(0, 2, count),
        "dest_ar_punct": destination,
        "dest_ar_p90": generator.uniform(0, 15, count),
        "dest_canc": generator.uniform(0, 0.05, count),
        "dest_hour": hour,
        "dest_weekend": generator.integers(0, 2, count),
    }


class ScoringTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        cls.train = synthetic_rows(400, 1)
        cls.calibration = synthetic_rows(200, 2)
        cls.target = synthetic_rows(120, 3)

    def assert_probabilities(self, scores) -> None:
        self.assertEqual(scores.shape, (120,))
        self.assertTrue(np.all((scores > 0) & (scores < 1)))

    def test_baseline_scores_a_journey_as_transfer_times_arrival(self) -> None:
        scores = MODULE.calibrated_baseline(self.train, self.calibration, self.target)
        self.assert_probabilities(scores.journey)
        self.assert_probabilities(scores.transfer)
        # A journey can only be as reliable as its transfer.
        self.assertTrue(np.all(scores.journey <= scores.transfer + 1e-12))
        self.assertEqual(scores.levels, Counter())

    def test_context_scores_report_which_history_level_served_each_row(self) -> None:
        scores = MODULE.calibrated_context(self.train, self.calibration, self.target)
        self.assert_probabilities(scores.journey)
        self.assert_probabilities(scores.transfer)
        self.assertTrue(np.all(scores.journey <= scores.transfer + 1e-12))
        transfer_rows = sum(
            count for name, count in scores.levels.items() if not name.startswith("arrival_")
        )
        arrival_rows = sum(
            count for name, count in scores.levels.items() if name.startswith("arrival_")
        )
        self.assertEqual((transfer_rows, arrival_rows), (120, 120))
        # Three trains, two destinations and 400 rows leave every relation populated.
        self.assertEqual(scores.levels["population"], 0)
        self.assertEqual(scores.levels["arrival_population"], 0)

    def test_context_scores_are_deterministic(self) -> None:
        first = MODULE.calibrated_context(self.train, self.calibration, self.target)
        second = MODULE.calibrated_context(self.train, self.calibration, self.target)
        np.testing.assert_array_equal(first.journey, second.journey)

    def test_report_prints_one_metrics_line_and_returns_the_figures(self) -> None:
        target = synthetic_rows(60, 4)
        scores = MODULE.Scores(
            np.linspace(0.1, 0.9, 60), np.linspace(0.2, 0.95, 60), Counter()
        )
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            metrics = MODULE.report("context", scores, target)
        self.assertEqual(set(metrics), {"brier", "logLoss", "rocAuc", "calibration", "transferBand"})
        line = output.getvalue()
        self.assertTrue(line.startswith("context      "))
        self.assertIn(f"{metrics['brier']:.4f}", line)
        self.assertIn(f"{metrics['transferBand']:.2f}", line)
        labels = target["held"].astype(int) & target["on_time"].astype(int)
        self.assertAlmostEqual(
            metrics["brier"], float(np.mean((scores.journey - labels) ** 2))
        )


class EvaluateTest(unittest.TestCase):
    def target(self):
        count = 40
        on_time = np.zeros(count, dtype=int)
        on_time[:10] = 1
        return {"held": np.ones(count, dtype=int), "on_time": on_time,
                "planned_gap": np.full(count, 12)}

    def evaluate(self, baseline, context, levels):
        scores = {
            "baseline": MODULE.Scores(np.array(baseline), np.array(baseline), Counter()),
            "context": MODULE.Scores(np.array(context), np.array(context), levels),
        }
        output = io.StringIO()
        with patch.object(MODULE, "calibrated_baseline", return_value=scores["baseline"]), patch.object(
            MODULE, "calibrated_context", return_value=scores["context"]
        ), contextlib.redirect_stdout(output):
            ok = MODULE.evaluate({}, {}, self.target(), "selection test")
        return ok, output.getvalue()

    def test_a_calibrated_candidate_against_a_flat_baseline_is_adopted(self) -> None:
        ok, text = self.evaluate([0.5] * 40, [0.25] * 40, Counter(relation=40))
        self.assertTrue(ok)
        self.assertIn("selection test n=40", text)
        self.assertIn("result: ADOPT CANDIDATE", text)
        self.assertNotIn("FAIL", text)
        self.assertIn("transfer levels: {'relation': 40}", text)

    def test_a_candidate_that_only_matches_the_baseline_is_not_adopted(self) -> None:
        ok, text = self.evaluate([0.25] * 40, [0.25] * 40, Counter(relation=40))
        self.assertFalse(ok)
        self.assertIn("FAIL Brier improves by at least 0.5%", text)
        self.assertIn("result: DO NOT ADOPT", text)

    def test_a_candidate_without_enough_relation_history_is_not_adopted(self) -> None:
        ok, text = self.evaluate([0.5] * 40, [0.25] * 40, Counter(relation=10, population=30))
        self.assertFalse(ok)
        self.assertIn("FAIL relation history covers at least 70%", text)
        self.assertIn("PASS Brier improves by at least 0.5%", text)


class MainTest(unittest.TestCase):
    def run_main(self, arguments, selection_passes):
        opened = []

        def open_window(cache, months):
            opened.append((cache, months))
            return MagicMock(name=f"connection-{len(opened)}")

        rows = {"held": np.array([1]), "on_time": np.array([1])}
        output = io.StringIO()
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(sys, "argv", ["experiment-history-context.py", *arguments]))
            stack.enter_context(patch.object(MODULE.FIT, "open_window", side_effect=open_window))
            stack.enter_context(patch.object(MODULE, "rows", return_value=rows))
            evaluate = stack.enter_context(
                patch.object(MODULE, "evaluate", return_value=selection_passes)
            )
            stack.enter_context(contextlib.redirect_stdout(output))
            MODULE.main()
        return opened, evaluate, output.getvalue()

    def test_the_untouched_2026_window_is_never_opened_when_selection_fails(self) -> None:
        opened, evaluate, text = self.run_main(["--cache", "/data/window.duckdb"], False)
        self.assertEqual(len(opened), 1)
        self.assertEqual(opened[0][0], Path("/data/window.duckdb"))
        self.assertEqual(opened[0][1], sorted(set(opened[0][1])))
        self.assertTrue(all(month < "2026" for month in opened[0][1]))
        self.assertEqual(evaluate.call_count, 1)
        self.assertEqual(evaluate.call_args.args[3], "selection 2025-07..08")
        self.assertIn("Untouched 2026 test not scored: the candidate failed selection.", text)

    def test_a_passing_selection_scores_the_untouched_window_from_a_separate_cache(self) -> None:
        opened, evaluate, text = self.run_main(["--cache", "/data/window.duckdb"], True)
        self.assertEqual(
            [call.args[3] for call in evaluate.call_args_list],
            ["selection 2025-07..08", "untouched 2026-06..07"],
        )
        self.assertEqual(opened[1][0], Path("/data/window-final.duckdb"))
        self.assertLessEqual({"2026-06", "2026-07"}, set(opened[1][1]))
        self.assertNotIn("Untouched 2026 test not scored", text)

    def test_selection_never_requests_the_final_test_months(self) -> None:
        opened, _evaluate, _text = self.run_main(["--cache", "/data/window.duckdb"], False)
        self.assertFalse({"2026-06", "2026-07"} & set(opened[0][1]))

    def test_the_cache_argument_is_required(self) -> None:
        with patch.object(sys, "argv", ["experiment-history-context.py"]):
            with contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as caught:
                    MODULE.main()
        self.assertEqual(caught.exception.code, 2)


if __name__ == "__main__":
    unittest.main()
