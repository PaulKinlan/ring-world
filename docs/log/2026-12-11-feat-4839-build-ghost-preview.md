# 2026-12-11: Build translucent green/red placement ghost & placement pulse (#4839)

Tool: `[antigravity render-trees]` (Antigravity Gemini), branch `antigravity/feat-4839-build-ghost-preview`.
Follow-up to `#4832` (`PR #4837`).

## What changed

1. **Per-instance preview/pulse mode (`packages/render/src/building/`):**
   - `types.ts`, `pass.ts`: Added `BUILDING_PREVIEW_NONE` (`0`), `BUILDING_PREVIEW_VALID` (`1`, translucent green ghost), `BUILDING_PREVIEW_BLOCKED` (`2`, translucent red ghost), and `BUILDING_PREVIEW_PLACED` (`3`, solid newly-placed confirmation pulse), plus optional `preview?: Uint8Array | Uint16Array | Float32Array` on `BuildingPartInstanceBufferLike` and `preview?: number` on `BuildingRenderItem`. Packed into existing `stateMeta.w` (`64 B` GPU instance stride unchanged).
   - `batch.ts`, `wasm.ts`, `wasm/building-kernel.wat`, `wasm/bytes.ts`: Added `ghostCounts`, `ghostOffsets`, `ghostCursors` to `BuildingPackScratch` (and WASM static layout `176..259`, `IN_PREVIEW_U8` `960512..968703`) so all opaque parts (`0`, `3`) pack before translucent ghosts (`1`, `2`). Ghosts bypass Option B window stripping (`!isGhost`) so blocked red ghosts remain visible over O'Neill glass window bays. Fixed `DEFAULT_PART_TINTS` IEEE-754 float32 hex literals in `building-kernel.wat` (`0.0025` max diff -> bit-exact `< 1e-5`). Compiled `building-kernel.wasm` is `2,986 B` (`<= 4,096 B` sync budget).
   - `building.wgsl`, `pass.ts`: Added `@location(5) previewMeta: b_v2` carrying `[safePreview, accentMask]`. `BuildingPass` lazily compiles `building-ghost` (`src-alpha` / `one-minus-src-alpha`, alpha `zero` / `one`, `depthWriteEnabled: false`, `depthCompare: 'greater-equal'`, `BLDG_HAS_AMBIENT: 0`, `BLDG_HAS_WEATHERING: 0`, `BLDG_HAS_BEACON: 0`) only when ghosts are present and draws them in the same render pass after solid parts (`greater-equal` keeps blocked red ghosts visible directly on top of already-placed identical parts while still occluding behind closer geometry). `pMode = 3` draws opaque with a calm confirmation pulse honoring `motionScale` (`prefers-reduced-motion`).

2. **Web aim preview & bridge (`apps/web/src/building/`):**
   - `types.ts`, `aim.ts`: Extended `showsBuildPreview` to return `true` for blocked aim states with a ground target (`'occupied'`, `'window'`, `'limit'`, plus `'ok'`), and added `buildPreviewMode` mapping `'ok'` -> `1` (`BUILDING_PREVIEW_VALID`), blocked states -> `2` (`BUILDING_PREVIEW_BLOCKED`), `'no-ground'` / `'unknown'` -> `0`.
   - `render-bridge.ts`: Added optional `preview` column transfer (and strict `ArrayBufferView` length validation in `isValidBatchPayload`) across the `building` `MessagePort`.
   - `boot.ts`: Added parallel `previewBuffer` (`Uint8Array(BUILDING_MAX_PARTS)`), emitted `preview` in `buildRenderSnapshot` for both placed pulse (`BUILD_PLACED_PULSE_MS = 550 ms`) and valid/blocked preview slot `n`, cleared stale pulse timers cleanly on remove/pick-up/undo/ring-swap/`stop()`, and refreshed aim preview immediately on panel `select-part`, `rotate-step`, `toggle-snap`, `applyBiomePreset`, and `[`/`]` cycling.

## Checked

- `node packages/render/src/building/wasm/build.ts --check`: `building-kernel.wasm: 2986 bytes (<= 4096)` PASS.
- `pnpm exec biome check packages/render/src/building apps/web/src/building`: `25` files PASS (`0` errors, `0` warnings).
- `pnpm --filter @arcward/render typecheck && pnpm --filter @arcward/web typecheck`: PASS.
- `pnpm --filter @arcward/render exec vitest run --project node --repeats 5 src/building/`: `2/2` files / `19/19` tests × 5 PASS (`1.86 s`, `building-wasm pack(2048)` `0.0226–0.0261 ms` norm vs `2.5 ms` limit).
- `pnpm --filter @arcward/web exec vitest run --project node --repeats 5 src/building/`: `5/5` files / `36/36` tests × 5 PASS (`1.90 s`, `packNow(512)` `0.0260–0.0275 ms`, `send(64)` `0.0043–0.0056 ms`).
- Real Apple Metal 3 WebGPU (`apple · metal-3`, `f16=true, sw=false`, `0` GPU validation errors):
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated --reporter=verbose --repeats 5 src/building/pass.browser.test.ts`: `1/1` file / `5/5` tests × 5 PASS (`3.93 s`; new ghost/depth-occlusion/pulse test `78 ms` across 5 repeats; `gpu.building` laptop `1920×1080` `512` parts `p50=0.1476–0.1512 ms`; hero `2560×1440` `1024` parts `p50=0.3309–0.3324 ms`).
  - `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/building/render-bridge.browser.test.ts src/building/building-v3.browser.test.ts`: `2/2` files / `3/3` tests PASS (`5.23 s`: `building-v3` `97 ms`, `render-bridge` `29 ms`; under `--repeats 5`, `building-v3` passed `2/2 × 5` while untouched pre-existing `render-bridge.browser.test.ts` persisted `arcward:building` across same-origin repeats `4..12`).
- Uncached full workspace + Chromium `pnpm check` on `c6abaf512` (with `origin/main` `4c74226d2` merged in, `0 cached` across all `7` build/Node/lint/typecheck tasks + `2` Chromium browser tasks): **`pnpm check passed on c6abaf512 in 167 s`** (`19/19` repo checks `3.3 s`; `7/7` Node/lint/typecheck/build tasks `41.9 s` — `@arcward/render` `lint` `1,154` files, `typecheck`, `test:node` **`300/300` / `2,136/2,136`**; `@arcward/web` `lint` `1,168` files, `typecheck`, `build` `2,537` modules, `test:node` **`317/317` / `1,846/1,846`**; `@arcward/render:test:browser` **`180 passed | 1 skipped (181)` / `536 passed | 1 skipped (537)`**; `@arcward/web:test:browser` **`107/107` / `320/320`** + `vitest.copy.config.ts` **`22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)`**).
- Merged `origin/main` (`0e9a961de`) cleanly and ran final `pnpm check` on the final pushed commit before marking Ready.
