import importlib
import importlib.util
import argparse
import ast
from contextlib import redirect_stderr, redirect_stdout
from dataclasses import dataclass
from datetime import datetime
import io
import json
import os
from pathlib import Path
import sys
import tempfile
import time
from types import SimpleNamespace
import unittest
from unittest.mock import patch

DIRECTORY = Path(__file__).resolve().parent
# The scripts import their sibling modules by name, as when run directly.
sys.path.insert(0, str(DIRECTORY))
RESOURCES = importlib.import_module('ml_resources')
JOB_TABLE = importlib.import_module('ml_safe_run_jobs')
# Standard library only, unlike the fit entry point that re-exports it.
MONTHS = importlib.import_module('fit_verbindungs_score_months')


def load_script(filename: str, name: str):
    """Load one hyphenated script as a fresh module; its import starts no work."""
    spec = importlib.util.spec_from_file_location(name, DIRECTORY / filename)
    if spec is None or spec.loader is None:
        raise ImportError(f'cannot load {filename}')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


RUNNER = load_script('ml-safe-run.py', 'ml_safe_run')
HEALTHY_MEMORY = {'availableBytes': 20 * RUNNER.GIB, 'freePercent': 60}
# ps prints an argument that contains a newline as an extra line without
# numeric leading columns.
MULTILINE_PROCESS_LISTING = (
    '  101     1   101  2048 zsh -c echo \'one\n'
    '"\' two and more words\'\n'
    '  202   101   202  4096 python3 fit.py\n'
)


def module_main(filename: str) -> ast.FunctionDef:
    module = ast.parse((DIRECTORY / filename).read_text())
    return next(node for node in module.body if isinstance(node, ast.FunctionDef) and node.name == 'main')


def compile_definitions(filename: str, names: set[str], namespace: dict) -> dict:
    """Run only the named top-level definitions of a script against `namespace`.

    The script itself is never imported, so its third-party imports (DuckDB,
    NumPy, scikit-learn) need not be installed, and any name the namespace does
    not supply fails the test with NameError instead of starting real work.
    """
    module = ast.parse((DIRECTORY / filename).read_text())
    body = [
        node for node in module.body
        if (isinstance(node, (ast.FunctionDef, ast.ClassDef)) and node.name in names)
        or (isinstance(node, ast.Assign) and any(
            isinstance(target, ast.Name) and target.id in names for target in node.targets))
    ]
    exec(compile(ast.Module(body=body, type_ignores=[]), f'{filename}-definitions', 'exec'), namespace)
    return namespace


class ResourceSafetyTest(unittest.TestCase):
    def test_all_heavy_entry_points_check_approval_before_other_work(self):
        for filename in RUNNER.JOBS.values():
            first = module_main(filename).body[0]
            self.assertIsInstance(first, ast.Expr, filename)
            self.assertIsInstance(first.value, ast.Call, filename)
            function = first.value.func
            name = function.attr if isinstance(function, ast.Attribute) else function.id
            self.assertEqual(name, 'require_guarded_run', filename)

    def test_process_snapshot_folds_multiline_arguments_into_their_process(self):
        listings = {
            'executables': '  101 /bin/zsh\n  202 /usr/bin/python3\n',
            'processes': MULTILINE_PROCESS_LISTING,
        }
        with patch.object(RUNNER, 'command_output', side_effect=listings.__getitem__):
            processes = RUNNER.process_snapshot()
        self.assertEqual([process['pid'] for process in processes], [101, 202])
        self.assertEqual(processes[0]['rssBytes'], 2048 * 1024)
        self.assertIn('two', processes[0]['command'])
        self.assertEqual(processes[1]['executable'], 'python3')

    def test_a_multiline_argument_elsewhere_does_not_stop_a_healthy_stage(self):
        # Another session's argument with a newline used to make ps parsing
        # raise, which the supervisor treated as lost monitoring.
        listings = {
            'executables': '  101 /bin/zsh\n  202 /usr/bin/python3\n',
            'processes': MULTILINE_PROCESS_LISTING,
            'group_rss': '  101  2048\n  202  4096\n',
        }
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            with patch.object(RUNNER, 'memory_snapshot', return_value=HEALTHY_MEMORY), \
                    patch.object(RUNNER, 'command_output', side_effect=listings.__getitem__), \
                    redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                result = RUNNER.supervise(
                    [sys.executable, '-c', 'import time; time.sleep(1.2)'], dict(os.environ), report)
            self.assertEqual(result, 0)
            self.assertIsNone(json.loads(report.read_text())['stopReason'])

    def test_machine_lock_rejects_a_second_owner(self):
        with tempfile.TemporaryDirectory() as temporary:
            path = Path(temporary) / 'ml.lock'
            with RUNNER.machine_lock(path):
                with self.assertRaises(BlockingIOError):
                    with RUNNER.machine_lock(path):
                        self.fail('a second owner acquired the ML lock')

    def test_table_help_exits_without_starting_any_data_work(self):
        # Only main() runs, against the guard and argparse: every data step it
        # could reach after --help is an undefined name, so none can start.
        table = compile_definitions('build-delay-table.py', {'main'}, {
            'require_guarded_run': RESOURCES.require_guarded_run,
            'argparse': argparse, '__doc__': 'Delay data CLI',
        })
        for flag in ('--help', '-h'):
            argv = ['build-delay-table.py', flag]
            with self.subTest(flag=flag), patch.object(sys, 'platform', 'darwin'), \
                    patch.object(sys, 'argv', argv), redirect_stdout(io.StringIO()):
                with self.assertRaises(SystemExit) as error:
                    table['main']()
                self.assertEqual(error.exception.code, 0)

    def test_staged_data_outputs_are_all_outside_production(self):
        names = {'OUT', 'SITE_OUT', 'SITE_STATIONS_OUT', 'SITE_STATION_DETAILS_OUT', 'SITE_STOPS_OUT'}
        with tempfile.TemporaryDirectory() as temporary:
            with patch.dict(os.environ, {'DELAY_TABLE_OUTPUT_ROOT': temporary}):
                table = compile_definitions('build-delay-table.py', names | {'OUTPUT_ROOT'}, {
                    'os': os, 'Path': Path, '__file__': str(DIRECTORY / 'build-delay-table.py'),
                })
            self.assertEqual(table['OUTPUT_ROOT'], Path(temporary))
            self.assertEqual(table['OUT'], Path(temporary) / 'app/src/data/delays.json')
            for name in names:
                self.assertTrue(table[name].is_relative_to(Path(temporary)), name)
            self.assertEqual(list(Path(temporary).iterdir()), [])

    def forbidden(self, name: str):
        def fail(*args, **kwargs):
            self.fail(f'{name} ran although no data work was allowed')
        return fail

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
        self.assertEqual(environment['DELAY_TABLE_MEMORY_LIMIT'], RUNNER.DUCKDB_MEMORY)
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

        with tempfile.TemporaryDirectory() as temporary:
            cache = Path(temporary) / 'cache.duckdb'
            cache.touch()
            candidate = Path(temporary) / 'candidate.json'
            # The entry point and the helpers it reaches run against controlled
            # names; the script is never imported, so DuckDB, NumPy and
            # scikit-learn need not be installed, and any step outside this
            # namespace fails with NameError instead of starting work.
            fit = {
                '__name__': 'fit_verbindungs_score_cache_preparation',
                'require_guarded_run': lambda: calls.append('guard'),
                'argparse': argparse, 'Path': Path, 'sys': sys, 'dataclass': dataclass,
                'datetime': datetime,
                'duckdb': SimpleNamespace(DuckDBPyConnection=object), 'SourceFile': object,
                'CALIBRATION_MODES': MONTHS.CALIBRATION_MODES,
                'DEFAULT_CALIBRATION_MODE': MONTHS.DEFAULT_CALIBRATION_MODE,
                'MonthPlan': MONTHS.MonthPlan, 'months_through': MONTHS.months_through,
                'OUT': Path(temporary) / 'production.json', 'CANDIDATE_OUT': candidate,
                'MIN_TRANSFER_MINUTES': 5, 'open_window': open_cache,
                'cached_sources': lambda *args: sources, 'local_source_cache': lambda *args: False,
                'available_sources': lambda: sources,
                'timetable_change': lambda *args: SimpleNamespace(year=2025),
                'split_months': lambda *args: ([months[:-2]], [], months[-2:]),
                'fit_and_publish': self.forbidden('fit_and_publish'),
                'build_feature_table': self.forbidden('build_feature_table'),
                'fit_tree': self.forbidden('fit_tree'),
            }
            compile_definitions('fit_verbindungs_score_sources.py', {'cached_month_set'}, fit)
            compile_definitions('fit-verbindungs-score.py', {
                'SourceWindow', 'parse_arguments', 'discover_sources', 'plan_months',
                'print_plan', 'open_plan_window', 'verify_provenance', 'checkpoint_cache', 'main',
            }, fit)
            argv = ['fit.py', '--cache', str(cache), '--prepare-cache-only']
            with patch.object(sys, 'argv', argv), redirect_stdout(io.StringIO()):
                fit['main']()
            self.assertEqual(calls[0], 'guard')
            self.assertIn('CHECKPOINT', calls)
            self.assertEqual(calls[-1], 'closed')
            self.assertFalse(candidate.exists())

    def test_vm_stat_requires_every_conservative_headroom_field(self):
        output = (
            'Mach Virtual Memory Statistics: (page size of 16384 bytes)\n'
            'Pages free: 100.\nPages inactive: 200.\nPages speculative: 10.\n'
        )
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
        for command in (
                'python scripts/fit-verbindungs-score.py', 'node vitest run',
                'xcodebuild build', './gradlew assembleDebug', 'npm run build'):
            processes = [{'pid': 987654, 'ppid': 1, 'command': command}]
            self.assertEqual(JOB_TABLE.competing_jobs(processes), [987654])

    def test_idle_xcode_connector_is_not_a_build_but_its_build_child_is(self):
        connector = {
            'pid': 987654, 'ppid': 1, 'executable': 'node',
            'command': 'node .codex/run-mcp.mjs xcodebuild',
        }
        build = {
            'pid': 987655, 'ppid': 987654, 'executable': 'xcodebuild',
            'command': '/Applications/Xcode.app/Contents/Developer/usr/bin/xcodebuild build',
        }
        self.assertEqual(JOB_TABLE.competing_jobs([connector]), [])
        self.assertEqual(JOB_TABLE.competing_jobs([connector, build]), [987655])

    def test_xcode_executable_paths_with_spaces_remain_blocked(self):
        build = {
            'pid': 987654, 'ppid': 1, 'executable': 'xcodebuild',
            'command': '/Applications/Xcode 27.app/Contents/Developer/usr/bin/xcodebuild build',
        }
        self.assertEqual(JOB_TABLE.competing_jobs([build]), [987654])

    def test_source_readers_and_shell_metadata_do_not_start_heavy_jobs(self):
        for command in (
                'sed -n 1,100p scripts/fit-live-arrival.py',
                'rg playwright test docs',
                'cat docs/ffmpeg.md',
                'zsh -lc "cat scripts/fit-verbindungs-score.py"',
                'python3 -c "print(\'fit-live-arrival.py\')"',
                'node .codex/run-mcp.mjs xcodebuild'):
            with self.subTest(command=command):
                self.assertIsNone(JOB_TABLE.process_job({'command': command}))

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
                self.assertIsNotNone(JOB_TABLE.process_job({'command': command}))

    def test_process_budget_and_system_reserve_stop_independently(self):
        healthy = {'availableBytes': 20 * RUNNER.GIB, 'freePercent': 60}
        self.assertIsNone(RUNNER.stop_reason(healthy, RUNNER.GIB))
        self.assertIn('RSS limit', RUNNER.stop_reason(healthy, RUNNER.PROCESS_BUDGET_GIB * RUNNER.GIB))
        self.assertIn('safety floor', RUNNER.stop_reason({
            'availableBytes': 7 * RUNNER.GIB, 'freePercent': 60,
        }, RUNNER.GIB))
        self.assertIn('disk reserve', RUNNER.stop_reason(healthy, RUNNER.GIB, 7 * RUNNER.GIB))

    def test_monitor_failure_terminates_a_tiny_sleeping_process_group(self):
        # This child only sleeps; no ML libraries, data or substantial allocation.
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            original_popen = RUNNER.subprocess.Popen
            children = []

            def remember_child(*args, **kwargs):
                child = original_popen(*args, **kwargs)
                children.append(child)
                return child

            with patch.object(RUNNER.subprocess, 'Popen', side_effect=remember_child), \
                    patch.object(RUNNER, 'MONITOR_GAP_SECONDS', 0.5), \
                    patch.object(RUNNER, 'memory_snapshot', side_effect=ValueError('sensor unavailable')), \
                    redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                result = RUNNER.supervise(
                    [sys.executable, '-c', 'import time; time.sleep(30)'], dict(os.environ), report,
                )
            self.assertEqual(result, 1)
            self.assertIsNotNone(children[0].poll())
            reason = json.loads(report.read_text())['stopReason']
            self.assertIn('sensor unavailable', reason)
            self.assertIn('no valid memory/RSS reading', reason)

    def test_monitoring_stops_only_after_the_gap_without_a_valid_reading(self):
        now = [100.0]
        gap = RUNNER.ReadingGap(20.0, clock=lambda: now[0])
        now[0] = 119.0
        self.assertFalse(gap.exceeded())
        gap.record_valid()
        now[0] = 138.0
        self.assertFalse(gap.exceeded(), 'a valid reading restarts the gap')
        now[0] = 139.5
        self.assertTrue(gap.exceeded())
        self.assertEqual(RUNNER.MONITOR_GAP_SECONDS, 20.0)

    def test_a_failing_rss_reading_counts_as_no_valid_reading(self):
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            with patch.object(RUNNER, 'MONITOR_GAP_SECONDS', 0.5), \
                    patch.object(RUNNER, 'memory_snapshot', return_value=HEALTHY_MEMORY), \
                    patch.object(RUNNER, 'group_rss_bytes', side_effect=ValueError('ps timed out')), \
                    redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                result = RUNNER.supervise(
                    [sys.executable, '-c', 'import time; time.sleep(30)'], dict(os.environ), report)
            self.assertEqual(result, 1)
            self.assertIn('ps timed out', json.loads(report.read_text())['stopReason'])

    def test_a_brief_sensor_failure_does_not_stop_a_healthy_stage(self):
        readings = iter([ValueError('ps timed out')])

        def flaky_memory():
            failure = next(readings, None)
            if failure:
                raise failure
            return HEALTHY_MEMORY

        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            with patch.object(RUNNER, 'memory_snapshot', side_effect=flaky_memory), \
                    patch.object(RUNNER, 'process_snapshot', return_value=[]), \
                    redirect_stdout(io.StringIO()):
                result = RUNNER.supervise(
                    [sys.executable, '-c', 'import time; time.sleep(2.5)'], dict(os.environ), report)
            self.assertEqual(result, 0)
            self.assertIsNone(json.loads(report.read_text())['stopReason'])

    def test_a_failing_competitor_scan_never_stops_a_stage(self):
        scan_error = ValueError("invalid literal for int(): '\"'")
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            output = io.StringIO()
            with patch.object(RUNNER, 'memory_snapshot', return_value=HEALTHY_MEMORY), \
                    patch.object(RUNNER, 'process_snapshot', side_effect=scan_error), \
                    redirect_stdout(output):
                result = RUNNER.supervise(
                    [sys.executable, '-c', 'import time; time.sleep(1.2)'], dict(os.environ), report)
            self.assertEqual(result, 0)
            self.assertEqual(output.getvalue().count('scan unavailable'), 1)

    def test_a_failing_competitor_scan_is_advisory_in_preflight(self):
        memory = {'totalBytes': 64 * RUNNER.GIB, **HEALTHY_MEMORY}
        with patch.object(RUNNER, 'memory_snapshot', return_value=memory), \
                patch.object(RUNNER, 'process_snapshot', side_effect=ValueError('bad ps line')), \
                redirect_stderr(io.StringIO()) as errors:
            result = RUNNER.preflight()
        self.assertEqual(result['status'], 'ready-for-approval')
        self.assertEqual(result['competingPids'], [])
        self.assertIn('scan unavailable', errors.getvalue())

    def test_rss_budget_still_stops_the_stage_immediately(self):
        over_budget = (RUNNER.PROCESS_BUDGET_GIB + 1) * RUNNER.GIB
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            started = time.monotonic()
            with patch.object(RUNNER, 'memory_snapshot', return_value=HEALTHY_MEMORY), \
                    patch.object(RUNNER, 'group_rss_bytes', return_value=over_budget), \
                    patch.object(RUNNER, 'process_snapshot', side_effect=ValueError('bad ps line')), \
                    redirect_stdout(io.StringIO()), redirect_stderr(io.StringIO()):
                result = RUNNER.supervise(
                    [sys.executable, '-c', 'import time; time.sleep(30)'], dict(os.environ), report)
            self.assertLess(time.monotonic() - started, 5)
            self.assertEqual(result, 1)
            payload = json.loads(report.read_text())
            self.assertIn('RSS limit', payload['stopReason'])
            self.assertEqual(payload['peakRssBytes'], over_budget)

    def test_group_rss_ignores_lines_that_are_not_numeric(self):
        listing = ' 500 1024\n\'"\'"\', two\n 500 2048\n 600 4096\n'
        with patch.object(RUNNER, 'command_output', return_value=listing):
            self.assertEqual(RUNNER.group_rss_bytes(500), 3072 * 1024)

    def test_group_rss_skips_continuation_garbage_of_other_processes(self):
        listing = ' 500 1024\n  "quoted, \' arg\n-\n 600 -\n 500 2048\n'
        with patch.object(RUNNER, 'command_output', return_value=listing):
            self.assertEqual(RUNNER.group_rss_bytes(500), 3072 * 1024)

    def test_group_rss_of_a_member_that_is_not_numeric_is_an_invalid_reading(self):
        listing = ' 500 1024\n 500 -\n 600 4096\n'
        with patch.object(RUNNER, 'command_output', return_value=listing):
            with self.assertRaises(ValueError):
                RUNNER.group_rss_bytes(500)

    def test_unreadable_member_rss_counts_toward_the_reading_gap(self):
        clock = [0.0]
        gap = RUNNER.ReadingGap(20, clock=lambda: clock[0])
        listing = ' 500 -\n'
        with patch.object(RUNNER, 'command_output', return_value=listing):
            for _ in range(3):
                clock[0] += 10
                try:
                    RUNNER.group_rss_bytes(500)
                except ValueError:
                    continue
                gap.record_valid()
        self.assertTrue(gap.exceeded())

    def test_other_jobs_do_not_abort_a_healthy_stage_or_leak_command_secrets(self):
        with tempfile.TemporaryDirectory() as temporary:
            report = Path(temporary) / 'resources.json'
            competitor = {
                'pid': 987654, 'ppid': 1, 'pgid': 987654, 'rssBytes': 1,
                'executable': 'xcodebuild',
                'command': 'xcodebuild build TOKEN=never-log-this',
            }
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

    def test_job_argv_comes_only_from_the_fixed_job_table(self):
        command = RUNNER.job_command('score', ['--cache', 'x; rm -rf ~'])
        self.assertEqual(command[-3:], ['scripts/fit-verbindungs-score.py', '--cache', 'x; rm -rf ~'])
        self.assertEqual(command[0], 'uv')
        with self.assertRaises(ValueError):
            RUNNER.job_command('../../bin/sh', [])

    def test_signals_never_target_the_supervisors_own_or_system_groups(self):
        for pid in (0, 1, os.getpgrp()):
            with self.subTest(pid=pid), self.assertRaises(RuntimeError):
                RUNNER.owned_group(SimpleNamespace(pid=pid))
        child = RUNNER.start_job([sys.executable, '-c', 'import time; time.sleep(30)'], dict(os.environ))
        try:
            self.assertEqual(RUNNER.owned_group(child), os.getpgid(child.pid))
        finally:
            RUNNER.terminate_group(child)
        self.assertIsNotNone(child.poll())

    def test_run_without_approval_does_not_even_enter_preflight(self):
        with patch.object(sys, 'argv', ['ml-safe-run.py', 'run', 'score']), \
                patch.object(RUNNER, 'preflight') as preflight:
            with self.assertRaises(SystemExit) as error:
                RUNNER.main()
        self.assertEqual(error.exception.code, 2)
        preflight.assert_not_called()


if __name__ == '__main__':
    unittest.main()
