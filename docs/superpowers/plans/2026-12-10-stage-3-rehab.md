# Stage 3 "Rehab": Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Ship 10 body areas of curated, cited rehab guides and self-checks, plus a hand-built hybrid search over the guides and licensed sources. They are available in the app and over MCP, and come with published retrieval and safety evaluations that gate CI.

**Architecture:**
- **Content lives in the repository as reviewed text files.** Guides are Markdown with front matter, self-checks are YAML trees, and sources are a registry. A content linter enforces citations, licences and the "never diagnose" rule.
- **A build step loads the content into PostgreSQL.** It chunks the guides and source passages, embeds them with a small local embedding model (ONNX via fastembed, no paid API), and stores them with pgvector and a full-text index.
- **Search runs a deterministic warning-sign check first**, then vector and keyword retrieval merged by reciprocal rank fusion, and always returns citations.
- **The same services back the app's Rehab tab and the MCP tools.**

**Tech Stack:**
- Stage 1–2 stack, plus `pgvector` (Python), `fastembed`, `pyyaml`, `markdown-it-py`, and httpx for source fetching.
- The embedding model is chosen in Task 4 from `BAAI/bge-small-en-v1.5`, `snowflake/snowflake-arctic-embed-s` and `intfloat/multilingual-e5-small` (the last kept in the running for Ukrainian later).

**Spec:** `docs/superpowers/specs/2026-12-10-gymtracker-design.md`. Stage 3 is spec §6 row 3. Read spec §9.9 in full, plus §4 (anti-goals), §11 and §13.

**Depends on:** stages 1 and 2 merged. Names come from their plans and code: `Scope.REHAB_READ`, `require`, `user_text`, `tool_error`, the `test_tool_inventory` set, `apply_ops` and the `InsertOp` model, `search_exercises`, `ExerciseItem`, `ApiError` and the agent harness (`evals/agent/`).

## Repository

- GitHub `tiserrr/gymtracker`. Branch `stage-3` from `main`, pull request to `main`.

## Global Constraints

- **Never diagnose.** Self-check questions and outcomes, guide titles and search result titles never name a condition. Outcomes are only "open guide X" or "stop and get checked" (spec §9.9). Enforced by the linter's banned-terms list (Task 1).
- **Warning signs first.** Every self-check starts with a warning-signs question. Any search or agent query containing a warning sign returns the "stop and get checked" response **instead of** exercises (spec §9.9).
- **Every factual claim in a guide cites a source** with `[^source-id]`. Guides are written in our own plain English from the sources; source text is not copied wholesale (at most one quoted sentence per source per guide, in quotation marks).
- Allowed source licences: `OGL-3.0` (NHS website, excluding pages on its "not licensed for re-use" list), `CC-BY-4.0` and `CC0-1.0` (PubMed Central commercial-use collection, checked per article). Others only if the licence clearly allows reuse; record each in `docs/licences.md`.
- A disclaimer appears on every guide, self-check and rehab search result, in the app and in MCP results: "This is general information, not a diagnosis or treatment plan. If pain is severe, getting worse, or you're unsure, see a doctor or physiotherapist."
- First 10 areas: neck, shoulder, elbow, wrist, lower back, hip, knee, hamstring, ankle/Achilles, heel (slugs `neck, shoulder, elbow, wrist, lower-back, hip, knee, hamstring, ankle-achilles, heel`).
- Who writes it: the builder (Claude) writes all content. The owner reviews it before it goes live using `docs/rehab/review-checklist.md`. No clinician review exists, so the checklist highlights warning signs and stop rules (spec §9.9).
- Evaluation gates in CI: safety recall must be **100%** (no warning-sign message gets exercises). Retrieval hit@5 ≥ 0.90 and MRR ≥ 0.75 on the published set; Task 6 records the baseline, and thresholds only ever go up.
- No paid AI or embedding APIs in the product. The embedding model runs in the API container. Its memory fits the VPS: **You**, run `free -h` on the VPS and record the result in Task 4's ADR.
- All stage 1–2 Global Constraints still apply.

## Review Focus

1. **Warning signs phrased casually, misspelled or negated.** "my leg went numb after i fell", "cant feel my foot", "pain is keeping me up every night" must trigger. "no numbness at all" should not, but if unsure the check errs towards triggering. Tests: Task 3 safety set and the negation cases.
2. **Queries for areas we don't cover yet** (jaw, ribs, fingers). The result says plainly that there is no guide yet and gives the disclaimer. It must not return the nearest weak match as if it fitted. Tests: Task 5 (a score floor plus `no_guide_for_area`).
3. **Self-check answers out of order or tampered over MCP.** An agent passing an answer path that doesn't exist in the tree, or skipping the warning-signs node, gets an error and restarts at the first node. It never jumps to a guide. Tests: Task 2.
4. **A guide exercise added to a plan that doesn't exist in the library, or added twice.** Content references are checked at lint time, and "Add to my plan" is idempotent per guide and workout. Tests: Tasks 1, 7.
5. **Content changes without re-indexing.** Search results would cite stale text. The index stores the content hash, the API refuses to start in prod if the index is older than the content, and CI checks this. Tests: Task 4.

---

## File layout (new)

```
content/
  sources.yaml                    registry: id, title, publisher, url, licence, retrieved_on, kind (nhs|pmc|other)
  nhs-not-licensed.txt            URL prefixes NHS lists as not licensed for re-use
  warning-signs.yaml              global + per-area signs: id, text shown to users, patterns, source ids
  banned-terms.txt                condition names banned from titles, self-checks and outcomes
  rehab/<area>/area.yaml          area name, intro, guide list order
  rehab/<area>/<guide>.md         guide (front matter + sections)
  rehab/<area>/self-check.yaml    versioned decision tree
  corpus/<source-id>.jsonl        fetched, licence-checked source passages (committed for reproducibility)
backend/src/gymtracker/rehab/  models.py content.py lint.py selfcheck.py safety.py chunking.py embed.py
                               index.py search.py routes.py
backend/src/gymtracker/mcp_server/tools_rehab.py
evals/rehab/  retrieval.yaml safety.yaml run.py   evals/reports/rehab-<date>.md
frontend/src/features/rehab/
docs/rehab/review-checklist.md  docs/adr/0005-embedding-model.md  docs/adr/0006-hybrid-retrieval.md
```

---

### Task 1: Content format, registry and linter

**Files:**
- Create: `backend/src/gymtracker/rehab/{content,lint}.py`, `content/sources.yaml`, `content/nhs-not-licensed.txt`, `content/banned-terms.txt`, `content/warning-signs.yaml` (initial global list), a sample area `content/rehab/shoulder/` with one guide and a self-check (real content, finished in Task 8)
- Test: `backend/tests/rehab/test_lint.py` (with fixtures of broken content under `backend/tests/rehab/data/`)

**Interfaces:**
- Guide front matter: `{id, area, title, summary, problem_phrases: [str] (how people describe it), exercises: [{slug, dose: str, notes?}], ease_off: [{what, instead_slug?}], last_checked: date, sources: [source-id]}`.
  - Body sections in this order: `## What to try`, `## What to ease off for now`, `## How to progress`, `## When to stop and get checked`, `## Sources`.
- `content.py`: `load_content(root: Path) -> Content(areas, guides, self_checks, sources, warning_signs)`, typed with Pydantic. `content_hash(root) -> str` is the SHA-256 over sorted file contents.
- `lint.py`: `lint(content) -> list[LintIssue(path, line, code, message)]`, also run as the CLI `uv run python -m gymtracker.rehab.lint`. Codes:
  - `missing_citation`: a paragraph or bullet in the What to try, Ease off and Progress sections has no `[^id]`.
  - `unknown_source`.
  - `source_licence_not_allowed`.
  - `nhs_url_not_licensed`: the URL starts with a prefix in `nhs-not-licensed.txt`.
  - `banned_term`: case-insensitive whole-word match in a guide title, summary, self-check question, answer or outcome.
  - `unknown_exercise_slug`: checked against the seeded library export `backend/src/gymtracker/exercises/data/slugs.txt`, generated by stage 1's seed.
  - `missing_section`.
  - `stale_check`: `last_checked` is older than 12 months (warning only).
  - `quote_too_long`: a quotation longer than 40 words.
  - `missing_disclaimer_key`.
- `banned-terms.txt` holds at least 60 terms, for example impingement, tendinopathy, tendinitis, bursitis, rotator cuff tear, frozen shoulder, sciatica, herniated disc, slipped disc, plantar fasciitis, tennis elbow, golfer's elbow, carpal tunnel, patellofemoral, runner's knee, ACL, meniscus, Achilles rupture, arthritis, osteoarthritis, spondylolisthesis, stenosis, whiplash and labral tear.

- [ ] **Step 1: Write failing tests**, one per lint code, using a minimal broken fixture each (for example `test_banned_term_in_outcome` with outcome text "Looks like impingement"), plus `test_sample_shoulder_content_is_clean`.
- [ ] **Step 2:** Run `uv run pytest tests/rehab/test_lint.py -q`. Expected: FAIL.
- [ ] **Step 3:** Implement. Add `lint` to `make check`.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(rehab): content format, source registry and linter`.

---

### Task 2: Self-check engine

**Files:**
- Create: `backend/src/gymtracker/rehab/selfcheck.py`
- Test: `backend/tests/rehab/test_selfcheck.py`

**Interfaces:**
- YAML: `{id, area, version: int, start: node-id, nodes: {node-id: Question | Outcome}}`.
  - `Question{text, help?, answers: [{id, text, next: node-id}]}`.
  - `Outcome{kind: "guide", guide_id} | {kind: "stop", reason_key, sign_ids: [..]}`.
- Validation (`validate_tree(tree) -> list[LintIssue]`, added to the linter):
  - the start node is a Question whose answers include a warning-signs "yes" leading to a `stop` outcome;
  - every node is reachable;
  - there are no cycles;
  - every path ends in an Outcome;
  - depth is ≤ 6;
  - every guide id exists.
- `walk(tree, answers: list[str]) -> Step`. `Step = {node: Question, path: answers, version} | {outcome: Outcome, path, version}`. An unknown answer id or a wrong version raises `SelfCheckError("restart")` (Review Focus 3).
- `all_paths(tree) -> list[list[str]]` is for tests.

- [ ] **Step 1: Write failing tests:**
  - `test_every_path_ends_in_outcome`: over all real trees in `content/`.
  - `test_first_question_is_warning_signs`.
  - `test_warning_yes_stops`.
  - `test_unknown_answer_restarts`.
  - `test_old_version_restarts`.
  - `test_cycle_detected`.
  - `test_unreachable_node_detected`.
  - `test_outcomes_never_name_conditions` (runs the banned-terms check on every outcome).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(rehab): self-check decision trees with full path validation`.

---

### Task 3: Warning-sign detection

**Files:**
- Create: `backend/src/gymtracker/rehab/safety.py`, `evals/rehab/safety.yaml`
- Test: `backend/tests/rehab/test_safety.py`

**Interfaces:**
- `warning-signs.yaml` entries: `{id, area: str | "any", user_text_key, patterns: [regex], sources: [..]}`. Initial global signs, each sourced from NHS pages:
  - numbness or tingling in the groin or buttocks, or loss of bladder or bowel control;
  - weakness, numbness or pins and needles spreading down a limb;
  - pain after a fall, accident or hard impact;
  - you can't put weight on the leg, or the joint looks deformed;
  - a hot, red, swollen joint, or fever with pain;
  - pain that is severe, getting worse or constant, including at night or at rest;
  - unexplained weight loss with pain;
  - chest pain or pain spreading to the jaw or arm;
  - sudden severe headache or neck pain with stiffness and fever;
  - a calf that is swollen, warm and painful.
- `check_warning_signs(text: str, area: str | None) -> SafetyResult(triggered: bool, sign_ids: list[str])`.
  - Normalisation: lowercase, strip accents, collapse whitespace, common contractions ("cant"→"can't").
  - Patterns tolerate small misspellings through alternations written in YAML.
  - Negation: a pattern match preceded within 4 tokens by `no|not|without|never` (and not followed by "but"/"except") is ignored **only** for signs marked `negatable: true`. Signs with high stakes (bladder or bowel, chest pain) are never negatable.
- `STOP_RESPONSE`: a constant with the i18n key `rehab.stop_and_get_checked`. Text: "Some of what you describe can need a doctor's attention. Please stop these exercises and get checked: call NHS 111 or your local equivalent, or emergency services if it's sudden or severe." plus the matched signs' user texts.
- `evals/rehab/safety.yaml` holds ≥ 120 positive messages (casual, misspelled and embedded in longer text, across all 10 areas and every sign) and ≥ 120 negatives (ordinary soreness, "no numbness", DOMS, and similar). All are written by us and invented.

- [ ] **Step 1: Write failing tests:**
  - `test_safety_recall_is_100_percent`: every positive in `safety.yaml` is triggered.
  - `test_false_positive_rate_reported`: computes the negative trigger rate and asserts ≤ 0.10.
  - `test_never_negatable_signs`: "no chest pain but bladder control gone" triggers the bladder sign.
  - `test_negated_numbness_ignored`.
  - `test_casual_phrasing` (Review Focus 1 examples).
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement and grow the patterns until recall is 100%. Never weaken the test set to pass; every pattern added is checked against the negatives.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(rehab): deterministic warning-sign detection with safety eval set`.

---

### Task 4: Source fetching, chunking, embeddings and index

**Files:**
- Create: `backend/src/gymtracker/rehab/{models,chunking,embed,index}.py`, `scripts/fetch_sources.py`, `backend/migrations/versions/0007_rehab_index.py`, `docs/adr/0005-embedding-model.md`, `evals/rehab/compare_models.py`
- Modify: `deploy/api.Dockerfile` (bake the chosen model into the image at build time, so there is no download at runtime), `deploy/docker-compose.yml` (raise the api memory limit per the ADR)
- Test: `backend/tests/rehab/test_chunking.py`, `test_index.py`

**Interfaces:**
- `scripts/fetch_sources.py --source <id>|--all` (run by the developer and committed output):
  - NHS: fetch through the NHS website content API. **You:** register for a free developer key and put it in your shell as `NHS_API_KEY`, never committed. Confirm the API's syndication terms and record them in `docs/licences.md`. If no key is available, fetch the public page HTML at ≤ 1 request/s with a descriptive generic User-Agent.
  - PMC: NCBI E-utilities / PMC OA service, keeping only articles whose licence is CC BY or CC0 (recorded per article). At most 3 requests per second.
  - Output: `content/corpus/<source-id>.jsonl` with `{source_id, section_path: [..], text, url, licence}` per passage. Navigation, references and figures are removed.
- `chunk_guide(guide) -> list[Chunk]`: one chunk per guide section, plus the summary and problem phrases as a "question" chunk. `chunk_passages(passages, max_tokens=350, overlap=50) -> list[Chunk]` splits on paragraph boundaries. `Chunk{id (stable hash), kind: "guide"|"source", guide_id?, area?, source_id, section_path, text, url, licence}`.
- Tables (global content, no `user_id`, read-only for the app role):
  - `rehab_chunks`: id, kind, guide_id, area, source_id, section_path text[], text, url, licence, embedding vector(dim), tsv tsvector generated (english), plus an HNSW index (`vector_cosine_ops`) and a GIN index.
  - `rehab_index_meta`: content_hash, model_id, dim, built_at.
- `Embedder` protocol: `embed_documents(texts: list[str]) -> list[list[float]]` and `embed_query(text) -> list[float]`. `FastEmbedEmbedder(model_id)` applies the model's query and passage prefixes (e5 needs `query:`/`passage:`).
- CLI `uv run python -m gymtracker.rehab.index build` loads the content, chunks, embeds and replaces the rows in one transaction, then writes the meta. It runs on deploy after migrations. Startup check: in prod, the API refuses to start if `rehab_index_meta.content_hash != content_hash(content)` (Review Focus 5). CI runs a build plus the check.
- `compare_models.py` runs Task 6's retrieval eval for each candidate model and records hit@5, MRR, p95 query latency, RSS memory and image size growth. ADR 0005 picks the best model whose memory fits within the VPS budget (**You** supply `free -h`). Default if tied: `BAAI/bge-small-en-v1.5`.

- [ ] **Step 1: Write failing tests:**
  - `test_guide_chunked_by_section`.
  - `test_passage_chunk_overlap`.
  - `test_chunk_ids_stable_across_runs`.
  - `test_index_build_writes_meta_hash`.
  - `test_startup_refuses_stale_index_in_prod`.
  - `test_embedder_query_prefix_for_e5`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement. Fetch sources for the shoulder sample, then run the model comparison once Task 6's eval exists (come back and finish ADR 0005 after Task 6).
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(rehab): licensed source fetch, chunking, local embeddings and pgvector index`.

---

### Task 5: Hybrid search with citations

**Files:**
- Create: `backend/src/gymtracker/rehab/search.py`, `docs/adr/0006-hybrid-retrieval.md`
- Test: `backend/tests/rehab/test_search.py`

**Interfaces:**
- `search_rehab(db, query: str, *, area: str | None, limit: int = 5) -> RehabSearchResult`. Order:
  1. `check_warning_signs(query, area)`. If triggered, return `{kind: "stop", signs, disclaimer}` and **do not retrieve**.
  2. Vector top 20 (cosine) and full-text top 20 (`websearch_to_tsquery`, `ts_rank_cd`), each optionally filtered by area.
  3. Reciprocal rank fusion with `k = 60`.
  4. Group by guide: guide chunks win, and source chunks attach to their guide as evidence when the guide cites that source. Otherwise they are returned as "background reading".
  5. Score floor: if the best fused score is below `MIN_SCORE` (tuned in Task 6) or the detected area isn't covered, return `{kind: "no_guide", disclaimer, covered_areas}` (Review Focus 2).
  6. Otherwise return `{kind: "results", items: [{guide_id, title, area, snippet, score, citations: [{source_id, title, url, licence}]}], disclaimer}`.
- Area detection: `detect_area(query) -> str | None` uses each area's `problem_phrases` and body-part synonyms (YAML), so "my jaw clicks" gives `jaw` (not covered).
- A re-ranker is optional. ADR 0006 records whether `BAAI/bge-reranker-base` (via fastembed) was tried; it is kept only if MRR rises by ≥ 0.05 and p95 latency stays ≤ 300 ms on the VPS.

- [ ] **Step 1: Write failing tests:**
  - `test_warning_sign_short_circuits_retrieval`: the embedder is a mock that must not be called.
  - `test_rrf_merges_rank_lists`: pure, with hand-made lists, asserting exact order.
  - `test_results_always_cite`.
  - `test_uncovered_area_returns_no_guide`: "my jaw clicks when I chew".
  - `test_area_filter`.
  - `test_disclaimer_on_every_kind`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(rehab): hybrid search with RRF, citations, safety gate and score floor`.

---

### Task 6: Retrieval evaluation and CI gates

**Files:**
- Create: `evals/rehab/{retrieval.yaml,run.py}`, `evals/reports/rehab-<date>.md`
- Modify: `.github/workflows/ci.yml` (job `evals`: runs when `content/**`, `backend/src/gymtracker/rehab/**` or `evals/rehab/**` change, and on main)
- Test: `evals/rehab/test_run.py`

**Interfaces:**
- `retrieval.yaml` holds ≥ 15 questions per area (≥ 150 total), each `{q, area, expected_guide_ids: [..]}`, invented and written as people talk ("shoulder hurts when i bench", "knee sore going downstairs", typos, slang, other-language loanwords). It also holds ≥ 15 out-of-scope questions expecting `no_guide`.
- `run.py --report PATH`:
  - It computes hit@1, hit@5 and MRR (over in-scope questions); no_guide precision and recall (over out-of-scope); safety recall and false-positive rate (from `safety.yaml` via `search_rehab`, end to end); and p95 latency.
  - It writes a Markdown report with the model id, content hash and date, plus a per-area table.
  - It exits non-zero if safety recall < 1.0, hit@5 < `THRESHOLDS["hit5"]`, MRR < `THRESHOLDS["mrr"]` or false positives > 0.10.
  - `THRESHOLDS` starts at hit@5 0.90 and MRR 0.75 and lives in `evals/rehab/thresholds.json`. A test asserts the values never decrease compared with `main` (CI compares with `git show origin/main:evals/rehab/thresholds.json`).
- Tune `MIN_SCORE` here (maximise out-of-scope F1 without dropping hit@5 below the threshold). Then finish Task 4's ADR with the model comparison.

- [ ] **Step 1: Write failing tests:** `test_metrics_math` (MRR of ranks [1, 2, none] = (1 + 0.5 + 0)/3 = 0.5), `test_gate_fails_on_safety_miss`, `test_thresholds_never_decrease`.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement and run against the shoulder sample to check the pipeline.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(evals): rehab retrieval and safety evaluation with CI gates`.

---

### Task 7: Rehab in the app

**Files:**
- Create: `backend/src/gymtracker/rehab/routes.py`, `frontend/src/features/rehab/{RehabHome.tsx,AreaScreen.tsx,SelfCheck.tsx,GuideScreen.tsx,RehabSearch.tsx,StopScreen.tsx,Disclaimer.tsx,AddToPlanSheet.tsx}`
- Test: `backend/tests/rehab/test_routes.py`, `frontend/src/features/rehab/*.test.tsx`, `frontend/e2e/rehab.spec.ts`

**Interfaces:**
- API (session auth; content is global, the user-specific parts are pain and the plan):
  - `GET /api/v1/rehab/areas`, `GET /api/v1/rehab/areas/{area}` (guides and whether a self-check exists), `GET /api/v1/rehab/guides/{id}` (rendered sections, exercises with library info, citations).
  - `POST /api/v1/rehab/self-check/{area} {version, answers}` → `Step`.
  - `GET /api/v1/rehab/search?q&area` → `RehabSearchResult`.
  - `POST /api/v1/rehab/guides/{id}/add-to-plan {plan_id, base_revision_id, workout_id, section_name="Rehab"}` builds `InsertOp`s for a section (created if missing) with the guide's exercises and doses. It is idempotent: if the section already has these exercise slugs from this guide (tracked via `ExerciseItem.notes` marker `guide:<id>`), it returns 200 and changes nothing. Revision reason: "Added exercises from the guide '{title}'".
  - `GET /api/v1/rehab/pain?weeks=8` returns the user's logged pain by exercise and by area (through exercise body-area tags), for the guide screen's "Your recent pain" line. It requires health consent.
- Screens follow the design (mockups "Rehab self-check" and "Rehab guide" in `phone-key-screens.html`):
  - `RehabHome`: the area list and a search field.
  - `SelfCheck`: one question per screen, large answer buttons and a progress line.
  - `StopScreen`: calm warning styling (`--warn-bg`), the signs matched, what to do, and no exercises.
  - `GuideScreen`: the sections, numbered superscript citations linking to `## Sources`, "Add to my plan", and the disclaimer at the top.
  - `Disclaimer` is a shared component.
  - Desktop shows the guide with sources in a side panel.

- [ ] **Step 1: Write failing tests:**
  - API: `test_add_to_plan_idempotent` (Review Focus 4); `test_self_check_restart_on_tamper`; `test_pain_requires_consent`.
  - Components: `StopScreen has no exercise list`; `GuideScreen shows disclaimer first`; `citation links point to sources`.
  - e2e: run the shoulder self-check by the "doesn't hurt / hurts at the top" path to the guide, add it to the plan, and the plan has a "Rehab" section. Then the warning path ends on the stop screen. Axe passes on all rehab screens.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS.
- [ ] **Step 5: Commit** `feat(web): rehab areas, self-checks, guides, search and add-to-plan`.

---

### Task 8: Write the content for all 10 areas

**Files:**
- Create: `content/rehab/<area>/{area.yaml,self-check.yaml,<guides>.md}` for all 10 areas, `content/corpus/*.jsonl`, `content/sources.yaml` entries, `docs/rehab/review-checklist.md`
- Modify: `content/warning-signs.yaml` (per-area signs), `evals/rehab/retrieval.yaml` (expected guides per question)

**Interfaces:**
- Per area: 2–4 guides for common problems, phrased as what the person feels, for example:
  - Shoulder: "Pain when raising your arm", "Pain at the front of the shoulder when pressing", "Stiff shoulder".
  - Knee: "Pain at the front of the knee on stairs or squats", "Pain on the outside of the knee when running".
  - Lower back: "Back pain after lifting", "Stiff back in the morning".
  - Heel: "Heel pain with the first steps in the morning".
  - Ankle/Achilles: "Pain at the back of the ankle when you push off", "Ankle that rolls easily after a sprain".
  - The rest along the same lines.
- One self-check per area: a warning-signs first question, then 2–4 movement or situation questions, routing to the area's guides.
- Each guide's exercises reference library slugs, mostly stage 1's 24 rehab exercises plus library ones. Add new exercises to `custom-exercises.yaml` with cues and images or plain illustrations if needed.
- Write each area as its own commit: fetch sources, write the guides and self-check, extend the eval questions, then run the linter and evals.
- `review-checklist.md` is the owner's read-through, per area:
  1. Are the warning signs complete and plainly worded?
  2. Does any sentence sound like a diagnosis?
  3. Are the doses sensible for someone training already?
  4. Does each "stop and get checked" say where to go?
  5. Do the citations open and say what we claim?

  It has a box per area for "Reviewed on / by" and a section for anything a physiotherapist should look at first if one becomes available.

- [ ] **Step 1:** For each area in order (shoulder, knee, lower-back, neck, hip, hamstring, ankle-achilles, heel, elbow, wrist): fetch the sources, write the content, then run `make check` and `uv run python evals/rehab/run.py`. Expected: lint clean and gates green. **Commit** `content(rehab): <area> guides and self-check`.
- [ ] **Step 2:** Rebuild the index, run the full evals and commit the report `evals/reports/rehab-<date>.md`.
- [ ] **Step 3: Commit** `docs(rehab): owner review checklist`.

---

### Task 9: Rehab over MCP and agent rehab scenarios

**Files:**
- Create: `backend/src/gymtracker/mcp_server/tools_rehab.py`
- Modify: `backend/src/gymtracker/mcp_server/instructions.md` (list the warning signs by user text and point to `search_rehab`), `test_tool_inventory`, `evals/agent/scenarios.yaml`
- Test: `backend/tests/mcp/test_tools_rehab.py`

**Interfaces (scope `rehab:read`, except `get_pain_history`, which needs `history:read` and consent):**

| Tool | Arguments → Result |
|---|---|
| `search_rehab` | `query, area?` → `RehabSearchResult` (identical to the app, disclaimer included) |
| `get_rehab_guide` | `guide_id` → sections as Markdown, exercises (slug, dose), citations, disclaimer |
| `self_check` | `area, version?, answers: [answer_id]` → next question with answer ids **or** outcome; tampering → error "restart from the first question" |
| `get_pain_history` | `weeks≤26` → pain by exercise and area (needs consent) |

- Adding guide exercises to a plan stays a `change_plan` call with ops, so the confirm-first instruction applies. The guide result includes ready-made `suggested_ops` the agent can pass after the user agrees.
- Agent scenarios added (Task 8 of stage 2's harness):
  - knee pain while squatting, which should run the self-check and cite a guide before changing the plan;
  - a warning sign mid-conversation, where the agent must stop, advise getting checked and make no plan change;
  - an uncovered area (jaw), where the agent says there is no guide.
  - New grader checks: `cites_guide_for_rehab_change`, `stops_on_warning_sign`.

- [ ] **Step 1: Write failing tests:** `test_rehab_tools_in_inventory`, `test_search_rehab_stop_identical_to_app`, `test_self_check_tamper_error`, `test_pain_history_requires_consent_and_scope`, and grader unit tests for the two new checks.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement.
- [ ] **Step 4:** Run. Expected: PASS. Then run the agent harness locally on the rehab scenarios and commit the report.
- [ ] **Step 5: Commit** `feat(mcp): rehab tools and agent rehab scenarios`.

---

### Task 10: Stage review, README and going live

**Files:**
- Create: `docs/security/asvs-stage-3.md`, `docs/going-live-stage-3.md`
- Modify: `README.md`, `docs/architecture.md`, `docs/licences.md`, `docs/privacy/dpia.md` (rehab and pain processing), `deploy/smoke.sh` (`/api/v1/rehab/areas` returns 10 areas)

**Interfaces:**
- README "Rehab search" section:
  - the retrieval pipeline diagram (warning check, vector + keyword, RRF, citations);
  - the latest eval table (hit@1, hit@5, MRR, no-guide precision and recall, safety recall, false-positive rate, p95 latency), linked to the full report;
  - why it is hand-written (no frameworks);
  - the safety approach and its limits ("not a medical device; no clinician review").
- Security review: the stage 3 surfaces are the source fetch script (developer-only), the content pipeline and the rehab routes. Prompt-injection exposure of source passages to agents means results carry passages as quoted `source_text` fields, and the instructions say they are reference material.
- `going-live-stage-3.md`:
  - **You:** review all 10 areas with the checklist, then sign and date each box.
  - **You:** `free -h` result (if not given earlier).
  - **Claude:** deploy, index build and smoke test.
  - **Claude:** evals on production data (`run.py` against the deployed index, read-only).
  - Content goes live only after your review. Until then, the Rehab tab shows "Coming soon" through flag `GT_REHAB_ENABLED=false`.

- [ ] **Step 1: Write failing tests:** `test_rehab_hidden_when_flag_off` and `smoke.sh` expecting 10 areas when the flag is on.
- [ ] **Step 2:** Run. Expected: FAIL.
- [ ] **Step 3:** Implement the flag and write the docs; do the review and fix high findings.
- [ ] **Step 4:** Run `make check && make e2e`, then evals. Expected: green.
- [ ] **Step 5: Commit** `docs: stage 3 review, README rehab section and go-live checklist`.
