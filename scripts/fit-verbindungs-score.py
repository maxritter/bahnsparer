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

    --cache PATH   read the window from a local duckdb file instead of
                   downloading it, and write it there on the first run. New
                   caches record the immutable revision and SHA-256 of every
                   source month; old caches remain experiment-only.

The shape of the model
----------------------
Not one flat regression over a journey. A journey is scored the way it actually
fails:

    P(journey runs as planned) = P(every change holds) * P(final arrival on time)

so two sub-models are fitted separately, each on the event it describes:

  * **transfer** - one observation per observed change: a train arriving at a
    station and another leaving it 5 to 90 minutes later. Label: the change
    still worked on the day.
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
1. **A change needs `MIN_TRANSFER_MINUTES` on the day.** DB publishes a
   per-station minimum transfer time and the open dataset does not carry it, so
   a constant stands in. It is a floor, not a claim about any particular
   station; `--min-transfer` re-runs the whole fit with another value so the
   sensitivity is checkable rather than assumed.
2. **One downstream destination is sampled per observed change.** A hash over
   the concrete feeder/connector pair chooses one valid later stop. That covers
   intermediate user destinations without multiplying a long train run into
   dozens of near-duplicate observations.
"""

import argparse
import hashlib
import importlib.metadata
import json
import platform
import sys
import time
import urllib.error
import urllib.request
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from pathlib import Path

try:
    from ml_resources import (
        configure_duckdb, feature_partition_count, require_guarded_run, resource_manifest, sample_cap,
    )
except ModuleNotFoundError:
    from scripts.ml_resources import (
        configure_duckdb, feature_partition_count, require_guarded_run, resource_manifest, sample_cap,
    )

import duckdb
import numpy as np
from sklearn.ensemble import HistGradientBoostingClassifier
from sklearn.linear_model import LogisticRegression
from sklearn.metrics import brier_score_loss, log_loss, roc_auc_score

TREE = (
    "https://huggingface.co/api/datasets/piebro/deutsche-bahn-data"
    "/tree/main/monthly_processed_data?limit=50&expand=true"
)
FILE = (
    "https://huggingface.co/datasets/piebro/deutsche-bahn-data"
    "/resolve/%s/monthly_processed_data/data-%s.parquet"
)

PUNCTUAL_UNDER_MINUTES = 6
MIN_OBSERVATIONS = 30
# How many minutes a change is assumed to need on the day. See the docstring.
MIN_TRANSFER_MINUTES = 5
# The window a change is looked for in. Below the floor DB would not sell the
# connection; above the ceiling it stops being a change and becomes a stopover.
TRANSFER_MIN_GAP = 5
TRANSFER_MAX_GAP = 90
# Transfers are only looked for where long-distance trains actually stop.
# Everything this app prices is a Sparpreis, which is a long-distance fare.
HUB_MIN_LONG_DISTANCE_STOPS = 500
# The categories the app treats as long-distance (`delay-table.ts`,
# LONG_DISTANCE). A feeder or connector of one of these NEVER falls back to a
# station's regional record on the device, so the fit may not hand it those
# features either: the dataset carries train rows only for ICE/IC/EC, and an
# RJ or NJ leg is unscoreable in the app - it must be unscoreable here too.
LONG_DISTANCE = ("ICE", "IC", "EC", "ECE", "RJ", "RJX", "NJ", "EN", "FLX", "TGV")
# The frozen hosted baseline retains its larger sample. Local supervised runs
# use smaller deterministic caps, recorded in each candidate's resource policy.
MAX_FIT_ROWS = sample_cap(4_000_000)
# Per feeder STRATUM, not global. Sampling arrivals before pairing keeps the
# station-time self-join bounded, and sampling each stratum separately is what
# keeps the long-distance feeders from being crowded out: 85 % of hub transfer
# pairs have a regional feeder, so one shared cap left the long-distance side
# with a QUARTER of the observations the old all-LD fit had.
MAX_FEEDER_ROWS = sample_cap(400_000, feeder=True)
CACHE_SCHEMA_VERSION = 3
LOCAL_CACHE_SCHEMA_VERSION = 4
SUPPORTED_CACHE_SCHEMA_VERSIONS = (CACHE_SCHEMA_VERSION, LOCAL_CACHE_SCHEMA_VERSION)

OUT = (
    Path(__file__).resolve().parent.parent / "app" / "src" / "data" / "score-model.json"
)
CANDIDATE_OUT = (
    Path(__file__).resolve().parent.parent / "ml" / "runs" / "score-model-candidate.json"
)
MODEL_SCHEMA_VERSION = 2
MAX_ARTIFACT_BYTES = 500_000
LOCKED_RUNTIME = {
    "python": "3.13.15",
    "duckdb": "1.5.5",
    "joblib": "1.5.3",
    "narwhals": "2.25.0",
    "numpy": "2.5.2",
    "scikit-learn": "1.9.0",
    "scipy": "1.18.1",
    "threadpoolctl": "3.6.0",
}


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


# `connectorDepartureP90` was here and is gone: the fit weighted it at 0.001956
# against `logSlack`'s 0.571623, and the shipped table has a 600 KB ceiling the
# first cut missed by 10 KB. A feature that carries nothing does not get to cost
# 60 KB on every user's device.
#
# The last two are derived, not read from the table, and they are what make the
# model track a tight change. A change fails when the feeder eats the buffer, so
# the quantity that decides it is the SLACK against the feeder's own bad case -
# not the gap on its own. Fitted with the gap entering linearly, the model was
# 15.7 points too optimistic in the 0-9 minute band while every other band was
# inside 8; the risk there is sharply non-linear and a straight line through it
# has to be wrong at one end.
#
# `hourOfDay` and `isWeekend` are on both sub-models because delay accumulates
# over a running day: a change at 20:00 inherits every minute the network lost
# since morning, and a Sunday is not a Tuesday. Both are known for a journey
# four weeks out, which is the only test a feature has to pass to be allowed
# here - the shipped table describes the past, but the calendar does not.
#
# ⛔ Their clocks are the ones the APP reads at serve time, and that was wrong
# until 2026-08-19: both sub-models were trained on the hour and weekday of the
# FEEDER's hub arrival, while `score.ts` feeds the transfer model the connector
# DEPARTURE (score.ts, transferHoldProbability) and the arrival model the FINAL
# arrival (score.ts, reliabilityOf) - up to the connector's whole remaining run
# apart, and across a midnight or Friday/Saturday boundary a different day. The
# transfer clock is now the connector departure and the arrival clock the final
# arrival, so training reads what serving supplies.
#
# Feature names are unchanged on purpose: the shipped JSON's `merkmale` list is
# the app's mapping contract, and the app always supplied the aligned values.
#
# Weekday, calendar month, and the table's arrival median were all tried on the
# same frozen validation protocol (2026-08-19) and did not survive: weekday and
# the median moved nothing the weekend flag and p90 had not already carried,
# and the month feature made the probabilities WORSE (+0.0012 Brier) - with one
# prior summer in the fit it memorises a year instead of learning a season.
TRANSFER_FEATURES = (
    "feederArrivalPunctual",
    "feederArrivalP90",
    "feederCancelled",
    "connectorDeparturePunctual",
    "connectorCancelled",
    "plannedGap",
    "slackAgainstFeederP90",
    "logSlack",
    "hourOfDay",
    "isWeekend",
)
ARRIVAL_FEATURES = (
    "arrivalPunctual",
    "arrivalP90",
    "cancelled",
    "hourOfDay",
    "isWeekend",
)

# Seasonal sine/cosine features were re-evaluated in the independent benchmark.
# They improved the linear model slightly, but the histogram-gradient candidate
# won on the July-August 2025 validation slice and was frozen before the final
# June-July 2026 test. See `scripts/benchmark-verbindungs-score.py`.


def timetable_change(today: date) -> date:
    """The second Sunday in December on or before `today` - DB's timetable change."""
    for year in (today.year, today.year - 1):
        first = date(year, 12, 1)
        second_sunday = first + timedelta(days=(6 - first.weekday()) % 7 + 7)
        if second_sunday <= today:
            return second_sunday
    raise AssertionError("unreachable: one of the two years is always in the past")


def available_sources() -> dict[str, SourceFile]:
    """Resolve every monthly parquet to its immutable commit and LFS hash."""
    with urllib.request.urlopen(TREE, timeout=60) as response:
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


def split_months(
    months: list[str], current_first: str, holdout_count: int
) -> tuple[list[list[str]], list[str], list[str]]:
    """Training windows, prior-summer calibration, and untouched current holdout.

    Each calendar year before December is one timetable window. December is
    excluded because it contains two timetables and can assign one train number
    to two different services. The latest previous summer remains a calibration
    slice; older summers finally join the coefficient fit instead of every
    summer being discarded.
    """
    current = [month for month in months if month >= current_first]
    if len(current) <= holdout_count + 1:
        raise ValueError(
            f"{len(current)} months is not enough to hold {holdout_count} out"
        )
    current_training, holdout = current[:-holdout_count], current[-holdout_count:]

    previous_year = int(current_first[:4]) - 1
    calibration = [
        month
        for month in months
        if month.startswith(f"{previous_year}-") and is_summer(month)
    ]

    windows = [current_training]
    historical_years = sorted(
        {int(month[:4]) for month in months if month < current_first}, reverse=True
    )
    for year in historical_years:
        window = [
            month
            for month in months
            if month.startswith(f"{year}-")
            and not month.endswith("-12")
            and month not in calibration
        ]
        if window:
            windows.append(window)
    return windows, calibration, holdout


def feature_months_before(window: list[str], target: list[str]) -> list[str]:
    """Months available before a held-out slice in the same timetable year."""
    if not target:
        return []
    first = min(target)
    preceding = [month for month in window if month[:4] == first[:4] and month < first]
    if not preceding:
        raise ValueError(f"no feature months precede {target}")
    return preceding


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
            urllib.request.urlopen(url, timeout=60) as response,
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
        print(f"reading the window from {cache}", flush=True)
        con = duckdb.connect(str(cache), read_only=read_only)
        configure_duckdb(con)
        cached_months = {
            row[0] for row in con.execute("SELECT DISTINCT month FROM stops").fetchall()
        }
        missing = sorted(set(months) - cached_months)
        if missing:
            con.close()
            sys.exit(f"{cache} does not contain the requested months: {missing}")
        try:
            version = con.execute("SELECT schema_version FROM cache_meta").fetchone()[0]
        except duckdb.Error:
            version = None
        if version not in SUPPORTED_CACHE_SCHEMA_VERSIONS:
            con.close()
            sys.exit(
                f"{cache} uses cache schema {version}; expected one of "
                f"{SUPPORTED_CACHE_SCHEMA_VERSIONS}"
            )
        return con

    if cache:
        cache.parent.mkdir(parents=True, exist_ok=True)
    target = str(cache) if cache else ":memory:"
    con = duckdb.connect(target)
    configure_duckdb(con)
    con.execute("INSTALL httpfs; LOAD httpfs;")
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
    for month in months:
        source = sources.get(month) if sources else None
        if sources and source is None:
            sys.exit(f"no pinned source metadata for {month}")
        if source:
            if cache is None:
                sys.exit("a cache path is required for verified source downloads")
            for attempt in range(6):
                try:
                    local_source, download_sha256 = download_verified_source(
                        source, source_cache_directory(cache)
                    )
                    break
                except (
                    urllib.error.HTTPError,
                    urllib.error.URLError,
                    TimeoutError,
                ) as error:
                    pause = 25 * (attempt + 1)
                    print(
                        f"  {month} retry {attempt + 1} ({error}), waiting {pause}s",
                        flush=True,
                    )
                    time.sleep(pause)
            else:
                sys.exit(f"{month} could not be downloaded after six attempts")
            url = str(local_source)
        else:
            # Tests and explicit local experiments may substitute a one-slot
            # file template. Production runs always pass immutable sources.
            try:
                url = FILE % month
            except TypeError:
                sys.exit("source metadata is required for the upstream dataset")
        con.execute(f"""INSERT INTO stops SELECT
                    eva, train_type, train_number,
                    date_diff('minute', arrival_planned_time, arrival_change_time),
                    date_diff('minute', departure_planned_time, departure_change_time),
                    arrival_is_canceled OR departure_is_canceled,
                    regexp_replace(id, '-[0-9]+$', ''), train_line_station_num,
                    arrival_planned_time, departure_planned_time,
                    arrival_change_time, departure_change_time, '{month}'
                    FROM '{url}'""")
        if source:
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
        print(f"  {month} ok", flush=True)
    return con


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


def build_feature_table(con: duckdb.DuckDBPyConnection, months: list[str]) -> None:
    """The same aggregate `build-delay-table.py` ships, over `months` only.

    Rebuilt here rather than read from the shipped file so the training months
    can be isolated - see the docstring on leakage.

    ⛔ "The same aggregate" is load-bearing and was BROKEN until 2026-08-13. Both
    sides averaged the arrival figures over every stop, including a train's
    origin, which has no arrival at all - so an origin scored as "not punctual"
    and counted towards `n`. The builder is fixed; this must carry the identical
    fix or the model would be fitted against figures the app no longer ships,
    which is the one way these two files can disagree without anything failing.
    """
    listed = ", ".join(f"'{month}'" for month in months)
    partitions = feature_partition_count()
    print(f"aggregating features {months[0]}..{months[-1]} in {partitions} station partitions", flush=True)
    for partition in range(partitions):
        # Each station belongs to one block, preserving exact per-group quantiles.
        station_filter = (f" AND (CASE WHEN eva IS NULL THEN 0 "
                          f"ELSE hash(eva) % {partitions} END) = {partition}"
                          if partitions > 1 else '')
        statement = ('CREATE OR REPLACE TEMP TABLE {} AS' if partition == 0
                     else 'INSERT INTO {}')
        con.execute(f"""{statement.format('train_rows')}
            SELECT eva, train_type || train_number AS row_key,
                round(avg(CASE WHEN ar_delay < {PUNCTUAL_UNDER_MINUTES} THEN 1.0 ELSE 0 END)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled) * 100)::INT AS ar_punct,
                CAST(coalesce(quantile_cont(ar_delay, 0.9)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS ar_p90,
                CAST(coalesce(median(ar_delay)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS ar_median,
                round(coalesce(avg(CASE WHEN dp_delay < {PUNCTUAL_UNDER_MINUTES} THEN 1.0 ELSE 0 END)
                    FILTER (WHERE dp IS NOT NULL AND dp_delay IS NOT NULL
                            AND NOT is_canceled) * 100, 0))::INT AS dp_punct,
                CAST(coalesce(quantile_cont(dp_delay, 0.9)
                    FILTER (WHERE dp IS NOT NULL AND dp_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS dp_p90,
                round(avg(CASE WHEN is_canceled THEN 1.0 ELSE 0 END) * 100)::INT AS canc
            FROM stops WHERE month IN ({listed}) AND train_type IN ('ICE','IC','EC'){station_filter}
            GROUP BY ALL HAVING count(*) FILTER (WHERE ap IS NOT NULL
                AND ar_delay IS NOT NULL AND NOT is_canceled) >= {MIN_OBSERVATIONS}""")
        con.execute(f"""{statement.format('base_rows')}
            SELECT eva, train_type AS row_key,
                round(avg(CASE WHEN ar_delay < {PUNCTUAL_UNDER_MINUTES} THEN 1.0 ELSE 0 END)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled) * 100)::INT AS ar_punct,
                CAST(coalesce(quantile_cont(ar_delay, 0.9)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS ar_p90,
                CAST(coalesce(median(ar_delay)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS ar_median,
                round(coalesce(avg(CASE WHEN dp_delay < {PUNCTUAL_UNDER_MINUTES} THEN 1.0 ELSE 0 END)
                    FILTER (WHERE dp IS NOT NULL AND dp_delay IS NOT NULL
                            AND NOT is_canceled) * 100, 0))::INT AS dp_punct,
                CAST(coalesce(quantile_cont(dp_delay, 0.9)
                    FILTER (WHERE dp IS NOT NULL AND dp_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS dp_p90,
                round(avg(CASE WHEN is_canceled THEN 1.0 ELSE 0 END) * 100)::INT AS canc
            FROM stops WHERE month IN ({listed}) AND train_type IN ('ICE','IC','EC'){station_filter}
            GROUP BY ALL HAVING count(*) FILTER (WHERE ap IS NOT NULL
                AND ar_delay IS NOT NULL AND NOT is_canceled) >= {MIN_OBSERVATIONS}""")
        con.execute(f"""{statement.format('regional_rows')}
            SELECT eva, '*' AS row_key,
                round(avg(CASE WHEN ar_delay < {PUNCTUAL_UNDER_MINUTES} THEN 1.0 ELSE 0 END)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled) * 100)::INT AS ar_punct,
                CAST(coalesce(quantile_cont(ar_delay, 0.9)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS ar_p90,
                CAST(coalesce(median(ar_delay)
                    FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS ar_median,
                round(coalesce(avg(CASE WHEN dp_delay < {PUNCTUAL_UNDER_MINUTES} THEN 1.0 ELSE 0 END)
                    FILTER (WHERE dp IS NOT NULL AND dp_delay IS NOT NULL
                            AND NOT is_canceled) * 100, 0))::INT AS dp_punct,
                CAST(coalesce(quantile_cont(dp_delay, 0.9)
                    FILTER (WHERE dp IS NOT NULL AND dp_delay IS NOT NULL
                            AND NOT is_canceled), 0) AS INT) AS dp_p90,
                round(avg(CASE WHEN is_canceled THEN 1.0 ELSE 0 END) * 100)::INT AS canc
            FROM stops WHERE month IN ({listed}) AND train_type NOT IN ('ICE','IC','EC'){station_filter}
            GROUP BY eva HAVING count(*) FILTER (WHERE ap IS NOT NULL
                AND ar_delay IS NOT NULL AND NOT is_canceled) >= {MIN_OBSERVATIONS}""")
        if partitions > 1 and (partition + 1) % 8 == 0:
            print(f"  feature partitions {partition + 1}/{partitions}", flush=True)
    # One view with the app's own precedence: the train's own row, else its
    # category at that station, else nothing at all.
    con.execute("""CREATE OR REPLACE TEMP TABLE features AS
        SELECT eva, row_key AS lookup_key, ar_punct, ar_p90, ar_median,
            dp_punct, dp_p90, canc
        FROM train_rows
        UNION ALL
        SELECT eva, row_key, ar_punct, ar_p90, ar_median, dp_punct, dp_p90, canc
        FROM base_rows
        UNION ALL
        SELECT eva, row_key, ar_punct, ar_p90, ar_median, dp_punct, dp_p90, canc
        FROM regional_rows""")
    con.execute(
        "CREATE OR REPLACE TEMP TABLE hubs AS "
        f"""SELECT eva FROM stops WHERE train_type IN ('ICE','IC','EC')
                    GROUP BY 1 HAVING count(*) >= {HUB_MIN_LONG_DISTANCE_STOPS}"""
    )


def feature_join(alias: str, key_expr: str) -> str:
    """The app's lookup precedence, as SQL: train row first, category row second."""
    return f"""LEFT JOIN features {alias}
        ON {alias}.eva = {key_expr}_eva AND {alias}.lookup_key = {key_expr}_key"""


def journey_rows(
    con: duckdb.DuckDBPyConnection, months: list[str], min_transfer: int
) -> dict[str, np.ndarray]:
    """Observed journeys in `months`, with features from the training table.

    One row is a real journey with one change: a train arriving at a hub,
    another leaving it 5 to 90 minutes later, and one deterministically sampled
    downstream arrival of that second train. It carries both labels - whether the change
    held, and whether the journey finished on time - so the transfer sub-model,
    the arrival sub-model and the calibration of their product are all measured
    on the same observations.

    Assembling real journeys matters rather than pairing an arbitrary change
    with an arbitrary arrival: the connecting train's departure delay and its
    arrival delay are correlated, and the product form deliberately ignores
    that. Testing the product against journeys where the correlation is present
    is the harder and more honest test.

    Feeders come in TWO strata, sampled separately. The app scores a regional
    feeder into a long-distance connection every day - measured on the
    committed coverage fixtures, 43 % of the transfers it rates have one - and
    until 2026-08-19 the fit never saw a single one. One shared cap would
    reverse the mistake: 85 % of hub transfer pairs have a regional feeder, so
    the long-distance side would keep a quarter of the observations the old
    all-LD fit had. A regional feeder reads the same station-level regional
    record the app falls back to; a long-distance category the dataset has no
    train rows for (RJ, NJ, FLX ...) is unscoreable in the app and therefore
    stays out of the fit entirely - the LONG_DISTANCE guard on the fallback
    joins is what enforces that, exactly like `walk()` in `delay-table.ts`.
    """
    listed = ", ".join(f"'{month}'" for month in months)
    long_distance = ", ".join(f"'{category}'" for category in LONG_DISTANCE)
    feeder_stratum = """
                SELECT eva, train_type, train_number, is_canceled, ride, ap, ac, month
                FROM stops
                WHERE month IN ({listed})
                  AND eva IN (SELECT eva FROM hubs)
                  AND ap IS NOT NULL AND ac IS NOT NULL
                  AND train_type {type_filter}
                ORDER BY hash(ride, eva, ap), ride, eva, ap, ac,
                         train_type, train_number, is_canceled, month
                LIMIT {limit}"""
    return con.execute(f"""
        WITH feeder_candidates AS (
            ({
        feeder_stratum.format(
            listed=listed, limit=MAX_FEEDER_ROWS, type_filter="IN ('ICE','IC','EC')"
        )
    })
            UNION ALL
            ({
        feeder_stratum.format(
            listed=listed,
            limit=MAX_FEEDER_ROWS,
            type_filter=f"NOT IN ({long_distance})",
        )
    })
        ),
        candidates AS (
            SELECT
                a.eva AS eva,
                a.train_type || a.train_number AS a_key,
                a.train_type AS a_type,
                b.train_type || b.train_number AS b_key,
                b.train_type AS b_type,
                b.ride AS b_ride,
                a.ride AS a_ride,
                a.month AS month,
                b.dp AS conn_dp,
                b.seq AS conn_seq,
                hour(b.dp) AS conn_hour,
                CASE WHEN isodow(b.dp) >= 6 THEN 1 ELSE 0 END AS conn_weekend,
                date_diff('minute', a.ap, b.dp) AS planned_gap,
                date_diff('minute', a.ac, b.dc) AS actual_gap,
                a.is_canceled OR b.is_canceled AS cancelled
            FROM feeder_candidates a
            JOIN stops b ON a.eva = b.eva
                AND date_diff('minute', a.ap, b.dp)
                    BETWEEN {TRANSFER_MIN_GAP} AND {TRANSFER_MAX_GAP}
                AND a.ride <> b.ride
            WHERE b.month IN ({listed})
              AND b.dp IS NOT NULL AND b.dc IS NOT NULL
        ),
        sampled_base AS (
            SELECT * FROM candidates
            ORDER BY hash(a_ride, b_ride, eva), a_ride, b_ride, eva,
                     planned_gap, actual_gap, a_key, b_key, month, cancelled
            LIMIT {MAX_FIT_ROWS}
        ),
        sampled AS (
            SELECT row_number() OVER (ORDER BY
                       hash(a_ride, b_ride, eva), a_ride, b_ride, eva,
                       planned_gap, actual_gap, a_key, b_key, month, cancelled)
                   AS sample_id,
                   *
            FROM sampled_base
        ),
        destination_candidates AS (
            SELECT sampled.*,
                destination.eva AS dest_eva,
                destination.train_type AS dest_type,
                destination.train_number AS dest_number,
                destination.ap AS dest_ap,
                destination.ar_delay AS dest_delay,
                destination.is_canceled AS dest_is_canceled,
                row_number() OVER (
                    PARTITION BY sampled.sample_id
                    ORDER BY hash(sampled.a_ride, sampled.b_ride, sampled.eva,
                                  destination.eva, destination.seq),
                             destination.seq, destination.eva
                ) AS destination_rank
            FROM sampled
            JOIN stops destination ON destination.ride = sampled.b_ride
                AND destination.seq > sampled.conn_seq
                AND destination.ap IS NOT NULL
                AND destination.ar_delay IS NOT NULL
        ),
        destinations AS (
            SELECT * FROM destination_candidates WHERE destination_rank = 1
        )
        SELECT
            sampled.b_key AS relation_train_key,
            sampled.eva AS relation_origin_eva,
            sampled.dest_eva AS relation_destination_eva,
            coalesce(ft.ar_punct, fb.ar_punct, fr.ar_punct) AS feeder_ar_punct,
            coalesce(ft.ar_p90, fb.ar_p90, fr.ar_p90) AS feeder_ar_p90,
            coalesce(ft.canc, fb.canc, fr.canc) AS feeder_canc,
            CASE WHEN sampled.a_type IN ('ICE','IC','EC') THEN 0 ELSE 1 END
                AS feeder_regional,
            coalesce(ct.dp_punct, cb.dp_punct, cr.dp_punct) AS conn_dp_punct,
            coalesce(ct.canc, cb.canc, cr.canc) AS conn_canc,
            sampled.planned_gap, sampled.month,
            sampled.conn_hour, sampled.conn_weekend,
            hour(sampled.dest_ap) AS dest_hour,
            CASE WHEN isodow(sampled.dest_ap) >= 6 THEN 1 ELSE 0 END AS dest_weekend,
            coalesce(dt.ar_punct, db.ar_punct, dr.ar_punct) AS dest_ar_punct,
            coalesce(dt.ar_p90, db.ar_p90, dr.ar_p90) AS dest_ar_p90,
            coalesce(dt.ar_median, db.ar_median, dr.ar_median) AS dest_ar_median,
            coalesce(dt.canc, db.canc, dr.canc) AS dest_canc,
            sampled.dest_delay AS dest_delay,
            date_diff('minute', sampled.conn_dp, sampled.dest_ap) AS planned_duration,
            sampled.dest_is_canceled AS arrival_cancelled,
            CASE WHEN NOT sampled.cancelled
                 AND sampled.actual_gap >= {min_transfer} THEN 1 ELSE 0 END AS held,
            CASE WHEN NOT sampled.dest_is_canceled
                 AND sampled.dest_delay < {
        PUNCTUAL_UNDER_MINUTES
    } THEN 1 ELSE 0 END AS on_time
        FROM destinations sampled
        LEFT JOIN features ft
            ON ft.eva = sampled.eva AND ft.lookup_key = sampled.a_key
        LEFT JOIN features fb
            ON fb.eva = sampled.eva AND fb.lookup_key = sampled.a_type
        LEFT JOIN features fr ON fr.eva = sampled.eva AND fr.lookup_key = '*'
            AND sampled.a_type NOT IN ({long_distance})
        LEFT JOIN features ct
            ON ct.eva = sampled.eva AND ct.lookup_key = sampled.b_key
        LEFT JOIN features cb
            ON cb.eva = sampled.eva AND cb.lookup_key = sampled.b_type
        LEFT JOIN features cr ON cr.eva = sampled.eva AND cr.lookup_key = '*'
            AND sampled.b_type NOT IN ({long_distance})
        LEFT JOIN features dt ON dt.eva = sampled.dest_eva
            AND dt.lookup_key = sampled.dest_type || sampled.dest_number
        LEFT JOIN features db ON db.eva = sampled.dest_eva
            AND db.lookup_key = sampled.dest_type
        LEFT JOIN features dr ON dr.eva = sampled.dest_eva AND dr.lookup_key = '*'
            AND sampled.dest_type NOT IN ({long_distance})
        WHERE coalesce(ft.ar_punct, fb.ar_punct, fr.ar_punct) IS NOT NULL
          AND coalesce(ct.dp_punct, cb.dp_punct, cr.dp_punct) IS NOT NULL
          AND coalesce(dt.ar_punct, db.ar_punct, dr.ar_punct) IS NOT NULL
        ORDER BY sampled.a_ride, sampled.b_ride, sampled.eva,
                 sampled.planned_gap, sampled.actual_gap, sampled.a_key,
                 sampled.b_key, sampled.month, sampled.cancelled
    """).fetchnumpy()


def arrival_segment_rows(
    con: duckdb.DuckDBPyConnection, months: list[str], maximum: int = MAX_FIT_ROWS
) -> dict[str, np.ndarray]:
    """One deterministic arbitrary direct segment per observed train run.

    The runtime scores the user's actual last leg whether or not a transfer
    precedes it. Sampling one origin and one later destination per ride covers
    that population without giving a long stopping pattern dozens of copies.
    Ride partitions preserve both per-ride rankings. Merging their bounded top
    samples preserves the global sample without spilling the whole window.
    """
    listed = ", ".join(f"'{month}'" for month in months)
    long_distance = ", ".join(f"'{category}'" for category in LONG_DISTANCE)
    partitions = feature_partition_count()
    ordering = '_sample_hash, _ride, _origin_seq, _dest_seq'
    for partition in range(partitions):
        query = f"""
        WITH partition_stops AS MATERIALIZED (
            SELECT * FROM stops WHERE hash(ride) % {partitions} = {partition}
        ), origin_candidates AS (
            SELECT origin.*,
                row_number() OVER (
                    PARTITION BY origin.ride
                    ORDER BY hash(origin.ride, origin.eva, origin.seq),
                             origin.seq, origin.eva
                ) AS origin_rank
            FROM partition_stops origin
            WHERE origin.month IN ({listed})
              AND origin.dp IS NOT NULL
              AND EXISTS (
                  SELECT 1 FROM partition_stops later
                  WHERE later.ride = origin.ride
                    AND later.seq > origin.seq
                    AND later.ap IS NOT NULL
                    AND later.ar_delay IS NOT NULL
              )
        ),
        origins AS (
            SELECT * FROM origin_candidates WHERE origin_rank = 1
        ),
        destination_candidates AS (
            SELECT origin.ride, origin.eva AS origin_eva,
                origin.seq AS origin_seq, origin.dp AS origin_dp,
                origin.train_type, origin.train_number, origin.month,
                destination.eva AS dest_eva,
                destination.seq AS dest_seq,
                destination.ap AS dest_ap,
                destination.ar_delay AS dest_delay,
                destination.is_canceled AS dest_is_canceled,
                row_number() OVER (
                    PARTITION BY origin.ride
                    ORDER BY hash(origin.ride, origin.eva,
                                  destination.eva, destination.seq),
                             destination.seq, destination.eva
                ) AS destination_rank
            FROM origins origin
            JOIN partition_stops destination ON destination.ride = origin.ride
                AND destination.seq > origin.seq
                AND destination.ap IS NOT NULL
                AND destination.ar_delay IS NOT NULL
        ),
        segments AS (
            SELECT * FROM destination_candidates WHERE destination_rank = 1
        )
        SELECT
            hash(segments.ride, segments.origin_eva, segments.dest_eva) AS _sample_hash,
            segments.ride AS _ride, segments.origin_seq AS _origin_seq,
            segments.dest_seq AS _dest_seq,
            segments.train_type || segments.train_number AS relation_train_key,
            segments.origin_eva AS relation_origin_eva,
            segments.dest_eva AS relation_destination_eva,
            segments.month,
            hour(segments.dest_ap) AS dest_hour,
            CASE WHEN isodow(segments.dest_ap) >= 6 THEN 1 ELSE 0 END
                AS dest_weekend,
            coalesce(dt.ar_punct, db.ar_punct, dr.ar_punct) AS dest_ar_punct,
            coalesce(dt.ar_p90, db.ar_p90, dr.ar_p90) AS dest_ar_p90,
            coalesce(dt.ar_median, db.ar_median, dr.ar_median) AS dest_ar_median,
            coalesce(dt.canc, db.canc, dr.canc) AS dest_canc,
            segments.dest_delay,
            date_diff('minute', segments.origin_dp, segments.dest_ap)
                AS planned_duration,
            segments.dest_is_canceled AS arrival_cancelled,
            CASE WHEN NOT segments.dest_is_canceled
                 AND segments.dest_delay < {PUNCTUAL_UNDER_MINUTES}
                 THEN 1 ELSE 0 END AS on_time
        FROM segments
        LEFT JOIN features dt ON dt.eva = segments.dest_eva
            AND dt.lookup_key = segments.train_type || segments.train_number
        LEFT JOIN features db ON db.eva = segments.dest_eva
            AND db.lookup_key = segments.train_type
        LEFT JOIN features dr ON dr.eva = segments.dest_eva
            AND dr.lookup_key = '*'
            AND segments.train_type NOT IN ({long_distance})
        WHERE coalesce(dt.ar_punct, db.ar_punct, dr.ar_punct) IS NOT NULL
        ORDER BY {ordering}
        LIMIT {maximum}
        """
        if partition == 0:
            con.execute(f'CREATE OR REPLACE TEMP TABLE direct_segment_sample AS {query}')
        else:
            con.execute(f'INSERT INTO direct_segment_sample {query}')
            con.execute(f"""
                CREATE OR REPLACE TEMP TABLE direct_segment_sample AS
                SELECT * FROM direct_segment_sample ORDER BY {ordering} LIMIT {maximum}
            """)
        if partitions > 1 and (partition + 1) % 8 == 0:
            print(f"    direct partitions {partition + 1}/{partitions}", flush=True)
    rows = con.execute(f"""
        SELECT * EXCLUDE (_sample_hash, _ride, _origin_seq, _dest_seq)
        FROM direct_segment_sample ORDER BY {ordering}
    """).fetchnumpy()
    con.execute('DROP TABLE direct_segment_sample')
    return rows


def transfer_matrix(rows: dict[str, np.ndarray], min_transfer: int) -> np.ndarray:
    """The transfer design matrix, including the two derived slack features."""
    gap = rows["planned_gap"].astype(float)
    feeder_p90 = rows["feeder_ar_p90"].astype(float)
    slack = gap - min_transfer
    return np.column_stack(
        [
            rows["feeder_ar_punct"].astype(float),
            feeder_p90,
            rows["feeder_canc"].astype(float),
            rows["conn_dp_punct"].astype(float),
            rows["conn_canc"].astype(float),
            gap,
            slack - feeder_p90,
            np.log1p(np.maximum(0.0, slack)),
            rows["conn_hour"].astype(float),
            rows["conn_weekend"].astype(float),
        ]
    )


def arrival_matrix(rows: dict[str, np.ndarray]) -> np.ndarray:
    return np.column_stack(
        [
            rows["dest_ar_punct"].astype(float),
            rows["dest_ar_p90"].astype(float),
            rows["dest_canc"].astype(float),
            rows["dest_hour"].astype(float),
            rows["dest_weekend"].astype(float),
        ]
    )


# More planned buffer may never LOWER the probability that a change holds -
# the one inversion a traveller can see and rightly distrust. Only the three
# buffer features carry the constraint (plannedGap, slackAgainstFeederP90,
# logSlack); constraining the aggregate features as well was measured on the
# frozen 2025 validation and cost 0.0009 Brier for no calibration gain.
# Measured 2026-08-19, the buffer-only constraint costs nothing at all.
TRANSFER_MONOTONE = (0, 0, 0, 0, 0, 1, 1, 1, 0, 0)

# 200 trees with up to 31 leaves, selected on the frozen July-August 2025
# validation: against the shipped 100x15 it removed a further 0.0005 Brier and
# took the worst transfer band from 1.94 to 1.79 points, while 400 trees and
# 63-leaf variants bought nothing more at twice the size. The JSON artifact
# grows to ~360 KB - still a lazy chunk, and the app evaluates a connection in
# well under a millisecond on old hardware (tmp bench, 2026-08-19).
TREE_PARAMETERS = {
    "max_iter": 200,
    "max_leaf_nodes": 31,
    "l2_regularization": 1,
    "random_state": 17,
}


def fit_tree(
    matrix: np.ndarray,
    labels: np.ndarray,
    monotone: tuple[int, ...] | None = None,
) -> HistGradientBoostingClassifier:
    """The compact non-linear candidate selected on July-August 2025."""
    model = HistGradientBoostingClassifier(
        **TREE_PARAMETERS,
        **({"monotonic_cst": list(monotone)} if monotone else {}),
    )
    model.fit(matrix, labels)
    return model


def serialize_hist(model: HistGradientBoostingClassifier) -> dict[str, object]:
    """Turn sklearn's numeric trees into the tiny recursive form the app evaluates."""
    predictors = model._predictors
    if any(len(iteration) != 1 for iteration in predictors):
        raise ValueError("only binary histogram-gradient models can be shipped")

    def tree(predictor: object) -> object:
        nodes = predictor.nodes

        def node(index: int) -> object:
            current = nodes[index]
            if bool(current["is_leaf"]):
                return float(current["value"])
            if bool(current["is_categorical"]):
                raise ValueError("categorical histogram splits are not supported")
            return [
                int(current["feature_idx"]),
                float(current["num_threshold"]),
                node(int(current["left"])),
                node(int(current["right"])),
            ]

        return node(0)

    return {
        "basis": float(model._baseline_prediction[0, 0]),
        "baeume": [tree(iteration[0]) for iteration in predictors],
    }


def predict_serialized(serialized: dict[str, object], matrix: np.ndarray) -> np.ndarray:
    """Reference evaluator used to prove the app payload preserves sklearn output."""
    raw = np.full(len(matrix), float(serialized["basis"]))

    def values(root: object) -> np.ndarray:
        features: list[int] = []
        thresholds: list[float] = []
        left_indexes: list[int] = []
        right_indexes: list[int] = []
        leaf_values: list[float] = []

        def flatten(node: object) -> int:
            index = len(features)
            features.append(-1)
            thresholds.append(0.0)
            left_indexes.append(-1)
            right_indexes.append(-1)
            leaf_values.append(0.0)
            if isinstance(node, list):
                feature, threshold, left, right = node
                features[index] = int(feature)
                thresholds[index] = float(threshold)
                left_indexes[index] = flatten(left)
                right_indexes[index] = flatten(right)
            else:
                leaf_values[index] = float(node)
            return index

        flatten(root)
        feature_array = np.asarray(features, dtype=int)
        threshold_array = np.asarray(thresholds, dtype=float)
        left_array = np.asarray(left_indexes, dtype=int)
        right_array = np.asarray(right_indexes, dtype=int)
        leaf_array = np.asarray(leaf_values, dtype=float)
        positions = np.zeros(len(matrix), dtype=int)
        while True:
            row_features = feature_array[positions]
            active_rows = np.flatnonzero(row_features >= 0)
            if not len(active_rows):
                break
            nodes = positions[active_rows]
            goes_left = (
                matrix[active_rows, row_features[active_rows]] <= threshold_array[nodes]
            )
            positions[active_rows] = np.where(
                goes_left, left_array[nodes], right_array[nodes]
            )
        return leaf_array[positions]

    for tree in serialized["baeume"]:
        raw += values(tree)
    return 1.0 / (1.0 + np.exp(-raw))


# Months that behave like a summer. Used to carve a CALIBRATION slice out of the
# previous timetable year - one the base models never see.
SUMMER_MONTHS = ("06", "07", "08")


def is_summer(month: str) -> bool:
    return month[5:7] in SUMMER_MONTHS


def platt(scores: np.ndarray, labels: np.ndarray) -> tuple[float, float]:
    """A monotone rescaling of a fitted probability: sigmoid(a * logit(p) + b).

    Two numbers, fitted on a slice the base models never saw. This is
    deliberately not a covariate: it preserves rank while correcting a
    population-level probability drift measured on a separate summer.
    """
    clipped = np.clip(scores, 1e-6, 1 - 1e-6)
    logits = np.log(clipped / (1 - clipped)).reshape(-1, 1)
    model = LogisticRegression(max_iter=1000)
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


def dependency_versions() -> dict[str, str]:
    """Runtime versions that materially affect the fitted numeric payload."""
    return {
        package: (
            platform.python_version()
            if package == "python"
            else importlib.metadata.version(package)
        )
        for package in LOCKED_RUNTIME
    }


def runtime_matches_lock() -> bool:
    return dependency_versions() == LOCKED_RUNTIME


def sha256_bytes(payload: bytes) -> str:
    return hashlib.sha256(payload).hexdigest()


def canonical_json(payload: object) -> bytes:
    return json.dumps(
        payload, ensure_ascii=True, sort_keys=True, separators=(",", ":")
    ).encode("utf8")


def model_content(payload: dict[str, object]) -> dict[str, object]:
    """Fields whose exact bytes define the predictions made on the device."""
    keys = (
        "von",
        "bis",
        "mindestUmstiegMinuten",
        "umstieg",
        "ankunft",
        "ankunftsfenster",
        "korrektur",
    )
    return {key: payload[key] for key in keys if key in payload}


def model_hash(payload: dict[str, object]) -> str:
    return sha256_bytes(canonical_json(model_content(payload)))


def verify_model_hash(payload: dict[str, object]) -> bool:
    manifest = payload.get("manifest")
    return isinstance(manifest, dict) and manifest.get("modelSha256") == model_hash(
        payload
    )


def first_day_after_months(month: str, count: int) -> str:
    year, number = (int(part) for part in month.split("-"))
    zero_based = year * 12 + number - 1 + count
    return f"{zero_based // 12:04d}-{zero_based % 12 + 1:02d}-01"


def attach_manifest(
    payload: dict[str, object],
    *,
    sources: dict[str, SourceFile],
    loaded_months: list[str],
    dependencies: dict[str, str] | None = None,
) -> None:
    """Attach deterministic data, code, dependency and freshness provenance."""
    files = [
        {
            "month": month,
            "revision": sources[month].revision,
            "sha256": sources[month].sha256,
            "downloadSha256": sources[month].download_sha256,
            "bytes": sources[month].size,
            "transformedRows": sources[month].row_count,
            "transformedHash": sources[month].row_hash,
        }
        for month in loaded_months
        if month in sources
    ]
    lock = Path(__file__).with_name("score-model-requirements.lock")
    payload["manifest"] = {
        "schemaVersion": MODEL_SCHEMA_VERSION,
        "modelSha256": model_hash(payload),
        "modelBytes": len(canonical_json(model_content(payload))),
        "trainingCodeSha256": sha256_bytes(Path(__file__).read_bytes()),
        "resourcePolicy": resource_manifest(),
        "dependencyLockSha256": sha256_bytes(lock.read_bytes())
        if lock.exists()
        else None,
        "dependencies": dependencies or dependency_versions(),
        "data": {
            "source": "piebro/deutsche-bahn-data/monthly_processed_data",
            "license": "CC-BY-4.0",
            "pinned": len(files) == len(loaded_months)
            and all(
                sources[month].row_count is not None
                and sources[month].row_hash is not None
                and sources[month].download_sha256 == sources[month].sha256
                for month in loaded_months
            ),
            "files": files,
        },
        # Monthly source updates make a model four months behind its last
        # training month stale. This is a warning date, never a silent refit.
        "staleAfter": first_day_after_months(str(payload["bis"]), 4),
    }


def write_candidate(payload: dict[str, object], path: Path) -> int:
    """Atomically write only the explicitly named path, using canonical JSON."""
    encoded = canonical_json(payload)
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_name(f".{path.name}.tmp")
    temporary.write_bytes(encoded)
    temporary.replace(path)
    return len(encoded)


def promotion_report(
    candidate: dict[str, float],
    baseline: dict[str, float],
    *,
    candidate_through: str,
    baseline_through: str,
    artifact_bytes: int,
    pinned_data: bool = True,
    same_model: bool = False,
    baseline_has_manifest: bool = True,
    locked_runtime: bool = True,
    current_sources: bool = True,
) -> dict[str, object]:
    """Apply predeclared same-holdout quality, provenance and size gates."""

    def gate(name: str, passed: bool, detail: str) -> dict[str, object]:
        return {"name": name, "passed": bool(passed), "detail": detail}

    gates = [
        gate(
            "locked-runtime",
            locked_runtime,
            "Python and every resolved ML dependency match the committed lock",
        ),
        gate(
            "pinned-data",
            pinned_data,
            "every training parquet has revision and SHA-256",
        ),
        gate(
            "current-sources",
            current_sources,
            "cache identities match the currently published immutable files",
        ),
        gate(
            "new-training-data",
            candidate_through > baseline_through or not baseline_has_manifest,
            f"candidate {candidate_through}; production {baseline_through}; "
            f"first verified manifest migration={not baseline_has_manifest}; "
            f"identical model={same_model}",
        ),
        gate(
            "brier-regression",
            candidate["brier"] <= baseline["brier"] + 0.0005,
            f"{candidate['brier']:.6f} <= {baseline['brier'] + 0.0005:.6f}",
        ),
        gate(
            "log-loss-regression",
            candidate["logLoss"] <= baseline["logLoss"] + 0.001,
            f"{candidate['logLoss']:.6f} <= {baseline['logLoss'] + 0.001:.6f}",
        ),
        gate(
            "auc-regression",
            candidate["rocAuc"] >= baseline["rocAuc"] - 0.002,
            f"{candidate['rocAuc']:.6f} >= {baseline['rocAuc'] - 0.002:.6f}",
        ),
        gate(
            "calibration",
            candidate["calibrationError"]
            <= max(3.0, baseline["calibrationError"] + 0.5),
            "candidate <= max(3.0 points, production + 0.5 points)",
        ),
        gate(
            "transfer-bands",
            candidate["worstTransferBand"]
            <= max(3.0, baseline["worstTransferBand"] + 0.5),
            "candidate <= max(3.0 points, production + 0.5 points)",
        ),
        gate(
            "artifact-size",
            artifact_bytes <= MAX_ARTIFACT_BYTES,
            f"{artifact_bytes} <= {MAX_ARTIFACT_BYTES} bytes",
        ),
    ]
    if "arrivalBrier" in candidate and "arrivalBrier" in baseline:
        gates.extend(
            [
                gate(
                    "direct-arrival-brier",
                    candidate["arrivalBrier"] <= baseline["arrivalBrier"] + 0.0005,
                    "direct-segment arrival Brier may regress by at most 0.0005",
                ),
                gate(
                    "direct-arrival-log-loss",
                    candidate["arrivalLogLoss"] <= baseline["arrivalLogLoss"] + 0.001,
                    "direct-segment arrival log loss may regress by at most 0.001",
                ),
                gate(
                    "direct-arrival-auc",
                    candidate["arrivalRocAuc"] >= baseline["arrivalRocAuc"] - 0.002,
                    "direct-segment arrival ROC AUC may regress by at most 0.002",
                ),
            ]
        )
    return {
        "eligible": all(bool(item["passed"]) for item in gates),
        "evaluationProtocol": "same-holdout",
        "candidate": candidate,
        "production": baseline,
        "gates": gates,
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
    table = calibration_table(journey_scores, journey_labels)
    weighted_gap = sum(
        abs(float(row["predicted"]) - float(row["observed"])) * int(row["n"])
        for row in table
    ) / sum(int(row["n"]) for row in table)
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


def artifact_scores(
    payload: dict[str, object],
    rows: dict[str, np.ndarray],
    min_transfer: int,
) -> tuple[np.ndarray, np.ndarray]:
    """Evaluate a shipped artifact on the candidate's exact holdout rows."""
    transfer = payload["umstieg"]
    if transfer["merkmale"] != list(TRANSFER_FEATURES):
        raise ValueError("production transfer feature contract differs from candidate")
    transfer_scores = predict_serialized(transfer, transfer_matrix(rows, min_transfer))
    correction = payload.get("korrektur")
    if correction:
        transfer_correction = correction["umstieg"]
        transfer_scores = apply_platt(
            transfer_scores,
            float(transfer_correction["skalierung"]),
            float(transfer_correction["verschiebung"]),
        )
    arrival_scores = artifact_arrival_scores(payload, rows)
    return transfer_scores, arrival_scores


def artifact_arrival_scores(
    payload: dict[str, object], rows: dict[str, np.ndarray]
) -> np.ndarray:
    arrival = payload["ankunft"]
    if arrival["merkmale"] != list(ARRIVAL_FEATURES):
        raise ValueError("production arrival feature contract differs from candidate")
    scores = predict_serialized(arrival, arrival_matrix(rows))
    correction = payload.get("korrektur")
    if correction:
        arrival_correction = correction["ankunft"]
        scores = apply_platt(
            scores,
            float(arrival_correction["skalierung"]),
            float(arrival_correction["verschiebung"]),
        )
    return scores


def main() -> None:
    require_guarded_run()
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

    con: duckdb.DuckDBPyConnection | None = None
    remote_sources: dict[str, SourceFile] = {}
    if args.cache and args.cache.exists():
        con = open_window(args.cache, [], read_only=not args.prepare_cache_only)
        available = [
            row[0]
            for row in con.execute(
                "SELECT DISTINCT month FROM stops ORDER BY month"
            ).fetchall()
        ]
        sources = cached_sources(con, available)
        if not local_source_cache(con):
            remote_sources = available_sources()
    else:
        remote_sources = available_sources()
        sources = remote_sources
        available = list(sources)
    change = timetable_change(datetime.now().astimezone().date())
    current_first = f"{change.year + 1:04d}-01"
    try:
        windows, calibration, holdout = split_months(
            available, current_first, args.holdout
        )
    except ValueError as error:
        sys.exit(str(error))
    training = windows[0]
    current = training + holdout
    if args.no_previous_year:
        windows, calibration = [training], []

    print(f"window {current[0]}..{current[-1]}")
    print(f"  training {training}")
    print(f"  held out {holdout}   (never seen by the fit or by the feature table)")
    print(f"  a change is assumed to need {args.min_transfer} minutes on the day")
    for window in windows[1:]:
        print(f"  plus timetable window {window[0]}..{window[-1]}")
    if calibration:
        print(
            f"  calibration slice {calibration} - held out of the fit, used only "
            f"to measure how wrong the model is on a summer"
        )

    loaded_months = sorted(
        {month for window in windows for month in window}
        | set(calibration)
        | set(holdout)
    )
    if con is None:
        con = open_window(args.cache, loaded_months, sources)
    else:
        cached_months = {
            row[0] for row in con.execute("SELECT DISTINCT month FROM stops").fetchall()
        }
        missing = sorted(set(loaded_months) - cached_months)
        if missing:
            sys.exit(f"{args.cache} does not contain the requested months: {missing}")
    print("verifying cached source fingerprints", flush=True)
    provenance = cached_sources(con, loaded_months)
    current_sources = all(
        month in provenance
        and (
            local_source_cache(con)
            or (
                month in remote_sources
                and provenance[month].revision == remote_sources[month].revision
                and provenance[month].sha256 == remote_sources[month].sha256
            )
        )
        for month in loaded_months
    )
    if args.prepare_cache_only:
        if not current_sources or set(provenance) != set(loaded_months):
            sys.exit("cache preparation stopped: source provenance is incomplete or stale")
        con.execute("CHECKPOINT")
        con.close()
        print("source cache verified and checkpointed; no model was fitted", flush=True)
        return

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
        transfer_rows = journey_rows(con, window, args.min_transfer)
        print(f"assembling direct rows {window[0]}..{window[-1]}", flush=True)
        direct_rows = arrival_segment_rows(con, window)
        print(
            f"  {window[0]}..{window[-1]}: {len(transfer_rows['held']):,} "
            f"transfer journeys, {len(direct_rows['on_time']):,} direct segments, "
            f"{100 * transfer_rows['held'].astype(int).mean():.1f}% of changes held"
        )
        transfer_blocks.append(transfer_rows)
        arrival_blocks.append(direct_rows)

    transfer_train = {
        key: np.concatenate([block[key] for block in transfer_blocks])
        for key in transfer_blocks[0]
    }
    arrival_train = {
        key: np.concatenate([block[key] for block in arrival_blocks])
        for key in arrival_blocks[0]
    }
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

    # Learn the correction on the summer the fit never saw.
    correction: dict[str, tuple[float, float]] = {}
    if calibration:
        calibration_features = feature_months_before(windows[1], calibration)
        build_feature_table(con, calibration_features)
        calib_transfer = journey_rows(con, calibration, args.min_transfer)
        calib_arrival = arrival_segment_rows(con, calibration)
        calib_held = calib_transfer["held"].astype(int)
        calib_on_time = calib_arrival["on_time"].astype(int)
        print(
            f"\n  calibrating on {calibration[0]}..{calibration[-1]}: "
            f"{len(calib_held):,} transfer journeys, "
            f"{len(calib_on_time):,} direct segments, "
            f"{100 * calib_held.mean():.1f}% of changes held"
        )
        raw_transfer = transfer_model.predict_proba(
            transfer_matrix(calib_transfer, args.min_transfer)
        )[:, 1]
        raw_arrival = arrival_model.predict_proba(arrival_matrix(calib_arrival))[:, 1]
        correction["umstieg"] = platt(raw_transfer, calib_held)
        correction["ankunft"] = platt(raw_arrival, calib_on_time)
        print(
            f"    transfer  scale {correction['umstieg'][0]:.4f} "
            f"offset {correction['umstieg'][1]:+.4f}"
        )
        print(
            f"    arrival   scale {correction['ankunft'][0]:.4f} "
            f"offset {correction['ankunft'][1]:+.4f}"
        )

    # Evaluation always uses the CURRENT year's table, which is what ships.
    print("\nassembling held-out journeys")
    build_feature_table(con, training)
    test = journey_rows(con, holdout, args.min_transfer)
    direct_test = arrival_segment_rows(con, holdout)
    test_held = test["held"].astype(int)
    test_on_time = test["on_time"].astype(int)
    direct_test_on_time = direct_test["on_time"].astype(int)
    print(
        f"  {len(test_held):,} transfer journeys, "
        f"{len(direct_test_on_time):,} direct segments"
    )

    transfer_scores = transfer_model.predict_proba(
        transfer_matrix(test, args.min_transfer)
    )[:, 1]
    arrival_scores = arrival_model.predict_proba(arrival_matrix(test))[:, 1]
    direct_arrival_scores = arrival_model.predict_proba(arrival_matrix(direct_test))[
        :, 1
    ]

    # The calibration method was selected on July-August 2025 after fitting on
    # older data and calibrating on June. The final 2026 holdout only measures
    # that frozen pipeline; it is not allowed to choose between candidates.
    if correction:
        transfer_scores = apply_platt(transfer_scores, *correction["umstieg"])
        arrival_scores = apply_platt(arrival_scores, *correction["ankunft"])
        direct_arrival_scores = apply_platt(
            direct_arrival_scores, *correction["ankunft"]
        )

    direct_arrival_quality = quality_metrics(direct_arrival_scores, direct_test_on_time)
    print(
        "\n== Direct-segment arrival model on held-out months "
        f"{holdout}: {direct_arrival_quality} =="
    )

    print(f"\n== Criterion 2: transfer term on held-out months {holdout} ==")
    worst_band = report_transfer_bands(
        transfer_scores, test_held, test["planned_gap"].astype(float)
    )

    print(f"\n== Criterion 1: journey score on held-out months {holdout} ==")
    journey_scores = transfer_scores * arrival_scores
    journey_labels = (test_held & test_on_time).astype(int)
    error = report_calibration(calibration_table(journey_scores, journey_labels))
    quality = quality_metrics(journey_scores, journey_labels)
    print(f"  Brier score: {quality['brier']:.4f}")
    print(f"  log loss: {quality['logLoss']:.4f}")
    print(f"  ROC AUC: {quality['rocAuc']:.4f}")
    populated = [
        row
        for row in calibration_table(journey_scores, journey_labels)
        if int(row["n"]) >= 500
    ]
    spread = (
        float(populated[-1]["observed"]) - float(populated[0]["observed"])
        if len(populated) > 1
        else 0.0
    )
    print(
        f"  spread between the highest and lowest populated band: {spread:.1f} points"
    )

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
        "von": min(month for window in windows for month in window),
        "bis": training[-1],
        "zurueckgehalten": holdout,
        "trainingszeilen": len(held),
        "testzeilen": len(test_held),
        "ankunftstrainingszeilen": len(on_time),
        "ankunftstestzeilen": len(direct_test_on_time),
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
        **(
            {
                "korrektur": {
                    "umstieg": {
                        "skalierung": round(correction["umstieg"][0], 6),
                        "verschiebung": round(correction["umstieg"][1], 6),
                    },
                    "ankunft": {
                        "skalierung": round(correction["ankunft"][0], 6),
                        "verschiebung": round(correction["ankunft"][1], 6),
                    },
                }
            }
            if correction
            else {}
        ),
        "kalibrierung": calibration_table(journey_scores, journey_labels),
        "kalibrierungsfehler": round(error, 2),
        "spreizung": round(spread, 1),
        "umstiegsbaender": round(worst_band, 2),
        "qualitaet": {key: round(value, 4) for key, value in quality.items()},
        "ankunftsqualitaet": {
            key: round(value, 4) for key, value in direct_arrival_quality.items()
        },
    }
    # Promotion is ruled on the exact serialized trees and rounded correction
    # values the app will read, not on the richer in-memory sklearn objects.
    candidate_transfer, candidate_arrival = artifact_scores(
        payload, test, args.min_transfer
    )
    candidate_journey = candidate_transfer * candidate_arrival
    candidate_table = calibration_table(candidate_journey, journey_labels)
    candidate_error = sum(
        abs(float(row["predicted"]) - float(row["observed"])) * int(row["n"])
        for row in candidate_table
    ) / sum(int(row["n"]) for row in candidate_table)
    candidate_quality = quality_metrics(candidate_journey, journey_labels)
    candidate_populated = [row for row in candidate_table if int(row["n"]) >= 500]
    candidate_spread = (
        float(candidate_populated[-1]["observed"])
        - float(candidate_populated[0]["observed"])
        if len(candidate_populated) > 1
        else 0.0
    )
    candidate_worst_band = evaluation_metrics(
        candidate_transfer, candidate_arrival, test
    )["worstTransferBand"]
    candidate_direct_scores = artifact_arrival_scores(payload, direct_test)
    candidate_direct_quality = quality_metrics(
        candidate_direct_scores, direct_test_on_time
    )
    payload.update(
        {
            "kalibrierung": candidate_table,
            "kalibrierungsfehler": round(candidate_error, 2),
            "spreizung": round(candidate_spread, 1),
            "umstiegsbaender": round(candidate_worst_band, 2),
            "qualitaet": {
                key: round(value, 4) for key, value in candidate_quality.items()
            },
            "ankunftsqualitaet": {
                key: round(value, 4) for key, value in candidate_direct_quality.items()
            },
        }
    )
    attach_manifest(
        payload,
        sources=provenance,
        loaded_months=loaded_months,
    )

    if not args.production.exists():
        sys.exit(f"production baseline does not exist: {args.production}")
    baseline_payload = json.loads(args.production.read_text(encoding="utf8"))
    if int(baseline_payload["mindestUmstiegMinuten"]) != args.min_transfer:
        sys.exit("production and candidate use different minimum transfer assumptions")
    baseline_transfer, baseline_arrival = artifact_scores(
        baseline_payload, test, args.min_transfer
    )
    baseline_direct_scores = artifact_arrival_scores(baseline_payload, direct_test)
    baseline_direct_quality = quality_metrics(
        baseline_direct_scores, direct_test_on_time
    )
    candidate_evaluation = evaluation_metrics(
        candidate_transfer, candidate_arrival, test
    )
    baseline_evaluation = evaluation_metrics(baseline_transfer, baseline_arrival, test)
    candidate_evaluation.update(
        {
            "arrivalBrier": candidate_direct_quality["brier"],
            "arrivalLogLoss": candidate_direct_quality["logLoss"],
            "arrivalRocAuc": candidate_direct_quality["rocAuc"],
        }
    )
    baseline_evaluation.update(
        {
            "arrivalBrier": baseline_direct_quality["brier"],
            "arrivalLogLoss": baseline_direct_quality["logLoss"],
            "arrivalRocAuc": baseline_direct_quality["rocAuc"],
        }
    )
    report = promotion_report(
        candidate_evaluation,
        baseline_evaluation,
        candidate_through=training[-1],
        baseline_through=str(baseline_payload["bis"]),
        artifact_bytes=len(canonical_json(payload)),
        pinned_data=bool(payload["manifest"]["data"]["pinned"]),
        same_model=model_hash(payload) == model_hash(baseline_payload),
        baseline_has_manifest="manifest" in baseline_payload,
        locked_runtime=runtime_matches_lock(),
        current_sources=current_sources,
    )
    payload["promotion"] = report
    # The report itself costs bytes, so the size gate is evaluated once more
    # against the exact candidate that can be promoted.
    payload["promotion"] = promotion_report(
        candidate_evaluation,
        baseline_evaluation,
        candidate_through=training[-1],
        baseline_through=str(baseline_payload["bis"]),
        artifact_bytes=len(canonical_json(payload)),
        pinned_data=bool(payload["manifest"]["data"]["pinned"]),
        same_model=model_hash(payload) == model_hash(baseline_payload),
        baseline_has_manifest="manifest" in baseline_payload,
        locked_runtime=runtime_matches_lock(),
        current_sources=current_sources,
    )
    report = payload["promotion"]

    print("\n== Promotion gates (candidate and production on the same holdout) ==")
    for gate in report["gates"]:
        print(
            f"  {'PASS' if gate['passed'] else 'FAIL'} {gate['name']}: {gate['detail']}"
        )

    if not args.dry_run:
        candidate_bytes = write_candidate(payload, args.candidate_output)
        print(f"\n{args.candidate_output}: {candidate_bytes / 1024:.0f} KB (candidate)")
    if args.promote:
        if not report["eligible"]:
            message = (
                "candidate was written but production was not changed: gates failed"
            )
            if args.allow_rejection:
                print(message)
                return
            sys.exit(message)
        production_bytes = write_candidate(payload, args.production)
        print(f"{args.production}: {production_bytes / 1024:.0f} KB (promoted)")
    else:
        print(
            f"{args.production}: unchanged (pass --promote to apply an eligible candidate)"
        )


if __name__ == "__main__":
    main()
