import importlib.util
import argparse
import ast
from contextlib import redirect_stdout
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from datetime import datetime
from types import SimpleNamespace
import unittest
from unittest.mock import patch

DIRECTORY = Path(__file__).resolve().parent
sys.path.insert(0, str(DIRECTORY))
import ml_resources as RESOURCES

SPEC = importlib.util.spec_from_file_location('ml_safe_run', DIRECTORY / 'ml-safe-run.py')
RUNNER = importlib.util.module_from_spec(SPEC)
assert SPEC and SPEC.loader
SPEC.loader.exec_module(RUNNER)


class ResourceSafetyTest(unittest.TestCase):
    def test_all_heavy_entry_points_check_approval_before_other_work(self):
        for filename in RUNNER.JOBS.values():
            module = ast.parse((DIRECTORY / filename).read_text())
            main = next(node for node in module.body if isinstance(node, ast.FunctionDef) and node.name == 'main')
            first = main.body[0]
            self.assertIsInstance(first, ast.Expr, filename)
            self.assertIsInstance(first.value, ast.Call, filename)
            function = first.value.func
            self.assertEqual(function.attr if isinstance(function, ast.Attribute) else function.id,
                             'require_guarded_run', filename)

    def test_machine_lock_rejects_a_second_owner(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'ml.lock'
            with RUNNER.machine_lock(path):
                with self.assertRaises(BlockingIOError):
                    with RUNNER.machine_lock(path):
                        self.fail('a second owner acquired the ML lock')

    def test_table_help_exits_without_starting_any_data_work(self):
        module = ast.parse((DIRECTORY / 'build-delay-table.py').read_text())
        main = next(node for node in module.body if isinstance(node, ast.FunctionDef) and node.name == 'main')
        namespace = {'require_guarded_run': RESOURCES.require_guarded_run,
                     'argparse': argparse, '__doc__': 'Delay data CLI'}
        exec(compile(ast.Module(body=[main], type_ignores=[]), 'table-help-test', 'exec'), namespace)
        for flag in ('--help', '-h'):
            with self.subTest(flag=flag), patch.object(sys, 'platform', 'darwin'), \
                    patch.object(sys, 'argv', ['build-delay-table.py', flag]), \
                    redirect_stdout(io.StringIO()):
                with self.assertRaises(SystemExit) as error:
                    namespace['main']()
                self.assertEqual(error.exception.code, 0)

    def test_staged_data_outputs_are_all_outside_production(self):
        module = ast.parse((DIRECTORY / 'build-delay-table.py').read_text())
        names = {'OUTPUT_ROOT', 'OUT', 'SITE_OUT', 'SITE_STATIONS_OUT',
                 'SITE_STATION_DETAILS_OUT', 'SITE_STOPS_OUT'}
        assignments = [node for node in module.body if isinstance(node, ast.Assign)
                       and any(isinstance(target, ast.Name) and target.id in names
                               for target in node.targets)]
        with tempfile.TemporaryDirectory() as temporary, patch.dict(
                os.environ, {'DELAY_TABLE_OUTPUT_ROOT': temporary}):
            namespace = {'os': os, 'Path': Path, '__file__': str(DIRECTORY / 'build-delay-table.py')}
            exec(compile(ast.Module(body=assignments, type_ignores=[]),
                         'staged-output-test', 'exec'), namespace)
            self.assertEqual(namespace['OUT'], Path(temporary) / 'app/src/data/delays.json')
            for name in names - {'OUTPUT_ROOT'}:
                self.assertTrue(namespace[name].is_relative_to(Path(temporary)), name)
            self.assertEqual(list(Path(temporary).iterdir()), [])

    def test_direct_mac_entry_point_and_dry_run_require_a_live_supervisor(self):
        with patch.object(sys, 'platform', 'darwin'), patch.dict(os.environ, {}, clear=True):
            for argv in (['fit.py'], ['fit.py', '--dry-run']):
                with self.subTest(argv=argv), patch.object(sys, 'argv', argv):
                    with self.assertRaisesRegex(SystemExit, 'fresh approval'):
                        RESOURCES.require_guarded_run()

    def test_thread_settings_cannot_inherit_an_unbounded_shell_default(self):
        with tempfile.TemporaryDirectory() as spill_dir:
            with patch.dict(os.environ, {'OMP_NUM_THREADS': '64', 'OPENBLAS_NUM_THREADS': '64'}):
                environment = RESOURCES.supervised_environment(spill_dir)
        self.assertEqual(environment['OMP_NUM_THREADS'], '2')
        self.assertEqual(environment['OPENBLAS_NUM_THREADS'], '2')
        self.assertEqual(environment['DELAY_TABLE_MEMORY_LIMIT'], '1GB')
        self.assertEqual(environment['BAHNSPARER_ML_SUPERVISOR_PID'], str(os.getpid()))

    def test_local_fit_and_feeder_samples_have_separate_small_caps(self):
        with patch.object(sys, 'platform', 'darwin'):
            self.assertEqual(RESOURCES.sample_cap(4_000_000), 250_000)
            self.assertEqual(RESOURCES.sample_cap(400_000, feeder=True), 20_000)
            self.assertEqual(RESOURCES.sample_cap(5), 5)

    def test_station_partitioning_only_applies_to_conservative_execution(self):
        with patch.object(sys, 'platform', 'darwin'):
            self.assertEqual(RESOURCES.feature_partition_count(), 32)
        with patch.object(sys, 'platform', 'linux'), patch.dict(os.environ, {}, clear=True):
            self.assertEqual(RESOURCES.feature_partition_count(), 1)

    def test_cache_preparation_exits_before_features_or_model_fitting(self):
        module = ast.parse((DIRECTORY / 'fit-verbindungs-score.py').read_text())
        main = next(node for node in module.body if isinstance(node, ast.FunctionDef) and node.name == 'main')
        months = [f'2026-{month:02d}' for month in range(1, 10)]
        sources = {month: SimpleNamespace(revision='revision', sha256='sha') for month in months}
        calls = []

        class Connection:
            def execute(self, query):
                calls.append(query)
                return self

            def fetchall(self):
                return [(month,) for month in months]

            def close(self):
                calls.append('closed')

        def open_cache(*args, **kwargs):
            self.assertFalse(kwargs['read_only'])
            return Connection()

        def forbidden(*args, **kwargs):
            self.fail('cache preparation reached feature assembly or model fitting')

        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary) / 'cache.duckdb'
            cache.touch()
            candidate = Path(temporary) / 'candidate.json'
            namespace = {
                'require_guarded_run': lambda: calls.append('guard'),
                'argparse': argparse, 'Path': Path, 'sys': sys,
                'OUT': Path(temporary) / 'production.json', 'CANDIDATE_OUT': candidate,
                'MIN_TRANSFER_MINUTES': 5, 'open_window': open_cache,
                'cached_sources': lambda *args: sources, 'local_source_cache': lambda *args: False,
                'available_sources': lambda: sources,
                'datetime': SimpleNamespace(now=lambda: datetime(2026, 10, 19)),
                'timetable_change': lambda *args: SimpleNamespace(year=2025),
                'split_months': lambda *args: ([months[:-2]], [], months[-2:]),
                'build_feature_table': forbidden, 'fit_tree': forbidden,
            }
            exec(compile(ast.Module(body=[main], type_ignores=[]), 'cache-preparation-test', 'exec'), namespace)
            with patch.object(sys, 'argv', ['fit.py', '--cache', str(cache), '--prepare-cache-only']), \
                    redirect_stdout(io.StringIO()):
                namespace['main']()
            self.assertEqual(calls[0], 'guard')
            self.assertIn('CHECKPOINT', calls)
            self.assertEqual(calls[-1], 'closed')
            self.assertFalse(candidate.exists())

    def test_vm_stat_requires_every_conservative_headroom_field(self):
        output = ('Mach Virtual Memory Statistics: (page size of 16384 bytes)\n'
                  'Pages free: 100.\nPages inactive: 200.\nPages speculative: 10.\n')
        self.assertEqual(RUNNER.parse_vm_stat(output), 310 * 16384)
        with self.assertRaises(ValueError):
            RUNNER.parse_vm_stat(output.replace('Pages inactive: 200.\n', ''))

    def test_preflight_refuses_low_memory_before_starting_work(self):
        with patch.object(RUNNER, 'memory_snapshot', return_value={
            'totalBytes': 64 * RUNNER.GIB, 'availableBytes': 4 * RUNNER.GIB, 'freePercent': 15,
        }), patch.object(RUNNER, 'process_snapshot', return_value=[]):
            result = RUNNER.preflight()
        self.assertEqual(result['status'], 'blocked')
        self.assertFalse(result['trainingStarted'])
        self.assertTrue(any('memory' in reason for reason in result['reasons']))

    def test_training_build_and_test_workers_are_identified_for_reporting(self):
        for command in ('python scripts/fit-verbindungs-score.py', 'node vitest run',
                        'xcodebuild build', './gradlew assembleDebug', 'npm run build'):
            processes = [{'pid': 987654, 'ppid': 1, 'command': command}]
            self.assertEqual(RUNNER.competing_jobs(processes), [987654])

    def test_idle_xcode_connector_is_not_a_build_but_its_build_child_is(self):
        connector = {'pid': 987654, 'ppid': 1, 'executable': 'node',
                     'command': 'node .codex/run-mcp.mjs xcodebuild'}
        build = {'pid': 987655, 'ppid': 987654, 'executable': 'xcodebuild',
                 'command': '/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild build'}
        self.assertEqual(RUNNER.competing_jobs([connector]), [])
        self.assertEqual(RUNNER.competing_jobs([connector, build]), [987655])

    def test_xcode_executable_paths_with_spaces_remain_blocked(self):
        build = {'pid': 987654, 'ppid': 1, 'executable': 'xcodebuild',
                 'command': '/Applications/Xcode 27.app/Contents/Developer/usr/bin/xcodebuild build'}
        self.assertEqual(RUNNER.competing_jobs([build]), [987654])

    def test_source_readers_and_shell_metadata_do_not_start_heavy_jobs(self):
        for command in (
                'sed -n 1,100p scripts/fit-live-arrival.py',
                'rg playwright test docs',
                'cat docs/ffmpeg.md',
                'zsh -lc "cat scripts/fit-verbindungs-score.py"',
                'python3 -c "print(\'fit-live-arrival.py\')"',
                'node .codex/run-mcp.mjs xcodebuild'):
            with self.subTest(command=command):
                self.assertIsNone(RUNNER.process_job({'command': command}))

    def test_actual_workers_remain_visible_under_common_launchers(self):
        for command in (
                'python3 -u scripts/fit-verbindungs-score.py --cache sample.duckdb',
                'node app/node_modules/.bin/vitest run',
                'node app/node_modules/playwright/cli.js test',
                'node app/node_modules/.bin/vite build',
                'node app/node_modules/typescript/bin/tsc --noEmit',
                '/opt/homebrew/bin/ffmpeg -i input.mp4 output.mp4',
                'sh ./gradlew assembleDebug',
                'swift build'):
            with self.subTest(command=command):
                self.assertIsNotNone(RUNNER.process_job({'command': command}))

    def test_process_budget_and_system_reserve_stop_independently(self):
        healthy = {'availableBytes': 20 * RUNNER.GIB, 'freePercent': 60}
        self.assertIsNone(RUNNER.stop_reason(healthy, RUNNER.GIB))
        self.assertIn('RSS limit', RUNNER.stop_reason(healthy, 4 * RUNNER.GIB))
        self.assertIn('safety floor', RUNNER.stop_reason({
            'availableBytes': 7 * RUNNER.GIB, 'freePercent': 60,
        }, RUNNER.GIB))
        self.assertIn('disk reserve', RUNNER.stop_reason(healthy, RUNNER.GIB, 7 * RUNNER.GIB))

    def test_monitor_failure_terminates_a_tiny_sleeping_process_group(self):
        # This child only sleeps; no ML libraries, data or substantial allocation.
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            original_popen = subprocess.Popen
            children = []

            def remember_child(*args, **kwargs):
                child = original_popen(*args, **kwargs)
                children.append(child)
                return child

            with patch.object(RUNNER.subprocess, 'Popen', side_effect=remember_child), \
                    patch.object(RUNNER, 'memory_snapshot', side_effect=ValueError('sensor unavailable')):
                result = RUNNER.supervise(
                    [sys.executable, '-c', 'import time; time.sleep(30)'], dict(os.environ), report,
                )
            self.assertEqual(result, 1)
            self.assertIsNotNone(children[0].poll())
            self.assertIn('sensor unavailable', json.loads(report.read_text())['stopReason'])

    def test_other_jobs_do_not_abort_a_healthy_stage_or_leak_command_secrets(self):
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            competitor = {'pid': 987654, 'ppid': 1, 'pgid': 987654, 'rssBytes': 1,
                          'executable': 'xcodebuild',
                          'command': 'xcodebuild build TOKEN=never-log-this'}
            with patch.object(RUNNER, 'memory_snapshot', return_value={
                    'availableBytes': 20 * RUNNER.GIB, 'freePercent': 60}), \
                    patch.object(RUNNER, 'process_snapshot', return_value=[competitor]):
                result = RUNNER.supervise(
                    [sys.executable, '-c', 'import time; time.sleep(0.05)'], dict(os.environ), report)
            self.assertEqual(result, 0)
            payload = json.loads(report.read_text())
            self.assertIsNone(payload['stopReason'])
            self.assertEqual(payload['competingProcesses'], [{
                'pid': 987654, 'parentPid': 1, 'executable': 'xcodebuild', 'job': 'build-or-render'}])
            self.assertNotIn('never-log-this', report.read_text())

    def test_other_jobs_are_advisory_in_preflight(self):
        with patch.object(RUNNER, 'memory_snapshot', return_value={
                'totalBytes': 64 * RUNNER.GIB, 'availableBytes': 20 * RUNNER.GIB, 'freePercent': 60,
        }), patch.object(RUNNER, 'process_snapshot', return_value=[{
                'pid': 987654, 'ppid': 1, 'command': 'node vitest run'}]):
            result = RUNNER.preflight()
        self.assertEqual(result['status'], 'ready-for-approval')
        self.assertEqual(result['competingPids'], [987654])

    def test_run_without_approval_does_not_even_enter_preflight(self):
        with patch.object(sys, 'argv', ['ml-safe-run.py', 'run', 'score']), \
                patch.object(RUNNER, 'preflight') as preflight:
            with self.assertRaises(SystemExit) as error:
                RUNNER.main()
        self.assertEqual(error.exception.code, 2)
        preflight.assert_not_called()


if __name__ == '__main__':
    unittest.main()
