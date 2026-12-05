import importlib.util
import sys
import unittest
from pathlib import Path
from unittest.mock import patch

import numpy as np

SCRIPT = Path(__file__).with_name("benchmark-verbindungs-score.py")
SPEC = importlib.util.spec_from_file_location("benchmark_verbindungs_score", SCRIPT)
assert SPEC and SPEC.loader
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


if __name__ == "__main__":
    unittest.main()
