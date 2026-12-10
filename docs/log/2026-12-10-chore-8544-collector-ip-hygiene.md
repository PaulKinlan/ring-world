# Log: #8544 IP-Hygiene Cleanup Across `apps/collector/src/`

- **Date:** 2026-12-10
- **Agent:** Antigravity (`gemini-flash-next`, swarm worker `render-sky`)
- **Branch:** `antigravity/chore-8544-collector-ip-hygiene`
- **Issue:** Refs `#8544` (collector slice; 100% disjoint from `PR #4788` `apps/web/src/` cleanup)

## Summary of Changes

Replaced legacy external-IP habitat terminology in human-facing labels, prose descriptions, comments, and `habitatClass` type unions across `apps/collector/src/` with Arcward's canonical vocabulary (`Open Ring` / `Island Three` / `Deep Cylinder`), matching `apps/web/src/field-guide/entries.ts` (`PR #4788`) and `apps/collector/src/routes/admin-activity.ts`:

- **Human-facing vocabulary updated (`58 -> 14` hits across `apps/collector/src/`, `5` of `10` allowlisted files cleaned to `0`):**
  - `apps/collector/src/mcp/catalog.ts` (`9 -> 5` hits): updated file header and curated preset labels/descriptions (`Classic Open Ring`, `Deep Hollow Cylinder`, `Open orbital ring...`).
  - `apps/collector/src/mcp/compare-brief.ts` (`6 -> 0` hits): updated `classifyHabitatLabel` return type and labels to `'Open Ring' | 'Island Three' | 'Deep Cylinder'`.
  - `apps/collector/src/mcp/profile.ts` (`1 -> 0` hits): updated `buildHabitatProfile` JSDoc (`Open Ring`).
  - `apps/collector/src/mcp/resources-prompts.ts` (`15 -> 3` hits): updated MCP resource names, resource/prompt descriptions, argument hints, and generated prompt prose to canonical `Open Ring` / `Deep Cylinder` wording.
  - `apps/collector/src/mcp/scenic-circuit.ts` (`4 -> 0` hits): updated `PlanScenicCircuitResult['habitatClass']` union and comments/JSDoc.
  - `apps/collector/src/mcp/tools.ts` (`4 -> 0` hits): updated MCP tool descriptions and schema field examples (`"amber-hollow"`, `"island-three"`, `"island-three-banded"`).
  - `apps/collector/src/mcp/v9-orbital-shared-transit.ts` (`8 -> 1` hit): updated curated world summary and `PlanOrbitalLaunchResult` / `ActiveSharedWorldItem` / `WorldTransitAndCavesResource` `habitatClass` unions.
  - `apps/collector/src/mcp/vista-profile.ts` (`5 -> 0` hits): updated `FindLandmarkVistaResult` / `WorldTerrainProfile` `habitatClass` unions and JSDoc.
  - `apps/collector/src/mcp/world-session.ts` (`3 -> 2` hits): updated header comment to `Open Ring`.
- **Backward-compatible machine IDs / keys preserved (`14` allowlisted hits across `5` files):**
  - `apps/collector/src/mcp/catalog.ts` (`5`): `archetype: 'classic-ringworld'` (shared cross-package slug matched in `webmcp`, `world-lab`, `tools/mcp-explorer`), registered worldgen id `'fist-of-god-v1'`, and legacy preset id + `@arcward/ringspec` key for `cylinderPresets`.
  - `apps/collector/src/mcp/resources-prompts.ts` (`3`): registered MCP prompt ID `'explore-ringworld'` (verified in `resources-prompts.test.ts`).
  - `apps/collector/src/mcp/v9-orbital-shared-transit.ts` (`1`), `apps/collector/src/mcp/world-session.ts` (`2`), `apps/collector/src/routes/shared-directory.ts` (`3`): curated fallback preset key and legacy URL key lookup.
- **Unit tests & repo guard updated:**
  - Updated `apps/collector/src/mcp/compare-brief.test.ts`, `scenic-circuit.test.ts`, `vista-profile.test.ts`, and `v9-orbital-shared-transit.test.ts` to assert `'Open Ring'` and `'Deep Cylinder'`.
  - Pruned `LEGACY_IP_HYGIENE_ALLOWLIST` (`apps/collector/src/*` entries only; `apps/web/*` and `packages/*` untouched) in `tools/check/src/ip-hygiene.ts` from `58` hits across `10` files down to `14` hits across `5` files.

## Verification

- `pnpm --filter @arcward/tool-check test`: `14/14` files, `104/104` tests passed (`9.66 s`, including `ip-hygiene.test.ts` `6/6` and `checks.test.ts` `30/30`).
- `pnpm --filter @arcward/collector test`: `37/37` files, `291/291` tests passed (`14.02 s`, including live `workerd` + D1 E2E suites).
- `scenic-circuit.test.ts` + `vista-profile.test.ts`: `5/5` × `5` repeats passed (`vitest --repeats 5`); `compare-brief.test.ts` + `v9-orbital-shared-transit.test.ts` passed `3/3` consecutive isolated invocations (`10/10` tests each; single-process `--repeats 5` trips pre-existing in-memory MCP per-client rate limiter `-32029` / `429` in those two test files because rate limits are not reset per repeat).
- Final `pnpm install --frozen-lockfile --prefer-offline && pnpm check --browser=none`: recorded after committing all changes.
