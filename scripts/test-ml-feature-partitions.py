"""Small synthetic SQL tests; no real cache or training."""

from contextlib import redirect_stdout
from datetime import datetime, timedelta
import importlib.util
import io
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import duckdb


SOURCE = Path(__file__).with_name('fit-verbindungs-score.py')
SPEC = importlib.util.spec_from_file_location('fit_verbindungs_score_partitions', SOURCE)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f'cannot load {SOURCE}')
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)
# The query builders read the partition count and constants from this module.
FEATURES = importlib.import_module(MODULE.build_feature_table.__module__)


def partitioned(partitions, function, **constants):
    """Run `function` with a fixed station/ride partition count."""
    def run(*args):
        with patch.multiple(FEATURES, feature_partition_count=lambda: partitions, **constants):
            return function(*args)
    return run


def feature_builder(partitions):
    return partitioned(partitions, MODULE.build_feature_table)


def segment_builder(partitions):
    return partitioned(
        partitions, MODULE.arrival_segment_rows,
        PUNCTUAL_UNDER_MINUTES=6, LONG_DISTANCE=('ICE', 'IC', 'EC'),
    )


SEGMENT_START = datetime(2026, 1, 20, 12)
FEATURE_PLANNED = datetime(2026, 1, 20, 12)


def segment_stop(ride, station):
    """One stop of a six-stop ride: no arrival at the origin, no departure at the end."""
    event = SEGMENT_START + timedelta(minutes=station * 20)
    departure = event if station < 5 else None
    arrival = event if station else None
    delay = None if ride % 11 == 0 else ride % 15
    month = '2026-02' if ride % 7 == 0 else '2026-01'
    return (f'ride-{ride}', str(station), station, departure, arrival,
            delay, ride % 9 == 0, 'ICE', str(ride), month)


def feature_stop(station, category, number, index):
    """One synthetic observation with missing delays, events and cancellations."""
    arrival_delay = None if index % 11 == 0 else index % 17 - 3
    departure_delay = None if index % 13 == 0 else index % 19 - 2
    arrival = None if index % 7 == 0 else FEATURE_PLANNED
    departure = None if index % 5 == 0 else FEATURE_PLANNED
    return (station, category, number, arrival_delay, departure_delay,
            index % 9 == 0, arrival, departure, '2026-01')


SNAPSHOT_QUERIES = {
    'train_rows': 'SELECT * FROM train_rows ORDER BY ALL',
    'base_rows': 'SELECT * FROM base_rows ORDER BY ALL',
    'regional_rows': 'SELECT * FROM regional_rows ORDER BY ALL',
    'features': 'SELECT * FROM features ORDER BY ALL',
    'hubs': 'SELECT * FROM hubs ORDER BY ALL',
}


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
        rows = [segment_stop(ride, station) for ride in range(160) for station in range(6)]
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
        rows = [feature_stop(station, category, number, index)
                for category, number in [('ICE', '100'), ('IC', '100'), ('EC', '7'), ('RE', '9')]
                for index in range(64)]
        self.connection.executemany('INSERT INTO stops VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', rows)

    def snapshot(self, partitions):
        with redirect_stdout(io.StringIO()):
            feature_builder(partitions)(self.connection, ['2026-01'])
        return {table: self.connection.execute(query).fetchall()
                for table, query in SNAPSHOT_QUERIES.items()}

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
        station = next(
            str(number) for number in range(8000001, 8000033)
            if self.connection.execute('SELECT hash(?) % 32', [str(number)]).fetchone()[0] != 0
        )
        self.add_station(station)
        expected = self.snapshot(1)
        self.assertTrue(expected['features'])
        self.assertEqual(self.snapshot(32), expected)


if __name__ == '__main__':
    unittest.main()
