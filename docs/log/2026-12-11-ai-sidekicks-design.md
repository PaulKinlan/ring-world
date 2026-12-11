# 2026-12-11: AI sidekicks design (draft)

Paul asked (voice message, 2026-12-11 15:36 UTC) for a design for AI sidekicks, captured in a
GitHub issue to iterate on: on-device first (Prompt API with function calling, on-device
Web Speech), every game capability as a function shared by first-party and external agents
(reusing the MCP work), tool search instead of tool lists, sidekicks that follow (including
flight), work on their own and can be recalled, and pluggable brains (on-device, Workers AI
bridge, bring-your-own via ACP or similar). 15:40 UTC he added a security requirement: other
players must not be able to influence or extract information from someone's agent.

Done:
- Read the existing agent surfaces: `packages/sim/src/agent-api`, `apps/web/src/webmcp`,
  `apps/collector/src/mcp`, `apps/web/src/mcp-connect`, `apps/web/src/agent-explorer`,
  `apps/web/src/builtin-ai` (#4801).
- Checked platform status on the web (Prompt API stable on the web from Chrome 148, tool use
  open-loop and behind a flag, not in workers; on-device speech desktop only; ACP stdio only).
- Wrote `docs/design/39-ai-sidekicks.md` with open choices SK1 to SK7 and proposed tasks.

Found:
- Copilot allow-list names `arcward_world_catalog` (real tool: `arcward_get_world_catalog`)
  and uses scout goals `scout_for` rejects.
- WebMCP and agent-explorer each run a second sim on the main thread.

Next: Paul picks SK1 to SK7 (decision cards), then task files and issues.

## 15:44 to 15:50 UTC: Paul's card picks and tasks

- SK1 (b) a picture with every plan; SK3 (a) act at once, undoable; SK4 (a) small flying
  survey drone; SK5 (b) design server running now. Decision records
  `docs/decisions/2026-12-11-sidekick-*.md`; section 7 rewritten for `SidekickDO`.
  SK2, SK6, SK7 default to the recommendations.
- Paul chose "write the task issues now": 20 task files in `docs/tasks/` and issues
  #4864 to #4883 (waves 18 to 21), listed in 39 and on #4849.
