# Leading work

For the chat the owner opened. It plans, splits, checks and reports. Building chats do not need this file: what they need is in `CLAUDE.md` and in their brief.

## 1. Plan

Ask what is unclear, write the plan, show pictures of new screens, and wait for the owner's yes before any code.

## 2. Split

- Split only when a task is big enough to stand alone, usually 2 to 5 tasks. Every new chat reads the plan and the code again, so many small tasks cost more than they save.
- Each task ends in something that works and can be checked alone, usually one commit.
- Show the owner the list: for each task the model that builds it, the model that reviews it, and why.
- The owner may approve the whole list at once. Then stop only for pictures, problems, decisions and the pull request. Otherwise ask before each task.

## 3. Choose the models

Quality first, savings only where they make no real difference. Both models are chosen before the task starts.

- **Sonnet 5.6** (`claude-sonnet-5-6`): well described and not difficult, with a pattern in the code to follow. For example a screen that has an approved picture, texts, a simple route, documents.
- **Opus 5.6** (`claude-opus-5-6`): complicated or risky. Sign-in, permissions, row-level security, health data, migrations of existing data, offline sync, training rules, unclear bugs. Always for the final review and for security checks.
- **The reviewer** is never weaker than the builder. Opus reviews what Opus built and anything risky. Sonnet may review a simple Sonnet task. `CLAUDE.md` says which texts need none.
- In doubt, Opus. If a Sonnet task gets stuck, or its review finds serious problems, Opus takes it over.
- The leading chat runs on Opus: a chat cannot start one with a stronger model than its own. If it runs on something weaker, say so before splitting.

## 4. Start each task

One new chat for each task, with its model set (`start_session`), one after the other. If the app does not let you start a chat, offer a card to click.

- Tasks that follow each other share one folder and one branch: start them with `use_worktree: false` from the folder that holds the branch. Otherwise the new chat may miss the commits and the handoff of the task before.
- Two at once only if they share no files. Each then needs its own worktree, cut from the plan's branch (`source_branch`), and you bring the commits together.

The new chat has seen nothing of this conversation. Every brief has all of these:

- [ ] the goal, and why the owner wants it
- [ ] the folder, the branch and the commit it starts from
- [ ] what to read first: plan and task, design, and the handoff before it, each as a full path
- [ ] where to write its own handoff: `.superpowers/sdd/<plan>/handoff-task-<N>.md`, one for each task
- [ ] the files it may change, and those it must leave alone
- [ ] what the owner has decided, asked for or refused so far, if it matters here
- [ ] known traps
- [ ] the builder's and the reviewer's model, and what it should look at closely
- [ ] which checks to run, never fewer than `CLAUDE.md` asks
- [ ] names and ports for its Docker containers
- [ ] the limits: only this task, no push, no pull request, invented data only
- [ ] what done means

Answer a building chat's questions, or ask the owner. Do not edit its folder while it works.

## 5. Check the result

- Before believing a report, look yourself. Risky parts: read the diff and its tests in full. Simple tasks: the summary of the diff, the test results and the pictures.
- Tell the owner in plain words what was built, what was tested and what was not.
- In plans with more than four tasks, run the full `make check` yourself once midway, between two tasks.

## 6. Finish

In this order:

1. A final review of the whole change on Opus, and the fixes.
2. The browser spec files of the changed screens, once.
3. The full `make check` on the commit that will be pushed. A later change to the code means running it again.
4. The search for personal data and secrets (`CLAUDE.md`), with the result to the owner.
5. The owner's yes, then the push and one pull request. Merging is the owner's.
