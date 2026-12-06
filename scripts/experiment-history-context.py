"""Test FareWeave-style route, weekday and four-hour history honestly.

This is an offline candidate experiment, not a production builder. It compares
Bahnsparer's shipped histogram-gradient model with a hierarchical empirical
history for the concrete connecting train and route segment:

1. train + relation + weekday + four-hour band (n >= 10)
2. train + relation + weekday (n >= 10)
3. train + relation + four-hour band (n >= 10)
4. train + relation (n >= 5)
5. the training population

The candidate is selected only on July/August 2025. June/July 2026 remains
untouched unless every validation gate passes.

    uv run --with duckdb --with numpy --with scikit-learn \
        scripts/experiment-history-context.py --cache /path/to/window.duckdb
"""

import argparse
import importlib.util
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path

import numpy as np

SCRIPT = Path(__file__).with_name("fit-verbindungs-score.py")
SPEC = importlib.util.spec_from_file_location("fit_verbindungs_score", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
FIT = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = FIT
SPEC.loader.exec_module(FIT)

VALIDATION_GATES = {
    "brier_relative": 0.995,
    "log_loss_relative": 0.995,
    "calibration_extra_points": 0.25,
    "transfer_band_extra_points": 1.0,
    "relation_coverage": 0.70,
}


@dataclass(frozen=True)
class Scores:
    journey: np.ndarray
    transfer: np.ndarray
    levels: Counter[str]


def rows(
    con: object, feature_months: list[str], months: list[str]
) -> dict[str, np.ndarray]:
    FIT.build_feature_table(con, feature_months)
    return FIT.journey_rows(con, months, FIT.MIN_TRANSFER_MINUTES)


def merge(blocks: list[dict[str, np.ndarray]]) -> dict[str, np.ndarray]:
    return {
        key: np.concatenate([block[key] for block in blocks])
        for key in blocks[0]
    }


def relation(rows_: dict[str, np.ndarray], index: int) -> tuple[str, str, str]:
    return (
        str(rows_["relation_train_key"][index]),
        str(rows_["relation_origin_eva"][index]),
        str(rows_["relation_destination_eva"][index]),
    )


def contextual_probabilities(
    train: dict[str, np.ndarray], target: dict[str, np.ndarray], label: str
) -> tuple[np.ndarray, Counter[str]]:
    """Leakage-free hierarchical rates, fitted only from `train`."""
    levels: list[defaultdict[tuple[object, ...], list[float]]] = [
        defaultdict(lambda: [0.0, 0.0]) for _ in range(4)
    ]
    labels = train[label].astype(float)
    for index, outcome in enumerate(labels):
        rel = relation(train, index)
        weekday = int(train["weekday"][index])
        band = int(train["hour_of_day"][index]) // 4
        keys = (rel + (weekday, band), rel + (weekday,), rel + (band,), rel)
        for table, key in zip(levels, keys, strict=True):
            table[key][0] += outcome
            table[key][1] += 1

    global_rate = float(labels.mean())
    predictions = np.empty(len(target[label]), dtype=float)
    selected: Counter[str] = Counter()
    names = ("relation_weekday_time", "relation_weekday", "relation_time", "relation")
    minimum = (10, 10, 10, 5)
    for index in range(len(predictions)):
        rel = relation(target, index)
        weekday = int(target["weekday"][index])
        band = int(target["hour_of_day"][index]) // 4
        keys = (rel + (weekday, band), rel + (weekday,), rel + (band,), rel)
        for table, key, name, floor in zip(levels, keys, names, minimum, strict=True):
            total, count = table.get(key, (0.0, 0.0))
            if count >= floor:
                predictions[index] = total / count
                selected[name] += 1
                break
        else:
            predictions[index] = global_rate
            selected["population"] += 1
    return np.clip(predictions, 1e-4, 1 - 1e-4), selected


def calibrated_context(
    train: dict[str, np.ndarray], calibration: dict[str, np.ndarray],
    target: dict[str, np.ndarray],
) -> Scores:
    calib_transfer, _ = contextual_probabilities(train, calibration, "held")
    calib_arrival, _ = contextual_probabilities(train, calibration, "on_time")
    transfer_correction = FIT.platt(calib_transfer, calibration["held"].astype(int))
    arrival_correction = FIT.platt(calib_arrival, calibration["on_time"].astype(int))
    transfer, transfer_levels = contextual_probabilities(train, target, "held")
    arrival, arrival_levels = contextual_probabilities(train, target, "on_time")
    transfer = FIT.apply_platt(transfer, *transfer_correction)
    arrival = FIT.apply_platt(arrival, *arrival_correction)
    levels = transfer_levels + Counter({f"arrival_{key}": value for key, value in arrival_levels.items()})
    return Scores(transfer * arrival, transfer, levels)


def calibrated_baseline(
    train: dict[str, np.ndarray], calibration: dict[str, np.ndarray],
    target: dict[str, np.ndarray],
) -> Scores:
    transfer = FIT.fit_tree(
        FIT.transfer_matrix(train, FIT.MIN_TRANSFER_MINUTES), train["held"].astype(int)
    )
    arrival = FIT.fit_tree(FIT.arrival_matrix(train), train["on_time"].astype(int))
    calib_transfer = transfer.predict_proba(
        FIT.transfer_matrix(calibration, FIT.MIN_TRANSFER_MINUTES)
    )[:, 1]
    calib_arrival = arrival.predict_proba(FIT.arrival_matrix(calibration))[:, 1]
    transfer_correction = FIT.platt(calib_transfer, calibration["held"].astype(int))
    arrival_correction = FIT.platt(calib_arrival, calibration["on_time"].astype(int))
    transfer_scores = FIT.apply_platt(
        transfer.predict_proba(FIT.transfer_matrix(target, FIT.MIN_TRANSFER_MINUTES))[:, 1],
        *transfer_correction,
    )
    arrival_scores = FIT.apply_platt(
        arrival.predict_proba(FIT.arrival_matrix(target))[:, 1], *arrival_correction
    )
    return Scores(transfer_scores * arrival_scores, transfer_scores, Counter())


def calibration_error(scores: np.ndarray, labels: np.ndarray) -> float:
    table = FIT.calibration_table(scores, labels)
    return sum(
        abs(row["predicted"] - row["observed"]) * row["n"] for row in table
    ) / sum(row["n"] for row in table)


def transfer_band_error(scores: np.ndarray, labels: np.ndarray, gaps: np.ndarray) -> float:
    worst = 0.0
    for low, high in ((0, 9), (10, 14), (15, 19), (20, 29), (30, 10_000)):
        mask = (gaps >= low) & (gaps <= high)
        if int(mask.sum()) >= 500:
            worst = max(
                worst,
                100 * abs(float(scores[mask].mean()) - float(labels[mask].mean())),
            )
    return worst


def report(name: str, scores: Scores, target: dict[str, np.ndarray]) -> dict[str, float]:
    labels = (target["held"].astype(int) & target["on_time"].astype(int)).astype(int)
    quality = FIT.quality_metrics(scores.journey, labels)
    metrics = {
        **quality,
        "calibration": calibration_error(scores.journey, labels),
        "transferBand": transfer_band_error(
            scores.transfer, target["held"].astype(int), target["planned_gap"].astype(float)
        ),
    }
    print(
        f"{name:<12} {metrics['brier']:.4f}  {metrics['logLoss']:.4f}  "
        f"{metrics['rocAuc']:.4f}  {metrics['calibration']:.2f}  "
        f"{metrics['transferBand']:.2f}"
    )
    return metrics


def passes(
    baseline: dict[str, float], candidate: dict[str, float], levels: Counter[str], total: int
) -> tuple[bool, list[str]]:
    relation_coverage = 1 - levels["population"] / total
    checks = {
        "Brier improves by at least 0.5%": candidate["brier"] <= baseline["brier"] * VALIDATION_GATES["brier_relative"],
        "log loss improves by at least 0.5%": candidate["logLoss"] <= baseline["logLoss"] * VALIDATION_GATES["log_loss_relative"],
        "calibration degrades by at most 0.25 points": candidate["calibration"] <= baseline["calibration"] + VALIDATION_GATES["calibration_extra_points"],
        "transfer bands degrade by at most 1 point": candidate["transferBand"] <= baseline["transferBand"] + VALIDATION_GATES["transfer_band_extra_points"],
        "relation history covers at least 70%": relation_coverage >= VALIDATION_GATES["relation_coverage"],
    }
    return all(checks.values()), [f"{'PASS' if ok else 'FAIL'} {name}" for name, ok in checks.items()]


def evaluate(
    train: dict[str, np.ndarray], calibration: dict[str, np.ndarray],
    target: dict[str, np.ndarray], label: str,
) -> bool:
    print(f"\n{label} n={len(target['held']):,}")
    print("candidate    brier   logloss  roc_auc  calibration  transfer")
    baseline_scores = calibrated_baseline(train, calibration, target)
    context_scores = calibrated_context(train, calibration, target)
    baseline = report("baseline", baseline_scores, target)
    context = report("context", context_scores, target)
    ok, checks = passes(baseline, context, context_scores.levels, len(target["held"]))
    for check in checks:
        print(f"  {check}")
    print("  transfer levels:", dict(context_scores.levels))
    print("  result:", "ADOPT CANDIDATE" if ok else "DO NOT ADOPT")
    return ok


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, required=True)
    args = parser.parse_args()

    fit_windows = [
        ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05"],
        ["2024-07", "2024-08", "2024-09", "2024-10", "2024-11"],
    ]
    calibration_months = ["2025-06"]
    validation_months = ["2025-07", "2025-08"]
    final_windows = [
        ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"],
        ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05", "2025-09", "2025-10", "2025-11"],
        ["2024-07", "2024-08", "2024-09", "2024-10", "2024-11"],
    ]
    final_calibration_months = ["2025-06", "2025-07", "2025-08"]
    final_test_months = ["2026-06", "2026-07"]
    selection_requested = sorted(set(
        [month for window in fit_windows for month in window]
        + calibration_months + validation_months
    ))
    con = FIT.open_window(args.cache, selection_requested)

    train = merge([rows(con, window, window) for window in fit_windows])
    calibration = rows(con, fit_windows[0], calibration_months)
    validation = rows(con, fit_windows[0], validation_months)
    if not evaluate(train, calibration, validation, "selection 2025-07..08"):
        print("\nUntouched 2026 test not scored: the candidate failed selection.")
        return

    # A separate cache prevents an interrupted final download from invalidating
    # the already-complete selection window.
    final_cache = args.cache.with_name(f"{args.cache.stem}-final{args.cache.suffix}")
    final_requested = sorted(set(
        [month for window in final_windows for month in window]
        + final_calibration_months + final_test_months
    ))
    final_con = FIT.open_window(final_cache, final_requested)
    final_train = merge([rows(final_con, window, window) for window in final_windows])
    final_calibration = rows(final_con, final_windows[1][:5], final_calibration_months)
    final_test = rows(final_con, final_windows[0], final_test_months)
    evaluate(final_train, final_calibration, final_test, "untouched 2026-06..07")


if __name__ == "__main__":
    main()
