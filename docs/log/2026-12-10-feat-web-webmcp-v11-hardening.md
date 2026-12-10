# WebMCP v11 Option A Gate, Finite Navigation Bounds, Hosted Health & Multi-Flag Hardening (`apps/web/src/webmcp/**`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-web-webmcp-v11-hardening`
- **Scope:** `apps/web/src/webmcp/{habitat.ts,navigation-v4.ts,capabilities.ts,webmcp.test.ts}`

## Summary

Hardened the `?flags=webmcp` habitat geometry, navigation planner, and session capabilities modules (`apps/web/src/webmcp/**`):

1. **Strict Option A `bands < 2` Gate (`habitat.ts`):**
   - Fixed `resolveWebMcpOptionBBands` so explicit finite `bands < 2` (including `bands: 0` / `0.5` / `1`) on `oneill-banded-v1` stays Option A (`1`) instead of falling through to Option B (`6`), while omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` resolves cleanly to `6` (`3L+3W`).
   - Hardened `classifyWebMcpHabitatStrip` with `floorMod` and finite `circumferenceM` checks, and wired `resolveWebMcpOptionBBands(spec)` into `presetSummaryFromSpec`.
2. **Finite Navigation Bounds & Error Isolation (`navigation-v4.ts`):**
   - Rejected non-finite `input.s`, `input.u`, and `input.altitudeM` in `planWebMcpHabitatNavigation` with explicit `{ ok: false, error }` outcomes (eliminating `{ ts0: NaN, s: NaN }` agent teleports).
   - Wrapped `sampleGroundH` and `buildWebMcpDetailedWorldCatalog` view readers (`readLiveView`/`readCurrentView`) in `try/catch` and sanitized non-finite `currentPos.{u,h}`.
3. **Hosted Health Security, Repeated `?flags=` & View Isolation (`capabilities.ts`):**
   - Enforced `Object.hasOwn` in `parseHostedHealthResponse` and stripped C0/DEL control bytes (`\u0000-\u001f`, `\u007f`) in `safeStr`.
   - Fixed `fetchHostedHealth` to return `reason: 'invalid-origin'` on non-`http(s)` origins (e.g. `javascript:`) instead of silently falling through to `/health`.
   - Updated `parseFlagsFromSearch` to merge repeated `?flags=...&flags=...` parameters via `params.getAll('flags')`, and wrapped `readLiveView`/`readCurrentView` in `inspectWebMcpSessionCapabilities` in `try/catch`.

## Verification

- `pnpm exec biome check apps/web/src/webmcp/`: PASS (0 issues)
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/webmcp/webmcp.test.ts src/skeleton/bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium (`--project chromium-isolated src/webmcp/webmcp.browser.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS
