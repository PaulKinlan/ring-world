# 2026-12-11: remote MCP write tools need a token

Tool: Claude Code (Opus 5.5), security audit thread. Paul chose "Lock writes now, reads stay
open" on a decision card (15:50 UTC).

- `apps/collector/src/mcp/handler.ts`: `place_cairn`, `place_echo_stone` and
  `submit_shared_edit` need a Bearer token from the new Worker secret `MCP_WRITE_TOKENS`
  (or `MCP_API_TOKENS`). Fail closed: with neither set, writes are refused outside
  `ENV=dev`. New per-IP write bucket (8 burst, 0.05/s) because the agent id is chosen by the
  caller. `GET /mcp` reports `writeBearerRequired` and `writeTools`.
- Tests: `src/mcp/write-lock.test.ts` (refusal per tool, wrong/right token, API token,
  dev open, per-IP cap with rotating ids, reads open). Existing MCP tests unchanged (they run
  as `ENV=dev`).
- Docs: `docs/ops/mcp.md`.
- Follow-up: to let a trusted agent write on production, add `MCP_WRITE_TOKENS` as a Worker
  secret in the Cloudflare dashboard. Per-owner tokens come with #4859.
