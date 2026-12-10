# Log: WebMCP v8 — M6 Orbital Launch Planner & M3/M4 Transit/Caves Explorer (`18 -> 20` Tools)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-webmcp-v8-orbital-transit-caves`
- **Scope:** Strictly `apps/web/src/webmcp/{orbital-transit-caves,types,tools,webmcp.test,webmcp.browser.test}.ts` + this log file (zero edits to `apps/web/src/webmcp/boot.ts`, `pill-layout.browser.test.ts`, `apps/web/src/flags/webmcp.ts`, `packages/core`, or `pnpm-lock.yaml`; zero new HUD pills; cold-boot-diet safe).

## What changed

1. **`apps/web/src/webmcp/orbital-transit-caves.ts`** (new):
   - **19th WebMCP Tool — `arcward_plan_orbital_launch` (M6 Beyond the Ring):** calls real `@arcward/sim` `rimPortsForRing` & `nearestRimPortInto` on the live loaded ring (Option B even `6` & odd `3` normalized to `3L + 3W` Land-Strip safe, cylinder docking clamped `<= 0.85 * R`), returning nearest Rim Launch Port or O'Neill Axial Docking Hub, launch azimuth, solar-mirror geometry, deterministic Builders' Jump Gate bearing, and direct share URL (`?flags=system-space,builders-gate,rim-launch-plumes,orbital-relays`).
   - **20th WebMCP Tool — `arcward_get_transit_and_caves` (M3/M4):** queries real `@arcward/worldgen` `getTransitLayout`, `stationsNear`, and `caveEntrancesNear` for nearby Option B–safe transit hubs and cave/starwell entrances, with optional `jumpToHubIndex` camera teleport respecting Human Pause / Take Over sovereignty.
2. **`apps/web/src/webmcp/{types,tools}.ts`**:
   - Added typed v8 payloads and extended `WebMcpToolOutcomeMap` (`18 -> 20` tools).
3. **`apps/web/src/webmcp/{webmcp.test,webmcp.browser.test}.ts`**:
   - Updated tool counts (`18 -> 20`), kept generator checks future-proof (`>= 22`), and added Node + real Chromium `1440×900` integration tests covering both v8 tools, Option B parity, `<= 0.85 * R` clamping, `jumpToHubIndex` teleport, Human Pause sovereignty, and input validation.

## Verification

- `node tools/check/src/cli.ts`: **PASS (17/17 repo checks, including `pr-quality-guards`)**
- `pnpm exec biome check apps/web/src/webmcp/`: **PASS (14 files, 0 issues)**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **PASS (0 errors)**
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/webmcp.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **PASS (3/3 files, 18/18 tests, `1.06 s`)**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/webmcp/webmcp.browser.test.ts`: **PASS (1/1 file, 1/1 test at `1440×900`, `56 ms`)**
- `pnpm --filter @arcward/web exec vite build`: **PASS (1,919 modules, `997 ms`)**
