# 2026-12-10 — Milestone #150: Core `@arcward/web` WebMCP, MCP-Connect & Agent-Explorer Hardening

- **Tool / model:** `[antigravity gemini-4-neon]` (`contracts` worker)
- **Branch:** `antigravity/feat-web-mcp-agent-milestone-150`
- **Scope (`100%` disjoint):** `apps/web/src/webmcp/**`, `apps/web/src/mcp-connect/**`, `apps/web/src/agent-explorer/**`

## What changed

1. **`apps/web/src/mcp-connect/{model,boot}.ts`:**
   - Guarded `!Array.isArray` on `describeOptionBBands`, `describeWorldPreset`, `buildMcpExplorerCliSnippets`, `buildSharedWorldRelativeUrl`, `buildExplorerPrompt`, and `fetchMcpConnectHealth` (`safeOpts`, zero raw `opts.` leaks).
   - Tightened `sanitizeOrigin` via `new URL(...)` (`http:`/`https:`, rejects `..`), expanded control-char stripping to C0/DEL/C1 (`\u0000-\u001f\u007f-\u009f`) with surrogate-pair-safe truncation in `safeHealthStr` and `isSafeRelativeNavigationUrl`/`hash`, and cancelled `res.body` on `!res.ok` in `fetchMcpConnectHealth`.
   - Upgraded `shouldToggleMcpConnectKey` to walk full `e.composedPath()`, added `.aw-clean` check in `hasCleanModeActive`, and isolated `hasOpenModalDialog`.
   - Fixed unhandled promise rejections on `safeOpts.copyText` in `handleCopy`, upgraded style injection to per-document `WeakMap` ref-counting, added progressive `100dvw` clamps to `MCP_CONNECT_CSS`, and isolated `obs.event`, `app.readLiveView`/`readCurrentView`, `app.onRingChange`, `safeOpts.navigate`, and `stop()` teardown.

2. **`apps/web/src/agent-explorer/{lens,signals,boot}.ts`:**
   - **`lens.ts`:** Fixed real prototype-lookup bug in `cellColor` (`Object.hasOwn(SURFACE_BASE_RGB, code)`), guarded nullish `ctx`, non-finite `width`/`height`/`grid.size` (capped `<= 128`), and non-array `overlays`/`surface`/`elevDeltaDm`/`walkable`.
   - **`signals.ts`:** Switched all 3 signal parsers (`parseAgentBuildingEnclosureDetail`, `parseAgentFaunaCallDetail`, `parseAgentTransitRelayDetail`) plus `readRingPos`/`resolveBearingAndDistance` to `Object.hasOwn`, added overflow-safe `safeSignalDeltaS` (`TILE_BASE_M`, finite at `ts0 = 1e305`, `-0 -> 0`), and stripped C0/DEL/C1 controls (`<= 96` chars) in `readTrimmedString`.
   - **`boot.ts`:** Fixed real `tickMs: NaN` busy-loop & 32-bit `setInterval` cap (`[40, 3_600_000]`), added missing `.aw-clean .aw-ae-root` & `.aw-ui.aw-clean .aw-ae-root` Clean View selectors + progressive `100dvw`/`100dvh` clamps in `AGENT_EXPLORER_CSS`, upgraded `isAnyEditableTarget` to walk full `composedPath()`, guarded nullish `e` in `shouldToggleAgentExplorerKey`, added `safeOpts` (zero raw `opts.` leaks), paused `setInterval` when `doc.visibilityState === 'hidden'`, isolated `readPlayerPos` (`readLiveView` fallback to `readCurrentView`), and isolated all hooks & `stop()` teardown.

3. **`apps/web/src/webmcp/{habitat,telemetry,boot}.ts`:**
   - **`habitat.ts`:** Fixed real `pos.ts0: NaN` & `pos.s: 1e308` overflow in `safeWebMcpAbsS` (`TILE_BASE_M`, `-0 -> 0`) and guarded `!Array.isArray` on `spec`/`pos` + `-0 -> 0` in `round1`/`round3`.
   - **`telemetry.ts`:** Switched all 6 `createWebMcpLiveActivityTracker` handlers & `parseWebMcpWeatherSnapshot` to `Object.hasOwn` (`!Array.isArray`), stripped C0/DEL/C1 controls in `cleanTelemetryText`, normalized `-0 -> 0`, isolated `readLiveView`/`readCurrentView` in `buildWebMcpEnvironmentTelemetry`, and guarded `previewWebMcpWorldGenerator` against nullish/array input.
   - **`boot.ts`:** Added `box-sizing: border-box`, progressive `100dvw` clamp, and `.aw-ui.aw-clean` Clean View parity to `WEBMCP_CSS`; upgraded `shouldIgnoreWebMcpHotkey` to walk full `composedPath()`, isolate `hasOpenModalDialog`, and check `.aw-clean`; added `!Array.isArray` to `safeOpts` and `invoke(name, args)` plus isolated hooks/listeners.

## Verification

- `./node_modules/.bin/biome check apps/web/src/webmcp/ apps/web/src/mcp-connect/ apps/web/src/agent-explorer/`: PASS (0 issues)
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/ src/mcp-connect/ src/agent-explorer/ src/skeleton/bundle-diet.test.ts`: PASS
- `./node_modules/.bin/vite build apps/web`: PASS
