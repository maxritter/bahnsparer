"""Build the local combined training cache from parsed forecast-history data.

The Bahn-Vorhersage/Mobilithek archive stores one Parquet per service day and
one row per forecast state of an arrival or departure event.  The historical
Bahnsparer fit needs one final stop row instead.  This importer keeps only
defensible labels, records source gaps and fingerprints both source bytes and
the transformed rows before the expensive model fit starts.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import json
import statistics
import sys
import tempfile
from collections import defaultdict
from dataclasses import asdict, dataclass, field
from datetime import date, timedelta
from pathlib import Path
from typing import TypedDict, Unpack

try:
    from ml_resources import configure_duckdb, require_guarded_run
except ModuleNotFoundError:
    from scripts.ml_resources import configure_duckdb, require_guarded_run

import duckdb

CACHE_SCHEMA_VERSION = 4
IMPORT_BATCH_DAYS = 7
MIN_DELAY_SECONDS = -30 * 60
MAX_DELAY_SECONDS = 12 * 60 * 60
MIN_DAILY_COVERAGE = 0.70
# Bound as `$min_delay` / `$max_delay` in the label filters below.
DELAY_BOUNDS = {"min_delay": MIN_DELAY_SECONDS, "max_delay": MAX_DELAY_SECONDS}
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


def batch_files_by_date(
    files: list[Path], max_days: int = IMPORT_BATCH_DAYS
) -> list[list[Path]]:
    """Group daily Parquets by service date into bounded batches."""
    if max_days <= 0:
        raise ValueError("max_days must be positive")
    by_date: dict[str, list[Path]] = defaultdict(list)
    for path in sorted(files, key=lambda item: (item.stem, str(item))):
        by_date[path.stem].append(path)
    dates = sorted(by_date)
    return [
        [path for day in dates[start : start + max_days] for path in by_date[day]]
        for start in range(0, len(dates), max_days)
    ]


def daily_quality(
    connection: duckdb.DuckDBPyConnection,
    files: list[Path],
    *,
    batch_days: int = IMPORT_BATCH_DAYS,
) -> list[DailyQuality]:
    """Measure days in bounded batches and freeze a same-weekday completeness floor."""
    if not files:
        return []
    rows: list[tuple[str, int, int, int]] = []
    for batch in batch_files_by_date(files, batch_days):
        paths = [str(path) for path in batch]
        rows.extend(
            connection.execute(
                """
                SELECT regexp_extract(filename, '[0-9]{4}-[0-9]{2}-[0-9]{2}')
                        AS service_date,
                    count(*) AS row_count,
                    count(*) FILTER (WHERE is_final) AS final_rows,
                    count(*) FILTER (
                        WHERE is_final AND is_arrival AND NOT is_cancelled
                            AND update_timestamp >= time_schedule
                            AND delay BETWEEN $min_delay AND $max_delay
                    ) AS clean_arrivals
                FROM read_parquet($paths, filename=true, union_by_name=true)
                GROUP BY filename
                ORDER BY service_date
                """,
                {"paths": paths, **DELAY_BOUNDS},
            ).fetchall()
        )
    rows.sort(key=lambda row: row[0])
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
            """INSERT INTO stops SELECT
                eva, train_type, train_number,
                date_diff('minute', arrival_planned_time, arrival_change_time),
                date_diff('minute', departure_planned_time, departure_change_time),
                arrival_is_canceled OR departure_is_canceled,
                regexp_replace(id, '-[0-9]+$', ''), train_line_station_num,
                arrival_planned_time, departure_planned_time,
                arrival_change_time, departure_change_time, $month
                FROM read_parquet($path)""",
            {"month": month, "path": str(path)},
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
    connection: duckdb.DuckDBPyConnection,
    files: list[Path],
    *,
    batch_days: int = IMPORT_BATCH_DAYS,
) -> None:
    """Collapse forecast histories to one quality-filtered canonical stop row."""
    if not files:
        return
    for batch in batch_files_by_date(files, batch_days):
        paths = [str(path) for path in batch]
        connection.execute(
            """
            INSERT INTO stops
            WITH final_events AS (
                SELECT
                    regexp_extract(filename, '[0-9]{4}-[0-9]{2}-[0-9]{2}')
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
                FROM read_parquet($paths, filename=true, union_by_name=true)
                WHERE is_final
                GROUP BY service_date, trip_id, stop_sequence
            ), canonical AS (
                SELECT final_events.*,
                    coalesce(ar_cancelled, false) OR coalesce(dp_cancelled, false)
                        AS cancelled,
                    coalesce(ar_cancelled, false)
                        OR (ap_tz IS NOT NULL AND ac_tz IS NOT NULL
                            AND ar_updated >= ap_tz
                            AND ar_delay_seconds BETWEEN $min_delay AND $max_delay)
                        AS valid_arrival,
                    coalesce(dp_cancelled, false)
                        OR (dp_tz IS NOT NULL AND dc_tz IS NOT NULL
                            AND dp_updated >= dp_tz
                            AND dp_delay_seconds BETWEEN $min_delay AND $max_delay)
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
            {"paths": paths, **DELAY_BOUNDS},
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


@dataclass(frozen=True)
class CacheRequest:
    """Where a combined cache is read from and written to, and how."""

    source_root: Path
    huggingface_cache: Path
    output: Path
    manifest_path: Path
    years: list[int]
    # Replace an existing output instead of refusing to.
    force: bool = field(default=False, kw_only=True)
    # Local 2026 Parquets to import when the Hugging Face cache does not exist.
    huggingface_source_root: Path | None = field(default=None, kw_only=True)
    # Write only the import manifest without Hugging Face data or a DuckDB cache.
    manifest_only: bool = field(default=False, kw_only=True)


def open_output(output: Path, manifest_path: Path, force: bool) -> duckdb.DuckDBPyConnection:
    """Replace the output only when asked and open a configured cache database."""
    if output.exists():
        if not force:
            raise ValueError(f"output already exists: {output}; pass --force to replace")
        output.unlink()
    output.parent.mkdir(parents=True, exist_ok=True)
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect(str(output))
    connection.execute("SET threads=8")
    configure_duckdb(connection)
    return connection


def open_manifest_only_connection(
    manifest_path: Path, force: bool, temp_dir: Path
) -> duckdb.DuckDBPyConnection:
    """Check manifest overwrite policy and open a temporary DuckDB workspace."""
    if manifest_path.exists() and not force:
        raise ValueError(
            f"manifest already exists: {manifest_path}; pass --force to replace"
        )
    manifest_path.parent.mkdir(parents=True, exist_ok=True)
    connection = duckdb.connect(str(temp_dir / "manifest-only.duckdb"))
    connection.execute("SET threads=8")
    configure_duckdb(connection)
    return connection


def import_year(
    connection: duckdb.DuckDBPyConnection,
    year: int,
    files: list[Path],
    *,
    manifest_only: bool = False,
    batch_days: int = IMPORT_BATCH_DAYS,
) -> tuple[list[SourceIdentity], dict[str, object]]:
    """Import one source year month-by-month in bounded batches."""
    validate_schema(connection, files[0])
    quality = daily_quality(connection, files, batch_days=batch_days)
    present = {path.stem for path in files}
    missing = [day for day in expected_days(year) if day not in present]
    insert_quality(connection, quality, missing)
    files_by_month: dict[str, list[Path]] = defaultdict(list)
    for path in files:
        files_by_month[path.stem[:7]].append(path)
    identities = []
    for month in sorted(files_by_month):
        month_files = files_by_month[month]
        import_stops(connection, month_files, batch_days=batch_days)
        identity = month_identity(connection, month, month_files)
        identities.append(identity)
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
        if manifest_only:
            connection.execute("DELETE FROM stops")
        connection.execute("CHECKPOINT")
    report = {
        "year": year,
        "files": len(files),
        "missingDays": missing,
        "excludedDays": [item.service_date for item in quality if not item.complete],
        "sourceRows": sum(item.rows for item in quality),
        "cleanArrivals": sum(item.clean_arrivals for item in quality if item.complete),
    }
    return identities, report


def finish_cache(connection: duckdb.DuckDBPyConnection) -> tuple[int, list[str]]:
    """Index the cache, close it and return its row count and months."""
    connection.execute("CREATE INDEX stops_month_ride ON stops(month, ride)")
    connection.execute("CREATE INDEX stops_month_eva ON stops(month, eva)")
    connection.execute("CHECKPOINT")
    total_rows = int(connection.execute("SELECT count(*) FROM stops").fetchone()[0])
    months = [
        row[0]
        for row in connection.execute("SELECT DISTINCT month FROM stops ORDER BY month").fetchall()
    ]
    connection.close()
    return total_rows, months


# (source_root, huggingface_cache, output, manifest_path, years), in that order.
CacheLocations = tuple[Path, Path, Path, Path, list[int]]
CACHE_LOCATION_COUNT = 5


class CacheOptions(TypedDict, total=False):
    """The keyword options of `build_cache`; see `CacheRequest`."""

    force: bool
    huggingface_source_root: Path | None
    manifest_only: bool


CACHE_OPTION_NAMES = frozenset(CacheOptions.__annotations__)


def build_cache(
    *locations: Unpack[CacheLocations], **options: Unpack[CacheOptions]
) -> dict[str, object]:
    """Build and fingerprint a combined local model cache.

    Takes `CacheRequest`'s five locations positionally and only `force=`,
    `huggingface_source_root=` and `manifest_only=` as keywords. A different
    number of positional arguments, a location passed by keyword or any other
    keyword raises TypeError.
    """
    if len(locations) != CACHE_LOCATION_COUNT:
        raise TypeError(
            f"build_cache takes exactly {CACHE_LOCATION_COUNT} positional locations,"
            f" got {len(locations)}"
        )
    unexpected = sorted(set(options) - CACHE_OPTION_NAMES)
    if unexpected:
        raise TypeError(f"build_cache got unexpected keyword arguments: {', '.join(unexpected)}")
    return build_requested_cache(CacheRequest(*locations, **options))


def build_requested_cache(request: CacheRequest) -> dict[str, object]:
    """Build and fingerprint a combined local model cache."""
    discovered = discover_files(request.source_root, request.years)
    with contextlib.ExitStack() as stack:
        if request.manifest_only:
            temp_dir = Path(
                stack.enter_context(
                    tempfile.TemporaryDirectory(prefix="bahnvorhersage-manifest-")
                )
            )
            connection = open_manifest_only_connection(
                request.manifest_path, request.force, temp_dir
            )
            stack.callback(connection.close)
        else:
            connection = open_output(request.output, request.manifest_path, request.force)
            stack.callback(connection.close)

        create_schema(connection)
        if not request.manifest_only:
            copy_huggingface_holdout(
                connection, request.huggingface_cache, request.huggingface_source_root
            )

        source_identities: list[SourceIdentity] = []
        year_reports = []
        for year, files in discovered.items():
            identities, report = import_year(
                connection, year, files, manifest_only=request.manifest_only
            )
            source_identities.extend(identities)
            year_reports.append(report)

        if request.manifest_only:
            total_rows = sum(identity.transformed_rows for identity in source_identities)
            months = sorted(
                {
                    identity.month
                    for identity in source_identities
                    if identity.transformed_rows > 0
                }
            )
        else:
            total_rows, months = finish_cache(connection)

    manifest = {
        "schemaVersion": CACHE_SCHEMA_VERSION,
        "sourceRoot": str(request.source_root),
        "huggingFaceCache": None if request.manifest_only else str(request.huggingface_cache),
        "cache": None if request.manifest_only else str(request.output),
        "months": months,
        "rows": total_rows,
        "years": year_reports,
        "sources": [asdict(identity) for identity in source_identities],
    }
    request.manifest_path.write_text(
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
    parser.add_argument("--manifest-only", action="store_true")
    args = parser.parse_args()
    try:
        manifest = build_requested_cache(
            CacheRequest(
                source_root=args.source_root,
                huggingface_cache=args.huggingface_cache,
                output=args.output,
                manifest_path=args.manifest,
                years=args.years,
                force=args.force,
                huggingface_source_root=args.huggingface_source_root,
                manifest_only=args.manifest_only,
            )
        )
    except (ValueError, duckdb.Error, OSError) as error:
        sys.exit(str(error))
    print(json.dumps({"cache": manifest["cache"], "rows": manifest["rows"], "months": manifest["months"]}))


if __name__ == "__main__":
    main()
