import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("generate-model-facts.py")
SPEC = importlib.util.spec_from_file_location("generate_model_facts", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


def quantile_metrics(p50_pinball, median_mae, p90_coverage, p90_pinball, crossing_rate=None):
    metrics = {
        "p50Pinball": p50_pinball,
        "medianMae": median_mae,
        "p90Coverage": p90_coverage,
        "p90Pinball": p90_pinball,
    }
    if crossing_rate is not None:
        metrics["crossingRate"] = crossing_rate
    return metrics


def arrival_artifact(*, population, offset, model_bytes, selected_on, final_holdout, metrics, baseline):
    """A promoted arrival-window artifact trained through 2026-05."""
    return {
        "target": "arrival-delay-minutes-given-not-cancelled",
        "population": population,
        "p90OffsetMinutes": offset,
        "manifest": {
            "modelSha256": "arrival-hash",
            "modelBytes": model_bytes,
            "trainingThrough": "2026-05",
            "selectedOn": selected_on,
            "finalHoldout": final_holdout,
            "staleAfter": "2026-09-01",
            "data": {"files": [{"month": "2026-05"}]},
        },
        "evaluation": {
            "final": {
                "metrics": metrics,
                "baseline": baseline,
                "calibrationMonths": ["2025-06"],
            }
        },
    }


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
        arrival = arrival_artifact(
            population="one-deterministic-direct-segment-per-train-run",
            offset=3.5,
            model_bytes=86_000,
            selected_on=["2025-07", "2025-08"],
            final_holdout=["2026-06", "2026-07"],
            metrics=quantile_metrics(3.0, 6.0, 0.9, 3.0, crossing_rate=0.0),
            baseline=quantile_metrics(3.2, 6.4, 0.84, 3.4),
        )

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
                "metrics": quantile_metrics(1.5, 3.0, 0.913, 1.4, crossing_rate=0.0),
                "baseline": quantile_metrics(1.6, 3.2, 0.902, 1.5),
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
        arrival = arrival_artifact(
            population="direct-segments",
            offset=1.0,
            model_bytes=80_000,
            selected_on=["2025-07"],
            final_holdout=["2026-06"],
            metrics=quantile_metrics(1.0, 2.0, 0.9, 1.0, crossing_rate=0.0),
            baseline=quantile_metrics(1.1, 2.2, 0.88, 1.1),
        )

        reliability = MODULE.build_facts(score, arrival)["reliability"]

        self.assertEqual(reliability["trainingThrough"], "2026-05")
        self.assertEqual(reliability["finalHoldout"], ["2026-08", "2026-09"])
        self.assertEqual(reliability["calibrationRows"], 10)
        self.assertEqual(reliability["calibrationErrorPoints"], 2.28)
        self.assertEqual(reliability["freshCalibrationErrorPoints"], 1.82)
        self.assertEqual(reliability["worstTransferBandPoints"], 1.15)
        self.assertEqual(reliability["freshWorstTransferBandPoints"], 1.05)

    def test_each_output_follows_its_trees_indentation(self) -> None:
        facts = {"b": {"x": "\u00e4"}, "a": 1}
        docs = MODULE.encode_facts(facts, MODULE.DOCS_INDENT)
        site = MODULE.encode_facts(facts, MODULE.SITE_INDENT)
        self.assertEqual(docs, '{\n\t"a": 1,\n\t"b": {\n\t\t"x": "\\u00e4"\n\t}\n}\n')
        self.assertEqual(site, '{\n  "a": 1,\n  "b": {\n    "x": "\\u00e4"\n  }\n}\n')


def promoted_score(**overrides):
    """A promoted score artifact with a verified manifest and no audit."""
    score = {
        "von": "2024-07",
        "bis": "2026-05",
        "zurueckgehalten": ["2026-06", "2026-07"],
        "trainingszeilen": 10_000,
        "testzeilen": 4_000,
        "ankunftstrainingszeilen": 8_000,
        "ankunftstestzeilen": 3_000,
        "ankunftspopulation": "direct-segments",
        "ankunftsqualitaet": {"brier": 0.19, "logLoss": 0.58, "rocAuc": 0.72},
        "kalibrierungsfehler": 2.1,
        "kalibrierung": [
            {"band": "80-89", "predicted": 84.0, "observed": 85.0, "n": 500},
            {"band": "90-99", "predicted": 95.0, "observed": 94.0, "n": 250},
        ],
        "umstiegsbaender": 1.2,
        "qualitaet": {"brier": 0.2, "logLoss": 0.6, "rocAuc": 0.7},
        "manifest": {
            "modelSha256": "score-hash",
            "modelBytes": 370_000,
            "staleAfter": "2026-09-01",
            "data": {"files": [{"month": "2026-05"}, {"month": "2026-04"}]},
        },
    }
    score.update(overrides)
    return score


def standard_arrival():
    return arrival_artifact(
        population="direct-segments",
        offset=1.0,
        model_bytes=80_000,
        selected_on=["2025-07"],
        final_holdout=["2026-06"],
        metrics=quantile_metrics(1.0, 2.0, 0.9, 1.0, crossing_rate=0.0),
        baseline=quantile_metrics(1.1, 2.2, 0.88, 1.1),
    )


def fresh_score_audit(model_sha="score-hash"):
    return {
        "predictiveModelSha256": model_sha,
        "predictiveModelBytes": 360_000,
        "evaluationRows": 5000,
        "directArrivalEvaluationRows": 4500,
        "directArrivalPopulation": "direct-segments-fresh",
        "evaluationSourceFiles": 27,
        "replacementStatus": "retained",
        "rejectedCandidate": None,
        "staleAfter": "2026-11-01",
        "freshEvaluation": {
            "brier": 0.18, "logLoss": 0.55, "rocAuc": 0.75,
            "arrivalBrier": 0.16, "arrivalLogLoss": 0.5, "arrivalRocAuc": 0.74,
            "calibrationError": 1.9, "worstTransferBand": 1.1,
        },
    }


class ModelFactsContractTest(unittest.TestCase):
    def test_audit_arrival_quality_picks_the_three_arrival_figures(self) -> None:
        fresh = {
            "arrivalBrier": 0.1, "arrivalLogLoss": 0.2, "arrivalRocAuc": 0.3,
            "brier": 9, "logLoss": 9, "rocAuc": 9,
        }
        self.assertEqual(
            MODULE.audit_arrival_quality(fresh),
            {"brier": 0.1, "logLoss": 0.2, "rocAuc": 0.3},
        )

    def test_arrival_without_a_verified_manifest_is_refused(self) -> None:
        arrival = standard_arrival()
        for broken in ({"manifest": None}, {"manifest": "sha"}):
            with self.subTest(broken=broken):
                with self.assertRaisesRegex(TypeError, "arrival model needs a manifest"):
                    MODULE.build_facts(promoted_score(), {**arrival, **broken})
        del arrival["manifest"]
        with self.assertRaisesRegex(TypeError, "arrival model needs a manifest"):
            MODULE.build_facts(promoted_score(), arrival)

    def test_score_with_neither_manifest_nor_audit_is_refused(self) -> None:
        score = promoted_score()
        del score["manifest"]
        with self.assertRaisesRegex(TypeError, "verified manifest or explicit audit"):
            MODULE.build_facts(score, standard_arrival())
        score["manifest"] = "not-a-dict"
        score["audit"] = ["not-a-dict"]
        with self.assertRaisesRegex(TypeError, "verified manifest or explicit audit"):
            MODULE.reliability_facts(score)

    def test_without_live_arrival_the_schema_stays_at_version_one(self) -> None:
        facts = MODULE.build_facts(promoted_score(), standard_arrival())
        self.assertEqual(facts["schemaVersion"], 1)
        self.assertEqual(set(facts), {"schemaVersion", "reliability", "arrivalWindow"})

    def test_manifest_only_score_reports_stored_figures_as_promoted(self) -> None:
        reliability = MODULE.reliability_facts(promoted_score())
        self.assertTrue(reliability["trainingProvenanceVerified"])
        self.assertEqual(reliability["replacementStatus"], "promoted")
        self.assertEqual(reliability["calibrationProvenance"], "verified-promoted-artifact")
        self.assertEqual(reliability["calibrationRows"], 750)
        self.assertEqual(reliability["evaluationSourceFiles"], 2)
        self.assertEqual(reliability["arrivalQuality"]["rocAuc"], 0.72)
        self.assertEqual(reliability["trainingFrom"], "2024-07")
        self.assertEqual(reliability["trainingThrough"], "2026-05")
        # No manifest finalHoldout: the stored holdout months stand in for it.
        self.assertEqual(reliability["finalHoldout"], ["2026-06", "2026-07"])

    def test_seasonal_correction_months_are_reported_from_the_artifact(self) -> None:
        plain = MODULE.reliability_facts(promoted_score())
        self.assertEqual(plain["seasonalCorrectionMonths"], [])
        score = promoted_score()
        score["kalibrierungsmonate"] = ["2024-10", "2024-11"]
        score["korrekturNachMonat"] = {"11": {}, "10": {}}
        seasonal = MODULE.reliability_facts(score)
        self.assertEqual(seasonal["calibrationMonths"], ["2024-10", "2024-11"])
        self.assertEqual(seasonal["seasonalCorrectionMonths"], ["10", "11"])

    def test_manifest_final_holdout_wins_over_the_stored_holdout_months(self) -> None:
        score = promoted_score()
        score["manifest"]["finalHoldout"] = ["2026-08"]
        self.assertEqual(MODULE.reliability_facts(score)["finalHoldout"], ["2026-08"])

    def test_audit_only_score_is_marked_as_unverified_legacy_data(self) -> None:
        score = promoted_score(audit=fresh_score_audit())
        del score["manifest"]
        reliability = MODULE.reliability_facts(score)
        self.assertFalse(reliability["trainingProvenanceVerified"])
        self.assertIsNone(reliability["trainingRows"])
        self.assertIsNone(reliability["arrivalTrainingRows"])
        self.assertEqual(reliability["modelSha256"], "score-hash")
        self.assertEqual(reliability["modelBytes"], 360_000)
        self.assertEqual(reliability["calibrationProvenance"], "legacy-artifact-stored")
        self.assertEqual(reliability["calibrationErrorPoints"], 2.1)
        self.assertEqual(reliability["freshCalibrationErrorPoints"], 1.9)
        self.assertEqual(reliability["arrivalQuality"], {"brier": 0.16, "logLoss": 0.5, "rocAuc": 0.74})
        # Without an explicit evaluation holdout the stored holdout months apply.
        self.assertEqual(reliability["finalHoldout"], ["2026-06", "2026-07"])

    def test_retained_model_takes_fresh_figures_but_keeps_its_training_provenance(self) -> None:
        score = promoted_score(audit=fresh_score_audit())
        reliability = MODULE.reliability_facts(score)
        self.assertTrue(reliability["trainingProvenanceVerified"])
        self.assertEqual(reliability["trainingRows"], 10_000)
        self.assertEqual(reliability["holdoutRows"], 5000)
        self.assertEqual(reliability["arrivalPopulation"], "direct-segments-fresh")
        self.assertEqual(reliability["calibrationProvenance"], "verified-retained-artifact-stored")
        # The promoted model bytes and sha are not replaced by the audit.
        self.assertEqual(reliability["modelBytes"], 370_000)
        self.assertEqual(reliability["replacementStatus"], "retained")

    def test_audit_for_another_model_is_refused(self) -> None:
        score = promoted_score(audit=fresh_score_audit("someone-elses-model"))
        with self.assertRaisesRegex(ValueError, "different predictive model"):
            MODULE.retained_audit_reliability(score["manifest"], score["audit"])

    def test_arrival_audit_for_another_model_is_refused(self) -> None:
        arrival = standard_arrival()
        arrival["audit"] = {
            "predictiveModelSha256": "other",
            "freshEvaluation": arrival["evaluation"]["final"],
        }
        with self.assertRaisesRegex(ValueError, "arrival audit refers to a different"):
            MODULE.build_facts(promoted_score(), arrival)

    def test_arrival_audit_without_holdout_keeps_the_manifest_holdout(self) -> None:
        arrival = standard_arrival()
        arrival["audit"] = {
            "predictiveModelSha256": "arrival-hash",
            "freshEvaluation": {
                **arrival["evaluation"]["final"],
                "metrics": quantile_metrics(0.5, 1.0, 0.95, 0.4, crossing_rate=0.01),
            },
        }
        window = MODULE.arrival_window_facts(arrival, arrival["manifest"])
        self.assertEqual(window["finalHoldout"], ["2026-06"])
        self.assertEqual(window["medianMae"], 1.0)
        self.assertEqual(window["crossingRate"], 0.01)
        self.assertEqual(window["sourceFiles"], 1)
        self.assertEqual(window["trainingThrough"], "2026-05")

    def test_live_arrival_needs_both_manifest_and_evaluation(self) -> None:
        for broken in (
            {},
            {"manifest": {"modelSha256": "x"}},
            {"evaluation": {"protocol": {}}},
            {"manifest": "x", "evaluation": {}},
            {"manifest": {}, "evaluation": "y"},
        ):
            with self.subTest(broken=broken):
                with self.assertRaisesRegex(TypeError, "manifest and evaluation"):
                    MODULE.live_arrival_facts(broken)


class ModelFactsMainTest(unittest.TestCase):
    def test_main_writes_the_same_facts_to_docs_and_site_with_each_trees_indent(self) -> None:
        live = {
            "target": "live-target",
            "horizons": [15, 30],
            "p90OffsetMinutes": 1.5,
            "manifest": {"modelSha256": "live-hash", "modelBytes": 9, "sourceFiles": 3},
            "evaluation": {
                "protocol": {
                    "training": "2025-01..05", "calibration": ["2025-06"],
                    "selection": ["2025-07"], "final": ["2025-09"], "rows": {"final": 2},
                    "scopeCorrectionAfterFirstFinalReadout": {"removedHorizons": [0]},
                },
                "final": {
                    "metrics": {"p50Mae": 5, "p50Pinball": 2, "p90Pinball": 2, "p90Coverage": 0.9},
                    "baseline": {"p50Mae": 6, "p50Pinball": 3, "p90Pinball": 3, "p90Coverage": 0.8},
                },
            },
        }
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            inputs = {
                "score": promoted_score(),
                "arrival": standard_arrival(),
                "live": live,
            }
            for name, payload in inputs.items():
                (root / f"{name}.json").write_text(json.dumps(payload), encoding="utf8")
            docs = root / "docs" / "nested" / "model-facts.json"
            site = root / "site" / "model-facts.json"
            arguments = [
                "generate-model-facts.py",
                "--score", str(root / "score.json"),
                "--arrival", str(root / "arrival.json"),
                "--live-arrival", str(root / "live.json"),
                "--output", str(docs),
                "--site-output", str(site),
            ]
            output = io.StringIO()
            with patch.object(sys, "argv", arguments), contextlib.redirect_stdout(output):
                MODULE.main()

            self.assertEqual(output.getvalue().splitlines(), [str(docs), str(site)])
            docs_text = docs.read_text(encoding="utf8")
            site_text = site.read_text(encoding="utf8")
            self.assertTrue(docs_text.startswith('{\n\t"arrivalWindow"'))
            self.assertTrue(site_text.startswith('{\n  "arrivalWindow"'))
            self.assertTrue(docs_text.endswith("}\n") and site_text.endswith("}\n"))
            facts = json.loads(docs_text)
            self.assertEqual(facts, json.loads(site_text))
            self.assertEqual(facts["schemaVersion"], 2)
            self.assertEqual(facts["liveArrival"]["modelSha256"], "live-hash")
            self.assertEqual(
                MODULE.build_facts(inputs["score"], inputs["arrival"], inputs["live"]), facts
            )

    def test_main_fails_without_writing_when_an_input_is_invalid(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            broken_arrival = standard_arrival()
            del broken_arrival["manifest"]
            for name, payload in (
                ("score", promoted_score()),
                ("arrival", broken_arrival),
                ("live", {}),
            ):
                (root / f"{name}.json").write_text(json.dumps(payload), encoding="utf8")
            docs = root / "docs.json"
            arguments = [
                "generate-model-facts.py",
                "--score", str(root / "score.json"),
                "--arrival", str(root / "arrival.json"),
                "--live-arrival", str(root / "live.json"),
                "--output", str(docs),
                "--site-output", str(root / "site.json"),
            ]
            with patch.object(sys, "argv", arguments):
                with self.assertRaisesRegex(TypeError, "arrival model needs a manifest"):
                    MODULE.main()
            self.assertFalse(docs.exists())
            self.assertFalse((root / "site.json").exists())


if __name__ == "__main__":
    unittest.main()
