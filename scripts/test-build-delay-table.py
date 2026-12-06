import importlib.util
import hashlib
import io
import random
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import duckdb

SCRIPT = Path(__file__).with_name("build-delay-table.py")
SPEC = importlib.util.spec_from_file_location("build_delay_table", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)

CHECK_SCRIPT = Path(__file__).with_name("check-delay-table.py")
CHECK_SPEC = importlib.util.spec_from_file_location("check_delay_table", CHECK_SCRIPT)
if CHECK_SPEC is None or CHECK_SPEC.loader is None:
    raise ImportError(f"cannot load {CHECK_SCRIPT}")
CHECK_MODULE = importlib.util.module_from_spec(CHECK_SPEC)
sys.modules[CHECK_SPEC.name] = CHECK_MODULE
CHECK_SPEC.loader.exec_module(CHECK_MODULE)


def partition_fixture_row(eva, category, index):
    """One synthetic stop with periodic gaps, cancellations and missing delays."""
    return (
        'Station', eva, category, '7',
        None if index % 13 == 0 else index % 19 - 3,
        None if index % 11 == 0 else index % 17,
        index % 9 == 0,
        datetime(2026, 9, 1) + timedelta(days=index % 30),
        index % 7 != 0, index % 5 != 0, 1, f'{eva}-{category}-{index}',
    )


def row_order(row):
    return (row[0] or '', row[1] or '')


class WebsiteRailDataTest(unittest.TestCase):
    def test_packed_index_preserves_every_station_metric_and_ordered_train_association(self):
        original = {'metadata': {'bis': '2026-09'}, 'stations': [
            {'slug': 'a', 'punctuality': 71, 'trains': ['ice-10', 'ic-42', 'ice-10']},
            {'slug': 'b', 'punctuality': 55, 'trains': []},
        ]}
        packed = MODULE.pack_station_index(original)
        restored = {'metadata': packed['metadata'], 'stations': [
            {**station, 'trains': [packed['trainKeys'][index] for index in station['trains']]}
            for station in packed['stations']
        ]}
        self.assertEqual(restored, original)
        self.assertEqual(original['stations'][0]['trains'], ['ice-10', 'ic-42', 'ice-10'])
        with self.assertRaisesRegex(ValueError, 'already packed'):
            MODULE.pack_station_index(packed)

    def test_builds_all_stations_sharded_details_and_long_distance_routes(self) -> None:
        connection = duckdb.connect()
        MODULE.create_stops_table(connection)
        start = datetime(2026, 7, 1, 8)

        for ride in range(60):
            departure = start + timedelta(days=ride)
            ride_id = f"ice-599-{ride}"
            destination_eva = "008000261" if ride < 30 else "008098262"
            connection.execute(
                """INSERT INTO stops VALUES
                    ('Berlin Hbf', '008011160', 'ICE', '599', 0, 0,
                        false, ?, false, true, 1, ?),
                    ('München Hbf', ?, 'ICE', '599', 5, 5,
                        false, ?, true, false, 2, ?),
                    ('Kleinbardorf', '008000999', 'RE', '7', 2, 1,
                        false, ?, true, true, 1, ?)""",
                [
                    departure,
                    ride_id,
                    destination_eva,
                    departure + timedelta(hours=4),
                    ride_id,
                    departure + timedelta(hours=1),
                    f"re-7-{ride}",
                ],
            )

        revision = "a" * 40
        result, station_data, station_details, stop_data = MODULE.build_site_data(
            connection, ["2026-07"], revision
        )

        self.assertEqual(result["trains"][0]["name"], "ICE 599")
        self.assertEqual(result["trains"][0]["route"], "Berlin Hbf \u2013 München Hbf")
        matching_stations = [
            station for station in station_data["stations"] if station["name"] == "München Hbf"
        ]
        self.assertEqual(len(matching_stations), 1)
        self.assertEqual(matching_stations[0]["observations"], 60)
        regional = next(
            station for station in station_data["stations"] if station["name"] == "Kleinbardorf"
        )
        self.assertEqual(regional["serviceCount"], 1)
        shard = MODULE.station_detail_shard(regional["slug"])
        self.assertIn(regional["slug"], station_details[shard])
        self.assertEqual(station_details[shard][regional["slug"]]["zuege"][0][0], "RE 7")
        self.assertTrue(station_details[shard][regional["slug"]]["tage"])
        matching_routes = [
            route
            for route in result["routes"]
            if route["name"] == "Berlin Hbf \u2013 München Hbf"
        ]
        self.assertEqual(len(matching_routes), 1)
        self.assertEqual(matching_routes[0]["slug"], "berlin-hbf-muenchen-hbf")
        self.assertEqual(matching_routes[0]["observations"], 60)
        self.assertEqual(matching_routes[0]["cancellationObservations"], 60)
        self.assertEqual(result["reports"][0]["slug"], "2026-07")
        self.assertTrue(result["network"]["daily"])
        self.assertEqual(result["metadata"]["license"], "CC BY 4.0")
        self.assertEqual(result["metadata"]["sourceRevision"], revision)
        self.assertEqual(
            result["metadata"]["sourceSchemaVersion"], MODULE.SOURCE_SCHEMA_VERSION
        )
        self.assertEqual(
            stop_data["stations"],
            [station["slug"] for station in station_data["stations"]],
        )
        with patch.object(MODULE, 'feature_partition_count', return_value=1):
            unpartitioned = MODULE.build_site_data(connection, ['2026-07'], revision)
        self.assertEqual((result, station_data, station_details, stop_data), unpartitioned)

    def test_partitioned_app_layers_preserve_exact_full_and_recent_statistics(self) -> None:
        connection = duckdb.connect()
        self.addCleanup(connection.close)
        connection.execute("SET memory_limit = '128MB'")
        connection.execute('SET threads = 1')
        MODULE.create_stops_table(connection)
        rows = [
            partition_fixture_row(eva, category, index)
            for eva in ('8000001', '8000002', '8000003', None)
            for category in ('ICE', 'RE')
            for index in range(64)
        ]
        connection.executemany('INSERT INTO stops VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', rows)
        groupings = [
            ('train_type || train_number', "train_type = 'ICE'"),
            ('train_type', "train_type = 'ICE'"),
            ("'*'", "train_type = 'RE'"),
        ]
        for aggregate in (MODULE.aggregate, MODULE.aggregate_recent):
            for key, where in groupings:
                with self.subTest(aggregate=aggregate.__name__, key=key):
                    with patch.object(MODULE, 'feature_partition_count', return_value=1):
                        expected = aggregate(connection, key, where)
                    with patch.object(MODULE, 'feature_partition_count', return_value=32):
                        actual = aggregate(connection, key, where)
                    self.assertTrue(expected)
                    self.assertEqual(sorted(actual, key=row_order), sorted(expected, key=row_order))

    def test_partitioned_stop_data_matches_a_single_pass(self) -> None:
        connection = duckdb.connect()
        self.addCleanup(connection.close)
        MODULE.create_stops_table(connection)
        evas = ['8000001', '8000002', '8000003', '8000004']
        rows = []
        for number in [str(value) for value in range(500, 540)] + [None]:
            for ride in range(35):
                # Every fifth ride is diverted, so the modal pattern must win.
                path = evas[::-1] if ride % 5 == 0 else evas
                for position, eva in enumerate(path, start=1):
                    rows.append((
                        'Station', eva, 'ICE', number, (ride + position) % 9, 0,
                        False, datetime(2026, 9, 1) + timedelta(days=ride, hours=position),
                        position > 1, True, position, f'{number}-{ride}',
                    ))
        connection.executemany('INSERT INTO stops VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', rows)
        stations = [{'slug': f's{eva}'} for eva in evas]
        station_by_eva = dict(zip(evas, stations))
        train_by_key = {('ICE', str(value)): {'slug': f'ice-{value}'} for value in range(500, 540)}
        with patch.object(MODULE, 'feature_partition_count', return_value=1):
            expected = MODULE.build_stop_data(connection, {}, stations, station_by_eva, train_by_key)
        with patch.object(MODULE, 'feature_partition_count', return_value=32):
            actual = MODULE.build_stop_data(connection, {}, stations, station_by_eva, train_by_key)
        self.assertEqual(len(expected['halte']), 40)
        self.assertEqual(expected['halte']['ice-510'], [0, 1, 2, 3])
        self.assertTrue(expected['ankuenfte'])
        self.assertEqual(actual, expected)
        self.assertEqual(list(actual['halte']), list(expected['halte']))

    def test_station_detail_shards_are_stable_and_bounded(self) -> None:
        first = MODULE.station_detail_shard("wuerzburg-hbf")
        self.assertEqual(first, MODULE.station_detail_shard("wuerzburg-hbf"))
        self.assertRegex(first, r"^\d{2}$")
        self.assertLess(int(first), MODULE.STATION_DETAIL_SHARDS)

    def test_rejects_a_single_spillover_arrival_as_the_latest_complete_day(self) -> None:
        connection = duckdb.connect()
        MODULE.create_stops_table(connection)
        complete = datetime(2026, 8, 31, 12)
        spillover = datetime(2026, 9, 1, 0, 15)
        for index in range(20):
            connection.execute(
                "INSERT INTO stops VALUES (?, ?, 'ICE', '1', 2, 2, false, ?, true, true, 1, ?)",
                ["Berlin Hbf", "008011160", complete, f"complete-{index}"],
            )
        connection.execute(
            "INSERT INTO stops VALUES (?, ?, 'ICE', '1', 2, 2, false, ?, true, true, 1, ?)",
            ["Berlin Hbf", "008011160", spillover, "spillover"],
        )

        self.assertEqual(
            MODULE.latest_complete_date(connection, "train_type = 'ICE'"),
            complete.date(),
        )
        self.assertEqual(MODULE.recent_window_end(connection), spillover.date())
        recent = MODULE.aggregate_recent(connection, 'train_type || train_number', 'TRUE')
        self.assertEqual(len(recent), 1)
        self.assertEqual(recent[0][-1], 20)
        # Removing the partial tail must not move the advertised end back a day.
        connection.execute("DELETE FROM stops WHERE train_run_id = 'spillover'")
        self.assertEqual(MODULE.recent_window_end(connection), spillover.date())
        self.assertEqual(MODULE.aggregate_recent(connection, 'train_type || train_number', 'TRUE'), recent)


class SourceProvenanceTest(unittest.TestCase):
    def test_explicit_local_sources_are_verified_against_the_pinned_revision(self) -> None:
        revision = 'c' * 40
        payload = b'small source fixture'
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'data-2026-09.parquet'
            path.write_bytes(payload)
            entries = {revision: {'2026-09': {
                'size': len(payload), 'lfs': {'oid': hashlib.sha256(payload).hexdigest()},
            }}}
            with patch.dict(MODULE.os.environ, {'DELAY_TABLE_SOURCE_ROOT': temporary}), \
                    patch.object(MODULE, 'MONTH_SOURCES', entries), \
                    patch.object(MODULE, 'VERIFIED_LOCAL_SOURCES', set()):
                self.assertEqual(MODULE.source_file(revision, '2026-09'), str(path.resolve()))
                path.write_bytes(b'changed source fixture')
                with self.assertRaisesRegex(ValueError, 'differs from pinned source bytes'):
                    MODULE.source_file(revision, '2026-09')
                with self.assertRaisesRegex(ValueError, 'no LFS SHA-256'):
                    MODULE.source_file(revision, '2026-08')

    @patch.object(MODULE.urllib.request, "urlopen")
    def test_resolves_main_to_one_commit_sha(self, urlopen) -> None:
        revision = "0123456789abcdef0123456789abcdef01234567"
        urlopen.return_value = io.StringIO(f'{{"sha":"{revision}"}}')

        self.assertEqual(MODULE.resolve_source_revision(), revision)
        urlopen.assert_called_once_with(MODULE.DATASET_API, timeout=60)

    def test_source_file_is_pinned_to_revision(self) -> None:
        revision = "a" * 40

        self.assertIn(
            f"/resolve/{revision}/monthly_processed_data/data-2026-07.parquet",
            MODULE.source_file(revision, "2026-07"),
        )
        self.assertNotIn("/resolve/main/", MODULE.source_file(revision, "2026-07"))

    @patch.object(MODULE.urllib.request, "urlopen")
    def test_month_listing_uses_the_same_immutable_revision(self, urlopen) -> None:
        revision = "b" * 40
        urlopen.return_value = io.StringIO(
            '[{"path":"monthly_processed_data/data-2026-07.parquet"}]'
        )

        self.assertEqual(MODULE.available_months(revision), ["2026-07"])
        urlopen.assert_called_once_with(
            MODULE.TREE.format(revision=revision), timeout=60
        )

    def test_source_contract_names_missing_columns(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "departure_is_canceled"):
            MODULE.validate_source_columns(MODULE.SOURCE_COLUMNS - {"departure_is_canceled"})

    def test_verifier_uses_recorded_revision_and_split_cancellation_schema(self) -> None:
        revision = "b" * 40

        self.assertIn(f"/resolve/{revision}/", CHECK_MODULE.source_file(revision, "2026-07"))
        self.assertEqual(CHECK_MODULE.SOURCE_SCHEMA_VERSION, MODULE.SOURCE_SCHEMA_VERSION)
        self.assertIn("arrival_is_canceled", CHECK_MODULE.SOURCE_COLUMNS)
        self.assertIn("departure_is_canceled", CHECK_MODULE.SOURCE_COLUMNS)

    def test_network_metric_accepts_plain_and_rendered_predicates(self) -> None:
        connection = duckdb.connect()
        connection.execute(
            "CREATE TABLE stops AS SELECT * FROM (VALUES"
            " ('ICE', 2, true, false), ('ICE', 10, true, false), ('RE', 1, true, false)"
            ") stops(train_type, ar_delay, has_arrival, is_canceled)"
        )
        plain = MODULE.network_metric(connection, "train_type = 'ICE'")
        rendered = MODULE.network_metric(connection, MODULE.LONG_DISTANCE_SQL)
        connection.close()
        self.assertEqual(plain, rendered)
        self.assertEqual(plain["observations"], 2)
        self.assertEqual(plain["punctuality"], 50)
        self.assertEqual(plain["medianDelay"], 6)

    def test_verification_sample_is_reproducible_for_a_seed(self) -> None:
        zuege = {
            f"80{station:05d}": {f"ICE{train}": "1.2.3" for train in range(20)}
            for station in range(10)
        }
        first = CHECK_MODULE.sample_rows(zuege, 15, random.Random(20260813))
        # The rows the released (v1.28.5) audit drew for this seed: Random(seed).sample
        # over the table's key order, identical under Python 3.13 and 3.15.
        self.assertEqual(first, [
            ("8000002", "ICE7"), ("8000003", "ICE11"), ("8000006", "ICE16"),
            ("8000008", "ICE16"), ("8000005", "ICE15"), ("8000000", "ICE13"),
            ("8000001", "ICE14"), ("8000002", "ICE11"), ("8000001", "ICE7"),
            ("8000008", "ICE7"), ("8000007", "ICE11"), ("8000005", "ICE10"),
            ("8000006", "ICE19"), ("8000008", "ICE1"), ("8000003", "ICE19"),
        ])
        self.assertEqual(len(set(first)), 15)
        self.assertEqual(CHECK_MODULE.sample_rows(zuege, 15, random.Random(20260813)), first)
        self.assertNotEqual(CHECK_MODULE.sample_rows(zuege, 15, random.Random(7)), first)
        self.assertEqual(len(CHECK_MODULE.sample_rows(zuege, 500, random.Random(1))), 200)

    def test_verifier_compares_against_the_non_negative_packed_delay(self) -> None:
        self.assertEqual(CHECK_MODULE.shipped_delay(-12), 0)
        self.assertEqual(CHECK_MODULE.shipped_delay(4.9), 4)


if __name__ == "__main__":
    unittest.main()
