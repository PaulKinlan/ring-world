# 2026-12-12 — Docs #5459: Align `docs/ops/mcp.md` `arcward_navigate_habitat` row with implementation

**Issue:** #5459  
**Branch:** `antigravity/docs-5459-mcp-navigate-habitat` (off `origin/main` `f67f49c95`)  
**Author:** Antigravity (Gemini)  
**Scope:** `docs/ops/mcp.md`, `docs/log/2026-12-12-docs-5459-mcp-navigate-habitat.md`

## Root Cause

`docs/ops/mcp.md:173` described `arcward_navigate_habitat` as a confirm-gated, dry-run-by-default habitat/generator switcher returning canonical `?gen=<id>&ends=...&bands=...` URLs. The actual implementation in `apps/web/src/webmcp/tools.ts:889-956` and `apps/web/src/webmcp/navigation-v4.ts:170-305` is an immediate teleport (`readOnlyHint: false`, gated only by the standard WebMCP human-sovereignty pause bar) accepting `{ s?, u?, altitudeM?, mode?, avoidWindowStrips?, landStripIndex? }` that normalizes Option B bands (`3L+3W`), snaps off glass window strips when `avoidWindowStrips !== false`, clamps rim/end-cap `u` margins and cylinder ceiling (`<= 0.85 * R`), and returns the resolved pose/strip/clamp metadata with no URL return, no `confirm` gate, and no generator switch.

## Fix

- Rewrote the `arcward_navigate_habitat` table row at `docs/ops/mcp.md:173` to match `apps/web/src/webmcp/tools.ts:889-956` and `apps/web/src/webmcp/navigation-v4.ts:170-305`.

## Verification

- `CI=true pnpm check` on the latest commit with `origin/main` merged in: recorded on the PR check comment.
