"""Preflight or supervise one explicitly approved local ML/data job."""

import argparse
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import subprocess
import sys
import time

from ml_resources import (
    DUCKDB_MEMORY, FEATURE_PARTITIONS, MAX_FEEDER_ROWS, MAX_FIT_ROWS, MIN_FREE_GIB,
    MIN_START_FREE_GIB, PROCESS_BUDGET_GIB, THREADS, supervised_environment,
)

ROOT = Path(__file__).resolve().parent.parent
GIB = 1024 ** 3
JOBS = {
    'score': 'fit-verbindungs-score.py',
    'arrival': 'experiment-arrival-window.py',
    'live': 'fit-live-arrival.py',
    'benchmark': 'benchmark-verbindungs-score.py',
    'import': 'import-bahnvorhersage.py',
    'table': 'build-delay-table.py',
    'table-check': 'check-delay-table.py',
}


def command_output(command: list[str]) -> str:
    return subprocess.check_output(command, text=True, timeout=5)


def parse_vm_stat(output: str) -> int:
    page_size = re.search(r'page size of (\d+) bytes', output)
    if not page_size:
        raise ValueError('vm_stat did not report its page size')
    pages = 0
    for label in ('Pages free', 'Pages inactive', 'Pages speculative'):
        match = re.search(re.escape(label) + r':\s+(\d+)', output)
        if not match:
            raise ValueError(f'vm_stat did not report {label}')
        pages += int(match[1])
    return pages * int(page_size[1])


def memory_snapshot() -> dict[str, int]:
    if sys.platform == 'darwin':
        total = int(command_output(['sysctl', '-n', 'hw.memsize']).strip())
        available = parse_vm_stat(command_output(['vm_stat']))
        pressure = command_output(['memory_pressure', '-Q'])
        match = re.search(r'memory free percentage:\s+(\d+)%', pressure)
        if not match:
            raise ValueError('memory_pressure did not report free memory')
        return {'totalBytes': total, 'availableBytes': available, 'freePercent': int(match[1])}
    if sys.platform.startswith('linux'):
        fields = dict(re.findall(r'^(\w+):\s+(\d+) kB', Path('/proc/meminfo').read_text(), re.M))
        total, available = int(fields['MemTotal']) * 1024, int(fields['MemAvailable']) * 1024
        return {'totalBytes': total, 'availableBytes': available, 'freePercent': available * 100 // total}
    raise ValueError('resource monitoring is unavailable on this platform')


def process_snapshot() -> list[dict]:
    executable_lines = command_output(['ps', '-axo', 'pid=,comm=']).splitlines()
    executables = {}
    for line in executable_lines:
        fields = line.strip().split(None, 1)
        if len(fields) == 2:
            executables[int(fields[0])] = Path(fields[1]).name
    lines = command_output(['ps', '-axo', 'pid=,ppid=,pgid=,rss=,command=']).splitlines()
    processes = []
    for line in lines:
        fields = line.strip().split(None, 4)
        if len(fields) == 5:
            processes.append(dict(zip(('pid', 'ppid', 'pgid', 'rssBytes', 'command'),
                                      (int(fields[0]), int(fields[1]), int(fields[2]),
                                       int(fields[3]) * 1024, fields[4]))))
            processes[-1]['executable'] = executables.get(int(fields[0]))
    return processes


def process_job(process: dict) -> str | None:
    try:
        arguments = shlex.split(process['command'])
    except ValueError:
        arguments = process['command'].split()
    if not arguments:
        return None
    program = Path(arguments[0]).name.lower()
    executable = (process.get('executable') or program).lower()
    if executable in ('xcodebuild', 'ffmpeg', 'swift-build'):
        return 'build-or-render'
    if program == 'swift' and 'build' in arguments[1:]:
        return 'build'
    if program in ('gradle', 'gradlew') or (
            executable == 'java' and any(arg.endswith('GradleWrapperMain') for arg in arguments)):
        return 'build'
    if program in ('sh', 'bash') and len(arguments) > 1 and Path(arguments[1]).name == 'gradlew':
        return 'build'
    if program.startswith('python') or executable.startswith('python'):
        # Inline code, module inspection and a filename mentioned by a reader
        # are not direct training invocations. Real worker children are scanned.
        if any(flag in arguments[1:] for flag in ('-c', '-m', '-')):
            return None
        script = next((arg for arg in arguments[1:] if not arg.startswith('-')), '')
        return next((job for job, name in JOBS.items() if Path(script).name == name), None)
    if program in ('npm', 'bun', 'pnpm', 'yarn'):
        return 'build' if arguments[1:3] == ['run', 'build'] or arguments[1:2] == ['build'] else None
    if program in ('node', 'nodejs') or executable in ('node', 'nodejs'):
        if any(flag in arguments[1:] for flag in ('-e', '--eval', '-p', '--print')):
            return None
        script = next((arg for arg in arguments[1:] if not arg.startswith('-')), '')
        tail = arguments[arguments.index(script) + 1:] if script else []
    else:
        script, tail = arguments[0], arguments[1:]
    tool = Path(script).name
    parts = Path(script).parts
    if tool in ('vitest', 'vitest.mjs'):
        return 'test'
    if (tool in ('playwright', 'playwright.mjs') or 'playwright' in parts) and 'test' in tail:
        return 'test'
    if tool in ('vite', 'vite.js') and 'build' in tail:
        return 'build'
    if tool in ('tsc', 'tsc.js') and '--noEmit' in tail:
        return 'build'
    if ('remotion' in parts or tool == 'remotion') and 'render' in tail:
        return 'render'
    return None


def competing_jobs(processes: list[dict]) -> list[int]:
    parents = {p['pid']: p['ppid'] for p in processes}
    ancestors, current = set(), os.getpid()
    while current and current not in ancestors:
        ancestors.add(current)
        current = parents.get(current, 0)
    return [p['pid'] for p in processes if p['pid'] not in ancestors
            and process_job(p) is not None]


def preflight() -> dict:
    memory = memory_snapshot()
    competitors = competing_jobs(process_snapshot())
    disk = shutil.disk_usage(ROOT).free
    reasons = []
    if memory['availableBytes'] < MIN_START_FREE_GIB * GIB:
        reasons.append(f'less than {MIN_START_FREE_GIB} GiB of conservative memory headroom')
    if memory['freePercent'] < 30:
        reasons.append('system memory free percentage is below 30%')
    if disk < 20 * GIB:
        reasons.append('less than 20 GiB free disk for caches and spill')
    return {
        'status': 'blocked' if reasons else 'ready-for-approval',
        'trainingStarted': False,
        'limits': {'processTreeGiB': PROCESS_BUDGET_GIB, 'duckdbMemory': DUCKDB_MEMORY,
                   'threads': THREADS, 'minimumFreeGiB': MIN_FREE_GIB,
                   'fitRows': MAX_FIT_ROWS, 'feederRows': MAX_FEEDER_ROWS,
                   'featurePartitions': FEATURE_PARTITIONS},
        'memory': memory, 'freeDiskBytes': disk, 'competingPids': competitors,
        'concurrentJobsPolicy': 'informational; memory and disk limits remain enforced',
        'reasons': reasons,
    }


def stop_reason(memory: dict, rss_bytes: int, free_disk_bytes: int | None = None) -> str | None:
    if rss_bytes >= PROCESS_BUDGET_GIB * GIB:
        return f'process group reached the {PROCESS_BUDGET_GIB} GiB RSS limit'
    if memory['availableBytes'] < MIN_FREE_GIB * GIB or memory['freePercent'] < 20:
        return 'system memory reserve is below its safety floor'
    if free_disk_bytes is not None and free_disk_bytes < 8 * GIB:
        return 'free disk reserve fell below 8 GiB'
    return None


def terminate_group(process) -> None:
    try:
        os.killpg(process.pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(process.pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=3)


@contextmanager
def machine_lock(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


def supervise(command: list[str], environment: dict[str, str], report: Path) -> int:
    process = subprocess.Popen(command, cwd=ROOT, env=environment, start_new_session=True)
    peak, reason, competitors = 0, None, {}
    try:
        while process.poll() is None:
            memory = memory_snapshot()
            processes = process_snapshot()
            rss = sum(p['rssBytes'] for p in processes if p['pgid'] == process.pid)
            peak = max(peak, rss)
            reason = stop_reason(memory, rss, shutil.disk_usage(ROOT).free)
            own_pids = {p['pid'] for p in processes if p['pgid'] == process.pid}
            competing = set(competing_jobs(processes)) - own_pids
            if competing:
                for entry in processes:
                    if entry['pid'] in competing and entry['pid'] not in competitors:
                        competitors[entry['pid']] = {
                            'pid': entry['pid'], 'parentPid': entry['ppid'],
                            'executable': entry.get('executable'), 'job': process_job(entry)}
                        print(f"Concurrent {process_job(entry)} PID {entry['pid']} observed; "
                              "continuing within resource limits.", flush=True)
            if reason:
                terminate_group(process)
                break
            time.sleep(0.5)
    except (Exception, KeyboardInterrupt) as error:
        reason = f'monitoring interrupted or unavailable: {error}'
        terminate_group(process)
    finally:
        terminate_group(process)
        report.parent.mkdir(parents=True, exist_ok=True)
        report.write_text(json.dumps({'peakRssBytes': peak, 'stopReason': reason,
                                     'exitCode': process.returncode,
                                     'competingProcesses': list(competitors.values())}, indent=2) + '\n')
    if reason:
        print(f'Stopped safely: {reason}. Fresh approval is required before another run.', file=sys.stderr)
        return 1
    return process.returncode


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=('check', 'run'))
    parser.add_argument('job', choices=JOBS)
    parser.add_argument('--approved-by-max', action='store_true')
    args, remainder = parser.parse_known_args()
    if args.action == 'run' and not args.approved_by_max:
        parser.error('run requires fresh approval from Max after the warning and preflight')
    result = preflight()
    print(json.dumps({'job': args.job, **result}, indent=2), flush=True)
    if result['reasons']:
        return 1
    if args.action == 'check':
        return 0
    lock_path = Path.home() / 'Library/Caches/Bahnsparer/ml-supervisor.lock'
    try:
        with machine_lock(lock_path):
            # Recheck after acquiring the lock; the earlier observation may have changed.
            if preflight()['reasons']:
                print('Resources changed after preflight; no job was started.', file=sys.stderr)
                return 1
            run_directory = ROOT / 'ml/runs' / time.strftime('%Y-%m-%d') / f'supervised-{args.job}-{time.time_ns()}'
            spill = run_directory / 'spill'
            spill.mkdir(parents=True)
            child_args = remainder[1:] if remainder[:1] == ['--'] else remainder
            command = ['uv', 'run', '--python', '3.13.15', '--with-requirements',
                       'scripts/score-model-requirements.lock', 'python', '-u',
                       f'scripts/{JOBS[args.job]}', *child_args]
            print(f'Starting approved stage {args.job}; resource report: {run_directory / "resources.json"}', flush=True)
            return supervise(command, supervised_environment(str(spill)), run_directory / 'resources.json')
    except BlockingIOError:
        print('Another supervised job holds the machine-wide ML lock.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
