"""Metadata contract tests using isolated copies of small shipped artifacts."""

import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent.parent
SCRIPT = ROOT / 'scripts/check-model-refresh.py'
SPEC = importlib.util.spec_from_file_location('check_model_refresh', SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class ModelRefreshTest(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.registry = json.loads((ROOT / 'docs/model-refresh-surfaces.json').read_text())
        paths = ['docs/model-refresh-surfaces.json', 'scripts/generate-model-facts.py']
        paths += [entry['path'] for entry in self.registry['statistics']]
        paths += self.registry['models'] + self.registry['facts'] + self.registry['currentPageDates']
        paths += [str(path.relative_to(ROOT)) for path in ROOT.glob(self.registry['stationDetails'])]
        for relative in paths:
            target = self.root / relative
            target.parent.mkdir(parents=True, exist_ok=True)
            shutil.copyfile(ROOT / relative, target)
        self.through = json.loads((self.root / 'app/src/data/delays.json').read_text())['bis']

    def edit(self, relative, callback):
        path = self.root / relative
        payload = json.loads(path.read_text())
        callback(payload)
        path.write_text(json.dumps(payload))

    def errors(self, through=None):
        return MODULE.inspect(self.root, through)[2]

    def run_check(self, *arguments):
        return subprocess.run([sys.executable, str(SCRIPT), '--root', str(self.root),
                               *arguments], capture_output=True, text=True)

    def test_write_then_read_is_idempotent_and_historical_training_is_preserved(self):
        arguments = ['--through', self.through, '--reviewed-on', '2026-10-19']
        first = self.run_check(*arguments, '--write')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        status_path = self.root / self.registry['generatedStatus']
        original = status_path.read_bytes()
        verified = self.run_check(*arguments)
        self.assertEqual(verified.returncode, 0, verified.stdout + verified.stderr)
        self.assertEqual(status_path.read_bytes(), original)
        for relative in self.registry['models']:
            self.assertEqual((self.root / relative).read_bytes(), (ROOT / relative).read_bytes())

    def test_wrong_expected_month_fails_without_writing_or_relabelling_models(self):
        result = self.run_check('--through', '2099-12', '--write')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('expected 2099-12', result.stdout)
        self.assertFalse((self.root / self.registry['generatedStatus']).exists())

    def test_revision_schema_and_month_must_agree_across_all_copies(self):
        for key, value in [('sourceRevision', 'wrong'), ('sourceSchemaVersion', -1), ('bis', '2099-12')]:
            with self.subTest(key=key):
                relative = 'site/src/data/rail-data.json'
                self.edit(relative, lambda data: data['metadata'].__setitem__(key, value))
                self.assertTrue(any('period/source revision differs' in error for error in self.errors()))
                shutil.copyfile(ROOT / relative, self.root / relative)

    def test_recent_window_inclusive_date_and_length_are_checked(self):
        relative = 'site/src/data/rail-data.json'
        self.edit(relative, lambda data: data['metadata'].update(recentTo='2099-12-31', recentDays=-1))
        errors = self.errors()
        self.assertTrue(any('inclusive end' in error for error in errors))
        self.assertTrue(any('window length' in error for error in errors))

    def test_missing_and_duplicate_station_details_are_detected(self):
        shards = sorted(self.root.glob(self.registry['stationDetails']))
        station, detail = next(iter(json.loads(shards[0].read_text()).items()))
        other = json.loads(shards[1].read_text())
        other[station] = detail
        shards[1].write_text(json.dumps(other))
        self.assertTrue(any('duplicate station detail' in error for error in self.errors()))
        shards[0].unlink()
        self.assertTrue(any('detail/index mismatch' in error for error in self.errors()))

    def test_packed_station_index_cannot_hide_a_broken_train_reference(self):
        def break_reference(data):
            data['trainKeys'] = ['ice-10']
            for station in data['stations']:
                station['trains'] = []
            data['stations'][0]['trains'] = [99]
        self.edit('site/src/data/rail-stations.json', break_reference)
        self.assertTrue(any('invalid train reference' in error for error in self.errors()))

    def test_public_facts_cannot_drift_from_actual_model(self):
        self.edit('site/src/data/model-facts.json',
                  lambda data: data['reliability'].__setitem__('brier', 999))
        self.assertTrue(any('model facts differ' in error for error in self.errors()))

    def test_report_detects_changed_artifact_bytes_even_when_periods_match(self):
        first = self.run_check('--write')
        self.assertEqual(first.returncode, 0, first.stdout + first.stderr)
        shard = next(self.root.glob(self.registry['stationDetails']))
        shard.write_text(shard.read_text() + '\n')
        result = self.run_check()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('generated monthly status is stale', result.stdout)


if __name__ == '__main__':
    unittest.main()
