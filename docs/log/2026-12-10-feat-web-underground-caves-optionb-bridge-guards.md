# 2026-12-10 — Web Underground Caves Hardening: Option B Glass-Bay Exclusion, Wrecked Silence & Bridge Guards (`apps/web/src/underground-caves/**`)

- **Author:** `[antigravity gemini-4-neon]` (swarm worker `markings-ui`)
- **Branch:** `antigravity/feat-web-underground-caves-optionb-bridge-guards`
- **Scope (`5` files):** `apps/web/src/underground-caves/{acoustics.ts,boot.ts,render-bridge.ts,render-bridge.test.ts}` + this session log. Zero edits to `packages/core`, `packages/worldgen/`, `packages/render/`, `apps/web/src/flags/`, prior logs, or `pnpm-lock.yaml`.

## What Changed

1. **O'Neill Option B `3L+3W` Glass-Bay Exclusion & Wrecked Hulk Silence (`acoustics.ts`):**
   - Exported `CAVE_OPTION_B_SEAM_MARGIN = 0.04`, `resolveCaveOptionBPairs(spec)` (even `6`, odd `3`, omitted/non-finite `bands` on `ends === 'caps'` + trimmed lowercase `oneill-banded-v1` -> `3`; explicit Option A `bands < 2` and `'rim'` rings -> `0`; capped at `12`), overflow-safe `wrapCaveAbsS(pos, circumferenceM)`, and `isCavePosOnOptionBWindow(spec, pos)`.
   - Excluded O'Neill Option B recessed glass skylight bays from subterranean cave acoustic coupling (returning dry open-sky state `enclosure: 0, caveGain: 0, skylightFactor: 1`) since glass window bays have no subterranean rock caverns beneath them.
   - Silenced subterranean cave reverb and drips on `'wrecked'` rings alongside low-atmosphere vacuum, and guarded nullish `pos` / `input` / `spec` safely.
2. **Optional-Chained Atmosphere & Teardown Isolation (`boot.ts`):**
   - Optional-chained `spec.atmosphere?.density` across `syncFromPose` and audio startup, wrapped `readLiveView`/`readCurrentView` reads in `try/catch`, and isolated `offRing()`, `active?.stop()`, `closing.close()`, and `renderSender.clear()` during teardown so every resource always releases cleanly.
3. **MessagePort Boundary & Malformed-Hook Guards (`render-bridge.ts`):**
   - Enforced `!Array.isArray` + `Object.hasOwn` across `sanitizeUndergroundCavesState`, `isUndergroundCavesPortMessage`, and `onPortMessage`.
   - Hardened `toRingKey`, `onRing`, and `onPasses` against malformed `RingSpec` and non-array `passes`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/underground-caves`: `4 files, 0 issues`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: `0 errors`
- `node tools/check/src/cli.ts`: `17/17 PASS`
- `@arcward/web` Node Vitest (`src/underground-caves/ src/flags/underground-caves.test.ts src/skeleton/bundle-diet.test.ts`): `3/3 files, 19/19 PASS` (`natural probe: 0.0243 ms` vs `0.500 ms` budget)
- `./node_modules/.bin/vite build apps/web`: `PASS` (`2,170` modules)
