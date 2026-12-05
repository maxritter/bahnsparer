"""Conservative defaults shared by local ML entry points and their supervisor."""

import hashlib
import os
from pathlib import Path
import sys

THREADS = 2
PROCESS_BUDGET_GIB = 4
DUCKDB_MEMORY = '1GB'
MIN_FREE_GIB = 8
MIN_START_FREE_GIB = PROCESS_BUDGET_GIB + MIN_FREE_GIB
MAX_FIT_ROWS = 250_000
MAX_FEEDER_ROWS = 20_000
FEATURE_PARTITIONS = 32


def require_guarded_run() -> None:
    if sys.platform != 'darwin' or '--help' in sys.argv or '-h' in sys.argv:
        return
    supervisor = os.environ.get('BAHNSPARER_ML_SUPERVISOR_PID', '')
    supervised = os.environ.get('BAHNSPARER_ML_SUPERVISED') == '1' and supervisor.isdigit()
    if supervised:
        try:
            os.kill(int(supervisor), 0)
        except (ProcessLookupError, PermissionError):
            supervised = False
    if not supervised:
        raise SystemExit(
            'Local ML/data work requires a warning and fresh approval from Max. '
            'Run python3 scripts/ml-safe-run.py check <job> first; '
            'finish other work before asking to start the supervised run.'
        )


def conservative_local_run() -> bool:
    return sys.platform == 'darwin' or os.environ.get('BAHNSPARER_ML_SUPERVISED') == '1'


def configure_duckdb(connection) -> None:
    if not conservative_local_run():
        return
    connection.execute(f"SET memory_limit = '{DUCKDB_MEMORY}'")
    connection.execute(f'SET threads = {THREADS}')
    connection.execute('SET preserve_insertion_order = false')
    spill = os.environ.get('BAHNSPARER_ML_SPILL')
    if spill:
        connection.execute(f"SET temp_directory = '{spill.replace(chr(39), chr(39) * 2)}'")
        connection.execute("SET max_temp_directory_size = '8GB'")


def sample_cap(original: int, *, feeder: bool = False) -> int:
    if not conservative_local_run():
        return original
    return min(original, MAX_FEEDER_ROWS if feeder else MAX_FIT_ROWS)


def feature_partition_count() -> int:
    return FEATURE_PARTITIONS if conservative_local_run() else 1


def supervised_environment(spill: str) -> dict[str, str]:
    environment = dict(os.environ)
    for name in (
        'OMP_NUM_THREADS', 'OPENBLAS_NUM_THREADS', 'MKL_NUM_THREADS',
        'VECLIB_MAXIMUM_THREADS', 'NUMEXPR_NUM_THREADS', 'BLIS_NUM_THREADS',
    ):
        environment[name] = str(THREADS)
    environment.update({
        'BAHNSPARER_ML_SUPERVISED': '1',
        'BAHNSPARER_ML_SUPERVISOR_PID': str(os.getpid()),
        'BAHNSPARER_ML_SPILL': spill,
        'DELAY_TABLE_MEMORY_LIMIT': DUCKDB_MEMORY,
        'PYTHONUNBUFFERED': '1',
    })
    return environment


def resource_manifest() -> dict:
    return {
        'policySha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'supervisorSha256': hashlib.sha256(Path(__file__).with_name('ml-safe-run.py').read_bytes()).hexdigest(),
        'conservativeLocalRun': conservative_local_run(),
        'threads': THREADS if conservative_local_run() else None,
        'duckdbMemory': DUCKDB_MEMORY if conservative_local_run() else None,
        'fitRowCap': sample_cap(4_000_000),
        'feederRowCap': sample_cap(400_000, feeder=True),
        'featurePartitions': feature_partition_count(),
    }
