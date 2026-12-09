# 2026-12-09 — WebMCP v4: 12th & 13th In-Browser Agent Tools (`arcward_get_world_catalog` & `arcward_navigate_habitat`)

- **Agent:** `[antigravity gemini-4-neon]` (`contracts` swarm worker)
- **Branch:** `antigravity/feat-webmcp-v4`
- **Scope:** Strictly inside `apps/web/src/webmcp/**` + this log file (zero edits to `apps/web/src/flags/webmcp.ts`, `apps/collector/`, `packages/core`, or `pnpm-lock.yaml`; cold-boot-diet safe).

## Summary

Expanded Arcward's in-browser W3C WebMCP (`?flags=webmcp`, `navigator.modelContext`) suite from `11` to **`13` bounded, human-sovereignty-gated tools**, keeping 100% backward compatibility with all existing tools:

1. **12th WebMCP Tool `arcward_get_world_catalog` (`apps/web/src/webmcp/navigation-v4.ts`, `types.ts`, `tools.ts`):**
   - Read-only (`readOnlyHint: true`, `idempotentHint: true`).
   - Dynamically reads `@arcward/worldgen`'s live pluggable generator registry via `listWorldGenerators()` (zero stale hardcoded lists) returning `id`, `label`, `summary`, `supportsEnds`, `supportsRim`, `supportsCaps`, and `defaultBands`.
   - Reports the active world's `habitatClass` (`'Ringworld' | 'Island Three' | 'Rama'`), `ends`, `bands`, normalized Option B strip counts (handling both even `6` and odd `3` -> `6` alternating `3L+3W` strips), and live `currentStripStatus` / `currentStripIndex`.
2. **13th WebMCP Tool `arcward_navigate_habitat` (`apps/web/src/webmcp/navigation-v4.ts`, `types.ts`, `tools.ts`):**
   - Accepts `{ s?, u?, altitudeM?, mode?: 'walk' | 'fly', avoidWindowStrips?: boolean, landStripIndex?: number }`.
   - Normalizes both even (`6`) and odd (`3`) Option B bands -> `6` alternating `3L+3W` strips, automatically snapping `avoidWindowStrips !== false` targets off glass window strips onto the nearest Land Strip interior (`snappedFromWindow: true`, `stripStatus: 'land'`).
   - Supports jumping directly to `landStripIndex` (`0..landStripCount-1`), clamps `u` within the safe rim/end-cap margin and `h` within safe cylinder interior ceiling (`<= 0.85 * R`), aborts any active path, respects Human Sovereignty Pause / Take Over, and sends `{ type: 'setMode' }` + `{ type: 'teleport' }` on `app.sim`.
3. **Tests (`apps/web/src/webmcp/webmcp.test.ts`, `webmcp.browser.test.ts`):**
   - Updated tool-registration assertions (`11 -> 13` tools registered & unregistered on `stop()`).
   - Added unit coverage pinning live `listWorldGenerators()` parity, odd-band `bands: 3 -> 6` (`3L+3W`) normalization, Option B glass-strip -> land-strip snapping, direct `landStripIndex` jump, `fly` mode altitude/end-cap clamping, invalid `landStripIndex` rejection, and Pause / Take Over blocking.

## Verification

- `node tools/check/src/cli.ts`: **PASS (`16/16`)**
- `pnpm exec biome check apps/web/src/webmcp/`: **PASS (`10` files, `0` issues)**
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): **PASS (`0` errors)**
- `pnpm exec vitest run --root apps/web --project node src/webmcp/webmcp.test.ts src/skeleton/bundle-diet.test.ts src/skeleton/flags.test.ts src/flag-hub/catalog.test.ts`: **PASS (`4/4` files, `18/18` tests, `1.44 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`1,654` modules, `1.58 s`)**
