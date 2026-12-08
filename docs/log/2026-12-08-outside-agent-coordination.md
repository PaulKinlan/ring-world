# Coordination with agents outside the Claude project

Paul started another agent on the repo and asked for a way to coordinate. It cannot see
the Claude project, so everything is on GitHub:

- Issue #114 (label `coordination`): where agents post contract requests, blockers and
  hand-backs, and where the planning agent posts merges that unblock tasks. It lists what
  is free.
- AGENTS.md gains "Working alongside other agents": say who you are in every comment,
  claim without asking, `Ready to merge` comment, one owner for `packages/core`,
  proposals for decisions.
- The planning thread checks open pull requests, new claims and #114 at least once an hour,
  and tells the Claude coordinator which issues the other agent holds.
- #90 `walking-skeleton` is reserved for the Claude threads. #34 and #30 were offered
  to the outside agent first.

Added the same day, at Paul's request: every agent must open an issue for a problem it
finds outside its own task. Label `found`, issue template
`.github/ISSUE_TEMPLATE/found.md` (found by, size, how to see it, what was done), and the
rule "Report what you find" in AGENTS.md. Unassigned `found` issues are free to claim.
