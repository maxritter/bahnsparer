import importlib.util
import hashlib
import io
import sys
import tempfile
import unittest
from datetime import datetime, timedelta
from pathlib import Path
from unittest.mock import patch

import duckdb

SCRIPT = Path(__file__).with_name("build-delay-table.py")
SPEC = importlib.util.spec_from_file_location("build_delay_table", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)

CHECK_SCRIPT = Path(__file__).with_name("check-delay-table.py")
CHECK_SPEC = importlib.util.spec_from_file_location("check_delay_table", CHECK_SCRIPT)
assert CHECK_SPEC and CHECK_SPEC.loader
CHECK_MODULE = importlib.util.module_from_spec(CHECK_SPEC)
sys.modules[CHECK_SPEC.name] = CHECK_MODULE
CHECK_SPEC.loader.exec_module(CHECK_MODULE)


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
        rows = []
        for eva in ('8000001', '8000002', '8000003', None):
            for category in ('ICE', 'RE'):
                for index in range(64):
                    rows.append(('Station', eva, category, '7',
                                 None if index % 13 == 0 else index % 19 - 3,
                                 None if index % 11 == 0 else index % 17,
                                 index % 9 == 0,
                                 datetime(2026, 9, 1) + timedelta(days=index % 30),
                                 index % 7 != 0, index % 5 != 0, 1, f'{eva}-{category}-{index}'))
        connection.executemany('INSERT INTO stops VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', rows)
        for aggregate in (MODULE.aggregate, MODULE.aggregate_recent):
            for key, where in [('train_type || train_number', "train_type = 'ICE'"),
                               ('train_type', "train_type = 'ICE'"),
                               ("'*'", "train_type = 'RE'")]:
                with self.subTest(aggregate=aggregate.__name__, key=key):
                    with patch.object(MODULE, 'feature_partition_count', return_value=1):
                        expected = aggregate(connection, key, where)
                    with patch.object(MODULE, 'feature_partition_count', return_value=32):
                        actual = aggregate(connection, key, where)
                    order = lambda row: (row[0] or '', row[1] or '')
                    self.assertTrue(expected)
                    self.assertEqual(sorted(actual, key=order), sorted(expected, key=order))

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

    def test_verifier_compares_against_the_non_negative_packed_delay(self) -> None:
        self.assertEqual(CHECK_MODULE.shipped_delay(-12), 0)
        self.assertEqual(CHECK_MODULE.shipped_delay(4.9), 4)


if __name__ == "__main__":
    unittest.main()
