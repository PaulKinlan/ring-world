# 2026-12-08 — Perf #736: Deferred resize retirement (`reflections.history0/1`) and dry-frame `encodeWetComposite` skip

- **Agent:** `[antigravity render-terrain hydrogen-l-tf-xhigh]`
- **Issue:** `Refs #736` (layered cleanly on top of merged `PR #720`, `PR #761`, and `PR #787`)
- **Branch:** `antigravity/perf-736-reflections-ts-wet-composite`

## Root Causes & What Changed

1. **Deferred target retirement across dynamic-res resize (`packages/render/src/reflections/ssr.ts`):**
   - `WaterPass.prepass()` (`PASS_ORDER.prepass = 150`) refreshes water bindings (including `ReflectionsPass.reflectionView` -> `reflections.history0/1`) and encodes prepass draws into the shared `CommandEncoder` before `ReflectionsPass.encode()` (`PASS_ORDER.reflections = 275`) runs.
   - Whenever `taa` dynamic resolution resized internal targets mid-frame, `SsrEngine.#ensureTargets()` called `#releaseTargets()` which immediately `.destroy()`ed the previous-frame `reflections.history0`/`history1` textures while still referenced earlier in the same `CommandEncoder`, causing `[Queue].Submit` validation failures (`Destroyed texture [Texture "reflections.history0/1"] used in a submit`).
   - Added `#retiredTextures` / `#retiredBuffers` queues with `#releaseTargets(true)` on resize and `#drainRetired()` at the start of the next `prepare()` (after `queue.submit()` completes) and inside `destroy()`.

2. **Zero-lag contention-free dry-scene `encodeWetComposite` skip (`packages/render/src/reflections/{ssr.ts,ssr.wgsl,pass.ts}`):**
   - In live M1.5 scenes (`ref-high-day`, `ref-first-light`), opaque scene materials produce zero pixels meeting `wetness > 0.01 && roughness <= 0.55`, yet `ReflectionsPass` opened the full-resolution `rgba16float` `loadOp: 'load', storeOp: 'store'` TBDR `encodeWetComposite` pass every hero frame (~`0.7-1.0 ms` TBDR tile load/store on Apple Metal 3).
   - Added `@binding(12) var<storage, read_write> wetFlag: atomic<u32>` cleared before the compute pass (`clearWetFlag`) and copied asynchronously without blocking via `readbackWetFlag` (`onSubmittedWorkDone` -> `mapAsync(READ)` guarded by `#wetGen`). Once two consecutive GPU readbacks confirm zero wet pixels (`#wetDryStreak >= 2`), `encodeWetComposite` skips `beginRenderPass` completely (`0.00 ms` TBDR cost), resetting immediately on any resize, `resetHistory()`, `normalRoughnessView` change, or non-zero wet pixel.
   - Guarded the WGSL flag write with `if (col.x + col.y + col.z > 1e-5 && atomicLoad(&wetFlag) == 0u) { atomicStore(&wetFlag, 1u); }` so wet scenes (`wet-shore`) avoid cross-core atomic write contention (`9.199 -> 4.656 ms` vs unguarded `atomicStore`) and dry scenes issue zero atomic accesses.

3. **Regression coverage (`packages/render/src/reflections/{pass.test.ts,pass.browser.test.ts}`):**
   - Added unit coverage in `pass.test.ts` verifying deferred target retirement (`retiredTextureCount === 5` on resize, drained on next `prepare()`), 2-frame dry-streak `encodeWetComposite` skipping, immediate wet recovery, and full `wetFlag` + `wetFlag.staging` buffer cleanup on `destroy()`.
   - Added real-depth wet-floor + dynamic-res resize + `wetComposite` additive verification in `pass.browser.test.ts` on Apple Metal 3.

## Real Apple Metal 3 GPU measurements

Measured on macOS `arm64`, Chrome `159.0.8154.6`, adapter `apple metal-3` (`headless=true`, `0` errors):

### Full 12-flag stack (`1920x1080`, active GPU clock, w/ `render-ambient` + `render-reflections`)

- Pre-fix `origin/main@f3d05a5` (11-flag): failed `[Queue].Submit` with 5 consecutive `Destroyed texture [Texture "reflections.history0/1"] used in a submit` errors during `taa` dynamic-res resize.
- Post-`#787` + this patch (`bench-reflections-11.ts --with-ambient --seconds=5`, `errors: []`):
  - `ref-high-day` (`high` vs `0.50 ms` hero budget): `p50 = 0.496 ms`, `p95 = 1.100 ms` (`render.frame = 1.426 / 3.805 ms`) — **under budget**
  - `ref-high-day` (`low` vs `0.20 ms` laptop budget): `p50 = 0.166 ms`, `p95 = 0.364 ms` (`render.frame = 0.569 / 2.057 ms`) — **under budget**
  - `ref-first-light` (`high` vs `0.50 ms` hero budget): `p50 = 0.519 ms`, `p95 = 0.979 ms` (`render.frame = 1.383 / 3.663 ms`)

### Standalone workbench (`node tools/bench/gpu-checks/render-reflections.ts --headless --seconds=2`)

| Tier | Budget ms | Before (`origin/main@f3d05a5`) p50 / p95 ms | After p50 / p95 ms | Probe rebuilds delta |
| --- | ---: | ---: | ---: | ---: |
| laptop (`1920x1080`, 1/2 res) | 0.20 | `0.750 / 0.871` | `0.652 / 0.737` | 0 |
| hero (`2560x1440`, full res) | 0.50 | `2.586 / 3.796` | `2.723 / 3.428` | 0 |
| hero wet-shore (`2560x1440`) | 0.50 | `7.445 / 10.212` | `8.128 / 10.016` (`4.656 / 9.824` `--no-shots`) | 0 |

Visual screenshots (`ref-first-light-on.jpg`, `flat-mirror-on.jpg`, `wet-shore-on.jpg`) inspected cleanly with zero regressions.

## Verification

- `pnpm check` (`6/6` tasks successful in `58.651 s`, `0` cached):
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
  - `@arcward/render` typecheck, `biome check`, and full suite: **120/120** files, **652/652** tests PASS
  - `@arcward/web` typecheck, `biome check`, isolated+node (**52/52** files, **301/301** tests PASS), and copy fallback (**17/17** files, **88/88** tests PASS)
- `pnpm --filter @arcward/render exec vitest run --project node src/reflections/`: **3/3** files, **15/15** tests PASS (`227 ms`)
- `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/reflections/pass.browser.test.ts src/water/pass.browser.test.ts src/frame/renderer.browser.test.ts`: **3/3** files, **13/13** WebGPU tests PASS (`1.95 s`)
- `pnpm --filter @arcward/web build`: PASS (`714 ms`)
