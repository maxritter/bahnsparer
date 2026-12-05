import importlib.util
import sys
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("record-score-audit.py")
SPEC = importlib.util.spec_from_file_location("record_score_audit", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class ScoreAuditTest(unittest.TestCase):
    def test_rejected_candidate_adds_audit_without_training_manifest(self) -> None:
        production = {
            "von": "2024-07",
            "bis": "2026-05",
            "zurueckgehalten": ["2026-06", "2026-07"],
            "mindestUmstiegMinuten": 5,
            "umstieg": {"basis": 0.0, "baeume": [], "merkmale": []},
            "ankunft": {"basis": 0.0, "baeume": [], "merkmale": []},
            "kalibrierung": [],
            "kalibrierungsfehler": 2.0,
            "umstiegsbaender": 1.0,
            "qualitaet": {"brier": 0.2, "logLoss": 0.6, "rocAuc": 0.7},
        }
        candidate = {
            "bis": "2026-05",
            "zurueckgehalten": ["2026-06", "2026-07"],
            "testzeilen": 4000,
            "ankunftstestzeilen": 3000,
            "ankunftspopulation": "one-deterministic-direct-segment-per-train-run",
            "manifest": {
                "modelSha256": "candidate-hash",
                "trainingCodeSha256": "code-hash",
                "staleAfter": "2026-09-01",
                "data": {"pinned": True, "files": [{"month": "2026-05"}]},
            },
            "promotion": {
                "eligible": False,
                "candidate": {"brier": 0.21},
                "production": {"brier": 0.20, "arrivalBrier": 0.15},
                "gates": [
                    {"name": "brier-regression", "passed": False, "detail": "red"}
                ],
            },
        }

        audited = MODULE.build_audited_production(production, candidate)

        self.assertNotIn("manifest", audited)
        self.assertFalse(audited["audit"]["trainingProvenanceVerified"])
        self.assertEqual(audited["audit"]["evaluationRows"], 4000)
        self.assertEqual(
            audited["audit"]["rejectedCandidate"]["failedGates"], ["brier-regression"]
        )
        self.assertEqual(
            audited["audit"]["predictiveModelSha256"],
            MODULE.FIT.model_hash(production),
        )

        production["manifest"] = {
            "modelSha256": MODULE.FIT.model_hash(production),
            "data": {"pinned": True, "files": [{"month": "2026-05"}]},
        }
        verified_audit = MODULE.build_audited_production(production, candidate)
        self.assertTrue(verified_audit["audit"]["trainingProvenanceVerified"])
        self.assertEqual(verified_audit["manifest"], production["manifest"])
        self.assertEqual(MODULE.FIT.model_hash(verified_audit), MODULE.FIT.model_hash(production))



if __name__ == "__main__":
    unittest.main()
