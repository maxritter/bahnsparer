"""Fit a local uncertainty bound around DB's current arrival prognosis.

The model never replaces DB's prognosis.  It learns how final arrival delay
varied from comparable forecast states and provides a conservative p90 for the
live journey companion.  Alarm, passenger-rights and rescue logic continue to
read DB's own time.
"""

from __future__ import annotations

import argparse
import gc
import hashlib
import importlib.util
import json
import sys
import tempfile
import time
from collections import defaultdict
from pathlib import Path

import duckdb
import numpy as np
from sklearn.ensemble import HistGradientBoostingRegressor

ROOT = Path(__file__).resolve().parent.parent


def load_module(name: str, path: Path) -> object:
    """Load a sibling script whose filename is not a Python identifier."""
    spec = importlib.util.spec_from_file_location(name, path)
    if not spec or not spec.loader:
        raise RuntimeError(f"could not load {path}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


FIT = load_module("fit_verbindungs_score_live", ROOT / "scripts" / "fit-verbindungs-score.py")
ARRIVAL = load_module("experiment_arrival_window_live", ROOT / "scripts" / "experiment-arrival-window.py")

# The first full readout showed that DB's own continuously refreshed prognosis
# is already materially better at and after the planned arrival.  The local
# model adds value only before then, so the runtime contract is deliberately
# narrower instead of replacing a stronger live signal.  The artifact records
# this post-readout scope correction explicitly.
HORIZONS = (15, 30, 60, 120, 360)
PROBE_HORIZONS = (480, 720, 1080)
CORE_FEATURES = (
    "forecastDelay",
    "minutesUntilScheduledArrival",
    "plannedElapsed",
    "destinationStopIndex",
    "arrivalHour",
    "isWeekend",
    "isRegional",
)
PRIOR_FEATURES = (
    "histArrivalMedian",
    "histArrivalP90",
    "histArrivalPunctual",
    "histCancelled",
)
MOMENTUM_FEATURES = (
    "latestPassedStopDelay",
    "dbOptimismGap",
    "recentDelayDelta",
    "stopsRemaining",
    "cancelledEarlierStops",
)
FEATURES = CORE_FEATURES
FEATURE_ARMS: dict[str, tuple[str, ...]] = {
    "v1-core": CORE_FEATURES,
    "priors": (*CORE_FEATURES, *PRIOR_FEATURES),
    "momentum": (*CORE_FEATURES, *MOMENTUM_FEATURES),
    "priors-and-momentum": (*CORE_FEATURES, *PRIOR_FEATURES, *MOMENTUM_FEATURES),
}
FEATURE_COLUMNS: dict[str, str] = {
    "forecastDelay": "forecast_delay",
    "minutesUntilScheduledArrival": "horizon",
    "plannedElapsed": "planned_elapsed",
    "destinationStopIndex": "destination_stop_index",
    "arrivalHour": "arrival_hour",
    "isWeekend": "weekend",
    "isRegional": "regional",
    "histArrivalMedian": "hist_arrival_median",
    "histArrivalP90": "hist_arrival_p90",
    "histArrivalPunctual": "hist_arrival_punctual",
    "histCancelled": "hist_cancelled",
    "latestPassedStopDelay": "latest_passed_stop_delay",
    "dbOptimismGap": "db_optimism_gap",
    "recentDelayDelta": "recent_delay_delta",
    "stopsRemaining": "stops_remaining",
    "cancelledEarlierStops": "cancelled_earlier_stops",
}
MODEL_CONFIGS: tuple[tuple[int, int], ...] = ((64, 15), (100, 15))
TRAIN_MAX = FIT.sample_cap(4_000_000)
CALIBRATION_MAX = FIT.sample_cap(1_000_000)
VALIDATION_MAX = FIT.sample_cap(1_000_000)
FINAL_MAX = FIT.sample_cap(2_000_000)
MAX_ARTIFACT_BYTES = 175_000
MIN_RELATIVE_MAE_GAIN = 0.01
MAX_SEGMENT_REGRESSION = 0.05
MIN_SEGMENT_ROWS = 2_000
MIN_DELAY_SECONDS = -30 * 60
MAX_DELAY_SECONDS = 12 * 60 * 60
MIN_PRIOR_OBSERVATIONS = int(FIT.MIN_OBSERVATIONS)
PUNCTUAL_UNDER_MINUTES = int(FIT.PUNCTUAL_UNDER_MINUTES)
TABLE_LONG_DISTANCE_SET = frozenset({"ICE", "IC", "EC"})
LONG_DISTANCE_SET = frozenset(FIT.LONG_DISTANCE)
EXTRACTION_BATCH_DAYS = 3
PRIOR_BATCH_DAYS = 7
PROBE_BATCH_DAYS = 7

STRING_COLUMNS = frozenset({"service_date", "service_month", "eva", "category", "train_number"})


def open_duckdb_connection(
    db_path: Path | None = None,
    *,
    temp_directory: Path | None = None,
) -> duckdb.DuckDBPyConnection:
    """Open a DuckDB connection configured under ml_resources limits."""
    connection = duckdb.connect(str(db_path) if db_path is not None else ":memory:")
    connection.execute("SET threads=8")
    if temp_directory is not None:
        escaped = str(temp_directory).replace("'", "''")
        connection.execute(f"SET temp_directory = '{escaped}'")
    connection.execute("SET preserve_insertion_order = false")
    FIT.configure_duckdb(connection)
    return connection


def snapshot_freshness(horizon: int) -> int:
    """Maximum minutes between a requested cutoff and its sampled snapshot."""
    if horizon <= 60:
        return 30
    if horizon == 120:
        return 60
    return 120


def discover_files(source_root: Path) -> list[Path]:
    """Use available 2024/2025 daily files except mixed-timetable December."""
    files = []
    for year in (2024, 2025):
        files.extend(
            path
            for path in sorted((source_root / str(year)).glob(f"{year}-??-??.parquet"))
            if path.stem[5:7] != "12"
        )
    if not files:
        raise ValueError(f"no forecast-history Parquets found below {source_root}")
    return files


def validate_horizons(horizons: tuple[int, ...]) -> None:
    if not horizons or any(
        isinstance(horizon, bool) or not isinstance(horizon, int) or horizon <= 0
        for horizon in horizons
    ):
        raise ValueError("HORIZONS must be positive whole minutes")


# Each horizon adds two forecast columns and one UNION branch. A horizon is
# an integer from HORIZONS, so it also names those columns (`f_15`, `u_15`);
# FIT.render_sql accepts only integers and fixed fragments for `$` slots.
FORECAST_FIELDS_SQL = (
    "arg_max(delay, update_timestamp) FILTER (WHERE update_timestamp <= time_schedule"
    " - INTERVAL '$horizon minutes' AND NOT is_cancelled) AS f_$horizon, "
    "arg_max(update_timestamp, update_timestamp) FILTER (WHERE update_timestamp <= time_schedule"
    " - INTERVAL '$horizon minutes' AND NOT is_cancelled) AS u_$horizon"
)
HORIZON_EXAMPLES_SQL = """SELECT service_date, service_month, trip_id, eva, category,
                    train_number, is_regional, stop_sequence, elapsed, arrival_hour,
                    weekend, actual, schedule - INTERVAL '$horizon minutes' AS cutoff,
                    $horizon::DOUBLE AS horizon, f_$horizon AS forecast
                FROM events
                WHERE actual IS NOT NULL AND f_$horizon IS NOT NULL
                    AND date_diff('minute', u_$horizon,
                        schedule - INTERVAL '$horizon minutes')
                        BETWEEN 0 AND $freshness"""

# Sample at trip_id level (never per stop_sequence) so earlier stops along the
# same run remain intact for momentum and DB-optimism-gap computation.
TRIP_SAMPLE_FILTER_SQL = """
    (category IN ('ICE','IC','EC') AND hash(trip_id) % 5 = 0)
    OR (is_regional AND hash(trip_id) % 100 = 0)
    OR (NOT is_regional AND category NOT IN ('ICE','IC','EC')
        AND hash(trip_id) % 50 = 0)
"""

# Values are bound: the Parquet file list, then the actual-delay bounds.
EXAMPLES_SQL = """
        WITH raw AS (
            SELECT
                regexp_extract(filename, '[0-9]{4}-[0-9]{2}-[0-9]{2}')
                    AS service_date,
                regexp_extract(filename, '[0-9]{4}-[0-9]{2}') AS service_month,
                trip_id,
                stop_sequence,
                ltrim(stop_id::VARCHAR, '0') AS eva,
                category,
                number::VARCHAR AS train_number,
                is_regional,
                is_arrival,
                is_cancelled,
                is_final,
                time_schedule,
                time_real,
                initial_scheduled_departure,
                update_timestamp,
                delay
            FROM read_parquet(?, filename=true, union_by_name=true)
            WHERE $trip_filter
        ), events AS (
            SELECT
                service_date,
                service_month,
                trip_id,
                stop_sequence,
                arg_max(eva, update_timestamp) AS eva,
                arg_max(category, update_timestamp) AS category,
                arg_max(train_number, update_timestamp) AS train_number,
                bool_or(is_regional) AS is_regional,
                max(time_schedule) AS schedule,
                max(hour(time_schedule)) AS arrival_hour,
                max((isodow(time_schedule) >= 6)::INT) AS weekend,
                max(coalesce(date_diff('minute', initial_scheduled_departure,
                    time_schedule), 0)) AS elapsed,
                max(delay) FILTER (
                    WHERE is_final AND NOT is_cancelled
                        AND update_timestamp >= time_schedule
                        AND delay BETWEEN ? AND ?
                ) AS actual,
                $forecast_fields
            FROM raw
            WHERE is_arrival
            GROUP BY service_date, service_month, trip_id, stop_sequence
        ), examples AS (
            $examples
        ), earlier_stop_states AS (
            SELECT
                e.service_date,
                e.trip_id,
                e.stop_sequence AS dest_seq,
                e.horizon,
                r.stop_sequence AS earlier_seq,
                arg_max(r.is_cancelled, r.update_timestamp)
                    FILTER (WHERE NOT r.is_arrival) AS dep_cancelled,
                arg_max(r.time_real, r.update_timestamp)
                    FILTER (WHERE NOT r.is_arrival) AS dep_time_real,
                arg_max(r.delay, r.update_timestamp)
                    FILTER (WHERE NOT r.is_arrival) AS dep_delay,
                arg_max(r.is_cancelled, r.update_timestamp)
                    FILTER (WHERE r.is_arrival) AS arr_cancelled,
                arg_max(r.time_real, r.update_timestamp)
                    FILTER (WHERE r.is_arrival) AS arr_time_real,
                arg_max(r.delay, r.update_timestamp)
                    FILTER (WHERE r.is_arrival) AS arr_delay,
                max(e.cutoff) AS cutoff
            FROM examples e
            JOIN raw r
                ON r.service_date = e.service_date
                AND r.trip_id = e.trip_id
                AND r.stop_sequence < e.stop_sequence
                AND r.update_timestamp <= e.cutoff
            GROUP BY e.service_date, e.trip_id, e.stop_sequence, e.horizon, r.stop_sequence
        ), earlier_stop_observed AS (
            SELECT
                service_date,
                trip_id,
                dest_seq,
                horizon,
                earlier_seq,
                (coalesce(dep_cancelled, false) OR coalesce(arr_cancelled, false))
                    AS is_stop_cancelled,
                CASE
                    WHEN NOT (coalesce(dep_cancelled, false) OR coalesce(arr_cancelled, false))
                        AND dep_time_real IS NOT NULL
                        AND dep_time_real <= cutoff
                        AND dep_delay IS NOT NULL
                        THEN dep_delay / 60.0
                    WHEN NOT (coalesce(dep_cancelled, false) OR coalesce(arr_cancelled, false))
                        AND arr_time_real IS NOT NULL
                        AND arr_time_real <= cutoff
                        AND arr_delay IS NOT NULL
                        THEN arr_delay / 60.0
                    ELSE NULL
                END AS passed_delay_min
            FROM earlier_stop_states
        ), momentum AS (
            SELECT
                service_date,
                trip_id,
                dest_seq,
                horizon,
                list(passed_delay_min ORDER BY earlier_seq)
                    FILTER (WHERE passed_delay_min IS NOT NULL) AS passed_delays,
                max(earlier_seq)
                    FILTER (WHERE passed_delay_min IS NOT NULL) AS latest_passed_seq,
                count(*) FILTER (WHERE is_stop_cancelled) AS cancelled_earlier_stops
            FROM earlier_stop_observed
            GROUP BY service_date, trip_id, dest_seq, horizon
        )
        SELECT
            e.service_date,
            e.service_month,
            e.eva,
            e.category,
            e.train_number,
            e.forecast / 60.0 AS forecast_delay,
            e.horizon,
            e.elapsed::DOUBLE AS planned_elapsed,
            e.stop_sequence::DOUBLE AS destination_stop_index,
            e.arrival_hour::DOUBLE AS arrival_hour,
            e.weekend::DOUBLE AS weekend,
            e.is_regional::INT::DOUBLE AS regional,
            CASE
                WHEN m.passed_delays IS NOT NULL AND len(m.passed_delays) >= 1
                    THEN m.passed_delays[len(m.passed_delays)]
                ELSE NULL
            END::DOUBLE AS latest_passed_stop_delay,
            CASE
                WHEN m.passed_delays IS NOT NULL AND len(m.passed_delays) >= 1
                    THEN m.passed_delays[len(m.passed_delays)] - (e.forecast / 60.0)
                ELSE NULL
            END::DOUBLE AS db_optimism_gap,
            CASE
                WHEN m.passed_delays IS NOT NULL AND len(m.passed_delays) >= 2
                    THEN m.passed_delays[len(m.passed_delays)]
                        - m.passed_delays[greatest(1, len(m.passed_delays) - 3)]
                ELSE NULL
            END::DOUBLE AS recent_delay_delta,
            greatest(
                1,
                CASE
                    WHEN m.latest_passed_seq IS NOT NULL
                        THEN e.stop_sequence - m.latest_passed_seq
                    ELSE e.stop_sequence
                END
            )::DOUBLE AS stops_remaining,
            coalesce(m.cancelled_earlier_stops, 0)::DOUBLE AS cancelled_earlier_stops,
            e.actual / 60.0 AS actual_delay
        FROM examples e
        LEFT JOIN momentum m
            ON m.service_date = e.service_date
            AND m.trip_id = e.trip_id
            AND m.dest_seq = e.stop_sequence
            AND m.horizon = e.horizon
        ORDER BY e.service_date, e.trip_id, e.stop_sequence, e.horizon
    """

PROBE_SQL = """
        WITH raw AS (
            SELECT
                regexp_extract(filename, '[0-9]{4}-[0-9]{2}-[0-9]{2}') AS service_date,
                regexp_extract(filename, '[0-9]{4}-[0-9]{2}') AS service_month,
                trip_id, stop_sequence, is_cancelled, is_final,
                time_schedule, update_timestamp, delay
            FROM read_parquet(?, filename=true, union_by_name=true)
            WHERE is_arrival AND ($trip_filter)
        ), events AS (
            SELECT
                service_date, service_month, trip_id, stop_sequence,
                max(time_schedule) AS schedule,
                max(delay) FILTER (
                    WHERE is_final AND NOT is_cancelled
                        AND update_timestamp >= time_schedule
                        AND delay BETWEEN ? AND ?
                ) AS actual,
                $forecast_fields
            FROM raw
            GROUP BY service_date, service_month, trip_id, stop_sequence
        ), examples AS (
            $examples
        )
        SELECT service_date, service_month, horizon::INT AS horizon,
            (forecast != 0)::INT AS nonzero_forecast
        FROM examples
    """

PROBE_HORIZON_SQL = """SELECT service_date, service_month,
                    $horizon::DOUBLE AS horizon, f_$horizon AS forecast
                FROM events
                WHERE actual IS NOT NULL AND f_$horizon IS NOT NULL
                    AND date_diff('minute', u_$horizon,
                        schedule - INTERVAL '$horizon minutes')
                        BETWEEN 0 AND $freshness"""


def examples_query(horizons: tuple[int, ...] | None = None) -> str:
    """The extraction query for every horizon in `horizons` (default HORIZONS)."""
    active_horizons = HORIZONS if horizons is None else horizons
    validate_horizons(active_horizons)
    fields = [
        FIT.render_sql(FORECAST_FIELDS_SQL, horizon=horizon) for horizon in active_horizons
    ]
    unions = [
        FIT.render_sql(
            HORIZON_EXAMPLES_SQL, horizon=horizon, freshness=snapshot_freshness(horizon)
        )
        for horizon in active_horizons
    ]
    return FIT.render_sql(
        EXAMPLES_SQL,
        trip_filter=FIT.SqlFragment(TRIP_SAMPLE_FILTER_SQL),
        forecast_fields=FIT.join_sql(", ", fields),
        examples=FIT.join_sql(" UNION ALL ", unions),
    )


def probe_query(horizons: tuple[int, ...] = PROBE_HORIZONS) -> str:
    """Lightweight horizon-coverage query without earlier-stop momentum joins."""
    validate_horizons(horizons)
    fields = [FIT.render_sql(FORECAST_FIELDS_SQL, horizon=horizon) for horizon in horizons]
    unions = [
        FIT.render_sql(
            PROBE_HORIZON_SQL, horizon=horizon, freshness=snapshot_freshness(horizon)
        )
        for horizon in horizons
    ]
    return FIT.render_sql(
        PROBE_SQL,
        trip_filter=FIT.SqlFragment(TRIP_SAMPLE_FILTER_SQL),
        forecast_fields=FIT.join_sql(", ", fields),
        examples=FIT.join_sql(" UNION ALL ", unions),
    )


def to_float_array(values: np.ndarray) -> np.ndarray:
    """Convert a DuckDB numeric or MaskedArray column into float64 with NaN for NULL."""
    if np.ma.isMaskedArray(values):
        return np.asarray(np.ma.filled(values, np.nan), dtype=float)
    return np.asarray(values, dtype=float)


def to_string_array(values: np.ndarray) -> np.ndarray:
    """Convert a DuckDB string or MaskedArray column into plain object strings."""
    if np.ma.isMaskedArray(values):
        raw = np.ma.filled(values, "")
    else:
        raw = values
    return np.array(["" if item is None else str(item) for item in raw], dtype=object)


def normalize_batch(batch: dict[str, np.ndarray]) -> dict[str, np.ndarray]:
    return {
        name: to_string_array(values) if name in STRING_COLUMNS else to_float_array(values)
        for name, values in batch.items()
    }


def batch_files_by_date(
    files: list[Path], max_days: int = EXTRACTION_BATCH_DAYS
) -> list[list[Path]]:
    """Group files by service date (keeping same-day shards together) into bounded batches."""
    if max_days <= 0:
        raise ValueError("max_days must be positive")
    by_date: dict[str, list[Path]] = defaultdict(list)
    for path in sorted(files, key=lambda item: (item.stem, str(item))):
        by_date[path.stem].append(path)
    dates = sorted(by_date)
    batches: list[list[Path]] = []
    for start in range(0, len(dates), max_days):
        chunk_files: list[Path] = []
        for day in dates[start : start + max_days]:
            chunk_files.extend(by_date[day])
        batches.append(chunk_files)
    return batches


def concat_batches(batches: list[dict[str, np.ndarray]]) -> dict[str, np.ndarray]:
    if not batches:
        return {}
    keys = list(batches[0].keys())
    return {
        key: np.concatenate([batch[key] for batch in batches]) if len(batches) > 1 else batches[0][key]
        for key in keys
    }


def prior_source_months(target_month: str, available_months: list[str]) -> list[str]:
    """Strictly leakage-free historical prior months for a target service month.

    - 2024-01..11: leave-one-month-out within 2024-01..11.
    - 2025-01..05 (train): leave-one-month-out within 2025-01..05.
    - 2025-06 (calibration): 2025-01..05.
    - 2025-07..08 (validation): 2025-01..06.
    - 2025-09..11 (final): 2025-01..08.
    December is excluded everywhere due to the annual timetable change.
    """
    usable = sorted(month for month in set(available_months) if month[5:7] != "12")
    if target_month[5:7] == "12":
        return []
    if "2024-01" <= target_month <= "2024-11":
        return [m for m in usable if "2024-01" <= m <= "2024-11" and m != target_month]
    if "2025-01" <= target_month <= "2025-05":
        return [m for m in usable if "2025-01" <= m <= "2025-05" and m != target_month]
    if target_month == "2025-06":
        return [m for m in usable if "2025-01" <= m <= "2025-05"]
    if "2025-07" <= target_month <= "2025-08":
        return [m for m in usable if "2025-01" <= m <= "2025-06"]
    if "2025-09" <= target_month <= "2025-11":
        return [m for m in usable if "2025-01" <= m <= "2025-08"]
    return []


def lookup_prior(
    table: dict[tuple[str, str], tuple[float, float, float, float]],
    eva: str,
    category: str,
    train_number: str,
) -> tuple[float, float, float, float] | None:
    """Exact 3-layer fallback matching delay-table.ts::walk + LONG_DISTANCE guard."""
    if not eva or not category:
        return None
    if category in TABLE_LONG_DISTANCE_SET:
        if train_number:
            own = table.get((eva, f"{category}{train_number}"))
            if own is not None:
                return own
        return table.get((eva, category))
    if category not in LONG_DISTANCE_SET:
        return table.get((eva, "*"))
    return None


PRIOR_INSERT_SQL = """
    INSERT INTO prior_stops
    WITH final_events AS (
        SELECT
            regexp_extract(filename, '[0-9]{4}-[0-9]{2}-[0-9]{2}') AS service_date,
            trip_id,
            stop_sequence,
            ltrim(arg_max(stop_id, update_timestamp)::VARCHAR, '0') AS eva,
            arg_max(category, update_timestamp) AS category,
            arg_max(number::VARCHAR, update_timestamp) AS train_number,
            arg_max(time_schedule, update_timestamp) FILTER (WHERE is_arrival) AS ap_tz,
            arg_max(time_real, update_timestamp) FILTER (WHERE is_arrival) AS ac_tz,
            arg_max(delay, update_timestamp) FILTER (WHERE is_arrival) AS ar_delay_seconds,
            max(update_timestamp) FILTER (WHERE is_arrival) AS ar_updated,
            bool_or(is_cancelled) FILTER (WHERE is_arrival) AS ar_cancelled,
            bool_or(is_cancelled) FILTER (WHERE NOT is_arrival) AS dp_cancelled,
            bool_or(is_arrival) AS has_arrival_event
        FROM read_parquet(?, filename=true, union_by_name=true)
        WHERE is_final
            AND ltrim(stop_id::VARCHAR, '0') IN (SELECT eva FROM target_evas)
        GROUP BY service_date, trip_id, stop_sequence
    )
    SELECT
        substr(service_date, 1, 7) AS service_month,
        eva,
        CASE WHEN category IN ('ICE','IC','EC') THEN category ELSE '*' END AS category,
        CASE WHEN category IN ('ICE','IC','EC') THEN train_number ELSE '' END AS train_number,
        CASE
            WHEN NOT coalesce(ar_cancelled, false)
                AND NOT coalesce(dp_cancelled, false)
                AND ap_tz IS NOT NULL AND ac_tz IS NOT NULL
                AND ar_updated >= ap_tz
                AND ar_delay_seconds BETWEEN ? AND ?
                THEN round(ar_delay_seconds / 60.0)::SMALLINT
            ELSE NULL
        END AS ar_delay,
        (coalesce(ar_cancelled, false) OR coalesce(dp_cancelled, false)) AS is_canceled,
        has_arrival_event AS has_arrival
    FROM final_events
    WHERE category IS NOT NULL AND train_number IS NOT NULL
"""

PRIOR_AGGREGATE_LAYER_SQL = """
    SELECT
        eva,
        $row_key AS lookup_key,
        greatest(0, CAST(coalesce(
            median(ar_delay) FILTER (WHERE has_arrival AND ar_delay IS NOT NULL AND NOT is_canceled),
            0
        ) AS INT))::DOUBLE AS ar_median,
        greatest(0, CAST(coalesce(
            quantile_cont(ar_delay, 0.9) FILTER (WHERE has_arrival AND ar_delay IS NOT NULL AND NOT is_canceled),
            0
        ) AS INT))::DOUBLE AS ar_p90,
        round(avg(CASE WHEN ar_delay < $punctual THEN 1.0 ELSE 0.0 END)
            FILTER (WHERE has_arrival AND ar_delay IS NOT NULL AND NOT is_canceled) * 100)::DOUBLE AS ar_punct,
        round(avg(CASE WHEN is_canceled THEN 1.0 ELSE 0.0 END) * 100)::DOUBLE AS canc
    FROM $source_table
    WHERE service_month IN ($months)
        AND category $train_types
        $station_filter
    GROUP BY $group_by
    HAVING count(*) FILTER (WHERE has_arrival AND ar_delay IS NOT NULL AND NOT is_canceled) >= $min_observations
"""

PRIOR_LAYER_SPECS = (
    (
        FIT.SqlFragment("category || train_number"),
        FIT.SqlFragment("IN ('ICE','IC','EC')"),
        FIT.SqlFragment("eva, category || train_number"),
    ),
    (
        FIT.SqlFragment("category"),
        FIT.SqlFragment("IN ('ICE','IC','EC')"),
        FIT.SqlFragment("eva, category"),
    ),
    (
        FIT.SqlFragment("'*'"),
        FIT.SqlFragment("NOT IN ('ICE','IC','EC')"),
        FIT.SqlFragment("eva"),
    ),
)


def aggregate_prior_window(
    connection: duckdb.DuckDBPyConnection,
    months: list[str],
    min_observations: int,
    *,
    partitions: int | None = None,
    source_table: str = "prior_stops",
) -> dict[tuple[str, str], tuple[float, float, float, float]]:
    """Build the 3-layer historical prior lookup table for one month window."""
    listed = FIT.sql_text_list(months)
    active_partitions = FIT.feature_partition_count() if partitions is None else partitions
    table_fragment = FIT.SqlFragment(source_table)
    table: dict[tuple[str, str], tuple[float, float, float, float]] = {}
    for partition in range(active_partitions):
        station_filter = (
            FIT.render_sql(
                "AND (CASE WHEN eva IS NULL THEN 0 ELSE hash(eva) % $partitions END) = $partition",
                partitions=active_partitions,
                partition=partition,
            )
            if active_partitions > 1
            else FIT.SqlFragment("")
        )
        for row_key, train_types, group_by in PRIOR_LAYER_SPECS:
            query = FIT.render_sql(
                PRIOR_AGGREGATE_LAYER_SQL,
                source_table=table_fragment,
                row_key=row_key,
                punctual=PUNCTUAL_UNDER_MINUTES,
                months=listed,
                train_types=train_types,
                station_filter=station_filter,
                group_by=group_by,
                min_observations=min_observations,
            )
            for eva, key, ar_median, ar_p90, ar_punct, canc in connection.execute(query).fetchall():
                table[(str(eva), str(key))] = (
                    float(ar_median),
                    float(ar_p90),
                    float(ar_punct),
                    float(canc),
                )
    return table


def aggregate_prior_windows(
    connection: duckdb.DuckDBPyConnection,
    windows: list[tuple[str, ...]],
    min_observations: int,
) -> dict[tuple[str, ...], dict[tuple[str, str], tuple[float, float, float, float]]]:
    """Build 3-layer prior lookup tables across windows with one scan per station partition."""
    tables: dict[tuple[str, ...], dict[tuple[str, str], tuple[float, float, float, float]]] = {
        window: {} for window in windows
    }
    if not windows:
        return tables
    partitions = FIT.feature_partition_count()
    if partitions <= 1:
        for window in windows:
            tables[window] = aggregate_prior_window(
                connection, list(window), min_observations, partitions=1
            )
        return tables

    for partition in range(partitions):
        connection.execute(
            FIT.render_sql(
                """CREATE OR REPLACE TEMP TABLE partition_prior_stops AS
                   SELECT service_month, eva, category, train_number,
                       ar_delay, is_canceled, has_arrival
                   FROM prior_stops
                   WHERE (CASE WHEN eva IS NULL THEN 0 ELSE hash(eva) % $partitions END)
                       = $partition""",
                partitions=partitions,
                partition=partition,
            )
        )
        try:
            for window in windows:
                partial = aggregate_prior_window(
                    connection,
                    list(window),
                    min_observations,
                    partitions=1,
                    source_table="partition_prior_stops",
                )
                tables[window].update(partial)
        finally:
            connection.execute("DROP TABLE IF EXISTS partition_prior_stops")
    return tables


def attach_historical_priors(
    rows: dict[str, np.ndarray],
    files: list[Path],
    excluded: set[str] | None = None,
    *,
    min_observations: int = MIN_PRIOR_OBSERVATIONS,
    batch_days: int = PRIOR_BATCH_DAYS,
) -> dict[str, np.ndarray]:
    """Attach strictly pre-cutoff/LOMO Group A destination priors to extracted rows."""
    count = len(rows["service_month"])
    hist_median = np.full(count, np.nan, dtype=float)
    hist_p90 = np.full(count, np.nan, dtype=float)
    hist_punctual = np.full(count, np.nan, dtype=float)
    hist_cancelled = np.full(count, np.nan, dtype=float)

    result = {
        **rows,
        "hist_arrival_median": hist_median,
        "hist_arrival_p90": hist_p90,
        "hist_arrival_punctual": hist_punctual,
        "hist_cancelled": hist_cancelled,
    }
    if count == 0:
        return result

    excluded_set = excluded or set()
    usable_files = [path for path in files if path.stem not in excluded_set and path.stem[5:7] != "12"]
    available_months = sorted({path.stem[:7] for path in usable_files})
    target_months = sorted({str(month) for month in rows["service_month"]})

    window_by_target: dict[str, tuple[str, ...]] = {
        month: tuple(prior_source_months(month, available_months))
        for month in target_months
    }
    needed_source_months = sorted(
        {src for sources in window_by_target.values() for src in sources}
    )
    if not needed_source_months:
        return result

    target_evas = sorted({str(eva) for eva in rows["eva"] if eva})
    if not target_evas:
        return result

    with tempfile.TemporaryDirectory(prefix="live-arrival-priors-") as tmpdir:
        tmp_path = Path(tmpdir)
        connection = open_duckdb_connection(
            tmp_path / "priors.duckdb", temp_directory=tmp_path / "spill"
        )
        try:
            connection.execute("CREATE TEMP TABLE target_evas (eva VARCHAR)")
            connection.executemany(
                "INSERT INTO target_evas VALUES (?)", [(eva,) for eva in target_evas]
            )
            connection.execute(
                """CREATE TABLE prior_stops (
                    service_month VARCHAR,
                    eva VARCHAR,
                    category VARCHAR,
                    train_number VARCHAR,
                    ar_delay SMALLINT,
                    is_canceled BOOLEAN,
                    has_arrival BOOLEAN
                )"""
            )
            files_by_month: dict[str, list[Path]] = defaultdict(list)
            for path in usable_files:
                month = path.stem[:7]
                if month in needed_source_months:
                    files_by_month[month].append(path)
            for month in needed_source_months:
                for batch in batch_files_by_date(files_by_month[month], batch_days):
                    connection.execute(
                        PRIOR_INSERT_SQL,
                        [[str(p) for p in batch], MIN_DELAY_SECONDS, MAX_DELAY_SECONDS],
                    )
                connection.execute("CHECKPOINT")

            windows = sorted({sources for sources in window_by_target.values() if sources})
            window_tables = aggregate_prior_windows(connection, windows, min_observations)
        finally:
            connection.close()

    months_arr = rows["service_month"]
    evas_arr = rows["eva"]
    cats_arr = rows["category"]
    nums_arr = rows["train_number"]
    for idx in range(count):
        window = window_by_target.get(str(months_arr[idx]), ())
        if not window:
            continue
        prior = lookup_prior(
            window_tables[window],
            str(evas_arr[idx]),
            str(cats_arr[idx]),
            str(nums_arr[idx]),
        )
        if prior is not None:
            hist_median[idx], hist_p90[idx], hist_punctual[idx], hist_cancelled[idx] = prior

    return result


def query_examples(
    files: list[Path],
    excluded: set[str] | None = None,
    *,
    min_prior_observations: int = MIN_PRIOR_OBSERVATIONS,
    batch_days: int = EXTRACTION_BATCH_DAYS,
    prior_batch_days: int = PRIOR_BATCH_DAYS,
) -> dict[str, np.ndarray]:
    """Extract deterministic, trip-sampled forecast states with momentum & priors."""
    query = examples_query()
    batches: list[dict[str, np.ndarray]] = []
    for batch in batch_files_by_date(files, batch_days):
        paths = [str(path) for path in batch]
        connection = open_duckdb_connection()
        try:
            raw = connection.execute(
                query, [paths, MIN_DELAY_SECONDS, MAX_DELAY_SECONDS]
            ).fetchnumpy()
        finally:
            connection.close()
        batches.append(normalize_batch(raw))
    rows = concat_batches(batches)
    batches.clear()
    if not rows:
        return {}
    gc.collect()
    return attach_historical_priors(
        rows,
        files,
        excluded,
        min_observations=min_prior_observations,
        batch_days=prior_batch_days,
    )


def probe_horizons(
    files: list[Path],
    horizons: tuple[int, ...] = PROBE_HORIZONS,
    excluded: set[str] | None = None,
    *,
    batch_days: int = PROBE_BATCH_DAYS,
) -> dict[str, object]:
    """Measure sample counts and non-zero forecast shares for candidate longer horizons."""
    query = probe_query(horizons)
    excluded_set = excluded or set()
    usable_files = [path for path in files if path.stem not in excluded_set]
    totals: dict[int, int] = {horizon: 0 for horizon in horizons}
    nonzeros: dict[int, int] = {horizon: 0 for horizon in horizons}
    splits: dict[int, dict[str, int]] = {
        horizon: {"train": 0, "calibration": 0, "validation": 0, "final": 0}
        for horizon in horizons
    }
    for batch in batch_files_by_date(usable_files, batch_days):
        paths = [str(path) for path in batch]
        connection = open_duckdb_connection()
        try:
            raw = connection.execute(
                query, [paths, MIN_DELAY_SECONDS, MAX_DELAY_SECONDS]
            ).fetchnumpy()
        finally:
            connection.close()
        if len(raw["horizon"]) == 0:
            continue
        days = to_string_array(raw["service_date"])
        months = to_string_array(raw["service_month"])
        batch_horizons = np.asarray(raw["horizon"], dtype=int)
        batch_nonzero = np.asarray(raw["nonzero_forecast"], dtype=int)
        valid = ~np.isin(days, list(excluded_set)) if excluded_set else np.ones(len(days), dtype=bool)
        for horizon in horizons:
            mask = valid & (batch_horizons == horizon)
            count = int(mask.sum())
            if not count:
                continue
            totals[horizon] += count
            nonzeros[horizon] += int(batch_nonzero[mask].sum())
            split_counts = splits[horizon]
            split_counts["train"] += int((mask & (months <= "2025-05")).sum())
            split_counts["calibration"] += int((mask & (months == "2025-06")).sum())
            split_counts["validation"] += int(
                (mask & (months >= "2025-07") & (months <= "2025-08")).sum()
            )
            split_counts["final"] += int(
                (mask & (months >= "2025-09") & (months <= "2025-11")).sum()
            )

    report: dict[str, object] = {}
    for horizon in horizons:
        total = totals[horizon]
        nonzero = nonzeros[horizon]
        split_counts = splits[horizon]
        report[str(horizon)] = {
            "total": total,
            "nonzeroForecast": nonzero,
            "nonzeroShare": float(nonzero / total) if total else 0.0,
            "splits": split_counts,
            "meetsSegmentFloor": (
                split_counts["validation"] >= MIN_SEGMENT_ROWS
                and split_counts["final"] >= MIN_SEGMENT_ROWS
            ),
        }
    return {"horizons": report, "minSegmentRows": MIN_SEGMENT_ROWS}


def excluded_days(manifest_path: Path) -> set[str]:
    """Read importer completeness decisions; missing manifest fails closed."""
    if not manifest_path.exists():
        raise ValueError(f"import manifest does not exist: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf8"))
    result = set()
    for year in manifest["years"]:
        result.update(year["missingDays"])
        result.update(year["excludedDays"])
    return result


def matrix(
    rows: dict[str, np.ndarray],
    features: tuple[str, ...] | list[str] = FEATURES,
) -> np.ndarray:
    """Runtime feature order shared with the TypeScript evaluator."""
    columns = []
    for feature in features:
        column = FEATURE_COLUMNS.get(feature)
        if column is None:
            raise ValueError(f"unknown live-arrival feature: {feature}")
        columns.append(to_float_array(rows[column]))
    return np.column_stack(columns)


def deterministic_sample(indexes: np.ndarray, maximum: int) -> np.ndarray:
    """Bound fits without changing the selected rows between runs."""
    if len(indexes) <= maximum:
        return indexes
    generator = np.random.default_rng(17)
    return np.sort(generator.choice(indexes, maximum, replace=False))


def split_indexes(
    rows: dict[str, np.ndarray], excluded: set[str]
) -> dict[str, np.ndarray]:
    """Freeze training, calibration, selection and final time slices."""
    days = np.array([str(value) for value in rows["service_date"]])
    months = np.array([str(value) for value in rows["service_month"]])
    valid = ~np.isin(days, list(excluded))
    return {
        "train": deterministic_sample(
            np.flatnonzero(valid & (months <= "2025-05")), TRAIN_MAX
        ),
        "train2025": deterministic_sample(
            np.flatnonzero(valid & (months >= "2025-01") & (months <= "2025-05")),
            TRAIN_MAX,
        ),
        "calibration": deterministic_sample(
            np.flatnonzero(valid & (months == "2025-06")), CALIBRATION_MAX
        ),
        "validation": deterministic_sample(
            np.flatnonzero(valid & (months >= "2025-07") & (months <= "2025-08")),
            VALIDATION_MAX,
        ),
        "final": deterministic_sample(
            np.flatnonzero(valid & (months >= "2025-09") & (months <= "2025-11")),
            FINAL_MAX,
        ),
    }


def fit_pair(
    values: np.ndarray, labels: np.ndarray, max_iter: int, max_leaf_nodes: int
) -> tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor]:
    """Fit median and p90 models with the existing compact tree family."""
    models = []
    for quantile in (0.5, 0.9):
        model = HistGradientBoostingRegressor(
            loss="quantile",
            quantile=quantile,
            max_iter=max_iter,
            max_leaf_nodes=max_leaf_nodes,
            learning_rate=0.1,
            l2_regularization=1,
            random_state=17,
        )
        model.fit(values, labels)
        models.append(model)
    return models[0], models[1]


def conformal_offset(
    model: HistGradientBoostingRegressor,
    values: np.ndarray,
    labels: np.ndarray,
) -> float:
    """One-sided finite-sample p90 correction learned only on June."""
    predictions = model.predict(values)
    return float(ARRIVAL.conformal_offset(labels, predictions, coverage=0.9))


def calibrated_db_offset(
    forecast: np.ndarray, labels: np.ndarray, quantile: float
) -> float:
    """Fair constant correction baseline learned on the calibration month."""
    return float(np.quantile(labels - forecast, quantile, method="higher"))


def metrics(
    labels: np.ndarray, p50: np.ndarray, p90: np.ndarray
) -> dict[str, float]:
    """Proper quantile scores and the arrival metrics a traveller feels."""
    return {
        "p50Mae": float(np.mean(np.abs(labels - p50))),
        "p50Pinball": float(np.mean(np.maximum(0.5 * (labels - p50), -0.5 * (labels - p50)))),
        "p90Pinball": float(np.mean(np.maximum(0.9 * (labels - p90), -0.1 * (labels - p90)))),
        "p90Coverage": float(np.mean(labels <= p90)),
        "meanError": float(np.mean(p50 - labels)),
    }


def predictions(
    models: tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor],
    values: np.ndarray,
    offset: float,
) -> tuple[np.ndarray, np.ndarray]:
    """Apply the same p90 ordering contract as the app runtime."""
    p50 = models[0].predict(values)
    p90 = models[1].predict(values) + offset
    return p50, np.maximum(p50, p90)


def segment_report(
    rows: dict[str, np.ndarray], indexes: np.ndarray, labels: np.ndarray,
    candidate: tuple[np.ndarray, np.ndarray], baseline: tuple[np.ndarray, np.ndarray]
) -> list[dict[str, object]]:
    """Catch gains bought by sacrificing one useful horizon or train class."""
    report = []
    definitions = []
    horizons = rows["horizon"][indexes].astype(int)
    regional = rows["regional"][indexes].astype(int)
    for horizon in HORIZONS:
        definitions.append((f"horizon-{horizon}", horizons == horizon))
    definitions.extend((("regional", regional == 1), ("long-distance", regional == 0)))
    for name, mask in definitions:
        count = int(mask.sum())
        if count < MIN_SEGMENT_ROWS:
            continue
        candidate_mae = float(np.mean(np.abs(labels[mask] - candidate[0][mask])))
        baseline_mae = float(np.mean(np.abs(labels[mask] - baseline[0][mask])))
        regression = candidate_mae / baseline_mae - 1 if baseline_mae else 0.0
        report.append(
            {
                "segment": name,
                "n": count,
                "candidateMae": candidate_mae,
                "baselineMae": baseline_mae,
                "relativeChange": regression,
            }
        )
    return report


def evaluate_deployed_model(
    deployed: dict[str, object],
    rows: dict[str, np.ndarray],
    indexes: np.ndarray,
    labels: np.ndarray,
) -> dict[str, float]:
    """Evaluate a previously promoted artifact on the exact same holdout rows."""
    deployed_values = matrix(rows, deployed["merkmale"])[indexes]
    p50 = ARRIVAL.predict_serialized_regressor(deployed["p50"], deployed_values)
    p90 = np.maximum(
        p50,
        ARRIVAL.predict_serialized_regressor(deployed["p90"], deployed_values)
        + float(deployed["p90OffsetMinutes"]),
    )
    return metrics(labels, p50, p90)


def gate_report(
    candidate: dict[str, float],
    baseline: dict[str, float],
    segments: list[dict[str, object]],
    artifact_bytes: int,
    deployed: dict[str, float] | None = None,
) -> dict[str, object]:
    """Promotion gates fixed before the September-November readout."""
    gates = [
        {
            "name": "p50-mae",
            "passed": candidate["p50Mae"] <= baseline["p50Mae"] * (1 - MIN_RELATIVE_MAE_GAIN),
            "detail": f"{candidate['p50Mae']:.4f} vs {baseline['p50Mae']:.4f}",
        },
        {
            "name": "p90-coverage",
            "passed": 0.89 <= candidate["p90Coverage"] <= 0.91,
            "detail": f"{100 * candidate['p90Coverage']:.2f}%",
        },
        {
            "name": "segments",
            "passed": all(float(segment["relativeChange"]) <= MAX_SEGMENT_REGRESSION for segment in segments),
            "detail": f"worst {100 * max((float(segment['relativeChange']) for segment in segments), default=0):.2f}%",
        },
        {
            "name": "artifact-size",
            "passed": artifact_bytes <= MAX_ARTIFACT_BYTES,
            "detail": f"{artifact_bytes} <= {MAX_ARTIFACT_BYTES} bytes",
        },
    ]
    if deployed is not None:
        gates.append(
            {
                "name": "deployed-v1",
                "passed": (
                    candidate["p50Mae"] <= deployed["p50Mae"] + 1e-12
                    and candidate["p90Pinball"] <= deployed["p90Pinball"] + 1e-12
                ),
                "detail": (
                    f"p50Mae {candidate['p50Mae']:.4f} <= {deployed['p50Mae']:.4f}, "
                    f"p90Pinball {candidate['p90Pinball']:.4f} <= {deployed['p90Pinball']:.4f}"
                ),
            }
        )
    return {"eligible": all(bool(gate["passed"]) for gate in gates), "gates": gates}


def schema_version_for(features: tuple[str, ...] | list[str]) -> int:
    """Use v1 schema when only core 7 features are active; v2 otherwise."""
    return 1 if tuple(features) == CORE_FEATURES else 2


def serialized_model(
    models: tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor],
    offset: float,
    features: tuple[str, ...] | list[str] = CORE_FEATURES,
) -> dict[str, object]:
    """Small runtime payload understood by score.ts."""
    version = schema_version_for(features)
    include_missing = version >= 2
    return {
        "schemaVersion": version,
        "target": "arrival-delay-minutes-from-live-db-forecast",
        "merkmale": list(features),
        "horizons": list(HORIZONS),
        "p50": ARRIVAL.serialize_regressor(models[0], include_missing=include_missing),
        "p90": ARRIVAL.serialize_regressor(models[1], include_missing=include_missing),
        "p90OffsetMinutes": round(offset, 6),
        "runtimeContract": {
            "p90AtLeastP50": True,
            "dbForecastRemainsPrimary": True,
        },
    }


def evaluate_candidate(
    rows: dict[str, np.ndarray],
    indexes: dict[str, np.ndarray],
    parameters: tuple[int, int],
    train_key: str,
    feature_arm: str = "v1-core",
) -> tuple[dict[str, object], tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor], float]:
    """Fit one candidate arm + capacity and evaluate it on July-August."""
    arm_features = FEATURE_ARMS[feature_arm]
    values = matrix(rows, arm_features)
    labels = rows["actual_delay"].astype(float)
    models = fit_pair(
        values[indexes[train_key]], labels[indexes[train_key]], *parameters
    )
    calibration = indexes["calibration"]
    offset = conformal_offset(models[1], values[calibration], labels[calibration])
    validation = indexes["validation"]
    candidate_predictions = predictions(models, values[validation], offset)
    raw = values[validation, 0]
    calibration_forecast = values[calibration, 0]
    median_offset = calibrated_db_offset(calibration_forecast, labels[calibration], 0.5)
    p90_offset = calibrated_db_offset(calibration_forecast, labels[calibration], 0.9)
    baseline_predictions = (raw + median_offset, raw + p90_offset)
    candidate_metrics = metrics(labels[validation], *candidate_predictions)
    baseline_metrics = metrics(labels[validation], *baseline_predictions)
    segments = segment_report(
        rows, validation, labels[validation], candidate_predictions, baseline_predictions
    )
    model = serialized_model(models, offset, arm_features)
    gates = gate_report(
        candidate_metrics, baseline_metrics, segments,
        len(FIT.canonical_json(model)),
    )
    return (
        {
            "featureArm": feature_arm,
            "features": list(arm_features),
            "configuration": f"{feature_arm}:hist-gradient-{parameters[0]}x{parameters[1]}",
            "parameters": [parameters[0], parameters[1]],
            "trainingPopulation": train_key,
            "metrics": candidate_metrics,
            "baseline": baseline_metrics,
            "segments": segments,
            "gates": gates,
            "p90OffsetMinutes": offset,
        },
        models,
        offset,
    )


def require_nonempty_splits(indexes: dict[str, np.ndarray]) -> None:
    for name, values in indexes.items():
        if len(values) == 0:
            sys.exit(f"no rows in {name} split")


ModelPair = tuple[HistGradientBoostingRegressor, HistGradientBoostingRegressor]


def candidate_sort_key(candidate: dict[str, object]) -> tuple[bool, float, float]:
    return (
        not bool(candidate["gates"]["eligible"]),
        float(candidate["metrics"]["p50Mae"]),
        float(candidate["metrics"]["p90Pinball"]),
    )


def selected_parameters(selected: dict[str, object]) -> tuple[int, int]:
    if "parameters" in selected:
        first, second = selected["parameters"]
        return int(first), int(second)
    first, second = str(selected["configuration"]).split("-")[-1].split("x")
    return int(first), int(second)


def compare_2025_only_ablation(
    rows: dict[str, np.ndarray],
    indexes: dict[str, np.ndarray],
    selected: dict,
    models: ModelPair,
    offset: float,
) -> tuple[dict, bool, dict, ModelPair, float]:
    """Refit the selected configuration on 2025 only and keep the better median."""
    feature_arm = str(selected.get("featureArm", "v1-core"))
    ablation, ablation_models, ablation_offset = evaluate_candidate(
        rows,
        indexes,
        selected_parameters(selected),
        "train2025",
        feature_arm=feature_arm,
    )
    use_full_training = float(selected["metrics"]["p50Mae"]) <= float(
        ablation["metrics"]["p50Mae"]
    )
    if use_full_training:
        return ablation, True, selected, models, offset
    return ablation, False, ablation, ablation_models, ablation_offset


def active_feature_arms(rows: dict[str, np.ndarray]) -> list[str]:
    """Return arms whose feature columns are present in `rows`."""
    arms = []
    for arm_name, arm_features in FEATURE_ARMS.items():
        if all(FEATURE_COLUMNS[feature] in rows for feature in arm_features):
            arms.append(arm_name)
    return arms or ["v1-core"]


def main() -> None:
    FIT.require_guarded_run()
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "--source-root", type=Path,
        default=ROOT / "ml" / "data" / "bahn-vorhersage"
    )
    parser.add_argument(
        "--import-manifest", type=Path,
        default=ROOT / "ml" / "runs" / "bahn-vorhersage-import.json"
    )
    parser.add_argument(
        "--candidate-output", type=Path,
        default=ROOT / "ml" / "runs" / "live-arrival-candidate.json"
    )
    parser.add_argument(
        "--production-output", type=Path,
        default=ROOT / "app" / "src" / "data" / "live-arrival-model.json"
    )
    parser.add_argument("--promote", action="store_true")
    parser.add_argument("--dry-run", action="store_true")
    parser.add_argument(
        "--probe-horizons",
        action="store_true",
        help="Check sample counts and non-zero forecast shares for 480/720/1080m and exit.",
    )
    args = parser.parse_args()
    if args.promote and args.dry_run:
        parser.error("--promote and --dry-run are mutually exclusive")
    if args.probe_horizons and args.promote:
        parser.error("--probe-horizons and --promote are mutually exclusive")

    started = time.monotonic()
    files = discover_files(args.source_root)
    excluded = excluded_days(args.import_manifest)
    if args.probe_horizons:
        report = probe_horizons(files, PROBE_HORIZONS, excluded)
        print(json.dumps(report, indent=2), flush=True)
        print(f"elapsedSeconds={time.monotonic() - started:.1f}", flush=True)
        return

    rows = query_examples(files, excluded)
    indexes = split_indexes(rows, excluded)
    require_nonempty_splits(indexes)
    print(
        "examples " + " ".join(f"{name}={len(values):,}" for name, values in indexes.items()),
        flush=True,
    )

    arms = active_feature_arms(rows)
    candidates = []
    fitted = []
    for feature_arm in arms:
        for parameters in MODEL_CONFIGS:
            result, models, offset = evaluate_candidate(
                rows, indexes, parameters, "train", feature_arm=feature_arm
            )
            candidates.append(result)
            fitted.append((models, offset))
            print(json.dumps(result, indent=2), flush=True)

    selected_index = min(
        range(len(candidates)),
        key=lambda index: candidate_sort_key(candidates[index]),
    )
    selected = candidates[selected_index]
    models, offset = fitted[selected_index]

    available_years = sorted({int(path.stem[:4]) for path in files})
    if 2024 in available_years:
        ablation, use_full_training, selected, models, offset = compare_2025_only_ablation(
            rows, indexes, selected, models, offset
        )
    else:
        ablation = {
            "status": "not-run",
            "reason": "no retained 2024 forecast-history source",
        }
        use_full_training = False

    selected_arm = str(selected.get("featureArm", "v1-core"))
    selected_features = FEATURE_ARMS[selected_arm]
    values = matrix(rows, selected_features)
    labels = rows["actual_delay"].astype(float)
    final = indexes["final"]
    final_candidate_predictions = predictions(models, values[final], offset)
    calibration = indexes["calibration"]
    median_offset = calibrated_db_offset(values[calibration, 0], labels[calibration], 0.5)
    baseline_p90_offset = calibrated_db_offset(values[calibration, 0], labels[calibration], 0.9)
    final_baseline_predictions = (
        values[final, 0] + median_offset,
        values[final, 0] + baseline_p90_offset,
    )
    final_metrics = metrics(labels[final], *final_candidate_predictions)
    final_baseline = metrics(labels[final], *final_baseline_predictions)
    final_segments = segment_report(
        rows, final, labels[final], final_candidate_predictions, final_baseline_predictions
    )
    model = serialized_model(models, offset, selected_features)
    sample = values[final[:1000]]
    np.testing.assert_allclose(
        ARRIVAL.predict_serialized_regressor(model["p50"], sample),
        models[0].predict(sample),
        rtol=0,
        atol=1e-12,
    )
    np.testing.assert_allclose(
        ARRIVAL.predict_serialized_regressor(model["p90"], sample),
        models[1].predict(sample),
        rtol=0,
        atol=1e-12,
    )
    deployed_metrics: dict[str, float] | None = None
    if args.production_output.exists():
        deployed_artifact = json.loads(args.production_output.read_text(encoding="utf8"))
        deployed_metrics = evaluate_deployed_model(
            deployed_artifact, rows, final, labels[final]
        )
    model_bytes = FIT.canonical_json(model)
    final_gates = gate_report(
        final_metrics,
        final_baseline,
        final_segments,
        len(model_bytes),
        deployed=deployed_metrics,
    )

    ablation_summary = {}
    for arm_name in arms:
        arm_candidates = [c for c in candidates if c.get("featureArm") == arm_name]
        if arm_candidates:
            best_arm = min(arm_candidates, key=candidate_sort_key)
            ablation_summary[arm_name] = {
                "configuration": best_arm["configuration"],
                "eligible": best_arm["gates"]["eligible"],
                "p50Mae": best_arm["metrics"]["p50Mae"],
                "p90Pinball": best_arm["metrics"]["p90Pinball"],
                "p90Coverage": best_arm["metrics"]["p90Coverage"],
            }

    import_manifest = json.loads(args.import_manifest.read_text(encoding="utf8"))
    source_years = available_years if use_full_training else [2025]
    used_sources = [
        source
        for source in import_manifest["sources"]
        if int(str(source["month"])[:4]) in source_years
        and str(source["month"])[5:7] != "12"
    ]
    used_manifest = {
        "schemaVersion": import_manifest["schemaVersion"],
        "sourceYears": source_years,
        "sources": used_sources,
    }
    source_manifest_bytes = FIT.canonical_json(used_manifest)
    manifest_hash = hashlib.sha256(source_manifest_bytes).hexdigest()
    used_files = [
        path for path in files if int(path.stem[:4]) in source_years
    ]
    payload = {
        **model,
        "evaluation": {
            "protocol": {
                "training": "2024-01..11 plus 2025-01..05" if use_full_training else "2025-01..05",
                "calibration": ["2025-06"],
                "selection": ["2025-07", "2025-08"],
                "final": ["2025-09", "2025-10", "2025-11"],
                "finalUsedForSelection": False,
                "priorWindows": {
                    "train": "leave-one-month-out within 2025-01..05",
                    "calibration": ["2025-01", "2025-02", "2025-03", "2025-04", "2025-05"],
                    "validation": [
                        "2025-01", "2025-02", "2025-03", "2025-04", "2025-05", "2025-06",
                    ],
                    "final": [
                        "2025-01", "2025-02", "2025-03", "2025-04",
                        "2025-05", "2025-06", "2025-07", "2025-08",
                    ],
                    "minObservations": MIN_PRIOR_OBSERVATIONS,
                    "layers": ["train", "category", "regional-with-long-distance-guard"],
                },
                "scopeCorrectionAfterFirstFinalReadout": {
                    "removedHorizons": [-60, -30, 0],
                    "reason": "DB prognosis was more accurate at and after planned arrival",
                    "modelFamilyChanged": False,
                },
                "rows": {name: len(values) for name, values in indexes.items()},
            },
            "candidates": candidates,
            "ablationSummary": ablation_summary,
            "ablation2025Only": ablation,
            "selected": selected["configuration"],
            "selectedArm": selected_arm,
            "final": {
                "metrics": final_metrics,
                "baseline": final_baseline,
                "deployed": deployed_metrics,
                "segments": final_segments,
                "gates": final_gates,
            },
        },
        "manifest": {
            "source": "bahn-vorhersage/parsed-train-delays",
            "sourceYears": source_years,
            "sourceFiles": len(used_files),
            "importManifestSha256": manifest_hash,
            "trainingCodeSha256": hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
            "resourcePolicy": FIT.resource_manifest(),
            "dependencyLockSha256": hashlib.sha256(
                (ROOT / "scripts" / "score-model-requirements.lock").read_bytes()
            ).hexdigest(),
            "modelSha256": hashlib.sha256(model_bytes).hexdigest(),
            "modelBytes": len(model_bytes),
        },
    }
    print(json.dumps(payload["evaluation"]["final"], indent=2), flush=True)
    print(f"elapsedSeconds={time.monotonic() - started:.1f}", flush=True)
    if not args.dry_run:
        args.candidate_output.parent.mkdir(parents=True, exist_ok=True)
        args.candidate_output.write_bytes(FIT.canonical_json(payload) + b"\n")
        args.candidate_output.with_name("live-arrival-source-manifest.json").write_bytes(
            source_manifest_bytes + b"\n"
        )
    if args.promote:
        if not bool(final_gates["eligible"]):
            sys.exit("live arrival candidate failed promotion gates")
        args.production_output.write_bytes(FIT.canonical_json(payload) + b"\n")
        print(f"promoted {args.production_output}", flush=True)
    gc.collect()


if __name__ == "__main__":
    main()
