# Session Log: SwiftShader CI Acceleration for `ambient`, `vegetation-look`, `craft`, `frame/hifi` & `post` (`Refs #2047`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`swarm-light`)
- **Date:** `2026-12-09`
- **Issue:** `Refs #2047, #1496, #2059`
- **Branch:** `antigravity/perf-2047-remaining-swiftshader-tests` (`origin/main@fa49d949`)
- **Owned Files (`6`):**
  - `packages/render/src/ambient/wiring.browser.test.ts`
  - `packages/render/src/ambient/pass.browser.test.ts`
  - `packages/render/src/vegetation-look/vegetation-look.browser.test.ts`
  - `packages/render/src/craft/pass.browser.test.ts`
  - `packages/render/src/frame/hifi.browser.test.ts`
  - `docs/log/2026-12-09-ci-swiftshader-remaining-tests.md`
  - (`packages/render/src/post/pass.browser.test.ts` verified untouched at `95 ms` since all tests already run single-frame `64x64` / `32x32` targets; zero edits to `.github/workflows/**`, `pass.ts`, `*.wgsl`, `packages/core`, or `pnpm-lock.yaml`.)

## 1. Changes (`isSoftwareWebGpuAdapter` Tiering, `100%` Full Hardware Runs Preserved)

1. **`packages/render/src/ambient/wiring.browser.test.ts` (`7.29 s` CI):**
   - Cached `isSoftwareWebGpuAdapter(adapter)` (`../testing/software-adapter.ts`): on software adapters runs `modulates ambient fill` and `PrepassPass + AmbientPass + Terrain + Tree + GroundCover` at `96x54` (`1.78x` fewer pixels, scaling pixel-count assertions cleanly by `areaScale` and `bakeViewsPerFrame: 8`) and runs `#1240` `AmbientResources.bindGroup` resize checks at `64x36 -> 48x27` (`4x` fewer pixels).
2. **`packages/render/src/ambient/pass.browser.test.ts` (`1.38 s` CI):**
   - On software adapters scales Test 4 (`24`-frame trunk-base contact AO) from `256x160 -> 160x100` (`2.56x` fewer `GTAO` + `packR8` pixels) and Test 6 (`csPackR8` non-multiple-of-4 packing) from `162x100 -> 98x60` (`halfW = 49` trailing-lane check preserved).
3. **`packages/render/src/vegetation-look/vegetation-look.browser.test.ts` (`5.33 s` CI):**
   - On software adapters scales the `5`-pass backlit canopy / wind-shift preview from `128x72 -> 64x36` (`4x` fewer procedural fragment evaluations & readback bytes).
4. **`packages/render/src/craft/pass.browser.test.ts` (`1.97 s` CI, `455` rendered frames):**
   - On software adapters scales Tests 1 & 3 from `160x90 -> 96x54` (`2.78x` fewer pixels across all `455` frames, scaling `diffPixels` counts proportionally by `areaScale`) and Test 2 from `128x72 -> 96x54`.
5. **`packages/render/src/frame/hifi.browser.test.ts` (`5.08 s` CI):**
   - ~~On software adapters scales Test 3 (`M1 vs HiFi` twin `Renderer + TerrainPass` parity, `#489`) from `128x72 -> 96x54`~~ **Reverted (follow-up, `[antigravity opus-5.5-high]`):** CI `render-test (1)` on SwiftShader failed the `differOver2 === 0` assertion at `96x54` (`px=(9,12) m1=[147,180,126] hifi=[145,180,123]`), while `128x72` passes. The pixel-identical capture is a parity check, not a speed target, so `hifi.browser.test.ts` is left exactly as on `main` (`128x72` on every adapter).

## 2. Verification (`apple · metal-3`, `--headless`)

- **Browser WebGPU — Software-Tier Path Verified (`sw === true` smoke check):**
  - `chromium-isolated src/{ambient/wiring,ambient/pass,vegetation-look/vegetation-look,craft/pass,frame/hifi}.browser.test.ts`: **`5/5` files, `20/20` tests PASS (`6.88 s`)**: `vegetation-look` `385ms`, `ambient/wiring` `505ms`, `ambient/pass` `543ms`, `frame/hifi` `655ms`, `craft/pass` `380ms` (`0.0700 ms` norm).
- **Browser WebGPU — Default Hardware Path Verified (`sw === false`, final code):**
  - `chromium-isolated src/{post/pass,vegetation-look/vegetation-look,ambient/wiring,ambient/pass,frame/hifi,craft/pass}.browser.test.ts`: **`6/6` files, `25/25` tests PASS (`3.05 s`)**: `post` `95ms`, `vegetation-look` `43ms`, `ambient/wiring` `284ms`, `ambient/pass` `350ms` (`footAo=0.737`), `frame/hifi` `463ms`, `craft/pass` `380ms` (`0.1200 ms` norm).
- **Static, Unit & Workspace Checks (post-final-edit):**
  - `pnpm --filter @arcward/render exec biome check src/ambient/wiring.browser.test.ts src/ambient/pass.browser.test.ts src/vegetation-look/vegetation-look.browser.test.ts src/craft/pass.browser.test.ts src/frame/hifi.browser.test.ts`: PASS (`5` files, `0` fixes, `0` warnings)
  - `pnpm --filter @arcward/render typecheck`: PASS
  - `pnpm --filter @arcward/render exec vitest run --project node`: **`126/126` files, `832/832` tests PASS (`21.66 s`)**
  - `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
  - `pnpm turbo run typecheck lint --affected --concurrency=3`: **`4/4` PASS (`4.178 s`, `467` render + `359` web Biome files)**
  - `pnpm --filter @arcward/web build`: PASS (`757` modules, `1.22 s`)
