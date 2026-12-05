import importlib.util
import sys
import unittest
from pathlib import Path

import numpy as np

SCRIPT = Path(__file__).with_name("fit-live-arrival.py")
SPEC = importlib.util.spec_from_file_location("fit_live_arrival", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class LiveArrivalFitTest(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
