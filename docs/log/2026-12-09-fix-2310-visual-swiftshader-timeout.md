# 2026-12-09 — Fix #2310 `tools/bench/visual` SwiftShader first-frame timeout flake

- **Tool / Model:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Issue:** `#2310`
- **Branch:** `antigravity/fix-2310-visual-swiftshader-timeout`

## Root Cause
Every timeout in the visual capture pipeline (`VISUAL_GOTO_TIMEOUT_MS = 90 s`, `VISUAL_SCREENSHOT_TIMEOUT_MS = 120 s`, `SHOT_SETTLE_BASE_MS = 120 s`) already accounted for CPU-bound SwiftShader under 2-way parallel Linux CI, except the hardcoded `30_000 ms` `firstFrame` race in `apps/web/src/bench/entry.ts:143`. Under shared Linux CI load, `ref-into-the-star` legitimately took `33,935 ms` to finish cold SwiftShader shader compilation + first frame, failing just 3.9 s past the 30 s cutoff. Additionally, `tools/bench/visual/runner.ts` evaluated `window.__arcwardShotReady` directly after `domcontentloaded` without `waitForFunction` (unlike `tools/bench/src/runner.ts` `#625`).

## Changes
- `apps/web/src/bench/settle.ts`: exported `SHOT_FIRST_FRAME_BASE_MS` (`30_000`), `SHOT_FIRST_FRAME_SOFTWARE_MS` (`90_000`), `SHOT_FIRST_FRAME_MIN_MS` (`1_000`), `SHOT_FIRST_FRAME_MAX_MS` (`240_000`), and `resolveShotFirstFrameTimeoutMs(rawParam, adapter)` to honor explicit clamped `?firstFrameTimeoutMs=` query overrides or grant `90 s` on known software WebGPU adapters.
- `apps/web/src/bench/entry.ts`: wired `resolveShotFirstFrameTimeoutMs(params.get('firstFrameTimeoutMs'), adapter)`, cleared the timeout timer cleanly in `.finally()`, and skipped the post-firstFrame `settleMs` sleep when `firstFrameMs === null`.
- `apps/web/src/bench/settle.test.ts`: added unit tests covering hardware/software adapter defaults, explicit `?firstFrameTimeoutMs=` clamping, and invalid/NaN/negative inputs.
- `tools/bench/visual/runner.ts` & `tools/bench/visual/index.ts`:
  - Exported `VISUAL_SOFTWARE_FIRST_FRAME_TIMEOUT_MS` (`90_000`), `VISUAL_HARDWARE_FIRST_FRAME_TIMEOUT_MS` (`30_000`), `VISUAL_SOFTWARE_FIRST_FRAME_RETRIES` (`1`), `resolveVisualFirstFrameTimeoutMs`, and `shouldRetryVisualCapture`.
  - Extended `buildShotUrl` with optional `firstFrameTimeoutMs` forwarded via `?firstFrameTimeoutMs=...`.
  - Added `waitForFunction(() => Boolean(globalThis.__arcwardShotReady))` before evaluating `__arcwardShotReady` (`#625` parity).
  - Added single isolated page-reset (`about:blank`) retry strictly for transient software-mode first-frame timeout flakes (`shouldRetryVisualCapture`), never retrying hardware runs, JS errors, or pixel diffs.
- `tools/bench/visual/visual.test.ts`: added unit tests for timeout resolution, URL propagation, and retry gating.

## Verification
- `node tools/check/src/cli.ts`: PASS (all 13 repo checks)
- `pnpm exec biome check apps/web/src/bench/ tools/bench/visual/`: PASS (`29` files, `0` issues)
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/tool-bench exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/bench/`: **4/4 files, 33/33 tests PASS** (`291 ms`)
- `pnpm --filter @arcward/tool-bench exec vitest run src/`: **9/9 files, 51/51 tests PASS** (`669 ms`)
- `pnpm --filter @arcward/tool-bench exec vitest run visual/visual.test.ts`: **1/1 file, 14/14 tests PASS** (`13.54 s`, all 7 live reference views `PASS` on Apple Metal 3: `ref-first-light` `0.00%`, `ref-long-dusk` `0.00%`, `ref-into-the-star` `0.00%`, `ref-under-the-plate` `0.13%`, `ref-from-the-ridge` `0.23%`, `ref-into-the-ground` `1.22%`, `ref-high-day` `1.98%`)
