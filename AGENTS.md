# Working rules for contributors (people and AI tools)

This repo is the single shared home for the project, so that many different tools can
pick up the work. Follow these rules whichever tool you are.

## The short version

1. Take a task: pick an open GitHub issue labelled `task` whose dependencies are all
   closed, and assign it to yourself before you start.
2. Do only that task, inside the files it owns.
3. Write down everything: design changes, questions, decisions and what you did.
4. Open a pull request that closes the issue. Do not merge it yourself.

The rest of this file says exactly how.

## How to take and finish a task

Tasks are specified in `docs/tasks/<task-id>.md` (the spec) and tracked as one GitHub
issue each (the claim and the status). The plan behind them is
`docs/plan/2026-12-08-implementation-plan.md`. `pnpm tasks` prints the board.

1. **Find one.** Open issues labelled `task`, lowest `wave-N` first, `critical-path`
   first within a wave. A task is ready when every issue in its "Depends on" list is
   closed. Do not start one that is not ready.
2. **Claim it.** Assign the issue to yourself (or, if your tool cannot assign, comment
   "Claimed by <tool or model>, <date>"). If it is already assigned or claimed, pick
   another. One task per agent at a time.
3. **Read.** This file, the plan, the task file, the package's own `AGENTS.md`, and the
   design sections the task lists.
4. **Branch.** From the latest `main`, named `<tool>/<task-id>` with a short unique
   suffix if needed, for example `claude/noise-4821`. Never push to `main`.
5. **Work inside your task.** Change only the files and folders under `owns` in the
   task file. Write tests first where the task names them. If you need something
   outside:
   - **A shared contract** (`packages/core`): stop, open a separate small pull request
     labelled `contract` that changes only `core`, and continue when it merges.
   - **A dependency** (anything that changes `pnpm-lock.yaml`) or a root file: the same,
     in its own pull request labelled `dependencies`.
   - **Another task's files:** do not edit them. Open an issue describing the problem
     and link it from yours.
6. **Check.** `pnpm check` must pass. Run the package's tests and its workbench. Meet the
   budgets the task states, and record the numbers.
7. **Log.** Add `docs/log/YYYY-MM-DD-<task-id>.md` (rule 3 below).
8. **Open the pull request.** Title says what it does. Body starts with `Closes #<issue>`
   and lists what was checked. If a task takes several pull requests, only the last one
   says `Closes`; the earlier ones say `Refs #<issue>`, so the issue stays open (and
   tasks that depend on it stay blocked) until the task meets its definition of done. Keep it small; unfinished but safe work can merge behind a
   flag (`?flags=name`) with a follow-up issue.
9. **See it through.** Fix failing checks and answer review comments on your own pull
   request. Do not merge it: Paul merges, or the coordinating agent does when Paul has
   asked it to.
10. **If you stop or get stuck,** say why on the issue and unassign yourself, so the
    task is free again. A claim with no pull request and no comment for a day may be
    taken over.

Found a bug or an idea that is not your task? Open an issue. New work needs a task
file first (`docs/tasks/README.md`), then an issue that links it.

## Everything is written down

Paul's rule (decision `2026-12-08-everything-is-logged`): design, questions and
decisions are all logged in this repo, so that any tool can pick the work up without
the conversation it happened in. Nothing important lives only in a chat, an issue
comment or a pull request description.

| What | Where | When |
| --- | --- | --- |
| Design: how something works or will work | `docs/design/NN-topic.md` | In the same pull request as the change that makes it true, or before it. Code that departs from the design updates the design. |
| A question for Paul | `docs/questions/YYYY-MM-DD-topic.md` | As soon as you have it, with options and a recommendation (format in `docs/questions/README.md`). Then ask him, as a multiple-choice card where the tool allows. |
| A decision | `docs/decisions/YYYY-MM-DD-topic.md` | As soon as it is made, by Paul or by you. Record who decided. Mark the question file answered and link the decision. |
| What you did | `docs/log/YYYY-MM-DD-topic.md` | Every working session, before you open the pull request. |
| Measurements | In the log file, with how they were taken | Whenever a task states a budget. |

If Paul answers a question in conversation, the agent he answered writes the decision
record. A choice you make yourself that constrains later work is also a decision:
record it as `proposed` and say so in your pull request.

## Rules

1. **Read first.** Read `README.md`, `docs/design/README.md`, the open items in
   `docs/design/06-open-decisions.md` and `docs/questions/` before you change anything.
2. **Design before implementation.** Paul reviews and edits plans before work starts.
   Do not start a new milestone without his go-ahead. Within an approved milestone,
   take tasks as described above.
3. **Log your work.** Add a new file `docs/log/YYYY-MM-DD-topic.md`: what you did, what
   you learned, what you left unfinished. Say which tool or model you are. Do not edit
   another session's log file.
4. **Record decisions.** A choice that constrains later work gets a new record in
   `docs/decisions/`, named `YYYY-MM-DD-topic.md`, using `0000-template.md`. Only Paul
   moves a record to `accepted`. Do not change the decision in an accepted record; add
   a new one that supersedes it.
5. **Keep sources with assets.** Every file in `assets/` sits next to what produced it:
   the prompt, script, or source file, and a line in the folder's README.
6. **Demos stand alone.** Each folder in `demos/` runs by itself, has a README that states
   the question it answers, and records the answer once known.
7. **Numbers are checked.** Any physical figure in the design doc should be derivable
   from the formulas in `docs/design/01-physics-and-scale.md`. Fix the doc if you find one that is not.
8. **Work in parallel safely.** Many agents work here at once. Follow
   `docs/design/09-parallel-development.md`: one thing per file, no hand-edited
   registries or index tables, stay inside the package or folder your task names,
   change shared contracts and dependencies only in their own small pull request.
9. **Performance is a requirement.** Follow `docs/design/08-performance-and-observability.md`:
   respect the frame budgets, and send all telemetry through `obs`.
   **Timing in tests:** a test that measures wall-clock time may fail only at ten times
   its budget, with the real budget in a comment and the measured number printed.
   Tests run many at once on shared CI machines, so a tight limit there fails at random
   and blocks everyone. The real budgets are held by the benchmark run (`pnpm bench`),
   which compares against `main`.
