"""Fit the Zuverlaessigkeits-Score and prove it calibrates on held-out months.

    uv run --python 3.13.15 \\
        --with-requirements scripts/score-model-requirements.lock \\
        python scripts/fit-verbindungs-score.py

Writes a separate `tmp/score-model-candidate.json` and prints the calibration
and transfer tables that
`docs/builds/2026-08-12-verbindungs-score.md` Criteria 1 and 2 are ruled on.
Only `--promote` may replace `app/src/data/score-model.json`, and only after
same-holdout quality, provenance, freshness and size gates pass. Every figure
the landing page and the store listings quote comes from this output and
nowhere else.

    --cache PATH    read the window from a local duckdb file instead of
                    downloading it, and write it there on the first run. New
                    caches record the immutable revision and SHA-256 of every
                    source month; old caches remain experiment-only.

The shape of the model
----------------------
Not one flat regression over a journey. A journey is scored the way it actually
fails:

    P(journey runs as planned) = P(every change holds) * P(final arrival on time)

so two sub-models are fitted separately, each on the event it describes:

    * **transfer** - one observation per observed change: a train arriving
        at a station and another leaving it 5 to 90 minutes later. Label: the
        change still worked on the day.
    * **arrival**  - one observation per observed arrival. Label: less than
        `PUNCTUAL_UNDER_MINUTES` late and not cancelled.

That structure is Bahn-Vorhersage's (`ml_models/single_predictor.py`,
`calculate_transfer_scores`), and it is chosen here for the same reason: it
generalises to any number of changes, and each half can be fitted on millions of
directly observed events rather than on assembled journeys. What differs is the
inputs. Their model conditions on DB's live delay prognosis, which does not
exist until a train is nearly running; a fare calendar is asked about a day four
weeks out, so this one conditions on the historical record instead - the case
their model cannot serve.

Why the table is rebuilt from the training months only
------------------------------------------------------
The features are read from the same aggregate the app ships. Building it over
the whole window and then evaluating on part of that window would let each
journey's own outcome leak into the figures used to predict it, and the
calibration table would look far better than the app ever will. So the table is
built from the training months, and the held-out months are scored with it -
which is also exactly the production situation: a shipped table describes the
past, and the journey being scored is in the future.

Two assumptions that are stated rather than measured
----------------------------------------------------
1.  **A change needs `MIN_TRANSFER_MINUTES` on the day.** DB publishes a
    per-station minimum transfer time and the open dataset does not carry it,
    so a constant stands in. It is a floor, not a claim about any particular
    station; `--min-transfer` re-runs the whole fit with another value so the
    sensitivity is checkable rather than assumed.
2.  **One downstream destination is sampled per observed change.** A hash over
    the concrete feeder/connector pair chooses one valid later stop. That
    covers intermediate user destinations without multiplying a long train run
    into dozens of near-duplicate observations.
"""

import argparse
import json
import sys
from dataclasses import dataclass
from datetime import datetime
from pathlib import Path

import duckdb
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier

# The fit is split into topic modules beside this script. Every name they
# define is re-exported here, so scripts and tests that load this file keep
# finding them on it.
try:
    from ml_resources import (
        configure_duckdb, feature_partition_count, require_guarded_run, resource_manifest, sample_cap,
    )
    from fit_verbindungs_score_features import (
        ARRIVAL_FEATURES, HUB_MIN_LONG_DISTANCE_STOPS, LONG_DISTANCE, MAX_FEEDER_ROWS, MAX_FIT_ROWS,
        MIN_OBSERVATIONS, PUNCTUAL_UNDER_MINUTES, TRANSFER_FEATURES, TRANSFER_MAX_GAP,
        TRANSFER_MIN_GAP, SqlFragment, arrival_matrix, arrival_segment_rows, build_feature_table,
        join_sql, journey_rows, render_sql, sql_text, sql_text_list, transfer_matrix,
    )
    from fit_verbindungs_score_metrics import (
        apply_platt, calibration_table, evaluation_metrics, platt, populated_spread,
        quality_metrics, report_calibration, report_transfer_bands, rounded_metrics,
        weighted_calibration_gap,
    )
    from fit_verbindungs_score_model import (
        TRANSFER_MONOTONE, TREE_L2_REGULARIZATION, TREE_LEARNING_RATE, TREE_MAX_ITER,
        TREE_MAX_LEAF_NODES, TREE_RANDOM_STATE, fit_tree, predict_serialized, serialize_hist,
        serialize_hist_tree,
    )
    from fit_verbindungs_score_months import (
        CALIBRATION_MODES, DEFAULT_CALIBRATION_MODE, MonthPlan, feature_months_before,
        months_through, split_months, timetable_change,
    )
    from fit_verbindungs_score_promotion import (
        LOCKED_RUNTIME, MAX_ARTIFACT_BYTES, MODEL_SCHEMA_VERSION, PromotionEvidence,
        artifact_arrival_scores, artifact_scores, attach_manifest, canonical_json,
        corrected_scores,
        dependency_versions, first_day_after_months, model_content, model_hash,
        promotion_report, runtime_matches_lock, sha256_bytes, training_code_sha256,
        verify_model_hash, write_candidate,
    )
    from fit_verbindungs_score_sources import (
        CACHE_SCHEMA_VERSION, DOWNLOAD_OPENER, FILE, LOCAL_CACHE_SCHEMA_VERSION, TREE,
        SourceFile, available_months, available_sources, cache_month_fingerprint,
        cached_month_set, cached_sources, download_verified_source, local_source_cache,
        open_https, open_window,
    )
except ModuleNotFoundError as error:
    # Only a missing sibling means the scripts directory is not on sys.path;
    # a missing third-party package must surface under its own name.
    if error.name != "ml_resources" and not str(error.name).startswith("fit_verbindungs_score_"):
        raise
    from scripts.ml_resources import (
        configure_duckdb, feature_partition_count, require_guarded_run, resource_manifest, sample_cap,
    )
    from scripts.fit_verbindungs_score_features import (
        ARRIVAL_FEATURES, HUB_MIN_LONG_DISTANCE_STOPS, LONG_DISTANCE, MAX_FEEDER_ROWS, MAX_FIT_ROWS,
        MIN_OBSERVATIONS, PUNCTUAL_UNDER_MINUTES, TRANSFER_FEATURES, TRANSFER_MAX_GAP,
        TRANSFER_MIN_GAP, SqlFragment, arrival_matrix, arrival_segment_rows, build_feature_table,
        join_sql, journey_rows, render_sql, sql_text, sql_text_list, transfer_matrix,
    )
    from scripts.fit_verbindungs_score_metrics import (
        apply_platt, calibration_table, evaluation_metrics, platt, populated_spread,
        quality_metrics, report_calibration, report_transfer_bands, rounded_metrics,
        weighted_calibration_gap,
    )
    from scripts.fit_verbindungs_score_model import (
        TRANSFER_MONOTONE, TREE_L2_REGULARIZATION, TREE_LEARNING_RATE, TREE_MAX_ITER,
        TREE_MAX_LEAF_NODES, TREE_RANDOM_STATE, fit_tree, predict_serialized, serialize_hist,
        serialize_hist_tree,
    )
    from scripts.fit_verbindungs_score_months import (
        CALIBRATION_MODES, DEFAULT_CALIBRATION_MODE, MonthPlan, feature_months_before,
        months_through, split_months, timetable_change,
    )
    from scripts.fit_verbindungs_score_promotion import (
        LOCKED_RUNTIME, MAX_ARTIFACT_BYTES, MODEL_SCHEMA_VERSION, PromotionEvidence,
        artifact_arrival_scores, artifact_scores, attach_manifest, canonical_json,
        corrected_scores,
        dependency_versions, first_day_after_months, model_content, model_hash,
        promotion_report, runtime_matches_lock, sha256_bytes, training_code_sha256,
        verify_model_hash, write_candidate,
    )
    from scripts.fit_verbindungs_score_sources import (
        CACHE_SCHEMA_VERSION, DOWNLOAD_OPENER, FILE, LOCAL_CACHE_SCHEMA_VERSION, TREE,
        SourceFile, available_months, available_sources, cache_month_fingerprint,
        cached_month_set, cached_sources, download_verified_source, local_source_cache,
        open_https, open_window,
    )

__all__ = [
    "ARRIVAL_FEATURES", "CACHE_SCHEMA_VERSION", "CALIBRATION_MODES", "DEFAULT_CALIBRATION_MODE",
    "DOWNLOAD_OPENER", "FILE",
    "HUB_MIN_LONG_DISTANCE_STOPS", "LOCAL_CACHE_SCHEMA_VERSION", "LOCKED_RUNTIME",
    "LONG_DISTANCE", "MAX_ARTIFACT_BYTES", "MAX_FEEDER_ROWS", "MAX_FIT_ROWS",
    "MIN_OBSERVATIONS", "MIN_TRANSFER_MINUTES", "MODEL_SCHEMA_VERSION", "PUNCTUAL_UNDER_MINUTES",
    "PromotionEvidence", "SourceFile", "SqlFragment", "TRANSFER_FEATURES", "TRANSFER_MAX_GAP",
    "TRANSFER_MIN_GAP", "TRANSFER_MONOTONE", "TREE", "TREE_L2_REGULARIZATION",
    "TREE_LEARNING_RATE", "TREE_MAX_ITER", "TREE_MAX_LEAF_NODES", "TREE_RANDOM_STATE",
    "apply_platt", "arrival_matrix", "arrival_segment_rows", "artifact_arrival_scores",
    "artifact_scores", "attach_manifest", "available_months", "available_sources",
    "build_feature_table", "cache_month_fingerprint", "cached_sources", "calibration_table",
    "canonical_json", "configure_duckdb", "datetime", "dependency_versions",
    "download_verified_source", "evaluation_metrics", "feature_months_before",
    "feature_partition_count", "first_day_after_months", "fit_tree", "join_sql", "journey_rows",
    "local_source_cache", "main", "model_content", "model_hash", "months_through",
    "open_https", "open_window",
    "platt", "populated_spread", "predict_serialized", "promotion_report", "quality_metrics",
    "render_sql", "report_calibration", "report_transfer_bands", "require_guarded_run",
    "resource_manifest", "rounded_metrics", "runtime_matches_lock", "sample_cap",
    "serialize_hist", "serialize_hist_tree", "sha256_bytes", "split_months", "sql_text",
    "sql_text_list", "timetable_change", "training_code_sha256", "transfer_matrix",
    "verify_model_hash", "weighted_calibration_gap", "write_candidate",
]

# How many minutes a change is assumed to need on the day. See the docstring.
MIN_TRANSFER_MINUTES = 5

OUT = (
    Path(__file__).resolve().parent.parent / "app" / "src" / "data" / "score-model.json"
)
CANDIDATE_OUT = (
    Path(__file__).resolve().parent.parent / "ml" / "runs" / "score-model-candidate.json"
)

# Seasonal sine/cosine features were re-evaluated in the independent benchmark.
# They improved the linear model slightly, but the histogram-gradient candidate
# won on the July-August 2025 validation slice and was frozen before the final
# June-July 2026 test. See `scripts/benchmark-verbindungs-score.py`.


@dataclass(frozen=True)
class SourceWindow:
    """The months this run can read and the provenance it compares them against.

    `connection` is the already-open cache, or None when the window is still to
    be downloaded. `remote` is empty for a deliberately local cache, whose
    pinned identities are not compared with the published files.
    """

    connection: duckdb.DuckDBPyConnection | None
    available: list[str]
    sources: dict[str, SourceFile]
    remote: dict[str, SourceFile]


def parse_arguments() -> argparse.Namespace:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--cache",
        type=Path,
        default=None,
        help="local duckdb file to read the window from, or write it to",
    )
    parser.add_argument(
        "--min-transfer",
        type=int,
        default=MIN_TRANSFER_MINUTES,
        help="minutes a change is assumed to need on the day",
    )
    parser.add_argument(
        "--prepare-cache-only",
        action="store_true",
        help="validate and checkpoint the source cache, then exit without fitting",
    )
    parser.add_argument(
        "--holdout",
        type=int,
        default=2,
        help="how many of the most recent months to hold out",
    )
    parser.add_argument(
        "--no-previous-year",
        action="store_true",
        help="fit on the current timetable year only (the old behaviour)",
    )
    parser.add_argument(
        "--calibration",
        choices=CALIBRATION_MODES,
        default=DEFAULT_CALIBRATION_MODE,
        help="slice the probability correction is learned on",
    )
    parser.add_argument(
        "--through",
        default=None,
        help="ignore source months after YYYY-MM (backtest on already-used months)",
    )
    parser.add_argument(
        "--candidate-output",
        type=Path,
        default=CANDIDATE_OUT,
        help="safe output path; production is never changed without --promote",
    )
    parser.add_argument(
        "--production",
        type=Path,
        default=OUT,
        help="existing production artifact used for same-holdout gates",
    )
    parser.add_argument(
        "--promote",
        action="store_true",
        help="replace --production only when every hard gate passes",
    )
    parser.add_argument(
        "--allow-rejection",
        action="store_true",
        help="leave production unchanged but exit successfully after a gated rejection",
    )
    parser.add_argument(
        "--dry-run",
        action="store_true",
        help="fit and report without writing candidate or production",
    )
    args = parser.parse_args()
    if args.prepare_cache_only and args.cache is None:
        parser.error("--prepare-cache-only requires --cache")
    if args.promote and args.dry_run:
        parser.error("--promote and --dry-run are mutually exclusive")
    return args


def discover_sources(cache: Path | None, *, prepare_cache_only: bool) -> SourceWindow:
    """Months and pinned sources from an existing cache, else from upstream."""
    if not (cache and cache.exists()):
        published = available_sources()
        return SourceWindow(None, list(published), published, published)
    con = open_window(cache, [], read_only=not prepare_cache_only)
    available = [
        row[0]
        for row in con.execute("SELECT DISTINCT month FROM stops ORDER BY month").fetchall()
    ]
    sources = cached_sources(con, available)
    remote = {} if local_source_cache(con) else available_sources()
    return SourceWindow(con, available, sources, remote)


def plan_months(
    available: list[str],
    holdout_count: int,
    *,
    previous_year: bool,
    calibration_mode: str = DEFAULT_CALIBRATION_MODE,
) -> MonthPlan:
    """Split the available months around the current timetable year."""
    change = timetable_change(datetime.now().astimezone().date())
    current_first = f"{change.year + 1:04d}-01"
    try:
        windows, calibration, holdout = split_months(
            available, current_first, holdout_count, calibration_mode
        )
    except ValueError as error:
        sys.exit(str(error))
    if not previous_year:
        windows = [windows[0]]
        if calibration_mode != "recent":
            calibration = []
    return MonthPlan(windows, calibration, holdout, calibration_mode)


def print_plan(plan: MonthPlan, min_transfer: int) -> None:
    current = plan.feature_months + plan.holdout
    print(f"window {current[0]}..{current[-1]}")
    print(f"  training {plan.training}")
    print(f"  held out {plan.holdout}   (never seen by the fit or by the feature table)")
    print(f"  a change is assumed to need {min_transfer} minutes on the day")
    for window in plan.windows[1:]:
        print(f"  plus timetable window {window[0]}..{window[-1]}")
    if plan.calibration:
        print(
            f"  calibration slice {plan.calibration} ({plan.calibration_mode}) - held "
            f"out of the fit, used only to measure how wrong the model is there"
        )


def open_plan_window(
    window: SourceWindow, cache: Path | None, months: list[str]
) -> duckdb.DuckDBPyConnection:
    """The connection holding every planned month, downloading when needed."""
    if window.connection is None:
        return open_window(cache, months, window.sources)
    missing = sorted(set(months) - cached_month_set(window.connection))
    if missing:
        sys.exit(f"{cache} does not contain the requested months: {missing}")
    return window.connection


def verify_provenance(
    con: duckdb.DuckDBPyConnection, months: list[str], remote: dict[str, SourceFile]
) -> tuple[dict[str, SourceFile], bool]:
    """Stored provenance of `months` and whether it matches the published files."""
    print("verifying cached source fingerprints", flush=True)
    provenance = cached_sources(con, months)
    local_cache = local_source_cache(con)
    pinned = {month: (item.revision, item.sha256) for month, item in provenance.items()}
    published = {month: (item.revision, item.sha256) for month, item in remote.items()}
    current_sources = all(
        month in pinned and (local_cache or pinned[month] == published.get(month))
        for month in months
    )
    return provenance, current_sources


def checkpoint_cache(
    con: duckdb.DuckDBPyConnection,
    provenance: dict[str, SourceFile],
    months: list[str],
    current_sources: bool,
) -> None:
    """Finish --prepare-cache-only: persist a fully verified cache, fit nothing."""
    if not current_sources or set(provenance) != set(months):
        sys.exit("cache preparation stopped: source provenance is incomplete or stale")
    con.execute("CHECKPOINT")
    con.close()
    print("source cache verified and checkpointed; no model was fitted", flush=True)


def main() -> None:
    require_guarded_run()
    args = parse_arguments()
    window = discover_sources(args.cache, prepare_cache_only=args.prepare_cache_only)
    plan = plan_months(
        months_through(window.available, args.through),
        args.holdout,
        previous_year=not args.no_previous_year,
        calibration_mode=args.calibration,
    )
    print_plan(plan, args.min_transfer)
    months = plan.loaded_months
    con = open_plan_window(window, args.cache, months)
    provenance, current_sources = verify_provenance(con, months, window.remote)
    if args.prepare_cache_only:
        checkpoint_cache(con, provenance, months, current_sources)
        return
    fit_and_publish(args, con, plan, provenance, current_sources)


def fit_and_publish(
    args: argparse.Namespace,
    con: duckdb.DuckDBPyConnection,
    plan: MonthPlan,
    provenance: dict[str, SourceFile],
    current_sources: bool,
) -> None:
    """Fit, evaluate against production on the same holdout, and write outputs."""
    transfer_train, arrival_train = assemble_training_rows(
        con, plan.windows, args.min_transfer
    )
    held = transfer_train["held"].astype(int)
    on_time = arrival_train["on_time"].astype(int)
    print(
        f"  total {len(held):,} transfer journeys, "
        f"{len(on_time):,} direct segments, "
        f"{100 * held.mean():.1f}% of changes held, "
        f"{100 * on_time.mean():.1f}% arrived on time"
    )
    train_transfer_matrix = transfer_matrix(transfer_train, args.min_transfer)
    train_arrival_matrix = arrival_matrix(arrival_train)
    transfer_model = fit_tree(train_transfer_matrix, held, TRANSFER_MONOTONE)
    arrival_model = fit_tree(train_arrival_matrix, on_time)
    models = FittedModels(transfer_model, arrival_model)

    correction = fit_correction(con, plan, models, args.min_transfer)
    holdout = score_holdout(con, plan, models, correction, args.min_transfer)
    figures = report_holdout(holdout, plan.holdout)

    serialized_transfer = serialize_hist(transfer_model)
    serialized_arrival = serialize_hist(arrival_model)
    for fitted, serialized, matrix in (
        (transfer_model, serialized_transfer, train_transfer_matrix[:1000]),
        (arrival_model, serialized_arrival, train_arrival_matrix[:1000]),
    ):
        np.testing.assert_allclose(
            predict_serialized(serialized, matrix),
            fitted.predict_proba(matrix)[:, 1],
            rtol=0,
            atol=1e-12,
        )

    payload = {
        "von": min(month for window in plan.windows for month in window),
        # The last month whose rows fitted coefficients; a recent calibration
        # slice is named separately and never counted as training data.
        "bis": plan.training[-1],
        "zurueckgehalten": plan.holdout,
        **({"kalibrierungsmonate": plan.calibration} if plan.calibration else {}),
        "trainingszeilen": len(held),
        "testzeilen": len(holdout.held),
        "ankunftstrainingszeilen": len(on_time),
        "ankunftstestzeilen": len(holdout.direct_on_time),
        "ankunftspopulation": "one-deterministic-direct-segment-per-train-run",
        "mindestUmstiegMinuten": args.min_transfer,
        "umstieg": {
            "verfahren": "hist-gradient",
            "merkmale": list(TRANSFER_FEATURES),
            **serialized_transfer,
        },
        "ankunft": {
            "verfahren": "hist-gradient",
            "merkmale": list(ARRIVAL_FEATURES),
            **serialized_arrival,
        },
        # The calibration stage was selected independently on July-August 2025.
        # It remains optional in the format so older plain-model artifacts still
        # load without inventing a neutral correction.
        **correction_payload(correction),
        **figures,
    }
    # Promotion is ruled on the exact serialized trees and rounded correction
    # values the app will read, not on the richer in-memory sklearn objects.
    candidate_evaluation, candidate_table, candidate_direct_quality = (
        evaluate_artifact(payload, holdout, args.min_transfer)
    )
    payload.update(
        {
            "kalibrierung": candidate_table,
            "kalibrierungsfehler": round(candidate_evaluation["calibrationError"], 2),
            "spreizung": round(populated_spread(candidate_table), 1),
            "umstiegsbaender": round(candidate_evaluation["worstTransferBand"], 2),
            "qualitaet": rounded_metrics(
                {key: candidate_evaluation[key] for key in QUALITY_KEYS}
            ),
            "ankunftsqualitaet": rounded_metrics(candidate_direct_quality),
        }
    )
    attach_manifest(
        payload,
        sources=provenance,
        loaded_months=plan.loaded_months,
    )

    baseline_payload = read_production_baseline(args.production, args.min_transfer)
    baseline_evaluation, _, _ = evaluate_artifact(
        baseline_payload, holdout, args.min_transfer
    )
    evidence = PromotionEvidence(
        candidate_through=plan.training[-1],
        baseline_through=str(baseline_payload["bis"]),
        artifact_bytes=len(canonical_json(payload)),
        pinned_data=bool(payload["manifest"]["data"]["pinned"]),
        same_model=model_hash(payload) == model_hash(baseline_payload),
        baseline_has_manifest="manifest" in baseline_payload,
        locked_runtime=runtime_matches_lock(),
        current_sources=current_sources,
    )
    payload["promotion"] = promotion_report(
        candidate_evaluation, baseline_evaluation, evidence
    )
    # The report itself costs bytes, so the size gate is evaluated once more
    # against the exact candidate that can be promoted.
    payload["promotion"] = promotion_report(
        candidate_evaluation,
        baseline_evaluation,
        evidence.with_artifact_bytes(len(canonical_json(payload))),
    )
    report = payload["promotion"]
    print_promotion_gates(report)
    write_outputs(args, payload, report)


QUALITY_KEYS = ("brier", "logLoss", "rocAuc")


@dataclass(frozen=True)
class FittedModels:
    transfer: HistGradientBoostingClassifier
    arrival: HistGradientBoostingClassifier


def stack_blocks(blocks: list[dict[str, np.ndarray]]) -> dict[str, np.ndarray]:
    return {key: np.concatenate([block[key] for block in blocks]) for key in blocks[0]}


def assemble_training_rows(
    con: duckdb.DuckDBPyConnection, windows: list[list[str]], min_transfer: int
) -> tuple[dict[str, np.ndarray], dict[str, np.ndarray]]:
    """Transfer journeys and direct segments of every timetable window, stacked."""
    # Building the table from months BEFORE the journeys it is fitted against
    # was tried here, on the theory that the model should meet the same stale
    # features in training that it meets in production. It was worse, not
    # better: fitting on April and May alone took the transfer bands from 6.6
    # points off to 12.1, because those two months held 86.4% of changes against
    # 81.7% across January to May. Which months the fit sees moves the base rate
    # far more than how stale their features are.
    # One timetable year at a time: each builds its OWN train table, because the
    # same number is a different train either side of a December change. The
    # design matrices are stacked afterwards, which is legitimate precisely
    # because every feature is a value read from that year's own table rather
    # than an identity that has to mean the same thing across years.
    transfer_blocks = []
    arrival_blocks = []
    for window in windows:
        build_feature_table(con, window)
        print(f"assembling transfer rows {window[0]}..{window[-1]}", flush=True)
        transfer_rows = journey_rows(con, window, min_transfer)
        print(f"assembling direct rows {window[0]}..{window[-1]}", flush=True)
        direct_rows = arrival_segment_rows(con, window)
        print(
            f"  {window[0]}..{window[-1]}: {len(transfer_rows['held']):,} "
            f"transfer journeys, {len(direct_rows['on_time']):,} direct segments, "
            f"{100 * transfer_rows['held'].astype(int).mean():.1f}% of changes held"
        )
        transfer_blocks.append(transfer_rows)
        arrival_blocks.append(direct_rows)
    return stack_blocks(transfer_blocks), stack_blocks(arrival_blocks)


def fit_monthly_correction(
    con: duckdb.DuckDBPyConnection,
    plan: MonthPlan,
    models: FittedModels,
    min_transfer: int,
) -> dict[str, object]:
    """One correction per calendar month of the reserved calibration year.

    Each month's rows read a feature table built from the OTHER months of that
    year, so the correction measures the same gap between a table and unseen
    travel that the app has. The pooled correction over all months serves
    December and app versions that read only `korrektur`.
    """
    months: dict[str, dict[str, tuple[float, float]]] = {}
    pooled_transfer, pooled_held, pooled_arrival, pooled_on_time = [], [], [], []
    for month in plan.calibration:
        build_feature_table(con, [other for other in plan.calibration if other != month])
        transfer_rows = journey_rows(con, [month], min_transfer)
        arrival_rows = arrival_segment_rows(con, [month])
        held = transfer_rows["held"].astype(int)
        on_time = arrival_rows["on_time"].astype(int)
        raw_transfer = models.transfer.predict_proba(
            transfer_matrix(transfer_rows, min_transfer)
        )[:, 1]
        raw_arrival = models.arrival.predict_proba(arrival_matrix(arrival_rows))[:, 1]
        months[month[5:7]] = {
            "umstieg": platt(raw_transfer, held),
            "ankunft": platt(raw_arrival, on_time),
        }
        pooled_transfer.append(raw_transfer)
        pooled_held.append(held)
        pooled_arrival.append(raw_arrival)
        pooled_on_time.append(on_time)
        print(
            f"  calibrating {month}: {len(held):,} transfer journeys "
            f"({100 * held.mean():.1f}% held), {len(on_time):,} direct segments; "
            f"transfer {months[month[5:7]]['umstieg'][0]:.4f}/"
            f"{months[month[5:7]]['umstieg'][1]:+.4f}, "
            f"arrival {months[month[5:7]]['ankunft'][0]:.4f}/"
            f"{months[month[5:7]]['ankunft'][1]:+.4f}",
            flush=True,
        )
    return {
        "umstieg": platt(np.concatenate(pooled_transfer), np.concatenate(pooled_held)),
        "ankunft": platt(np.concatenate(pooled_arrival), np.concatenate(pooled_on_time)),
        "monate": months,
    }


def fit_correction(
    con: duckdb.DuckDBPyConnection,
    plan: MonthPlan,
    models: FittedModels,
    min_transfer: int,
) -> dict[str, object]:
    """Learn the correction on months the fit never saw."""
    calibration = plan.calibration
    if not calibration:
        return {}
    if plan.monthly_calibration:
        return fit_monthly_correction(con, plan, models, min_transfer)
    calibration_features = feature_months_before(
        plan.calibration_feature_window, calibration
    )
    build_feature_table(con, calibration_features)
    calib_transfer = journey_rows(con, calibration, min_transfer)
    calib_arrival = arrival_segment_rows(con, calibration)
    calib_held = calib_transfer["held"].astype(int)
    calib_on_time = calib_arrival["on_time"].astype(int)
    print(
        f"\n  calibrating on {calibration[0]}..{calibration[-1]}: "
        f"{len(calib_held):,} transfer journeys, "
        f"{len(calib_on_time):,} direct segments, "
        f"{100 * calib_held.mean():.1f}% of changes held"
    )
    raw_transfer = models.transfer.predict_proba(
        transfer_matrix(calib_transfer, min_transfer)
    )[:, 1]
    raw_arrival = models.arrival.predict_proba(arrival_matrix(calib_arrival))[:, 1]
    correction = {
        "umstieg": platt(raw_transfer, calib_held),
        "ankunft": platt(raw_arrival, calib_on_time),
    }
    print(
        f"    transfer  scale {correction['umstieg'][0]:.4f} "
        f"offset {correction['umstieg'][1]:+.4f}"
    )
    print(
        f"    arrival   scale {correction['ankunft'][0]:.4f} "
        f"offset {correction['ankunft'][1]:+.4f}"
    )
    return correction


@dataclass(frozen=True)
class HoldoutScores:
    """The held-out journeys and direct segments with the model's scores."""

    test: dict[str, np.ndarray]
    direct_test: dict[str, np.ndarray]
    transfer: np.ndarray
    arrival: np.ndarray
    direct_arrival: np.ndarray

    @property
    def held(self) -> np.ndarray:
        return self.test["held"].astype(int)

    @property
    def journey_labels(self) -> np.ndarray:
        return (self.held & self.test["on_time"].astype(int)).astype(int)

    @property
    def direct_on_time(self) -> np.ndarray:
        return self.direct_test["on_time"].astype(int)


def score_holdout(
    con: duckdb.DuckDBPyConnection,
    plan: MonthPlan,
    models: FittedModels,
    correction: dict[str, object],
    min_transfer: int,
) -> HoldoutScores:
    # Evaluation always uses the CURRENT year's table, which is what ships.
    print("\nassembling held-out journeys")
    build_feature_table(con, plan.feature_months)
    test = journey_rows(con, plan.holdout, min_transfer)
    direct_test = arrival_segment_rows(con, plan.holdout)
    print(
        f"  {len(test['held']):,} transfer journeys, "
        f"{len(direct_test['on_time']):,} direct segments"
    )

    transfer_scores = models.transfer.predict_proba(
        transfer_matrix(test, min_transfer)
    )[:, 1]
    arrival_scores = models.arrival.predict_proba(arrival_matrix(test))[:, 1]
    direct_arrival_scores = models.arrival.predict_proba(
        arrival_matrix(direct_test)
    )[:, 1]

    # The calibration method was selected on July-August 2025 after fitting on
    # older data and calibrating on June. The final 2026 holdout only measures
    # that frozen pipeline; it is not allowed to choose between candidates.
    # The same function rules on the shipped artifact, so the in-memory figures
    # and the promotion figures use one correction arithmetic (rounded as shipped).
    if correction:
        shipped = correction_payload(correction)
        transfer_scores = corrected_scores(
            transfer_scores, test.get("month"), shipped, "umstieg"
        )
        arrival_scores = corrected_scores(arrival_scores, test.get("month"), shipped, "ankunft")
        direct_arrival_scores = corrected_scores(
            direct_arrival_scores, direct_test.get("month"), shipped, "ankunft"
        )
    return HoldoutScores(
        test, direct_test, transfer_scores, arrival_scores, direct_arrival_scores
    )


def report_holdout(holdout: HoldoutScores, months: list[str]) -> dict[str, object]:
    """Print Criteria 1 and 2 and return the in-memory model's payload figures."""
    direct_arrival_quality = quality_metrics(
        holdout.direct_arrival, holdout.direct_on_time
    )
    print(
        "\n== Direct-segment arrival model on held-out months "
        f"{months}: {direct_arrival_quality} =="
    )

    print(f"\n== Criterion 2: transfer term on held-out months {months} ==")
    worst_band = report_transfer_bands(
        holdout.transfer, holdout.held, holdout.test["planned_gap"].astype(float)
    )

    print(f"\n== Criterion 1: journey score on held-out months {months} ==")
    journey_scores = holdout.transfer * holdout.arrival
    table = calibration_table(journey_scores, holdout.journey_labels)
    error = report_calibration(table)
    quality = quality_metrics(journey_scores, holdout.journey_labels)
    print(f"  Brier score: {quality['brier']:.4f}")
    print(f"  log loss: {quality['logLoss']:.4f}")
    print(f"  ROC AUC: {quality['rocAuc']:.4f}")
    spread = populated_spread(table)
    print(
        f"  spread between the highest and lowest populated band: {spread:.1f} points"
    )
    return {
        "kalibrierung": table,
        "kalibrierungsfehler": round(error, 2),
        "spreizung": round(spread, 1),
        "umstiegsbaender": round(worst_band, 2),
        "qualitaet": rounded_metrics(quality),
        "ankunftsqualitaet": rounded_metrics(direct_arrival_quality),
    }


def correction_entry(correction: dict[str, object]) -> dict[str, object]:
    return {
        name: {
            "skalierung": round(correction[name][0], 6),
            "verschiebung": round(correction[name][1], 6),
        }
        for name in ("umstieg", "ankunft")
    }


def correction_payload(correction: dict[str, object]) -> dict[str, object]:
    if not correction:
        return {}
    payload: dict[str, object] = {"korrektur": correction_entry(correction)}
    if correction.get("monate"):
        payload["korrekturNachMonat"] = {
            month: correction_entry(entry)
            for month, entry in sorted(correction["monate"].items())
        }
    return payload


def evaluate_artifact(
    payload: dict[str, object], holdout: HoldoutScores, min_transfer: int
) -> tuple[dict[str, float], list[dict[str, float]], dict[str, float]]:
    """Same-holdout metrics of a shipped (or shippable) artifact.

    Returns the promotion metrics, the journey calibration table and the
    direct-segment arrival quality.
    """
    transfer, arrival = artifact_scores(payload, holdout.test, min_transfer)
    evaluation = evaluation_metrics(transfer, arrival, holdout.test)
    direct_quality = quality_metrics(
        artifact_arrival_scores(payload, holdout.direct_test), holdout.direct_on_time
    )
    evaluation.update(
        {
            "arrivalBrier": direct_quality["brier"],
            "arrivalLogLoss": direct_quality["logLoss"],
            "arrivalRocAuc": direct_quality["rocAuc"],
        }
    )
    table = calibration_table(transfer * arrival, holdout.journey_labels)
    return evaluation, table, direct_quality


def read_production_baseline(path: Path, min_transfer: int) -> dict[str, object]:
    if not path.exists():
        sys.exit(f"production baseline does not exist: {path}")
    baseline = json.loads(path.read_text(encoding="utf8"))
    if int(baseline["mindestUmstiegMinuten"]) != min_transfer:
        sys.exit("production and candidate use different minimum transfer assumptions")
    return baseline


def print_promotion_gates(report: dict[str, object]) -> None:
    print("\n== Promotion gates (candidate and production on the same holdout) ==")
    for gate in report["gates"]:
        verdict = "PASS" if gate["passed"] else "FAIL"
        print(f"  {verdict} {gate['name']}: {gate['detail']}")


def write_outputs(
    args: argparse.Namespace, payload: dict[str, object], report: dict[str, object]
) -> None:
    if not args.dry_run:
        candidate_bytes = write_candidate(payload, args.candidate_output)
        print(f"\n{args.candidate_output}: {candidate_bytes / 1024:.0f} KB (candidate)")
    if not args.promote:
        print(
            f"{args.production}: unchanged (pass --promote to apply an eligible candidate)"
        )
        return
    if not report["eligible"]:
        message = "candidate was written but production was not changed: gates failed"
        if args.allow_rejection:
            print(message)
            return
        sys.exit(message)
    production_bytes = write_candidate(payload, args.production)
    print(f"{args.production}: {production_bytes / 1024:.0f} KB (promoted)")


if __name__ == "__main__":
    main()
