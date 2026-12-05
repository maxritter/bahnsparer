import importlib.util
import sys
import unittest
from pathlib import Path

SCRIPT = Path(__file__).with_name("clean-ml-data.py")
SPEC = importlib.util.spec_from_file_location("clean_ml_data", SCRIPT)
assert SPEC and SPEC.loader
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class CleanMlDataTest(unittest.TestCase):
    def test_only_allowlisted_direct_children_can_be_selected(self) -> None:
        selected = dict(MODULE.selected_targets(["cache", "runs"]))
        self.assertEqual(set(selected), {"cache", "runs"})
        self.assertEqual(selected["cache"][0].parent, MODULE.ML_ROOT)

    def test_all_expands_once(self) -> None:
        selected = MODULE.selected_targets(["all"])
        self.assertEqual([name for name, _paths in selected], ["cache", "runs", "sources"])


if __name__ == "__main__":
    unittest.main()
