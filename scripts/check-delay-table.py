"""Check the shipped delay table against an independent recomputation.

    uv run --with duckdb scripts/check-delay-table.py
    uv run --with duckdb scripts/check-delay-table.py --sample 60

Reads `app/src/data/delays.json`, takes a sample of its rows, and recomputes the
same figures straight from the upstream Parquet - deliberately through a
DIFFERENT code path than `build-delay-table.py` used to write them: this pulls
the raw per-stop delays down and computes the median and the punctual share in
plain Python with `statistics.median`, rather than asking DuckDB for them in
SQL. A builder bug in the grouping, the window, the field order or the packing
therefore shows up as a disagreement instead of being reproduced identically by
a second copy of the same query.

What it does NOT check: that the median is the right statistic to show a
traveller. That is a product decision, argued from measured distributions in
`build-delay-table.py`'s own comments.

Exit code 1 on any row outside tolerance, so CI and the build loop can gate on
it.
"""

import argparse
import json
import random
import re
import statistics
import sys
import time
from pathlib import Path

try:
    from ml_resources import configure_duckdb, require_guarded_run
except ModuleNotFoundError:
    from scripts.ml_resources import configure_duckdb, require_guarded_run

import duckdb

FILE = ('https://huggingface.co/datasets/piebro/deutsche-bahn-data'
        '/resolve/{revision}/monthly_processed_data/data-{month}.parquet')
SOURCE_SCHEMA_VERSION = 2
SOURCE_COLUMNS = frozenset({
    'eva',
    'train_type',
    'train_number',
    'arrival_planned_time',
    'arrival_change_time',
    'arrival_is_canceled',
    'departure_is_canceled',
})

TABLE = Path(__file__).resolve().parent.parent / 'app' / 'src' / 'data' / 'delays.json'

# Both sides round independently - DuckDB casts a DOUBLE median to INT, Python
# truncates a float - so one minute and one point of disagreement are rounding,
# not a bug. Anything larger is a real difference in what was measured.
TOLERANCE_MINUTES = 1
TOLERANCE_POINTS = 1


def shipped_delay(value: float) -> int:
    """Apply the packed table's non-negative delay contract."""
    return max(0, int(value))

PUNCTUAL_UNDER_MINUTES = 6


def source_file(revision: str, month: str) -> str:
    """Return the same immutable source URL recorded by the builder."""
    if re.fullmatch(r'[0-9a-f]{40}', revision) is None:
        raise ValueError(f'invalid sourceRevision in delay table: {revision!r}')
    if re.fullmatch(r'\d{4}-\d{2}', month) is None:
        raise ValueError(f'invalid source month: {month!r}')
    return FILE.format(revision=revision, month=month)


def validate_source_columns(columns: set[str]) -> None:
    """Check the independent verifier's upstream schema contract."""
    missing = sorted(SOURCE_COLUMNS - columns)
    if missing:
        raise RuntimeError(
            f'Hugging Face source schema {SOURCE_SCHEMA_VERSION} is missing: '
            + ', '.join(missing)
        )


def validate_source_schema(
        con: duckdb.DuckDBPyConnection, revision: str, month: str) -> None:
    """Validate the columns used by the independent recomputation."""
    query = f"DESCRIBE SELECT * FROM '{source_file(revision, month)}'"
    for attempt in range(6):
        try:
            rows = con.execute(query).fetchall()
            break
        except duckdb.HTTPException as error:
            pause = min(60, 25 * (attempt + 1))
            print(f'  schema retry {attempt + 1} ({error}), waiting {pause}s', flush=True)
            time.sleep(pause)
    else:
        raise RuntimeError('Hugging Face source schema could not be read after six attempts')
    validate_source_columns({str(row[0]) for row in rows})


def unpack(packed: str) -> list[int]:
    """The base-36, dot-separated encoding `build-delay-table.py` writes."""
    return [int(part, 36) for part in packed.split('.')]


def months_between(first: str, last: str) -> list[str]:
    year, month = (int(part) for part in first.split('-'))
    out: list[str] = []
    while f'{year:04d}-{month:02d}' <= last:
        out.append(f'{year:04d}-{month:02d}')
        year, month = (year + 1, 1) if month == 12 else (year, month + 1)
    return out


def sample_rows(zuege: dict[str, dict[str, str]], size: int,
                rng: random.Random) -> list[tuple[str, str]]:
    """(eva, train key) pairs from the season train layer."""
    pairs = [(eva, key) for eva, rows in zuege.items() for key in rows]
    return rng.sample(pairs, min(size, len(pairs)))


def main() -> None:
    require_guarded_run()
    parser = argparse.ArgumentParser()
    parser.add_argument('--sample', type=int, default=40)
    parser.add_argument('--seed', type=int, default=20260813)
    parser.add_argument('--table', type=Path, default=TABLE,
                        help='table to verify, including an isolated staged candidate')
    args = parser.parse_args()

    table = json.loads(args.table.read_text(encoding='utf8'))
    revision = table.get('sourceRevision')
    if not isinstance(revision, str):
        sys.exit('delay table has no sourceRevision; rebuild it before verification')
    if table.get('sourceSchemaVersion') != SOURCE_SCHEMA_VERSION:
        sys.exit(f"delay table has unsupported sourceSchemaVersion "
                 f"{table.get('sourceSchemaVersion')!r}; expected {SOURCE_SCHEMA_VERSION}")
    fields = table['felder']
    median_at = fields.index('ankunftMedian')
    punctual_at = fields.index('ankunftPuenktlich')
    observations_at = fields.index('beobachtungen')

    months = months_between(table['von'], table['bis'])
    rows = sample_rows(table['zuege'], args.sample, random.Random(args.seed))
    print(f'{len(rows)} rows against {len(months)} months ({months[0]}..{months[-1]})')

    con = duckdb.connect()
    configure_duckdb(con)
    con.execute('INSTALL httpfs; LOAD httpfs;')
    validate_source_schema(con, revision, months[-1])
    # One pass over the months, pulling ONLY the sampled (station, train) stops.
    # The table is keyed by eva without leading zeros; upstream zero-pads to
    # eight, so the join has to strip them the way the app's lookup does.
    wanted = ', '.join(
        f"('{eva}','{key}')" for eva, key in rows)
    union = ' UNION ALL '.join(
        f"""SELECT ltrim(eva,'0') AS eva, train_type||train_number AS k,
            date_diff('minute', arrival_planned_time, arrival_change_time) AS ar,
            arrival_is_canceled OR departure_is_canceled AS is_canceled
            FROM '{source_file(revision, month)}'
            WHERE arrival_planned_time IS NOT NULL"""
        for month in months)
    # HuggingFace answers 429 under sustained reads, exactly as
    # `build-delay-table.py` documents. Same backoff, same reason.
    query = f"""
        SELECT eva, k, list(ar), list(is_canceled) FROM ({union})
        WHERE (eva, k) IN (VALUES {wanted}) GROUP BY ALL
    """
    for attempt in range(6):
        try:
            observed = con.execute(query).fetchall()
            break
        except duckdb.HTTPException as error:
            pause = min(60, 25 * (attempt + 1))
            print(f'  retry {attempt + 1} ({error}), waiting {pause}s', flush=True)
            time.sleep(pause)
    else:
        sys.exit('the source could not be read after six attempts')
    seen = {(eva, key): (delays, cancelled) for eva, key, delays, cancelled in observed}

    failures: list[str] = []
    checked = 0
    for eva, key in rows:
        packed = unpack(table['zuege'][eva][key])
        found = seen.get((eva, key))
        if found is None:
            # A row for a station where this train has no arrival at all - its
            # origin. The builder used to ship those; it no longer can, so this
            # is a failure again rather than a known exemption.
            failures.append(f'{eva}/{key}: shipped, but the source has no ARRIVALS for it')
            continue
        delays, cancelled = found
        # ONE population, and it must be the builder's: a stop with a planned
        # arrival, a realtime value for it, and no cancellation. A stop nobody
        # reported on is excluded rather than counted as late.
        ran = [delay for delay, was_cancelled in zip(delays, cancelled)
               if not was_cancelled and delay is not None]
        if not ran:
            failures.append(f'{eva}/{key}: shipped, but no stop has an observed arrival')
            continue
        checked += 1
        recomputed_median = shipped_delay(statistics.median(ran))
        recomputed_punctual = round(
            100.0 * sum(1 for delay in ran if delay < PUNCTUAL_UNDER_MINUTES) / len(ran))

        if abs(recomputed_median - packed[median_at]) > TOLERANCE_MINUTES:
            failures.append(f'{eva}/{key}: median {packed[median_at]} shipped, '
                            f'{recomputed_median} recomputed')
        # The punctual share GATES again. It stopped gating on 2026-08-13 while a
        # real defect was outstanding - the builder counted stops with no planned
        # arrival, scoring a train's origin as "not punctual" and inflating n, so
        # `8010205/IC1934` shipped 53 % against a recomputed 80 %. That is fixed
        # (see `aggregate` in the builder) and the model was refitted against the
        # corrected table, so there is nothing left to exempt.
        if abs(recomputed_punctual - packed[punctual_at]) > TOLERANCE_POINTS:
            failures.append(f'{eva}/{key}: punctual {packed[punctual_at]} % shipped, '
                            f'{recomputed_punctual} % recomputed')
        if len(ran) != packed[observations_at]:
            failures.append(f'{eva}/{key}: n {packed[observations_at]} shipped, '
                            f'{len(ran)} observed arrivals')

    print(f'{checked} rows recomputed. {len(failures)} disagreements '
          f'(tolerance {TOLERANCE_MINUTES} min, {TOLERANCE_POINTS} points).')
    for failure in failures[:20]:
        print(f'  {failure}')

    if failures:
        sys.exit(1)
    print('\nOK - the shipped figures agree with an independent recomputation.')


if __name__ == '__main__':
    main()
