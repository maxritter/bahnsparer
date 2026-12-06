"""Compare score algorithms on a validation season the final test never sees.

    uv run --python 3.13.15 \
        --with-requirements scripts/score-model-requirements.lock \
        python scripts/benchmark-verbindungs-score.py --cache /path/to/window.duckdb

2024 and January-May 2025 fit the candidates, June 2025 calibrates them, and
July-August 2025 selects the approach. The production fitter still owns the
untouched June-July 2026 test and the shipped JSON artifact.
"""

import argparse
import importlib.util
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path

import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.pipeline import make_pipeline
from sklearn.preprocessing import StandardScaler

SCRIPT = Path(__file__).with_name("fit-verbindungs-score.py")
SPEC = importlib.util.spec_from_file_location("fit_verbindungs_score", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
FIT = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = FIT
SPEC.loader.exec_module(FIT)

Matrix = Callable[[dict[str, np.ndarray], int], np.ndarray]


def base_transfer(rows: dict[str, np.ndarray], minimum: int) -> np.ndarray:
    return FIT.transfer_matrix(rows, minimum)


def base_arrival(rows: dict[str, np.ndarray], _minimum: int) -> np.ndarray:
    return FIT.arrival_matrix(rows)


def seasonal(rows: dict[str, np.ndarray]) -> tuple[np.ndarray, np.ndarray]:
    months = np.fromiter((int(str(month)[5:7]) for month in rows["month"]), dtype=float)
    month_angle = 2 * np.pi * (months - 1) / 12
    hour_key = "conn_hour" if "conn_hour" in rows else "dest_hour"
    hours = rows[hour_key].astype(float)
    hour_angle = 2 * np.pi * hours / 24
    return (
        np.column_stack([np.sin(hour_angle), np.cos(hour_angle)]),
        np.column_stack([np.sin(month_angle), np.cos(month_angle)]),
    )


def seasonal_transfer(rows: dict[str, np.ndarray], minimum: int) -> np.ndarray:
    base = FIT.transfer_matrix(rows, minimum)
    hour, month = seasonal(rows)
    gap = rows["planned_gap"].astype(float)
    bands = np.column_stack(
        [
            gap < 10,
            (gap >= 10) & (gap < 15),
            (gap >= 15) & (gap < 20),
            (gap >= 20) & (gap < 30),
        ]
    ).astype(float)
    return np.column_stack([base[:, :8], hour, base[:, 9], month, bands])


def seasonal_arrival(rows: dict[str, np.ndarray], _minimum: int) -> np.ndarray:
    base = FIT.arrival_matrix(rows)
    hour, month = seasonal(rows)
    return np.column_stack([base[:, :3], hour, base[:, 4], month])


@dataclass(frozen=True)
class Candidate:
    name: str
    transfer_matrix: Matrix
    arrival_matrix: Matrix
    estimator: Callable[[], object]
    # Applied to the TRANSFER sub-model only - the one user-visible invariant
    # is that more buffer never scores worse. See FIT.TRANSFER_MONOTONE.
    transfer_monotone: tuple[int, ...] | None = None


# The default lbfgs solver is deterministic and never reads `random_state`; the
# seed is pinned so a solver change could not make the comparison irreproducible.
LOGISTIC_RANDOM_STATE = 0
# scikit-learn's default step size, written out so the comparison floor is explicit.
GRADIENT_LEARNING_RATE = 0.1


def logistic() -> LogisticRegression:
    return LogisticRegression(max_iter=1000, random_state=LOGISTIC_RANDOM_STATE)


def scaled_logistic() -> object:
    return make_pipeline(
        StandardScaler(),
        LogisticRegression(max_iter=1000, random_state=LOGISTIC_RANDOM_STATE),
        memory=None,
    )


def gradient_boosting() -> HistGradientBoostingClassifier:
    """The 2026-08-17 shipped configuration, kept as the comparison floor."""
    return HistGradientBoostingClassifier(
        learning_rate=GRADIENT_LEARNING_RATE,
        max_iter=100,
        max_leaf_nodes=15,
        l2_regularization=1,
        random_state=17,
    )


def gradient_boosting_large() -> HistGradientBoostingClassifier:
    """The 2026-08-19 configuration: 200 trees, 31 leaves, buffer-monotone.

    Reads the production fit's `FIT.TREE_*` constants, so the benchmark and
    `FIT.fit_tree` cannot drift apart. The buffer-monotone constraint is set on
    the transfer model from the candidate's `transfer_monotone`.
    """
    return HistGradientBoostingClassifier(
        learning_rate=FIT.TREE_LEARNING_RATE,
        max_iter=FIT.TREE_MAX_ITER,
        max_leaf_nodes=FIT.TREE_MAX_LEAF_NODES,
        l2_regularization=FIT.TREE_L2_REGULARIZATION,
        random_state=FIT.TREE_RANDOM_STATE,
    )


CANDIDATES = (
    Candidate("linear", base_transfer, base_arrival, logistic),
    Candidate("scaled-linear", base_transfer, base_arrival, scaled_logistic),
    Candidate("seasonal-linear", seasonal_transfer, seasonal_arrival, scaled_logistic),
    Candidate("hist-gradient", base_transfer, base_arrival, gradient_boosting),
    Candidate(
        "hist-gradient-200x31",
        base_transfer,
        base_arrival,
        gradient_boosting_large,
        transfer_monotone=FIT.TRANSFER_MONOTONE,
    ),
)


def error(scores: np.ndarray, labels: np.ndarray) -> float:
    table = FIT.calibration_table(scores, labels)
    total = sum(abs(row["predicted"] - row["observed"]) * row["n"] for row in table)
    return total / sum(row["n"] for row in table)


def worst_transfer_band(
    scores: np.ndarray, labels: np.ndarray, gaps: np.ndarray
) -> float:
    worst = 0.0
    for low, high in ((0, 9), (10, 14), (15, 19), (20, 29), (30, 10_000)):
        mask = (gaps >= low) & (gaps <= high)
        if int(mask.sum()) >= 500:
            worst = max(
                worst,
                100 * abs(float(scores[mask].mean()) - float(labels[mask].mean())),
            )
    return worst


def populations(
    con: object, feature_months: list[str], months: list[str]
) -> tuple[dict[str, np.ndarray], dict[str, np.ndarray]]:
    """Journey and direct-arrival populations under one frozen feature table."""
    FIT.build_feature_table(con, feature_months)
    return (
        FIT.journey_rows(con, months, FIT.MIN_TRANSFER_MINUTES),
        FIT.arrival_segment_rows(con, months),
    )


def main() -> None:
    FIT.require_guarded_run()
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path, required=True)
    args = parser.parse_args()

    fit_windows = [
        ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05"],
        [f"2024-{month:02d}" for month in range(1, 12)],
    ]
    calibration_months = ["2025-06"]
    validation_months = ["2025-07", "2025-08"]
    requested = sorted(
        [month for window in fit_windows for month in window]
        + calibration_months
        + validation_months
    )
    con = FIT.open_window(args.cache, requested)

    population_blocks = [populations(con, window, window) for window in fit_windows]
    blocks = [block[0] for block in population_blocks]
    arrival_blocks = [block[1] for block in population_blocks]
    train = {key: np.concatenate([block[key] for block in blocks]) for key in blocks[0]}
    train_arrivals = {
        key: np.concatenate([block[key] for block in arrival_blocks])
        for key in arrival_blocks[0]
    }
    calibration, calibration_arrivals = populations(
        con, fit_windows[0], calibration_months
    )
    validation, _validation_arrivals = populations(
        con, fit_windows[0], validation_months
    )
    train_held = train["held"].astype(int)
    train_arrival = train_arrivals["on_time"].astype(int)
    calib_held = calibration["held"].astype(int)
    calib_arrival = calibration_arrivals["on_time"].astype(int)
    valid_held = validation["held"].astype(int)
    valid_arrival = validation["on_time"].astype(int)
    valid_journey = (valid_held & valid_arrival).astype(int)
    gaps = validation["planned_gap"].astype(float)

    print(
        f"train={len(train_held):,} calibration={len(calib_held):,} "
        f"validation={len(valid_held):,}"
    )
    print("candidate          brier  logloss  roc_auc  calibration  transfer  seconds")
    ranked: list[tuple[float, Candidate]] = []
    for candidate in CANDIDATES:
        started = time.monotonic()
        transfer = candidate.estimator()
        if candidate.transfer_monotone:
            transfer.set_params(monotonic_cst=list(candidate.transfer_monotone))
        arrival = candidate.estimator()
        transfer.fit(
            candidate.transfer_matrix(train, FIT.MIN_TRANSFER_MINUTES), train_held
        )
        arrival.fit(
            candidate.arrival_matrix(train_arrivals, FIT.MIN_TRANSFER_MINUTES),
            train_arrival,
        )

        calib_transfer = transfer.predict_proba(
            candidate.transfer_matrix(calibration, FIT.MIN_TRANSFER_MINUTES)
        )[:, 1]
        calib_arrival_scores = arrival.predict_proba(
            candidate.arrival_matrix(calibration_arrivals, FIT.MIN_TRANSFER_MINUTES)
        )[:, 1]
        transfer_correction = FIT.platt(calib_transfer, calib_held)
        arrival_correction = FIT.platt(calib_arrival_scores, calib_arrival)

        transfer_scores = FIT.apply_platt(
            transfer.predict_proba(
                candidate.transfer_matrix(validation, FIT.MIN_TRANSFER_MINUTES)
            )[:, 1],
            *transfer_correction,
        )
        arrival_scores = FIT.apply_platt(
            arrival.predict_proba(
                candidate.arrival_matrix(validation, FIT.MIN_TRANSFER_MINUTES)
            )[:, 1],
            *arrival_correction,
        )
        journey_scores = transfer_scores * arrival_scores
        quality = FIT.quality_metrics(journey_scores, valid_journey)
        ranked.append((quality["brier"], candidate))
        print(
            f"{candidate.name:<18} {quality['brier']:.4f}  "
            f"{quality['logLoss']:.4f}   {quality['rocAuc']:.4f}      "
            f"{error(journey_scores, valid_journey):5.2f}      "
            f"{worst_transfer_band(transfer_scores, valid_held, gaps):5.2f}    "
            f"{time.monotonic() - started:6.1f}"
        )

    selected = min(ranked, key=lambda item: item[0])[1]
    print(f"\nselected on 2025-07..2025-08: {selected.name}")

    final_windows = [
        ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"],
        [
            "2025-01",
            "2025-02",
            "2025-03",
            "2025-04",
            "2025-05",
            "2025-09",
            "2025-10",
            "2025-11",
        ],
        [f"2024-{month:02d}" for month in range(1, 12)],
    ]
    final_population_blocks = [
        populations(con, window, window) for window in final_windows
    ]
    final_blocks = [block[0] for block in final_population_blocks]
    final_arrival_blocks = [block[1] for block in final_population_blocks]
    final_train = {
        key: np.concatenate([block[key] for block in final_blocks])
        for key in final_blocks[0]
    }
    final_train_arrivals = {
        key: np.concatenate([block[key] for block in final_arrival_blocks])
        for key in final_arrival_blocks[0]
    }
    final_calibration, final_calibration_arrivals = populations(
        con, final_windows[1][:5], ["2025-06", "2025-07", "2025-08"]
    )
    final_test, _final_test_arrivals = populations(
        con, final_windows[0], ["2026-06", "2026-07"]
    )
    final_train_held = final_train["held"].astype(int)
    final_train_arrival = final_train_arrivals["on_time"].astype(int)
    final_calib_held = final_calibration["held"].astype(int)
    final_calib_arrival = final_calibration_arrivals["on_time"].astype(int)
    final_test_held = final_test["held"].astype(int)
    final_test_arrival = final_test["on_time"].astype(int)
    final_test_journey = (final_test_held & final_test_arrival).astype(int)
    final_gaps = final_test["planned_gap"].astype(float)

    print(
        f"\nuntouched final test train={len(final_train_held):,} "
        f"calibration={len(final_calib_held):,} test={len(final_test_held):,}"
    )
    print("candidate          brier  logloss  roc_auc  calibration  transfer  seconds")
    # The final table keeps the previously shipped hist-gradient beside the
    # linear floor, so old and new configuration are compared on the SAME
    # untouched population.
    finalists = tuple(dict.fromkeys((CANDIDATES[0], CANDIDATES[3], selected)))
    for candidate in finalists:
        started = time.monotonic()
        transfer = candidate.estimator()
        if candidate.transfer_monotone:
            transfer.set_params(monotonic_cst=list(candidate.transfer_monotone))
        arrival = candidate.estimator()
        transfer.fit(
            candidate.transfer_matrix(final_train, FIT.MIN_TRANSFER_MINUTES),
            final_train_held,
        )
        arrival.fit(
            candidate.arrival_matrix(final_train_arrivals, FIT.MIN_TRANSFER_MINUTES),
            final_train_arrival,
        )
        calib_transfer = transfer.predict_proba(
            candidate.transfer_matrix(final_calibration, FIT.MIN_TRANSFER_MINUTES)
        )[:, 1]
        calib_arrival_scores = arrival.predict_proba(
            candidate.arrival_matrix(
                final_calibration_arrivals, FIT.MIN_TRANSFER_MINUTES
            )
        )[:, 1]
        transfer_correction = FIT.platt(calib_transfer, final_calib_held)
        arrival_correction = FIT.platt(calib_arrival_scores, final_calib_arrival)
        transfer_scores = FIT.apply_platt(
            transfer.predict_proba(
                candidate.transfer_matrix(final_test, FIT.MIN_TRANSFER_MINUTES)
            )[:, 1],
            *transfer_correction,
        )
        arrival_scores = FIT.apply_platt(
            arrival.predict_proba(
                candidate.arrival_matrix(final_test, FIT.MIN_TRANSFER_MINUTES)
            )[:, 1],
            *arrival_correction,
        )
        journey_scores = transfer_scores * arrival_scores
        quality = FIT.quality_metrics(journey_scores, final_test_journey)
        print(
            f"{candidate.name:<18} {quality['brier']:.4f}  "
            f"{quality['logLoss']:.4f}   {quality['rocAuc']:.4f}      "
            f"{error(journey_scores, final_test_journey):5.2f}      "
            f"{worst_transfer_band(transfer_scores, final_test_held, final_gaps):5.2f}    "
            f"{time.monotonic() - started:6.1f}"
        )


if __name__ == "__main__":
    main()
