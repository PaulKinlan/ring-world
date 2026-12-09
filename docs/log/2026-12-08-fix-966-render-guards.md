# 2026-12-08 — Fix #966: non-finite & overflow guards in vegetation-look, shader-debug, and debug

- **Tool / model:** Antigravity (`gemini-4-neon-xhigh`, `@render-trees`)
- **Issue:** Closes #966 (`bug`, `found`, `size-S`)
- **Branch:** `antigravity/fix-966-render-guards` (off `origin/main@0505485`)

## What was wrong

Auditing `packages/render/src/{vegetation-look,shader-debug*,debug}/` uncovered three groups of runtime guard and error-recovery defects:

1. **`packages/render/src/vegetation-look/{wind.ts,foliage.ts}`:**
   - `clamp(v, lo, hi)` returned `NaN` on `NaN` inputs, letting `NaN` bypass early-return guards (`flex <= 0`, `sway <= 0`, `leafMask <= 0`, `trans <= 0`, `vis <= 0`, `cover <= 0`, `fade <= 0`, `detailFade <= 0.001`).
   - `windAt`, `windOffset`, `windTreeDisplacement`, and `windBladeDisplacement` leaked `NaN`/`Infinity` on non-finite or overflow-magnitude wind velocity (`1e200`, `1e308`), `stiffness`, `swayWeight`, `isLeaf`, `verticalFrac`, `flexibility`, `bladeHeightM`, `phase`, `worldH`, and local coordinates.
   - `safeNormalize` in `foliage.ts` leaked `[NaN, NaN, NaN]` on `NaN`/`Infinity` and collapsed to `[0, 0, 0]` on `1e200` vectors due to `x*x` overflow; `foliageClumpDetail`, `shadeFoliage`, `transmissionTint`, and `farForestTerrainColor` leaked `NaN`/`Infinity` on non-finite or extreme inputs (including `impostorFadeStartM + span === impostorFadeStartM` dividing `0 / 0` in `smoothstep`).
2. **`packages/render/src/shader-debug/{pass.ts,probe.ts}`:**
   - `ShaderDebugProbeSampler.encode()` set `#reading = true` and `#active = req` before `device.queue.writeBuffer`, `encoder.beginComputePass`, and `encoder.copyBufferToBuffer`. A synchronous throw left `#reading = true` permanently wedged and `req`'s promise unresolved forever.
   - `ShaderDebugPass` accepted unchecked runtime `mode` strings (`MODE_INDEX[mode] === undefined` -> `order = NaN`, `#paramsData[0] = NaN`), and `#releaseGpuResources()` did not clear `#color.view` on `destroy()`.
3. **`packages/render/src/debug/{pass.ts,ring.ts}`:**
   - `DebugGridPass.encode()` computed `(((C - absS) % C) + C) % C`, overflowing `C - absS` to `Infinity` and writing `NaN` for finite `C = 1e308, absS = -1e308`.
   - `debugRing(Number.MAX_VALUE)` overflowed `Math.round(safeCirc / CIRC_QUANTUM_M) * CIRC_QUANTUM_M` / `spinMps` to `Infinity` and produced `rotationS = NaN`.

## What changed

- `packages/render/src/vegetation-look/wind.ts`: guarded `clamp` against non-finite values, added `safeFinite`, replaced `bx*bx + by*by` with overflow-safe `Math.hypot`, guarded `wind`/`phase`/`worldH`/`localX/Y/Z`/`bladeHeightM` and trigonometric/output channels across `windAt`, `windOffsetFromSample`, `windOffset`, `windTreeDisplacement`, and `windBladeDisplacement`.
- `packages/render/src/vegetation-look/foliage.ts`: guarded `clamp`, `safeNonNeg`, `smoothstep` (including `span <= 0` / non-finite), overflow-safe `Math.hypot` `safeNormalize`, homogeneous scaling in `transmissionTint`, and finite input/output guards across `foliageClumpDetail`, `shadeFoliage`, and `farForestTerrainColor`.
- `packages/render/src/shader-debug/pass.ts`: added `isShaderDebugMode` guard in `shaderDebugModeIndex`, `ShaderDebugPass` constructor, and `setMode()`, and cleared `#color.view` in `#releaseGpuResources()`.
- `packages/render/src/shader-debug/probe.ts`: wrapped GPU write/compute/copy submission in `try/catch` invoking `finishRead(null)` so synchronous throws cleanly reset `#reading`, promote any queued probe, and resolve the failed request to `null`.
- `packages/render/src/debug/pass.ts`: replaced `absS - Math.floor(absS / 1000) * 1000` and `C - absS` with overflow-safe remainder math (`absS % 1000` and `absS % C` before subtracting).
- `packages/render/src/debug/ring.ts`: clamped `safeCirc` to `MAX_RING_CIRC_M` (`Math.floor(1e300 / CIRC_QUANTUM_M) * CIRC_QUANTUM_M`) so `circumferenceM`, `radiusM`, `spinMps`, and `rotationS` stay strictly finite.
- Added regression unit tests in `packages/render/src/vegetation-look/vegetation-look.test.ts`, `packages/render/src/shader-debug/pass.test.ts`, and `packages/render/src/debug/pass.test.ts`.

## Verification

- **TDD red (before fix):** `3 failed | 21 passed (24)` across `vegetation-look.test.ts`, `shader-debug/pass.test.ts`, and `debug/pass.test.ts`.
- **TDD green (after fix):** `3 passed (3)` files, `24 passed (24)` tests in `168 ms`.
- **Biome (`packages/render/src/{vegetation-look,shader-debug,debug}`):** `14` files, `0` issues.
- **`node tools/check/src/cli.ts`:** PASS (`layers, imports, determinism, task files, wgsl`).
- **`TURBO_SCM_BASE=origin/main pnpm turbo run typecheck lint --affected`:** `4/4` PASS (`1.063 s`).
- **`pnpm --filter @arcward/render exec vitest run --project node`:** `89/89` files, `555/555` tests PASS (`2.88 s`).
- **`pnpm --filter @arcward/web build`:** PASS (`408` modules, `390 ms`).
- **`pnpm --filter @arcward/render exec vitest run --project chromium-isolated src/debug/pass.browser.test.ts src/shader-debug/pass.browser.test.ts src/vegetation-look/vegetation-look.browser.test.ts`:** `3/3` files, `6/6` tests PASS (`1.70 s`, Apple Metal 3).
