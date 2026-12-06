"""Feature aggregate, observed journeys and design matrices of the score fit.

`fit-verbindungs-score.py` re-exports every name here. Tests that shrink the
sample caps or observation floors set them on this module, because the query
builders read them from here.
"""

import string
from collections.abc import Iterable
from dataclasses import dataclass

try:
    from ml_resources import feature_partition_count, sample_cap
except ModuleNotFoundError:
    from scripts.ml_resources import feature_partition_count, sample_cap

import duckdb
import numpy as np

PUNCTUAL_UNDER_MINUTES = 6
MIN_OBSERVATIONS = 30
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


class SqlFragment(str):
    """SQL text that is safe to splice into a statement.

    Only the helpers below create one from data: a quoted string literal, a
    list of them, a template rendered from integers and other fragments, or
    fragments joined by a constant separator. Everything else is a constant
    written in source, here or in a script that renders with these helpers.
    """


def sql_text(value: str) -> SqlFragment:
    """A SQL string literal; embedded quotes are doubled, never interpreted."""
    return SqlFragment("'" + value.replace("'", "''") + "'")


def sql_text_list(values: Iterable[str]) -> SqlFragment:
    return SqlFragment(", ".join(sql_text(value) for value in values))


def render_sql(template: str, **values: int | SqlFragment) -> SqlFragment:
    """Fill `$name` placeholders with integers or already-safe fragments only."""
    for name, value in values.items():
        if isinstance(value, bool) or not isinstance(value, (int, SqlFragment)):
            raise TypeError(f"unsafe SQL value for {name}: {value!r}")
    return SqlFragment(string.Template(template).substitute(values))


def join_sql(separator: str, fragments: Iterable[SqlFragment]) -> SqlFragment:
    """Fragments joined by a constant separator such as ", " or " UNION ALL "."""
    parts = list(fragments)
    if not all(isinstance(part, SqlFragment) for part in parts):
        raise TypeError("only SQL fragments can be joined")
    return SqlFragment(separator.join(parts))


@dataclass(frozen=True)
class FeatureLayer:
    """One precedence layer of the shipped aggregate: train, category, region."""

    table: SqlFragment
    row_key: SqlFragment
    train_types: SqlFragment
    group_by: SqlFragment


TABLE_LONG_DISTANCE = SqlFragment("IN ('ICE','IC','EC')")
FEATURE_LAYERS = (
    FeatureLayer(
        table=SqlFragment("train_rows"),
        row_key=SqlFragment("train_type || train_number"),
        train_types=TABLE_LONG_DISTANCE,
        group_by=SqlFragment("ALL"),
    ),
    FeatureLayer(
        table=SqlFragment("base_rows"),
        row_key=SqlFragment("train_type"),
        train_types=TABLE_LONG_DISTANCE,
        group_by=SqlFragment("ALL"),
    ),
    FeatureLayer(
        table=SqlFragment("regional_rows"),
        row_key=SqlFragment("'*'"),
        train_types=SqlFragment("NOT IN ('ICE','IC','EC')"),
        group_by=SqlFragment("eva"),
    ),
)
STATION_FILTER_SQL = (
    " AND (CASE WHEN eva IS NULL THEN 0 ELSE hash(eva) % $partitions END) = $partition"
)
FEATURE_AGGREGATE_SQL = """$statement
    SELECT eva, $row_key AS row_key,
        round(avg(CASE WHEN ar_delay < $punctual THEN 1.0 ELSE 0 END)
            FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                AND NOT is_canceled) * 100)::INT AS ar_punct,
        CAST(coalesce(quantile_cont(ar_delay, 0.9)
            FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                AND NOT is_canceled), 0) AS INT) AS ar_p90,
        CAST(coalesce(median(ar_delay)
            FILTER (WHERE ap IS NOT NULL AND ar_delay IS NOT NULL
                AND NOT is_canceled), 0) AS INT) AS ar_median,
        round(coalesce(avg(CASE WHEN dp_delay < $punctual THEN 1.0 ELSE 0 END)
            FILTER (WHERE dp IS NOT NULL AND dp_delay IS NOT NULL
                AND NOT is_canceled) * 100, 0))::INT AS dp_punct,
        CAST(coalesce(quantile_cont(dp_delay, 0.9)
            FILTER (WHERE dp IS NOT NULL AND dp_delay IS NOT NULL
                AND NOT is_canceled), 0) AS INT) AS dp_p90,
        round(avg(CASE WHEN is_canceled THEN 1.0 ELSE 0 END) * 100)::INT AS canc
    FROM stops WHERE month IN ($months) AND train_type $train_types$station_filter
    GROUP BY $group_by HAVING count(*) FILTER (WHERE ap IS NOT NULL
        AND ar_delay IS NOT NULL AND NOT is_canceled) >= $min_observations"""
HUBS_SQL = """CREATE OR REPLACE TEMP TABLE hubs AS
    SELECT eva FROM stops WHERE train_type IN ('ICE','IC','EC')
    GROUP BY 1 HAVING count(*) >= $min_stops"""


def feature_layer_statement(table: SqlFragment, *, first: bool) -> SqlFragment:
    """The first station partition creates a layer's table; later ones append."""
    template = "CREATE OR REPLACE TEMP TABLE $table AS" if first else "INSERT INTO $table"
    return render_sql(template, table=table)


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
    listed = sql_text_list(months)
    partitions = feature_partition_count()
    print(f"aggregating features {months[0]}..{months[-1]} in {partitions} station partitions", flush=True)
    for partition in range(partitions):
        # Each station belongs to one block, preserving exact per-group quantiles.
        station_filter = (
            render_sql(STATION_FILTER_SQL, partitions=partitions, partition=partition)
            if partitions > 1
            else SqlFragment("")
        )
        for layer in FEATURE_LAYERS:
            con.execute(render_sql(
                FEATURE_AGGREGATE_SQL,
                statement=feature_layer_statement(layer.table, first=partition == 0),
                row_key=layer.row_key,
                punctual=PUNCTUAL_UNDER_MINUTES,
                months=listed,
                train_types=layer.train_types,
                station_filter=station_filter,
                group_by=layer.group_by,
                min_observations=MIN_OBSERVATIONS,
            ))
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
    con.execute(render_sql(HUBS_SQL, min_stops=HUB_MIN_LONG_DISTANCE_STOPS))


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
    listed = sql_text_list(months)
    long_distance = sql_text_list(LONG_DISTANCE)
    feeder_strata = {
        name: render_sql(
            FEEDER_STRATUM_SQL,
            months=listed,
            train_types=train_types,
            limit=MAX_FEEDER_ROWS,
        )
        for name, train_types in (
            ("long_distance_feeders", TABLE_LONG_DISTANCE),
            ("regional_feeders", render_sql("NOT IN ($long_distance)", long_distance=long_distance)),
        )
    }
    return con.execute(render_sql(
        JOURNEY_SQL,
        **feeder_strata,
        months=listed,
        long_distance=long_distance,
        min_gap=TRANSFER_MIN_GAP,
        max_gap=TRANSFER_MAX_GAP,
        max_rows=MAX_FIT_ROWS,
        min_transfer=min_transfer,
        punctual=PUNCTUAL_UNDER_MINUTES,
    )).fetchnumpy()


FEEDER_STRATUM_SQL = """
            SELECT eva, train_type, train_number, is_canceled, ride, ap, ac, month
            FROM stops
            WHERE month IN ($months)
                AND eva IN (SELECT eva FROM hubs)
                AND ap IS NOT NULL AND ac IS NOT NULL
                AND train_type $train_types
            ORDER BY hash(ride, eva, ap), ride, eva, ap, ac,
                train_type, train_number, is_canceled, month
            LIMIT $limit"""
JOURNEY_SQL = """
        WITH feeder_candidates AS (
            ($long_distance_feeders)
            UNION ALL
            ($regional_feeders)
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
                    BETWEEN $min_gap AND $max_gap
                AND a.ride <> b.ride
            WHERE b.month IN ($months)
                AND b.dp IS NOT NULL AND b.dc IS NOT NULL
        ),
        sampled_base AS (
            SELECT * FROM candidates
            ORDER BY hash(a_ride, b_ride, eva), a_ride, b_ride, eva,
                planned_gap, actual_gap, a_key, b_key, month, cancelled
            LIMIT $max_rows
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
                AND sampled.actual_gap >= $min_transfer THEN 1 ELSE 0 END AS held,
            CASE WHEN NOT sampled.dest_is_canceled
                AND sampled.dest_delay < $punctual THEN 1 ELSE 0 END AS on_time
        FROM destinations sampled
        LEFT JOIN features ft
            ON ft.eva = sampled.eva AND ft.lookup_key = sampled.a_key
        LEFT JOIN features fb
            ON fb.eva = sampled.eva AND fb.lookup_key = sampled.a_type
        LEFT JOIN features fr ON fr.eva = sampled.eva AND fr.lookup_key = '*'
            AND sampled.a_type NOT IN ($long_distance)
        LEFT JOIN features ct
            ON ct.eva = sampled.eva AND ct.lookup_key = sampled.b_key
        LEFT JOIN features cb
            ON cb.eva = sampled.eva AND cb.lookup_key = sampled.b_type
        LEFT JOIN features cr ON cr.eva = sampled.eva AND cr.lookup_key = '*'
            AND sampled.b_type NOT IN ($long_distance)
        LEFT JOIN features dt ON dt.eva = sampled.dest_eva
            AND dt.lookup_key = sampled.dest_type || sampled.dest_number
        LEFT JOIN features db ON db.eva = sampled.dest_eva
            AND db.lookup_key = sampled.dest_type
        LEFT JOIN features dr ON dr.eva = sampled.dest_eva AND dr.lookup_key = '*'
            AND sampled.dest_type NOT IN ($long_distance)
        WHERE coalesce(ft.ar_punct, fb.ar_punct, fr.ar_punct) IS NOT NULL
            AND coalesce(ct.dp_punct, cb.dp_punct, cr.dp_punct) IS NOT NULL
            AND coalesce(dt.ar_punct, db.ar_punct, dr.ar_punct) IS NOT NULL
        ORDER BY sampled.a_ride, sampled.b_ride, sampled.eva,
            sampled.planned_gap, sampled.actual_gap, sampled.a_key,
            sampled.b_key, sampled.month, sampled.cancelled
    """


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
    listed = sql_text_list(months)
    long_distance = sql_text_list(LONG_DISTANCE)
    partitions = feature_partition_count()
    for partition in range(partitions):
        query = render_sql(
            SEGMENT_PARTITION_SQL,
            partitions=partitions,
            partition=partition,
            months=listed,
            punctual=PUNCTUAL_UNDER_MINUTES,
            long_distance=long_distance,
            maximum=maximum,
        )
        if partition == 0:
            con.execute(render_sql(SEGMENT_CREATE_SQL, query=query))
        else:
            con.execute(render_sql(SEGMENT_APPEND_SQL, query=query))
            con.execute(render_sql(SEGMENT_TRIM_SQL, maximum=maximum))
        if partitions > 1 and (partition + 1) % 8 == 0:
            print(f"    direct partitions {partition + 1}/{partitions}", flush=True)
    rows = con.execute("""
        SELECT * EXCLUDE (_sample_hash, _ride, _origin_seq, _dest_seq)
        FROM direct_segment_sample ORDER BY _sample_hash, _ride, _origin_seq, _dest_seq
    """).fetchnumpy()
    con.execute('DROP TABLE direct_segment_sample')
    return rows


SEGMENT_CREATE_SQL = 'CREATE OR REPLACE TEMP TABLE direct_segment_sample AS $query'
SEGMENT_APPEND_SQL = 'INSERT INTO direct_segment_sample $query'
SEGMENT_TRIM_SQL = """
    CREATE OR REPLACE TEMP TABLE direct_segment_sample AS
    SELECT * FROM direct_segment_sample
    ORDER BY _sample_hash, _ride, _origin_seq, _dest_seq LIMIT $maximum
"""
SEGMENT_PARTITION_SQL = """
        WITH partition_stops AS MATERIALIZED (
            SELECT * FROM stops WHERE hash(ride) % $partitions = $partition
        ), origin_candidates AS (
            SELECT origin.*,
                row_number() OVER (
                    PARTITION BY origin.ride
                    ORDER BY hash(origin.ride, origin.eva, origin.seq),
                        origin.seq, origin.eva
                ) AS origin_rank
            FROM partition_stops origin
            WHERE origin.month IN ($months)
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
                AND segments.dest_delay < $punctual
                THEN 1 ELSE 0 END AS on_time
        FROM segments
        LEFT JOIN features dt ON dt.eva = segments.dest_eva
            AND dt.lookup_key = segments.train_type || segments.train_number
        LEFT JOIN features db ON db.eva = segments.dest_eva
            AND db.lookup_key = segments.train_type
        LEFT JOIN features dr ON dr.eva = segments.dest_eva
            AND dr.lookup_key = '*'
            AND segments.train_type NOT IN ($long_distance)
        WHERE coalesce(dt.ar_punct, db.ar_punct, dr.ar_punct) IS NOT NULL
        ORDER BY _sample_hash, _ride, _origin_seq, _dest_seq
        LIMIT $maximum
        """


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
