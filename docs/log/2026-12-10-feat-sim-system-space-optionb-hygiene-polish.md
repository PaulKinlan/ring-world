# 2026-12-10 — `sim/system-space` (`#103`): Defaulted Option B Port Land-Strip Snapping, Prototype-Safe Condition, Overflow-Safe `ts0` Wrap & Control-Char/Nullish Guards

- **Agent / Model:** `m2-craft` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-sim-system-space-optionb-hygiene-polish`
- **Refs:** `#1495`, `#2219`

## What changed

Strictly inside `packages/sim/src/system-space/**` (zero edits to `packages/core`, `packages/sim/src/index.ts`, `.wat`/`.wasm` binaries, or other packages):

1. **Defaulted Option B bands, prototype-safe condition & overflow-safe `ts0` wrap ([`packages/sim/src/system-space/ports.ts`](../../packages/sim/src/system-space/ports.ts), [`packages/sim/src/system-space/public.ts`](../../packages/sim/src/system-space/public.ts)):**
   - Widened `resolveSystemSpaceBandPairs(ring)` to normalize omitted/`NaN` `bands` on `ends === 'caps'` + `generator === 'oneill-banded-v1'` to `3` pairs (`3L+3W`, Option A `bands < 2` / open -> `0`), ensuring O'Neill End-Cap Axial Hubs always snap onto solid Land Strips.
   - Exported overflow-safe `wrapSystemSpaceAbsS` and `isSystemSpacePosOnOptionBWindow`.
   - Guarded `snapPortSNormToLandStrip` against non-finite `sNorm` and `CONDITION_FACTOR[ring.condition]` with `Object.hasOwn` so prototype keys (`'toString'`/`'constructor'`) fall back cleanly to `0.9`.
   - Upgraded `nearestRimPortInto` to use overflow-safe `wrapSystemSpaceAbsS` before `deltaPosS`.
2. **Control-char jump validation & nullish world guards ([`packages/sim/src/system-space/state.ts`](../../packages/sim/src/system-space/state.ts)):**
   - Rejected C0/DEL control characters (`< 0x20` / `0x7f`) in `requestInterRingJump` (`'invalid-target'`).
   - Hardened `systemSpaceEnabled`, `getSystemSpaceState`, `setOrbitalControls`, `beginRimLaunch`, `beginReturnEntry`, `requestInterRingJump`, and `abortSystemSpaceToSurface` against nullish `world`, and upgraded `beginRimLaunch` distance wrap to overflow-safe `wrapSystemSpaceAbsS`.
3. **Regression tests ([`packages/sim/src/system-space/system-space.test.ts`](../../packages/sim/src/system-space/system-space.test.ts)):**
   - Added coverage for defaulted/`NaN` Option B `oneill-banded-v1` port snapping, prototype `ring.condition`, `NaN` `sNorm`, overflow-safe huge safe-integer `ts0` nearest-port lookup, control-char jump rejection, and nullish world calls.

## Verification & measurements

- `./node_modules/.bin/biome check packages/sim/src/system-space/`: **11 files, 0 issues**.
- `./node_modules/.bin/tsc -p packages/sim/tsconfig.json --noEmit` & `apps/web/tsconfig.json --noEmit`: **0 errors**.
- `./node_modules/.bin/vitest run --root packages/sim --project node src/system-space/`: **2/2 files, 13/13 PASS** (`WASM = 0.448 us vs TS = 1.184 us (2.64x)`; `idle = 0.0265 us/tick`, `active = 0.889 us/tick`).
- `./node_modules/.bin/vitest run --root apps/web --project node src/system-space/`: **2/2 files, 11/11 PASS** (`sampleNow = 3.25 us`).
- `node tools/check/src/cli.ts`: **17/17 PASS**.
