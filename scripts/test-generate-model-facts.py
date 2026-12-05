import importlib.util
import sys
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("generate-model-facts.py")
SPEC = importlib.util.spec_from_file_location("generate_model_facts", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class ModelFactsTest(unittest.TestCase):
    def test_facts_are_derived_from_both_promoted_artifacts(self) -> None:
        score = {
            "von": "2024-07",
            "bis": "2026-05",
            "zurueckgehalten": ["2026-06", "2026-07"],
            "trainingszeilen": 10_000,
            "testzeilen": 4_000,
            "ankunftstrainingszeilen": 8_000,
            "ankunftstestzeilen": 3_000,
            "ankunftspopulation": "one-deterministic-direct-segment-per-train-run",
            "ankunftsqualitaet": {"brier": 0.19, "logLoss": 0.58, "rocAuc": 0.72},
            "kalibrierungsfehler": 2.1,
            "kalibrierung": [
                {"band": "80-89", "predicted": 84.0, "observed": 85.0, "n": 500}
            ],
            "umstiegsbaender": 1.2,
            "qualitaet": {"brier": 0.2, "logLoss": 0.6, "rocAuc": 0.7},
            "manifest": {
                "modelSha256": "score-hash",
                "modelBytes": 370_000,
                "staleAfter": "2026-09-01",
                "data": {"files": [{"month": "2026-05"}]},
            },
        }
        arrival = {
            "target": "arrival-delay-minutes-given-not-cancelled",
            "population": "one-deterministic-direct-segment-per-train-run",
            "p90OffsetMinutes": 3.5,
            "manifest": {
                "modelSha256": "arrival-hash",
                "modelBytes": 86_000,
                "trainingThrough": "2026-05",
                "selectedOn": ["2025-07", "2025-08"],
                "finalHoldout": ["2026-06", "2026-07"],
                "staleAfter": "2026-09-01",
                "data": {"files": [{"month": "2026-05"}]},
            },
            "evaluation": {
                "final": {
                    "metrics": {
                        "p50Pinball": 3.0,
                        "medianMae": 6.0,
                        "p90Coverage": 0.9,
                        "p90Pinball": 3.0,
                        "crossingRate": 0.0,
                    },
                    "baseline": {
                        "p50Pinball": 3.2,
                        "medianMae": 6.4,
                        "p90Coverage": 0.84,
                        "p90Pinball": 3.4,
                    },
                    "calibrationMonths": ["2025-06"],
                }
            },
        }

        live = {
            "target": "arrival-delay-minutes-from-live-db-forecast",
            "horizons": [15, 30, 60, 120, 360],
            "p90OffsetMinutes": 1.5,
            "manifest": {
                "modelSha256": "live-hash",
                "modelBytes": 90_000,
                "sourceFiles": 728,
            },
            "evaluation": {
                "protocol": {
                    "training": "2025-01..05",
                    "calibration": ["2025-06"],
                    "selection": ["2025-07", "2025-08"],
                    "final": ["2025-09", "2025-10", "2025-11"],
                    "rows": {"train": 1000, "final": 200},
                    "scopeCorrectionAfterFirstFinalReadout": {
                        "removedHorizons": [-60, -30, 0],
                        "modelFamilyChanged": False,
                    },
                },
                "final": {
                    "metrics": {
                        "p50Mae": 5.1,
                        "p50Pinball": 2.55,
                        "p90Pinball": 2.0,
                        "p90Coverage": 0.9,
                    },
                    "baseline": {
                        "p50Mae": 5.5,
                        "p50Pinball": 2.75,
                        "p90Pinball": 2.5,
                        "p90Coverage": 0.91,
                    },
                },
            },
        }

        facts = MODULE.build_facts(score, arrival, live)

        self.assertEqual(facts["reliability"]["modelSha256"], "score-hash")
        self.assertEqual(facts["reliability"]["trainingRows"], 10_000)
        self.assertEqual(facts["reliability"]["arrivalHoldoutRows"], 3_000)
        self.assertEqual(facts["reliability"]["modelBytes"], 370_000)
        self.assertEqual(facts["reliability"]["calibration"][0]["n"], 500)
        self.assertEqual(facts["reliability"]["calibrationRows"], 500)
        self.assertEqual(facts["reliability"]["freshCalibrationErrorPoints"], 2.1)
        self.assertEqual(facts["reliability"]["freshWorstTransferBandPoints"], 1.2)
        self.assertEqual(facts["arrivalWindow"]["p90Coverage"], 0.9)
        self.assertEqual(
            facts["arrivalWindow"]["population"],
            "one-deterministic-direct-segment-per-train-run",
        )
        self.assertEqual(facts["arrivalWindow"]["medianMae"], 6.0)
        self.assertEqual(facts["arrivalWindow"]["medianBaselineMae"], 6.4)
        self.assertEqual(facts["arrivalWindow"]["crossingRate"], 0.0)
        self.assertEqual(facts["arrivalWindow"]["modelBytes"], 86_000)
        self.assertEqual(facts["arrivalWindow"]["calibrationMonths"], ["2025-06"])
        self.assertEqual(facts["schemaVersion"], 2)
        self.assertEqual(facts["liveArrival"]["modelSha256"], "live-hash")
        self.assertEqual(facts["liveArrival"]["horizons"], [15, 30, 60, 120, 360])
        self.assertEqual(facts["liveArrival"]["medianMae"], 5.1)

        arrival["audit"] = {
            "predictiveModelSha256": "arrival-hash",
            "evaluationHoldout": ["2026-08", "2026-09"],
            "freshEvaluation": {
                "metrics": {"p50Pinball": 1.5, "medianMae": 3.0, "p90Pinball": 1.4,
                            "p90Coverage": 0.913, "crossingRate": 0.0},
                "baseline": {"p50Pinball": 1.6, "medianMae": 3.2,
                             "p90Pinball": 1.5, "p90Coverage": 0.902},
            },
        }
        retained_arrival = MODULE.build_facts(score, arrival, live)["arrivalWindow"]
        self.assertEqual(retained_arrival["trainingThrough"], "2026-05")
        self.assertEqual(retained_arrival["finalHoldout"], ["2026-08", "2026-09"])
        self.assertEqual(retained_arrival["calibrationMonths"], ["2025-06"])
        self.assertEqual(retained_arrival["medianMae"], 3.0)
        self.assertEqual(retained_arrival["p90Coverage"], 0.913)
        self.assertEqual(retained_arrival["p90OffsetMinutes"], 3.5)


        score["audit"] = {
            "predictiveModelSha256": "score-hash", "evaluationRows": 5000,
            "directArrivalEvaluationRows": 4500,
            "directArrivalPopulation": score["ankunftspopulation"],
            "evaluationHoldout": ["2026-08", "2026-09"],
            "freshEvaluation": {
                "brier": 0.18, "logLoss": 0.55, "rocAuc": 0.75,
                "arrivalBrier": 0.16, "arrivalLogLoss": 0.5, "arrivalRocAuc": 0.74,
                "calibrationError": 1.9, "worstTransferBand": 1.1,
            },
            "evaluationSourceFiles": 27, "replacementStatus": "rejected",
            "rejectedCandidate": {"failedGates": ["brier-regression"]},
            "staleAfter": "2026-11-01",
        }
        retained = MODULE.build_facts(score, arrival, live)["reliability"]
        self.assertTrue(retained["trainingProvenanceVerified"])
        self.assertEqual(retained["trainingRows"], 10_000)
        self.assertEqual(retained["trainingThrough"], "2026-05")
        self.assertEqual(retained["finalHoldout"], ["2026-08", "2026-09"])
        self.assertEqual(retained["holdoutRows"], 5000)
        self.assertEqual(retained["brier"], 0.18)
        self.assertEqual(retained["calibrationRows"], 500)
        self.assertEqual(retained["freshCalibrationErrorPoints"], 1.9)
        self.assertEqual(retained["replacementStatus"], "rejected")
        score["audit"]["predictiveModelSha256"] = "different-model"
        with self.assertRaisesRegex(ValueError, "different predictive model"):
            MODULE.build_facts(score, arrival, live)


    def test_legacy_calibration_bands_stay_separate_from_fresh_audit_metrics(
        self,
    ) -> None:
        score = {
            "von": "2024-07",
            "bis": "2026-05",
            "zurueckgehalten": ["2026-06", "2026-07"],
            "kalibrierungsfehler": 2.28,
            "kalibrierung": [
                {"band": "80-89", "predicted": 83.6, "observed": 86.8, "n": 10}
            ],
            "umstiegsbaender": 1.15,
            "audit": {
                "evaluationHoldout": ["2026-08", "2026-09"],
                "freshEvaluation": {
                    "brier": 0.21,
                    "logLoss": 0.62,
                    "rocAuc": 0.70,
                    "calibrationError": 1.82,
                    "worstTransferBand": 1.05,
                    "arrivalBrier": 0.15,
                    "arrivalLogLoss": 0.48,
                    "arrivalRocAuc": 0.69,
                },
                "predictiveModelSha256": "score-hash",
                "predictiveModelBytes": 370_000,
                "evaluationRows": 8,
                "directArrivalEvaluationRows": 6,
                "directArrivalPopulation": "direct-segments",
                "evaluationSourceFiles": 2,
                "replacementStatus": "rejected",
                "rejectedCandidate": {"failedGates": ["brier-regression"]},
                "staleAfter": "2026-09-01",
            },
        }
        arrival = {
            "target": "arrival-delay-minutes-given-not-cancelled",
            "population": "direct-segments",
            "p90OffsetMinutes": 1.0,
            "manifest": {
                "modelSha256": "arrival-hash",
                "modelBytes": 80_000,
                "trainingThrough": "2026-05",
                "selectedOn": ["2025-07"],
                "finalHoldout": ["2026-06"],
                "staleAfter": "2026-09-01",
                "data": {"files": [{"month": "2026-05"}]},
            },
            "evaluation": {
                "final": {
                    "metrics": {
                        "p50Pinball": 1.0,
                        "medianMae": 2.0,
                        "p90Coverage": 0.9,
                        "p90Pinball": 1.0,
                        "crossingRate": 0.0,
                    },
                    "baseline": {
                        "p50Pinball": 1.1,
                        "medianMae": 2.2,
                        "p90Coverage": 0.88,
                        "p90Pinball": 1.1,
                    },
                    "calibrationMonths": ["2025-06"],
                }
            },
        }

        reliability = MODULE.build_facts(score, arrival)["reliability"]

        self.assertEqual(reliability["trainingThrough"], "2026-05")
        self.assertEqual(reliability["finalHoldout"], ["2026-08", "2026-09"])
        self.assertEqual(reliability["calibrationRows"], 10)
        self.assertEqual(reliability["calibrationErrorPoints"], 2.28)
        self.assertEqual(reliability["freshCalibrationErrorPoints"], 1.82)
        self.assertEqual(reliability["worstTransferBandPoints"], 1.15)
        self.assertEqual(reliability["freshWorstTransferBandPoints"], 1.05)


if __name__ == "__main__":
    unittest.main()
