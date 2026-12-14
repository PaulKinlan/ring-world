# 2026-12-14 — m4-5937-mcp-shared-world-key (#5937)

- Tool/Model: Antigravity (`m4-mcp-key`, `gemini-4-hydrogen`)
- Branch: `antigravity/m4-5937-mcp-shared-world-key` (from `origin/main` `ede57d626`)
- Issue: `#5937` (`[mcp-shared-world-key]`)

## Status

In progress — initial claim and investigation log.

## Initial analysis

- Web `/w/<ring>` clients (`shared-world`, `shared-edits`, `echo-stones`, `live-presence`, `cairns`, `world-markings`, `avatars`) compute `ringKey(app.spec)` where `app.spec` is built in `apps/web/src/app.ts` with `classAtmosphere: true` (default core flag) and `terrainVersion: undefined` on `/w/` (unless explicitly requested).
- Currently `apps/collector/src/mcp/world-session.ts` (`resolveRingRuntime`) resolves `ringSpecFromName(key, mergedOverrides)` without `{ classAtmosphere: true }`, and `apps/collector/src/mcp/tools.ts` (`place_cairn`, `place_echo_stone`, `submit_shared_edit`, `get_shared_world_activity`, plus `observe_surroundings` / `move_to` presence emission and `hydrateRegionOpsFromD1`) stores and queries under the raw ring name (`rt.ringKey`) instead of the canonical `ringKey(spec)`.
- Additionally, if a canonical `gen:seed16:hash16` ring key is passed as `ringKey`, `resolveRingRuntime` currently feeds that canonical string to `ringSpecFromName`, producing an unrelated ring instead of resolving the canonical key cleanly.
