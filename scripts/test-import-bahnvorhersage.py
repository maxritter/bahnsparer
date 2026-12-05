import importlib.util
import sys
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path

import duckdb

SCRIPT = Path(__file__).with_name("import-bahnvorhersage.py")
SPEC = importlib.util.spec_from_file_location("import_bahnvorhersage", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class BahnVorhersageImportTest(unittest.TestCase):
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


if __name__ == "__main__":
    unittest.main()
