"""The ML supervisor's parsing of `ps` listings: executables, processes and group RSS."""

from pathlib import Path


def parse_executables(listing: str) -> dict[int, str]:
    """Executable names by PID from `ps -axo pid=,comm=`."""
    executables = {}
    for line in listing.splitlines():
        fields = line.strip().split(None, 1)
        if len(fields) == 2 and fields[0].isdigit():
            executables[int(fields[0])] = Path(fields[1]).name
    return executables


def parse_process_line(line: str) -> dict | None:
    """One `ps -axo pid=,ppid=,pgid=,rss=,command=` row, or None without four numeric columns."""
    fields = line.strip().split(None, 4)
    if len(fields) != 5 or not all(field.isdigit() for field in fields[:4]):
        return None
    return {
        'pid': int(fields[0]),
        'ppid': int(fields[1]),
        'pgid': int(fields[2]),
        'rssBytes': int(fields[3]) * 1024,
        'command': fields[4],
    }


def parse_processes(listing: str, executables: dict[int, str]) -> list[dict]:
    """Every process of a ps listing, with multi-line commands kept together."""
    processes = []
    for line in listing.splitlines():
        process = parse_process_line(line)
        if process is not None:
            process['executable'] = executables.get(process['pid'])
            processes.append(process)
        elif processes and line.strip():
            # ps prints an argument that contains a newline as extra lines.
            # They belong to the previous process, whose RSS is on its first line.
            processes[-1]['command'] += '\n' + line
    return processes


def group_rss_from_listing(listing: str, group: int) -> int:
    """RSS bytes of one process group from `ps -axo pgid=,rss=`.

    Lines that belong to no process group, such as stray text from other
    sessions' command lines, are skipped. A row of the supervised group whose
    RSS is not numeric raises, so it counts as a failed reading.
    """
    total = 0
    for line in listing.splitlines():
        fields = line.split()
        if not fields or not fields[0].isdigit() or int(fields[0]) != group:
            continue
        if len(fields) != 2 or not fields[1].isdigit():
            raise ValueError(f'unreadable RSS for process group {group}: {line.strip()!r}')
        total += int(fields[1]) * 1024
    return total
