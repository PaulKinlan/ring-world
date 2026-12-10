# 2026-12-10 — WebMCP Explorer v10 (`arcward_get_session_capabilities`, 26/26 Curated WASM Generators, Option B Parity & `/health`)

Tool/model: `[antigravity gemini-4-neon]` (swarm worker `contracts`).

## What changed

Upgraded `?flags=webmcp` strictly inside `apps/web/src/webmcp/` (zero eager imports, zero edits to `packages/core`, `packages/ui/`, `apps/web/src/share/`, `apps/web/src/live-presence/`, `apps/web/src/flags/`, or `apps/collector/`):

1. **New module `apps/web/src/webmcp/capabilities.ts`**
   - Added `CURATED_WEBMCP_GENERATOR_PROFILES` covering **100% (`26/26`)** of built-in registered `@arcward/worldgen` generators (including `bioluminescent-fjords-v1`, `redwood-calderas-v1`, `mangrove-deltas-v1`, `obsidian-steppes-v1`, etc.) with prototype-safe `hasCuratedWebMcpGeneratorProfile` (`Object.hasOwn`) and deterministic neutral `27+` fallback via `resolveWebMcpGeneratorProfile`.
   - Added strict `parseHostedHealthResponse` + non-throwing bounded-timeout `fetchHostedHealth` helper matching hosted `GET /health` (`#3699`) commit/build metadata (`ok`, `status`, `env`, `isolation`, `commit`, `shortCommit`, safe `https://github.com/.../commit/...` `commitUrl`, `branch`, `builtAt`).
   - Added pure read-only `inspectWebMcpSessionCapabilities` introspecting `26/26` generator catalog + active profile, O'Neill Option B `3L+3W` safe-strip status, bare-`/` `[data-aw-launcher]` (`flight-autopilot`, `craft`, `digging`, `world-markings`, `building`) & Share/Screenshot/Live DOM state, Clean View state, active `?flags=`, and optional hosted `/health` metadata (defaulting to `includeHealth: false` so read-only calls stay 100% network-free unless requested).
2. **Defaulted O'Neill Option B `3L+3W` consistency (`navigation-v4.ts`)**
   - Updated `normalizeOptionBStrips` and `buildWebMcpDetailedWorldCatalog` to delegate to `resolveWebMcpOptionBBands(spec)` so omitted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` normalizes consistently to `6` alternating `3L+3W` strips across all 21 WebMCP tools.
3. **Full `26/26` curated render-flag recommendations (`vista-profile.ts`)**
   - Updated `recommendWebMcpRenderFlags` to source biome-matched render flags from `resolveWebMcpGeneratorProfile`, eliminating partial hardcoded generator switches.
4. **21st Read-Only WebMCP Tool (`tools.ts`, `boot.ts`, `types.ts`)**
   - Registered `arcward_get_session_capabilities` (`readOnlyHint: true`, `idempotentHint: true`, `openWorldHint: false`, closed `inputSchema`), wired optional `doc`, `win`, and `fetchFn` cleanly from `attachWebMcp`.
5. **Tests (`webmcp.test.ts`, `webmcp.browser.test.ts`)**
   - Updated tool-count assertions (`20 -> 21`) and added comprehensive Node + real Chromium `1440×900` coverage for `26/26` curated generators + prototype safety + `27+` fallback, defaulted `oneill-banded-v1` strip normalization, `/health` parsing & offline fallback, and live bare-`/` launcher + Share bar introspection.

## Verification

- `node tools/check/src/cli.ts`: `17/17 PASS`
- `pnpm exec biome check apps/web/src/webmcp/`: `16 files`, `0` issues
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0` errors
- `pnpm --filter @arcward/web exec vitest run --project node src/webmcp/webmcp.test.ts src/skeleton/bundle-diet.test.ts`: `2/2` files, `16/16` tests PASS (`1.31 s`)
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/webmcp/webmcp.browser.test.ts src/webmcp/pill-layout.browser.test.ts`: `2/2` files, `2/2` Chromium `1440×900` tests PASS (`12 ms`, `72 ms`)
- `pnpm --filter @arcward/web build`: `2,127` modules built in `1.54 s`
