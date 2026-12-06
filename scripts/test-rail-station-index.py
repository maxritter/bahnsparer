"""Tests for scripts/rail_station_index.py, the lossless station-index packer."""

import contextlib
import copy
import importlib.util
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).with_name('rail_station_index.py')
SPEC = importlib.util.spec_from_file_location('rail_station_index_under_test', SCRIPT)
if SPEC is None or SPEC.loader is None:
    raise ImportError(f'cannot load {SCRIPT}')
MODULE = importlib.util.module_from_spec(SPEC)
sys.modules[SPEC.name] = MODULE
SPEC.loader.exec_module(MODULE)


class CapturedExit:
    """Context manager that records a SystemExit raised inside it instead of propagating."""

    def __init__(self):
        self.code = None

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, _traceback):
        if exc_type is not None and issubclass(exc_type, SystemExit):
            self.code = exc.code
            return True
        return False


def sample_index():
    return {
        'metadata': {'bis': '2026-09', 'license': 'CC BY 4.0'},
        'stations': [
            {
                'slug': 'berlin-hbf', 'name': 'Berlin Hbf', 'punctuality': 71,
                'trains': ['ice-10', 'ic-42', 'ice-10'],
            },
            {
                'slug': 'koeln-hbf', 'name': 'Köln Hbf', 'punctuality': 55,
                'trains': ['ic-42', 'ec-7'],
            },
            {'slug': 'kleinbardorf', 'name': 'Kleinbardorf', 'punctuality': 90, 'trains': []},
        ],
    }


def unpack(packed):
    return {
        'metadata': packed['metadata'],
        'stations': [
            {**station, 'trains': [packed['trainKeys'][index] for index in station['trains']]}
            for station in packed['stations']
        ],
    }


class PackStationIndexTest(unittest.TestCase):
    def test_train_keys_are_sorted_unique_and_stations_point_at_them(self):
        packed = MODULE.pack_station_index(sample_index())
        self.assertEqual(packed['trainKeys'], ['ec-7', 'ic-42', 'ice-10'])
        self.assertEqual(packed['stations'][0]['trains'], [2, 1, 2])
        self.assertEqual(packed['stations'][1]['trains'], [1, 0])
        self.assertEqual(packed['stations'][2]['trains'], [])

    def test_every_other_station_field_and_the_metadata_survive(self):
        original = sample_index()
        packed = MODULE.pack_station_index(original)
        self.assertEqual(packed['metadata'], original['metadata'])
        for before, after in zip(original['stations'], packed['stations']):
            self.assertEqual(
                {k: v for k, v in after.items() if k != 'trains'},
                {k: v for k, v in before.items() if k != 'trains'},
            )
        self.assertEqual(unpack(packed), original)

    def test_packing_does_not_mutate_its_input(self):
        original = sample_index()
        snapshot = copy.deepcopy(original)
        MODULE.pack_station_index(original)
        self.assertEqual(original, snapshot)

    def test_already_packed_index_is_refused(self):
        packed = MODULE.pack_station_index(sample_index())
        with self.assertRaisesRegex(ValueError, 'already packed'):
            MODULE.pack_station_index(packed)

    def test_empty_station_list_packs_to_an_empty_key_table(self):
        packed = MODULE.pack_station_index({'metadata': {}, 'stations': []})
        self.assertEqual(packed, {'metadata': {}, 'trainKeys': [], 'stations': []})


class CommandLineTest(unittest.TestCase):
    def run_cli(self, *argv):
        output, errors = io.StringIO(), io.StringIO()
        caught = CapturedExit()
        with patch.object(sys, 'argv', ['rail_station_index.py', *argv]), \
                contextlib.redirect_stdout(output), contextlib.redirect_stderr(errors), caught:
            MODULE.main()
        return caught.code, output.getvalue(), errors.getvalue()

    def write_index(self, directory, payload=None):
        path = Path(directory) / 'rail-stations.json'
        path.write_text(json.dumps(payload or sample_index(), ensure_ascii=False), encoding='utf8')
        return path

    def test_dry_run_reports_sizes_and_leaves_the_file_alone(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = self.write_index(temporary)
            before = path.read_bytes()
            code, text, _ = self.run_cli(str(path))
            self.assertIsNone(code)
            self.assertEqual(path.read_bytes(), before)
        self.assertIn(str(path), text)
        self.assertIn(f'{len(before)} -> ', text)
        self.assertIn('3 stations, all ordered train associations retained', text)

    def test_write_replaces_the_file_with_compact_packed_json(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = self.write_index(temporary)
            original = json.loads(path.read_text(encoding='utf8'))
            code, text, _ = self.run_cli(str(path), '--write')
            self.assertIsNone(code)
            written = path.read_text(encoding='utf8')
            packed = json.loads(written)
            self.assertEqual(unpack(packed), original)
            self.assertEqual(written, json.dumps(packed, ensure_ascii=False, separators=(',', ':')))
            self.assertNotIn('\n', written)
            # Non-ASCII text is kept as text, not escaped.
            self.assertIn('Köln Hbf', written)
            self.assertIn(f'-> {len(written.encode())} bytes', text)

    def test_written_file_cannot_be_packed_a_second_time(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = self.write_index(temporary)
            self.run_cli(str(path), '--write')
            with patch.object(sys, 'argv', ['rail_station_index.py', str(path)]):
                with self.assertRaisesRegex(ValueError, 'already packed'):
                    MODULE.main()

    def test_index_over_four_megabytes_is_refused_without_reading_it(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'big.json'
            path.write_bytes(b' ' * 4_000_001)
            code, text, errors = self.run_cli(str(path), '--write')
            self.assertEqual(code, 2)
            self.assertEqual(text, '')
            self.assertIn('refuses an index larger than 4 MB', errors)
            self.assertEqual(path.stat().st_size, 4_000_001)

    def test_index_of_exactly_four_megabytes_is_still_processed(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'edge.json'
            body = json.dumps({'metadata': {}, 'stations': []})
            path.write_text(body + ' ' * (4_000_000 - len(body)))
            self.assertEqual(path.stat().st_size, 4_000_000)
            code, text, _ = self.run_cli(str(path))
            self.assertIsNone(code)
            self.assertIn('0 stations', text)

    def test_lossy_packing_is_detected_and_nothing_is_written(self):
        real = MODULE.pack_station_index

        def dropping(station_data):
            packed = real(station_data)
            packed['stations'][0]['trains'] = packed['stations'][0]['trains'][:-1]
            return packed

        with tempfile.TemporaryDirectory() as temporary:
            path = self.write_index(temporary)
            before = path.read_bytes()
            with patch.object(MODULE, 'pack_station_index', dropping):
                with patch.object(sys, 'argv', ['rail_station_index.py', str(path), '--write']):
                    with self.assertRaisesRegex(ValueError, 'did not round-trip'):
                        MODULE.main()
            self.assertEqual(path.read_bytes(), before)

    def test_missing_index_argument_and_missing_file_fail(self):
        code, _, errors = self.run_cli()
        self.assertEqual(code, 2)
        self.assertIn('index', errors)
        with patch.object(sys, 'argv', ['rail_station_index.py', '/nonexistent/rail.json']):
            with self.assertRaises(FileNotFoundError):
                MODULE.main()


if __name__ == '__main__':
    unittest.main()
