"""Upstream monthly parquets and the local duckdb cache the score fit reads.

`fit-verbindungs-score.py` re-exports every name here, so scripts that load it
keep finding them there. Tests that substitute a local file template set
`FILE` on this module, because the download helpers read it from here.
"""

import hashlib
import json
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path

try:
    from ml_resources import configure_duckdb
except ModuleNotFoundError:
    from scripts.ml_resources import configure_duckdb

import duckdb

TREE = (
    "https://huggingface.co/api/datasets/piebro/deutsche-bahn-data"
    "/tree/main/monthly_processed_data?limit=50&expand=true"
)
FILE = (
    "https://huggingface.co/datasets/piebro/deutsche-bahn-data"
    "/resolve/%s/monthly_processed_data/data-%s.parquet"
)
CACHE_SCHEMA_VERSION = 3
LOCAL_CACHE_SCHEMA_VERSION = 4
SUPPORTED_CACHE_SCHEMA_VERSIONS = (CACHE_SCHEMA_VERSION, LOCAL_CACHE_SCHEMA_VERSION)


@dataclass(frozen=True)
class SourceFile:
    """Immutable identity of one upstream monthly parquet."""

    month: str
    revision: str
    sha256: str
    size: int
    download_sha256: str | None = None
    row_count: int | None = None
    row_hash: str | None = None


DOWNLOAD_OPENER = urllib.request.build_opener()


def open_https(url: str, timeout: float):
    """Open an upstream URL, refusing every scheme but HTTPS (file:, ftp:, ...)."""
    if urllib.parse.urlsplit(url).scheme != "https":
        raise ValueError(f"refusing to download a non-HTTPS URL: {url}")
    return DOWNLOAD_OPENER.open(url, timeout=timeout)


def available_sources() -> dict[str, SourceFile]:
    """Resolve every monthly parquet to its immutable commit and LFS hash."""
    with open_https(TREE, timeout=60) as response:
        entries = json.load(response)
    sources = {}
    for entry in entries:
        if not entry["path"].endswith(".parquet"):
            continue
        month = Path(entry["path"]).stem.removeprefix("data-")
        lfs = entry.get("lfs") or {}
        revision = (entry.get("lastCommit") or {}).get("id")
        sha256 = lfs.get("oid")
        if not revision or not sha256 or len(sha256) != 64:
            raise ValueError(
                f"upstream did not expose an immutable identity for {month}"
            )
        sources[month] = SourceFile(
            month=month,
            revision=revision,
            sha256=sha256,
            size=int(entry["size"]),
        )
    return dict(sorted(sources.items()))


def available_months() -> list[str]:
    return list(available_sources())


def source_cache_directory(cache: Path) -> Path:
    return cache.parent / f".{cache.name}.sources"


def download_verified_source(source: SourceFile, directory: Path) -> tuple[Path, str]:
    """Download one immutable parquet and verify its bytes against the LFS SHA."""
    directory.mkdir(parents=True, exist_ok=True)
    destination = directory / f"data-{source.month}.parquet"
    partial = directory / f".data-{source.month}.parquet.part"

    def digest(path: Path) -> tuple[str, int]:
        hasher = hashlib.sha256()
        size = 0
        with path.open("rb") as handle:
            while chunk := handle.read(1024 * 1024):
                hasher.update(chunk)
                size += len(chunk)
        return hasher.hexdigest(), size

    if destination.exists():
        actual, size = digest(destination)
    else:
        url = FILE % (source.revision, source.month)
        hasher = hashlib.sha256()
        size = 0
        with (
            open_https(url, timeout=60) as response,
            partial.open("wb") as handle,
        ):
            while chunk := response.read(1024 * 1024):
                handle.write(chunk)
                hasher.update(chunk)
                size += len(chunk)
        actual = hasher.hexdigest()
        if actual == source.sha256 and size == source.size:
            partial.replace(destination)

    if size != source.size:
        sys.exit(
            f"{source.month} byte size mismatch: downloaded {size}, expected {source.size}"
        )
    if actual != source.sha256:
        sys.exit(
            f"{source.month} SHA-256 mismatch: downloaded {actual}, "
            f"expected LFS {source.sha256}"
        )
    return destination, actual


def open_window(
    cache: Path | None,
    months: list[str],
    sources: dict[str, SourceFile] | None = None,
    *,
    read_only: bool = True,
) -> duckdb.DuckDBPyConnection:
    """The window, from `cache` when it already holds it, otherwise downloaded."""
    if cache and cache.exists():
        return open_cached_window(cache, months, read_only=read_only)
    return download_window(cache, months, sources)


def cached_month_set(con: duckdb.DuckDBPyConnection) -> set[str]:
    return {row[0] for row in con.execute("SELECT DISTINCT month FROM stops").fetchall()}


def cache_schema_version(con: duckdb.DuckDBPyConnection) -> int | None:
    try:
        return con.execute("SELECT schema_version FROM cache_meta").fetchone()[0]
    except duckdb.Error:
        return None


def open_cached_window(
    cache: Path, months: list[str], *, read_only: bool
) -> duckdb.DuckDBPyConnection:
    """Open an existing cache that covers `months` in a supported schema."""
    print(f"reading the window from {cache}", flush=True)
    con = duckdb.connect(str(cache), read_only=read_only)
    configure_duckdb(con)
    missing = sorted(set(months) - cached_month_set(con))
    if missing:
        con.close()
        sys.exit(f"{cache} does not contain the requested months: {missing}")
    version = cache_schema_version(con)
    if version not in SUPPORTED_CACHE_SCHEMA_VERSIONS:
        con.close()
        sys.exit(
            f"{cache} uses cache schema {version}; expected one of "
            f"{SUPPORTED_CACHE_SCHEMA_VERSIONS}"
        )
    return con


def create_window_tables(con: duckdb.DuckDBPyConnection) -> None:
    con.execute("""CREATE TABLE stops (
        eva VARCHAR, train_type VARCHAR, train_number VARCHAR,
        ar_delay INT, dp_delay INT, is_canceled BOOLEAN,
        ride VARCHAR, seq INT, ap TIMESTAMP, dp TIMESTAMP,
        ac TIMESTAMP, dc TIMESTAMP, month VARCHAR)""")
    con.execute("CREATE TABLE cache_meta(schema_version INTEGER)")
    con.execute("INSERT INTO cache_meta VALUES (?)", [CACHE_SCHEMA_VERSION])
    con.execute(
        "CREATE TABLE cache_sources(month VARCHAR, revision VARCHAR, "
        "sha256 VARCHAR, size BIGINT, download_sha256 VARCHAR, "
        "row_count BIGINT, row_hash VARCHAR)"
    )


def download_window(
    cache: Path | None,
    months: list[str],
    sources: dict[str, SourceFile] | None,
) -> duckdb.DuckDBPyConnection:
    """Load `months` into a fresh cache (or memory), verifying pinned sources."""
    if cache:
        cache.parent.mkdir(parents=True, exist_ok=True)
    target = str(cache) if cache else ":memory:"
    con = duckdb.connect(target)
    configure_duckdb(con)
    con.execute("INSTALL httpfs; LOAD httpfs;")
    create_window_tables(con)
    for month in months:
        load_window_month(con, cache, month, sources)
        print(f"  {month} ok", flush=True)
    return con


def load_window_month(
    con: duckdb.DuckDBPyConnection,
    cache: Path | None,
    month: str,
    sources: dict[str, SourceFile] | None,
) -> None:
    source = sources.get(month) if sources else None
    if sources and source is None:
        sys.exit(f"no pinned source metadata for {month}")
    if not source:
        insert_stops_month(con, month, unpinned_source_path(month))
        return
    if cache is None:
        sys.exit("a cache path is required for verified source downloads")
    local_source, download_sha256 = download_with_retries(
        source, source_cache_directory(cache)
    )
    insert_stops_month(con, month, str(local_source))
    row_count, row_hash = cache_month_fingerprint(con, month)
    con.execute(
        "INSERT INTO cache_sources VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
            month,
            source.revision,
            source.sha256,
            source.size,
            download_sha256,
            row_count,
            row_hash,
        ],
    )


def unpinned_source_path(month: str) -> str:
    # Tests and explicit local experiments may substitute a one-slot
    # file template. Production runs always pass immutable sources.
    try:
        return FILE % month
    except TypeError:
        sys.exit("source metadata is required for the upstream dataset")


DOWNLOAD_ATTEMPTS = 6


def download_with_retries(source: SourceFile, directory: Path) -> tuple[Path, str]:
    for attempt in range(DOWNLOAD_ATTEMPTS):
        try:
            return download_verified_source(source, directory)
        except (urllib.error.URLError, TimeoutError) as error:
            pause = 25 * (attempt + 1)
            print(
                f"  {source.month} retry {attempt + 1} ({error}), waiting {pause}s",
                flush=True,
            )
            time.sleep(pause)
    sys.exit(f"{source.month} could not be downloaded after six attempts")


def insert_stops_month(con: duckdb.DuckDBPyConnection, month: str, path: str) -> None:
    """Append one monthly parquet to `stops`, in the shape every fit reads."""
    con.execute(
        """INSERT INTO stops SELECT
            eva, train_type, train_number,
            date_diff('minute', arrival_planned_time, arrival_change_time),
            date_diff('minute', departure_planned_time, departure_change_time),
            arrival_is_canceled OR departure_is_canceled,
            regexp_replace(id, '-[0-9]+$', ''), train_line_station_num,
            arrival_planned_time, departure_planned_time,
            arrival_change_time, departure_change_time, ?
            FROM read_parquet(?)""",
        [month, path],
    )


def cache_month_fingerprint(
    con: duckdb.DuckDBPyConnection, month: str
) -> tuple[int, str]:
    """Order-independent fingerprint of the transformed rows used by training."""
    row = con.execute(
        """SELECT count(*), bit_xor(hash(
            eva, train_type, train_number, ar_delay, dp_delay, is_canceled,
            ride, seq, ap, dp, ac, dc, month))
        FROM stops WHERE month = ?""",
        [month],
    ).fetchone()
    return int(row[0]), str(int(row[1] or 0))


def cached_sources(
    con: duckdb.DuckDBPyConnection, months: list[str]
) -> dict[str, SourceFile]:
    """Return provenance actually stored with the cache, never guessed from main."""
    try:
        rows = con.execute(
            "SELECT month, revision, sha256, size, download_sha256, "
            "row_count, row_hash "
            "FROM cache_sources "
            "WHERE month IN (SELECT unnest(?)) ORDER BY month",
            [months],
        ).fetchall()
    except duckdb.Error:
        return {}
    for row in rows:
        current = cache_month_fingerprint(con, row[0])
        if current != (int(row[5]), str(row[6])):
            sys.exit(f"{row[0]} cache content fingerprint changed after download")
        if row[4] != row[2]:
            sys.exit(f"{row[0]} cached download SHA-256 differs from LFS SHA-256")
    return {
        row[0]: SourceFile(
            month=row[0],
            revision=row[1],
            sha256=row[2],
            size=int(row[3]),
            download_sha256=row[4],
            row_count=int(row[5]),
            row_hash=str(row[6]),
        )
        for row in rows
    }


def local_source_cache(con: duckdb.DuckDBPyConnection) -> bool:
    """Whether this cache deliberately pins local multi-source training data."""
    try:
        row = con.execute("SELECT schema_version FROM cache_meta").fetchone()
    except duckdb.Error:
        return False
    return bool(row and int(row[0]) == LOCAL_CACHE_SCHEMA_VERSION)
