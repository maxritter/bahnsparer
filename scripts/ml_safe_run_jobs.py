"""The ML supervisor's fixed job table and its view of other heavy local jobs."""

from collections.abc import Callable
import os
from pathlib import Path
import shlex

JOBS = {
    'score': 'fit-verbindungs-score.py',
    'arrival': 'experiment-arrival-window.py',
    'live': 'fit-live-arrival.py',
    'benchmark': 'benchmark-verbindungs-score.py',
    'import': 'import-bahnvorhersage.py',
    'table': 'build-delay-table.py',
    'table-check': 'check-delay-table.py',
}
JOB_PYTHON = '3.13.15'
JOB_REQUIREMENTS = 'scripts/score-model-requirements.lock'
BUILD_OR_RENDER_EXECUTABLES = ('xcodebuild', 'ffmpeg', 'swift-build')
PACKAGE_MANAGERS = ('npm', 'bun', 'pnpm', 'yarn')
NODE_PROGRAMS = ('node', 'nodejs')
PYTHON_INLINE_FLAGS = ('-c', '-m', '-')
NODE_INLINE_FLAGS = ('-e', '--eval', '-p', '--print')
# (tool file names, package directory in the script path, required argument, job)
TOOL_JOBS = (
    (('vitest', 'vitest.mjs'), None, None, 'test'),
    (('playwright', 'playwright.mjs'), 'playwright', 'test', 'test'),
    (('vite', 'vite.js'), None, 'build', 'build'),
    (('tsc', 'tsc.js'), None, '--noEmit', 'build'),
    (('remotion',), 'remotion', 'render', 'render'),
)


def job_command(job: str, child_args: list[str]) -> list[str]:
    """The argv of one approved job: a script from JOBS run by the locked Python.

    The child arguments are passed through as separate argv entries to that
    fixed script; no shell parses them, so they cannot select another program.
    """
    if job not in JOBS:
        raise ValueError(f'unknown ML job: {job}')
    return [
        'uv', 'run', '--python', JOB_PYTHON, '--with-requirements', JOB_REQUIREMENTS,
        'python', '-u', f'scripts/{JOBS[job]}', *child_args,
    ]


def command_arguments(command: str) -> list[str]:
    try:
        return shlex.split(command)
    except ValueError:
        return command.split()


def first_positional(arguments: list[str]) -> str:
    return next((arg for arg in arguments if not arg.startswith('-')), '')


def has_any_flag(arguments: list[str], flags: tuple[str, ...]) -> bool:
    return any(flag in arguments for flag in flags)


def is_gradle_build(program: str, executable: str, arguments: list[str]) -> bool:
    if program in ('gradle', 'gradlew'):
        return True
    if executable == 'java' and any(arg.endswith('GradleWrapperMain') for arg in arguments):
        return True
    return program in ('sh', 'bash') and len(arguments) > 1 and Path(arguments[1]).name == 'gradlew'


def native_build_job(program: str, executable: str, arguments: list[str]) -> str | None:
    if executable in BUILD_OR_RENDER_EXECUTABLES:
        return 'build-or-render'
    if program == 'swift' and 'build' in arguments[1:]:
        return 'build'
    return 'build' if is_gradle_build(program, executable, arguments) else None


def python_job(arguments: list[str]) -> str | None:
    # Inline code, module inspection and a filename mentioned by a reader
    # are not direct training invocations. Real worker children are scanned.
    if has_any_flag(arguments[1:], PYTHON_INLINE_FLAGS):
        return None
    script = Path(first_positional(arguments[1:])).name
    return next((job for job, name in JOBS.items() if script == name), None)


def package_manager_job(arguments: list[str]) -> str | None:
    return 'build' if arguments[1:3] == ['run', 'build'] or arguments[1:2] == ['build'] else None


def script_invocation(
    program: str, executable: str, arguments: list[str],
) -> tuple[str, list[str]] | None:
    if program not in NODE_PROGRAMS and executable not in NODE_PROGRAMS:
        return arguments[0], arguments[1:]
    if has_any_flag(arguments[1:], NODE_INLINE_FLAGS):
        return None
    script = first_positional(arguments[1:])
    tail = arguments[arguments.index(script) + 1:] if script else []
    return script, tail


def tool_job(script: str, tail: list[str]) -> str | None:
    tool = Path(script).name
    parts = Path(script).parts
    for names, directory, required, job in TOOL_JOBS:
        named = tool in names or (directory is not None and directory in parts)
        if named and (required is None or required in tail):
            return job
    return None


def process_job(process: dict) -> str | None:
    arguments = command_arguments(process['command'])
    if not arguments:
        return None
    program = Path(arguments[0]).name.lower()
    executable = (process.get('executable') or program).lower()
    native = native_build_job(program, executable, arguments)
    if native:
        return native
    if program.startswith('python') or executable.startswith('python'):
        return python_job(arguments)
    if program in PACKAGE_MANAGERS:
        return package_manager_job(arguments)
    invocation = script_invocation(program, executable, arguments)
    return tool_job(*invocation) if invocation else None


def competing_jobs(processes: list[dict]) -> list[int]:
    """PIDs of heavy jobs that are not this process or one of its ancestors."""
    parents = {p['pid']: p['ppid'] for p in processes}
    ancestors, current = set(), os.getpid()
    while current and current not in ancestors:
        ancestors.add(current)
        current = parents.get(current, 0)
    return [p['pid'] for p in processes if p['pid'] not in ancestors
            and process_job(p) is not None]


class CompetitorLog:
    """Other heavy jobs seen during a stage, each logged once.

    Purely informational: a failed scan is logged once and never stops a run.
    """

    def __init__(self, scan: Callable[[], list[dict]]) -> None:
        self.scan = scan
        self.entries: dict[int, dict] = {}
        self.scan_failed = False

    def observe(self, group: int) -> None:
        try:
            self.record(self.scan(), group)
        except Exception as error:
            if not self.scan_failed:
                self.scan_failed = True
                print(f'Concurrent-job scan unavailable ({error}); limits remain enforced.', flush=True)

    def record(self, processes: list[dict], group: int) -> None:
        own_pids = {p['pid'] for p in processes if p['pgid'] == group}
        competing = set(competing_jobs(processes)) - own_pids
        for entry in processes:
            if entry['pid'] in competing and entry['pid'] not in self.entries:
                job = process_job(entry)
                self.entries[entry['pid']] = {
                    'pid': entry['pid'], 'parentPid': entry['ppid'],
                    'executable': entry.get('executable'), 'job': job,
                }
                print(
                    f"Concurrent {job} PID {entry['pid']} observed; continuing within resource limits.",
                    flush=True,
                )
