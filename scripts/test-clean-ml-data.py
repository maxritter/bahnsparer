import contextlib
import importlib.util
import io
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name("clean-ml-data.py")
SPEC = importlib.util.spec_from_file_location("clean_ml_data", SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f"cannot load {SCRIPT}")
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class CapturedExit:
    """Context manager that records a SystemExit raised inside it instead of propagating."""

    def __init__(self) -> None:
        self.raised = False
        self.code = None

    def __enter__(self) -> "CapturedExit":
        return self

    def __exit__(self, exc_type, exc, _traceback) -> bool:
        if exc_type is not None and issubclass(exc_type, SystemExit):
            self.raised = True
            self.code = exc.code
            return True
        return False


class CleanMlDataTest(unittest.TestCase):
    def test_only_allowlisted_direct_children_can_be_selected(self) -> None:
        selected = dict(MODULE.selected_targets(["cache", "runs"]))
        self.assertEqual(set(selected), {"cache", "runs"})
        self.assertEqual(selected["cache"][0].parent, MODULE.ML_ROOT)

    def test_all_expands_once(self) -> None:
        selected = MODULE.selected_targets(["all"])
        self.assertEqual([name for name, _paths in selected], ["cache", "runs", "sources"])


class FakeRepository(unittest.TestCase):
    """Point the script at a throw-away ml/ tree so nothing real can be touched."""

    def setUp(self) -> None:
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name).resolve()
        self.ml = self.root / "ml"
        self.ml.mkdir()
        (self.ml / "README.md").write_text("marker", encoding="utf8")
        targets = {
            "cache": self.ml / "cache",
            "runs": self.ml / "runs",
            "sources": self.ml / "data",
            "bahn-vorhersage-2024": self.ml / "data" / "bahn-vorhersage" / "2024",
        }
        for patcher in (
            patch.object(MODULE, "ML_ROOT", self.ml),
            patch.object(MODULE, "TARGETS", targets),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def write(self, relative: str, content: str = "x" * 10) -> Path:
        path = self.ml / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(content, encoding="utf8")
        return path

    def run_main(self, *arguments: str) -> tuple[str, str | None]:
        """Run main(); return stdout and the SystemExit message, if any."""
        output = io.StringIO()
        caught = CapturedExit()
        with patch.object(sys, "argv", ["clean-ml-data.py", *arguments]):
            with contextlib.redirect_stdout(output), caught:
                MODULE.main()
        return output.getvalue(), str(caught.code) if caught.raised else None


class SizeBytesTest(FakeRepository):
    def test_missing_path_is_zero(self) -> None:
        self.assertEqual(MODULE.size_bytes(self.ml / "absent"), 0)

    def test_single_file_reports_its_own_size(self) -> None:
        self.assertEqual(MODULE.size_bytes(self.write("one.bin", "12345")), 5)

    def test_directory_sums_nested_files_and_ignores_symlinks(self) -> None:
        self.write("cache/a.bin", "1234")
        self.write("cache/deep/b.bin", "123456")
        outside = self.write("elsewhere/huge.bin", "x" * 1000)
        (self.ml / "cache" / "link.bin").symlink_to(outside)
        self.assertEqual(MODULE.size_bytes(self.ml / "cache"), 10)


class SelectedTargetsTest(FakeRepository):
    def test_duplicates_collapse_to_one_entry_in_first_seen_order(self) -> None:
        names = [name for name, _paths in MODULE.selected_targets(["runs", "cache", "runs"])]
        self.assertEqual(names, ["runs", "cache"])

    def test_december_scope_matches_only_that_months_parquets_sorted(self) -> None:
        folder = "data/bahn-vorhersage/2025"
        later = self.write(f"{folder}/2025-12-20.parquet")
        earlier = self.write(f"{folder}/2025-12-03.parquet")
        self.write(f"{folder}/2025-11-30.parquet")
        self.write(f"{folder}/2025-12-03.csv")
        ((name, paths),) = MODULE.selected_targets([MODULE.DECEMBER_2025])
        self.assertEqual(name, MODULE.DECEMBER_2025)
        self.assertEqual(paths, [earlier, later])

    def test_december_scope_with_no_files_selects_nothing(self) -> None:
        self.assertEqual(
            MODULE.selected_targets([MODULE.DECEMBER_2025]), [(MODULE.DECEMBER_2025, [])]
        )

    def test_symlinked_target_is_refused(self) -> None:
        outside = self.root / "outside"
        outside.mkdir()
        (self.ml / "cache").symlink_to(outside)
        with self.assertRaisesRegex(ValueError, "refusing unsafe ML cleanup target"):
            MODULE.selected_targets(["cache"])

    def test_target_resolving_to_the_ml_root_is_refused(self) -> None:
        with patch.object(MODULE, "TARGETS", {"cache": self.ml / "."}):
            with self.assertRaisesRegex(ValueError, "refusing unsafe"):
                MODULE.selected_targets(["cache"])

    def test_target_escaping_the_ml_root_is_refused(self) -> None:
        with patch.object(MODULE, "TARGETS", {"cache": self.ml / ".." / "elsewhere"}):
            with self.assertRaisesRegex(ValueError, "refusing unsafe"):
                MODULE.selected_targets(["cache"])

    def test_symlinked_december_parquet_is_refused(self) -> None:
        folder = self.ml / "data" / "bahn-vorhersage" / "2025"
        folder.mkdir(parents=True)
        secret = self.root / "secret.parquet"
        secret.write_text("keep me", encoding="utf8")
        (folder / "2025-12-01.parquet").symlink_to(secret)
        with self.assertRaisesRegex(ValueError, "refusing unsafe"):
            MODULE.selected_targets([MODULE.DECEMBER_2025])


class MainTest(FakeRepository):
    def test_dry_run_reports_sizes_and_deletes_nothing(self) -> None:
        kept = self.write("cache/model.bin", "x" * 2048)
        output, message = self.run_main("cache", "runs")
        self.assertIsNone(message)
        self.assertTrue(kept.exists())
        self.assertIn("cache: 1 target(s), 0.00 GiB", output)
        self.assertIn(f"  {self.ml / 'cache'}", output)
        self.assertIn("runs: 1 target(s)", output)
        self.assertIn("dry run; pass --apply to remove exactly these paths", output)
        self.assertNotIn("removed", output)

    def test_apply_removes_only_the_selected_scope(self) -> None:
        cache_file = self.write("cache/a/model.bin")
        run_file = self.write("runs/run.json")
        source = self.write("data/bahn-vorhersage/2025/2025-01-01.parquet")
        output, message = self.run_main("cache", "--apply")
        self.assertIsNone(message)
        self.assertFalse((self.ml / "cache").exists())
        self.assertTrue(run_file.exists())
        self.assertTrue(source.exists())
        self.assertFalse(cache_file.exists())
        self.assertIn("removed cache: 1 target(s)", output)
        self.assertNotIn("dry run", output)

    def test_apply_with_all_clears_cache_runs_and_sources_but_keeps_the_marker(self) -> None:
        self.write("cache/a.bin")
        self.write("runs/b.json")
        self.write("data/c.parquet")
        output, _message = self.run_main("all", "--apply")
        for name in ("cache", "runs", "data"):
            self.assertFalse((self.ml / name).exists(), name)
        self.assertTrue((self.ml / "README.md").is_file())
        self.assertIn("removed sources: 1 target(s)", output)

    def test_apply_unlinks_individual_december_files_and_tolerates_missing_targets(self) -> None:
        folder = "data/bahn-vorhersage/2025"
        december = self.write(f"{folder}/2025-12-05.parquet")
        november = self.write(f"{folder}/2025-11-05.parquet")
        output, message = self.run_main(MODULE.DECEMBER_2025, "runs", "--apply")
        self.assertIsNone(message)
        self.assertFalse(december.exists())
        self.assertTrue(november.exists())
        self.assertIn(f"removed {MODULE.DECEMBER_2025}: 1 target(s)", output)
        self.assertIn("removed runs: 1 target(s)", output)

    def test_refuses_without_the_repository_marker(self) -> None:
        (self.ml / "README.md").unlink()
        victim = self.write("cache/keep.bin")
        output, message = self.run_main("cache", "--apply")
        self.assertIn("refusing cleanup without repository marker", message)
        self.assertTrue(victim.exists())
        self.assertEqual(output, "")

    def test_unsafe_target_aborts_before_anything_is_removed(self) -> None:
        outside = self.root / "outside"
        outside.mkdir()
        (outside / "important.txt").write_text("keep", encoding="utf8")
        (self.ml / "runs").symlink_to(outside)
        survivor = self.write("cache/keep.bin")
        output, message = self.run_main("cache", "runs", "--apply")
        self.assertIn("refusing unsafe ML cleanup target", message)
        self.assertTrue(survivor.exists())
        self.assertTrue((outside / "important.txt").exists())
        self.assertEqual(output, "")

    def test_unknown_scope_and_missing_scope_are_rejected_by_the_parser(self) -> None:
        for arguments in (("/", "--apply"), ("../ml",), ("--apply",)):
            with self.subTest(arguments=arguments), contextlib.redirect_stderr(io.StringIO()):
                _output, message = self.run_main(*arguments)
                self.assertEqual(message, "2")


if __name__ == "__main__":
    unittest.main()
