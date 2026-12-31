import contextlib
import hashlib
import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import duckdb

SCRIPT = Path(__file__).with_name("import-bahnvorhersage.py")
SPEC = importlib.util.spec_from_file_location("import_bahnvorhersage", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class ImportSupport(unittest.TestCase):
    def write_day(self, directory: Path, day: str, rows: list[tuple]) -> None:
        connection = duckdb.connect()
        connection.execute(
            """CREATE TABLE events(
                trip_id BIGINT, stop_sequence USMALLINT,
                time_schedule TIMESTAMPTZ, update_timestamp TIMESTAMPTZ,
                time_real TIMESTAMPTZ, is_cancelled BOOLEAN,
                is_final BOOLEAN, is_arrival BOOLEAN, stop_id BIGINT,
                category VARCHAR, number VARCHAR, is_regional BOOLEAN,
                delay INTEGER)"""
        )
        connection.executemany("INSERT INTO events VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
        connection.execute("COPY events TO ? (FORMAT PARQUET)", [str(directory / f"{day}.parquet")])
        connection.close()

    def create_huggingface_cache(self, path: Path) -> None:
        connection = duckdb.connect(str(path))
        connection.execute(
            """CREATE TABLE stops(
                eva VARCHAR, train_type VARCHAR, train_number VARCHAR,
                ar_delay INT, dp_delay INT, is_canceled BOOLEAN,
                ride VARCHAR, seq INT, ap TIMESTAMP, dp TIMESTAMP,
                ac TIMESTAMP, dc TIMESTAMP, month VARCHAR)"""
        )
        connection.execute("CREATE TABLE cache_meta(schema_version INTEGER)")
        connection.execute("INSERT INTO cache_meta VALUES (3)")
        connection.execute(
            """CREATE TABLE cache_sources(
                month VARCHAR, revision VARCHAR, sha256 VARCHAR, size BIGINT,
                download_sha256 VARCHAR, row_count BIGINT, row_hash VARCHAR)"""
        )
        connection.execute(
            """INSERT INTO stops VALUES
                ('8000105','ICE','1',2,1,false,'hf',1,
                TIMESTAMP '2026-01-01 10:00:00', TIMESTAMP '2026-01-01 10:01:00',
                TIMESTAMP '2026-01-01 10:02:00', TIMESTAMP '2026-01-01 10:02:00','2026-01')"""
        )
        connection.execute("INSERT INTO cache_sources VALUES ('2026-01','r','h',1,'h',1,'1')")
        connection.close()


class BahnVorhersageImportTest(ImportSupport):
    def test_imports_observed_times_and_cancellations_but_not_early_forecasts(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            schedule = datetime(2025, 1, 1, 12, 0, tzinfo=timezone.utc)
            self.write_day(
                source,
                "2025-01-01",
                [
                    (1, 1, schedule, datetime(2025, 1, 1, 12, 1, tzinfo=timezone.utc), datetime(2025, 1, 1, 12, 5, tzinfo=timezone.utc), False, True, True, 8000105, "ICE", "1", False, 300),
                    (1, 1, schedule, datetime(2025, 1, 1, 12, 2, tzinfo=timezone.utc), datetime(2025, 1, 1, 12, 4, tzinfo=timezone.utc), False, True, False, 8000105, "ICE", "1", False, 240),
                    (2, 1, schedule, datetime(2025, 1, 1, 11, 0, tzinfo=timezone.utc), datetime(2025, 1, 1, 12, 8, tzinfo=timezone.utc), False, True, True, 8000105, "ICE", "2", False, 480),
                    (3, 1, schedule, datetime(2025, 1, 1, 10, 0, tzinfo=timezone.utc), schedule, True, True, True, 8000105, "ICE", "3", False, 0),
                ],
            )
            hf = root / "hf.duckdb"
            self.create_huggingface_cache(hf)
            output = root / "combined.duckdb"
            manifest = MODULE.build_cache(
                root / "source", hf, output, root / "manifest.json", [2025]
            )

            connection = duckdb.connect(str(output), read_only=True)
            rows = connection.execute(
                "SELECT train_number, ar_delay, is_canceled FROM stops WHERE month='2025-01' ORDER BY train_number"
            ).fetchall()
            connection.close()

            self.assertEqual(rows, [("1", 5, False), ("3", 0, True)])
            self.assertEqual(manifest["years"][0]["files"], 1)
            self.assertIn("2025-01-02", manifest["years"][0]["missingDays"])
            self.assertIn("2026-01", manifest["months"])

            arguments = (root / "source", hf, output, root / "manifest.json", [2025])
            with self.assertRaisesRegex(ValueError, "pass --force"):
                MODULE.build_cache(*arguments)
            rebuilt = MODULE.build_cache(*arguments, force=True, huggingface_source_root=None)
            self.assertEqual(rebuilt["rows"], manifest["rows"])
            with self.assertRaises(TypeError):
                MODULE.build_cache(*arguments, overwrite=True)
            # force= must be named: a sixth positional argument is refused,
            # not read as force=True, so the existing cache stays untouched.
            with self.assertRaises(TypeError):
                MODULE.build_cache(*arguments, True)
            with self.assertRaises(TypeError):
                MODULE.build_cache(*arguments, True, None)
            with self.assertRaises(TypeError):
                MODULE.build_cache(
                    source_root=root / "source",
                    huggingface_cache=hf,
                    output=output,
                    manifest_path=root / "manifest.json",
                    years=[2025],
                )
            with self.assertRaises(TypeError):
                MODULE.build_cache(*arguments[:4], years=[2025], force=True)
            self.assertTrue(output.exists())


def utc(year, month, day, hour=12, minute=0):
    return datetime(year, month, day, hour, minute, tzinfo=timezone.utc)


def event(
    trip, number, schedule, *, arrival=True, final=True, cancelled=False, delay=300,
    update=None, category="ICE", seq=1,
):
    """One forecast-state row of the parsed Bahn-Vorhersage schema."""
    update = update or schedule + timedelta(minutes=1)
    real = schedule if cancelled else schedule + timedelta(seconds=delay)
    return (
        trip, seq, schedule, update, real, cancelled, final, arrival, 8000105,
        category, number, False, delay,
    )


def clean_arrivals(first_trip, count, schedule):
    return [event(first_trip + i, str(first_trip + i), schedule) for i in range(count)]


class ImportHelpersTest(ImportSupport):
    def test_expected_days_covers_the_whole_calendar_year(self) -> None:
        plain = MODULE.expected_days(2025)
        self.assertEqual((plain[0], plain[-1], len(plain)), ("2025-01-01", "2025-12-31", 365))
        leap = MODULE.expected_days(2024)
        self.assertEqual(len(leap), 366)
        self.assertIn("2024-02-29", leap)

    def test_sha256_file_hashes_the_bytes_in_chunks(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / "big.bin"
            payload = os.urandom(2 * 1024 * 1024 + 17)
            path.write_bytes(payload)
            self.assertEqual(MODULE.sha256_file(path), hashlib.sha256(payload).hexdigest())

    def test_discover_files_keeps_only_dated_parquets_in_date_order(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "2025").mkdir()
            for name in (
                "2025-01-02.parquet",
                "2025-01-01.parquet",
                "notes.parquet",
                "2025-1-1.parquet",
                "2025-01-03.csv",
                "2024-12-31.parquet",
            ):
                (root / "2025" / name).write_bytes(b"")
            (root / "2024").mkdir()
            (root / "2024" / "2024-12-31.parquet").write_bytes(b"")
            found = MODULE.discover_files(root, [2025, 2024])
            self.assertEqual(
                [path.name for path in found[2025]], ["2025-01-01.parquet", "2025-01-02.parquet"]
            )
            self.assertEqual([path.name for path in found[2024]], ["2024-12-31.parquet"])

    def test_discover_files_refuses_missing_or_empty_years(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "2025").mkdir()
            with self.assertRaisesRegex(ValueError, "no daily Parquets found"):
                MODULE.discover_files(root, [2025])
            with self.assertRaisesRegex(ValueError, "no daily Parquets found"):
                MODULE.discover_files(root, [2030])

    def test_discover_files_rejects_an_impossible_calendar_date(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "2025").mkdir()
            (root / "2025" / "2025-13-45.parquet").write_bytes(b"")
            with self.assertRaises(ValueError):
                MODULE.discover_files(root, [2025])

    def test_validate_schema_names_every_missing_column(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            self.write_day(directory, "2025-01-01", clean_arrivals(1, 1, utc(2025, 1, 1)))
            connection = duckdb.connect()
            MODULE.validate_schema(connection, directory / "2025-01-01.parquet")

            broken = directory / "2025-01-02.parquet"
            connection.execute("COPY (SELECT 1 AS trip_id, 2 AS delay) TO ? (FORMAT PARQUET)", [str(broken)])
            with self.assertRaises(ValueError) as caught:
                MODULE.validate_schema(connection, broken)
            message = str(caught.exception)
            self.assertIn("2025-01-02.parquet is missing columns", message)
            self.assertIn("is_final", message)
            self.assertIn("update_timestamp", message)
            self.assertNotIn("'delay'", message)
            connection.close()

    def test_create_schema_pins_the_cache_contract(self) -> None:
        connection = duckdb.connect()
        MODULE.create_schema(connection)
        tables = {row[0] for row in connection.execute("SHOW TABLES").fetchall()}
        self.assertEqual(
            tables, {"stops", "cache_meta", "cache_sources", "source_days", "missing_source_days"}
        )
        self.assertEqual(
            connection.execute("SELECT schema_version, source_profile FROM cache_meta").fetchall(),
            [(4, "bahn-vorhersage-plus-huggingface")],
        )

    def test_insert_quality_stores_days_and_only_creates_missing_rows_when_needed(self) -> None:
        connection = duckdb.connect()
        MODULE.create_schema(connection)
        quality = [
            MODULE.DailyQuality("2025-01-01", 9, 8, 7, 10.0, True),
            MODULE.DailyQuality("2025-01-02", 3, 2, 1, 10.0, False),
        ]
        MODULE.insert_quality(connection, quality[:1], [])
        self.assertEqual(connection.execute("SELECT count(*) FROM missing_source_days").fetchone()[0], 0)
        MODULE.insert_quality(connection, quality[1:], ["2025-01-03", "2025-01-04"])
        self.assertEqual(
            connection.execute(
                "SELECT service_date::VARCHAR, rows, final_rows, clean_arrivals, "
                "expected_clean_arrivals, complete FROM source_days ORDER BY 1"
            ).fetchall(),
            [
                ("2025-01-01", 9, 8, 7, 10.0, True),
                ("2025-01-02", 3, 2, 1, 10.0, False),
            ],
        )
        self.assertEqual(
            [row[0] for row in connection.execute(
                "SELECT service_date::VARCHAR FROM missing_source_days ORDER BY 1").fetchall()],
            ["2025-01-03", "2025-01-04"],
        )

    def test_transformed_identity_ignores_row_order_but_notices_any_change(self) -> None:
        def identity(rows, month="2025-01"):
            connection = duckdb.connect()
            MODULE.create_schema(connection)
            for row in rows:
                connection.execute(
                    "INSERT INTO stops VALUES (?, 'ICE', ?, ?, NULL, false, ?, 1, NULL, NULL, NULL, NULL, ?)",
                    row,
                )
            return MODULE.transformed_identity(connection, month)

        first = ("8000105", "1", 5, "ride-1", "2025-01")
        second = ("8000105", "2", 7, "ride-2", "2025-01")
        elsewhere = ("8000105", "3", 1, "ride-3", "2025-02")
        count, digest = identity([first, second])
        self.assertEqual(count, 2)
        self.assertEqual(identity([second, first]), (2, digest))
        self.assertEqual(identity([first, second, elsewhere]), (2, digest))
        self.assertNotEqual(identity([first, ("8000105", "2", 8, "ride-2", "2025-01")])[1], digest)
        self.assertEqual(identity([], "2025-01"), (0, "0"))


class DailyQualityTest(ImportSupport):
    def weekday_counts(self, counts: list[int]) -> list:
        """Three consecutive Wednesdays holding `counts` clean arrivals each."""
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            days = ["2025-01-01", "2025-01-08", "2025-01-15"]
            for index, (day, count) in enumerate(zip(days, counts, strict=True)):
                year, month, number = (int(part) for part in day.split("-"))
                self.write_day(
                    directory, day, clean_arrivals(index * 100 + 1, count, utc(year, month, number))
                )
            connection = duckdb.connect()
            result = MODULE.daily_quality(connection, [directory / f"{day}.parquet" for day in days])
            connection.close()
            return result

    def test_a_day_is_complete_from_seventy_percent_of_the_weekday_median(self) -> None:
        exact = self.weekday_counts([10, 10, 7])
        self.assertEqual([item.expected_clean_arrivals for item in exact], [10.0, 10.0, 10.0])
        self.assertEqual([item.complete for item in exact], [True, True, True])
        short = self.weekday_counts([10, 10, 6])
        self.assertEqual([item.complete for item in short], [True, True, False])

    def test_only_final_uncancelled_arrivals_with_sane_delays_count_as_clean(self) -> None:
        schedule = utc(2025, 1, 1)
        rows = [
            event(1, "1", schedule),
            event(2, "2", schedule, cancelled=True, delay=0),
            event(3, "3", schedule, update=schedule - timedelta(minutes=30)),
            event(4, "4", schedule, delay=13 * 3600),
            event(5, "5", schedule, delay=-31 * 60),
            event(6, "6", schedule, arrival=False),
            event(7, "7", schedule, final=False),
            event(8, "8", schedule, delay=-30 * 60),
            event(9, "9", schedule, delay=12 * 3600),
        ]
        with tempfile.TemporaryDirectory() as temporary:
            directory = Path(temporary)
            self.write_day(directory, "2025-01-01", rows)
            connection = duckdb.connect()
            (item,) = MODULE.daily_quality(connection, [directory / "2025-01-01.parquet"])
            connection.close()
        self.assertEqual(item.service_date, "2025-01-01")
        self.assertEqual(item.rows, 9)
        self.assertEqual(item.final_rows, 8)
        # Rows 1, 8 and 9 sit inside the delay bounds and are not cancelled.
        self.assertEqual(item.clean_arrivals, 3)
        self.assertTrue(item.complete)

    def test_days_are_reported_in_calendar_order(self) -> None:
        result = self.weekday_counts([3, 3, 3])
        self.assertEqual(
            [item.service_date for item in result], ["2025-01-01", "2025-01-08", "2025-01-15"]
        )


class HuggingFaceHoldoutTest(ImportSupport):
    def write_local_month(self, directory: Path, name: str, rows: list[tuple]) -> Path:
        path = directory / name
        connection = duckdb.connect()
        connection.execute(
            """CREATE TABLE months(
                eva VARCHAR, train_type VARCHAR, train_number VARCHAR,
                arrival_planned_time TIMESTAMP, arrival_change_time TIMESTAMP,
                departure_planned_time TIMESTAMP, departure_change_time TIMESTAMP,
                arrival_is_canceled BOOLEAN, departure_is_canceled BOOLEAN,
                id VARCHAR, train_line_station_num INT)"""
        )
        connection.executemany("INSERT INTO months VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", rows)
        connection.execute("COPY months TO ? (FORMAT PARQUET)", [str(path)])
        connection.close()
        return path

    def test_cache_copy_keeps_only_2026_onwards(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            hf = Path(temporary) / "hf.duckdb"
            self.create_huggingface_cache(hf)
            seeded = duckdb.connect(str(hf))
            seeded.execute(
                "INSERT INTO stops SELECT eva, train_type, '99', ar_delay, dp_delay, is_canceled,"
                " 'old', seq, ap, dp, ac, dc, '2025-12' FROM stops"
            )
            seeded.execute("INSERT INTO cache_sources VALUES ('2025-12','r','h',1,'h',1,'1')")
            seeded.close()

            connection = duckdb.connect()
            MODULE.create_schema(connection)
            MODULE.copy_huggingface_holdout(connection, hf)
            self.assertEqual(
                connection.execute("SELECT DISTINCT month FROM stops").fetchall(), [("2026-01",)]
            )
            self.assertEqual(
                connection.execute("SELECT month FROM cache_sources").fetchall(), [("2026-01",)]
            )
            # The source cache is detached again, so the connection can attach it anew.
            MODULE.copy_huggingface_holdout(connection, hf)
            self.assertEqual(connection.execute("SELECT count(*) FROM stops").fetchone()[0], 2)

    def test_local_parquets_become_stops_with_minute_delays_and_a_pinned_identity(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            ts = datetime
            path = self.write_local_month(
                root,
                "data-2026-01.parquet",
                [
                    (
                        "8000105", "ICE", "7", ts(2026, 1, 5, 10, 0), ts(2026, 1, 5, 10, 4),
                        ts(2026, 1, 5, 10, 2), ts(2026, 1, 5, 10, 9), False, False,
                        "123-456-2601051000-3", 4,
                    ),
                    (
                        "8000105", "IC", "8", ts(2026, 1, 5, 11, 0), None,
                        ts(2026, 1, 5, 11, 2), None, True, False, "777-1", 5,
                    ),
                ],
            )
            self.write_local_month(root, "data-2025-12.parquet", [
                ("1", "ICE", "9", None, None, None, None, False, False, "x-1", 1),
            ])
            connection = duckdb.connect()
            MODULE.create_schema(connection)
            absent_cache = root / "no-such-cache.duckdb"
            MODULE.copy_huggingface_holdout(connection, absent_cache, root)

            rows = connection.execute(
                "SELECT train_number, ar_delay, dp_delay, is_canceled, ride, seq, month "
                "FROM stops ORDER BY train_number"
            ).fetchall()
            self.assertEqual(rows, [
                ("7", 4, 7, False, "123-456-2601051000", 4, "2026-01"),
                ("8", None, None, True, "777", 5, "2026-01"),
            ])
            (source,) = connection.execute("SELECT * FROM cache_sources").fetchall()
            digest = hashlib.sha256(path.read_bytes()).hexdigest()
            _, row_hash = MODULE.transformed_identity(connection, "2026-01")
            self.assertEqual(
                source,
                (
                    "2026-01",
                    "local-piebro/deutsche-bahn-data",
                    digest,
                    path.stat().st_size,
                    digest,
                    2,
                    row_hash,
                ),
            )

    def test_missing_cache_without_a_local_source_root_is_refused(self) -> None:
        connection = duckdb.connect()
        MODULE.create_schema(connection)
        with tempfile.TemporaryDirectory() as temporary:
            with self.assertRaisesRegex(ValueError, "Hugging Face cache does not exist"):
                MODULE.copy_huggingface_holdout(connection, Path(temporary) / "absent.duckdb")

    def test_local_source_root_without_2026_months_is_refused(self) -> None:
        connection = duckdb.connect()
        MODULE.create_schema(connection)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            self.write_local_month(root, "data-2025-12.parquet", [
                ("1", "ICE", "9", None, None, None, None, False, False, "x-1", 1),
            ])
            with self.assertRaisesRegex(ValueError, "no local Hugging Face 2026 Parquets"):
                MODULE.copy_huggingface_holdout(connection, root / "absent.duckdb", root)


class BuildCacheTest(ImportSupport):
    SCHEDULE = utc(2025, 1, 1)

    def build(self, root: Path, **options):
        hf = root / "hf.duckdb"
        if not hf.exists():
            self.create_huggingface_cache(hf)
        return MODULE.build_cache(
            root / "source", hf, root / "combined.duckdb", root / "out" / "manifest.json",
            [2025], **options,
        )

    def stops(self, root: Path, month: str) -> list[tuple]:
        connection = duckdb.connect(str(root / "combined.duckdb"), read_only=True)
        try:
            return connection.execute(
                "SELECT train_number, ar_delay, dp_delay, is_canceled, ap, dp, ac, dc FROM stops "
                "WHERE month = ? ORDER BY train_number", [month],
            ).fetchall()
        finally:
            connection.close()

    def test_labels_use_the_latest_forecast_and_berlin_wall_clock_times(self) -> None:
        winter = utc(2025, 1, 1)
        summer = utc(2025, 7, 1)
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            self.write_day(source, "2025-01-01", [
                # The later update wins: 600 s late, not the earlier 60 s forecast.
                event(1, "A", winter, delay=60, update=winter + timedelta(minutes=1)),
                event(1, "A", winter, delay=600, update=winter + timedelta(minutes=9)),
                # Arrival and departure of one stop merge into one row.
                event(2, "B", winter, delay=300),
                event(2, "B", winter + timedelta(minutes=10), arrival=False, delay=120),
                # Departure-only stop: no arrival label, valid departure label.
                event(3, "C", winter, arrival=False, delay=180),
                # Cancelled arrival keeps its planned time and gets delay 0.
                event(4, "D", winter, cancelled=True, delay=0),
                # Dropped: implausible delay, missing category, never final.
                event(5, "E", winter, delay=13 * 3600),
                event(6, "F", winter, category=None),
                event(7, "G", winter, final=False),
                # Same trip, different stop_sequence: its own stop row.
                event(1, "A2", winter, delay=120, seq=2),
            ])
            self.write_day(source, "2025-07-01", [event(8, "S", summer, delay=240)])

            manifest = self.build(root)

            def berlin(*parts):
                return datetime(*parts)

            self.assertEqual(self.stops(root, "2025-01"), [
                ("A", 10, None, False, berlin(2025, 1, 1, 13, 0), None, berlin(2025, 1, 1, 13, 10), None),
                ("A2", 2, None, False, berlin(2025, 1, 1, 13, 0), None, berlin(2025, 1, 1, 13, 2), None),
                (
                    "B", 5, 2, False, berlin(2025, 1, 1, 13, 0), berlin(2025, 1, 1, 13, 10),
                    berlin(2025, 1, 1, 13, 5), berlin(2025, 1, 1, 13, 12),
                ),
                ("C", None, 3, False, None, berlin(2025, 1, 1, 13, 0), None, berlin(2025, 1, 1, 13, 3)),
                ("D", 0, None, True, berlin(2025, 1, 1, 13, 0), None, berlin(2025, 1, 1, 13, 0), None),
            ])
            # Summer time moves the wall clock by two hours, not one.
            self.assertEqual(self.stops(root, "2025-07"), [
                ("S", 4, None, False, berlin(2025, 7, 1, 14, 0), None, berlin(2025, 7, 1, 14, 4), None),
            ])
            self.assertEqual(manifest["months"], ["2025-01", "2025-07", "2026-01"])

    def test_sparse_days_are_excluded_and_reported_everywhere(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            for index, (day, count) in enumerate(
                (("2025-01-01", 10), ("2025-01-08", 10), ("2025-01-15", 2))
            ):
                year, month, number = (int(part) for part in day.split("-"))
                self.write_day(
                    source, day, clean_arrivals(index * 100 + 1, count, utc(year, month, number))
                )
            manifest = self.build(root)

            report = manifest["years"][0]
            self.assertEqual(report["year"], 2025)
            self.assertEqual(report["files"], 3)
            self.assertEqual(report["excludedDays"], ["2025-01-15"])
            self.assertEqual(len(report["missingDays"]), 365 - 3)
            self.assertNotIn("2025-01-15", report["missingDays"])
            self.assertEqual(report["cleanArrivals"], 20)
            self.assertEqual(report["sourceRows"], 22)

            connection = duckdb.connect(str(root / "combined.duckdb"), read_only=True)
            rides = {row[0] for row in connection.execute(
                "SELECT ride FROM stops WHERE month = '2025-01'").fetchall()}
            flags = connection.execute(
                "SELECT service_date::VARCHAR, complete FROM source_days ORDER BY 1").fetchall()
            missing = connection.execute("SELECT count(*) FROM missing_source_days").fetchone()[0]
            connection.close()
            self.assertEqual(len(rides), 20)
            self.assertEqual(
                rides, {str(trip) for trip in [*range(1, 11), *range(101, 111)]}
            )
            self.assertEqual(
                flags, [("2025-01-01", True), ("2025-01-08", True), ("2025-01-15", False)]
            )
            self.assertEqual(missing, 362)

    def test_manifest_pins_source_bytes_and_transformed_rows(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            self.write_day(source, "2025-01-01", clean_arrivals(1, 3, utc(2025, 1, 1)))
            self.write_day(source, "2025-01-02", clean_arrivals(10, 2, utc(2025, 1, 2)))
            manifest = self.build(root)

            digest = hashlib.sha256()
            size = 0
            for name in ("2025-01-01.parquet", "2025-01-02.parquet"):
                path = source / name
                digest.update(f"{name}:{hashlib.sha256(path.read_bytes()).hexdigest()}\n".encode())
                size += path.stat().st_size
            january = next(item for item in manifest["sources"] if item["month"] == "2025-01")
            self.assertEqual(january["sha256"], digest.hexdigest())
            self.assertEqual(january["bytes"], size)
            self.assertEqual(january["source_rows"], 5)
            self.assertEqual(january["transformed_rows"], 5)
            self.assertEqual(january["source"], "bahn-vorhersage/parsed-train-delays")

            connection = duckdb.connect(str(root / "combined.duckdb"), read_only=True)
            stored = connection.execute(
                "SELECT revision, sha256, size, download_sha256, row_count, row_hash "
                "FROM cache_sources WHERE month = '2025-01'"
            ).fetchall()
            index_names = {row[0] for row in connection.execute(
                "SELECT index_name FROM duckdb_indexes()").fetchall()}
            connection.close()
            self.assertEqual(stored, [(
                "local-bahn-vorhersage/parsed-train-delays", digest.hexdigest(), size,
                digest.hexdigest(), 5, january["transformed_hash"],
            )])
            self.assertEqual(index_names, {"stops_month_ride", "stops_month_eva"})

            written = json.loads((root / "out" / "manifest.json").read_text(encoding="utf8"))
            self.assertEqual(written, manifest)
            self.assertEqual(written["schemaVersion"], 4)
            self.assertEqual(written["cache"], str(root / "combined.duckdb"))
            self.assertEqual(written["sourceRoot"], str(root / "source"))
            self.assertEqual(written["rows"], 6)
            self.assertTrue((root / "out" / "manifest.json").read_text(encoding="utf8").endswith("}\n"))

    def test_local_huggingface_months_are_used_when_the_cache_is_absent(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            self.write_day(source, "2025-01-01", clean_arrivals(1, 1, utc(2025, 1, 1)))
            local = root / "hf-local"
            local.mkdir()
            HuggingFaceHoldoutTest.write_local_month(self, local, "data-2026-02.parquet", [(
                "8000105", "ICE", "7", datetime(2026, 2, 1, 10, 0), datetime(2026, 2, 1, 10, 3),
                datetime(2026, 2, 1, 10, 1), datetime(2026, 2, 1, 10, 1), False, False, "r-1", 2,
            )])
            manifest = MODULE.build_cache(
                root / "source", root / "missing-cache.duckdb", root / "combined.duckdb",
                root / "manifest.json", [2025], huggingface_source_root=local,
            )
            self.assertEqual(manifest["months"], ["2025-01", "2026-02"])
            self.assertEqual(self.stops(root, "2026-02")[0][:3], ("7", 3, 0))

    def test_failures_before_import_leave_no_output_behind(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with self.assertRaisesRegex(ValueError, "no daily Parquets found"):
                self.build(root)
            self.assertFalse((root / "combined.duckdb").exists())

    def test_a_source_missing_required_columns_is_refused(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            connection = duckdb.connect()
            connection.execute(
                "COPY (SELECT 1 AS trip_id) TO ? (FORMAT PARQUET)", [str(source / "2025-01-01.parquet")]
            )
            connection.close()
            with self.assertRaisesRegex(ValueError, "2025-01-01.parquet is missing columns"):
                self.build(root)

    def test_manifest_only_matches_full_run_without_huggingface_or_duckdb_output(self) -> None:
        live_spec = importlib.util.spec_from_file_location(
            "fit_live_arrival_under_test", Path(__file__).with_name("fit-live-arrival.py")
        )
        assert live_spec is not None and live_spec.loader is not None
        live_module = importlib.util.module_from_spec(live_spec)
        sys.modules[live_spec.name] = live_module
        live_spec.loader.exec_module(live_module)

        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            for index, (day, count) in enumerate(
                (
                    ("2025-01-01", 10),
                    ("2025-01-08", 10),
                    ("2025-01-15", 2),
                    ("2025-02-05", 10),
                )
            ):
                year, month, number = (int(part) for part in day.split("-"))
                self.write_day(
                    source, day, clean_arrivals(index * 100 + 1, count, utc(year, month, number))
                )

            full_manifest = self.build(root)
            full_manifest_path = root / "out" / "manifest.json"

            missing_hf = root / "missing-hf.duckdb"
            missing_hf_dir = root / "missing-hf-dir"
            unused_output = root / "never-created" / "combined.duckdb"
            manifest_only_path = root / "manifest-only" / "manifest.json"
            manifest_only = MODULE.build_cache(
                root / "source",
                missing_hf,
                unused_output,
                manifest_only_path,
                [2025],
                huggingface_source_root=missing_hf_dir,
                manifest_only=True,
            )

            self.assertFalse(unused_output.exists())
            self.assertFalse(unused_output.parent.exists())
            self.assertTrue(manifest_only_path.is_file())
            self.assertEqual(set(manifest_only.keys()), set(full_manifest.keys()))
            self.assertEqual(manifest_only["schemaVersion"], full_manifest["schemaVersion"])
            self.assertEqual(manifest_only["sourceRoot"], full_manifest["sourceRoot"])
            self.assertIsNone(manifest_only["huggingFaceCache"])
            self.assertIsNone(manifest_only["cache"])
            self.assertEqual(manifest_only["years"], full_manifest["years"])
            self.assertEqual(manifest_only["sources"], full_manifest["sources"])
            self.assertEqual(manifest_only["months"], ["2025-01", "2025-02"])
            self.assertEqual(manifest_only["rows"], 30)
            self.assertEqual(
                json.loads(manifest_only_path.read_text(encoding="utf8")),
                manifest_only,
            )

            # Accepted identically by fit-live-arrival.py::excluded_days and manifest loading.
            self.assertEqual(
                live_module.excluded_days(manifest_only_path),
                live_module.excluded_days(full_manifest_path),
            )
            self.assertIn("2025-01-15", live_module.excluded_days(manifest_only_path))
            self.assertIn("2025-01-02", live_module.excluded_days(manifest_only_path))
            loaded = json.loads(manifest_only_path.read_text(encoding="utf8"))
            used_sources = [
                item
                for item in loaded["sources"]
                if int(str(item["month"])[:4]) in [2025] and str(item["month"])[5:7] != "12"
            ]
            self.assertEqual(used_sources, full_manifest["sources"])

    def test_manifest_only_respects_force_flag_for_existing_manifest(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            self.write_day(source, "2025-01-01", clean_arrivals(1, 2, utc(2025, 1, 1)))
            unused_output = root / "combined.duckdb"
            manifest_path = root / "manifest.json"
            arguments = (
                root / "source",
                root / "missing-hf.duckdb",
                unused_output,
                manifest_path,
                [2025],
            )
            first = MODULE.build_cache(*arguments, manifest_only=True)
            self.assertFalse(unused_output.exists())
            with self.assertRaisesRegex(ValueError, "pass --force"):
                MODULE.build_cache(*arguments, manifest_only=True)
            rebuilt = MODULE.build_cache(*arguments, force=True, manifest_only=True)
            self.assertEqual(rebuilt, first)
            self.assertFalse(unused_output.exists())

    def test_batched_import_and_manifest_only_clearing_match_unbatched_across_weeks_and_months(
        self,
    ) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)

            # Multi-week, multi-month synthetic year crossing 7-day and month boundaries,
            # with a sparse excluded day in Jan and an all-excluded month in Apr.
            day_specs = [
                # January: 9 days spanning two weeks; 2025-01-15 is sparse (Wednesday: 2 vs median 10).
                ("2025-01-01", 10), ("2025-01-02", 8), ("2025-01-03", 9),
                ("2025-01-08", 10), ("2025-01-09", 8), ("2025-01-10", 9),
                ("2025-01-15", 2), ("2025-01-16", 8), ("2025-01-17", 9),
                # February: 8 days spanning two batches, with mixed arrivals/departures/cancellations.
                ("2025-02-05", 10), ("2025-02-06", 8), ("2025-02-07", 9),
                ("2025-02-12", 10), ("2025-02-13", 8), ("2025-02-14", 9),
                ("2025-02-19", 10), ("2025-02-20", 8),
                # March: 3 complete days.
                ("2025-03-05", 10), ("2025-03-06", 8), ("2025-03-07", 9),
                # April: 1 sparse Wednesday (1 < 70% of Wednesday median 10 -> excluded month).
                ("2025-04-02", 1),
            ]
            for index, (day, count) in enumerate(day_specs):
                year, month, number = (int(part) for part in day.split("-"))
                schedule = utc(year, month, number)
                base_trip = (index + 1) * 100
                rows = clean_arrivals(base_trip, count, schedule)
                # Add a later-update override, a departure row, and a cancelled arrival on complete days.
                if count >= 8:
                    rows.append(
                        event(
                            base_trip,
                            str(base_trip),
                            schedule,
                            delay=660,
                            update=schedule + timedelta(minutes=8),
                        )
                    )
                    rows.append(
                        event(base_trip + 50, str(base_trip + 50), schedule, arrival=False, delay=180)
                    )
                    rows.append(
                        event(
                            base_trip + 60,
                            str(base_trip + 60),
                            schedule,
                            cancelled=True,
                            delay=0,
                        )
                    )
                self.write_day(source, day, rows)

            files = sorted(source.glob("2025-??-??.parquet"))
            conn = duckdb.connect()
            try:
                quality_unbatched = MODULE.daily_quality(conn, files, batch_days=1000)
                quality_batched = MODULE.daily_quality(conn, files, batch_days=2)
            finally:
                conn.close()
            self.assertEqual(quality_batched, quality_unbatched)

            hf = root / "hf.duckdb"
            self.create_huggingface_cache(hf)

            with patch.object(MODULE, "IMPORT_BATCH_DAYS", 1000):
                unbatched = MODULE.build_cache(
                    root / "source", hf, root / "unbatched.duckdb",
                    root / "unbatched.json", [2025],
                )

            with patch.object(MODULE, "IMPORT_BATCH_DAYS", 2):
                batched = MODULE.build_cache(
                    root / "source", hf, root / "batched.duckdb",
                    root / "batched.json", [2025],
                )
                manifest_only = MODULE.build_cache(
                    root / "source", root / "missing-hf.duckdb", root / "unused.duckdb",
                    root / "manifest-only.json", [2025], manifest_only=True,
                )

            self.assertEqual(batched["years"], unbatched["years"])
            self.assertEqual(batched["sources"], unbatched["sources"])
            self.assertEqual(batched["months"], unbatched["months"])
            self.assertEqual(batched["rows"], unbatched["rows"])

            # Compare canonical stops and cache_sources row-for-row.
            c_unbatched = duckdb.connect(str(root / "unbatched.duckdb"), read_only=True)
            c_batched = duckdb.connect(str(root / "batched.duckdb"), read_only=True)
            try:
                stops_query = "SELECT * FROM stops ORDER BY month, ride, seq, train_number"
                self.assertEqual(
                    c_batched.execute(stops_query).fetchall(),
                    c_unbatched.execute(stops_query).fetchall(),
                )
                sources_query = "SELECT * FROM cache_sources ORDER BY month"
                self.assertEqual(
                    c_batched.execute(sources_query).fetchall(),
                    c_unbatched.execute(sources_query).fetchall(),
                )
            finally:
                c_unbatched.close()
                c_batched.close()

            # Manifest-only matches unbatched 2025 years, sources, row count, and non-empty months.
            self.assertEqual(manifest_only["years"], unbatched["years"])
            self.assertEqual(manifest_only["sources"], unbatched["sources"])
            self.assertEqual(manifest_only["months"], ["2025-01", "2025-02", "2025-03"])
            self.assertEqual(
                manifest_only["rows"],
                sum(item["transformed_rows"] for item in unbatched["sources"]),
            )
            april = next(item for item in manifest_only["sources"] if item["month"] == "2025-04")
            self.assertEqual(april["transformed_rows"], 0)
            self.assertEqual(april["transformed_hash"], "0")

            # Verify import_year(manifest_only=True) clears stops after each month.
            clear_conn = duckdb.connect(str(root / "clear-check.duckdb"))
            try:
                MODULE.create_schema(clear_conn)
                identities, _report = MODULE.import_year(
                    clear_conn, 2025, files, manifest_only=True, batch_days=2
                )
                self.assertEqual(clear_conn.execute("SELECT count(*) FROM stops").fetchone()[0], 0)
                self.assertEqual(
                    [item.transformed_hash for item in identities],
                    [item["transformed_hash"] for item in unbatched["sources"]],
                )
                self.assertEqual(
                    [item.transformed_rows for item in identities],
                    [item["transformed_rows"] for item in unbatched["sources"]],
                )
                self.assertEqual(
                    [item.source_rows for item in identities],
                    [item["source_rows"] for item in unbatched["sources"]],
                )
            finally:
                clear_conn.close()


class MainTest(ImportSupport):
    def prepare(self, root: Path) -> list[str]:
        source = root / "source" / "2025"
        source.mkdir(parents=True)
        self.write_day(source, "2025-01-01", clean_arrivals(1, 2, utc(2025, 1, 1)))
        hf = root / "hf.duckdb"
        self.create_huggingface_cache(hf)
        return [
            "import-bahnvorhersage.py",
            "--source-root", str(root / "source"),
            "--huggingface-cache", str(hf),
            "--output", str(root / "combined.duckdb"),
            "--manifest", str(root / "manifest.json"),
        ]

    def run_main(
        self, arguments: list[str], *, guarded: bool = True, expect_exit: bool = False
    ) -> tuple[str, str | None]:
        """Run main(); with `expect_exit` it must exit and the exit message is returned."""
        output = io.StringIO()
        message = None
        with contextlib.ExitStack() as stack:
            stack.enter_context(patch.object(sys, "argv", arguments))
            if guarded:
                stack.enter_context(patch.object(MODULE, "require_guarded_run"))
            stack.enter_context(contextlib.redirect_stdout(output))
            if expect_exit:
                with self.assertRaises(SystemExit) as caught:
                    MODULE.main()
                message = str(caught.exception.code)
            else:
                MODULE.main()
        return output.getvalue(), message

    def test_prints_the_cache_summary_as_one_json_line(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output, message = self.run_main(self.prepare(root))
            self.assertIsNone(message)
            summary = json.loads(output)
            self.assertEqual(summary, {
                "cache": str(root / "combined.duckdb"), "rows": 3, "months": ["2025-01", "2026-01"],
            })
            self.assertTrue((root / "manifest.json").is_file())

    def test_existing_output_needs_force(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            arguments = self.prepare(root)
            self.run_main(arguments)
            output, message = self.run_main(arguments, expect_exit=True)
            self.assertIn("pass --force to replace", message)
            self.assertEqual(output, "")
            output, message = self.run_main([*arguments, "--force"])
            self.assertIsNone(message)
            self.assertEqual(json.loads(output)["rows"], 3)

    def test_source_errors_become_a_clean_exit_message(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            arguments = self.prepare(root)
            _output, message = self.run_main([*arguments, "--years", "2030"], expect_exit=True)
            self.assertIn("no daily Parquets found", message)
            self.assertFalse((root / "combined.duckdb").exists())

    def test_filesystem_errors_become_a_clean_exit_message(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            arguments = self.prepare(root)
            blocker = root / "blocker"
            blocker.write_text("a file, not a directory", encoding="utf8")
            arguments[arguments.index("--output") + 1] = str(blocker / "combined.duckdb")
            _output, message = self.run_main(arguments, expect_exit=True)
            self.assertIsNotNone(message)
            self.assertIn("blocker", message)

    def test_manifest_only_cli_runs_without_huggingface_or_output_cache(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            source = root / "source" / "2025"
            source.mkdir(parents=True)
            self.write_day(source, "2025-01-01", clean_arrivals(1, 2, utc(2025, 1, 1)))
            arguments = [
                "import-bahnvorhersage.py",
                "--source-root", str(root / "source"),
                "--huggingface-cache", str(root / "absent-hf.duckdb"),
                "--huggingface-source-root", str(root / "absent-hf-dir"),
                "--output", str(root / "absent-combined.duckdb"),
                "--manifest", str(root / "manifest.json"),
                "--manifest-only",
            ]
            output, message = self.run_main(arguments)
            self.assertIsNone(message)
            self.assertEqual(
                json.loads(output),
                {"cache": None, "rows": 2, "months": ["2025-01"]},
            )
            self.assertTrue((root / "manifest.json").is_file())
            self.assertFalse((root / "absent-combined.duckdb").exists())

            output, message = self.run_main(arguments, expect_exit=True)
            self.assertIn("pass --force to replace", message)
            self.assertEqual(output, "")

            output, message = self.run_main([*arguments, "--force"])
            self.assertIsNone(message)
            self.assertEqual(json.loads(output)["rows"], 2)
            self.assertFalse((root / "absent-combined.duckdb").exists())

    def test_refuses_to_run_outside_the_supervised_ml_guard(self) -> None:
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            arguments = self.prepare(root)
            environment = {"BAHNSPARER_ML_SUPERVISED": "", "BAHNSPARER_ML_SUPERVISOR_PID": ""}
            with patch.dict(os.environ, environment), patch.object(sys, "platform", "darwin"):
                _output, message = self.run_main(arguments, guarded=False, expect_exit=True)
            self.assertIn("requires a warning and fresh approval from Max", message)
            self.assertFalse((root / "combined.duckdb").exists())


if __name__ == "__main__":
    unittest.main()
