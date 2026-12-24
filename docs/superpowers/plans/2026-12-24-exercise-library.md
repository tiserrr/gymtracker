# Exercise library: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 47 missing lifts and common names for badly named imported ones, found through the search that exists.

**Architecture:** Two reviewed YAML files read by the existing seed. Pure functions map them; the upsert by slug stays as it is.

**Tech Stack:** The existing stack. No new dependency, migration, route or screen.

**Spec:** `docs/superpowers/specs/2026-12-24-exercise-library-design.md`.

## Global Constraints

- Branch `exercise-library` from `main`, one pull request. `make check` before every commit; frontend checks need Node 22.
- A slug that exists never changes.
- Our own wording, never copied from another site. No diagnosis is named.
- Nothing in the repository, its tests or the pull request says which lifts the owner trains.

## Review Focus

1. **A duplicate under another name.** A new lift that the dataset already has. Test: Task 2 compares names and aliases; the reviewer also reads the list against `dataset-names.txt`.
2. **A rename that hides the old name.** "Butterfly" must still find the machine fly. Test: Task 1.
3. **A mistyped slug that does nothing, silently.** Tests: Task 1.
4. **One-sidedness changed by a rename.** It would split an existing chart into sides. Test: Task 1.

---

### Task 1: Common names for imported exercises

**Files:** Create `backend/src/gymtracker/exercises/data/dataset-names.yaml`, `backend/tests/data/dataset-names.txt` (880 lines, `slug<TAB>name`, from the pinned commit). Modify `exercises/seed.py`, `tests/test_seed.py`, `tests/test_exercises.py`, `docs/licences.md` (names the new test file).

```python
@dataclass(frozen=True)
class NameOverride:
    slug: str
    name: str | None       # None: the imported name stays
    aliases: tuple[str, ...]

def load_name_overrides() -> dict[str, NameOverride]
def with_common_name(record: ExerciseRecord, override: NameOverride | None) -> ExerciseRecord
```

`with_common_name` puts the imported name first among the aliases when the name changes, without repeating it. `load_library` applies it to dataset records only. `run()` raises `ValueError` naming the slug when a downloaded dataset lacks an override's slug; with `--dataset FILE` (the 41-record sample) that check is skipped.

- [ ] **Step 1: Failing tests:** a rename keeps the slug and gains the old name as an alias; aliases only; no override returns the record unchanged; `is_unilateral` is equal before and after for every override; every override's slug is in `dataset-names.txt`; no new name equals another exercise's name; a downloaded dataset without a slug raises; the sample does not. For search: a sample exercise given an override is found by its new and its old name.
- [ ] **Step 2:** Run `uv run pytest tests/test_seed.py tests/test_exercises.py`. Expected: FAIL.
- [ ] **Step 3:** Read the imported instructions of every row in spec §6, then implement. Drop a row that is not the lift it claims to be and say so in the pull request.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5:** Commit `feat(exercises): common names for imported exercises`.

---

### Task 2: The 47 new exercises and their swaps

**Files:** Create `backend/src/gymtracker/exercises/data/strength-exercises.yaml`. Modify `exercises/seed.py` (`load_custom_exercises` reads both files), `data/substitutions.yaml`, `tests/test_seed.py`.

Slugs are the names in lower case with hyphens (`landmine-press`). `equipment`, muscles and `pattern` use only values the library already has. A landmine is `barbell`; a safety bar is `barbell`; a belt or pendulum squat is `machine`. Carries, holds, bear crawl and cardio have `measure: time`.

A swap may only point at slugs in the 41-record sample or in our own files, because tests and e2e seed from the sample.

- [ ] **Step 1: Failing tests:** all 47 names of spec §5 are present; slugs are unique across both files and the dataset; no name or alias equals an imported name, a new imported name or an alias of another exercise, ignoring case, spaces and hyphens; each has instructions, 2 or 3 cues and at least one primary muscle; equipment and muscles are known values; carries, holds and cardio are timed; at least 15 new swaps. `body_areas` stays required in `custom-exercises.yaml` only.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Write the entries.
- [ ] **Step 4:** Run. Expected: PASS. A second person or a fresh reviewer reads all 47 for correctness and safety of the instructions.
- [ ] **Step 5:** Commit `feat(exercises): 47 common lifts with cues and swaps`.

---

### Task 3: Check in the app, then go live

**Files:** Create `docs/going-live-exercise-library.md`.

- [ ] **Step 1:** Seed the full dataset into the local database. Search in the running app for: landmine press, bulgarian, pec deck, nordic, assault bike, butterfly. Each finds the right exercise near the top.
- [ ] **Step 2:** Add Landmine Press to an invented plan, log it one side at a time, and see it in Progress. Do the same for Suitcase Carry with a weight and a time. Look at both on a phone and a computer: the disc with initials, no overlap.
- [ ] **Step 3:** Open a plan and a logged workout made before the change with a renamed exercise: nothing is missing, only the name is new.
- [ ] **Step 4:** `make check && make e2e`. Audit the branch for personal data. Commit the checklist and open the pull request after the owner's yes.
- [ ] **Step 5:** After the owner merges and the deploy is green, with the owner's yes, run the seed on the server (`docker compose ... --profile tools run --rm seed`) and repeat Step 1's searches there.
