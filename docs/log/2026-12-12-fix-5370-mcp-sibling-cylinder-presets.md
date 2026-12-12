# 2026-12-12 — Fix #5370: Preserve non-Island-Three cylinder presets and canonical `cylinder=` URLs across sibling MCP / WebMCP tools

**Issue:** #5370  
**Branch:** `antigravity/fix-5370-mcp-sibling-cylinder-presets` (off `origin/main`)  
**Author:** Antigravity (Gemini)  
**Scope:**
- `apps/collector/src/mcp/vista-profile.ts`
- `apps/collector/src/mcp/vista-profile.test.ts`
- `apps/collector/src/mcp/v9-orbital-shared-transit.ts`
- `apps/collector/src/mcp/v9-orbital-shared-transit.test.ts`
- `apps/collector/src/mcp/profile.ts`
- `apps/collector/src/mcp/mcp-v4.test.ts`
- `apps/web/src/webmcp/compare-brief.ts`
- `apps/web/src/webmcp/webmcp.test.ts`
- `docs/log/2026-12-12-fix-5370-mcp-sibling-cylinder-presets.md`

## Root Cause

Following `#5324` (`#5371`), four sibling MCP / WebMCP modules still hardcoded `cylinderPresets.islandThree` / `islandThreeBanded` overrides and `cylinder=island-three` / `island-three-banded` launch/share URL parameters for `ends: 'caps'` worlds:

1. `apps/collector/src/mcp/vista-profile.ts`: `buildVistaShareUrl` always emitted `cylinder=island-three-banded` / `island-three`, and `findLandmarkVista` fell back to `cylinderPresets.islandThree` without inspecting `topopolis-v1` or preserving full preset properties (`ringClass`, `light`, `oceanFraction`).
2. `apps/collector/src/mcp/v9-orbital-shared-transit.ts`: `resolveEffectiveSpec` replaced non-Island-Three cylinder geometry with `cylinderPresets.islandThree` / `islandThreeBanded` whenever `bands` changed, and both `buildOrbitalShareUrl` and `buildWorldTransitAndCaves` hardcoded `cylinder=island-three-banded` / `island-three`.
3. `apps/collector/src/mcp/profile.ts`: `previewWorldGenerator` unconditionally spread `...cylinderPresets.islandThree` and emitted `cylinder=island-three` / `island-three-banded` for all `ends: 'caps'` previews, including `topopolis-v1`, `rama`, and `deep-cylinder`.
4. `apps/web/src/webmcp/compare-brief.ts`: `compareWebMcpGenerators` unconditionally spread `...cylinderPresets.islandThree` and hardcoded `cylinder=island-three` / `island-three-banded` instead of preserving the active cylinder spec or requested preset key (`rama`, `deep-cylinder`, `topopolis`, `heavens-river`, etc.).

## Fix

- **`apps/collector/src/mcp/vista-profile.ts`:** Reused `buildCylinderOverridesFromRuntime` and `resolveCylinderPresetIdForSpec` from `./world-session.ts` in `findLandmarkVista`, `buildVistaShareUrl`, and `buildWorldTerrainProfile`; defaulted omitted `ringKey` to `'topopolis'` when `generatorId === 'topopolis-v1'`.
- **`apps/collector/src/mcp/v9-orbital-shared-transit.ts`:** Reused `buildCylinderOverridesFromRuntime` in `resolveEffectiveSpec` (preserving `rama` / `deep-cylinder` / `topopolis` geometry across band overrides) and `resolveCylinderPresetIdForSpec` in both `buildOrbitalShareUrl` and `buildWorldTransitAndCaves`.
- **`apps/collector/src/mcp/profile.ts`:** Reused `resolveRingRuntime`, `buildCylinderOverridesFromRuntime`, and `buildLivingExploreLaunchUrl` from `./world-session.ts` in `previewWorldGenerator`; defaulted omitted/invalid seed to `'topopolis'` when `generator === 'topopolis-v1'`.
- **`apps/web/src/webmcp/compare-brief.ts`:** Added browser-side parity helpers mirroring `world-session.ts` (`CYLINDER_KEY_PRESETS` via `Object.hasOwn`, `resolveCylinderPresetIdForSpec`, `buildCylinderOverridesForWebMcp`) so `compareWebMcpGenerators` preserves `activeSpec` cylinder geometry on the active ring, resolves explicit preset `ringKey` values (`closed-cylinder`, `banded-cylinder`, `deep-cylinder`, `topopolis` and legacy aliases), uses `cylinderPresets.topopolis` for `topopolis-v1`, and derives `?cylinder=` from the resolved `RingSpec`.
- **Tests:** Added regression coverage across `vista-profile.test.ts`, `v9-orbital-shared-transit.test.ts`, `mcp-v4.test.ts` (updating the canonical unbanded assertion to `cylinder=closed-cylinder`), and `apps/web/src/webmcp/webmcp.test.ts`.

## Verification

- `biome check` across all 8 modified source/test files: PASS (0 errors).
- `@arcward/collector` & `@arcward/web` typecheck: PASS.
- Targeted unit tests (`vista-profile.test.ts`, `v9-orbital-shared-transit.test.ts`, `mcp-v4.test.ts`, `compare-brief.test.ts`, `scenic-circuit.test.ts`, `webmcp.test.ts`): all PASS.
- Full `CI=true pnpm install --frozen-lockfile && CI=true pnpm check` on the latest commit with `origin/main` merged in: recorded in PR check comment.
