# 2026-12-08: Replace fixed 120 ms sleep in touch.browser.test.ts keyboard-look test (#560)

- **Agent:** `[antigravity render-terrain hydrogen-l-tf-xhigh]`
- **Issue:** `#560`
- **Branch:** `antigravity/fix-560-touch-keyboard-look-wait`

## What changed

- **`packages/input/src/touch.browser.test.ts`:**
  - Replaced the fixed `setTimeout(r, 120)` wait in `keyboard-look preset turns the view while an arrow is held, then stops` with `vi.waitFor(() => expect(read().lookAccumX).toBeGreaterThan(0), { timeout: 5_000, interval: 16 })` so parallel SwiftShader/Chromium CI runs wait deterministically for at least two `requestAnimationFrame` ticks (`dt > 0`) before asserting rotation.
  - Replaced the fixed post-`keyup` `setTimeout(40)`/`setTimeout(60)` sleeps with `nextFrames(2)` driven via an unspied `rawRaf` reference captured prior to `vi.spyOn(window, 'requestAnimationFrame')`, and ensured `raf.mockRestore()` runs in `finally`.

## Verification

- `pnpm --filter @arcward/input lint`: pass (`biome check .`, 13 files, 0 errors/warnings)
- `pnpm --filter @arcward/input typecheck`: pass (`tsc --noEmit`)
- `pnpm --filter @arcward/input test`: **5/5 files, 71/71 tests pass** (`2.78 s`; `touch.browser.test.ts` **18/18 `156 ms`**, `input.browser.test.ts` **35/35 `1104 ms`**)
- `node tools/check/src/cli.ts`: pass (`layers, imports, determinism, task files, wgsl`)
