import contextlib
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("record-score-audit.py")
SPEC = importlib.util.spec_from_file_location("record_score_audit", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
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



def production_model() -> dict:
    return {
        "von": "2024-07",
        "bis": "2026-05",
        "zurueckgehalten": ["2026-06", "2026-07"],
        "mindestUmstiegMinuten": 5,
        "umstieg": {"basis": 0.0, "baeume": [], "merkmale": []},
        "ankunft": {"basis": 0.0, "baeume": [], "merkmale": []},
        "kalibrierung": [],
        "qualitaet": {"brier": 0.2, "logLoss": 0.6, "rocAuc": 0.7},
    }


def rejected_candidate(**changes: object) -> dict:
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
            "production": {"brier": 0.20},
            "gates": [
                {"name": "pinned-data", "passed": True, "detail": "ok"},
                {"name": "brier-regression", "passed": False, "detail": "red"},
                {"name": "artifact-size", "passed": False, "detail": "big"},
            ],
        },
    }
    candidate.update(changes)
    return candidate


class AuditRefusalTest(unittest.TestCase):
    def test_refuses_a_candidate_whose_data_is_not_pinned(self) -> None:
        candidate = rejected_candidate()
        candidate["manifest"]["data"]["pinned"] = False

        with self.assertRaisesRegex(ValueError, "not byte-verified and pinned"):
            MODULE.build_audited_production(production_model(), candidate)

    def test_refuses_a_candidate_without_a_manifest(self) -> None:
        candidate = rejected_candidate()
        del candidate["manifest"]

        with self.assertRaisesRegex(ValueError, "not byte-verified and pinned"):
            MODULE.build_audited_production(production_model(), candidate)

    def test_refuses_a_promoted_candidate(self) -> None:
        candidate = rejected_candidate()
        candidate["promotion"]["eligible"] = True

        with self.assertRaisesRegex(ValueError, "expects a rejected replacement"):
            MODULE.build_audited_production(production_model(), candidate)

    def test_refuses_a_candidate_without_a_promotion_report(self) -> None:
        candidate = rejected_candidate()
        del candidate["promotion"]

        with self.assertRaisesRegex(ValueError, "expects a rejected replacement"):
            MODULE.build_audited_production(production_model(), candidate)

    def test_refuses_a_rejection_that_names_no_failed_gate(self) -> None:
        candidate = rejected_candidate()
        for gate in candidate["promotion"]["gates"]:
            gate["passed"] = True

        with self.assertRaisesRegex(ValueError, "does not record a failed gate"):
            MODULE.build_audited_production(production_model(), candidate)

    def test_does_not_mutate_the_production_model_it_was_given(self) -> None:
        production = production_model()
        snapshot = json.loads(json.dumps(production))

        MODULE.build_audited_production(production, rejected_candidate())

        self.assertEqual(production, snapshot)


class AuditContentTest(unittest.TestCase):
    def test_records_every_failed_gate_and_the_candidate_evidence(self) -> None:
        audited = MODULE.build_audited_production(
            production_model(), rejected_candidate()
        )["audit"]

        self.assertEqual(
            audited["rejectedCandidate"]["failedGates"],
            ["brier-regression", "artifact-size"],
        )
        self.assertEqual(
            [gate["detail"] for gate in audited["rejectedCandidate"]["gateDetails"]],
            ["red", "big"],
        )
        self.assertEqual(audited["rejectedCandidate"]["modelSha256"], "candidate-hash")
        self.assertEqual(audited["rejectedCandidate"]["metrics"], {"brier": 0.21})
        self.assertEqual(audited["replacementStatus"], "rejected")
        self.assertEqual(audited["freshEvaluation"], {"brier": 0.20})
        self.assertEqual(audited["evaluationHoldout"], ["2026-06", "2026-07"])
        self.assertEqual(audited["directArrivalEvaluationRows"], 3000)
        self.assertEqual(audited["evaluationSourceFiles"], 1)
        self.assertEqual(audited["evaluationCodeSha256"], "code-hash")
        self.assertEqual(audited["staleAfter"], "2026-09-01")

    def test_reports_the_size_of_the_predictive_payload_it_kept(self) -> None:
        production = production_model()

        audit = MODULE.build_audited_production(production, rejected_candidate())[
            "audit"
        ]

        self.assertEqual(
            audit["predictiveModelBytes"],
            len(MODULE.FIT.canonical_json(MODULE.FIT.model_content(production))),
        )

    def test_a_verified_manifest_with_unpinned_data_is_not_called_verified(self) -> None:
        production = production_model()
        production["manifest"] = {
            "modelSha256": MODULE.FIT.model_hash(production),
            "data": {"pinned": False, "files": []},
        }

        audit = MODULE.build_audited_production(production, rejected_candidate())[
            "audit"
        ]

        self.assertFalse(audit["trainingProvenanceVerified"])
        self.assertIn("cannot be verified retroactively", audit["trainingProvenanceNote"])

    def test_a_manifest_with_a_stale_hash_is_not_called_verified(self) -> None:
        production = production_model()
        production["manifest"] = {
            "modelSha256": "0" * 64,
            "data": {"pinned": True, "files": []},
        }

        audited = MODULE.build_audited_production(production, rejected_candidate())

        self.assertFalse(audited["audit"]["trainingProvenanceVerified"])

    def test_a_verified_pinned_manifest_is_retained_and_noted(self) -> None:
        production = production_model()
        production["manifest"] = {
            "modelSha256": MODULE.FIT.model_hash(production),
            "data": {"pinned": True, "files": []},
        }

        audited = MODULE.build_audited_production(production, rejected_candidate())

        self.assertTrue(audited["audit"]["trainingProvenanceVerified"])
        self.assertIn("verified training manifest", audited["audit"]["trainingProvenanceNote"])

    def test_the_audit_never_changes_the_hash_of_what_the_app_predicts_with(self) -> None:
        production = production_model()

        audited = MODULE.build_audited_production(production, rejected_candidate())

        self.assertEqual(
            MODULE.FIT.model_hash(audited), MODULE.FIT.model_hash(production)
        )

    def test_a_changed_predictive_payload_is_detected_and_refused(self) -> None:
        # model_hash is read before and after the audit is attached; a hash that
        # moved means the audit touched a predictive field.
        hashes = iter(["before", "after"])
        with (
            patch.object(MODULE.FIT, "model_hash", side_effect=lambda _: next(hashes)),
            self.assertRaisesRegex(AssertionError, "changed the predictive score payload"),
        ):
            MODULE.build_audited_production(production_model(), rejected_candidate())


class AuditCommandTest(unittest.TestCase):
    def run_main(self, *arguments: str) -> str:
        buffer = io.StringIO()
        with (
            patch.object(sys, "argv", ["record-score-audit.py", *arguments]),
            contextlib.redirect_stdout(buffer),
        ):
            MODULE.main()
        return buffer.getvalue()

    def write(self, directory: str, name: str, payload: dict) -> Path:
        path = Path(directory) / name
        path.write_text(json.dumps(payload), encoding="utf8")
        return path

    def test_writes_the_audited_model_over_production_and_prints_its_path(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            production = self.write(directory, "production.json", production_model())
            candidate = self.write(directory, "candidate.json", rejected_candidate())

            output = self.run_main(
                "--production", str(production), "--candidate", str(candidate)
            )

            written = json.loads(production.read_text(encoding="utf8"))
            self.assertEqual(output.strip(), str(production))
            self.assertEqual(written["audit"]["replacementStatus"], "rejected")
            self.assertEqual(written["bis"], "2026-05")
            self.assertEqual(
                MODULE.FIT.model_hash(written),
                MODULE.FIT.model_hash(production_model()),
            )
            self.assertEqual(
                sorted(path.name for path in Path(directory).iterdir()),
                ["candidate.json", "production.json"],
            )

    def test_if_rejected_leaves_production_alone_when_the_candidate_was_promoted(
        self,
    ) -> None:
        promoted = rejected_candidate()
        promoted["promotion"]["eligible"] = True
        with tempfile.TemporaryDirectory() as directory:
            production = self.write(directory, "production.json", production_model())
            before = production.read_bytes()
            candidate = self.write(directory, "candidate.json", promoted)

            output = self.run_main(
                "--production",
                str(production),
                "--candidate",
                str(candidate),
                "--if-rejected",
            )

            self.assertIn("no legacy audit needed", output)
            self.assertEqual(production.read_bytes(), before)

    def test_if_rejected_still_audits_a_rejected_candidate(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            production = self.write(directory, "production.json", production_model())
            candidate = self.write(directory, "candidate.json", rejected_candidate())

            self.run_main(
                "--production",
                str(production),
                "--candidate",
                str(candidate),
                "--if-rejected",
            )

            self.assertIn("audit", json.loads(production.read_text(encoding="utf8")))

    def test_a_promoted_candidate_without_if_rejected_is_refused_and_unwritten(
        self,
    ) -> None:
        promoted = rejected_candidate()
        promoted["promotion"]["eligible"] = True
        with tempfile.TemporaryDirectory() as directory:
            production = self.write(directory, "production.json", production_model())
            before = production.read_bytes()
            candidate = self.write(directory, "candidate.json", promoted)

            with (
                patch.object(
                    sys,
                    "argv",
                    [
                        "record-score-audit.py",
                        "--production",
                        str(production),
                        "--candidate",
                        str(candidate),
                    ],
                ),
                self.assertRaises(ValueError),
            ):
                MODULE.main()

            self.assertEqual(production.read_bytes(), before)

    def test_the_candidate_argument_is_required(self) -> None:
        stderr = io.StringIO()
        with (
            patch.object(sys, "argv", ["record-score-audit.py"]),
            contextlib.redirect_stderr(stderr),
            self.assertRaises(SystemExit) as stop,
        ):
            MODULE.main()

        self.assertEqual(stop.exception.code, 2)
        self.assertIn("--candidate", stderr.getvalue())

    def test_a_missing_production_file_is_an_error_not_a_silent_create(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            candidate = self.write(directory, "candidate.json", rejected_candidate())
            missing = Path(directory) / "absent.json"

            with (
                patch.object(
                    sys,
                    "argv",
                    [
                        "record-score-audit.py",
                        "--production",
                        str(missing),
                        "--candidate",
                        str(candidate),
                    ],
                ),
                self.assertRaises(FileNotFoundError),
            ):
                MODULE.main()

            self.assertFalse(missing.exists())

if __name__ == "__main__":
    unittest.main()
