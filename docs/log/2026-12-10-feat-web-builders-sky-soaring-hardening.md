# 2026-12-10 — Web Builders' Gate, Underground Caves & Soaring HUD Hardening Bundle (`builders-gate`, `underground-caves`, `soaring-hud`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm builder `markings-ui`)
- **Branch:** `antigravity/feat-web-builders-sky-soaring-hardening`
- **Scope (`11` files, `9 M` + `2 A`):**
  - `apps/web/src/builders-gate/{boot,render-bridge,builders-gate.test}.ts` (brand-new 3-test suite)
  - `apps/web/src/underground-caves/{acoustics,boot,render-bridge,render-bridge.test}.ts`
  - `apps/web/src/soaring-hud/{biome-thermals,model,soaring-hud.test}.ts`
  - `docs/log/2026-12-10-feat-web-builders-sky-soaring-hardening.md`

## Real Bugs Fixed & Hardening
1. **`apps/web/src/builders-gate/`:**
   - Fixed `onGateStateEvent` missing `reducedMotion` sync (unlike `setGateState`) and unhandled `app.started` rejection (`Promise.resolve(...).catch(() => {})`); added `safeOpts`, `Object.hasOwn` + `!Array.isArray` across plain patches/configs/port messages, `-0 -> 0` normalization, `MAX_BUILDERS_GATE_RING_KEY_CHARS = 256`, exported `isBuildersGatePortMessage`, isolated `baseHooks`/`obs.error`/teardown, and closed test gap with brand-new 3-test `builders-gate.test.ts`.
2. **`apps/web/src/underground-caves/`:**
   - **Null-pass crash fix (`render-bridge.ts`):** `takesUndergroundCaves` previously accessed `pass.name` without null-checking `pass`, throwing `TypeError` on sparse/null entries in `onPasses`. Added `!!pass && typeof pass === 'object'` guard, `MAX_UNDERGROUND_CAVES_RING_KEY_CHARS = 256`, `-0 -> 0` normalization in `sanitizeUndergroundCavesState`, and `try/catch` isolation on port bind/teardown, `baseHooks`, and `obs.error`.
   - **Background polling & lifecycle (`boot.ts`):** added `.unref?.()` and `visibilitychange` hidden-tab skip to the 10 Hz `setInterval` poll, and isolated `document.dispatchEvent`, `obs.event`, `handle.setMotion`/`setParams`, `app.onRingChange`, and `renderSender` teardown in `try/catch`.
   - **Acoustics (`acoustics.ts`):** normalized case-insensitive trimmed `'wrecked'` hulk silencing, upgraded `wrapCaveAbsS` to exact modular `mulModFinite` at extreme `ts0 = 1e305`/`s = 1e308` with null/array guards, and added array/nullish guards in `resolveCaveOptionBPairs` and `probeNaturalCaveAt`.
3. **`apps/web/src/soaring-hud/`:**
   - **Extreme `ts0 = 1e305` overflow fix (`model.ts`):** `stepSoaringTracker` previously called raw `deltaPosS(state.anchorPos, pos, C)` which overflowed at `ts0 = 1e305` (producing `NaN` speed/TE/XC distance). Exported overflow-safe `safeSoaringDeltaS(from, to, circ)` and exact modular `wrapSoaringAbsS(pos, circ)` (`-0 -> 0`), and added array-`spec` guards in `resolveSoaringOneillBandPairs` and `resolveSoaringBiomeThermalContext`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/builders-gate apps/web/src/underground-caves apps/web/src/soaring-hud`: **12 files, 0 issues**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `@arcward/web` Node Vitest (`src/builders-gate/ src/underground-caves/ src/soaring-hud/ src/skeleton/bundle-diet.test.ts`): **4/4 files, 21/21 PASS (`1.61 s`)**
- Real Chromium (`--project chromium-isolated src/soaring-hud/soaring-hud.browser.test.ts`): **1/1 file, 5/5 PASS (`33 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,186` modules, `1.16 s`)**
