# 2026-12-12 — Bug #5324: Preserve requested cylinder preset geometry & launch `cylinder=` across MCP comparator & scenic circuit

**Issue:** #5324  
**Branch:** `antigravity/bug-5324-mcp-cylinder-preset` (off `origin/main` `94ee790d5`)  
**Author:** Antigravity Gemini (`render-sky`)  
**Scope:** `apps/collector/src/mcp/{world-session.ts,compare-brief.ts,scenic-circuit.ts,compare-brief.test.ts,scenic-circuit.test.ts}`, `docs/log/2026-12-12-bug-5324-mcp-cylinder-preset.md`

## Root Cause

1. **`apps/collector/src/mcp/compare-brief.ts:221`** spread `...cylinderPresets.islandThree` unconditionally when `effectiveEnds === 'caps'`, overwriting the resolved preset's `radiusM`, `widthM`, `gravityG`, `ringClass`, `light`, and `oceanFraction` (e.g. sampling `rama` on Island Three's `3,259.5 m × 32,000 m` cylinder instead of `7,822.8 m × 50,000 m`).
2. **`apps/collector/src/mcp/compare-brief.ts:125`** and **`apps/collector/src/mcp/scenic-circuit.ts:138`** hardcoded `cylinder=` to `bands >= 2 ? 'island-three-banded' : 'island-three'`, emitting `cylinder=island-three` for `rama` / `deep-cylinder` / `topopolis`.
3. **`apps/collector/src/mcp/world-session.ts:71-83`** (`resolvePresetOverrides`) resolved legacy `'island-three'`, `'island-three-banded'`, and `'rama'` keys, but did not resolve canonical neutral keys (`'closed-cylinder'`, `'banded-cylinder'`, `'deep-cylinder'`, `'topopolis'`, `'heavens-river'`).

## Fix

- **`apps/collector/src/mcp/world-session.ts`:**
  - Extended `resolvePresetOverrides` via `CYLINDER_KEY_PRESETS` (safe `Object.hasOwn` lookup) across all 4 canonical neutral presets (`closed-cylinder`, `banded-cylinder`, `deep-cylinder`, `topopolis`) and all legacy aliases (`island-three`, `island-three-banded`, `rama`, `heavens-river`).
  - Added shared helpers `resolveCylinderPresetIdForSpec` (maps resolved `spec.radiusM`, `spec.widthM`, `spec.bands`, `spec.generator` to `topopolis` | `deep-cylinder` | `banded-cylinder` | `closed-cylinder`), `buildCylinderOverridesFromRuntime` (preserves resolved runtime cylinder geometry/light/ocean properties, only falling back to `cylinderPresets.topopolis` / `cylinderPresets.closedCylinder` when the input ring wasn't a cylinder), and `buildLivingExploreLaunchUrl`.
- **`apps/collector/src/mcp/compare-brief.ts`** and **`apps/collector/src/mcp/scenic-circuit.ts`:**
  - Replaced both duplicated override builders and duplicated URL builders with `buildCylinderOverridesFromRuntime` and `buildLivingExploreLaunchUrl`, eliminating the hardcoded Island Three overrides.
- **Tests (`compare-brief.test.ts`, `scenic-circuit.test.ts`):**
  - Added `rama` geometry & `launchUrl`/`shareUrl` (`cylinder=deep-cylinder`, `ends=caps`, `radiusM > 7,800`, `widthM = 50,000`, `circumferenceM = 49,152`, circuit stops `sM > 25,000`, `totalDistanceM > 40,000`) plus exhaustive preset parity across `closed-cylinder`, `banded-cylinder`, `deep-cylinder`, `topopolis`, `island-three`, `island-three-banded`, `rama`, and `heavens-river`.
- *(Also filed sibling `found` issue for remaining hardcoded Island Three overrides in `vista-profile.ts`, `v9-orbital-shared-transit.ts`, `profile.ts`, and `apps/web/src/webmcp/compare-brief.ts` outside `#5324` scope.)*

## Verification

- `pnpm --filter @arcward/collector run lint`: `151` files PASS.
- `pnpm --filter @arcward/collector run typecheck`: PASS.
- `pnpm --filter @arcward/collector exec vitest run src/mcp/`: `11/11` files, `59/59` tests PASS.
- `pnpm --filter @arcward/collector run test:node`: `54/54` files, `401/401` tests PASS (`14.48s`).
- Follow-up `found` issues filed: `#5370` (sibling Island Three preset hardcodes), `#5379` (`apps/collector/src/test/d1-template.ts` `45s`/`60s` setup timeouts under parallel Vite build / Wrangler cold-start contention).
- Final `pnpm install --frozen-lockfile && TURBO_FORCE=true pnpm check --strict` result on the ready commit is recorded on PR `#5371`.
