"""Preflight or supervise one explicitly approved local ML/data job."""

import argparse
from collections.abc import Callable
from contextlib import contextmanager
import fcntl
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess  # nosec B404 - the supervisor runs fixed probes and job commands only
import sys
import time

from ml_resources import (
    DUCKDB_MEMORY, FEATURE_PARTITIONS, MAX_FEEDER_ROWS, MAX_FIT_ROWS, MIN_FREE_GIB,
    MIN_START_FREE_GIB, PROCESS_BUDGET_GIB, THREADS, supervised_environment,
)
from ml_safe_run_jobs import JOBS, CompetitorLog, competing_jobs, job_command
from ml_safe_run_ps import group_rss_from_listing, parse_executables, parse_processes

ROOT = Path(__file__).resolve().parent.parent
GIB = 1024 ** 3
# Every external program the supervisor runs is listed here or built by
# job_command from the fixed JOBS table. Nothing reaches a shell.
PROBES = {
    'memsize': ('sysctl', '-n', 'hw.memsize'),
    'vm_stat': ('vm_stat',),
    'memory_pressure': ('memory_pressure', '-Q'),
    'executables': ('ps', '-axo', 'pid=,comm='),
    'processes': ('ps', '-axo', 'pid=,ppid=,pgid=,rss=,command='),
    'group_rss': ('ps', '-axo', 'pgid=,rss='),
}
# A failed resource reading (a ps timeout, an unreadable line) is retried. The
# stage stops only when no valid memory/RSS reading succeeded for this long.
MONITOR_GAP_SECONDS = 20.0


def command_output(probe: str) -> str:
    """Output of one read-only system probe from the fixed PROBES table."""
    return subprocess.check_output(list(PROBES[probe]), text=True, timeout=5)  # nosec B603 - fixed PROBES argv, no shell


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
        total = int(command_output('memsize').strip())
        available = parse_vm_stat(command_output('vm_stat'))
        pressure = command_output('memory_pressure')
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
    """Every process on the machine; used only for advisory competitor reports."""
    executables = parse_executables(command_output('executables'))
    return parse_processes(command_output('processes'), executables)


def group_rss_bytes(group: int) -> int:
    """RSS of the job's process group, read from numeric ps columns only."""
    return group_rss_from_listing(command_output('group_rss'), group)


def advisory_competitors() -> list[int]:
    """Other heavy jobs are reported, never a reason to stop; so is a failed scan."""
    try:
        return competing_jobs(process_snapshot())
    except Exception as error:
        print(f'Concurrent-job scan unavailable ({error}); continuing.', file=sys.stderr)
        return []


def preflight() -> dict:
    memory = memory_snapshot()
    competitors = advisory_competitors()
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
        'limits': {
            'processTreeGiB': PROCESS_BUDGET_GIB, 'duckdbMemory': DUCKDB_MEMORY,
            'threads': THREADS, 'minimumFreeGiB': MIN_FREE_GIB,
            'fitRows': MAX_FIT_ROWS, 'feederRows': MAX_FEEDER_ROWS,
            'featurePartitions': FEATURE_PARTITIONS,
        },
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


def start_job(command: list[str], environment: dict[str, str]) -> subprocess.Popen:
    """Start the job as the leader of a new session and process group.

    start_new_session makes the child call setsid() before exec, so its PID is
    the ID of a process group that holds only the job and its descendants.
    """
    return subprocess.Popen(command, cwd=ROOT, env=environment, start_new_session=True)  # nosec B603 - argv from the fixed JOBS table, no shell


def owned_group(process: subprocess.Popen) -> int:
    """The process group start_job created for `process`, checked before any signal.

    Group 0 would address the caller's own group and group 1 init; the
    supervisor's own group is never the job's, because setsid() left it.
    """
    group = process.pid
    if group <= 1 or group == os.getpgrp():
        raise RuntimeError(f'refusing to signal process group {group}: start_job did not create it')
    return group


def terminate_group(process: subprocess.Popen) -> None:
    """Stop the job's own process group: SIGTERM, then SIGKILL after three seconds."""
    group = owned_group(process)
    try:
        os.killpg(group, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        process.wait(timeout=3)
    except subprocess.TimeoutExpired:
        pass
    try:
        os.killpg(group, signal.SIGKILL)
    except ProcessLookupError:
        pass
    process.wait(timeout=3)


@contextmanager
def machine_lock(path: Path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open('a+') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        yield


class ReadingGap:
    """Time since the last valid memory/RSS reading, against a fixed limit."""

    def __init__(self, limit_seconds: float, clock: Callable[[], float] = time.monotonic) -> None:
        self.limit_seconds = limit_seconds
        self.clock = clock
        self.last_valid = clock()

    def record_valid(self) -> None:
        self.last_valid = self.clock()

    def exceeded(self) -> bool:
        return self.clock() - self.last_valid > self.limit_seconds


def read_resources(group: int) -> tuple[dict, int, int]:
    """System memory, the job group's RSS and free disk; raises when a probe fails."""
    return memory_snapshot(), group_rss_bytes(group), shutil.disk_usage(ROOT).free


def supervise(command: list[str], environment: dict[str, str], report: Path) -> int:
    process = start_job(command, environment)
    group = owned_group(process)
    peak, reason, competitors = 0, None, CompetitorLog(process_snapshot)
    gap = ReadingGap(MONITOR_GAP_SECONDS)
    try:
        while process.poll() is None:
            try:
                memory, rss, free_disk = read_resources(group)
            except Exception as error:
                if gap.exceeded():
                    reason = (
                        'monitoring unavailable: no valid memory/RSS reading for more than '
                        f'{gap.limit_seconds:g} s ({error})'
                    )
                    break
                print(f'Resource reading failed ({error}); retrying.', flush=True)
                time.sleep(1)
                continue
            gap.record_valid()
            peak = max(peak, rss)
            reason = stop_reason(memory, rss, free_disk)
            if reason:
                break
            competitors.observe(group)
            time.sleep(0.5)
    except (Exception, KeyboardInterrupt) as error:
        reason = f'monitoring interrupted or unavailable: {error}'
    finally:
        terminate_group(process)
        report.parent.mkdir(parents=True, exist_ok=True)
        summary = {
            'peakRssBytes': peak, 'stopReason': reason, 'exitCode': process.returncode,
            'competingProcesses': list(competitors.entries.values()),
        }
        report.write_text(json.dumps(summary, indent=2) + '\n')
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
            command = job_command(args.job, child_args)
            print(f'Starting approved stage {args.job}; resource report: {run_directory / "resources.json"}', flush=True)
            return supervise(command, supervised_environment(str(spill)), run_directory / 'resources.json')
    except BlockingIOError:
        print('Another supervised job holds the machine-wide ML lock.', file=sys.stderr)
        return 1


if __name__ == '__main__':
    raise SystemExit(main())
