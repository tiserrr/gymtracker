"""Fail when a rule module listed in pyproject.toml is not fully covered.

`make check` runs pytest with `--cov-report=json`, which writes coverage.json. The modules named in
`[tool.gymtracker] full_coverage` (paths under src/gymtracker) must have every line run and every
branch taken in both directions. Each gap is printed; the exit code is 1 if there is any gap, or
if a listed file is missing from the report (renamed, or never imported by a test).
"""

import json
import sys
import tomllib
from pathlib import Path

PACKAGE_DIR = "src/gymtracker"


def gaps(report: dict[str, object], listed: list[str]) -> list[str]:
    """One message per uncovered line or partial branch, and per listed file not measured."""
    files = report["files"]
    assert isinstance(files, dict)
    problems: list[str] = []
    for name in listed:
        entry = files.get(f"{PACKAGE_DIR}/{name}")
        if entry is None:
            problems.append(f"{name}: not in the coverage report")
            continue
        problems += [f"{name}: line {n} never runs" for n in entry["missing_lines"]]
        problems += [
            f"{name}: line {a} never goes to {'the end' if b < 0 else f'line {b}'}"
            for a, b in entry["missing_branches"]
        ]
    return problems


def main(pyproject: Path = Path("pyproject.toml"), report: Path = Path("coverage.json")) -> int:
    listed = tomllib.loads(pyproject.read_text())["tool"]["gymtracker"]["full_coverage"]
    problems = gaps(json.loads(report.read_text()), listed)
    for problem in problems:
        print(problem)
    if problems:
        print("These modules must stay at 100% line and branch coverage.")
    return 1 if problems else 0


if __name__ == "__main__":
    sys.exit(main())
