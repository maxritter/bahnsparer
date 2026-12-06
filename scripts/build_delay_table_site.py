"""The website artifacts `build-delay-table.py` writes beside the app table.

The long-distance train/route artifact, all-station index, sharded station
details and stop-order artifact are built here from the same `stops` table and
the same measurement definitions as the app table.
"""

import re
import unicodedata
from collections.abc import Callable
from datetime import date, timedelta
from typing import NamedTuple

import duckdb

try:
    from build_delay_table_measure import (
        LONG_DISTANCE_SQL, MIN_OBSERVATIONS, PUNCTUAL_UNDER_MINUTES, RECENT_DAYS, SOURCE_ATTRIBUTION,
        SOURCE_LICENSE, SOURCE_SCHEMA_VERSION, Sql, metric, partitioned_rows, render_sql,
    )
except ModuleNotFoundError:
    from scripts.build_delay_table_measure import (
        LONG_DISTANCE_SQL, MIN_OBSERVATIONS, PUNCTUAL_UNDER_MINUTES, RECENT_DAYS, SOURCE_ATTRIBUTION,
        SOURCE_LICENSE, SOURCE_SCHEMA_VERSION, Sql, metric, partitioned_rows, render_sql,
    )

# Station names and headline figures stay in one searchable index. The 30-day
# series and service lists are split so opening one station never sends every
# station's details to the browser.
STATION_DETAIL_SHARDS = 64
STATION_TREND_DAYS = 30
STATION_SERVICE_LIMIT = 16


def slugify(value: str) -> str:
    """Create a stable German-language path segment."""
    translated = value.lower().translate(str.maketrans({
        'ä': 'ae', 'ö': 'oe', 'ü': 'ue', 'ß': 'ss',
    }))
    ascii_value = unicodedata.normalize('NFKD', translated).encode('ascii', 'ignore').decode()
    return re.sub(r'[^a-z0-9]+', '-', ascii_value).strip('-')


def station_detail_shard(slug: str) -> str:
    """Stable two-digit shard shared with `site/src/lib/rail-stations.ts`."""
    value = 2166136261
    for byte in slug.encode('ascii'):
        value = ((value ^ byte) * 16777619) & 0xffffffff
    return f'{value % STATION_DETAIL_SHARDS:02d}'


def unique_slug(base_slug: str, used: set[str]) -> str:
    """Return `base_slug`, or the first free `-2`, `-3`... variant, and reserve it."""
    slug = base_slug
    suffix = 2
    while slug in used:
        slug = f'{base_slug}-{suffix}'
        suffix += 1
    used.add(slug)
    return slug


def build_stations(
        con: duckdb.DuckDBPyConnection, partitions: int,
) -> tuple[list[dict[str, object]], dict[str, dict[str, object]]]:
    """Every rail station with enough measured arrivals, ordered by name."""
    station_rows = partitioned_rows(con, render_sql("""
        SELECT station_name AS name,
            {METRIC_SQL},
            count(DISTINCT train_type || ':' || train_number)
        FROM stops
        WHERE /* partition */ AND {RAIL_SERVICE_SQL} AND station_name IS NOT NULL AND train_number IS NOT NULL
        GROUP BY station_name
        HAVING {OBSERVATIONS_SQL} >= {MIN_OBSERVATIONS}
        ORDER BY lower(name)
    """, MIN_OBSERVATIONS=MIN_OBSERVATIONS), 'station_name', partitions)
    station_rows.sort(key=lambda row: row[0].lower())

    stations: list[dict[str, object]] = []
    station_by_name: dict[str, dict[str, object]] = {}
    used_station_slugs: set[str] = set()
    for name, *values in station_rows:
        station = {
            'slug': unique_slug(slugify(name), used_station_slugs),
            'name': name,
            **metric(tuple(values[:6])),
            'serviceCount': values[6],
            'trains': [],
        }
        stations.append(station)
        station_by_name[name] = station
    return stations, station_by_name


def stations_by_eva(
        con: duckdb.DuckDBPyConnection, station_by_name: dict[str, dict[str, object]],
) -> dict[str, dict[str, object]]:
    """Map each EVA to the station its most recent stop was published under."""
    rows = con.execute(render_sql("""
        SELECT eva, first(station_name ORDER BY ar_time DESC) AS name
        FROM stops
        WHERE {RAIL_SERVICE_SQL} AND station_name IS NOT NULL
        GROUP BY eva
    """)).fetchall()
    return {eva: station_by_name[name] for eva, name in rows if name in station_by_name}


def create_ride_ends_view(con: duckdb.DuckDBPyConnection) -> None:
    """One row per long-distance run: its last stop, carrying its first stop."""
    con.execute(render_sql("""
        CREATE OR REPLACE TEMP VIEW ride_ends AS
        SELECT train_type, train_number, train_run_id,
            first_value(station_name) OVER ride AS origin_name,
            first_value(eva) OVER ride AS origin_eva,
            station_name AS destination_name, eva AS destination_eva,
            ar_delay, is_canceled, has_arrival, ar_time
        FROM stops
        WHERE {LONG_DISTANCE_SQL} AND train_run_id IS NOT NULL
            AND train_line_station_num IS NOT NULL
        WINDOW ride AS (
            PARTITION BY train_type, train_number, train_run_id
            ORDER BY train_line_station_num
            ROWS BETWEEN UNBOUNDED PRECEDING AND UNBOUNDED FOLLOWING
        )
        QUALIFY row_number() OVER (
            PARTITION BY train_type, train_number, train_run_id
            ORDER BY train_line_station_num DESC
        ) = 1
    """))


def representative_routes(
        con: duckdb.DuckDBPyConnection,
) -> dict[tuple[str, str], tuple[str, str, str, str]]:
    """The origin and destination most runs of each train number had."""
    rows = con.execute("""
        WITH grouped AS (
            SELECT train_type, train_number, origin_name, origin_eva,
                destination_name, destination_eva, count(*) AS rides
            FROM ride_ends GROUP BY ALL
        )
        SELECT * FROM grouped
        QUALIFY row_number() OVER (
            PARTITION BY train_type, train_number
            ORDER BY rides DESC, origin_name, destination_name
        ) = 1
    """).fetchall()
    return {
        (train_type, train_number): (origin_name, origin_eva, destination_name, destination_eva)
        for train_type, train_number, origin_name, origin_eva, destination_name, destination_eva, _
        in rows
    }


def station_link(
        name: str | None, eva: str | None, station_by_eva: dict[str, dict[str, object]],
) -> dict[str, object] | None:
    if eva not in station_by_eva:
        return None
    return {'name': name, 'slug': station_by_eva[eva]['slug']}


def route_name(origin_name: str | None, destination_name: str | None) -> str | None:
    if not (origin_name and destination_name):
        return None
    return f'{origin_name} \u2013 {destination_name}'


def train_sort_key(train: dict[str, object]) -> tuple[str, tuple[int, int, str]]:
    # The second element is tagged, not bare: a key mixing `int` and `str`
    # raises TypeError as soon as one category holds both a numeric and a
    # non-numeric train number, which would stop the monthly data job outright.
    # Tagging compares the tag first, so the two kinds never meet.
    number = str(train['number'])
    if number.isdigit():
        return str(train['category']), (0, int(number), '')
    return str(train['category']), (1, 0, number)


def build_trains(
        con: duckdb.DuckDBPyConnection, station_by_eva: dict[str, dict[str, object]],
) -> tuple[list[dict[str, object]], dict[tuple[str, str], dict[str, object]]]:
    """Every long-distance train number with enough measured arrivals."""
    routes_by_train = representative_routes(con)
    train_rows = con.execute(render_sql("""
        SELECT train_type, train_number,
            {METRIC_SQL},
            count(DISTINCT eva)
        FROM stops WHERE {LONG_DISTANCE_SQL}
        GROUP BY train_type, train_number
        HAVING {OBSERVATIONS_SQL} >= {MIN_OBSERVATIONS}
    """, MIN_OBSERVATIONS=MIN_OBSERVATIONS)).fetchall()

    trains: list[dict[str, object]] = []
    train_by_key: dict[tuple[str, str], dict[str, object]] = {}
    for train_type, train_number, *values in train_rows:
        origin_name, origin_eva, destination_name, destination_eva = routes_by_train.get(
            (train_type, train_number), (None, None, None, None))
        train = {
            'slug': slugify(f'{train_type}-{train_number}'),
            'name': f'{train_type} {train_number}',
            'category': train_type,
            'number': train_number,
            **metric(tuple(values[:6])),
            'stationCount': values[6],
            'route': route_name(origin_name, destination_name),
            'origin': station_link(origin_name, origin_eva, station_by_eva),
            'destination': station_link(destination_name, destination_eva, station_by_eva),
        }
        trains.append(train)
        train_by_key[(train_type, train_number)] = train
    trains.sort(key=train_sort_key)
    return trains, train_by_key


def link_station_trains(
        con: duckdb.DuckDBPyConnection,
        station_by_eva: dict[str, dict[str, object]],
        train_by_key: dict[tuple[str, str], dict[str, object]],
) -> None:
    """List on each station the slugs of the measured trains that call there."""
    rows = con.execute(render_sql("""
        SELECT DISTINCT eva, train_type, train_number FROM stops
        WHERE {LONG_DISTANCE_SQL} ORDER BY eva, train_type, train_number
    """)).fetchall()
    for eva, train_type, train_number in rows:
        station = station_by_eva.get(eva)
        train = train_by_key.get((train_type, train_number))
        if station and train and train['slug'] not in station['trains']:
            station['trains'].append(train['slug'])


def trains_by_route(
        con: duckdb.DuckDBPyConnection, train_by_key: dict[tuple[str, str], dict[str, object]],
) -> dict[tuple[str, str], list[str]]:
    route_train_rows = con.execute("""
        SELECT DISTINCT origin_name, destination_name, train_type, train_number
        FROM ride_ends ORDER BY origin_name, destination_name, train_type, train_number
    """).fetchall()
    route_trains: dict[tuple[str, str], list[str]] = {}
    for origin_name, destination_name, train_type, train_number in route_train_rows:
        train = train_by_key.get((train_type, train_number))
        if train:
            route_trains.setdefault((origin_name, destination_name), []).append(str(train['slug']))
    return route_trains


def build_routes(
        con: duckdb.DuckDBPyConnection,
        station_by_name: dict[str, dict[str, object]],
        train_by_key: dict[tuple[str, str], dict[str, object]],
) -> list[dict[str, object]]:
    """Whole long-distance runs, keyed by their first and last stop."""
    route_rows = con.execute(render_sql("""
        SELECT origin_name, destination_name,
            {METRIC_SQL}
        FROM ride_ends
        GROUP BY origin_name, destination_name
        HAVING {OBSERVATIONS_SQL} >= {MIN_OBSERVATIONS}
        ORDER BY lower(origin_name), lower(destination_name)
    """, MIN_OBSERVATIONS=MIN_OBSERVATIONS)).fetchall()
    route_trains = trains_by_route(con, train_by_key)

    routes: list[dict[str, object]] = []
    used_route_slugs: set[str] = set()
    for origin_name, destination_name, *values in route_rows:
        routes.append({
            'slug': unique_slug(slugify(f'{origin_name}-{destination_name}'), used_route_slugs),
            'name': f'{origin_name} \u2013 {destination_name}',
            'origin': {
                'name': origin_name,
                'slug': station_by_name.get(origin_name, {}).get('slug'),
            },
            'destination': {
                'name': destination_name,
                'slug': station_by_name.get(destination_name, {}).get('slug'),
            },
            **metric(tuple(values)),
            'trains': route_trains.get((origin_name, destination_name), []),
        })
    return routes


def rows_by_known_station(
        rows: list[tuple],
        station_by_name: dict[str, dict[str, object]],
        entry: Callable[[list[object]], list[object]],
) -> dict[str, list[list[object]]]:
    """Group `(station_name, *values)` rows under the stations the site lists."""
    grouped: dict[str, list[list[object]]] = {}
    for name, *values in rows:
        if name in station_by_name:
            grouped.setdefault(name, []).append(entry(values))
    return grouped


def service_entry(values: list[object]) -> list[object]:
    train_type, train_number, punctuality, observations = values
    return [f'{train_type} {train_number}', punctuality, observations]


def build_station_details(
        con: duckdb.DuckDBPyConnection,
        station_by_name: dict[str, dict[str, object]],
        recent_from: date,
        latest_date: date,
) -> dict[str, dict[str, object]]:
    """The 30-day series and busiest services per station, sharded by slug."""
    daily_rows = con.execute(render_sql("""
        SELECT station_name, strftime(ar_time, '%Y-%m-%d') AS day,
            {DAILY_METRIC_SQL}
        FROM stops
        WHERE ar_time::DATE BETWEEN DATE '{recent_from}' AND DATE '{latest_date}'
            AND {RAIL_SERVICE_SQL}
            AND station_name IS NOT NULL
        GROUP BY station_name, day
        HAVING {OBSERVATIONS_SQL} > 0
        ORDER BY station_name, day
    """, recent_from=recent_from, latest_date=latest_date)).fetchall()
    daily_by_name = rows_by_known_station(daily_rows, station_by_name, list)

    service_rows = con.execute(render_sql("""
        WITH measured AS (
            SELECT station_name, train_type, train_number,
                {PUNCTUALITY_SQL} AS punctuality,
                {OBSERVATIONS_SQL} AS observations
            FROM stops
            WHERE station_name IS NOT NULL AND {RAIL_SERVICE_SQL} AND train_number IS NOT NULL
            GROUP BY station_name, train_type, train_number
            HAVING observations > 0
        )
        SELECT station_name, train_type, train_number, punctuality, observations
        FROM measured
        QUALIFY row_number() OVER (
            PARTITION BY station_name
            ORDER BY observations DESC, train_type, train_number
        ) <= {STATION_SERVICE_LIMIT}
        ORDER BY station_name, observations DESC, train_type, train_number
    """, STATION_SERVICE_LIMIT=STATION_SERVICE_LIMIT)).fetchall()
    services_by_name = rows_by_known_station(service_rows, station_by_name, service_entry)

    station_details: dict[str, dict[str, object]] = {
        f'{index:02d}': {} for index in range(STATION_DETAIL_SHARDS)
    }
    for name, station in station_by_name.items():
        slug = str(station['slug'])
        station_details[station_detail_shard(slug)][slug] = {
            'tage': daily_by_name.get(name, []),
            'zuege': services_by_name.get(name, []),
        }
    return station_details


def build_reports(con: duckdb.DuckDBPyConnection, months: list[str]) -> list[dict[str, object]]:
    """One long-distance figure set per month of the window, newest first."""
    report_rows = con.execute(render_sql("""
        SELECT strftime(ar_time, '%Y-%m') AS month,
            {METRIC_SQL}
        FROM stops WHERE {LONG_DISTANCE_SQL} AND ar_time IS NOT NULL
            AND strftime(ar_time, '%Y-%m') IN ({report_months})
        GROUP BY month HAVING {OBSERVATIONS_SQL} > 0
        ORDER BY month DESC
    """, report_months=list(months))).fetchall()
    return [{'slug': month, **metric(tuple(values))} for month, *values in report_rows]


def network_metric(con: duckdb.DuckDBPyConnection, where: str) -> dict[str, int]:
    """The six `metric` figures over every stop matching `where`.

    `where` is a trusted SQL predicate written by the caller, such as
    `LONG_DISTANCE_SQL` or a `render_sql` result; a plain string works as it
    does for `aggregate`. It is inserted verbatim, so never pass outside input.
    """
    row = con.execute(render_sql("""
        SELECT
            {PUNCTUALITY_SQL},
            CAST(coalesce(median(ar_delay) FILTER (WHERE {MEASURED_ARRIVAL}), 0) AS INT),
            CAST(coalesce(quantile_cont(ar_delay, 0.9)
                FILTER (WHERE {MEASURED_ARRIVAL}), 0) AS INT),
            {CANCELLATION_RATE_SQL},
            {OBSERVATIONS_SQL},
            {CANCELLATION_OBSERVATIONS_SQL}
        FROM stops WHERE {where}
    """, where=Sql(where))).fetchone()
    return metric(row)


def build_network(
        con: duckdb.DuckDBPyConnection, recent_from: date, latest_date: date,
) -> dict[str, object]:
    """The long-distance network's season, recent and per-day figures."""
    recent_where = render_sql(
        "{LONG_DISTANCE_SQL} AND ar_time::DATE BETWEEN DATE '{recent_from}' "
        "AND DATE '{latest_date}'",
        recent_from=recent_from, latest_date=latest_date)
    season = network_metric(con, LONG_DISTANCE_SQL)
    recent = network_metric(con, recent_where)
    network_daily_rows = con.execute(render_sql("""
        SELECT strftime(ar_time, '%Y-%m-%d') AS day,
            {DAILY_METRIC_SQL}
        FROM stops
        WHERE {LONG_DISTANCE_SQL}
            AND ar_time::DATE BETWEEN DATE '{recent_from}' AND DATE '{latest_date}'
        GROUP BY day
        HAVING {OBSERVATIONS_SQL} > 0
        ORDER BY day
    """, recent_from=recent_from, latest_date=latest_date)).fetchall()
    return {
        'season': season,
        'recent': recent,
        'daily': [[day, *values] for day, *values in network_daily_rows],
    }


def build_site_data(
        con: duckdb.DuckDBPyConnection,
        months: list[str],
        source_revision: str,
        partitions: int,
        latest_date: date,
) -> tuple[
    dict[str, object],
    dict[str, object],
    dict[str, dict[str, object]],
    dict[str, object],
]:
    """Build the readable, indexable rail statistics used by the website.

    The long-distance train/route artifact, all-station index, sharded station
    details and stop-order artifact are separate so each page loads only what
    it uses.
    """
    stations, station_by_name = build_stations(con, partitions)
    station_by_eva = stations_by_eva(con, station_by_name)
    create_ride_ends_view(con)
    trains, train_by_key = build_trains(con, station_by_eva)
    link_station_trains(con, station_by_eva, train_by_key)
    routes = build_routes(con, station_by_name, train_by_key)

    station_recent_from = latest_date - timedelta(days=STATION_TREND_DAYS - 1)
    station_details = build_station_details(
        con, station_by_name, station_recent_from, latest_date)
    reports = build_reports(con, months)
    network = build_network(con, station_recent_from, latest_date)
    metadata: dict[str, object] = {
        'von': months[0],
        'bis': months[-1],
        'recentDays': RECENT_DAYS,
        'recentTo': str(latest_date),
        'source': SOURCE_ATTRIBUTION,
        'license': SOURCE_LICENSE,
        'sourceRevision': source_revision,
        'sourceSchemaVersion': SOURCE_SCHEMA_VERSION,
        'minimumObservations': MIN_OBSERVATIONS,
        'punctualUnderMinutes': PUNCTUAL_UNDER_MINUTES,
    }
    site: dict[str, object] = {
        'metadata': metadata,
        'network': {
            **network,
            'trainCount': len(trains),
            'stationCount': len(stations),
            'routeCount': len(routes),
        },
        'trains': trains,
        'routes': routes,
        'reports': reports,
    }
    station_data: dict[str, object] = {
        'metadata': metadata,
        'stations': stations,
    }
    stop_data = build_stop_data(con, metadata, stations, StopLookups(station_by_eva, train_by_key), partitions)
    return site, station_data, station_details, stop_data


def ordered_stop_indexes(
        pattern: str,
        station_by_eva: dict[str, dict[str, object]],
        index_by_slug: dict[str, int],
) -> list[int]:
    """Station-list indexes of one run's `>`-joined EVA pattern, in calling order."""
    order: list[int] = []
    for eva in pattern.split('>'):
        station = station_by_eva.get(eva)
        if station is None:
            continue
        index = index_by_slug[str(station['slug'])]
        # One physical station can appear twice in a run (a loop, or a
        # re-entry after a reversal). The first call is the one a journey
        # from there would take.
        if index not in order:
            order.append(index)
    return order


def rows_by_train_partition(con: duckdb.DuckDBPyConnection, query: Sql, partitions: int) -> list[tuple]:
    """Run a stop-data query once per disjoint train-number group, merged in a
    stable order.

    Ordered string_agg, median and quantile are holistic aggregates that DuckDB
    keeps in memory rather than spilling, and eleven months overran the
    supervised working set in one pass. Every group of the stop-data queries
    belongs to one train number, so the partitions return the same rows as a
    single pass. Sorting by the first three columns keeps the written JSON
    reproducible; NULL keys sort first.
    """
    rows = partitioned_rows(con, query, 'train_number', partitions)
    return sorted(rows, key=lambda row: tuple('' if value is None else str(value) for value in row[:3]))


def build_halts(
        con: duckdb.DuckDBPyConnection,
        station_by_eva: dict[str, dict[str, object]],
        train_by_key: dict[tuple[str, str], dict[str, object]],
        index_by_slug: dict[str, int],
        partitions: int,
) -> dict[str, list[int]]:
    """Each measured train's modal stop order, as station-list indexes."""
    pattern_rows = rows_by_train_partition(con, render_sql("""
        WITH runs AS (
            SELECT train_type, train_number, train_run_id,
                string_agg(eva, '>' ORDER BY train_line_station_num) AS pattern
            FROM stops
            WHERE {LONG_DISTANCE_SQL} AND train_run_id IS NOT NULL
                AND train_line_station_num IS NOT NULL
                AND /* partition */
            GROUP BY train_type, train_number, train_run_id
        ), counted AS (
            SELECT train_type, train_number, pattern, count(*) AS rides
            FROM runs GROUP BY ALL
        )
        SELECT train_type, train_number, pattern FROM counted
        QUALIFY row_number() OVER (
            PARTITION BY train_type, train_number ORDER BY rides DESC, pattern
        ) = 1
    """), partitions)

    halts: dict[str, list[int]] = {}
    for train_type, train_number, pattern in pattern_rows:
        train = train_by_key.get((train_type, train_number))
        if train is None:
            continue
        order = ordered_stop_indexes(str(pattern), station_by_eva, index_by_slug)
        if len(order) >= 2:
            halts[str(train['slug'])] = order
    return halts


def build_arrivals(
        con: duckdb.DuckDBPyConnection,
        station_by_eva: dict[str, dict[str, object]],
        train_by_key: dict[tuple[str, str], dict[str, object]],
        index_by_slug: dict[str, int],
        partitions: int,
) -> dict[str, dict[str, list[int]]]:
    """Per train and stop: punctuality, median, p90 and observations."""
    arrival_rows = rows_by_train_partition(con, render_sql("""
        SELECT train_type, train_number, eva,
            {PUNCTUALITY_SQL},
            {MEDIAN_DELAY_SQL},
            {P90_DELAY_SQL},
            {OBSERVATIONS_SQL}
        FROM stops WHERE {LONG_DISTANCE_SQL} AND /* partition */
        GROUP BY train_type, train_number, eva
        HAVING {OBSERVATIONS_SQL} >= {MIN_OBSERVATIONS}
    """, MIN_OBSERVATIONS=MIN_OBSERVATIONS), partitions)

    arrivals: dict[str, dict[str, list[int]]] = {}
    for train_type, train_number, eva, *values in arrival_rows:
        train = train_by_key.get((train_type, train_number))
        station = station_by_eva.get(eva)
        if train is None or station is None:
            continue
        index = index_by_slug[str(station['slug'])]
        arrivals.setdefault(str(train['slug']), {})[str(index)] = [int(value) for value in values]
    return arrivals


class StopLookups(NamedTuple):
    """The station and train lookups the stop-order artifact resolves rows against."""

    station_by_eva: dict[str, dict[str, object]]
    train_by_key: dict[tuple[str, str], dict[str, object]]


def build_stop_data(
        con: duckdb.DuckDBPyConnection,
        metadata: dict[str, object],
        stations: list[dict[str, object]],
        lookups: StopLookups,
        partitions: int,
) -> dict[str, object]:
    """Build the second website artifact: where each train stops, in order, and
    how punctually it arrives at each of those stops.

    Why this is separate from `rail-data.json`: the origin-to-destination check
    is the only reader, and the four directory pages already load 884 KB. A
    second file keeps their chunk where it is and is fetched only when someone
    actually asks "Wuerzburg to Frankfurt".

    Why it is needed at all: `routes` holds whole runs, keyed by first and last
    stop, so an intermediate station cannot be found in it - there is no
    Wuerzburg route, because no measured long-distance train starts or ends
    there. Without the ordered stop list the site can only say "these trains
    call at both stations" and cannot tell A-to-B from B-to-A. With it, the
    answer is the one a traveller asked for: the arrival punctuality of those
    trains AT THE DESTINATION.

    Two deliberate limits:

    1. **The modal run wins.** A train number does not always take the same
        path; the pattern most of its runs followed is the one written. A rare
        diversion therefore does not add stations the train usually misses.
    2. **A stop under `MIN_OBSERVATIONS` has no arrival row.** The station is
        still in the ordered list - the train does call there - but the site has
        no figure to show for it and says so, rather than borrowing the train's
        whole-run average.
    """
    index_by_slug = {str(station['slug']): index for index, station in enumerate(stations)}
    halts = build_halts(con, lookups.station_by_eva, lookups.train_by_key, index_by_slug, partitions)
    arrivals = build_arrivals(con, lookups.station_by_eva, lookups.train_by_key, index_by_slug, partitions)

    return {
        'metadata': metadata,
        # Index into this list, not a slug per row: 16,000 arrival rows keyed by
        # slug cost about four times the bytes of the same rows keyed by index.
        'stations': [str(station['slug']) for station in stations],
        'halte': halts,
        'ankuenfte': arrivals,
    }
