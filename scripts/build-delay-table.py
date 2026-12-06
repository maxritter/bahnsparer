"""Build the delay table the app ships, from DB's own published record.

    uv run --with duckdb scripts/build-delay-table.py

Writes `app/src/data/delays.json`. Needs no repository dependency: uv fetches
duckdb into a throwaway environment, so `npm install` stays untouched for every
developer who never runs this.

Its retired predecessor shipped four numbers per (train, station) and could
answer "is this train usually late" but not "will this change hold" - the
question the Verbindungs-Score is built on.

Where the numbers come from
---------------------------
`piebro/deutsche-bahn-data` on HuggingFace polls DB's own Timetables API four
times a day and publishes the result as monthly Parquet files. DB licenses that
API's data under CC BY 4.0 (stated on developers.deutschebahn.com under
LIZENZBESCHREIBUNG), so the aggregate below is a permitted adaptation as long as
DB is named - which the app and the site both do, visibly.

The files are read straight over HTTPS. DuckDB pushes the column and predicate
selection into the Parquet reader, so a 600 MB month costs seconds and no disk.
HuggingFace answers 429 under sustained reads, hence the retry.

Four decisions that are not arbitrary
-------------------------------------
1. **Arrival and departure are measured separately, and both ship.** The upstream
    `delay_in_min` column is the DEPARTURE delay, falling back to arrival only at
    a terminus - while the old table keyed it to the leg's ARRIVAL station.
    Measured over 2026-07, ICE/IC/EC: mean arrival delay 13.37 min against
    departure 14.26, punctual share 50.9 % against 48.7 %, and only 36.7 % of
    stops carry the same value on both sides. A transfer needs the feeder's
    ARRIVAL and the connecting train's DEPARTURE, so conflating them is not a
    rounding error, it is the wrong two numbers.

2. **Three layers, each for a different kind of leg.** The train layer is per
    (train, station), long distance only. The base layer is per
    (category, station) and is ALSO long distance only - see decision 3 for why
    its regional rows were unreachable and are no longer written. The regional
    layer is per station.

    The base layer is NOT a substitute for the train layer: measured over the
    window, an individual long-distance train's punctuality differs from its
    category-at-station average by 14.9 points on average (median 13.1), and only
    20 % of trains land within 5 points of it.

3. **A third layer exists for regional legs, and it is keyed by STATION alone.**
    Measured 2026-08-12: DB's fare API and its Timetables API do not share a
    category vocabulary below long distance. The fare API answers `DRB`, `NRE`,
    `DRE`, `Bsv` - generic categories - while this dataset answers the operator
    brand. Checked train by train, fare-API `DRB` 88617 at Nuernberg is `ARV` in
    the dataset, `DRB` 87000 is `BRB`, and `DRE` 82008 at Hamburg is `ME`. There
    is no category-to-category map to write: one fare-API category corresponds to
    a dozen brands depending on the train. Both APIs agree on ICE, IC and EC,
    which is why the train layer works at all.

    So a regional leg is matched on its STATION, over every non-long-distance
    type there. That is a real, station-specific measurement rather than a
    national average, and the app labels it as such. Without it the score covered
    0 of 51 connections on Tuebingen - Berlin, which is the misfire this feature
    is built to avoid, arriving from the honest direction.

4. **There is still NO national fallback.** A leg whose station is not in the
    data at all - a replacement-bus stop, typically - stays `nicht bewertbar`,
    and the app says so.

5. **`n` ships with every row.** It is what stops the UI claiming "80 % puenktlich"
    from eleven observations, and it is what the site's figures are quoted against.

The encoding
------------
Values are packed base-36, dot-separated, and nested under the station, so each
EVA is written once. Plain JSON arrays cost 643 KB for the same content against
595 KB packed - and the shipped table had a 600 KB ceiling to live inside
(`docs/builds/2026-08-12-verbindungs-score.md`, Criterion 9; 700 KB since
2026-12-05, when eleven months reached 616 KB). What is measured
against that ceiling is the built CHUNK, not the file: Vite wraps the JSON in a
module, and a 595 KB file shipped as a 609 KB chunk missed the budget by ten. `decodeRow` in
`app/src/lib/delay-table.ts` is the only reader, and its unit test round-trips
this encoder's output.
"""

import argparse
import hashlib
import json
import os
import re
import sys
import time
import urllib.request
from collections.abc import Callable
from datetime import date, timedelta
from pathlib import Path

try:
    from ml_resources import configure_duckdb, feature_partition_count, require_guarded_run
except ModuleNotFoundError:
    from scripts.ml_resources import configure_duckdb, feature_partition_count, require_guarded_run

import duckdb

try:
    from rail_station_index import pack_station_index
except ModuleNotFoundError:
    from scripts.rail_station_index import pack_station_index

# Measurement definitions and website builders live beside this script. They are
# re-exported so callers that load this script keep finding every name here.
try:
    from build_delay_table_measure import (
        LONG_DISTANCE, LONG_DISTANCE_SQL, MEASURED_ARRIVAL, MIN_OBSERVATIONS, OBSERVATIONS_SQL,
        PUNCTUAL_UNDER_MINUTES, PUNCTUALITY_SQL, RECENT_DAYS, REGIONAL_SQL, SOURCE_ATTRIBUTION,
        SOURCE_LICENSE, SOURCE_SCHEMA_VERSION, metric,
    )
    from build_delay_table_measure import partitioned_rows as partitioned_rows_in
    from build_delay_table_site import (
        STATION_DETAIL_SHARDS, STATION_SERVICE_LIMIT, STATION_TREND_DAYS,
        network_metric, slugify, station_detail_shard,
    )
    from build_delay_table_site import build_site_data as build_site_data_in
    from build_delay_table_site import StopLookups
    from build_delay_table_site import build_stop_data as build_stop_data_in
except ModuleNotFoundError:
    from scripts.build_delay_table_measure import (
        LONG_DISTANCE, LONG_DISTANCE_SQL, MEASURED_ARRIVAL, MIN_OBSERVATIONS, OBSERVATIONS_SQL,
        PUNCTUAL_UNDER_MINUTES, PUNCTUALITY_SQL, RECENT_DAYS, REGIONAL_SQL, SOURCE_ATTRIBUTION,
        SOURCE_LICENSE, SOURCE_SCHEMA_VERSION, metric,
    )
    from scripts.build_delay_table_measure import partitioned_rows as partitioned_rows_in
    from scripts.build_delay_table_site import (
        STATION_DETAIL_SHARDS, STATION_SERVICE_LIMIT, STATION_TREND_DAYS,
        network_metric, slugify, station_detail_shard,
    )
    from scripts.build_delay_table_site import build_site_data as build_site_data_in
    from scripts.build_delay_table_site import StopLookups
    from scripts.build_delay_table_site import build_stop_data as build_stop_data_in

__all__ = [
    'LONG_DISTANCE', 'MIN_OBSERVATIONS', 'PUNCTUAL_UNDER_MINUTES', 'RECENT_DAYS',
    'SOURCE_SCHEMA_VERSION', 'STATION_DETAIL_SHARDS', 'STATION_SERVICE_LIMIT',
    'STATION_TREND_DAYS', 'aggregate', 'aggregate_recent', 'available_months', 'base36',
    'build_site_data', 'build_stop_data', 'create_stops_table', 'diverging',
    'latest_complete_date', 'metric', 'nest', 'network_metric', 'pack_station_index',
    'partitioned_rows', 'recent_window_end', 'resolve_source_revision', 'slugify',
    'source_file', 'station_detail_shard', 'timetable_change', 'validate_source_columns',
    'validate_source_schema',
]

DATASET_API = 'https://huggingface.co/api/datasets/piebro/deutsche-bahn-data'
TREE = DATASET_API + '/tree/{revision}/monthly_processed_data'
FILE = ('https://huggingface.co/datasets/piebro/deutsche-bahn-data'
        '/resolve/{revision}/monthly_processed_data/data-{month}.parquet')
# Hugging Face answers 429 under sustained reads; this many tries, backing off.
SOURCE_READ_ATTEMPTS = 6
MONTH_SOURCES: dict[str, dict[str, dict]] = {}
VERIFIED_LOCAL_SOURCES: set[tuple] = set()

SOURCE_COLUMNS = frozenset({
    'station_name',
    'xml_station_name',
    'eva',
    'train_type',
    'train_number',
    'arrival_planned_time',
    'arrival_change_time',
    'departure_planned_time',
    'departure_change_time',
    'arrival_is_canceled',
    'departure_is_canceled',
    'final_destination_station',
    'train_line_ride_id',
    'train_line_station_num',
    'id',
})

# The order the packed values are written in. `app/src/lib/delay-table.ts`
# carries the same list and the unit test asserts they agree.
#
# `abfahrtP90` is deliberately NOT here. The fit gave the connecting train's
# departure p90 a weight of 0.001956 against `logSlack`'s 0.571623 - it carries
# essentially nothing, and it cost about 60 KB in a table with a 600 KB ceiling
# the first cut missed by 10. Which of the candidates earn their bytes was
# always Task 2's decision to make, not Task 1's.
FIELDS = (
    'ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich',
    'ausfall', 'beobachtungen',
)

# `ankunftMedian` is measured over the stops that actually RAN - the same
# population `ankunftPuenktlich` uses. A cancelled stop has no arrival to be
# late, so including it would let a cancellation move the "typical" figure. The
# independent recomputation in `scripts/check-delay-table.py` is what caught
# this; it disagreed by 2 minutes on a sampled row before the FILTER was added.
#
# `ankunftMedian` is the MEDIAN arrival delay in minutes, and it is the one
# number in this table a traveller can act on directly: "dieser Zug kommt
# typischerweise 8 Minuten zu spaet". It is a median rather than a mean because
# rail delay is long-tailed and a mean reports the tail rather than the day.
# Measured over 2026-07, ICE/IC/EC, per (train, station) with n >= 30: median 8.0
# min against mean 13.9 and p90 33.0. The median is not degenerate either - only
# 8.9 % of rows have a median of 0 and 17.5 % are at or under 1 minute.
#
# p90 stays beside it and is NOT replaced: the median answers "what is normal",
# p90 answers "how bad does it get", and the fitted model reads p90.

# ---- The recent window ---------------------------------------------------
#
# The season window above starts at the timetable change, so by August it is
# seven months of averaging - and a corridor under Generalsanierung is invisible
# in it. This second layer is the last 30 days.
#
# Three measured facts shape it, and none of them were guesses:
#
# 1. **It is not redundant.** Over the last 30 days against 2026-01..2026-07,
#    73 % of long-distance (train, station) rows differ by at least 5 points of
#    punctuality and 46 % by at least 10; the mean absolute gap is 10.3 points
#    and 3.2 minutes of median delay.
#
# 2. **It needs its own floor.** At MIN_OBSERVATIONS = 30 a 30-day window keeps
#    960 train rows against the season's 9,695, and a 7-day window keeps ZERO -
#    a train stops at a station about once a day, so 30 days is about 30 chances.
#    The floor here is 10, which keeps 6,625. That is a thinner number and the
#    app must say so, which is why `beobachtungen` ships with every row.
#
# 3. **Only disagreeing rows are written.** A recent row that matches its season
#    row carries no information and costs bytes the 700 KB ceiling does not have.
#    An absent row therefore means "the last 30 days look like the season" - a
#    true statement, not a gap - and the app falls back to the season figure.
RECENT_MIN_OBSERVATIONS = 10
RECENT_FIELDS = ('ankunftMedian', 'ankunftPuenktlich', 'beobachtungen')
# What counts as disagreeing with the season row. Either alone is enough.
RECENT_DIFF_POINTS = 5
RECENT_DIFF_MINUTES = 3

# Under src/, not public/: the app reaches it with a dynamic import(), so Vite
# code-splits it into its own chunk and nothing is parsed until a traveller
# opens a day. A fetch from public/ would additionally have to survive
# CapacitorHttp's patched fetch on two platforms, for no gain.
OUTPUT_ROOT = Path(os.environ.get(
    'DELAY_TABLE_OUTPUT_ROOT', Path(__file__).resolve().parent.parent))
OUT = OUTPUT_ROOT / 'app' / 'src' / 'data' / 'delays.json'
SITE_OUT = OUTPUT_ROOT / 'site' / 'src' / 'data' / 'rail-data.json'
SITE_STATIONS_OUT = OUTPUT_ROOT / 'site' / 'src' / 'data' / 'rail-stations.json'
SITE_STATION_DETAILS_OUT = OUTPUT_ROOT / 'site' / 'src' / 'data' / 'rail-station-details'
# Where every measured long-distance train stops, in order, and how punctually
# it arrives at each stop. Read only by the origin-to-destination check, so it
# stays out of the directory pages' chunk; `build_stop_data` explains why it
# has to exist at all.
SITE_STOPS_OUT = OUTPUT_ROOT / 'site' / 'src' / 'data' / 'rail-stops.json'
JSON_GLOB = '*.json'

# Where the window is aggregated (see `connect_workspace`). `tmp/` is
# git-ignored. `DELAY_TABLE_MEMORY_LIMIT` exists so a run on a machine with
# less or more memory than the GitHub runner can say so without editing code.
WORKSPACE = Path(os.environ.get(
    'DELAY_TABLE_WORKSPACE',
    Path(__file__).resolve().parent.parent / 'tmp' / 'delay-table'))
MEMORY_LIMIT = os.environ.get('DELAY_TABLE_MEMORY_LIMIT', '8GB')
# Local iteration only: keep the workspace database and skip the download when
# it already holds this window. It exists because reading eight months back from
# Hugging Face costs about ten minutes, which is a long feedback loop for a
# change to one aggregate query. CI never sets it, so a scheduled run always
# rebuilds from the pinned revision.
REUSE_WINDOW = os.environ.get('DELAY_TABLE_REUSE') == '1'

BASE36 = '0123456789abcdefghijklmnopqrstuvwxyz'

# eva, row key, then the FIELDS values in order. The recent layer uses the same
# shape with RECENT_FIELDS' three values instead.
type Row = tuple[str, str, *tuple[int, ...]]


def base36(value: int) -> str:
    """Encode a non-negative integer. Negatives clamp to 0, which none of the
    packed fields can legitimately be - percentages and counts are all >= 0, and
    a p90 below zero means a train that is reliably early, which reads the same
    as on time for every question this table is asked."""
    value = max(0, value)
    digits = ''
    while True:
        digits = BASE36[value % 36] + digits
        value //= 36
        if not value:
            return digits


def timetable_change(today: date) -> date:
    """The second Sunday in December on or before `today`.

    DB's annual timetable change. Data from before it describes different
    trains under the same numbers.
    """
    for year in (today.year, today.year - 1):
        first = date(year, 12, 1)
        # weekday(): Monday is 0, so Sunday is 6.
        second_sunday = first + timedelta(days=(6 - first.weekday()) % 7 + 7)
        if second_sunday <= today:
            return second_sunday
    raise AssertionError('unreachable: one of the two years is always in the past')


def resolve_source_revision() -> str:
    """Resolve Hugging Face `main` once to an immutable dataset commit."""
    with urllib.request.urlopen(DATASET_API, timeout=60) as response:
        revision = json.load(response).get('sha')
    if not isinstance(revision, str) or re.fullmatch(r'[0-9a-f]{40}', revision) is None:
        raise RuntimeError('Hugging Face returned no valid dataset commit SHA')
    return revision


def file_sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open('rb') as handle:
        while chunk := handle.read(1024 * 1024):
            digest.update(chunk)
    return digest.hexdigest()


def verified_local_source(local_root: str, revision: str, month: str) -> str:
    """Return the SQL-quoted path of a local copy whose bytes match the pinned source."""
    if revision not in MONTH_SOURCES:
        available_months(revision)
    source = MONTH_SOURCES[revision].get(month, {})
    expected = source.get('lfs', {}).get('oid')
    if not isinstance(expected, str) or not re.fullmatch(r'[0-9a-f]{64}', expected):
        raise ValueError(f'{month}: pinned source has no LFS SHA-256')
    path = (Path(local_root) / f'data-{month}.parquet').resolve()
    stat = path.stat()
    identity = (revision, month, str(path), stat.st_mtime_ns, stat.st_size)
    if identity not in VERIFIED_LOCAL_SOURCES:
        if file_sha256(path) != expected or stat.st_size != source['size']:
            raise ValueError(f'{month}: local Parquet differs from pinned source bytes')
        VERIFIED_LOCAL_SOURCES.add(identity)
        print(f'  {month} local source bytes verified', flush=True)
    return str(path).replace("'", "''")


def source_file(revision: str, month: str) -> str:
    """Use a pinned URL or verify an explicitly supplied local source copy."""
    if re.fullmatch(r'[0-9a-f]{40}', revision) is None:
        raise ValueError(f'invalid Hugging Face revision: {revision!r}')
    if re.fullmatch(r'\d{4}-\d{2}', month) is None:
        raise ValueError(f'invalid source month: {month!r}')
    local_root = os.environ.get('DELAY_TABLE_SOURCE_ROOT')
    if local_root:
        return verified_local_source(local_root, revision, month)
    return FILE.format(revision=revision, month=month)


def available_months(revision: str) -> list[str]:
    with urllib.request.urlopen(TREE.format(revision=revision), timeout=60) as response:
        entries = json.load(response)
    MONTH_SOURCES[revision] = {
        Path(entry['path']).stem.removeprefix('data-'): entry
        for entry in entries if entry['path'].endswith('.parquet')
    }
    names = [Path(entry['path']).stem for entry in entries if entry['path'].endswith('.parquet')]
    return sorted(name.removeprefix('data-') for name in names)


def validate_source_columns(columns: set[str]) -> None:
    """Fail with the source contract difference instead of a remote SQL error."""
    missing = sorted(SOURCE_COLUMNS - columns)
    if missing:
        raise RuntimeError(
            f'Hugging Face source schema {SOURCE_SCHEMA_VERSION} is missing: '
            + ', '.join(missing)
        )


def with_source_retries[T](read: Callable[[], T], label: str) -> T | None:
    """Run one remote read, backing off while Hugging Face answers 429.

    Returns None once every attempt has failed, so each caller can stop in the
    way its own context needs.
    """
    for attempt in range(SOURCE_READ_ATTEMPTS):
        try:
            return read()
        except duckdb.HTTPException as error:
            pause = min(60, 25 * (attempt + 1))
            print(f'  {label} retry {attempt + 1} ({error}), waiting {pause}s', flush=True)
            time.sleep(pause)
    return None


def validate_source_schema(
        con: duckdb.DuckDBPyConnection, revision: str, month: str) -> None:
    """Validate the newest monthly file against the columns the build consumes."""
    query = f"DESCRIBE SELECT * FROM '{source_file(revision, month)}'"
    rows = with_source_retries(lambda: con.execute(query).fetchall(), 'schema')
    if rows is None:
        raise RuntimeError('Hugging Face source schema could not be read after six attempts')
    validate_source_columns({str(row[0]) for row in rows})


def connect_workspace() -> duckdb.DuckDBPyConnection:
    """Open the file-backed DuckDB the whole window is aggregated in.

    The table used to live in memory, and that stopped fitting on 2026-09-03:
    since 2025-11 the upstream months carry ~5,300 stations instead of 131 and
    weigh ~600 MB each, so eight of them pushed the in-memory `stops` table past
    the GitHub runner's 10.7 GiB and DuckDB died with `failed to offload data
    block` - an in-memory database has nowhere to spill. A database file on
    disk plus an explicit temp directory gives it that place, and the memory
    limit keeps the working set under what the runner has (16 GB, ~14 GB free
    disk). Both paths sit under the git-ignored `tmp/`; the workspace is
    recreated on every run, so a previous run's table can never leak into the
    next window.
    """
    WORKSPACE.mkdir(parents=True, exist_ok=True)
    database = WORKSPACE / 'window.duckdb'
    if not REUSE_WINDOW:
        for stale in (database, database.with_suffix('.duckdb.wal')):
            stale.unlink(missing_ok=True)
    con = duckdb.connect(str(database))
    con.execute(f"SET temp_directory = '{WORKSPACE / 'spill'}'")
    con.execute(f"SET memory_limit = '{MEMORY_LIMIT}'")
    configure_duckdb(con)
    # Insertion order carries no meaning here: every consumer groups or windows
    # by explicit keys. Releasing it lets DuckDB stream the inserts and spill
    # instead of buffering whole months to keep their row order.
    con.execute('SET preserve_insertion_order = false')
    con.execute('INSTALL httpfs; LOAD httpfs;')
    return con


def create_stops_table(con: duckdb.DuckDBPyConnection) -> None:
    """Create the shared, normalized stop table used by both artifacts.

    Only the columns a later query reads are kept. `xml_station_name`,
    `final_destination_station` and `train_line_ride_id` used to ride along
    unread and cost a third of the table's width - width that was part of the
    memory failure `connect_workspace` explains.
    """
    con.execute("""CREATE TABLE stops (
                    station_name VARCHAR, eva VARCHAR,
                    train_type VARCHAR, train_number VARCHAR, ar_delay INT, dp_delay INT,
                    is_canceled BOOLEAN, ar_time TIMESTAMP, has_arrival BOOLEAN,
                    has_departure BOOLEAN, train_line_station_num INTEGER,
                    train_run_id VARCHAR)""")


def load(con: duckdb.DuckDBPyConnection, months: list[str], revision: str) -> None:
    # `has_arrival` / `has_departure` are carried explicitly rather than inferred
    # from a null delay: a stop can have a PLANNED arrival and no change time,
    # which is a stop that ran with no realtime update, not a stop with no
    # arrival. Conflating the two is how the defect below got in.
    create_stops_table(con)
    for month in months:
        insert = f"""INSERT INTO stops SELECT
                    station_name, eva, train_type, train_number,
                    date_diff('minute', arrival_planned_time, arrival_change_time),
                    date_diff('minute', departure_planned_time, departure_change_time),
                    arrival_is_canceled OR departure_is_canceled,
                    arrival_planned_time,
                    arrival_planned_time IS NOT NULL,
                    departure_planned_time IS NOT NULL,
                    train_line_station_num,
                    regexp_replace(id, '-[0-9]+$', '')
                    FROM '{source_file(revision, month)}'"""
        if with_source_retries(lambda query=insert: con.execute(query), month) is None:
            sys.exit(f'{month} could not be read after six attempts')
        print(f'  {month} ok', flush=True)


def partitioned_rows(con: duckdb.DuckDBPyConnection, query: str, group_key: str) -> list[tuple]:
    """Keep complete groups together so exact quantiles have bounded state."""
    return partitioned_rows_in(con, query, group_key, feature_partition_count())


def build_site_data(
        con: duckdb.DuckDBPyConnection, months: list[str], source_revision: str
) -> tuple[
    dict[str, object],
    dict[str, object],
    dict[str, dict[str, object]],
    dict[str, object],
]:
    """Build the readable, indexable rail statistics used by the website.

    `build_delay_table_site` holds the builders; this binds the partition count
    the guarded run's resources allow and the window's newest complete day.
    """
    latest_date = latest_complete_date(con, LONG_DISTANCE_SQL)
    return build_site_data_in(
        con, months, source_revision, feature_partition_count(), latest_date)


def build_stop_data(
        con: duckdb.DuckDBPyConnection,
        metadata: dict[str, object],
        stations: list[dict[str, object]],
        station_by_eva: dict[str, dict[str, object]],
        train_by_key: dict[tuple[str, str], dict[str, object]],
) -> dict[str, object]:
    """The ordered-stop artifact, split into train-number groups the guarded
    run's resources allow; see `build_delay_table_site.build_stop_data`."""
    return build_stop_data_in(
        con, metadata, stations, StopLookups(station_by_eva, train_by_key), feature_partition_count())


def aggregate(con: duckdb.DuckDBPyConnection, key_sql: str, where: str) -> list[Row]:
    """One season layer: `key_sql` names the row key beside the station.

    The value order is FIELDS' order, and the unit test asserts the TypeScript
    side carries the same list.
    """
    # ⛔ Each figure is measured over the population it describes, and getting
    # that wrong was a real, shipped defect.
    #
    # Until 2026-08-13 every arrival figure was averaged over ALL stops in the
    # group, including a train's ORIGIN, which has no arrival at all. Those stops
    # scored as "not punctual" and counted in `beobachtungen`, so a train with
    # many origin stops read far worse than it is. Measured by
    # `scripts/check-delay-table.py`: `8010205/IC1934` shipped 53 % punctual
    # against a recomputed 80 %, on n 30 against 20 stops that actually have an
    # arrival; `8000105/ICE120` shipped an arrival row for a station where it has
    # no arrivals whatsoever.
    #
    # So ONE population per figure, and `beobachtungen` counts exactly the
    # population the headline figures rest on: stops that have a planned arrival,
    # carry a realtime value for it, and were not cancelled. A stop with a
    # planned arrival and no realtime update is EXCLUDED rather than scored as
    # late - nobody observed it, which is the same distinction the tracked-journey
    # feature makes between "not recorded" and "on time".
    #
    # The cancellation rate is the one figure over ALL stops, because that is the
    # population it is about.
    return partitioned_rows(con, f"""
        SELECT eva, {key_sql} AS row_key,
            {PUNCTUALITY_SQL},
            CAST(coalesce(quantile_cont(ar_delay, 0.9)
                FILTER (WHERE {MEASURED_ARRIVAL}), 0) AS INT),
            CAST(coalesce(median(ar_delay) FILTER (WHERE {MEASURED_ARRIVAL}), 0) AS INT),
            round(coalesce(100.0 * avg(CASE WHEN dp_delay < {PUNCTUAL_UNDER_MINUTES} THEN 1 ELSE 0 END)
                FILTER (WHERE has_departure AND dp_delay IS NOT NULL AND NOT is_canceled), 0))::INT,
            round(100.0 * avg(CASE WHEN is_canceled THEN 1 ELSE 0 END))::INT,
            {OBSERVATIONS_SQL}
        FROM stops WHERE {where} AND /* partition */
        GROUP BY ALL HAVING {OBSERVATIONS_SQL} >= {MIN_OBSERVATIONS}
    """, 'eva')


def aggregate_recent(con: duckdb.DuckDBPyConnection, key_sql: str, where: str) -> list[Row]:
    """The same layer over the last RECENT_DAYS days, in RECENT_FIELDS' order.

    Use complete calendar days, matching the website's recent window. A lone
    arrival after midnight in a monthly file must not become a whole extra day.

    A cancelled stop is excluded from the median - it has no arrival to be late -
    but stays in `count(*)`, so `beobachtungen` keeps meaning "stops observed".
    """
    before = recent_window_end(con)
    return partitioned_rows(con, f"""
        SELECT eva, {key_sql} AS row_key,
            CAST(coalesce(median(ar_delay) FILTER (WHERE {MEASURED_ARRIVAL}), 0) AS INT),
            {PUNCTUALITY_SQL},
            {OBSERVATIONS_SQL}
        FROM stops
        WHERE {where} AND /* partition */
            AND ar_time >= DATE '{before}' - INTERVAL {RECENT_DAYS} DAY
            AND ar_time < DATE '{before}'
        GROUP BY ALL HAVING {OBSERVATIONS_SQL} >= {RECENT_MIN_OBSERVATIONS}
    """, 'eva')


def diverging(recent: list[Row], season: list[Row]) -> list[Row]:
    """Only the recent rows that disagree with their season row.

    A row that agrees says nothing the season layer does not already say, and the
    table has a 700 KB ceiling. Its absence is therefore meaningful - the app
    reads it as "the last 30 days look like the season" and shows the season
    figure - which is why this filters rather than rounds.

    A recent row with NO season row is dropped too. It would be a train seen
    10-29 times in 30 days and never enough over the season, so the app would
    have a lateness figure for it but no p90 and no cancellation rate, and the
    score could not be computed - a half-known row is the state this table's
    whole design exists to avoid.
    """
    # FIELDS index 0 is ankunftPuenktlich, index 2 is ankunftMedian.
    base = {(eva, key): (values[0], values[2]) for eva, key, *values in season}
    out: list[Row] = []
    for eva, key, *values in recent:
        median, punctual = values[0], values[1]
        anchor = base.get((eva, key))
        if anchor is None:
            continue
        if (abs(punctual - anchor[0]) >= RECENT_DIFF_POINTS
                or abs(median - anchor[1]) >= RECENT_DIFF_MINUTES):
            out.append((eva, key, *values))
    return out


def nest(rows: list[Row]) -> dict[str, dict[str, str]]:
    """Station -> row key -> packed values.

    EVA numbers lose their leading zeros here: the open dataset zero-pads to
    eight digits and DB's fare API does not, so the app's lookup strips them too.
    """
    out: dict[str, dict[str, str]] = {}
    for eva, row_key, *values in rows:
        out.setdefault(eva.lstrip('0'), {})[row_key] = '.'.join(base36(v) for v in values)
    return out


def latest_complete_date(con: duckdb.DuckDBPyConnection, where: str) -> date:
    """Newest day whose arrival count is at least 10% of the window's peak.

    Monthly files can contain one night train ending after midnight on the
    first day of the next month. Treating that spillover as a whole day made a
    `100 %, n = 1` point lead the public 30-day chart. The relative floor keeps
    small synthetic datasets testable and rejects only clearly partial tails.
    """
    row = con.execute(f"""
        WITH daily AS (
            SELECT ar_time::DATE AS day,
                {OBSERVATIONS_SQL} AS observations
            FROM stops
            WHERE {where} AND ar_time IS NOT NULL
            GROUP BY day
        ), ranked AS (
            SELECT day, observations, max(observations) OVER () AS peak
            FROM daily
        )
        SELECT max(day) FROM ranked
        WHERE observations >= greatest(1, ceil(peak * 0.1))
    """).fetchone()
    if row is None or row[0] is None:
        raise RuntimeError('no complete day in website rail data')
    return row[0]


def recent_window_end(con: duckdb.DuckDBPyConnection) -> date:
    """Exclusive upper bound of the app/site window of complete days."""
    return latest_complete_date(con, LONG_DISTANCE_SQL) + timedelta(days=1)


def compact_json(data: object, *, ensure_ascii: bool = False) -> str:
    return json.dumps(data, ensure_ascii=ensure_ascii, separators=(',', ':'))


def window_months(today: date, change: date, source_revision: str) -> list[str]:
    # December is half old timetable and half new, so the window starts in
    # January - the first month that is entirely under the current one.
    first_month = f'{change.year + 1:04d}-01'
    current_month = today.strftime('%Y-%m')
    months = [
        month for month in available_months(source_revision)
        if first_month <= month < current_month
    ]
    if not months:
        sys.exit(f'no monthly files at or after {first_month}')
    return months


def load_window(con: duckdb.DuckDBPyConnection, months: list[str], source_revision: str) -> None:
    if REUSE_WINDOW and con.execute(
            "SELECT count(*) FROM duckdb_tables() WHERE table_name = 'stops'").fetchone()[0]:
        print('DELAY_TABLE_REUSE=1: keeping the stop table already in the workspace')
        return
    validate_source_schema(con, source_revision, months[-1])
    load(con, months, source_revision)


def regional_only(nested: dict[str, dict[str, str]]) -> dict[str, str]:
    """Regional rows are keyed by station alone; drop the constant row key."""
    return {eva: rows['*'] for eva, rows in nested.items()}


def write_app_table(
        con: duckdb.DuckDBPyConnection, months: list[str], source_revision: str) -> None:
    # Long distance only, and that is not a saving - it is the reachable set.
    # A regional leg's fare-API category never matches this key (decision 3), so
    # the ~10,700 regional rows this used to write could not be looked up by
    # anything and cost about 280 KB.
    train_rows = aggregate(con, 'train_type || train_number', LONG_DISTANCE_SQL)
    base_rows = aggregate(con, 'train_type', LONG_DISTANCE_SQL)
    # Keyed by station alone, so the row key is a constant. See decision 3.
    regional_rows = aggregate(con, "'*'", REGIONAL_SQL)

    recent_trains = diverging(
        aggregate_recent(con, 'train_type || train_number', LONG_DISTANCE_SQL), train_rows)
    recent_base = diverging(
        aggregate_recent(con, 'train_type', LONG_DISTANCE_SQL), base_rows)
    recent_regional = diverging(
        aggregate_recent(con, "'*'", REGIONAL_SQL), regional_rows)

    trains, base, regional = nest(train_rows), nest(base_rows), nest(regional_rows)
    recent_until = recent_window_end(con)

    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(compact_json({
        'von': months[0],
        'bis': months[-1],
        'quelle': SOURCE_ATTRIBUTION,
        'lizenz': SOURCE_LICENSE,
        'sourceRevision': source_revision,
        'sourceSchemaVersion': SOURCE_SCHEMA_VERSION,
        'minBeobachtungen': MIN_OBSERVATIONS,
        'puenktlichUnterMinuten': PUNCTUAL_UNDER_MINUTES,
        'felder': list(FIELDS),
        'zuege': trains,
        'basis': base,
        'nahverkehr': regional_only(regional),
        # The recent window. Only rows that DISAGREE with the season layer are
        # here (see `diverging`), so a lookup that misses falls back to the
        # season row rather than to nothing.
        'aktuell': {
            'tage': RECENT_DAYS,
            'bis': str(recent_until),
            'minBeobachtungen': RECENT_MIN_OBSERVATIONS,
            'felder': list(RECENT_FIELDS),
            'zuege': nest(recent_trains),
            'basis': nest(recent_base),
            'nahverkehr': regional_only(nest(recent_regional)),
        },
    }, ensure_ascii=True), encoding='utf8')

    print(
        f'{OUT}: {len(train_rows):,} train rows, {len(base_rows):,} base rows, '
        f'{len(regional_rows):,} regional stations, {len(base):,} stations'
    )
    print(
        f'  aktuell ({RECENT_DAYS}d bis {recent_until}, n >= {RECENT_MIN_OBSERVATIONS}): '
        f'{len(recent_trains):,} train rows, {len(recent_base):,} base rows, '
        f'{len(recent_regional):,} regional stations - only those disagreeing '
        f'by >= {RECENT_DIFF_POINTS} points or >= {RECENT_DIFF_MINUTES} min'
    )
    print(f'  {OUT.stat().st_size / 1024:.0f} KB (ceiling: 700 KB as a built chunk)')


def write_site_data(
        con: duckdb.DuckDBPyConnection, months: list[str], source_revision: str) -> None:
    site_data, station_data, station_details, stop_data = build_site_data(
        con, months, source_revision)
    SITE_OUT.parent.mkdir(parents=True, exist_ok=True)
    SITE_OUT.write_text(compact_json(site_data), encoding='utf8')
    SITE_STATIONS_OUT.write_text(compact_json(pack_station_index(station_data)), encoding='utf8')
    SITE_STATION_DETAILS_OUT.mkdir(parents=True, exist_ok=True)
    for old_shard in SITE_STATION_DETAILS_OUT.glob(JSON_GLOB):
        old_shard.unlink()
    for shard, details in station_details.items():
        (SITE_STATION_DETAILS_OUT / f'{shard}.json').write_text(
            compact_json(details), encoding='utf8')
    SITE_STOPS_OUT.write_text(compact_json(stop_data), encoding='utf8')

    print(f'  {SITE_OUT}: {SITE_OUT.stat().st_size / 1024:.0f} KB')
    print(
        f'  {SITE_STATIONS_OUT}: {SITE_STATIONS_OUT.stat().st_size / 1024:.0f} KB, '
        f'{len(station_data["stations"]):,} stations'
    )
    shard_sizes = [path.stat().st_size for path in SITE_STATION_DETAILS_OUT.glob(JSON_GLOB)]
    print(
        f'  {SITE_STATION_DETAILS_OUT}: {sum(shard_sizes) / 1024:.0f} KB total, '
        f'{max(shard_sizes, default=0) / 1024:.0f} KB largest shard'
    )
    halts = stop_data['halte']
    arrivals = stop_data['ankuenfte']
    if not (isinstance(halts, dict) and isinstance(arrivals, dict)):
        raise TypeError('stop data must map trains to halts and arrivals')
    print(
        f'  {SITE_STOPS_OUT}: {SITE_STOPS_OUT.stat().st_size / 1024:.0f} KB, '
        f'{len(halts):,} trains with an ordered stop list, '
        f'{sum(len(rows) for rows in arrivals.values()):,} per-stop arrival rows'
    )


def main() -> None:
    require_guarded_run()
    argparse.ArgumentParser(description=__doc__).parse_args()
    today = date.today()
    change = timetable_change(today)
    source_revision = resolve_source_revision()
    months = window_months(today, change, source_revision)

    print(f'Hugging Face revision {source_revision}')
    print(f'Fahrplanwechsel {change}, reading {len(months)} months from {months[0]}')
    con = connect_workspace()
    load_window(con, months, source_revision)
    write_app_table(con, months, source_revision)
    write_site_data(con, months, source_revision)


if __name__ == '__main__':
    main()
