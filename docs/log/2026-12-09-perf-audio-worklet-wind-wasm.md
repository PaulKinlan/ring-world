# 2026-12-09 — `744 B` zero-import WAT/WASM DSP kernel for `WindVoice` (`#736`)

- **Tool & model:** `[antigravity hydrogen-l-tf-high]`
- **Branch:** `antigravity/perf-audio-worklet-wind-wasm` (from `origin/main` at `7e0086be`)
- **Ref:** `Refs #736`
- **Audit & pivot rationale (`#5616`):**
  - Profiled the 4 modules named in `#5616` (`0` open PRs):
    - `packages/sim/src/echo-stones/`: `MAX_ECHO_STONES_PER_RING = 24`; `queryNearby` scans `Map` of `<= 24` JS objects + `cloneRecord` + string-ID `Array.sort`.
    - `packages/sim/src/cairns/`: `MAX_TRAIL_CAIRNS_PER_RING = 64`, `MAX_BEACONS_PER_RING = 16`; `queryVisible` scans `Map` of `<= 80` JS objects + `cloneRecord`.
    - `packages/sim/src/artifacts/`: `MAX_BOTTLES_PER_RING = 32`, `MAX_CHIMES_PER_RING = 32`; `advect.ts` calls opaque JS `water.waterAt(...)` every substep; queries scan `<= 64` JS objects.
    - `packages/render/src/echo-stones/`: `packVisibleEchoStonesInto` runs on JS `EchoStoneRenderItem[]` (`<= 48` drawn; measured `8.06 us/call` at 240 JS items, where JS->WASM object marshaling outweighs array work); `buildEchoStoneMesh()` builds 96 vertices once on init.
  - Pivoted to `packages/audio/src/worklet/wind-voice.ts` (`0` open PR overlaps) — the sole remaining un-WASM'd `@arcward/audio` synthesizer, running every 128-frame AudioWorklet quantum on the audio thread.
- **Conflict guard:** Zero edits to `*.browser.test.ts`, `index.ts`, `public.ts`, `packages/core`, `pnpm-lock.yaml`, or `.github/workflows`.

## Changes made

1. **Zero-import WAT/WASM DSP kernel (`packages/audio/src/worklet/wasm/`):**
   - `wind-kernel.wat` -> `wind-kernel.wasm` (**`744 bytes <= 4,096 B`**, `0` imports, exports `mem` (`2..16` pages) and `renderWind`). Keeps `rngL`, `rngR`, `ic1L`, `ic2L`, `ic1R`, `ic2R`, and `st` in WASM locals across the inner sample loop, computing xorshift32 noise (`0x1p-31` exact power-of-2 scale), Zavalishin TPT SVF low-pass update, quadratic wind gain, and `flushDenormal` (`|y| > 1e-20`) with `f32.demote_f64` stores.
   - `build.ts` (`--check`) + `bytes.ts` (`WIND_KERNEL_WASM_B64`).
   - `wasm/index.ts`: `atob`-free `B64_LUT` decoder (`decodeWindWasmBase64`), `WebAssembly === undefined` / throwing-`Module` fallback returning `null`, pre-cached `u32`, `f64`, `outL`, `outR`, `outL128`, `outR128` views for zero per-quantum heap allocations.
2. **AudioWorklet voice bridge (`packages/audio/src/worklet/wind-voice.ts`):**
   - Dispatches finite block renders through `renderWind` (fast zero-alloc `outL128`/`outR128` `.set()` path for 128-frame worklet quanta, multi-chunk support for `count > 4096`), preserving exact `#616` / `#820` guards and pure-TS fallback when WASM is unavailable or disabled.
3. **Tests (`packages/audio/src/worklet/wind-voice.wasm.test.ts`):**
   - Verifies `744 B <= 4,096 B` zero-import binary, `.wasm === bytes.ts` with `atob = undefined`, conditional `wat2wasm` `build.ts --check`, `WebAssembly = undefined` / throwing `Module` fallback, bit-exact `Buffer.compare === 0` `Float32Array` parity across stereo/mono/`n = 1, 17, 128, 5000`/short `right`/interleaved voices/`NaN`/`±Infinity`/`-0`, and constant Rule-9 `10x` `measureBudget` (`0` raw `performance.now()`).

## Speedup & verification

- `375 x 128` stereo blocks (`1s @ 48kHz` via `measureBudget`): WASM **`0.407 ms`** vs TS `1.587 ms` (**`3.90x` faster**, `norm=0.407 ms` << `5.0 ms` Rule-9 10x limit, `Buffer.compare === 0` bit-exact).
- Verified with `build.ts --check` (`744 B`), `biome check` (`8` files), `@arcward/audio tsc --noEmit`, `src/worklet/*` Node Vitest (`2/2` files, `12/12` tests), full `@arcward/audio` Node Vitest (`40/41` files / `248/249` tests — 1 pre-existing failure in untouched `src/workbench.test.ts:48` fixed separately in `#2272`), `node tools/check/src/cli.ts`, `turbo run typecheck lint --affected`, and `@arcward/web run build` (`714ms`).
