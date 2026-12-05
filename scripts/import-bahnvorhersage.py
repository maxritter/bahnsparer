"""Build the local combined training cache from parsed forecast-history data.

The Bahn-Vorhersage/Mobilithek archive stores one Parquet per service day and
one row per forecast state of an arrival or departure event.  The historical
Bahnsparer fit needs one final stop row instead.  This importer keeps only
defensible labels, records source gaps and fingerprints both source bytes and
the transformed rows before the expensive model fit starts.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import statistics
import sys
from collections import defaultdict
from dataclasses import asdict, dataclass
from datetime import date, timedelta
from pathlib import Path

try:
    from ml_resources import configure_duckdb, require_guarded_run
except ModuleNotFoundError:
    from scripts.ml_resources import configure_duckdb, require_guarded_run

import duckdb

CACHE_SCHEMA_VERSION = 4
MIN_DELAY_SECONDS = -30 * 60
MAX_DELAY_SECONDS = 12 * 60 * 60
MIN_DAILY_COVERAGE = 0.70
EXPECTED_COLUMNS = frozenset(
    {
        "trip_id",
        "stop_sequence",
        "time_schedule",
        "update_timestamp",
        "time_real",
        "is_cancelled",
        "is_final",
        "is_arrival",
        "stop_id",
        "category",
        "number",
        "is_regional",
        "delay",
    }
)


@dataclass(frozen=True)
class DailyQuality:
    """Observed source volume and the frozen completeness decision for one day."""

    service_date: str
    rows: int
    final_rows: int
    clean_arrivals: int
    expected_clean_arrivals: float
    complete: bool


@dataclass(frozen=True)
class SourceIdentity:
    """Immutable identity of one local source month."""

    month: str
    source: str
    sha256: str
    bytes: int
    source_rows: int
    transformed_rows: int
    transformed_hash: str


def sha256_file(path: Path) -> str:
    """Hash one source file without loading it into memory."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def expected_days(year: int) -> list[str]:
    """Every ISO date in a calendar year."""
    current = date(year, 1, 1)
    result = []
    while current.year == year:
        result.append(current.isoformat())
        current += timedelta(days=1)
    return result


def discover_files(source_root: Path, years: list[int]) -> dict[int, list[Path]]:
    """Find named daily Parquets and reject duplicate or malformed dates."""
    discovered: dict[int, list[Path]] = {}
    for year in years:
        directory = source_root / str(year)
        files = sorted(directory.glob(f"{year}-??-??.parquet"))
        if not files:
            raise ValueError(f"no daily Parquets found in {directory}")
        stems = [path.stem for path in files]
        if len(stems) != len(set(stems)):
            raise ValueError(f"duplicate service dates in {directory}")
        for stem in stems:
            parsed = date.fromisoformat(stem)
            if parsed.year != year:
                raise ValueError(f"{stem} is outside source year {year}")
        discovered[year] = files
    return discovered


def validate_schema(connection: duckdb.DuckDBPyConnection, path: Path) -> None:
    """Require the event fields the canonical import depends on."""
    columns = {
        row[0]
        for row in connection.execute(
            "DESCRIBE SELECT * FROM read_parquet(?)", [str(path)]
        ).fetchall()
    }
    missing = EXPECTED_COLUMNS - columns
    if missing:
        raise ValueError(f"{path.name} is missing columns: {sorted(missing)}")


def daily_quality(
    connection: duckdb.DuckDBPyConnection, files: list[Path]
) -> list[DailyQuality]:
    """Measure days and freeze a same-weekday completeness floor."""
    paths = [str(path) for path in files]
    rows = connection.execute(
        f"""
        SELECT regexp_extract(filename, '[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}')
                   AS service_date,
               count(*) AS row_count,
               count(*) FILTER (WHERE is_final) AS final_rows,
               count(*) FILTER (
                   WHERE is_final AND is_arrival AND NOT is_cancelled
                     AND update_timestamp >= time_schedule
                     AND delay BETWEEN {MIN_DELAY_SECONDS} AND {MAX_DELAY_SECONDS}
               ) AS clean_arrivals
        FROM read_parquet(?, filename=true, union_by_name=true)
        GROUP BY filename
        ORDER BY service_date
        """,
        [paths],
    ).fetchall()
    by_weekday: dict[int, list[int]] = defaultdict(list)
    for service_date, _count, _finals, arrivals in rows:
        by_weekday[date.fromisoformat(service_date).weekday()].append(int(arrivals))
    medians = {
        weekday: statistics.median(values) for weekday, values in by_weekday.items()
    }
    return [
        DailyQuality(
            service_date=service_date,
            rows=int(row_count),
            final_rows=int(final_rows),
            clean_arrivals=int(arrivals),
            expected_clean_arrivals=float(
                medians[date.fromisoformat(service_date).weekday()]
            ),
            complete=arrivals
            >= MIN_DAILY_COVERAGE
            * medians[date.fromisoformat(service_date).weekday()],
        )
        for service_date, row_count, final_rows, arrivals in rows
    ]


def create_schema(connection: duckdb.DuckDBPyConnection) -> None:
    """Create the cache contract consumed by the existing model fitters."""
    connection.execute(
        """CREATE TABLE stops (
            eva VARCHAR, train_type VARCHAR, train_number VARCHAR,
            ar_delay INT, dp_delay INT, is_canceled BOOLEAN,
            ride VARCHAR, seq INT, ap TIMESTAMP, dp TIMESTAMP,
            ac TIMESTAMP, dc TIMESTAMP, month VARCHAR)"""
    )
    connection.execute(
        """CREATE TABLE cache_meta(
            schema_version INTEGER, source_profile VARCHAR)"""
    )
    connection.execute(
        "INSERT INTO cache_meta VALUES (?, 'bahn-vorhersage-plus-huggingface')",
        [CACHE_SCHEMA_VERSION],
    )
    connection.execute(
        """CREATE TABLE cache_sources(
            month VARCHAR, revision VARCHAR, sha256 VARCHAR, size BIGINT,
            download_sha256 VARCHAR, row_count BIGINT, row_hash VARCHAR)"""
    )
    connection.execute(
        """CREATE TABLE source_days(
            service_date DATE, rows BIGINT, final_rows BIGINT,
            clean_arrivals BIGINT, expected_clean_arrivals DOUBLE,
            complete BOOLEAN)"""
    )
    connection.execute("CREATE TABLE missing_source_days(service_date DATE)")


def copy_huggingface_holdout(
    connection: duckdb.DuckDBPyConnection,
    huggingface_cache: Path,
    huggingface_source_root: Path | None = None,
) -> None:
    """Keep 2026 as the independent current-source holdout and training window."""
    if huggingface_cache.exists():
        escaped = str(huggingface_cache).replace("'", "''")
        connection.execute(f"ATTACH '{escaped}' AS hf (READ_ONLY)")
        connection.execute("INSERT INTO stops SELECT * FROM hf.stops WHERE month >= '2026-01'")
        connection.execute(
            """INSERT INTO cache_sources
               SELECT * FROM hf.cache_sources WHERE month >= '2026-01'"""
        )
        connection.execute("DETACH hf")
        return
    if huggingface_source_root is None:
        raise ValueError(f"Hugging Face cache does not exist: {huggingface_cache}")
    files = sorted(huggingface_source_root.glob("data-2026-??.parquet"))
    if not files:
        raise ValueError(
            f"no local Hugging Face 2026 Parquets found in {huggingface_source_root}"
        )
    for path in files:
        month = path.stem.removeprefix("data-")
        connection.execute(
            f"""INSERT INTO stops SELECT
                eva, train_type, train_number,
                date_diff('minute', arrival_planned_time, arrival_change_time),
                date_diff('minute', departure_planned_time, departure_change_time),
                arrival_is_canceled OR departure_is_canceled,
                regexp_replace(id, '-[0-9]+$', ''), train_line_station_num,
                arrival_planned_time, departure_planned_time,
                arrival_change_time, departure_change_time, '{month}'
                FROM read_parquet(?)""",
            [str(path)],
        )
        source_hash = sha256_file(path)
        transformed_rows, transformed_hash = transformed_identity(connection, month)
        connection.execute(
            "INSERT INTO cache_sources VALUES (?, ?, ?, ?, ?, ?, ?)",
            [
                month,
                "local-piebro/deutsche-bahn-data",
                source_hash,
                path.stat().st_size,
                source_hash,
                transformed_rows,
                transformed_hash,
            ],
        )


def insert_quality(
    connection: duckdb.DuckDBPyConnection,
    quality: list[DailyQuality],
    missing: list[str],
) -> None:
    """Persist completeness evidence before labels are materialized."""
    connection.executemany(
        "INSERT INTO source_days VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                item.service_date,
                item.rows,
                item.final_rows,
                item.clean_arrivals,
                item.expected_clean_arrivals,
                item.complete,
            )
            for item in quality
        ],
    )
    if missing:
        connection.executemany(
            "INSERT INTO missing_source_days VALUES (?)", [(day,) for day in missing]
        )


def import_stops(
    connection: duckdb.DuckDBPyConnection, files: list[Path]
) -> None:
    """Collapse forecast histories to one quality-filtered canonical stop row."""
    paths = [str(path) for path in files]
    connection.execute(
        f"""
        INSERT INTO stops
        WITH final_events AS (
            SELECT
                regexp_extract(filename, '[0-9]{{4}}-[0-9]{{2}}-[0-9]{{2}}')
                    AS service_date,
                trip_id, stop_sequence,
                arg_max(stop_id, update_timestamp) AS stop_id,
                arg_max(category, update_timestamp) AS category,
                arg_max(number, update_timestamp) AS number,
                arg_max(time_schedule, update_timestamp)
                    FILTER (WHERE is_arrival) AS ap_tz,
                arg_max(time_real, update_timestamp)
                    FILTER (WHERE is_arrival) AS ac_tz,
                arg_max(delay, update_timestamp)
                    FILTER (WHERE is_arrival) AS ar_delay_seconds,
                max(update_timestamp) FILTER (WHERE is_arrival) AS ar_updated,
                bool_or(is_cancelled) FILTER (WHERE is_arrival) AS ar_cancelled,
                arg_max(time_schedule, update_timestamp)
                    FILTER (WHERE NOT is_arrival) AS dp_tz,
                arg_max(time_real, update_timestamp)
                    FILTER (WHERE NOT is_arrival) AS dc_tz,
                arg_max(delay, update_timestamp)
                    FILTER (WHERE NOT is_arrival) AS dp_delay_seconds,
                max(update_timestamp) FILTER (WHERE NOT is_arrival) AS dp_updated,
                bool_or(is_cancelled) FILTER (WHERE NOT is_arrival) AS dp_cancelled
            FROM read_parquet(?, filename=true, union_by_name=true)
            WHERE is_final
            GROUP BY service_date, trip_id, stop_sequence
        ), canonical AS (
            SELECT final_events.*,
                coalesce(ar_cancelled, false) OR coalesce(dp_cancelled, false)
                    AS cancelled,
                coalesce(ar_cancelled, false)
                    OR (ap_tz IS NOT NULL AND ac_tz IS NOT NULL
                        AND ar_updated >= ap_tz
                        AND ar_delay_seconds BETWEEN {MIN_DELAY_SECONDS}
                                                 AND {MAX_DELAY_SECONDS})
                    AS valid_arrival,
                coalesce(dp_cancelled, false)
                    OR (dp_tz IS NOT NULL AND dc_tz IS NOT NULL
                        AND dp_updated >= dp_tz
                        AND dp_delay_seconds BETWEEN {MIN_DELAY_SECONDS}
                                                 AND {MAX_DELAY_SECONDS})
                    AS valid_departure
            FROM final_events
        )
        SELECT
            stop_id::VARCHAR AS eva,
            category AS train_type,
            number AS train_number,
            CASE WHEN valid_arrival THEN
                CASE WHEN coalesce(ar_cancelled, false) THEN 0
                     ELSE round(ar_delay_seconds / 60.0)::INT END
            END AS ar_delay,
            CASE WHEN valid_departure THEN
                CASE WHEN coalesce(dp_cancelled, false) THEN 0
                     ELSE round(dp_delay_seconds / 60.0)::INT END
            END AS dp_delay,
            cancelled AS is_canceled,
            trip_id::VARCHAR AS ride,
            stop_sequence::INT AS seq,
            CASE WHEN valid_arrival
                 THEN CAST(ap_tz AT TIME ZONE 'Europe/Berlin' AS TIMESTAMP) END AS ap,
            CASE WHEN valid_departure
                 THEN CAST(dp_tz AT TIME ZONE 'Europe/Berlin' AS TIMESTAMP) END AS dp,
            CASE WHEN valid_arrival THEN CAST(
                (CASE WHEN coalesce(ar_cancelled, false) THEN ap_tz ELSE ac_tz END)
                AT TIME ZONE 'Europe/Berlin' AS TIMESTAMP) END AS ac,
            CASE WHEN valid_departure THEN CAST(
                (CASE WHEN coalesce(dp_cancelled, false) THEN dp_tz ELSE dc_tz END)
                AT TIME ZONE 'Europe/Berlin' AS TIMESTAMP) END AS dc,
            substr(canonical.service_date, 1, 7) AS month
        FROM canonical
        JOIN source_days quality
          ON quality.service_date = CAST(canonical.service_date AS DATE)
         AND quality.complete
        WHERE category IS NOT NULL AND number IS NOT NULL
          AND (valid_arrival OR valid_departure)
        """,
        [paths],
    )


def transformed_identity(
    connection: duckdb.DuckDBPyConnection, month: str
) -> tuple[int, str]:
    """Order-independent identity of canonical rows for one month."""
    count, row_hash = connection.execute(
        """SELECT count(*), bit_xor(hash(
               eva, train_type, train_number, ar_delay, dp_delay, is_canceled,
               ride, seq, ap, dp, ac, dc, month))
           FROM stops WHERE month = ?""",
        [month],
    ).fetchone()
    return int(count), str(int(row_hash or 0))


def month_identity(
    connection: duckdb.DuckDBPyConnection, month: str, files: list[Path]
) -> SourceIdentity:
    """Combine daily source hashes into one pinned monthly identity."""
    selected = [path for path in files if path.stem.startswith(month)]
    digest = hashlib.sha256()
    total_bytes = 0
    source_rows = 0
    for path in selected:
        file_hash = sha256_file(path)
        digest.update(f"{path.name}:{file_hash}\n".encode())
        total_bytes += path.stat().st_size
        source_rows += int(
            connection.execute(
                "SELECT sum(num_rows) FROM parquet_file_metadata(?)", [str(path)]
            ).fetchone()[0]
        )
    transformed_rows, transformed_hash = transformed_identity(connection, month)
    return SourceIdentity(
        month=month,
        source="bahn-vorhersage/parsed-train-delays",
        sha256=digest.hexdigest(),
        bytes=total_bytes,
        source_rows=source_rows,
        transformed_rows=transformed_rows,
        transformed_hash=transformed_hash,
    )


def build_cache(
    source_root: Path,
    huggingface_cache: Path,
    output: Path,
    manifest_path: Path,
    years: list[int],
    *,
    force: bool = False,
    huggingface_source_root: Path | None = None,
) -> dict[str, object]:
    """Build and fingerprint a combined local model cache."""
    discovered = discover_files(source_root, years)
    if output.exists():
        if not force:
            raise ValueError(f"output already exists: {output}; pass --force to replace")
        output.unlink()
    output.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect(str(output))
    connection.execute("SET threads=8")
    configure_duckdb(connection)
    create_schema(connection)
    copy_huggingface_holdout(
        connection, huggingface_cache, huggingface_source_root
    )

    source_identities: list[SourceIdentity] = []
    year_reports = []
    for year, files in discovered.items():
        validate_schema(connection, files[0])
        quality = daily_quality(connection, files)
        present = {path.stem for path in files}
        missing = [day for day in expected_days(year) if day not in present]
        insert_quality(connection, quality, missing)
        import_stops(connection, files)
        months = sorted({path.stem[:7] for path in files})
        for month in months:
            identity = month_identity(connection, month, files)
            source_identities.append(identity)
            connection.execute(
                "INSERT INTO cache_sources VALUES (?, ?, ?, ?, ?, ?, ?)",
                [
                    identity.month,
                    f"local-{identity.source}",
                    identity.sha256,
                    identity.bytes,
                    identity.sha256,
                    identity.transformed_rows,
                    identity.transformed_hash,
                ],
            )
        year_reports.append(
            {
                "year": year,
                "files": len(files),
                "missingDays": missing,
                "excludedDays": [item.service_date for item in quality if not item.complete],
                "sourceRows": sum(item.rows for item in quality),
                "cleanArrivals": sum(item.clean_arrivals for item in quality if item.complete),
            }
        )
        connection.execute("CHECKPOINT")

    connection.execute("CREATE INDEX stops_month_ride ON stops(month, ride)")
    connection.execute("CREATE INDEX stops_month_eva ON stops(month, eva)")
    connection.execute("CHECKPOINT")
    total_rows = int(connection.execute("SELECT count(*) FROM stops").fetchone()[0])
    months = [
        row[0]
        for row in connection.execute("SELECT DISTINCT month FROM stops ORDER BY month").fetchall()
    ]
    connection.close()

    manifest = {
        "schemaVersion": CACHE_SCHEMA_VERSION,
        "sourceRoot": str(source_root),
        "huggingFaceCache": str(huggingface_cache),
        "cache": str(output),
        "months": months,
        "rows": total_rows,
        "years": year_reports,
        "sources": [asdict(identity) for identity in source_identities],
    }
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf8"
    )
    return manifest


def main() -> None:
    require_guarded_run()
    parser = argparse.ArgumentParser()
    root = Path(__file__).resolve().parent.parent
    parser.add_argument(
        "--source-root", type=Path, default=root / "ml" / "data" / "bahn-vorhersage"
    )
    parser.add_argument(
        "--huggingface-cache",
        type=Path,
        default=root / "ml" / "cache" / "score-window-byte-v3.duckdb",
    )
    parser.add_argument(
        "--huggingface-source-root",
        type=Path,
        default=root / "ml" / "data" / "huggingface" / "monthly_processed_data",
    )
    parser.add_argument(
        "--output",
        type=Path,
        default=root / "ml" / "cache" / "score-window-combined-v4.duckdb",
    )
    parser.add_argument(
        "--manifest",
        type=Path,
        default=root / "ml" / "runs" / "bahn-vorhersage-import.json",
    )
    parser.add_argument("--years", type=int, nargs="+", default=[2025])
    parser.add_argument("--force", action="store_true")
    args = parser.parse_args()
    try:
        manifest = build_cache(
            args.source_root,
            args.huggingface_cache,
            args.output,
            args.manifest,
            args.years,
            force=args.force,
            huggingface_source_root=args.huggingface_source_root,
        )
    except (ValueError, duckdb.Error, OSError) as error:
        sys.exit(str(error))
    print(json.dumps({"cache": manifest["cache"], "rows": manifest["rows"], "months": manifest["months"]}))


if __name__ == "__main__":
    main()
