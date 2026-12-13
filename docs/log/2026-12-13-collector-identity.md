# Collector identity (#4859)

Fleet gpt-6.3-astra, draft #5568. The atlas already issues signed anonymous cookies. Reused that verifier for `/w/` navigation and shared writes. No core change: the existing author fields carry the signed player's id or its server-minted agent. Verify before quotas, retries, writes and reports. Guard the SQLite insert itself so another author cannot claim an existing build id by placing it again. Moderator rollback by player includes its delegated slot.

Proposed AG2(b) in [the decision](../decisions/2026-12-13-mcp-delegation.md); asked on #114. `/_/mcp/token` exchanges a bootstrap key and owner session for a 15-minute capability bound to this origin, deployment and agent. See [operations](../ops/mcp.md) for configuration, revocation and renewal. Header labels alone never emit presence or authorize writes. The presence-only wire encoding preserves the owner bits while fitting the old length limit (#5570). Client-side undo after reloading confirmed ops needs separate reconciliation (#5571).

## Checks and handoff

- `pnpm --filter @arcward/collector typecheck` and `lint` passed. Initial Vitest runs before the queued install could not resolve workspace packages. After frozen install the standard configuration passed all 79 tests across 11 targeted suites (17.13 s), including workerd, D1, identity, both rate-limit bindings, spoofing and ownership. Re-ran the 11 world and edit tests after adding player/agent rollback assertions; all passed.
- Cloudflare preview `https://5dec4c86-arcward.kinlan-test.workers.dev` (96434d2): `/w/amber-hollow?flags=shared-edits` 200, unauthenticated token exchange 401, header-only MCP `place_cairn` with empty arguments 401. No render or GPU changes.
- Full collector run exposed stale fixtures. Updated the owned HTML cache test to require `private, no-store` on first shared visit. Remaining dependencies #5569 and #5573: three test files outside the original task's owns must use real sessions (MCP v3, directory and Workers rate-limit fixtures). Asked for coordination on #114. Do not re-enable anonymous writes to accommodate these fixtures.
