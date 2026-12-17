import importlib.util
import json
from collections.abc import Mapping
from pathlib import Path
from types import ModuleType

import pytest


def _load() -> ModuleType:
    path = Path(__file__).parent.parent / "scripts" / "check_full_coverage.py"
    spec = importlib.util.spec_from_file_location("check_full_coverage", path)
    assert spec is not None
    assert spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


check = _load()


def _run(tmp_path: Path, files: Mapping[str, object], listed: str) -> int:
    (tmp_path / "pyproject.toml").write_text(f"[tool.gymtracker]\nfull_coverage = {listed}\n")
    (tmp_path / "coverage.json").write_text(json.dumps({"files": files}))
    return int(check.main(tmp_path / "pyproject.toml", tmp_path / "coverage.json"))


def _entry(lines: list[int], branches: list[list[int]]) -> dict[str, object]:
    return {"missing_lines": lines, "missing_branches": branches}


def test_passes_when_every_listed_file_is_fully_covered(tmp_path: Path) -> None:
    files = {"src/gymtracker/a.py": _entry([], []), "src/gymtracker/b.py": _entry([9], [])}
    assert _run(tmp_path, files, '["a.py"]') == 0


def test_fails_naming_an_uncovered_line_and_a_partial_branch(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    files = {"src/gymtracker/a.py": _entry([4], [[7, 9], [12, -1]])}
    assert _run(tmp_path, files, '["a.py"]') == 1
    out = capsys.readouterr().out
    assert "a.py: line 4 never runs" in out
    assert "line 7 never goes to line 9" in out
    assert "line 12 never goes to the end" in out


def test_fails_when_a_listed_file_is_missing_from_the_report(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    assert _run(tmp_path, {}, '["gone.py"]') == 1
    assert "gone.py: not in the coverage report" in capsys.readouterr().out
