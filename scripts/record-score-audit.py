"""Attach a fresh evaluation while retaining the deployed score predictions."""

import argparse
import copy
import importlib.util
import json
import sys
from pathlib import Path

FIT_SCRIPT = Path(__file__).with_name("fit-verbindungs-score.py")
SPEC = importlib.util.spec_from_file_location("fit_verbindungs_score", FIT_SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {FIT_SCRIPT}")
FIT = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = FIT
SPEC.loader.exec_module(FIT)

ROOT = Path(__file__).resolve().parent.parent


def build_audited_production(
    production: dict[str, object], candidate: dict[str, object]
) -> dict[str, object]:
    manifest = candidate.get("manifest")
    promotion = candidate.get("promotion")
    if not isinstance(manifest, dict) or not manifest["data"]["pinned"]:
        raise ValueError("candidate evaluation data is not byte-verified and pinned")
    if not isinstance(promotion, dict) or promotion["eligible"]:
        raise ValueError("score audit expects a rejected replacement candidate")
    failed = [gate for gate in promotion["gates"] if not gate["passed"]]
    if not failed:
        raise ValueError("rejected candidate does not record a failed gate")

    audited = copy.deepcopy(production)
    before = FIT.model_hash(production)
    training_verified = (
        FIT.verify_model_hash(production)
        and bool(production["manifest"].get("data", {}).get("pinned"))
    )
    audited["audit"] = {
        "schemaVersion": 1,
        "predictiveModelSha256": before,
        "predictiveModelBytes": len(FIT.canonical_json(FIT.model_content(production))),
        "trainingProvenanceVerified": training_verified,
        "trainingProvenanceNote": (
            "retained model keeps its verified training manifest"
            if training_verified else
            "legacy training bytes were not retained and cannot be verified retroactively"
        ),
        "freshEvaluation": promotion["production"],
        "evaluationHoldout": candidate["zurueckgehalten"],
        "evaluationRows": candidate["testzeilen"],
        "directArrivalEvaluationRows": candidate["ankunftstestzeilen"],
        "directArrivalPopulation": candidate["ankunftspopulation"],
        "evaluationSourceFiles": len(manifest["data"]["files"]),
        "evaluationData": manifest["data"],
        "evaluationCodeSha256": manifest["trainingCodeSha256"],
        "staleAfter": manifest["staleAfter"],
        "replacementStatus": "rejected",
        "rejectedCandidate": {
            "modelSha256": manifest["modelSha256"],
            "metrics": promotion["candidate"],
            "failedGates": [gate["name"] for gate in failed],
            "gateDetails": failed,
        },
    }
    if FIT.model_hash(audited) != before:
        raise AssertionError("audit changed the predictive score payload")
    return audited


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--production", type=Path, default=ROOT / "app/src/data/score-model.json"
    )
    parser.add_argument("--candidate", type=Path, required=True)
    parser.add_argument(
        "--if-rejected",
        action="store_true",
        help="do nothing when the candidate was promoted",
    )
    args = parser.parse_args()
    production = json.loads(args.production.read_text(encoding="utf8"))
    candidate = json.loads(args.candidate.read_text(encoding="utf8"))
    if args.if_rejected and candidate["promotion"]["eligible"]:
        print("score candidate was promoted; no legacy audit needed")
        return
    audited = build_audited_production(production, candidate)
    FIT.write_candidate(audited, args.production)
    print(args.production)


if __name__ == "__main__":
    main()
