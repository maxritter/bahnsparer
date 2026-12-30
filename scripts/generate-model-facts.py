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
    arrival_manifest = arrival.get("manifest")
    if not isinstance(arrival_manifest, dict):
        raise TypeError("promoted arrival model needs a manifest")
    facts = {
        "schemaVersion": 2 if live_arrival is not None else 1,
        "reliability": reliability_facts(score),
        "arrivalWindow": arrival_window_facts(arrival, arrival_manifest),
    }
    if live_arrival is not None:
        facts["liveArrival"] = live_arrival_facts(live_arrival)
    return facts


def audit_arrival_quality(fresh: dict[str, object]) -> dict[str, object]:
    return {
        "brier": fresh["arrivalBrier"],
        "logLoss": fresh["arrivalLogLoss"],
        "rocAuc": fresh["arrivalRocAuc"],
    }


def reliability_facts(score: dict[str, object]) -> dict[str, object]:
    """Reliability-score facts from a verified manifest, an audit, or both."""
    score_manifest = score.get("manifest")
    score_audit = score.get("audit")
    has_manifest = isinstance(score_manifest, dict)
    has_audit = isinstance(score_audit, dict)
    if has_manifest:
        reliability = promoted_reliability(score, score_manifest)
    elif has_audit:
        reliability = audited_reliability(score, score_audit)
    else:
        raise TypeError("score model needs a verified manifest or explicit audit")
    if has_manifest and has_audit:
        reliability.update(retained_audit_reliability(score_manifest, score_audit))
    if has_audit:
        final_holdout = score_audit.get("evaluationHoldout", score["zurueckgehalten"])
    else:
        final_holdout = score_manifest.get("finalHoldout", score["zurueckgehalten"])
    reliability.update(
        {
            "trainingFrom": score["von"],
            "trainingThrough": score["bis"],
            "finalHoldout": final_holdout,
            # Months the probability correction was learned on, and the calendar
            # months corrected on their own (empty: one pooled correction).
            "calibrationMonths": list(score.get("kalibrierungsmonate", [])),
            "seasonalCorrectionMonths": sorted(score.get("korrekturNachMonat", {})),
        }
    )
    return reliability


def promoted_reliability(
    score: dict[str, object], score_manifest: dict[str, object]
) -> dict[str, object]:
    return {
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


def audited_reliability(
    score: dict[str, object], score_audit: dict[str, object]
) -> dict[str, object]:
    fresh = score_audit["freshEvaluation"]
    return {
        "modelSha256": score_audit["predictiveModelSha256"],
        "trainingProvenanceVerified": False,
        "trainingRows": None,
        "holdoutRows": score_audit["evaluationRows"],
        "arrivalTrainingRows": None,
        "arrivalHoldoutRows": score_audit["directArrivalEvaluationRows"],
        "arrivalPopulation": score_audit["directArrivalPopulation"],
        "arrivalQuality": audit_arrival_quality(fresh),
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


def retained_audit_reliability(
    score_manifest: dict[str, object], score_audit: dict[str, object]
) -> dict[str, object]:
    """Fresh-audit figures that replace a retained promoted model's stored ones."""
    fresh = score_audit["freshEvaluation"]
    if score_audit["predictiveModelSha256"] != score_manifest["modelSha256"]:
        raise ValueError("fresh score audit refers to a different predictive model")
    return {
        "holdoutRows": score_audit["evaluationRows"],
        "arrivalHoldoutRows": score_audit["directArrivalEvaluationRows"],
        "arrivalPopulation": score_audit["directArrivalPopulation"],
        "arrivalQuality": audit_arrival_quality(fresh),
        "brier": fresh["brier"],
        "logLoss": fresh["logLoss"],
        "rocAuc": fresh["rocAuc"],
        "freshCalibrationErrorPoints": fresh["calibrationError"],
        "freshWorstTransferBandPoints": fresh["worstTransferBand"],
        "calibrationProvenance": "verified-retained-artifact-stored",
        "evaluationSourceFiles": score_audit["evaluationSourceFiles"],
        "replacementStatus": score_audit["replacementStatus"],
        "rejectedCandidate": score_audit["rejectedCandidate"],
        "staleAfter": score_audit["staleAfter"],
    }


def arrival_window_facts(
    arrival: dict[str, object], arrival_manifest: dict[str, object]
) -> dict[str, object]:
    original_final = arrival["evaluation"]["final"]
    arrival_audit = arrival.get("audit", {})
    if arrival_audit and arrival_audit["predictiveModelSha256"] != arrival_manifest["modelSha256"]:
        raise ValueError("fresh arrival audit refers to a different predictive model")
    final = arrival_audit.get("freshEvaluation", original_final)
    metrics = final["metrics"]
    baseline = final["baseline"]
    return {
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
    }


def live_arrival_facts(live_arrival: dict[str, object]) -> dict[str, object]:
    manifest = live_arrival.get("manifest")
    evaluation = live_arrival.get("evaluation")
    if not isinstance(manifest, dict) or not isinstance(evaluation, dict):
        raise TypeError("promoted live arrival model needs manifest and evaluation")
    protocol = evaluation["protocol"]
    final_live = evaluation["final"]
    return {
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


# Each copy follows the .editorconfig of the tree it lands in: the repository
# root indents with tabs, while site/ keeps its own two-space convention.
DOCS_INDENT = "\t"
SITE_INDENT = 2


def encode_facts(facts: dict[str, object], indent: str | int) -> str:
    """Stable JSON for one output: sorted keys, ASCII only, one final newline."""
    return json.dumps(facts, ensure_ascii=True, indent=indent, sort_keys=True) + "\n"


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
        "--site-output",
        type=Path,
        default=ROOT / "site/src/data/model-facts.json",
    )
    args = parser.parse_args()

    facts = build_facts(
        json.loads(args.score.read_text(encoding="utf8")),
        json.loads(args.arrival.read_text(encoding="utf8")),
        json.loads(args.live_arrival.read_text(encoding="utf8")),
    )
    for output, indent in ((args.output, DOCS_INDENT), (args.site_output, SITE_INDENT)):
        output.parent.mkdir(parents=True, exist_ok=True)
        output.write_text(encode_facts(facts, indent), encoding="utf8")
        print(output)


if __name__ == "__main__":
    main()
