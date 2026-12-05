"""Small synthetic SQL tests; no real cache, model import or training."""

import ast
from contextlib import redirect_stdout
from datetime import datetime, timedelta
import io
from pathlib import Path
import unittest

import duckdb
import numpy as np


SOURCE = Path(__file__).with_name('fit-verbindungs-score.py')


def feature_builder(partitions):
    module = ast.parse(SOURCE.read_text())
    function = next(node for node in module.body
                    if isinstance(node, ast.FunctionDef) and node.name == 'build_feature_table')
    names = {'PUNCTUAL_UNDER_MINUTES', 'MIN_OBSERVATIONS', 'HUB_MIN_LONG_DISTANCE_STOPS'}
    constants = {target.id: ast.literal_eval(node.value)
                 for node in module.body if isinstance(node, ast.Assign)
                 for target in node.targets if isinstance(target, ast.Name) and target.id in names}
    namespace = {'duckdb': duckdb, 'feature_partition_count': lambda: partitions, **constants}
    exec(compile(ast.Module(body=[function], type_ignores=[]), str(SOURCE), 'exec'), namespace)
    return namespace['build_feature_table']


def segment_builder(partitions):
    module = ast.parse(SOURCE.read_text())
    function = next(node for node in module.body
                    if isinstance(node, ast.FunctionDef) and node.name == 'arrival_segment_rows')
    namespace = {
        'duckdb': duckdb, 'np': np, 'MAX_FIT_ROWS': 250_000,
        'PUNCTUAL_UNDER_MINUTES': 6, 'LONG_DISTANCE': ('ICE', 'IC', 'EC'),
        'feature_partition_count': lambda: partitions,
    }
    exec(compile(ast.Module(body=[function], type_ignores=[]), str(SOURCE), 'exec'), namespace)
    return namespace['arrival_segment_rows']


class SegmentPartitionsTest(unittest.TestCase):
    def setUp(self):
        self.connection = duckdb.connect()
        self.addCleanup(self.connection.close)
        self.connection.execute("SET memory_limit = '128MB'")
        self.connection.execute('SET threads = 1')
        self.connection.execute("""CREATE TABLE stops (
            ride VARCHAR, eva VARCHAR, seq INT, dp TIMESTAMP, ap TIMESTAMP,
            ar_delay INT, is_canceled BOOLEAN, train_type VARCHAR,
            train_number VARCHAR, month VARCHAR)""")
        self.connection.execute("""CREATE TABLE features (
            eva VARCHAR, lookup_key VARCHAR, ar_punct DOUBLE, ar_p90 DOUBLE,
            ar_median DOUBLE, canc DOUBLE)""")
        for station in range(5):
            self.connection.execute('INSERT INTO features VALUES (?, ?, 80, 14, 2, 3)',
                                    [str(station), 'ICE'])
        start = datetime(2026, 1, 20, 12)
        rows = []
        for ride in range(160):
            for station in range(6):
                event = start + timedelta(minutes=station * 20)
                rows.append((f'ride-{ride}', str(station), station,
                             event if station < 5 else None,
                             event if station else None,
                             None if ride % 11 == 0 else ride % 15,
                             ride % 9 == 0, 'ICE', str(ride),
                             '2026-02' if ride % 7 == 0 else '2026-01'))
        self.connection.executemany('INSERT INTO stops VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', rows)

    def sample(self, partitions, maximum):
        with redirect_stdout(io.StringIO()):
            rows = segment_builder(partitions)(self.connection, ['2026-01'], maximum)
        return {key: values.tolist() for key, values in rows.items()}

    def test_bounded_global_sample_is_identical_across_ride_partitions(self):
        # A tight cap forces each partition merge to retain the global top K.
        expected = self.sample(1, 13)
        self.assertEqual(len(expected['on_time']), 13)
        self.assertEqual(self.sample(32, 13), expected)
        self.assertTrue(all(month == '2026-01' for month in expected['month']))
        self.assertTrue(all(station != '5' for station in expected['relation_destination_eva']))

    def test_full_sample_including_cancelled_arrivals_and_empty_partitions(self):
        expected = self.sample(1, 1000)
        self.assertGreater(len(expected['on_time']), 13)
        self.assertIn(True, expected['arrival_cancelled'])
        self.assertIn(False, expected['arrival_cancelled'])
        self.assertEqual(self.sample(32, 1000), expected)
        self.assertEqual(len(expected['relation_train_key']), len(set(expected['relation_train_key'])))

    def test_empty_input_preserves_schema_and_cleans_its_temporary_table(self):
        self.connection.execute('DELETE FROM stops')
        expected = self.sample(1, 13)
        self.assertEqual(self.sample(32, 13), expected)
        self.assertTrue(all(not values for values in expected.values()))
        self.assertNotIn('direct_segment_sample', [row[0] for row in self.connection.execute('SHOW TABLES').fetchall()])


class FeaturePartitionsTest(unittest.TestCase):
    def setUp(self):
        self.connection = duckdb.connect()
        self.addCleanup(self.connection.close)
        self.connection.execute("SET memory_limit = '128MB'")
        self.connection.execute('SET threads = 1')
        self.connection.execute('''CREATE TABLE stops (
            eva VARCHAR, train_type VARCHAR, train_number VARCHAR,
            ar_delay INT, dp_delay INT, is_canceled BOOLEAN,
            ap TIMESTAMP, dp TIMESTAMP, month VARCHAR)''')

    def add_station(self, station):
        rows = []
        planned = datetime(2026, 1, 20, 12)
        for category, number in [('ICE', '100'), ('IC', '100'), ('EC', '7'), ('RE', '9')]:
            for index in range(64):
                rows.append((station, category, number,
                             None if index % 11 == 0 else index % 17 - 3,
                             None if index % 13 == 0 else index % 19 - 2,
                             index % 9 == 0,
                             None if index % 7 == 0 else planned,
                             None if index % 5 == 0 else planned,
                             '2026-01'))
        self.connection.executemany('INSERT INTO stops VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', rows)

    def snapshot(self, partitions):
        with redirect_stdout(io.StringIO()):
            feature_builder(partitions)(self.connection, ['2026-01'])
        return {table: self.connection.execute(f'SELECT * FROM {table} ORDER BY ALL').fetchall()
                for table in ('train_rows', 'base_rows', 'regional_rows', 'features', 'hubs')}

    def test_all_aggregates_match_with_cancellations_missing_events_and_null_station(self):
        for station in ('8000001', '8000002', '8000003', None):
            self.add_station(station)
        # A different month must not leak into the per-window features.
        self.connection.execute('''INSERT INTO stops VALUES
            ('8000001', 'ICE', '100', 999, 999, false, now(), now(), '2026-02')''')
        expected = self.snapshot(1)
        self.assertTrue(expected['train_rows'])
        self.assertTrue(expected['regional_rows'])
        self.assertTrue(any(row[0] is None for row in expected['features']))
        self.assertEqual(self.snapshot(32), expected)

    def test_empty_first_partition_still_creates_the_correct_output_schema(self):
        station = next(str(number) for number in range(8000001, 8000033)
                       if self.connection.execute('SELECT hash(?) % 32', [str(number)]).fetchone()[0] != 0)
        self.add_station(station)
        expected = self.snapshot(1)
        self.assertTrue(expected['features'])
        self.assertEqual(self.snapshot(32), expected)


if __name__ == '__main__':
    unittest.main()
