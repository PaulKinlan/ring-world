# 2026-12-11: first security audit, threat model, weekly schedule

Tool: Claude Code (Opus 5.5), project thread "Run a security audit and schedule regular ones".

## What Paul asked

A security audit now and a regular one after. His worst case: in multiplayer, another
user influencing or picking information out of someone else's agent.

## What I did

- Read the Worker (`apps/collector`): router, admin and `lib/access.ts`, shared edits, world
  ops, echo stones, telemetry, OG cards, presence code, remote MCP; the web client's AI
  paths (`builtin-ai`, `webmcp`); live headers on arcward.app; repo security settings;
  `pnpm audit --prod` (clean); a secret scan (clean).
- Wrote `docs/design/40-security-and-agent-threat-model.md`. It agrees with
  `39-ai-sidekicks.md` section 9 (PR 4850, sidekick thread) and adds two rules that thread
  did not have: identifiers are a free-text channel and must be aliased before a model sees
  them (A1.2), and server-issued identity is a precondition for every owner rule (section 6).
- Filed #4859, #4860, #4861, #4862 (label `security`) and the tracking issue
  "Security audit log" #4863. Findings that would help someone abuse the live site before a
  fix went to Paul in the thread, not into the repo.
- Wrote the playbook `docs/ops/security-audit.md`, linked from `docs/ops/audits.md`.

## Decision

Cadence: Paul chose "Weekly deep audit only" on a decision card (15:45 UTC), over my
recommendation of weekly plus a daily quick check. Scheduled task
`trig_01Q4oKkzpkaUR5endGqf6TnR`, Wednesdays 07:23 UTC, first run 2026-12-16; each run starts
a new project thread.

## Left open

- AG2 (remote MCP authentication, design 37) is still Paul's to choose; the threat model
  needs at least "auth for writes".
- Identity work (#4859) needs a task file and a core contract change.
