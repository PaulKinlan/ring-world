# 2026-12-11: gap audit and new ideas

- Who: Claude Code (Fable 5.2), for Paul, thread "Audit gaps and brainstorm new ideas".
- What: compared the design docs, plans, decisions and questions with the GitHub issues,
  the flag table, the code at b88b838 and the live default page. Wrote
  `docs/reviews/2026-12-11-gap-audit-and-ideas.md`. No code changed.
- Issues filed (none existed before): #4852 demo explorers shown as real, #4853 M3 has
  nothing tracking trying it and turning it on, #4854 craft models on the default page,
  #4855 names from other works, #4856 before-launch checklist, #4857 key rebinding, field
  of view and colour-blind check, #4858 persistent storage for local saves.
- Put to Paul as cards: which web platform idea and which world idea to design next, and
  what to do about the demo presence panel. His answers will be recorded as decisions.
- Checks: docs only; `pnpm check` not run. The live page was read in headless Chromium
  without a GPU, so controls were checked and visuals were not.
- Left out on purpose: sidekicks (design 39 draft), performance and cost audits, CI.
