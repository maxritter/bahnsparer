import importlib.util
import sys
import tempfile
import unittest
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

SCRIPT = Path(__file__).with_name("experiment-arrival-window.py")
SPEC = importlib.util.spec_from_file_location("experiment_arrival_window", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class ArrivalWindowExperimentTest(unittest.TestCase):
    def test_serialized_quantile_tree_reproduces_sklearn(self) -> None:
        matrix = np.arange(400, dtype=float).reshape(-1, 1)
        labels = np.sqrt(matrix[:, 0])
        model = HistGradientBoostingRegressor(
            loss="quantile", quantile=0.5, max_iter=20, random_state=17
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
            candidate, baseline, segments, minimum_relative_improvement=0.0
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
            training_through="2026-05",
            holdout=["2026-06", "2026-07"],
            selected_on=["2025-07", "2025-08"],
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


if __name__ == "__main__":
    unittest.main()
