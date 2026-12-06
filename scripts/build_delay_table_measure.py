"""Measurement definitions shared by `build-delay-table.py` and its website data.

Every figure the app table and the website ship is built from these predicates
and aggregates, so the two can never disagree on what "punctual" or "observed"
means.
"""

import re
from datetime import date

import duckdb

# Version 2 is the source contract introduced when upstream replaced the single
# `is_canceled` field with separate arrival and departure cancellation fields.
# It is written beside the immutable dataset revision so a future schema change
# cannot silently alter what a generated table means.
SOURCE_SCHEMA_VERSION = 2
SOURCE_ATTRIBUTION = 'Deutsche Bahn, Timetables API, via piebro/deutsche-bahn-data'
SOURCE_LICENSE = 'CC BY 4.0'
# The recent window's length in days. `build-delay-table.py` explains why the
# app table carries this second layer; the website's 30-day series uses it too.
RECENT_DAYS = 30

LONG_DISTANCE = ('ICE', 'IC', 'EC')
MONTH_KEY = re.compile(r'\d{4}-\d{2}')
# Below this many observations a percentage is noise dressed as a fact.
MIN_OBSERVATIONS = 30
# DB counts a stop as punctual when the train is less than six minutes late -
# the same threshold its own published punctuality figures use.
PUNCTUAL_UNDER_MINUTES = 6


class Sql(str):
    """Marks text as trusted SQL that `render_sql` may insert verbatim.

    The type is a label, not a check: wrapping a string in `Sql` vouches for
    its contents. Wrap only constants, fragments composed from them and
    predicates a caller wrote itself - `build-delay-table.py`'s aggregates and
    `network_metric` take such caller-written predicates - and never text
    derived from outside input.
    """


# Reused SQL predicates and aggregates. Each figure keeps the population it has
# always been measured over; `aggregate` explains why that matters.
LONG_DISTANCE_TYPES = ', '.join(f"'{name}'" for name in LONG_DISTANCE)
LONG_DISTANCE_SQL = Sql(f'train_type IN ({LONG_DISTANCE_TYPES})')
REGIONAL_SQL = Sql(f'train_type NOT IN ({LONG_DISTANCE_TYPES})')
RAIL_SERVICE_SQL = Sql("train_type <> 'Bus'")
MEASURED_ARRIVAL = Sql('has_arrival AND ar_delay IS NOT NULL AND NOT is_canceled')
PUNCTUALITY_SQL = Sql(
    f'round(100.0 * avg(CASE WHEN ar_delay < {PUNCTUAL_UNDER_MINUTES} THEN 1 ELSE 0 END)'
    f' FILTER (WHERE {MEASURED_ARRIVAL}))::INT'
)
MEDIAN_DELAY_SQL = Sql(f'CAST(median(ar_delay) FILTER (WHERE {MEASURED_ARRIVAL}) AS INT)')
P90_DELAY_SQL = Sql(f'CAST(quantile_cont(ar_delay, 0.9) FILTER (WHERE {MEASURED_ARRIVAL}) AS INT)')
CANCELLATION_RATE_SQL = Sql(
    'round(100.0 * avg(CASE WHEN is_canceled THEN 1 ELSE 0 END)'
    ' FILTER (WHERE has_arrival))::INT'
)
OBSERVATIONS_SQL = Sql(f'count(*) FILTER (WHERE {MEASURED_ARRIVAL})')
CANCELLATION_OBSERVATIONS_SQL = Sql('count(*) FILTER (WHERE has_arrival)')
# The six values `metric` unpacks, in its order.
METRIC_SQL = Sql(',\n            '.join((
    PUNCTUALITY_SQL, MEDIAN_DELAY_SQL, P90_DELAY_SQL, CANCELLATION_RATE_SQL,
    OBSERVATIONS_SQL, CANCELLATION_OBSERVATIONS_SQL,
)))
# The per-day series: `metric` without p90.
DAILY_METRIC_SQL = Sql(',\n            '.join((
    PUNCTUALITY_SQL, MEDIAN_DELAY_SQL, CANCELLATION_RATE_SQL,
    OBSERVATIONS_SQL, CANCELLATION_OBSERVATIONS_SQL,
)))

# What a `render_sql` template may name: `{METRIC_SQL}` and so on.
SQL_FRAGMENTS: dict[str, Sql] = {
    'LONG_DISTANCE_SQL': LONG_DISTANCE_SQL,
    'REGIONAL_SQL': REGIONAL_SQL,
    'RAIL_SERVICE_SQL': RAIL_SERVICE_SQL,
    'MEASURED_ARRIVAL': MEASURED_ARRIVAL,
    'PUNCTUALITY_SQL': PUNCTUALITY_SQL,
    'MEDIAN_DELAY_SQL': MEDIAN_DELAY_SQL,
    'P90_DELAY_SQL': P90_DELAY_SQL,
    'CANCELLATION_RATE_SQL': CANCELLATION_RATE_SQL,
    'OBSERVATIONS_SQL': OBSERVATIONS_SQL,
    'CANCELLATION_OBSERVATIONS_SQL': CANCELLATION_OBSERVATIONS_SQL,
    'METRIC_SQL': METRIC_SQL,
    'DAILY_METRIC_SQL': DAILY_METRIC_SQL,
}

type SqlValue = Sql | int | date | list[str]


def sql_value(name: str, value: SqlValue) -> str:
    """Render one typed value; anything else is refused rather than quoted."""
    if isinstance(value, Sql):
        return value
    if isinstance(value, int) and not isinstance(value, bool):
        return str(value)
    if isinstance(value, date):
        return value.isoformat()
    if isinstance(value, list) and all(
            isinstance(month, str) and MONTH_KEY.fullmatch(month) for month in value):
        return ', '.join(f"'{month}'" for month in value)
    raise TypeError(f'{name}: not a vetted SQL value: {value!r}')


def render_sql(template: str, **values: SqlValue) -> Sql:
    """Fill a template's `{name}` slots from SQL_FRAGMENTS and `values`.

    Ints, dates and lists of `YYYY-MM` month keys are rendered from their type,
    so they cannot carry SQL. A `Sql` value is inserted unchanged and unchecked;
    any other type raises TypeError. The result is only as safe as the `Sql`
    values passed in, and the template itself is trusted text.
    """
    clashing = SQL_FRAGMENTS.keys() & values.keys()
    if clashing:
        raise ValueError(f'values may not replace SQL fragments: {sorted(clashing)}')
    rendered = {name: sql_value(name, value) for name, value in values.items()}
    return Sql(template.format_map({**SQL_FRAGMENTS, **rendered}))


def partitioned_rows(
        con: duckdb.DuckDBPyConnection, query: str, group_key: str, partitions: int,
) -> list[tuple]:
    """Keep complete groups together so exact quantiles have bounded state."""
    if query.count('/* partition */') != 1:
        raise ValueError('partitioned query must have exactly one predicate marker')
    rows = []
    for partition in range(partitions):
        predicate = f'coalesce(hash({group_key}) % {partitions}, 0) = {partition}'
        rows.extend(con.execute(query.replace('/* partition */', predicate)).fetchall())
    return rows


def metric(row: tuple[int, int, int, int, int, int]) -> dict[str, int]:
    (
        punctuality, median_delay, p90_delay, cancellation_rate,
        observations, cancellation_observations,
    ) = row
    return {
        'punctuality': punctuality,
        'medianDelay': median_delay,
        'p90Delay': p90_delay,
        'cancellationRate': cancellation_rate,
        'observations': observations,
        'cancellationObservations': cancellation_observations,
    }
