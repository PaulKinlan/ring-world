# 2026-12-10 — Web Caves Lighting, Echo-Stones & Signal Cairns Hardening Bundle (`caves-lighting`, `echo-stones`, `cairns`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm builder `markings-ui`)
- **Branch:** `antigravity/feat-web-caves-echo-cairns-hardening`
- **Scope (`9` files, `8 M` + `1 A`):**
  - `apps/web/src/caves-lighting/{mineralogy,render-bridge,boot.test}.ts`
  - `apps/web/src/echo-stones/{render-bridge,render-bridge.test}.ts`
  - `apps/web/src/cairns/{permalink,render-bridge,render-bridge.test}.ts`
  - `docs/log/2026-12-10-feat-web-caves-echo-cairns-hardening.md`

## Real Bugs Fixed & Hardening
1. **`apps/web/src/caves-lighting/`:**
   - **Prototype-leak & case-sensitivity bug (`mineralogy.ts`):** `resolveCaveMineralogy({ generator: 'toString' })` previously returned `Object.prototype.toString` (`Function`) via unguarded bracket lookup and missed uppercase slugs; fixed via `.toLowerCase()` + `Object.hasOwn(CAVE_MINERALOGY_PROFILES, normalizedKey)` + `!Array.isArray(spec)`.
   - **Extreme `ts0 = 1e305` Option B overflow bug (`mineralogy.ts`):** `classifyCaveOptionBHabitat` called raw `absS(pos)` which overflowed to `Infinity` at `ts0 = 1e305`; exported overflow-safe `wrapCaveMineralogyAbsS(pos, circ)` (`TILE_BASE_M` + exact modular `mulModFinite`, `-0 -> 0`).
   - **Null-pass crash & port/bridge hardening (`render-bridge.ts`):** fixed `takesCavesLighting` throwing `TypeError` on `null` passes & unguarded `passes.filter` in `onPasses`; hardened `isCavesLightingPortMessage` (`!Array.isArray` + `Object.hasOwn`), added `MAX_CAVES_LIGHTING_RING_KEY_CHARS = 256`, `Object.hasOwn` across `onPortMessage`, and `try/catch` isolation on port bind/teardown, `baseHooks`, and `obs.error`.
2. **`apps/web/src/echo-stones/`:**
   - **Null-pass & malformed-spec crashes (`render-bridge.ts`):** fixed `takesEchoStones` throwing `TypeError` on `null` passes, unguarded `passes.filter`, and unguarded `ringKey(spec)`/`ringKey(ring)` in `onRing`/`onPasses`; added `Object.hasOwn` + `!Array.isArray` + `-0 -> 0` across `sanitizeEchoStoneRenderItems`/`onPortMessage`, `MAX_ECHO_STONES_RING_KEY_CHARS = 256`, and `try/catch` isolation on port bind/teardown, `baseHooks`, and `obs.error`.
3. **`apps/web/src/cairns/`:**
   - **Null-pass & nullish-opts crashes (`render-bridge.ts`):** fixed `takesSignalCairns` throwing `TypeError` on `null` passes and `createSignalCairnsSender.send(..., null)` crashing on `opts.active`; added `MAX_SIGNAL_CAIRNS_RING_KEY_CHARS = 256`, `Object.hasOwn` across `onPortMessage`, and `try/catch` isolation on `baseHooks`, `scope.addEventListener`, and `obs.error`.
   - **Permalink hardening (`permalink.ts`):** guarded nullish/array `opts` (`safeOpts`), rejected C0/DEL/C1 control characters in `parseSafeHttpOrigin`, and normalized `-0 -> 0` in `roundKm`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/caves-lighting apps/web/src/echo-stones apps/web/src/cairns`: **21 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/caves-lighting/ src/echo-stones/ src/cairns/ src/skeleton/bundle-diet.test.ts`): **9/9 files, 58/58 PASS (`2.31 s`; `caves-hud-bridge poll = 0.0642 ms`, `caves-lighting-poll = 0.0540 ms`, `echo-stones-boot viewTick = 0.0564 ms`)**
- Real Chromium Vitest (`--root apps/web --project chromium-isolated src/caves-lighting/caves-lighting.browser.test.ts`): **1/1 file, 1/1 PASS (`19 ms`, `1.35 s`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.48 s`)**
