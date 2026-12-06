"""Pipeline tests for scripts/build-delay-table.py: encoders, source guards, the
season and recent aggregates, the app and website writers, and main().

No network and no real data: DuckDB runs in memory (or in a temporary file), the
upstream Parquet is replaced by tiny local files with the real column names, and
every output path is redirected into a temporary directory.
"""

import contextlib
import hashlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from datetime import date, datetime
from pathlib import Path
from unittest.mock import MagicMock, patch

import duckdb

SCRIPT = Path(__file__).with_name('build-delay-table.py')
SPEC = importlib.util.spec_from_file_location('build_delay_table_pipeline_under_test', SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f'cannot load {SCRIPT}')
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)

REAL_CONNECT = duckdb.connect
REVISION = 'd' * 40
STOPS_INSERT = 'INSERT INTO stops VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'


class NoNetworkConnection:
    """A real DuckDB connection that only skips installing the httpfs extension."""

    def __init__(self, path=':memory:'):
        self.real = REAL_CONNECT(path)
        self.statements = []

    def execute(self, query, *arguments):
        self.statements.append(query)
        if query.startswith('INSTALL httpfs'):
            return self.real
        return self.real.execute(query, *arguments)

    def __getattr__(self, name):
        return getattr(self.real, name)


class InsertFailingConnection:
    """Delegates everything, but every INSERT answers HTTP 429."""

    def __init__(self, real):
        self.real = real
        self.insert_attempts = 0

    def execute(self, query, *arguments):
        if query.lstrip().startswith('INSERT'):
            self.insert_attempts += 1
            raise duckdb.HTTPException('HTTP 429')
        return self.real.execute(query, *arguments)


def stop_row(
    eva, kind, number, ar_delay, when, *, dp_delay=0, canceled=False,
    has_arrival=True, has_departure=True, run='run', station='Station', position=1,
):
    return (station, eva, kind, number, ar_delay, dp_delay, canceled, when,
            has_arrival, has_departure, position, run)


def fresh_stops():
    connection = duckdb.connect()
    MODULE.create_stops_table(connection)
    return connection


def source_parquet(path, rows):
    """rows: dicts with the upstream columns a test cares about."""
    connection = duckdb.connect()
    connection.execute("""CREATE TABLE source (
        station_name VARCHAR, xml_station_name VARCHAR, eva VARCHAR,
        train_type VARCHAR, train_number VARCHAR,
        arrival_planned_time TIMESTAMP, arrival_change_time TIMESTAMP,
        departure_planned_time TIMESTAMP, departure_change_time TIMESTAMP,
        arrival_is_canceled BOOLEAN, departure_is_canceled BOOLEAN,
        final_destination_station VARCHAR, train_line_ride_id VARCHAR,
        train_line_station_num INTEGER, id VARCHAR)""")
    for row in rows:
        values = {
            'station_name': 'Station', 'xml_station_name': 'Station', 'eva': '08000001',
            'train_type': 'ICE', 'train_number': '1',
            'arrival_planned_time': None, 'arrival_change_time': None,
            'departure_planned_time': None, 'departure_change_time': None,
            'arrival_is_canceled': False, 'departure_is_canceled': False,
            'final_destination_station': 'End', 'train_line_ride_id': 'ride',
            'train_line_station_num': 1, 'id': 'id-1',
        }
        values.update(row)
        connection.execute(
            'INSERT INTO source VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            list(values.values()),
        )
    connection.execute(f"COPY source TO '{path}' (FORMAT PARQUET)")
    connection.close()


class EncoderTest(unittest.TestCase):
    def test_base36_encodes_and_clamps_negatives(self):
        self.assertEqual(
            [MODULE.base36(n) for n in (0, 9, 10, 35, 36, 67, 100, 1295, 1296)],
            ['0', '9', 'a', 'z', '10', '1v', '2s', 'zz', '100'],
        )
        self.assertEqual(MODULE.base36(-7), '0')
        self.assertEqual(int(MODULE.base36(123456789), 36), 123456789)

    def test_timetable_change_is_the_second_december_sunday_on_or_before_today(self):
        cases = {
            date(2026, 12, 13): date(2026, 12, 13),
            date(2026, 12, 12): date(2025, 12, 14),
            date(2026, 12, 6): date(2025, 12, 14),
            date(2026, 3, 1): date(2025, 12, 14),
            date(2027, 1, 1): date(2026, 12, 13),
            date(2025, 12, 14): date(2025, 12, 14),
            date(2025, 12, 13): date(2024, 12, 8),
        }
        for today, expected in cases.items():
            with self.subTest(today=today):
                result = MODULE.timetable_change(today)
                self.assertEqual(result, expected)
                self.assertEqual(result.weekday(), 6)

    def test_nest_strips_leading_zeros_and_packs_values(self):
        rows = [
            ('008000001', 'ICE1', 67, 20, 0, 100, 0, 60),
            ('008000001', 'ICE2', 1, 2, 3, 4, 5, 6),
            ('00000012', 'IC', 36, 0),
        ]
        self.assertEqual(MODULE.nest(rows), {
            '8000001': {'ICE1': '1v.k.0.2s.0.1o', 'ICE2': '1.2.3.4.5.6'},
            '12': {'IC': '10.0'},
        })
        self.assertEqual(MODULE.nest([]), {})

    def test_regional_only_drops_the_constant_row_key(self):
        self.assertEqual(
            MODULE.regional_only({'8000001': {'*': 'a.b'}, '2': {'*': 'c'}}),
            {'8000001': 'a.b', '2': 'c'},
        )

    def test_compact_json_has_no_padding_and_can_escape_to_ascii(self):
        data = {'a': [1, 2], 'name': 'Köln'}
        self.assertEqual(MODULE.compact_json(data), '{"a":[1,2],"name":"Köln"}')
        self.assertEqual(MODULE.compact_json(data, ensure_ascii=True), '{"a":[1,2],"name":"K\\u00f6ln"}')

    def test_diverging_keeps_only_recent_rows_that_disagree_with_a_season_row(self):
        season = [
            ('e1', 'ICE1', 80, 30, 4, 90, 1, 100),
            ('e1', 'ICE2', 80, 30, 4, 90, 1, 100),
            ('e1', 'ICE3', 80, 30, 4, 90, 1, 100),
            ('e1', 'ICE4', 80, 30, 4, 90, 1, 100),
            ('e2', 'ICE1', 50, 30, 10, 90, 1, 100),
        ]
        recent = [
            ('e1', 'ICE1', 4, 75, 12),    # exactly 5 points lower: kept
            ('e1', 'ICE2', 7, 80, 12),    # exactly 3 minutes later: kept
            ('e1', 'ICE3', 6, 76, 12),    # 4 points and 2 minutes: noise, dropped
            ('e1', 'ICE9', 30, 0, 12),    # no season row at all: dropped
            ('e2', 'ICE1', 10, 50, 20),   # identical: dropped
            ('e2', 'ICE4', 0, 0, 10),     # same train key, other station has no season row
        ]
        self.assertEqual(MODULE.diverging(recent, season), [
            ('e1', 'ICE1', 4, 75, 12),
            ('e1', 'ICE2', 7, 80, 12),
        ])
        self.assertEqual(MODULE.diverging([], season), [])
        self.assertEqual(MODULE.diverging(recent, []), [])


class SourceGuardTest(unittest.TestCase):
    def test_source_file_rejects_malformed_revisions_and_months(self):
        for revision in ('main', 'D' * 40, 'd' * 41, ''):
            with self.subTest(revision=revision), self.assertRaisesRegex(ValueError, 'invalid Hugging Face revision'):
                MODULE.source_file(revision, '2026-07')
        for month in ('2026-7', '202607', "2026-07'; DROP", ''):
            with self.subTest(month=month), self.assertRaisesRegex(ValueError, 'invalid source month'):
                MODULE.source_file(REVISION, month)

    def test_file_sha256_reads_files_larger_than_one_chunk(self):
        payload = os.urandom(1024 * 1024 * 2 + 17)
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'big.bin'
            path.write_bytes(payload)
            self.assertEqual(MODULE.file_sha256(path), hashlib.sha256(payload).hexdigest())
            empty = Path(temporary) / 'empty.bin'
            empty.write_bytes(b'')
            self.assertEqual(MODULE.file_sha256(empty), hashlib.sha256(b'').hexdigest())

    def local_source(self, temporary, payload, *, size=None, oid=None, month='2026-09'):
        path = Path(temporary) / f'data-{month}.parquet'
        path.write_bytes(payload)
        entry = {
            'size': len(payload) if size is None else size,
            'lfs': {'oid': oid or hashlib.sha256(payload).hexdigest()},
        }
        return path, {REVISION: {month: entry}}

    def test_local_source_is_hashed_once_and_then_trusted_while_unchanged(self):
        with tempfile.TemporaryDirectory() as temporary:
            path, sources = self.local_source(temporary, b'fixture')
            output = io.StringIO()
            with patch.object(MODULE, 'MONTH_SOURCES', sources), \
                    patch.object(MODULE, 'VERIFIED_LOCAL_SOURCES', set()), \
                    patch.object(MODULE, 'file_sha256', wraps=MODULE.file_sha256) as hashing, \
                    contextlib.redirect_stdout(output):
                first = MODULE.verified_local_source(temporary, REVISION, '2026-09')
                second = MODULE.verified_local_source(temporary, REVISION, '2026-09')
            self.assertEqual(first, second)
            self.assertEqual(first, str(path.resolve()))
            self.assertEqual(hashing.call_count, 1)
            self.assertEqual(output.getvalue().count('2026-09 local source bytes verified'), 1)

    def test_local_source_with_a_matching_hash_but_wrong_size_is_refused(self):
        with tempfile.TemporaryDirectory() as temporary:
            _, sources = self.local_source(temporary, b'fixture', size=999)
            with patch.object(MODULE, 'MONTH_SOURCES', sources), \
                    patch.object(MODULE, 'VERIFIED_LOCAL_SOURCES', set()):
                with self.assertRaisesRegex(ValueError, 'differs from pinned source bytes'):
                    MODULE.verified_local_source(temporary, REVISION, '2026-09')

    def test_local_source_needs_a_well_formed_pinned_sha256(self):
        with tempfile.TemporaryDirectory() as temporary:
            for oid in ('abc', 'G' * 64, None):
                _, sources = self.local_source(temporary, b'x', oid=oid or 'z')
                if oid is None:
                    sources[REVISION]['2026-09'] = {'size': 1}
                with self.subTest(oid=oid), patch.object(MODULE, 'MONTH_SOURCES', sources), \
                        patch.object(MODULE, 'VERIFIED_LOCAL_SOURCES', set()):
                    with self.assertRaisesRegex(ValueError, 'no LFS SHA-256'):
                        MODULE.verified_local_source(temporary, REVISION, '2026-09')

    def test_unlisted_revision_triggers_a_month_listing_before_verification(self):
        with tempfile.TemporaryDirectory() as temporary:
            _, sources = self.local_source(temporary, b'fixture')

            def listing(revision):
                MODULE.MONTH_SOURCES[revision] = sources[REVISION]
                return ['2026-09']

            with patch.object(MODULE, 'MONTH_SOURCES', {}), \
                    patch.object(MODULE, 'VERIFIED_LOCAL_SOURCES', set()), \
                    patch.object(MODULE, 'available_months', side_effect=listing) as available, \
                    contextlib.redirect_stdout(io.StringIO()):
                MODULE.verified_local_source(temporary, REVISION, '2026-09')
            available.assert_called_once_with(REVISION)

    def test_local_source_path_quotes_are_doubled_for_sql(self):
        with tempfile.TemporaryDirectory(prefix="o'brien-") as temporary:
            path, sources = self.local_source(temporary, b'fixture')
            with patch.object(MODULE, 'MONTH_SOURCES', sources), \
                    patch.object(MODULE, 'VERIFIED_LOCAL_SOURCES', set()), \
                    contextlib.redirect_stdout(io.StringIO()):
                quoted = MODULE.verified_local_source(temporary, REVISION, '2026-09')
            self.assertIn("o''brien-", quoted)
            self.assertEqual(quoted.replace("''", "'"), str(path.resolve()))

    def test_source_file_prefers_a_verified_local_root_over_the_remote_url(self):
        with tempfile.TemporaryDirectory() as temporary:
            path, sources = self.local_source(temporary, b'fixture')
            with patch.dict(os.environ, {'DELAY_TABLE_SOURCE_ROOT': temporary}), \
                    patch.object(MODULE, 'MONTH_SOURCES', sources), \
                    patch.object(MODULE, 'VERIFIED_LOCAL_SOURCES', set()), \
                    contextlib.redirect_stdout(io.StringIO()):
                self.assertEqual(MODULE.source_file(REVISION, '2026-09'), str(path.resolve()))
            with patch.dict(os.environ, {'DELAY_TABLE_SOURCE_ROOT': ''}):
                self.assertTrue(MODULE.source_file(REVISION, '2026-09').startswith('https://huggingface.co/'))

    def test_month_listing_ignores_other_files_and_returns_sorted_months(self):
        entries = [
            {'path': 'monthly_processed_data/data-2026-08.parquet', 'size': 8},
            {'path': 'monthly_processed_data/README.md'},
            {'path': 'monthly_processed_data/data-2026-02.parquet', 'size': 2},
        ]
        with patch.object(MODULE, 'MONTH_SOURCES', {}), \
                patch.object(MODULE.urllib.request, 'urlopen', return_value=io.StringIO(json.dumps(entries))):
            self.assertEqual(MODULE.available_months(REVISION), ['2026-02', '2026-08'])
            self.assertEqual(sorted(MODULE.MONTH_SOURCES[REVISION]), ['2026-02', '2026-08'])
            self.assertEqual(MODULE.MONTH_SOURCES[REVISION]['2026-02']['size'], 2)

    def test_revision_resolution_rejects_anything_but_a_full_sha(self):
        bodies = (
            '{"sha":"main"}', '{"sha":"ABCDEF0123456789ABCDEF0123456789ABCDEF01"}',
            '{"id":"x"}', '{"sha":12}',
        )
        for body in bodies:
            with self.subTest(body=body), \
                    patch.object(MODULE.urllib.request, 'urlopen', return_value=io.StringIO(body)):
                with self.assertRaisesRegex(RuntimeError, 'no valid dataset commit SHA'):
                    MODULE.resolve_source_revision()

    def test_with_source_retries_backs_off_then_succeeds_or_gives_up(self):
        attempts = {'count': 0}

        def flaky():
            attempts['count'] += 1
            if attempts['count'] < 3:
                raise duckdb.HTTPException('HTTP 429')
            return 'rows'

        sleeps = []
        output = io.StringIO()
        with patch.object(MODULE.time, 'sleep', sleeps.append), contextlib.redirect_stdout(output):
            self.assertEqual(MODULE.with_source_retries(flaky, '2026-07'), 'rows')
            self.assertEqual(sleeps, [25, 50])
            self.assertIn('2026-07 retry 2', output.getvalue())

            sleeps.clear()
            calls = []

            def always():
                calls.append(1)
                raise duckdb.HTTPException('HTTP 429')

            self.assertIsNone(MODULE.with_source_retries(always, 'x'))
            self.assertEqual(len(calls), MODULE.SOURCE_READ_ATTEMPTS)
            self.assertEqual(sleeps, [25, 50, 60, 60, 60, 60])

    def test_with_source_retries_does_not_hide_other_errors(self):
        def broken():
            raise duckdb.ParserException('syntax error')

        with self.assertRaises(duckdb.ParserException):
            MODULE.with_source_retries(broken, 'x')

    def test_schema_validation_reads_the_columns_of_a_real_parquet(self):
        with tempfile.TemporaryDirectory() as temporary:
            full = Path(temporary) / 'full.parquet'
            source_parquet(full, [{}])
            connection = duckdb.connect()
            with patch.object(MODULE, 'source_file', return_value=str(full)):
                MODULE.validate_source_schema(connection, REVISION, '2026-09')
            thin = Path(temporary) / 'thin.parquet'
            connection.execute(f"COPY (SELECT 1 AS eva, 2 AS id) TO '{thin}' (FORMAT PARQUET)")
            with patch.object(MODULE, 'source_file', return_value=str(thin)):
                with self.assertRaisesRegex(RuntimeError, 'arrival_planned_time.*train_type'):
                    MODULE.validate_source_schema(connection, REVISION, '2026-09')
            connection.close()

    def test_schema_validation_reports_a_source_that_never_answers(self):
        with patch.object(MODULE, 'source_file', return_value='x.parquet'), \
                patch.object(MODULE, 'with_source_retries', return_value=None):
            with self.assertRaisesRegex(RuntimeError, 'could not be read after six attempts'):
                MODULE.validate_source_schema(object(), REVISION, '2026-09')


class WorkspaceAndLoadTest(unittest.TestCase):
    def workspace(self, temporary, *, reuse=False):
        return patch.multiple(
            MODULE, WORKSPACE=Path(temporary) / 'work', REUSE_WINDOW=reuse, MEMORY_LIMIT='1GB')

    def connect_with(self, temporary, **options):
        clean = {key: value for key, value in os.environ.items() if key != 'BAHNSPARER_ML_SPILL'}
        with self.workspace(temporary, **options), patch.dict(os.environ, clean, clear=True), \
                patch.object(MODULE.duckdb, 'connect', side_effect=NoNetworkConnection):
            return MODULE.connect_workspace()

    def test_workspace_is_created_and_applies_the_resource_limits(self):
        with tempfile.TemporaryDirectory() as temporary:
            connection = self.connect_with(temporary)
            self.addCleanup(connection.real.close)
            self.assertTrue((Path(temporary) / 'work' / 'window.duckdb').exists())
            statements = '\n'.join(connection.statements)
            self.assertIn(f"SET temp_directory = '{Path(temporary) / 'work' / 'spill'}'", statements)
            self.assertIn("SET memory_limit = '1GB'", statements)
            self.assertIn('SET preserve_insertion_order = false', statements)
            self.assertIn('INSTALL httpfs; LOAD httpfs;', statements)

    def test_a_previous_runs_window_never_leaks_into_a_fresh_build(self):
        with tempfile.TemporaryDirectory() as temporary:
            work = Path(temporary) / 'work'
            work.mkdir()
            old = duckdb.connect(str(work / 'window.duckdb'))
            old.execute('CREATE TABLE stops (x INT)')
            old.close()
            (work / 'window.duckdb.wal').write_bytes(b'stale')
            connection = self.connect_with(temporary)
            self.addCleanup(connection.real.close)
            tables = connection.real.execute(
                "SELECT count(*) FROM duckdb_tables() WHERE table_name = 'stops'").fetchone()[0]
            self.assertEqual(tables, 0)
            self.assertFalse((work / 'window.duckdb.wal').exists())

    def test_reuse_keeps_the_existing_window_database(self):
        with tempfile.TemporaryDirectory() as temporary:
            work = Path(temporary) / 'work'
            work.mkdir()
            old = duckdb.connect(str(work / 'window.duckdb'))
            old.execute('CREATE TABLE stops (x INT)')
            old.execute('INSERT INTO stops VALUES (42)')
            old.close()
            connection = self.connect_with(temporary, reuse=True)
            self.addCleanup(connection.real.close)
            self.assertEqual(connection.real.execute('SELECT x FROM stops').fetchall(), [(42,)])

    def test_load_inserts_every_month_with_explicit_arrival_and_departure_flags(self):
        with tempfile.TemporaryDirectory() as temporary:
            july, august = Path(temporary) / 'july.parquet', Path(temporary) / 'august.parquet'
            source_parquet(july, [
                {   # ran on time-ish at both sides
                    'arrival_planned_time': datetime(2026, 7, 1, 10, 0),
                    'arrival_change_time': datetime(2026, 7, 1, 10, 7),
                    'departure_planned_time': datetime(2026, 7, 1, 10, 2),
                    'departure_change_time': datetime(2026, 7, 1, 10, 3),
                    'train_line_station_num': 2, 'id': 'ride-a-4',
                },
                {   # origin: departs, never arrives
                    'eva': '08000002',
                    'departure_planned_time': datetime(2026, 7, 1, 9, 0),
                    'departure_change_time': datetime(2026, 7, 1, 9, 1),
                    'id': 'ride-a-3',
                },
            ])
            source_parquet(august, [
                {   # planned arrival nobody reported on: has_arrival, no delay
                    'arrival_planned_time': datetime(2026, 8, 1, 10, 0),
                    'id': 'plain',
                },
                {   # only the departure side cancelled still cancels the stop
                    'arrival_planned_time': datetime(2026, 8, 2, 10, 0),
                    'arrival_change_time': datetime(2026, 8, 2, 10, 0),
                    'departure_is_canceled': True, 'id': 'x-1-22',
                },
            ])
            paths = {'2026-07': str(july), '2026-08': str(august)}
            connection = duckdb.connect()
            output = io.StringIO()
            with patch.object(MODULE, 'source_file', side_effect=lambda _rev, month: paths[month]), \
                    contextlib.redirect_stdout(output):
                MODULE.load(connection, ['2026-07', '2026-08'], REVISION)
            rows = connection.execute(
                'SELECT eva, ar_delay, dp_delay, is_canceled, has_arrival, has_departure, '
                'train_line_station_num, train_run_id FROM stops ORDER BY ar_time NULLS FIRST, eva').fetchall()
            connection.close()
        self.assertEqual(rows, [
            ('08000002', None, 1, False, False, True, 1, 'ride-a'),
            ('08000001', 7, 1, False, True, True, 2, 'ride-a'),
            ('08000001', None, None, False, True, False, 1, 'plain'),
            ('08000001', 0, None, True, True, False, 1, 'x-1'),
        ])
        self.assertIn('2026-07 ok', output.getvalue())
        self.assertIn('2026-08 ok', output.getvalue())

    def test_load_stops_the_build_when_a_month_cannot_be_read(self):
        connection = InsertFailingConnection(duckdb.connect())
        with patch.object(MODULE, 'source_file', return_value='x.parquet'), \
                patch.object(MODULE.time, 'sleep'), contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaisesRegex(SystemExit, '2026-07 could not be read after six attempts'):
                MODULE.load(connection, ['2026-07', '2026-08'], REVISION)
        self.assertEqual(connection.insert_attempts, MODULE.SOURCE_READ_ATTEMPTS)

    def test_load_window_validates_the_newest_month_then_loads(self):
        connection = MagicMock()
        calls = []
        with patch.object(MODULE, 'REUSE_WINDOW', False), \
                patch.object(MODULE, 'validate_source_schema', side_effect=lambda *a: calls.append(('schema', a))), \
                patch.object(MODULE, 'load', side_effect=lambda *a: calls.append(('load', a))):
            MODULE.load_window(connection, ['2026-01', '2026-02'], REVISION)
        self.assertEqual(calls, [
            ('schema', (connection, REVISION, '2026-02')),
            ('load', (connection, ['2026-01', '2026-02'], REVISION)),
        ])
        connection.execute.assert_not_called()

    def test_load_window_reuses_an_existing_stop_table_only_when_asked(self):
        connection = duckdb.connect()
        connection.execute('CREATE TABLE stops (x INT)')
        with patch.object(MODULE, 'REUSE_WINDOW', True), \
                patch.object(MODULE, 'validate_source_schema') as schema, \
                patch.object(MODULE, 'load') as load, contextlib.redirect_stdout(io.StringIO()) as output:
            MODULE.load_window(connection, ['2026-01'], REVISION)
        schema.assert_not_called()
        load.assert_not_called()
        self.assertIn('DELAY_TABLE_REUSE=1', output.getvalue())

        empty = duckdb.connect()
        with patch.object(MODULE, 'REUSE_WINDOW', True), \
                patch.object(MODULE, 'validate_source_schema') as schema, \
                patch.object(MODULE, 'load') as load:
            MODULE.load_window(empty, ['2026-01'], REVISION)
        schema.assert_called_once()
        load.assert_called_once()


class AggregateTest(unittest.TestCase):
    def test_season_row_measures_each_figure_over_its_own_population(self):
        connection = fresh_stops()
        when = datetime(2026, 9, 1, 12)
        rows = []
        # 31 measured stops: delays 0..30; departure delay 2 for 20 of them, 9 for 11.
        for delay in range(31):
            rows.append(stop_row(
                '008000001', 'ICE', '1', delay, when,
                dp_delay=2 if delay < 20 else 9, run=f'm{delay}',
            ))
        # Two origins: no arrival at all, but a late departure.
        for index in range(2):
            rows.append(stop_row(
                '008000001', 'ICE', '1', None, when, dp_delay=9,
                has_arrival=False, run=f'o{index}',
            ))
        # Two cancelled stops with a huge delay: only the cancellation rate sees them.
        for index in range(2):
            rows.append(stop_row('008000001', 'ICE', '1', 50, when, canceled=True, run=f'c{index}'))
        # A planned arrival nobody reported on.
        rows.append(stop_row(
            '008000001', 'ICE', '1', None, when, dp_delay=None,
            has_departure=False, run='unreported',
        ))
        # The same train key at another station stays under the 30-stop floor.
        for index in range(29):
            rows.append(stop_row('008000002', 'ICE', '1', 1, when, run=f'f{index}'))
        connection.executemany(STOPS_INSERT, rows)

        with patch.object(MODULE, 'feature_partition_count', return_value=1):
            result = MODULE.aggregate(connection, 'train_type || train_number', MODULE.LONG_DISTANCE_SQL)

        # punctual 6/31 -> 19; p90 of 0..30 -> 27; median 15; departure 20/33 -> 61;
        # cancellations 2/36 -> 6; n 31.
        self.assertEqual(result, [('008000001', 'ICE1', 19, 27, 15, 61, 6, 31)])

    def test_regional_layer_is_keyed_by_station_alone_and_ignores_long_distance(self):
        connection = fresh_stops()
        when = datetime(2026, 9, 1, 12)
        rows = [stop_row('008000002', 'RE', str(index % 3), 1, when, dp_delay=1, run=f'r{index}')
                for index in range(35)]
        rows += [stop_row('008000002', 'ICE', '1', 40, when, run=f'i{index}') for index in range(40)]
        connection.executemany(STOPS_INSERT, rows)
        with patch.object(MODULE, 'feature_partition_count', return_value=1):
            result = MODULE.aggregate(connection, "'*'", MODULE.REGIONAL_SQL)
        self.assertEqual(result, [('008000002', '*', 100, 1, 1, 100, 0, 35)])

    def test_group_exactly_at_the_floor_is_kept_and_one_below_is_dropped(self):
        connection = fresh_stops()
        when = datetime(2026, 9, 1, 12)
        rows = [stop_row('008000001', 'IC', '1', 0, when, run=f'a{i}') for i in range(MODULE.MIN_OBSERVATIONS)]
        rows += [
            stop_row('008000001', 'IC', '2', 0, when, run=f'b{i}')
            for i in range(MODULE.MIN_OBSERVATIONS - 1)
        ]
        connection.executemany(STOPS_INSERT, rows)
        with patch.object(MODULE, 'feature_partition_count', return_value=1):
            result = MODULE.aggregate(connection, 'train_type || train_number', MODULE.LONG_DISTANCE_SQL)
        self.assertEqual([row[1] for row in result], ['IC1'])

    def test_recent_window_counts_only_complete_days_before_the_window_end(self):
        connection = fresh_stops()
        recent_day = datetime(2026, 9, 30, 12)
        rows = []
        # ICE1: 12 recent stops, 8 on time and 4 ten minutes late.
        rows += [
            stop_row('008000001', 'ICE', '1', 0 if index < 8 else 10, recent_day, run=f'a{index}')
            for index in range(12)
        ]
        # ICE2: nine recent stops is under the floor of ten.
        rows += [stop_row('008000001', 'ICE', '2', 0, recent_day, run=f'b{index}') for index in range(9)]
        # ICE3: ten recent stops plus two the minute before the window opens.
        rows += [stop_row('008000001', 'ICE', '3', 3, recent_day, run=f'c{index}') for index in range(10)]
        rows += [
            stop_row('008000001', 'ICE', '3', 40, datetime(2026, 8, 31, 23, 59), run=f'd{index}')
            for index in range(2)
        ]
        # ICE4: plenty of stops, all older than thirty days.
        rows += [
            stop_row('008000001', 'ICE', '4', 5, datetime(2026, 8, 1, 12), run=f'e{index}')
            for index in range(15)
        ]
        # Regional traffic never enters the long-distance layer.
        rows += [stop_row('008000001', 'RE', '9', 5, recent_day, run=f'f{index}') for index in range(20)]
        connection.executemany(STOPS_INSERT, rows)

        self.assertEqual(MODULE.recent_window_end(connection), date(2026, 10, 1))
        result = MODULE.aggregate_recent(connection, 'train_type || train_number', MODULE.LONG_DISTANCE_SQL)
        self.assertEqual(sorted(result), [
            ('008000001', 'ICE1', 0, 67, 12),
            ('008000001', 'ICE3', 3, 100, 10),
        ])

    def test_latest_complete_date_refuses_an_empty_window(self):
        connection = fresh_stops()
        with self.assertRaisesRegex(RuntimeError, 'no complete day'):
            MODULE.latest_complete_date(connection, MODULE.LONG_DISTANCE_SQL)

    def test_partitioned_rows_binds_the_guarded_partition_count(self):
        connection = MagicMock()
        with patch.object(MODULE, 'partitioned_rows_in', return_value=['x']) as inner, \
                patch.object(MODULE, 'feature_partition_count', return_value=7):
            self.assertEqual(MODULE.partitioned_rows(connection, 'SELECT 1', 'eva'), ['x'])
        inner.assert_called_once_with(connection, 'SELECT 1', 'eva', 7)


class WindowMonthsTest(unittest.TestCase):
    def test_window_starts_in_january_after_the_timetable_change_and_stops_before_this_month(self):
        listing = ['2025-11', '2025-12', '2026-01', '2026-02', '2026-11', '2026-12']
        with patch.object(MODULE, 'available_months', return_value=listing) as available:
            months = MODULE.window_months(date(2026, 12, 6), date(2025, 12, 14), REVISION)
        self.assertEqual(months, ['2026-01', '2026-02', '2026-11'])
        available.assert_called_once_with(REVISION)

    def test_window_with_no_complete_month_stops_the_build(self):
        with patch.object(MODULE, 'available_months', return_value=['2025-12', '2026-01']):
            with self.assertRaisesRegex(SystemExit, 'no monthly files at or after 2026-01'):
                MODULE.window_months(date(2026, 1, 20), date(2025, 12, 14), REVISION)


def populated_window():
    """Season and recent behaviour that diverge for ICE1; one regional station."""
    connection = fresh_stops()
    old, recent = datetime(2026, 7, 1, 12), datetime(2026, 9, 30, 12)
    rows = [stop_row('008000001', 'ICE', '1', 0, old, run=f'o{i}') for i in range(40)]
    rows += [stop_row('008000001', 'ICE', '1', 20, recent, run=f'n{i}') for i in range(20)]
    rows += [stop_row('008000002', 'RE', '7', 1, old, dp_delay=1, run=f'r{i}') for i in range(35)]
    rows += [stop_row('008000003', 'ICE', '2', 0, old, run=f'u{i}') for i in range(29)]
    connection.executemany(STOPS_INSERT, rows)
    return connection


class WriterTest(unittest.TestCase):
    def test_app_table_is_written_with_season_recent_and_regional_layers(self):
        connection = populated_window()
        with tempfile.TemporaryDirectory() as temporary:
            out = Path(temporary) / 'nested' / 'delays.json'
            output = io.StringIO()
            with patch.object(MODULE, 'OUT', out), \
                    patch.object(MODULE, 'feature_partition_count', return_value=1), \
                    contextlib.redirect_stdout(output):
                MODULE.write_app_table(connection, ['2026-07', '2026-09'], REVISION)
            raw = out.read_text(encoding='utf8')
            table = json.loads(raw)
        self.assertTrue(raw.isascii())
        self.assertNotIn(': ', raw)
        self.assertEqual(table['von'], '2026-07')
        self.assertEqual(table['bis'], '2026-09')
        self.assertEqual(table['sourceRevision'], REVISION)
        self.assertEqual(table['sourceSchemaVersion'], MODULE.SOURCE_SCHEMA_VERSION)
        self.assertEqual(table['minBeobachtungen'], 30)
        self.assertEqual(table['puenktlichUnterMinuten'], 6)
        self.assertEqual(table['felder'], list(MODULE.FIELDS))
        self.assertEqual(table['quelle'], MODULE.SOURCE_ATTRIBUTION)
        self.assertEqual(table['lizenz'], 'CC BY 4.0')
        # 40 on time + 20 at 20 min: punctual 67, p90 20, median 0, departures 100, none cancelled, n 60.
        self.assertEqual(table['zuege'], {'8000001': {'ICE1': '1v.k.0.2s.0.1o'}})
        self.assertEqual(table['basis'], {'8000001': {'ICE': '1v.k.0.2s.0.1o'}})
        # Regional rows are flattened to one packed string per station; 29 stops is under the floor.
        self.assertEqual(table['nahverkehr'], {'8000002': '2s.1.1.2s.0.z'})
        recent = table['aktuell']
        self.assertEqual(recent['tage'], 30)
        self.assertEqual(recent['bis'], '2026-10-01')
        self.assertEqual(recent['minBeobachtungen'], 10)
        self.assertEqual(recent['felder'], list(MODULE.RECENT_FIELDS))
        # Last 30 days: median 20, 0 % punctual, 20 observations.
        self.assertEqual(recent['zuege'], {'8000001': {'ICE1': 'k.0.k'}})
        self.assertEqual(recent['basis'], {'8000001': {'ICE': 'k.0.k'}})
        self.assertEqual(recent['nahverkehr'], {})
        text = output.getvalue()
        self.assertIn('1 train rows, 1 base rows, 1 regional stations, 1 stations', text)
        self.assertIn('aktuell (30d bis 2026-10-01, n >= 10)', text)
        self.assertIn('ceiling: 700 KB as a built chunk', text)

    def test_recent_rows_that_match_the_season_are_left_out_of_the_table(self):
        connection = fresh_stops()
        when = datetime(2026, 9, 30, 12)
        connection.executemany(STOPS_INSERT, [
            stop_row('008000001', 'ICE', '1', 2, when, run=f'a{i}') for i in range(40)])
        with tempfile.TemporaryDirectory() as temporary:
            out = Path(temporary) / 'delays.json'
            with patch.object(MODULE, 'OUT', out), \
                    patch.object(MODULE, 'feature_partition_count', return_value=1), \
                    contextlib.redirect_stdout(io.StringIO()):
                MODULE.write_app_table(connection, ['2026-09'], REVISION)
            table = json.loads(out.read_text(encoding='utf8'))
        self.assertEqual(list(table['zuege']['8000001']), ['ICE1'])
        self.assertEqual(table['aktuell']['zuege'], {})
        self.assertEqual(table['aktuell']['basis'], {})

    def site_fixture(self):
        site = {'trains': [{'slug': 't1'}]}
        stations = {'metadata': {'bis': '2026-09'}, 'stations': [
            {'slug': 'a', 'name': 'Köln Hbf', 'trains': ['t2', 't1']}]}
        details = {'07': {'a': {'zuege': [['ICE 1']]}}, '12': {'b': {'zuege': []}}}
        stops = {
            'stations': ['a'], 'halte': {'t1': [0]},
            'ankuenfte': {'t1': [[1], [2]], 't2': [[3]]},
        }
        return site, stations, details, stops

    def patched_site_paths(self, root):
        return patch.multiple(
            MODULE,
            SITE_OUT=root / 'data' / 'rail-data.json',
            SITE_STATIONS_OUT=root / 'data' / 'rail-stations.json',
            SITE_STATION_DETAILS_OUT=root / 'data' / 'rail-station-details',
            SITE_STOPS_OUT=root / 'data' / 'rail-stops.json',
        )

    def test_site_files_are_written_and_stale_detail_shards_are_replaced(self):
        site, stations, details, stops = self.site_fixture()
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            shard_dir = root / 'data' / 'rail-station-details'
            shard_dir.mkdir(parents=True)
            (shard_dir / '99.json').write_text('{"old":true}')
            (shard_dir / 'notes.txt').write_text('keep')
            output = io.StringIO()
            with self.patched_site_paths(root), \
                    patch.object(MODULE, 'build_site_data', return_value=(site, stations, details, stops)), \
                    contextlib.redirect_stdout(output):
                MODULE.write_site_data(MagicMock(), ['2026-09'], REVISION)
            self.assertEqual(json.loads((root / 'data' / 'rail-data.json').read_text(encoding='utf8')), site)
            packed = json.loads((root / 'data' / 'rail-stations.json').read_text(encoding='utf8'))
            self.assertEqual(packed['trainKeys'], ['t1', 't2'])
            self.assertEqual(packed['stations'][0]['trains'], [1, 0])
            self.assertEqual(packed['stations'][0]['name'], 'Köln Hbf')
            self.assertEqual(sorted(path.name for path in shard_dir.iterdir()), ['07.json', '12.json', 'notes.txt'])
            self.assertEqual(json.loads((shard_dir / '07.json').read_text(encoding='utf8')), details['07'])
            self.assertEqual(json.loads((root / 'data' / 'rail-stops.json').read_text(encoding='utf8')), stops)
            self.assertNotIn(' ', (root / 'data' / 'rail-data.json').read_text(encoding='utf8').replace('Köln Hbf', ''))
        text = output.getvalue()
        self.assertIn('1 stations', text)
        self.assertIn('1 trains with an ordered stop list, 3 per-stop arrival rows', text)
        self.assertIn('KB largest shard', text)

    def test_site_writer_rejects_malformed_stop_data(self):
        site, stations, details, stops = self.site_fixture()
        stops['halte'] = ['not', 'a', 'mapping']
        with tempfile.TemporaryDirectory() as temporary:
            with self.patched_site_paths(Path(temporary)), \
                    patch.object(MODULE, 'build_site_data', return_value=(site, stations, details, stops)), \
                    contextlib.redirect_stdout(io.StringIO()):
                with self.assertRaisesRegex(TypeError, 'must map trains to halts and arrivals'):
                    MODULE.write_site_data(MagicMock(), ['2026-09'], REVISION)

    def test_site_writer_copes_with_no_detail_shards(self):
        site, stations, _, stops = self.site_fixture()
        with tempfile.TemporaryDirectory() as temporary:
            output = io.StringIO()
            with self.patched_site_paths(Path(temporary)), \
                    patch.object(MODULE, 'build_site_data', return_value=(site, stations, {}, stops)), \
                    contextlib.redirect_stdout(output):
                MODULE.write_site_data(MagicMock(), ['2026-09'], REVISION)
            self.assertEqual(list((Path(temporary) / 'data' / 'rail-station-details').iterdir()), [])
        self.assertIn('0 KB total, 0 KB largest shard', output.getvalue())

    def test_build_site_data_binds_the_newest_complete_day_and_partition_count(self):
        connection = MagicMock()
        with patch.object(MODULE, 'latest_complete_date', return_value=date(2026, 9, 30)), \
                patch.object(MODULE, 'feature_partition_count', return_value=4), \
                patch.object(MODULE, 'build_site_data_in', return_value=('result',)) as inner:
            self.assertEqual(MODULE.build_site_data(connection, ['2026-09'], REVISION), ('result',))
        inner.assert_called_once_with(connection, ['2026-09'], REVISION, 4, date(2026, 9, 30))


class MainTest(unittest.TestCase):
    def fixed_today(self, day):
        class FixedDate(date):
            @classmethod
            def today(cls):
                return day

        return FixedDate

    def test_main_runs_the_stages_in_order_with_one_pinned_revision(self):
        calls = []
        connection = object()
        record = lambda name, result=None: (lambda *args: (calls.append((name, args)), result)[1])  # noqa: E731
        output = io.StringIO()
        with patch.object(sys, 'argv', ['build-delay-table.py']), \
                patch.object(MODULE, 'require_guarded_run', record('guard')), \
                patch.object(MODULE, 'date', self.fixed_today(date(2026, 12, 6))), \
                patch.object(MODULE, 'resolve_source_revision', record('revision', REVISION)), \
                patch.object(MODULE, 'window_months', record('months', ['2026-01', '2026-11'])), \
                patch.object(MODULE, 'connect_workspace', record('connect', connection)), \
                patch.object(MODULE, 'load_window', record('load')), \
                patch.object(MODULE, 'write_app_table', record('app')), \
                patch.object(MODULE, 'write_site_data', record('site')), \
                contextlib.redirect_stdout(output):
            MODULE.main()
        months = ['2026-01', '2026-11']
        self.assertEqual(
            [name for name, _ in calls],
            ['guard', 'revision', 'months', 'connect', 'load', 'app', 'site'],
        )
        by_name = dict(calls)
        self.assertEqual(by_name['months'], (date(2026, 12, 6), date(2025, 12, 14), REVISION))
        for stage in ('load', 'app', 'site'):
            self.assertEqual(by_name[stage], (connection, months, REVISION))
        self.assertIn(f'Hugging Face revision {REVISION}', output.getvalue())
        self.assertIn('Fahrplanwechsel 2025-12-14, reading 2 months from 2026-01', output.getvalue())

    def test_main_does_nothing_when_the_guard_refuses(self):
        with patch.object(sys, 'argv', ['build-delay-table.py']), \
                patch.object(MODULE, 'require_guarded_run', side_effect=SystemExit('needs approval')), \
                patch.object(MODULE, 'resolve_source_revision') as revision, \
                patch.object(MODULE, 'connect_workspace') as connect:
            with self.assertRaisesRegex(SystemExit, 'needs approval'):
                MODULE.main()
        revision.assert_not_called()
        connect.assert_not_called()

    def test_unguarded_run_on_the_mac_is_refused_before_any_network_or_database_work(self):
        clean = {key: value for key, value in os.environ.items() if not key.startswith('BAHNSPARER_ML')}
        with patch.object(sys, 'platform', 'darwin'), patch.object(sys, 'argv', ['build-delay-table.py']), \
                patch.dict(os.environ, clean, clear=True), \
                patch.object(MODULE.urllib.request, 'urlopen') as urlopen, \
                patch.object(MODULE, 'connect_workspace') as connect:
            with self.assertRaisesRegex(SystemExit, 'fresh approval from Max'):
                MODULE.main()
        urlopen.assert_not_called()
        connect.assert_not_called()

    def test_unknown_arguments_are_rejected_and_help_exits_cleanly(self):
        errors = io.StringIO()
        with patch.object(sys, 'argv', ['build-delay-table.py', '--everything']), \
                patch.object(MODULE, 'require_guarded_run'), \
                patch.object(MODULE, 'resolve_source_revision') as revision, \
                contextlib.redirect_stderr(errors):
            with self.assertRaises(SystemExit) as error:
                MODULE.main()
        self.assertEqual(error.exception.code, 2)
        self.assertIn('unrecognized arguments: --everything', errors.getvalue())
        revision.assert_not_called()

        output = io.StringIO()
        with patch.object(sys, 'argv', ['build-delay-table.py', '--help']), \
                patch.object(MODULE, 'require_guarded_run'), contextlib.redirect_stdout(output):
            with self.assertRaises(SystemExit) as error:
                MODULE.main()
        self.assertEqual(error.exception.code, 0)
        self.assertIn('Build the delay table the app ships', output.getvalue())


if __name__ == '__main__':
    unittest.main()
