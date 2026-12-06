"""The fit script's command line, month planning, provenance and output paths.

Everything runs on tiny synthetic windows in temporary DuckDB files; nothing
here downloads data or fits more than a few hundred rows.
"""

import contextlib
import importlib.util
import io
import json
import random
import shutil
import sys
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

import duckdb
import numpy as np
from threadpoolctl import threadpool_limits

SCRIPT = Path(__file__).with_name("fit-verbindungs-score.py")
SPEC = importlib.util.spec_from_file_location("fit_verbindungs_score_run_under_test", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)
SOURCES = importlib.import_module(MODULE.open_window.__module__)
FEATURES = importlib.import_module(MODULE.journey_rows.__module__)

MONTHS = [f"2026-{month:02d}" for month in range(1, 12)]


class FixedNow:
    """A clock in the 2026 timetable year (after the December 2025 change)."""

    @staticmethod
    def now() -> datetime:
        return datetime(2026, 11, 20, tzinfo=timezone.utc)


def run(function, *arguments, **keywords):
    """Call `function`, returning its result and everything it printed."""
    buffer = io.StringIO()
    with contextlib.redirect_stdout(buffer):
        result = function(*arguments, **keywords)
    return result, buffer.getvalue()


def source(month: str, *, revision: str = "rev", sha: str = "a" * 64) -> "MODULE.SourceFile":
    return MODULE.SourceFile(month=month, revision=f"{revision}-{month}", sha256=sha, size=10)


def make_cache(
    path: Path,
    months: list[str],
    *,
    schema: int = SOURCES.LOCAL_CACHE_SCHEMA_VERSION,
    with_sources: bool = True,
    sha: str = "a" * 64,
) -> None:
    """A real cache file with one stop per month and matching provenance rows."""
    con = duckdb.connect(str(path))
    SOURCES.create_window_tables(con)
    con.execute("UPDATE cache_meta SET schema_version = ?", [schema])
    for month in months:
        con.execute(
            "INSERT INTO stops VALUES ('8000105', 'ICE', '1', 0, 0, false, 'r', 1, "
            "?::TIMESTAMP, ?::TIMESTAMP, ?::TIMESTAMP, ?::TIMESTAMP, ?)",
            [f"{month}-01 08:00:00"] * 4 + [month],
        )
        if with_sources:
            count, row_hash = SOURCES.cache_month_fingerprint(con, month)
            con.execute(
                "INSERT INTO cache_sources VALUES (?, ?, ?, 10, ?, ?, ?)",
                [month, f"rev-{month}", sha, sha, count, row_hash],
            )
    con.execute("CHECKPOINT")
    con.close()


def published(months: list[str], **keywords: str) -> dict[str, "MODULE.SourceFile"]:
    return {month: source(month, **keywords) for month in months}


class ArgumentTest(unittest.TestCase):
    def parse(self, *arguments: str):
        with patch.object(sys, "argv", ["fit-verbindungs-score.py", *arguments]):
            return MODULE.parse_arguments()

    def fail(self, *arguments: str) -> str:
        stderr = io.StringIO()
        with (
            contextlib.redirect_stderr(stderr),
            self.assertRaises(SystemExit) as stop,
        ):
            self.parse(*arguments)
        self.assertEqual(stop.exception.code, 2)
        return stderr.getvalue()

    def test_defaults_never_touch_production_and_hold_two_months_out(self) -> None:
        args = self.parse()

        self.assertIsNone(args.cache)
        self.assertEqual(args.min_transfer, MODULE.MIN_TRANSFER_MINUTES)
        self.assertEqual(args.holdout, 2)
        self.assertEqual(args.production, MODULE.OUT)
        self.assertEqual(args.candidate_output, MODULE.CANDIDATE_OUT)
        self.assertNotEqual(args.candidate_output, args.production)
        for flag in ("promote", "dry_run", "allow_rejection", "prepare_cache_only", "no_previous_year"):
            self.assertFalse(getattr(args, flag), flag)

    def test_parses_every_option(self) -> None:
        args = self.parse(
            "--cache", "/x/window.duckdb",
            "--min-transfer", "7",
            "--holdout", "3",
            "--no-previous-year",
            "--calibration", "recent",
            "--through", "2026-09",
            "--candidate-output", "/x/candidate.json",
            "--production", "/x/production.json",
            "--promote",
            "--allow-rejection",
        )

        self.assertEqual(args.cache, Path("/x/window.duckdb"))
        self.assertEqual(args.min_transfer, 7)
        self.assertEqual(args.holdout, 3)
        self.assertTrue(args.no_previous_year)
        self.assertEqual(args.calibration, "recent")
        self.assertEqual(args.through, "2026-09")
        self.assertEqual(args.candidate_output, Path("/x/candidate.json"))
        self.assertEqual(args.production, Path("/x/production.json"))
        self.assertTrue(args.promote)
        self.assertTrue(args.allow_rejection)

    def test_preparing_a_cache_needs_a_cache_path(self) -> None:
        self.assertIn(
            "--prepare-cache-only requires --cache", self.fail("--prepare-cache-only")
        )

    def test_preparing_with_a_cache_path_is_accepted(self) -> None:
        self.assertTrue(
            self.parse("--prepare-cache-only", "--cache", "/x/w.duckdb").prepare_cache_only
        )

    def test_promote_and_dry_run_cannot_be_combined(self) -> None:
        self.assertIn(
            "--promote and --dry-run are mutually exclusive",
            self.fail("--promote", "--dry-run"),
        )

    def test_an_unknown_calibration_mode_is_refused(self) -> None:
        self.assertIn("invalid choice", self.fail("--calibration", "latest"))

    def test_numeric_options_reject_text(self) -> None:
        self.assertIn("invalid int value", self.fail("--holdout", "two"))
        self.assertIn("invalid int value", self.fail("--min-transfer", "five"))


class DiscoverSourcesTest(unittest.TestCase):
    def test_without_a_cache_the_window_is_the_published_listing(self) -> None:
        listing = published(MONTHS[:3])
        with patch.object(MODULE, "available_sources", return_value=listing):
            window = MODULE.discover_sources(None, prepare_cache_only=False)

        self.assertIsNone(window.connection)
        self.assertEqual(window.available, MONTHS[:3])
        self.assertEqual(window.sources, listing)
        self.assertEqual(window.remote, listing)

    def test_a_cache_path_that_does_not_exist_yet_is_downloaded_into(self) -> None:
        listing = published(MONTHS[:2])
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / "window.duckdb"
            with patch.object(MODULE, "available_sources", return_value=listing):
                window = MODULE.discover_sources(missing, prepare_cache_only=False)

            self.assertIsNone(window.connection)
            self.assertFalse(missing.exists())

    def test_a_local_cache_reports_its_own_pinned_sources_and_asks_nobody(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS[:3], schema=SOURCES.LOCAL_CACHE_SCHEMA_VERSION)
            with (
                patch.object(MODULE, "available_sources") as network,
                contextlib.redirect_stdout(io.StringIO()),
            ):
                window = MODULE.discover_sources(cache, prepare_cache_only=False)

            self.assertEqual(window.available, MONTHS[:3])
            self.assertEqual(sorted(window.sources), MONTHS[:3])
            self.assertEqual(window.remote, {})
            network.assert_not_called()
            window.connection.close()

    def test_a_published_cache_is_compared_with_the_current_upstream_listing(self) -> None:
        listing = published(MONTHS[:3])
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS[:3], schema=SOURCES.CACHE_SCHEMA_VERSION)
            with (
                patch.object(MODULE, "available_sources", return_value=listing) as network,
                contextlib.redirect_stdout(io.StringIO()),
            ):
                window = MODULE.discover_sources(cache, prepare_cache_only=False)

            network.assert_called_once_with()
            self.assertEqual(window.remote, listing)
            window.connection.close()

    def test_months_come_back_sorted_regardless_of_insertion_order(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, ["2026-03", "2026-01", "2026-02"])
            with contextlib.redirect_stdout(io.StringIO()):
                window = MODULE.discover_sources(cache, prepare_cache_only=False)

            self.assertEqual(window.available, ["2026-01", "2026-02", "2026-03"])
            window.connection.close()

    def test_fitting_opens_the_cache_read_only_and_preparing_opens_it_writable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS[:2])
            with contextlib.redirect_stdout(io.StringIO()):
                reading = MODULE.discover_sources(cache, prepare_cache_only=False)
            with self.assertRaises(duckdb.Error):
                reading.connection.execute("DELETE FROM stops")
            reading.connection.close()

            with contextlib.redirect_stdout(io.StringIO()):
                preparing = MODULE.discover_sources(cache, prepare_cache_only=True)
            preparing.connection.execute("CREATE TABLE scratch(x INT)")
            preparing.connection.close()

    def test_a_cache_with_an_unknown_schema_is_refused_by_name(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS[:2], schema=99)
            with (
                contextlib.redirect_stdout(io.StringIO()),
                patch.object(MODULE, "available_sources", return_value={}),
                self.assertRaisesRegex(SystemExit, "uses cache schema 99"),
            ):
                MODULE.discover_sources(cache, prepare_cache_only=False)


class PlanMonthsTest(unittest.TestCase):
    MONTHS = (
        [f"2025-{month:02d}" for month in range(1, 13)]
        + [f"2026-{month:02d}" for month in range(1, 12)]
    )

    def test_too_few_current_year_months_exit_with_the_reason(self) -> None:
        with (
            patch.object(MODULE, "datetime", FixedNow),
            self.assertRaisesRegex(SystemExit, "not enough to hold 2 out"),
        ):
            MODULE.plan_months(["2025-05", "2026-01", "2026-02"], 2, previous_year=True)

    def test_recent_calibration_needs_months_beyond_the_calibration_slice(self) -> None:
        with (
            patch.object(MODULE, "datetime", FixedNow),
            self.assertRaisesRegex(SystemExit, "cannot also hold"),
        ):
            MODULE.plan_months(
                [f"2026-{month:02d}" for month in range(1, 5)],
                2,
                previous_year=False,
                calibration_mode="recent",
            )

    def test_without_the_previous_year_only_current_months_are_fitted(self) -> None:
        with patch.object(MODULE, "datetime", FixedNow):
            plan = MODULE.plan_months(self.MONTHS, 2, previous_year=False)

        self.assertEqual(len(plan.windows), 1)
        self.assertEqual(plan.calibration, [])
        self.assertTrue(all(month.startswith("2026-") for month in plan.loaded_months))
        self.assertEqual(plan.holdout, ["2026-10", "2026-11"])

    def test_recent_calibration_survives_dropping_the_previous_year(self) -> None:
        with patch.object(MODULE, "datetime", FixedNow):
            plan = MODULE.plan_months(
                self.MONTHS, 2, previous_year=False, calibration_mode="recent"
            )

        self.assertEqual(plan.calibration, ["2026-08", "2026-09"])
        self.assertEqual(plan.training, [f"2026-{month:02d}" for month in range(1, 8)])

    def test_no_month_is_both_fitted_and_held_out(self) -> None:
        # An older half-year so the older-year calibration mode has months too.
        months = [f"2024-{month:02d}" for month in range(7, 13)] + self.MONTHS
        for previous_year in (True, False):
            for mode in MODULE.CALIBRATION_MODES:
                with self.subTest(previous_year=previous_year, mode=mode):
                    with patch.object(MODULE, "datetime", FixedNow):
                        plan = MODULE.plan_months(
                            months,
                            2,
                            previous_year=previous_year,
                            calibration_mode=mode,
                        )
                    fitted = {month for window in plan.windows for month in window}
                    self.assertFalse(fitted & set(plan.holdout))
                    self.assertFalse(fitted & set(plan.calibration))
                    self.assertFalse(set(plan.calibration) & set(plan.holdout))


class PrintPlanTest(unittest.TestCase):
    def test_describes_window_training_holdout_and_extra_timetable_years(self) -> None:
        plan = MODULE.MonthPlan(
            [["2026-01", "2026-02", "2026-03"], ["2025-01", "2025-02"]],
            ["2025-06"],
            ["2026-04", "2026-05"],
            "previous-summer",
        )

        _, output = run(MODULE.print_plan, plan, 6)

        self.assertIn("window 2026-01..2026-05", output)
        self.assertIn("a change is assumed to need 6 minutes on the day", output)
        self.assertIn("held out ['2026-04', '2026-05']", output)
        self.assertIn("plus timetable window 2025-01..2025-02", output)
        self.assertIn("calibration slice ['2025-06'] (previous-summer)", output)

    def test_leaves_out_the_calibration_line_when_nothing_calibrates(self) -> None:
        plan = MODULE.MonthPlan([["2026-01", "2026-02"]], [], ["2026-03"])

        _, output = run(MODULE.print_plan, plan, 5)

        self.assertNotIn("calibration slice", output)
        self.assertNotIn("plus timetable window", output)


class OpenPlanWindowTest(unittest.TestCase):
    def test_a_cache_missing_requested_months_stops_with_the_list(self) -> None:
        connection = duckdb.connect()
        connection.execute("CREATE TABLE stops(month VARCHAR)")
        connection.execute("INSERT INTO stops VALUES ('2026-01')")
        window = MODULE.SourceWindow(connection, ["2026-01"], {}, {})

        with self.assertRaisesRegex(
            SystemExit, r"window.duckdb does not contain the requested months: \['2026-02'\]"
        ):
            MODULE.open_plan_window(window, Path("window.duckdb"), ["2026-01", "2026-02"])

    def test_a_complete_cache_is_reused_as_is(self) -> None:
        connection = duckdb.connect()
        connection.execute("CREATE TABLE stops(month VARCHAR)")
        connection.execute("INSERT INTO stops VALUES ('2026-01'), ('2026-02')")
        window = MODULE.SourceWindow(connection, ["2026-01", "2026-02"], {}, {})

        self.assertIs(
            MODULE.open_plan_window(window, Path("window.duckdb"), ["2026-01"]),
            connection,
        )

    def test_without_a_connection_the_planned_months_are_downloaded(self) -> None:
        sources = published(["2026-01"])
        window = MODULE.SourceWindow(None, ["2026-01"], sources, sources)
        sentinel = object()
        with patch.object(MODULE, "open_window", return_value=sentinel) as opener:
            result = MODULE.open_plan_window(window, Path("w.duckdb"), ["2026-01"])

        self.assertIs(result, sentinel)
        opener.assert_called_once_with(Path("w.duckdb"), ["2026-01"], sources)


class VerifyProvenanceTest(unittest.TestCase):
    def cache(self, directory: str, schema: int, months: list[str], sha: str = "a" * 64):
        path = Path(directory) / "window.duckdb"
        make_cache(path, months, schema=schema, sha=sha)
        return duckdb.connect(str(path))

    def test_published_cache_matching_upstream_is_current(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            con = self.cache(directory, SOURCES.CACHE_SCHEMA_VERSION, MONTHS[:2])
            remote = {
                month: MODULE.SourceFile(month, f"rev-{month}", "a" * 64, 10) for month in MONTHS[:2]
            }

            (provenance, current), output = run(
                MODULE.verify_provenance, con, MONTHS[:2], remote
            )

            self.assertTrue(current)
            self.assertEqual(sorted(provenance), MONTHS[:2])
            self.assertIn("verifying cached source fingerprints", output)

    def test_upstream_revision_drift_makes_the_cache_stale(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            con = self.cache(directory, SOURCES.CACHE_SCHEMA_VERSION, MONTHS[:2])
            remote = {
                month: MODULE.SourceFile(month, "a-newer-commit", "a" * 64, 10)
                for month in MONTHS[:2]
            }

            (_, current), _ = run(MODULE.verify_provenance, con, MONTHS[:2], remote)

            self.assertFalse(current)

    def test_upstream_content_drift_makes_the_cache_stale(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            con = self.cache(directory, SOURCES.CACHE_SCHEMA_VERSION, MONTHS[:2])
            remote = {
                month: MODULE.SourceFile(month, f"rev-{month}", "b" * 64, 10)
                for month in MONTHS[:2]
            }

            (_, current), _ = run(MODULE.verify_provenance, con, MONTHS[:2], remote)

            self.assertFalse(current)

    def test_a_month_the_upstream_no_longer_lists_is_not_current(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            con = self.cache(directory, SOURCES.CACHE_SCHEMA_VERSION, MONTHS[:2])
            remote = {
                MONTHS[0]: MODULE.SourceFile(MONTHS[0], f"rev-{MONTHS[0]}", "a" * 64, 10)
            }

            (_, current), _ = run(MODULE.verify_provenance, con, MONTHS[:2], remote)

            self.assertFalse(current)

    def test_a_local_cache_is_current_whatever_upstream_says(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            con = self.cache(directory, SOURCES.LOCAL_CACHE_SCHEMA_VERSION, MONTHS[:2])

            (provenance, current), _ = run(MODULE.verify_provenance, con, MONTHS[:2], {})

            self.assertTrue(current)
            self.assertEqual(sorted(provenance), MONTHS[:2])

    def test_a_month_without_stored_provenance_is_never_current(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            con = self.cache(directory, SOURCES.LOCAL_CACHE_SCHEMA_VERSION, MONTHS[:2])

            (provenance, current), _ = run(MODULE.verify_provenance, con, MONTHS[:3], {})

            self.assertFalse(current)
            self.assertNotIn(MONTHS[2], provenance)


class CheckpointCacheTest(unittest.TestCase):
    def test_a_fully_verified_cache_is_checkpointed_and_closed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "window.duckdb"
            make_cache(path, MONTHS[:2])
            con = duckdb.connect(str(path))
            provenance = MODULE.cached_sources(con, MONTHS[:2])

            _, output = run(MODULE.checkpoint_cache, con, provenance, MONTHS[:2], True)

            self.assertIn("no model was fitted", output)
            with self.assertRaises(duckdb.Error):
                con.execute("SELECT 1")

    def test_stale_sources_refuse_to_bless_the_cache(self) -> None:
        connection = duckdb.connect()
        with self.assertRaisesRegex(SystemExit, "provenance is incomplete or stale"):
            MODULE.checkpoint_cache(connection, {"2026-01": source("2026-01")}, ["2026-01"], False)
        connection.execute("SELECT 1")

    def test_missing_provenance_refuses_to_bless_the_cache(self) -> None:
        connection = duckdb.connect()
        with self.assertRaisesRegex(SystemExit, "provenance is incomplete or stale"):
            MODULE.checkpoint_cache(
                connection, {"2026-01": source("2026-01")}, ["2026-01", "2026-02"], True
            )

    def test_extra_provenance_months_also_refuse(self) -> None:
        connection = duckdb.connect()
        with self.assertRaisesRegex(SystemExit, "provenance is incomplete or stale"):
            MODULE.checkpoint_cache(
                connection, published(["2026-01", "2026-02"]), ["2026-01"], True
            )


class PrepareCacheMainTest(unittest.TestCase):
    def main(self, *arguments: str) -> str:
        buffer = io.StringIO()
        with (
            patch.object(MODULE, "require_guarded_run"),
            patch.object(MODULE, "datetime", FixedNow),
            patch.object(sys, "argv", ["fit-verbindungs-score.py", *arguments]),
            contextlib.redirect_stdout(buffer),
        ):
            MODULE.main()
        return buffer.getvalue()

    def test_prepare_cache_only_verifies_and_exits_without_fitting(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS)
            with patch.object(MODULE, "fit_and_publish") as fit:
                output = self.main(
                    "--cache", str(cache), "--prepare-cache-only", "--no-previous-year",
                    "--through", "2026-09",
                )

            fit.assert_not_called()
            self.assertIn("window 2026-01..2026-09", output)
            self.assertIn("source cache verified and checkpointed", output)

    def test_through_hides_later_cached_months_from_the_plan(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS)
            with patch.object(MODULE, "fit_and_publish"):
                output = self.main(
                    "--cache", str(cache), "--prepare-cache-only", "--no-previous-year",
                    "--through", "2026-09",
                )

            self.assertNotIn("2026-10", output)
            self.assertNotIn("2026-11", output)

    def test_a_cache_with_a_stale_published_month_is_not_blessed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS, schema=SOURCES.CACHE_SCHEMA_VERSION)
            upstream = {
                month: MODULE.SourceFile(month, "moved-on", "a" * 64, 10) for month in MONTHS
            }
            with (
                patch.object(MODULE, "available_sources", return_value=upstream),
                self.assertRaisesRegex(SystemExit, "cache preparation stopped"),
            ):
                self.main(
                    "--cache", str(cache), "--prepare-cache-only",
                    "--no-previous-year", "--through", "2026-09",
                )

    def test_a_cache_without_provenance_rows_is_not_blessed(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS, with_sources=False)
            with self.assertRaisesRegex(SystemExit, "cache preparation stopped"):
                self.main(
                    "--cache", str(cache), "--prepare-cache-only",
                    "--no-previous-year", "--through", "2026-09",
                )

    def test_a_cache_too_short_for_the_holdout_stops_before_any_work(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            cache = Path(directory) / "window.duckdb"
            make_cache(cache, MONTHS[:2])
            with (
                patch.object(MODULE, "fit_and_publish") as fit,
                self.assertRaisesRegex(SystemExit, "not enough to hold 2 out"),
            ):
                self.main("--cache", str(cache), "--no-previous-year")

            fit.assert_not_called()

    def test_an_unsupervised_run_is_refused_before_reading_anything(self) -> None:
        with (
            patch.object(
                MODULE, "require_guarded_run", side_effect=SystemExit("needs approval")
            ),
            patch.object(MODULE, "discover_sources") as discover,
            patch.object(sys, "argv", ["fit-verbindungs-score.py"]),
            self.assertRaisesRegex(SystemExit, "needs approval"),
        ):
            MODULE.main()

        discover.assert_not_called()


def row_block(count: int, seed: int) -> dict[str, np.ndarray]:
    """Rows shaped like journey_rows / arrival_segment_rows, with both outcomes."""
    rng = np.random.default_rng(seed)
    gap = rng.integers(5, 40, count).astype(float)
    p90 = rng.uniform(5, 25, count)
    return {
        "planned_gap": gap,
        "feeder_ar_p90": p90,
        "feeder_ar_punct": rng.uniform(60, 99, count),
        "feeder_canc": rng.uniform(0, 4, count),
        "conn_dp_punct": rng.uniform(60, 99, count),
        "conn_canc": rng.uniform(0, 4, count),
        "conn_hour": rng.integers(0, 24, count),
        "conn_weekend": rng.integers(0, 2, count),
        "dest_ar_punct": rng.uniform(60, 99, count),
        "dest_ar_p90": rng.uniform(5, 25, count),
        "dest_canc": rng.uniform(0, 4, count),
        "dest_hour": rng.integers(0, 24, count),
        "dest_weekend": rng.integers(0, 2, count),
        "held": rng.uniform(size=count) < 1 / (1 + np.exp(-(gap - 5 - p90) / 8)),
        "on_time": rng.uniform(size=count) < 0.8,
    }


def constant_model(*, correction: bool = False, through: str = "2026-01") -> dict:
    """A shippable artifact whose trees predict a flat 0.5 (baseline, no trees)."""
    payload = {
        "von": "2026-01",
        "bis": through,
        "mindestUmstiegMinuten": 5,
        "umstieg": {
            "verfahren": "hist-gradient",
            "merkmale": list(MODULE.TRANSFER_FEATURES),
            "basis": 0.0,
            "baeume": [],
        },
        "ankunft": {
            "verfahren": "hist-gradient",
            "merkmale": list(MODULE.ARRIVAL_FEATURES),
            "basis": 0.0,
            "baeume": [],
        },
    }
    if correction:
        payload["korrektur"] = {
            "umstieg": {"skalierung": 1.0, "verschiebung": 1.0},
            "ankunft": {"skalierung": 1.0, "verschiebung": -1.0},
        }
    return payload


def holdout(count: int = 600) -> "MODULE.HoldoutScores":
    test = row_block(count, 1)
    direct = row_block(count, 2)
    return MODULE.HoldoutScores(
        test,
        direct,
        transfer=np.full(count, 0.5),
        arrival=np.full(count, 0.5),
        direct_arrival=np.full(count, 0.5),
    )


class HoldoutScoresTest(unittest.TestCase):
    def test_journey_label_requires_the_change_to_hold_and_the_arrival_on_time(self) -> None:
        scores = MODULE.HoldoutScores(
            {
                "held": np.array([True, True, False, False]),
                "on_time": np.array([True, False, True, False]),
            },
            {"on_time": np.array([True, False])},
            np.zeros(4),
            np.zeros(4),
            np.zeros(2),
        )

        self.assertEqual(scores.held.tolist(), [1, 1, 0, 0])
        self.assertEqual(scores.journey_labels.tolist(), [1, 0, 0, 0])
        self.assertEqual(scores.direct_on_time.tolist(), [1, 0])


class StackBlocksTest(unittest.TestCase):
    def test_concatenates_every_column_in_block_order(self) -> None:
        stacked = MODULE.stack_blocks(
            [
                {"held": np.array([1, 0]), "gap": np.array([5.0, 6.0])},
                {"held": np.array([1]), "gap": np.array([7.0])},
            ]
        )

        self.assertEqual(stacked["held"].tolist(), [1, 0, 1])
        self.assertEqual(stacked["gap"].tolist(), [5.0, 6.0, 7.0])


class CorrectionPayloadTest(unittest.TestCase):
    def test_no_correction_adds_nothing_to_the_artifact(self) -> None:
        self.assertEqual(MODULE.correction_payload({}), {})

    def test_rounds_both_sub_models_to_six_decimals(self) -> None:
        payload = MODULE.correction_payload(
            {"umstieg": (0.123456789, -0.987654321), "ankunft": (1.0, 0.0)}
        )

        self.assertEqual(
            payload,
            {
                "korrektur": {
                    "umstieg": {"skalierung": 0.123457, "verschiebung": -0.987654},
                    "ankunft": {"skalierung": 1.0, "verschiebung": 0.0},
                }
            },
        )


class EvaluateArtifactTest(unittest.TestCase):
    def test_a_flat_half_model_scores_a_quarter_everywhere(self) -> None:
        scores = holdout()

        evaluation, table, direct = MODULE.evaluate_artifact(constant_model(), scores, 5)

        self.assertEqual(len(table), 1)
        self.assertEqual(table[0]["band"], "20-29")
        self.assertEqual(table[0]["predicted"], 25.0)
        self.assertEqual(table[0]["n"], 600)
        self.assertAlmostEqual(direct["brier"], 0.25)
        self.assertAlmostEqual(evaluation["arrivalBrier"], direct["brier"])
        self.assertAlmostEqual(evaluation["arrivalLogLoss"], direct["logLoss"])
        self.assertAlmostEqual(evaluation["arrivalRocAuc"], 0.5)
        self.assertAlmostEqual(
            evaluation["calibrationError"],
            abs(25.0 - table[0]["observed"]),
        )
        for key in ("brier", "logLoss", "rocAuc", "worstTransferBand"):
            self.assertIn(key, evaluation)

    def test_the_stored_correction_is_applied_to_both_sub_models(self) -> None:
        scores = holdout()
        plain, _, _ = MODULE.evaluate_artifact(constant_model(), scores, 5)
        corrected, table, _ = MODULE.evaluate_artifact(
            constant_model(correction=True), scores, 5
        )

        expected = (1 / (1 + np.exp(-1.0))) * (1 / (1 + np.exp(1.0)))
        # The table rounds to one decimal, so it sits within 0.05 of the exact value.
        self.assertAlmostEqual(table[0]["predicted"], 100 * expected, delta=0.06)
        self.assertNotAlmostEqual(plain["brier"], corrected["brier"])

    def test_a_different_transfer_feature_contract_is_refused(self) -> None:
        stale = constant_model()
        stale["umstieg"]["merkmale"] = ["somethingElse"]

        with self.assertRaisesRegex(ValueError, "transfer feature contract differs"):
            MODULE.evaluate_artifact(stale, holdout(), 5)

    def test_a_different_arrival_feature_contract_is_refused(self) -> None:
        stale = constant_model()
        stale["ankunft"]["merkmale"] = list(MODULE.ARRIVAL_FEATURES)[:-1]

        with self.assertRaisesRegex(ValueError, "arrival feature contract differs"):
            MODULE.evaluate_artifact(stale, holdout(), 5)

    def test_seasonal_corrections_follow_each_row_month(self) -> None:
        scores = holdout()
        months = np.array(["2026-10", "2026-11"] * 300, dtype=object)
        scores.test["month"] = months
        scores.direct_test["month"] = months
        seasonal = constant_model(correction=True)
        seasonal["korrekturNachMonat"] = {
            "10": {
                "umstieg": {"skalierung": 1.0, "verschiebung": 1.0},
                "ankunft": {"skalierung": 1.0, "verschiebung": 1.0},
            }
        }

        _, table, _ = MODULE.evaluate_artifact(seasonal, scores, 5)

        october = (1 / (1 + np.exp(-1.0))) ** 2
        november = (1 / (1 + np.exp(-1.0))) * (1 / (1 + np.exp(1.0)))
        predicted = sum(row["predicted"] * row["n"] for row in table) / 600
        self.assertAlmostEqual(predicted, 100 * (october + november) / 2, delta=0.06)

    def test_seasonal_corrections_refuse_rows_without_a_month(self) -> None:
        seasonal = constant_model(correction=True)
        seasonal["korrekturNachMonat"] = {"10": seasonal["korrektur"]}

        with self.assertRaisesRegex(ValueError, "travel month"):
            MODULE.evaluate_artifact(seasonal, holdout(), 5)


class FakeProbabilities:
    """A fitted sub-model stand-in whose probability rises with the first column."""

    def predict_proba(self, matrix: np.ndarray) -> np.ndarray:
        probability = 1 / (1 + np.exp(-(matrix[:, 0] - matrix[:, 0].mean()) / 10))
        return np.column_stack([1 - probability, probability])


class MonthlyCorrectionTest(unittest.TestCase):
    def test_learns_one_correction_per_month_from_the_other_months_features(self) -> None:
        plan = MODULE.MonthPlan(
            [["2026-01", "2026-02"]], ["2025-01", "2025-02", "2025-03"], ["2026-03"],
            calibration_mode="monthly",
        )
        models = MODULE.FittedModels(FakeProbabilities(), FakeProbabilities())
        feature_tables: list[list[str]] = []
        seeds = iter(range(100))

        with (
            patch.object(
                MODULE,
                "build_feature_table",
                side_effect=lambda con, months: feature_tables.append(months),
            ),
            patch.object(
                MODULE, "journey_rows", side_effect=lambda *args: row_block(400, next(seeds))
            ),
            patch.object(
                MODULE,
                "arrival_segment_rows",
                side_effect=lambda *args: row_block(400, next(seeds)),
            ),
            contextlib.redirect_stdout(io.StringIO()),
        ):
            correction = MODULE.fit_correction(None, plan, models, 5)

        self.assertEqual(
            feature_tables,
            [["2025-02", "2025-03"], ["2025-01", "2025-03"], ["2025-01", "2025-02"]],
        )
        self.assertEqual(sorted(correction["monate"]), ["01", "02", "03"])
        for entry in [correction, *correction["monate"].values()]:
            for part in ("umstieg", "ankunft"):
                scale, offset = entry[part]
                self.assertTrue(np.isfinite(scale) and np.isfinite(offset))
        payload = MODULE.correction_payload(correction)
        self.assertEqual(sorted(payload["korrekturNachMonat"]), ["01", "02", "03"])


class ReportHoldoutTest(unittest.TestCase):
    def test_prints_both_criteria_and_returns_the_artifact_figures(self) -> None:
        scores = holdout(1200)
        rng = np.random.default_rng(3)
        scores = MODULE.HoldoutScores(
            scores.test,
            scores.direct_test,
            rng.uniform(0.4, 0.95, 1200),
            rng.uniform(0.4, 0.95, 1200),
            rng.uniform(0.4, 0.95, 1200),
        )

        figures, output = run(MODULE.report_holdout, scores, ["2026-08", "2026-09"])

        self.assertIn("Direct-segment arrival model on held-out months", output)
        self.assertIn("Criterion 2: transfer term", output)
        self.assertIn("Criterion 1: journey score", output)
        self.assertIn("ROC AUC", output)
        self.assertEqual(
            set(figures),
            {
                "kalibrierung", "kalibrierungsfehler", "spreizung", "umstiegsbaender",
                "qualitaet", "ankunftsqualitaet",
            },
        )
        self.assertEqual(sum(row["n"] for row in figures["kalibrierung"]), 1200)
        self.assertEqual(set(figures["qualitaet"]), {"brier", "logLoss", "rocAuc"})
        self.assertAlmostEqual(
            figures["kalibrierungsfehler"],
            MODULE.weighted_calibration_gap(figures["kalibrierung"]),
            places=2,
        )
        self.assertEqual(
            figures["qualitaet"],
            MODULE.rounded_metrics(
                MODULE.quality_metrics(scores.transfer * scores.arrival, scores.journey_labels)
            ),
        )


class ProductionBaselineTest(unittest.TestCase):
    def test_a_missing_baseline_stops_the_run(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            missing = Path(directory) / "absent.json"
            with self.assertRaisesRegex(SystemExit, "production baseline does not exist"):
                MODULE.read_production_baseline(missing, 5)

    def test_a_baseline_with_another_transfer_assumption_is_incomparable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "production.json"
            path.write_text(json.dumps(constant_model()), encoding="utf8")

            with self.assertRaisesRegex(SystemExit, "different minimum transfer"):
                MODULE.read_production_baseline(path, 7)

    def test_a_matching_baseline_is_returned_whole(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "production.json"
            path.write_text(json.dumps(constant_model()), encoding="utf8")

            self.assertEqual(MODULE.read_production_baseline(path, 5), constant_model())


class PromotionGatePrintTest(unittest.TestCase):
    def test_marks_each_gate_pass_or_fail_with_its_detail(self) -> None:
        report = {
            "gates": [
                {"name": "pinned-data", "passed": True, "detail": "ok-detail"},
                {"name": "brier-regression", "passed": False, "detail": "red-detail"},
            ]
        }

        _, output = run(MODULE.print_promotion_gates, report)

        self.assertIn("PASS pinned-data: ok-detail", output)
        self.assertIn("FAIL brier-regression: red-detail", output)


class WriteOutputsTest(unittest.TestCase):
    PAYLOAD = {"bis": "2026-07", "marker": "candidate"}

    def arguments(self, directory: str, **flags: bool):
        namespace = type("Arguments", (), {})()
        namespace.candidate_output = Path(directory) / "candidate" / "candidate.json"
        namespace.production = Path(directory) / "production.json"
        namespace.dry_run = flags.get("dry_run", False)
        namespace.promote = flags.get("promote", False)
        namespace.allow_rejection = flags.get("allow_rejection", False)
        namespace.production.write_text('{"marker": "production"}', encoding="utf8")
        return namespace

    def test_a_dry_run_writes_nothing_at_all(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            args = self.arguments(directory, dry_run=True)

            _, output = run(MODULE.write_outputs, args, self.PAYLOAD, {"eligible": True})

            self.assertFalse(args.candidate_output.parent.exists())
            self.assertEqual(
                json.loads(args.production.read_text()), {"marker": "production"}
            )
            self.assertIn("unchanged", output)

    def test_without_promote_only_the_candidate_is_written(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            args = self.arguments(directory)

            _, output = run(MODULE.write_outputs, args, self.PAYLOAD, {"eligible": True})

            self.assertEqual(json.loads(args.candidate_output.read_text()), self.PAYLOAD)
            self.assertEqual(
                json.loads(args.production.read_text()), {"marker": "production"}
            )
            self.assertIn("(candidate)", output)
            self.assertIn("pass --promote to apply an eligible candidate", output)

    def test_promoting_an_eligible_candidate_replaces_production(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            args = self.arguments(directory, promote=True)

            _, output = run(MODULE.write_outputs, args, self.PAYLOAD, {"eligible": True})

            self.assertEqual(json.loads(args.production.read_text()), self.PAYLOAD)
            self.assertEqual(json.loads(args.candidate_output.read_text()), self.PAYLOAD)
            self.assertIn("(promoted)", output)

    def test_promoting_a_rejected_candidate_fails_and_keeps_production(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            args = self.arguments(directory, promote=True)

            with (
                contextlib.redirect_stdout(io.StringIO()),
                self.assertRaisesRegex(SystemExit, "production was not changed: gates failed"),
            ):
                MODULE.write_outputs(args, self.PAYLOAD, {"eligible": False})

            self.assertEqual(
                json.loads(args.production.read_text()), {"marker": "production"}
            )
            # The rejected candidate is still kept for inspection.
            self.assertEqual(json.loads(args.candidate_output.read_text()), self.PAYLOAD)

    def test_allow_rejection_turns_that_failure_into_a_successful_exit(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            args = self.arguments(directory, promote=True, allow_rejection=True)

            _, output = run(MODULE.write_outputs, args, self.PAYLOAD, {"eligible": False})

            self.assertIn("production was not changed: gates failed", output)
            self.assertEqual(
                json.loads(args.production.read_text()), {"marker": "production"}
            )


def synthetic_stops(path: Path) -> None:
    """A local cache of 11 months with three trains' worth of daily journeys."""
    rng = random.Random(11)
    con = duckdb.connect(str(path))
    SOURCES.create_window_tables(con)
    con.execute("UPDATE cache_meta SET schema_version = ?", [SOURCES.LOCAL_CACHE_SCHEMA_VERSION])
    rows = []
    gaps = (7, 11, 16, 25)
    feeder_delays = (0, 0, 1, 2, 4, 8, 15, 25)
    connector_delays = (0, 0, 1, 3, 6)
    destination_delays = (0, 1, 2, 4, 7, 12, 20)
    for month in MONTHS:
        for day in range(1, 21):
            for pair, gap in enumerate(gaps):
                start = datetime.fromisoformat(f"{month}-{day:02d} {7 + pair * 2:02d}:00:00")
                feeder_delay = rng.choice(feeder_delays)
                cancelled = rng.random() < 0.03
                feeder_ride = f"F{pair}-{month}-{day}"
                connector_ride = f"C{pair}-{month}-{day}"
                depart = start + timedelta(minutes=gap)
                connector_delay = rng.choice(connector_delays)
                rows.append((
                    "8000105", "ICE", f"10{pair}", feeder_delay, feeder_delay, cancelled,
                    feeder_ride, 2, start, start + timedelta(minutes=1),
                    start + timedelta(minutes=feeder_delay),
                    start + timedelta(minutes=1 + feeder_delay), month,
                ))
                rows.append((
                    "8000105", "ICE", f"20{pair}", 0, connector_delay, False,
                    connector_ride, 1, depart - timedelta(minutes=1), depart,
                    depart - timedelta(minutes=1),
                    depart + timedelta(minutes=connector_delay), month,
                ))
                for seq, eva, offset in ((2, "8000207", 45), (3, "8000261", 105)):
                    delay = rng.choice(destination_delays)
                    planned = depart + timedelta(minutes=offset)
                    rows.append((
                        eva, "ICE", f"20{pair}", delay, delay, False, connector_ride,
                        seq, planned, planned + timedelta(minutes=1),
                        planned + timedelta(minutes=delay),
                        planned + timedelta(minutes=1 + delay), month,
                    ))
    con.executemany("INSERT INTO stops VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
    for month in MONTHS:
        count, row_hash = SOURCES.cache_month_fingerprint(con, month)
        con.execute(
            "INSERT INTO cache_sources VALUES (?, ?, ?, 10, ?, ?, ?)",
            [month, f"rev-{month}", "a" * 64, "a" * 64, count, row_hash],
        )
    con.execute("CHECKPOINT")
    con.close()


class FitEndToEndTest(unittest.TestCase):
    """A real, tiny fit through main(): features, rows, trees, gates, files."""

    @classmethod
    def setUpClass(cls) -> None:
        cls.threads = threadpool_limits(limits=1)
        cls.directory = tempfile.TemporaryDirectory()
        cls.template = Path(cls.directory.name) / "template.duckdb"
        synthetic_stops(cls.template)

    @classmethod
    def tearDownClass(cls) -> None:
        cls.threads.restore_original_limits()
        cls.directory.cleanup()

    def setUp(self) -> None:
        self.work = tempfile.TemporaryDirectory()
        self.addCleanup(self.work.cleanup)
        root = Path(self.work.name)
        self.cache = root / "window.duckdb"
        shutil.copy(self.template, self.cache)
        self.candidate = root / "out" / "candidate.json"
        self.production = root / "production.json"
        self.production.write_text(json.dumps(constant_model()), encoding="utf8")

    def fit(self, *extra: str) -> str:
        arguments = [
            "fit-verbindungs-score.py",
            "--cache", str(self.cache),
            "--no-previous-year",
            "--through", "2026-09",
            "--candidate-output", str(self.candidate),
            "--production", str(self.production),
            *extra,
        ]
        buffer = io.StringIO()
        original = (
            FEATURES.MIN_OBSERVATIONS,
            FEATURES.HUB_MIN_LONG_DISTANCE_STOPS,
        )
        FEATURES.MIN_OBSERVATIONS = 1
        FEATURES.HUB_MIN_LONG_DISTANCE_STOPS = 1
        try:
            with (
                patch.object(MODULE, "require_guarded_run"),
                patch.object(MODULE, "datetime", FixedNow),
                patch.object(sys, "argv", arguments),
                contextlib.redirect_stdout(buffer),
            ):
                MODULE.main()
        finally:
            (
                FEATURES.MIN_OBSERVATIONS,
                FEATURES.HUB_MIN_LONG_DISTANCE_STOPS,
            ) = original
        return buffer.getvalue()

    def test_fit_writes_a_verified_candidate_and_leaves_production_alone(self) -> None:
        production_bytes = self.production.read_bytes()

        output = self.fit()

        artifact = json.loads(self.candidate.read_text(encoding="utf8"))
        self.assertEqual(self.production.read_bytes(), production_bytes)
        self.assertIn("unchanged (pass --promote", output)
        self.assertIn("Promotion gates", output)
        self.assertEqual(artifact["von"], "2026-01")
        self.assertEqual(artifact["bis"], "2026-07")
        self.assertEqual(artifact["zurueckgehalten"], ["2026-08", "2026-09"])
        self.assertEqual(artifact["mindestUmstiegMinuten"], MODULE.MIN_TRANSFER_MINUTES)
        self.assertGreater(artifact["trainingszeilen"], 100)
        self.assertGreater(artifact["testzeilen"], 20)
        self.assertGreater(artifact["ankunftstrainingszeilen"], 100)
        self.assertEqual(artifact["umstieg"]["merkmale"], list(MODULE.TRANSFER_FEATURES))
        self.assertEqual(artifact["ankunft"]["merkmale"], list(MODULE.ARRIVAL_FEATURES))
        self.assertGreater(len(artifact["umstieg"]["baeume"]), 0)
        self.assertNotIn("korrektur", artifact)
        self.assertNotIn("kalibrierungsmonate", artifact)

        # Provenance: every loaded month pinned, hash matches what the app reads.
        self.assertTrue(artifact["manifest"]["data"]["pinned"])
        self.assertEqual(
            [item["month"] for item in artifact["manifest"]["data"]["files"]],
            [f"2026-{month:02d}" for month in range(1, 10)],
        )
        self.assertTrue(MODULE.verify_model_hash(artifact))

        # The reported figures are the ones of the shipped (serialized) trees.
        self.assertAlmostEqual(
            artifact["kalibrierungsfehler"],
            MODULE.weighted_calibration_gap(artifact["kalibrierung"]),
            places=2,
        )
        self.assertEqual(
            set(artifact["qualitaet"]), {"brier", "logLoss", "rocAuc"}
        )
        gate_names = {gate["name"] for gate in artifact["promotion"]["gates"]}
        required_gates = {
            "pinned-data", "brier-regression", "artifact-size", "direct-arrival-brier",
        }
        self.assertLessEqual(required_gates, gate_names)
        self.assertEqual(artifact["promotion"]["evaluationProtocol"], "same-holdout")
        size_gate = next(
            gate for gate in artifact["promotion"]["gates"] if gate["name"] == "artifact-size"
        )
        self.assertTrue(size_gate["passed"])

    def test_the_same_inputs_give_the_same_candidate_bytes(self) -> None:
        self.fit()
        first = self.candidate.read_bytes()
        self.candidate.unlink()

        self.fit()

        self.assertEqual(self.candidate.read_bytes(), first)

    def test_recent_calibration_learns_and_records_a_correction(self) -> None:
        self.fit("--calibration", "recent")

        artifact = json.loads(self.candidate.read_text(encoding="utf8"))
        self.assertEqual(artifact["bis"], "2026-05")
        self.assertEqual(artifact["kalibrierungsmonate"], ["2026-06", "2026-07"])
        self.assertEqual(artifact["zurueckgehalten"], ["2026-08", "2026-09"])
        for name in ("umstieg", "ankunft"):
            self.assertGreater(artifact["korrektur"][name]["skalierung"], 0)
            self.assertIsInstance(artifact["korrektur"][name]["verschiebung"], float)
        self.assertTrue(MODULE.verify_model_hash(artifact))
        months = [item["month"] for item in artifact["manifest"]["data"]["files"]]
        self.assertEqual(months, [f"2026-{month:02d}" for month in range(1, 10)])

    def test_dry_run_prints_the_gates_but_writes_no_candidate(self) -> None:
        output = self.fit("--dry-run")

        self.assertIn("Promotion gates", output)
        self.assertFalse(self.candidate.exists())
        self.assertFalse(self.candidate.parent.exists())

    def test_promote_changes_production_exactly_when_every_gate_passes(self) -> None:
        before = self.production.read_bytes()
        # The fit is deterministic, so a first run without --promote tells
        # whether the gates pass before the same run is repeated with it.
        self.fit()
        eligible = json.loads(self.candidate.read_text(encoding="utf8"))[
            "promotion"
        ]["eligible"]
        self.candidate.unlink()
        self.assertEqual(self.production.read_bytes(), before)

        if eligible:
            output = self.fit("--promote")
            self.assertEqual(self.production.read_bytes(), self.candidate.read_bytes())
            self.assertIn("(promoted)", output)
        else:
            with self.assertRaises(SystemExit) as stop:
                self.fit("--promote")
            self.assertEqual(self.production.read_bytes(), before)
            self.assertIn("gates failed", str(stop.exception))

    def test_allow_rejection_never_turns_a_failed_gate_into_a_promotion(self) -> None:
        before = self.production.read_bytes()

        output = self.fit("--promote", "--allow-rejection")

        artifact = json.loads(self.candidate.read_text(encoding="utf8"))
        if artifact["promotion"]["eligible"]:
            self.assertEqual(self.production.read_bytes(), self.candidate.read_bytes())
        else:
            self.assertEqual(self.production.read_bytes(), before)
            self.assertIn("gates failed", output)

    def test_a_production_baseline_with_another_transfer_assumption_stops_the_run(
        self,
    ) -> None:
        baseline = constant_model()
        baseline["mindestUmstiegMinuten"] = 9
        self.production.write_text(json.dumps(baseline), encoding="utf8")

        with self.assertRaisesRegex(SystemExit, "different minimum transfer"):
            self.fit()

        self.assertFalse(self.candidate.exists())

    def test_a_longer_minimum_transfer_is_recorded_and_changes_the_fit(self) -> None:
        baseline = constant_model()
        baseline["mindestUmstiegMinuten"] = 8
        self.production.write_text(json.dumps(baseline), encoding="utf8")

        self.fit("--min-transfer", "8")

        artifact = json.loads(self.candidate.read_text(encoding="utf8"))
        self.assertEqual(artifact["mindestUmstiegMinuten"], 8)


if __name__ == "__main__":
    unittest.main()
