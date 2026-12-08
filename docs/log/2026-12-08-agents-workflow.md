# 2026-12-08: agent workflow and logging rules (Claude, Fable 5.2)

- Paul asked that `AGENTS.md` make clear how other agents work on the project (take an
  issue, and so on), and that design docs, questions and decisions are all logged.
- `AGENTS.md` now opens with the workflow: find a ready `task` issue, assign it, branch,
  stay inside the task's files, contract and dependency changes in their own pull
  requests, `pnpm check`, log, pull request with `Closes #N`, do not self-merge, release
  the claim if you stop.
- Added the "everything is written down" table, a new `docs/questions/` folder (one file
  per question, format in its README) and decision `2026-12-08-everything-is-logged`.
- Existing open questions stay where they are (`06-open-decisions.md` and the sections);
  only new ones use the folder.
