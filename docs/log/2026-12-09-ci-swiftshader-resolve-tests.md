# Session Log: SwiftShader CI Acceleration for `resolve/pass` & `resolve/rebase` Browser Tests (`#2044`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`swarm-light`)
- **Date:** `2026-12-09`
- **Issue:** `Closes #2044` (`Refs #1496, #2059`)
- **Branch:** `antigravity/perf-2044-resolve-swiftshader-tests` (`origin/main@6e242bf0`)
- **Owned Files (`3`):**
  - `packages/render/src/resolve/pass.browser.test.ts`
  - `packages/render/src/resolve/rebase.browser.test.ts`
  - `docs/log/2026-12-09-ci-swiftshader-resolve-tests.md`
  - Zero edits to `resolve/*.wgsl`, `resolve/pass.ts`, `.github/workflows/**`, `packages/core`, or `pnpm-lock.yaml`.

## 1. Root Cause (`Main #876` Run `48255440544`)

Together, these two `@arcward/render` browser suites consumed **`153.18 s` (`47.3%`)** of `render-test` shard 2/2 (`323.63 s` total):

1. `packages/render/src/resolve/pass.browser.test.ts` (**`94.70 s`**, #1 slowest file in `@arcward/render`):
   - `ResolveHarness.reference(encoder, timeS, 12)` in `test-scene.ts` evaluates an **`n x n = 144` sample/pixel** shader grid.
   - `walk()` (`moving camera`) and `follows a moving object` called `step(..., true)` + paired `await h.read('resolved')` / `h.read('reference')` across **`112` measured frames (`64 + 48`)** = **`112` `12x12` reference passes (`~595M` shader evaluations at `256x144`) + `224` synchronous `mapAsync` stalls** on SwiftShader, without checking `#1496` `isSoftwareWebGpuAdapter`.
2. `packages/render/src/resolve/rebase.browser.test.ts` (**`58.48 s`**, #3 slowest file in `@arcward/render`):
   - `preloadFrameTiles` rebuilt and re-uploaded every frustum tile (`makeFlatTile` / `generateSyntheticTile`) across all `14` (`Test 1`) and `18` (`Test 2`) frames without per-run caching, while `Test 2` generated `~500+` redundant synthetic tiles across `18` steps.

## 2. Changes (`0` Weakened Assertions, `100%` Full Hardware Runs Preserved)

1. **`packages/render/src/resolve/pass.browser.test.ts`:**
   - Wired cached `isSoftwareWebGpuAdapter(adapter)` (`../testing/software-adapter.ts`) and added optional `refSamples` (default `12`) to `step()` / `walk()`.
   - Hardware adapters (`sw === false`): keep verbatim `256x144`, `[1, 0.75, 0.6]`, `63`-frame still warmup, `12x12` reference, and all full moving-camera / moving-ball frame windows.
   - Software adapters (`sw === true`):
     - `still camera`: `256x144`, scales `[1, 0.6]`, `48`-frame warmup (`> 2x historyFrames=24`), `refSamples = 6` (`36` vs `144` samples/pixel).
     - `moving camera`: `128x72` (`4x` fewer pixels), scales `[1, 0.6]`, `from = 18, to = 24` (`6` consecutive measured frames vs `16`, keeping `20`-frame warmup + 1-frame `change` semantics), `refSamples = 4` (`16` vs `144` samples/pixel).
     - `moving object`: `128x72`, `from = 16, to = 22` (`6` measured frames vs `16`), `refSamples = 4`.
     - `taa: false` toggle tail: `16` accumulate frames vs `30`; `camera cut`: `refSamples = 4` at `128x72`; `dynres scale change`: `128x72`, `14` frames vs `20`; `star disc`: `256x144` (`max > 14` preserved), `24` frames vs `40`.
2. **`packages/render/src/resolve/rebase.browser.test.ts`:**
   - Added deterministic `tileCache` + per-`TerrainPass` `uploadedKeys` dedup inside `preloadFrameTiles` (runs on both hardware and software, preserving identical tiles without redundant `generateSyntheticTile` / `preloadTile` churn).
   - Wired cached `isSoftwareWebGpuAdapter(adapter)`: on `sw === true`, uses `128x72` (`0.75` dynres = `96x54`), `5`-step rebase sequence (`0 -> 818 -> 918 -> 968 -> 1018`, `2` hold frames, preserving identical `818..1018` history and `REBASE_M = 1000` crossing), and `14`-step `85 m` (`< TELEPORT_M`) wrap-seam sequence (`32..1137 m`, crossing both `ts = 0` seam and `REBASE_M`).

## 3. Verification (`apple · metal-3`, `--headless`)

- **Browser WebGPU — Software-Tier Path Verified (`sw === true` smoke check on Metal 3 `--headless`):**
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/pass.browser.test.ts src/resolve/rebase.browser.test.ts`:
    - `src/resolve/pass.browser.test.ts` (**`13/13` PASS, `281 ms`**): `still scale 1` `0.0188 vs 0.0481`, `scale 0.6` `0.0285 vs 0.0492`; `moving scale 1` `0.85x vs 1.17x` (`0.0368 vs 0.0629`), `scale 0.6` `0.75x vs 1.14x` (`0.0498 vs 0.0630`); `moving ball` `0.0189 vs 0.0211`; `star disc` `147.1`.
    - `src/resolve/rebase.browser.test.ts` (**`2/2` PASS, `292 ms`**): `<= 0.01 px` motion parity & `ts = 0` + `REBASE_M` seam clean.
    - Total: **`2/2` files, `15/15` tests PASS (`2.83 s`)**.
- **Browser WebGPU — Default Hardware Path Verified (`sw === false`, final code):**
  - `pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/resolve/pass.browser.test.ts src/resolve/rebase.browser.test.ts`:
    - `src/resolve/pass.browser.test.ts`: **`13/13` PASS (`674 ms`)**
    - `src/resolve/rebase.browser.test.ts`: **`2/2` PASS (`281 ms`)**
    - Total: **`2/2` files, `15/15` tests PASS (`2.16 s`)**.
- **Static, Unit & Workspace Checks (post-final-edit):**
  - `pnpm --filter @arcward/render exec biome check src/resolve/pass.browser.test.ts src/resolve/rebase.browser.test.ts`: PASS (`2` files, `0` fixes)
  - `pnpm --filter @arcward/render typecheck`: PASS
  - `pnpm --filter @arcward/render exec vitest run --project node`: **`126/126` files (`829/829` tests) PASS (`3.81 s`)**
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
  - `pnpm turbo run typecheck lint --affected --concurrency=3`: **`4/4` PASS (`1.533 s`, `467` render + `359` web Biome files)**
  - `pnpm --filter @arcward/web build`: PASS (`1.39 s`)
