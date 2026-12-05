"""Preview or remove allowlisted local ML storage below the repository."""

from __future__ import annotations

import argparse
import shutil
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ML_ROOT = ROOT / "ml"
TARGETS = {
    "cache": ML_ROOT / "cache",
    "runs": ML_ROOT / "runs",
    "sources": ML_ROOT / "data",
    "bahn-vorhersage-2024": ML_ROOT / "data" / "bahn-vorhersage" / "2024",
}
DECEMBER_2025 = "bahn-vorhersage-2025-december"


def size_bytes(path: Path) -> int:
    """Total regular-file bytes without following symlinks."""
    if not path.exists():
        return 0
    if path.is_file():
        return path.stat().st_size
    return sum(
        item.stat().st_size
        for item in path.rglob("*")
        if item.is_file() and not item.is_symlink()
    )


def selected_targets(scopes: list[str]) -> list[tuple[str, list[Path]]]:
    """Expand the explicit scope list and validate every target."""
    names = ["cache", "runs", "sources"] if "all" in scopes else scopes
    result = []
    root = ML_ROOT.resolve()
    for name in dict.fromkeys(names):
        paths = (
            sorted((ML_ROOT / "data" / "bahn-vorhersage" / "2025").glob("2025-12-*.parquet"))
            if name == DECEMBER_2025
            else [TARGETS[name]]
        )
        for path in paths:
            resolved = path.resolve()
            if path.is_symlink() or resolved == root or not resolved.is_relative_to(root):
                raise ValueError(f"refusing unsafe ML cleanup target: {path}")
        result.append((name, paths))
    return result


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument(
        "scopes", nargs="+", choices=[*TARGETS, DECEMBER_2025, "all"],
        help="allowlisted local data groups to preview or remove",
    )
    parser.add_argument(
        "--apply", action="store_true",
        help="remove the previewed targets; without this flag the command is read-only",
    )
    args = parser.parse_args()
    if not (ML_ROOT / "README.md").is_file():
        sys.exit(f"refusing cleanup without repository marker: {ML_ROOT / 'README.md'}")
    try:
        targets = selected_targets(args.scopes)
    except ValueError as error:
        sys.exit(str(error))
    for name, paths in targets:
        size = sum(size_bytes(path) for path in paths)
        print(f"{name}: {len(paths)} target(s), {size / 1024**3:.2f} GiB")
        for path in paths:
            print(f"  {path}")
    if not args.apply:
        print("dry run; pass --apply to remove exactly these paths")
        return
    for name, paths in targets:
        for path in paths:
            if path.is_dir():
                shutil.rmtree(path)
            elif path.exists():
                path.unlink()
        print(f"removed {name}: {len(paths)} target(s)")


if __name__ == "__main__":
    main()
