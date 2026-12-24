# 0003. Plans as validated documents, changed only through id-addressed ops

Date: 2026-12-11
Status: accepted

## Context

A plan is a deep tree: workouts, optional sections, items that are exercises or supersets,
and set prescriptions (spec §9.2). Three different callers change it: the plan editor, undo,
and in stage 2 the user's own AI agents over MCP. Every change must be saved as a revision with
who made it and why, and "undo this one change" must keep later changes, including when a
later change touched the same thing.

## Options considered

- **A. Normalised tables** (plans, workouts, sections, items, sets), edited row by row. Easy
  to query with SQL, but undo needs a per-table history, every structural change is several
  writes, and agents would need one tool per table.
- **B. Whole documents, replaced on every save.** Simple to store, but a revision would only
  say "the plan became this"; undoing one change while keeping later ones means diffing trees.
- **C. Whole documents changed only through a small set of ops** (`insert`, `update`,
  `delete`, `move`), each addressing an entity by its id. Each revision stores the ops, their
  inverse, the ids they touched, and a snapshot of the document after them.

## Decision

Option C. One pure function, `plans/ops.py: apply_ops(doc, ops)`, is the only way a plan
changes. It is all-or-nothing, re-validates the result as a `PlanDocument`, and returns the
inverse ops and touched ids.

- The editor sends ops. An agent sends the same ops. Undo applies a stored inverse. All three
  go through the same code and the same validation.
- Ops address ids, not list positions, so an op still means the same thing after unrelated
  edits, and a stale edit is detected with `base_revision_id` (409 `plan_changed`).
- The app chooses the id of the revision a request makes (`revision_id`). When the answer is lost
  it sends the same request again, and a revision with that id is made once, so weak signal can
  neither double a change nor have a saved one called "not saved".
- "Undo only this" applies the stored inverse to today's plan, skipping entities that are
  gone, fields that a later revision changed (the newer value wins), moves that a later
  revision moved again, and deletes of anything a later revision worked inside. "Restore as before"
  uses the previous snapshot. Both are new revisions; history is never rewritten.

## Consequences

- No SQL joins into plan internals. Questions such as "which plans use the squat?" read the
  JSON (`snapshot`) in Python or with JSONB operators, not with foreign keys. Exercise slugs
  in a plan are not foreign keys either. Completed workouts must never change with later plan
  edits (spec §9.2), so session logging must not rely on joining into a plan's current shape.
- Referential integrity inside a plan (unique ids, one workout per weekday, two to eight
  superset members) is enforced by the pydantic model, not by the database.
- Every revision stores a full snapshot. Plans are a few tens of kilobytes, so this is cheap
  and makes reading any version a single row.
- Restore is recorded as coarse "replace every workout" ops, so it can itself be undone, but
  it counts every entity as touched for conflict detection.
- The op set is the public editing contract for the frontend and for MCP tools; changing it
  is a versioned API change.
