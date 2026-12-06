"""Tests for scripts/check-delay-table.py, the independent delay-table verifier.

No network: the upstream Parquet is replaced by tiny local Parquet files with the
real column names, reached by pointing `source_file` at them.
"""

import contextlib
import importlib.util
import io
import json
import os
import random
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import duckdb

SCRIPT = Path(__file__).with_name('check-delay-table.py')
SPEC = importlib.util.spec_from_file_location('check_delay_table_under_test', SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f'cannot load {SCRIPT}')
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class CapturedExit:
    """Context manager that records a SystemExit raised inside it instead of propagating."""

    def __init__(self):
        self.code = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, _traceback):
        if exc_type is not None and issubclass(exc_type, SystemExit):
            self.code = exc.code
            return True
        return False


REVISION = 'a' * 40
FIELDS = ['ankunftPuenktlich', 'ankunftP90', 'ankunftMedian', 'abfahrtPuenktlich', 'ausfall', 'beobachtungen']
POSITIONS = {'median': 2, 'punctual': 0, 'observations': 5}


def pack(values):
    digits = '0123456789abcdefghijklmnopqrstuvwxyz'

    def base36(number):
        out = ''
        while True:
            out = digits[number % 36] + out
            number //= 36
            if not number:
                return out

    return '.'.join(base36(value) for value in values)


def write_month(path, rows):
    """rows: (eva, type, number, planned, changed, arrival_cancelled, departure_cancelled)."""
    connection = duckdb.connect()
    connection.execute("""CREATE TABLE month (
        eva VARCHAR, train_type VARCHAR, train_number VARCHAR,
        arrival_planned_time TIMESTAMP, arrival_change_time TIMESTAMP,
        arrival_is_canceled BOOLEAN, departure_is_canceled BOOLEAN)""")
    if rows:
        connection.executemany('INSERT INTO month VALUES (?, ?, ?, ?, ?, ?, ?)', rows)
    connection.execute(f"COPY month TO '{path}' (FORMAT PARQUET)")
    connection.close()


def stop(
    eva, key_type, number, delay, *, cancelled=False, departure_cancelled=False, day=1,
    planned=True, changed=True,
):
    from datetime import datetime, timedelta
    base = datetime(2026, 1, day, 12, 0)
    return (
        eva, key_type, number,
        base if planned else None,
        base + timedelta(minutes=delay) if changed and planned else None,
        cancelled, departure_cancelled,
    )


class OfflineConnection:
    """A real DuckDB connection that only skips the network extension install."""

    def __init__(self):
        self.real = duckdb.connect()
        self.statements = []

    def execute(self, query, parameters=None):
        self.statements.append(query)
        if query.startswith('INSTALL httpfs'):
            return self.real
        if parameters is None:
            return self.real.execute(query)
        return self.real.execute(query, parameters)


class FailingConnection:
    def __init__(self, failures):
        self.failures = failures
        self.calls = 0

    def execute(self, query, parameters=None):
        self.calls += 1
        if self.calls <= self.failures:
            raise duckdb.HTTPException('HTTP 429')
        return self

    def fetchall(self):
        return [('ok',)]


class PureHelperTest(unittest.TestCase):
    def test_source_file_pins_the_revision_and_rejects_malformed_inputs(self):
        url = MODULE.source_file(REVISION, '2026-07')
        self.assertTrue(url.endswith(f'/resolve/{REVISION}/monthly_processed_data/data-2026-07.parquet'))
        for revision in ('main', 'A' * 40, 'a' * 39, ''):
            with self.subTest(revision=revision), self.assertRaisesRegex(ValueError, 'sourceRevision'):
                MODULE.source_file(revision, '2026-07')
        for month in ('2026-7', '2026-07-01', '../x', ''):
            with self.subTest(month=month), self.assertRaisesRegex(ValueError, 'source month'):
                MODULE.source_file(REVISION, month)

    def test_validate_source_columns_lists_every_missing_column_sorted(self):
        MODULE.validate_source_columns(set(MODULE.SOURCE_COLUMNS) | {'extra'})
        with self.assertRaises(RuntimeError) as error:
            MODULE.validate_source_columns(set(MODULE.SOURCE_COLUMNS) - {'eva', 'train_type'})
        self.assertIn('eva, train_type', str(error.exception))
        self.assertIn(str(MODULE.SOURCE_SCHEMA_VERSION), str(error.exception))

    def test_unpack_reads_the_builder_encoding(self):
        self.assertEqual(MODULE.unpack('1v.k.0.2s.0.1o'), [67, 20, 0, 100, 0, 60])
        self.assertEqual(MODULE.unpack('z'), [35])
        self.assertEqual(MODULE.unpack(pack([0, 36, 1295, 1296])), [0, 36, 1295, 1296])

    def test_months_between_walks_across_year_ends(self):
        self.assertEqual(MODULE.months_between('2026-01', '2026-01'), ['2026-01'])
        self.assertEqual(
            MODULE.months_between('2025-11', '2026-02'),
            ['2025-11', '2025-12', '2026-01', '2026-02'],
        )
        self.assertEqual(MODULE.months_between('2026-03', '2026-02'), [])

    def test_sample_rows_never_exceeds_the_table(self):
        zuege = {'1': {'ICE1': 'x', 'ICE2': 'y'}, '2': {'IC3': 'z'}}
        sample = MODULE.sample_rows(zuege, 10, random.Random(1))
        self.assertEqual(sorted(sample), [('1', 'ICE1'), ('1', 'ICE2'), ('2', 'IC3')])
        self.assertEqual(MODULE.sample_rows({}, 5, random.Random(1)), [])

    def test_table_revision_refuses_tables_that_cannot_be_verified(self):
        with self.assertRaisesRegex(SystemExit, 'no sourceRevision'):
            MODULE.table_revision({'sourceSchemaVersion': 2})
        with self.assertRaisesRegex(SystemExit, 'no sourceRevision'):
            MODULE.table_revision({'sourceRevision': 123, 'sourceSchemaVersion': 2})
        with self.assertRaisesRegex(SystemExit, "unsupported sourceSchemaVersion '?1"):
            MODULE.table_revision({'sourceRevision': REVISION, 'sourceSchemaVersion': 1})
        with self.assertRaisesRegex(SystemExit, 'unsupported sourceSchemaVersion None'):
            MODULE.table_revision({'sourceRevision': REVISION})
        self.assertEqual(
            MODULE.table_revision({'sourceRevision': REVISION, 'sourceSchemaVersion': 2}), REVISION)

    def test_observed_arrivals_query_has_one_placeholder_per_value(self):
        query = MODULE.observed_arrivals_query(3, 2)
        self.assertEqual(query.count('read_parquet(?)'), 3)
        self.assertEqual(query.count(' UNION ALL '), 2)
        self.assertEqual(query.count('(?, ?)'), 2)
        # month placeholders + two (eva, key) pairs
        self.assertEqual(query.count('?'), 3 + 4)

    def test_observed_arrivals_query_refuses_an_empty_sample(self):
        # Without rows the SQL would end in "IN (VALUES )", which DuckDB rejects.
        with self.assertRaises(ValueError):
            MODULE.observed_arrivals_query(2, 0)
        with self.assertRaises(ValueError):
            MODULE.observed_arrivals_query(0, 2)

    def test_observed_population_drops_cancelled_and_unreported_stops(self):
        self.assertEqual(
            MODULE.observed_population([0, 3, None, 7, 9], [False, False, False, True, False]),
            [0, 3, 9],
        )
        self.assertEqual(MODULE.observed_population([], []), [])
        self.assertEqual(MODULE.observed_population([None], [False]), [])

    def test_shipped_delay_clamps_early_trains_to_zero(self):
        self.assertEqual(MODULE.shipped_delay(-0.5), 0)
        self.assertEqual(MODULE.shipped_delay(7.9), 7)


class RowDisagreementTest(unittest.TestCase):
    def packed(self, median, punctual, observations):
        return [punctual, 0, median, 0, 0, observations]

    def test_agreeing_row_has_no_failures(self):
        # delays 0 2 4 10 20: median 4, 3 of 5 under six minutes = 60 %
        ran = [0, 2, 4, 10, 20]
        self.assertEqual(
            MODULE.row_disagreements('r', self.packed(4, 60, 5), ran, POSITIONS), [])

    def test_one_minute_and_one_point_are_rounding_not_a_bug(self):
        ran = [0, 2, 4, 10, 20]
        self.assertEqual(
            MODULE.row_disagreements('r', self.packed(5, 61, 5), ran, POSITIONS), [])
        self.assertEqual(
            MODULE.row_disagreements('r', self.packed(3, 59, 5), ran, POSITIONS), [])

    def test_each_measure_fails_independently_beyond_the_tolerance(self):
        ran = [0, 2, 4, 10, 20]
        failures = MODULE.row_disagreements('8000001/ICE1', self.packed(6, 60, 5), ran, POSITIONS)
        self.assertEqual(failures, ['8000001/ICE1: median 6 shipped, 4 recomputed'])
        failures = MODULE.row_disagreements('r', self.packed(4, 53, 5), ran, POSITIONS)
        self.assertEqual(failures, ['r: punctual 53 % shipped, 60 % recomputed'])
        failures = MODULE.row_disagreements('r', self.packed(4, 60, 30), ran, POSITIONS)
        self.assertEqual(failures, ['r: n 30 shipped, 5 observed arrivals'])
        failures = MODULE.row_disagreements('r', self.packed(9, 10, 6), ran, POSITIONS)
        self.assertEqual(len(failures), 3)

    def test_early_arrivals_compare_as_zero_median_and_count_as_punctual(self):
        ran = [-5, -3, -1]
        self.assertEqual(
            MODULE.row_disagreements('r', self.packed(0, 100, 3), ran, POSITIONS), [])

    def test_exactly_six_minutes_late_is_not_punctual(self):
        ran = [5, 6]
        self.assertEqual(
            MODULE.row_disagreements('r', self.packed(5, 50, 2), ran, POSITIONS), [])


class SourceReadTest(unittest.TestCase):
    def test_fetch_with_retry_backs_off_on_http_errors_then_succeeds(self):
        connection = FailingConnection(failures=2)
        sleeps = []
        output = io.StringIO()
        with patch.object(MODULE.time, 'sleep', sleeps.append), contextlib.redirect_stdout(output):
            rows = MODULE.fetch_with_retry(connection, 'SELECT 1', [], 'retry')
        self.assertEqual(rows, [('ok',)])
        self.assertEqual(sleeps, [25, 50])
        self.assertIn('retry 1', output.getvalue())
        self.assertIn('waiting 50s', output.getvalue())

    def test_fetch_with_retry_gives_up_after_six_attempts_with_capped_pauses(self):
        connection = FailingConnection(failures=99)
        sleeps = []
        with patch.object(MODULE.time, 'sleep', sleeps.append), \
                contextlib.redirect_stdout(io.StringIO()):
            self.assertIsNone(MODULE.fetch_with_retry(connection, 'SELECT 1', [], 'retry'))
        self.assertEqual(connection.calls, MODULE.SOURCE_ATTEMPTS)
        self.assertEqual(sleeps, [25, 50, 60, 60, 60, 60])

    def test_non_http_errors_are_not_swallowed(self):
        class Broken:
            def execute(self, *_):
                raise duckdb.ParserException('syntax')

        with self.assertRaises(duckdb.ParserException):
            MODULE.fetch_with_retry(Broken(), 'SELEC', [], 'retry')

    def test_schema_check_reads_real_parquet_columns(self):
        with tempfile.TemporaryDirectory() as temporary:
            good = Path(temporary) / 'good.parquet'
            write_month(good, [stop('01', 'ICE', '1', 1)])
            connection = duckdb.connect()
            with patch.object(MODULE, 'source_file', return_value=str(good)):
                MODULE.validate_source_schema(connection, REVISION, '2026-01')
            thin = Path(temporary) / 'thin.parquet'
            connection.execute(f"COPY (SELECT 'x' AS eva) TO '{thin}' (FORMAT PARQUET)")
            with patch.object(MODULE, 'source_file', return_value=str(thin)):
                with self.assertRaisesRegex(RuntimeError, 'arrival_change_time'):
                    MODULE.validate_source_schema(connection, REVISION, '2026-01')
            connection.close()

    def test_schema_check_reports_an_unreadable_source(self):
        with patch.object(MODULE, 'fetch_with_retry', return_value=None):
            with self.assertRaisesRegex(RuntimeError, 'could not be read after six attempts'):
                MODULE.validate_source_schema(object(), REVISION, '2026-01')

    def test_fetch_observed_strips_zero_padding_and_only_returns_sampled_stops(self):
        with tempfile.TemporaryDirectory() as temporary:
            january = Path(temporary) / 'january.parquet'
            february = Path(temporary) / 'february.parquet'
            write_month(january, [
                stop('08000001', 'ICE', '1', 4),
                stop('08000001', 'ICE', '1', 12, cancelled=True),
                stop('08000002', 'IC', '9', 3),
                stop('08000001', 'ICE', '1', 0, planned=False),
            ])
            write_month(february, [
                stop('08000001', 'ICE', '1', 20, day=2),
                stop('08000001', 'ICE', '1', 1, day=3, changed=False),
                stop('08000003', 'EC', '5', 2),
            ])
            paths = {'2026-01': str(january), '2026-02': str(february)}
            connection = duckdb.connect()
            with patch.object(MODULE, 'source_file', side_effect=lambda _rev, month: paths[month]):
                seen = MODULE.fetch_observed(
                    connection, REVISION, ['2026-01', '2026-02'],
                    [('8000001', 'ICE1'), ('8000009', 'ICE2')],
                )
            connection.close()
        self.assertEqual(list(seen), [('8000001', 'ICE1')])
        delays, cancelled = seen[('8000001', 'ICE1')]
        # The unplanned stop is filtered in SQL; the unreported one stays as None.
        self.assertEqual(
            sorted(zip(delays, cancelled), key=lambda pair: (pair[0] is None, pair[0] or 0)),
            [(4, False), (12, True), (20, False), (None, False)],
        )

    def test_fetch_observed_stops_when_the_source_never_answers(self):
        with patch.object(MODULE, 'source_file', return_value='x'), \
                patch.object(MODULE, 'fetch_with_retry', return_value=None):
            with self.assertRaisesRegex(SystemExit, 'could not be read after six attempts'):
                MODULE.fetch_observed(object(), REVISION, ['2026-01'], [('1', 'ICE1')])


class MainTest(unittest.TestCase):
    def run_main(self, table, months, argv_extra=(), connection=None):
        """Run main() against a table and per-month Parquet rows; return (exit, stdout)."""
        with tempfile.TemporaryDirectory() as temporary:
            temp = Path(temporary)
            table_path = temp / 'delays.json'
            table_path.write_text(json.dumps(table), encoding='utf8')
            paths = {}
            for month, rows in months.items():
                paths[month] = str(temp / f'{month}.parquet')
                write_month(paths[month], rows)
            offline = connection or OfflineConnection()
            output = io.StringIO()
            caught = CapturedExit()
            argv = ['check-delay-table.py', '--table', str(table_path), *argv_extra]
            with patch.object(sys, 'argv', argv), \
                    patch.object(MODULE, 'require_guarded_run'), \
                    patch.object(MODULE, 'configure_duckdb'), \
                    patch.object(MODULE.duckdb, 'connect', return_value=offline), \
                    patch.object(MODULE, 'source_file', side_effect=lambda _rev, month: paths[month]), \
                    contextlib.redirect_stdout(output), caught:
                MODULE.main()
            return caught.code, output.getvalue(), offline

    def table(self, zuege):
        return {
            'von': '2026-01', 'bis': '2026-02', 'sourceRevision': REVISION,
            'sourceSchemaVersion': 2, 'felder': FIELDS, 'zuege': zuege,
        }

    def months(self):
        return {
            '2026-01': [
                stop('08000001', 'ICE', '1', 0),
                stop('08000001', 'ICE', '1', 2, day=2),
                stop('08000001', 'ICE', '1', 4, day=3),
                stop('08000001', 'ICE', '1', 99, day=4, cancelled=True),
                stop('08000001', 'ICE', '1', 7, day=5, planned=False),
            ],
            '2026-02': [
                stop('08000001', 'ICE', '1', 10),
                stop('08000001', 'ICE', '1', 20, day=2),
                stop('08000001', 'ICE', '1', 1, day=3, changed=False),
                stop('08000002', 'IC', '9', -4),
                stop('08000002', 'IC', '9', -2, day=2),
            ],
        }

    def test_matching_table_passes_and_reports_the_checked_rows(self):
        # ICE1: delays 0 2 4 10 20 -> median 4, 3/5 punctual (60 %), n 5
        # IC9: delays -4 -2 -> median clamps to 0, both punctual, n 2
        table = self.table({
            '8000001': {'ICE1': pack([60, 15, 4, 0, 0, 5])},
            '8000002': {'IC9': pack([100, 0, 0, 0, 0, 2])},
        })
        code, text, offline = self.run_main(table, self.months())
        self.assertIsNone(code)
        self.assertIn('2 rows against 2 months (2026-01..2026-02)', text)
        self.assertIn('2 rows recomputed. 0 disagreements', text)
        self.assertIn('OK - the shipped figures agree', text)
        self.assertTrue(any(statement.startswith('INSTALL httpfs') for statement in offline.statements))

    def test_disagreeing_rows_exit_one_and_name_each_row(self):
        table = self.table({
            '8000001': {'ICE1': pack([10, 15, 12, 0, 0, 77])},
        })
        code, text, _ = self.run_main(table, self.months())
        self.assertEqual(code, 1)
        self.assertIn('3 disagreements', text)
        self.assertIn('8000001/ICE1: median 12 shipped, 4 recomputed', text)
        self.assertIn('8000001/ICE1: punctual 10 % shipped, 60 % recomputed', text)
        self.assertIn('8000001/ICE1: n 77 shipped, 5 observed arrivals', text)
        self.assertNotIn('OK - the shipped figures', text)

    def test_row_without_any_arrival_in_the_source_is_a_failure(self):
        table = self.table({'8000009': {'ICE7': pack([100, 0, 0, 0, 0, 30])}})
        code, text, _ = self.run_main(table, self.months())
        self.assertEqual(code, 1)
        self.assertIn('0 rows recomputed. 1 disagreements', text)
        self.assertIn('8000009/ICE7: shipped, but the source has no ARRIVALS for it', text)

    def test_row_whose_stops_were_never_observed_is_a_failure(self):
        months = {
            '2026-01': [stop('08000004', 'ICE', '4', 3, changed=False)],
            '2026-02': [stop('08000004', 'ICE', '4', 3, cancelled=True)],
        }
        table = self.table({'8000004': {'ICE4': pack([100, 0, 0, 0, 0, 2])}})
        code, text, _ = self.run_main(table, months)
        self.assertEqual(code, 1)
        self.assertIn('8000004/ICE4: shipped, but no stop has an observed arrival', text)

    def test_departure_cancellation_also_excludes_the_stop(self):
        months = {
            '2026-01': [
                stop('08000005', 'ICE', '5', 1),
                stop('08000005', 'ICE', '5', 30, departure_cancelled=True, day=2),
            ],
            '2026-02': [stop('08000005', 'ICE', '5', 3, day=2)],
        }
        table = self.table({'8000005': {'ICE5': pack([100, 0, 2, 0, 0, 2])}})
        code, text, _ = self.run_main(table, months)
        self.assertIsNone(code, text)

    def test_sample_flag_limits_the_rows_and_the_seed_picks_them(self):
        months = {'2026-01': [], '2026-02': []}
        zuege = {}
        for number in range(1, 6):
            eva = f'0800000{number}'
            months['2026-01'].append(stop(eva, 'ICE', str(number), 2))
            zuege[f'800000{number}'] = {f'ICE{number}': pack([100, 0, 2, 0, 0, 1])}
        code, text, _ = self.run_main(self.table(zuege), months, ['--sample', '2', '--seed', '3'])
        self.assertIsNone(code, text)
        self.assertIn('2 rows against 2 months', text)
        self.assertIn('2 rows recomputed', text)
        # Same seed reproduces the audited rows.
        _, again, _ = self.run_main(self.table(zuege), months, ['--sample', '2', '--seed', '3'])
        self.assertEqual(text, again)

    def test_long_failure_lists_are_cut_at_twenty_lines(self):
        months = {'2026-01': [], '2026-02': []}
        zuege = {}
        for number in range(1, 26):
            zuege[f'9{number:06d}'] = {f'ICE{number}': pack([100, 0, 0, 0, 0, 30])}
        code, text, _ = self.run_main(self.table(zuege), months, ['--sample', '25'])
        self.assertEqual(code, 1)
        self.assertIn('25 disagreements', text)
        self.assertEqual(text.count('shipped, but the source has no ARRIVALS'), 20)

    def test_table_without_a_revision_is_refused_before_any_source_read(self):
        table = self.table({'1': {'ICE1': '1'}})
        del table['sourceRevision']
        code, _, offline = self.run_main(table, {})
        self.assertIn('no sourceRevision', str(code))
        self.assertEqual(offline.statements, [])

    def test_an_empty_sample_fails_before_any_source_read(self):
        for zuege, extra in (({}, []), ({'8000001': {'ICE1': pack([60, 15, 4, 0, 0, 5])}}, ['--sample', '0'])):
            code, _, offline = self.run_main(self.table(zuege), self.months(), extra)
            self.assertIn('no rows to audit', str(code))
            self.assertFalse(any(statement.startswith('INSTALL') for statement in offline.statements))

    def test_missing_table_file_fails_loudly(self):
        with patch.object(sys, 'argv', ['check-delay-table.py', '--table', '/nonexistent/delays.json']), \
                patch.object(MODULE, 'require_guarded_run'):
            with self.assertRaises(FileNotFoundError):
                MODULE.main()

    def test_non_integer_sample_is_an_argument_error(self):
        errors = io.StringIO()
        with patch.object(sys, 'argv', ['check-delay-table.py', '--sample', 'many']), \
                patch.object(MODULE, 'require_guarded_run'), contextlib.redirect_stderr(errors):
            with self.assertRaises(SystemExit) as error:
                MODULE.main()
        self.assertEqual(error.exception.code, 2)
        self.assertIn('--sample', errors.getvalue())

    def test_unguarded_run_on_the_mac_is_refused_before_touching_anything(self):
        clean = {
            key: value for key, value in os.environ.items()
            if not key.startswith('BAHNSPARER_ML')
        }
        with patch.object(sys, 'platform', 'darwin'), patch.object(sys, 'argv', ['check-delay-table.py']), \
                patch.dict(os.environ, clean, clear=True):
            with self.assertRaisesRegex(SystemExit, 'fresh approval from Max'):
                MODULE.main()


if __name__ == '__main__':
    unittest.main()
