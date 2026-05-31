from __future__ import annotations

import argparse
import time
from pathlib import Path

from generate_command_center import generate_command_center, write_snapshot


def get_latest_mtime(paths: list[Path]) -> float:
    return max(path.stat().st_mtime for path in paths)


def run_once(data_dir: Path, output_path: Path, frontend_output: Path) -> None:
    result = generate_command_center(data_dir, output_path)
    write_snapshot(frontend_output, result)
    print(
        f"Regenerated snapshots at {time.strftime('%Y-%m-%d %H:%M:%S')} "
        f"({len(result['emails'])} emails)"
    )


def main() -> None:
    parser = argparse.ArgumentParser(description="Watch input data files and regenerate command center snapshots.")
    parser.add_argument("--data-dir", type=Path, default=Path(__file__).resolve().parents[1] / "data")
    parser.add_argument("--output", type=Path, default=Path(__file__).resolve().parents[1] / "output" / "command_center.json")
    parser.add_argument(
        "--frontend-output",
        type=Path,
        default=Path(__file__).resolve().parents[1] / "frontend" / "public" / "command_center.json",
    )
    parser.add_argument("--interval", type=float, default=2.0)
    parser.add_argument("--once", action="store_true", help="Generate once and exit.")

    args = parser.parse_args()

    tracked_files = [
        args.data_dir / "inbox.json",
        args.data_dir / "customers.csv",
        args.data_dir / "services.md",
        args.data_dir / "notes_from_marshall.txt",
    ]

    run_once(args.data_dir, args.output, args.frontend_output)
    if args.once:
        return

    previous_mtime = get_latest_mtime(tracked_files)
    print("Watching for changes in data files...")

    while True:
        time.sleep(args.interval)
        current_mtime = get_latest_mtime(tracked_files)
        if current_mtime > previous_mtime:
            run_once(args.data_dir, args.output, args.frontend_output)
            previous_mtime = current_mtime


if __name__ == "__main__":
    main()
