"""Calibration, scoring rules and transfer-band figures of the score fit.

`fit-verbindungs-score.py` re-exports every name here.
"""

import numpy as np
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score


def platt(scores: np.ndarray, labels: np.ndarray) -> tuple[float, float]:
    """A monotone rescaling of a fitted probability: sigmoid(a * logit(p) + b).

    Two numbers, fitted on a slice the base models never saw. This is
    deliberately not a covariate: it preserves rank while correcting a
    population-level probability drift measured on a separate summer.
    """
    clipped = np.clip(scores, 1e-6, 1 - 1e-6)
    logits = np.log(clipped / (1 - clipped)).reshape(-1, 1)
    # The default lbfgs solver is deterministic and ignores the seed.
    model = LogisticRegression(max_iter=1000, random_state=0)
    model.fit(logits, labels)
    return float(model.coef_[0][0]), float(model.intercept_[0])


def apply_platt(scores: np.ndarray, scale: float, offset: float) -> np.ndarray:
    clipped = np.clip(scores, 1e-6, 1 - 1e-6)
    logits = np.log(clipped / (1 - clipped))
    return 1.0 / (1.0 + np.exp(-(scale * logits + offset)))


def calibration_table(scores: np.ndarray, labels: np.ndarray) -> list[dict[str, float]]:
    """Observed rate against predicted, in the ten fixed 10-point bands.

    The bands are fixed here rather than chosen from the data on purpose: a fit
    that picks its own bin edges can hide its miscalibration between them.
    """
    table = []
    for low in range(0, 100, 10):
        mask = (scores >= low / 100) & (
            scores < (low + 10) / 100 if low < 90 else scores <= 1.0
        )
        count = int(mask.sum())
        if not count:
            continue
        table.append(
            {
                "band": f"{low}-{low + 9}",
                "midpoint": low + 5,
                "predicted": round(100 * float(scores[mask].mean()), 1),
                "observed": round(100 * float(labels[mask].mean()), 1),
                "n": count,
            }
        )
    return table


def report_calibration(table: list[dict[str, float]]) -> float:
    """Print the table and return the n-weighted mean absolute gap, in points."""
    print(f"{'Band':>8} {'n':>10} {'predicted':>10} {'observed':>9} {'gap':>7}")
    total = 0.0
    weight = 0.0
    for row in table:
        gap = abs(float(row["observed"]) - float(row["predicted"]))
        total += gap * float(row["n"])
        weight += float(row["n"])
        print(
            f"{row['band']:>8} {int(row['n']):>10,} {row['predicted']:>9}% "
            f"{row['observed']:>8}% {gap:>6.1f}"
        )
    error = total / weight if weight else 0.0
    print(f"  n-weighted mean absolute calibration error: {error:.2f} points")
    return error


def quality_metrics(scores: np.ndarray, labels: np.ndarray) -> dict[str, float]:
    """Proper scoring rules plus discrimination, all on untouched observations."""
    return {
        "brier": float(brier_score_loss(labels, scores)),
        "logLoss": float(log_loss(labels, scores)),
        "rocAuc": float(roc_auc_score(labels, scores)),
    }


def report_transfer_bands(
    scores: np.ndarray, labels: np.ndarray, gaps: np.ndarray
) -> float:
    """Criterion 2: modelled against observed hold rate, per planned-gap band."""
    bands = [(0, 9), (10, 14), (15, 19), (20, 29), (30, 10_000)]
    print(f"{'Gap':>10} {'n':>10} {'modelled':>10} {'observed':>9} {'gap':>7}")
    worst = 0.0
    for low, high in bands:
        mask = (gaps >= low) & (gaps <= high)
        count = int(mask.sum())
        if count < 500:
            print(
                f"{low}-{high if high < 10_000 else '+':>4} {count:>10,}   "
                f"fewer than 500 observations, not ruled on"
            )
            continue
        modelled = 100 * float(scores[mask].mean())
        observed = 100 * float(labels[mask].mean())
        worst = max(worst, abs(modelled - observed))
        label = f"{low}-{high}" if high < 10_000 else f"{low}+"
        print(
            f"{label:>10} {count:>10,} {modelled:>9.1f}% {observed:>8.1f}% "
            f"{abs(modelled - observed):>6.1f}"
        )
    print(f"  worst band gap: {worst:.2f} points")
    return worst


def weighted_calibration_gap(table: list[dict[str, float]]) -> float:
    """The n-weighted mean absolute gap between predicted and observed, in points."""
    return sum(
        abs(float(row["predicted"]) - float(row["observed"])) * int(row["n"])
        for row in table
    ) / sum(int(row["n"]) for row in table)


def populated_spread(table: list[dict[str, float]]) -> float:
    """Observed-rate spread between the highest and lowest band with 500+ rows."""
    populated = [row for row in table if int(row["n"]) >= 500]
    if len(populated) <= 1:
        return 0.0
    return float(populated[-1]["observed"]) - float(populated[0]["observed"])


def rounded_metrics(metrics: dict[str, float]) -> dict[str, float]:
    return {key: round(value, 4) for key, value in metrics.items()}


def evaluation_metrics(
    transfer_scores: np.ndarray,
    arrival_scores: np.ndarray,
    rows: dict[str, np.ndarray],
) -> dict[str, float]:
    held = rows["held"].astype(int)
    on_time = rows["on_time"].astype(int)
    journey_scores = transfer_scores * arrival_scores
    journey_labels = (held & on_time).astype(int)
    quality = quality_metrics(journey_scores, journey_labels)
    weighted_gap = weighted_calibration_gap(
        calibration_table(journey_scores, journey_labels)
    )
    worst = 0.0
    gaps = rows["planned_gap"].astype(float)
    for low, high in ((0, 9), (10, 14), (15, 19), (20, 29), (30, 10_000)):
        mask = (gaps >= low) & (gaps <= high)
        if int(mask.sum()) >= 500:
            worst = max(
                worst,
                100
                * abs(float(transfer_scores[mask].mean()) - float(held[mask].mean())),
            )
    return {
        **quality,
        "calibrationError": weighted_gap,
        "worstTransferBand": worst,
    }
