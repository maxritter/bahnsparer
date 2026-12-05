"""Generate public, drift-free model facts from the promoted JSON artifacts."""

import argparse
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def build_facts(
    score: dict[str, object],
    arrival: dict[str, object],
    live_arrival: dict[str, object] | None = None,
) -> dict[str, object]:
    score_manifest = score.get("manifest")
    score_audit = score.get("audit")
    arrival_manifest = arrival.get("manifest")
    if not isinstance(arrival_manifest, dict):
        raise TypeError("promoted arrival model needs a manifest")
    if isinstance(score_manifest, dict):
        reliability = {
            "modelSha256": score_manifest["modelSha256"],
            "trainingProvenanceVerified": True,
            "trainingRows": score["trainingszeilen"],
            "holdoutRows": score["testzeilen"],
            "arrivalTrainingRows": score["ankunftstrainingszeilen"],
            "arrivalHoldoutRows": score["ankunftstestzeilen"],
            "arrivalPopulation": score["ankunftspopulation"],
            "arrivalQuality": score["ankunftsqualitaet"],
            "brier": score["qualitaet"]["brier"],
            "logLoss": score["qualitaet"]["logLoss"],
            "rocAuc": score["qualitaet"]["rocAuc"],
            "calibrationErrorPoints": score["kalibrierungsfehler"],
            "freshCalibrationErrorPoints": score["kalibrierungsfehler"],
            "calibration": score["kalibrierung"],
            "calibrationRows": sum(row["n"] for row in score["kalibrierung"]),
            "calibrationProvenance": "verified-promoted-artifact",
            "worstTransferBandPoints": score["umstiegsbaender"],
            "freshWorstTransferBandPoints": score["umstiegsbaender"],
            "modelBytes": score_manifest["modelBytes"],
            "evaluationSourceFiles": len(score_manifest["data"]["files"]),
            "replacementStatus": "promoted",
            "staleAfter": score_manifest["staleAfter"],
        }
    elif isinstance(score_audit, dict):
        fresh = score_audit["freshEvaluation"]
        reliability = {
            "modelSha256": score_audit["predictiveModelSha256"],
            "trainingProvenanceVerified": False,
            "trainingRows": None,
            "holdoutRows": score_audit["evaluationRows"],
            "arrivalTrainingRows": None,
            "arrivalHoldoutRows": score_audit["directArrivalEvaluationRows"],
            "arrivalPopulation": score_audit["directArrivalPopulation"],
            "arrivalQuality": {
                "brier": fresh["arrivalBrier"],
                "logLoss": fresh["arrivalLogLoss"],
                "rocAuc": fresh["arrivalRocAuc"],
            },
            "brier": fresh["brier"],
            "logLoss": fresh["logLoss"],
            "rocAuc": fresh["rocAuc"],
            "calibrationErrorPoints": score["kalibrierungsfehler"],
            "freshCalibrationErrorPoints": fresh["calibrationError"],
            "calibration": score["kalibrierung"],
            "calibrationRows": sum(row["n"] for row in score["kalibrierung"]),
            "calibrationProvenance": "legacy-artifact-stored",
            "worstTransferBandPoints": score["umstiegsbaender"],
            "freshWorstTransferBandPoints": fresh["worstTransferBand"],
            "modelBytes": score_audit["predictiveModelBytes"],
            "evaluationSourceFiles": score_audit["evaluationSourceFiles"],
            "replacementStatus": score_audit["replacementStatus"],
            "rejectedCandidate": score_audit["rejectedCandidate"],
            "staleAfter": score_audit["staleAfter"],
        }
    else:
        raise TypeError("score model needs a verified manifest or explicit audit")
    if isinstance(score_manifest, dict) and isinstance(score_audit, dict):
        fresh = score_audit["freshEvaluation"]
        if score_audit["predictiveModelSha256"] != score_manifest["modelSha256"]:
            raise ValueError("fresh score audit refers to a different predictive model")
        reliability.update({
            "holdoutRows": score_audit["evaluationRows"],
            "arrivalHoldoutRows": score_audit["directArrivalEvaluationRows"],
            "arrivalPopulation": score_audit["directArrivalPopulation"],
            "arrivalQuality": {"brier": fresh["arrivalBrier"],
                               "logLoss": fresh["arrivalLogLoss"],
                               "rocAuc": fresh["arrivalRocAuc"]},
            "brier": fresh["brier"], "logLoss": fresh["logLoss"], "rocAuc": fresh["rocAuc"],
            "freshCalibrationErrorPoints": fresh["calibrationError"],
            "freshWorstTransferBandPoints": fresh["worstTransferBand"],
            "calibrationProvenance": "verified-retained-artifact-stored",
            "evaluationSourceFiles": score_audit["evaluationSourceFiles"],
            "replacementStatus": score_audit["replacementStatus"],
            "rejectedCandidate": score_audit["rejectedCandidate"],
            "staleAfter": score_audit["staleAfter"],
        })
    reliability.update(
        {
            "trainingFrom": score["von"],
            "trainingThrough": score["bis"],
            "finalHoldout": (
                score_audit.get("evaluationHoldout", score["zurueckgehalten"])
                if isinstance(score_audit, dict)
                else score_manifest.get("finalHoldout", score["zurueckgehalten"])
            ),
        }
    )
    original_final = arrival["evaluation"]["final"]
    arrival_audit = arrival.get("audit", {})
    if arrival_audit and arrival_audit["predictiveModelSha256"] != arrival_manifest["modelSha256"]:
        raise ValueError("fresh arrival audit refers to a different predictive model")
    final = arrival_audit.get("freshEvaluation", original_final)
    metrics = final["metrics"]
    baseline = final["baseline"]
    facts = {
        "schemaVersion": 2 if live_arrival is not None else 1,
        "reliability": reliability,
        "arrivalWindow": {
            "modelSha256": arrival_manifest["modelSha256"],
            "target": arrival["target"],
            "population": arrival["population"],
            "trainingThrough": arrival_manifest["trainingThrough"],
            "selectedOn": arrival_manifest["selectedOn"],
            "finalHoldout": arrival_audit.get("evaluationHoldout", arrival_manifest["finalHoldout"]),
            "calibrationMonths": original_final["calibrationMonths"],
            "p90OffsetMinutes": arrival["p90OffsetMinutes"],
            "p50Pinball": metrics["p50Pinball"],
            "p50BaselinePinball": baseline["p50Pinball"],
            "medianMae": metrics["medianMae"],
            "medianBaselineMae": baseline["medianMae"],
            "p90Pinball": metrics["p90Pinball"],
            "p90BaselinePinball": baseline["p90Pinball"],
            "p90Coverage": metrics["p90Coverage"],
            "p90BaselineCoverage": baseline["p90Coverage"],
            "crossingRate": metrics["crossingRate"],
            "modelBytes": arrival_manifest["modelBytes"],
            "sourceFiles": len(arrival_manifest["data"]["files"]),
            "staleAfter": arrival_manifest["staleAfter"],
        },
    }
    if live_arrival is not None:
        manifest = live_arrival.get("manifest")
        evaluation = live_arrival.get("evaluation")
        if not isinstance(manifest, dict) or not isinstance(evaluation, dict):
            raise TypeError("promoted live arrival model needs manifest and evaluation")
        protocol = evaluation["protocol"]
        final_live = evaluation["final"]
        facts["liveArrival"] = {
            "modelSha256": manifest["modelSha256"],
            "target": live_arrival["target"],
            "horizons": live_arrival["horizons"],
            "training": protocol["training"],
            "calibrationMonths": protocol["calibration"],
            "selectedOn": protocol["selection"],
            "finalHoldout": protocol["final"],
            "splitRows": protocol["rows"],
            "scopeCorrection": protocol["scopeCorrectionAfterFirstFinalReadout"],
            "p90OffsetMinutes": live_arrival["p90OffsetMinutes"],
            "medianMae": final_live["metrics"]["p50Mae"],
            "medianBaselineMae": final_live["baseline"]["p50Mae"],
            "p50Pinball": final_live["metrics"]["p50Pinball"],
            "p50BaselinePinball": final_live["baseline"]["p50Pinball"],
            "p90Pinball": final_live["metrics"]["p90Pinball"],
            "p90BaselinePinball": final_live["baseline"]["p90Pinball"],
            "p90Coverage": final_live["metrics"]["p90Coverage"],
            "p90BaselineCoverage": final_live["baseline"]["p90Coverage"],
            "modelBytes": manifest["modelBytes"],
            "sourceFiles": manifest["sourceFiles"],
        }
    return facts


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--score", type=Path, default=ROOT / "app/src/data/score-model.json"
    )
    parser.add_argument(
        "--arrival",
        type=Path,
        default=ROOT / "app/src/data/arrival-window-model.json",
    )
    parser.add_argument(
        "--live-arrival",
        type=Path,
        default=ROOT / "app/src/data/live-arrival-model.json",
    )
    parser.add_argument("--output", type=Path, default=ROOT / "docs/model-facts.json")
    parser.add_argument(
        "--site-output", type=Path, default=ROOT / "site/src/data/model-facts.json"
    )
    args = parser.parse_args()

    facts = build_facts(
        json.loads(args.score.read_text(encoding="utf8")),
        json.loads(args.arrival.read_text(encoding="utf8")),
        json.loads(args.live_arrival.read_text(encoding="utf8")),
    )
    encoded = json.dumps(facts, ensure_ascii=True, indent=2, sort_keys=True) + "\n"
    for output in (args.output, args.site_output):
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(encoded, encoding="utf8")
        print(output)


if __name__ == "__main__":
    main()
