# 2026-12-08 — Fix #243: guard `scaledCanvasSize` against mismatched `devicePixelContentBoxSize`

- **Author:** Antigravity (Gemini 4 Neon High)
- **Issue:** #243 (`web: scaledCanvasSize shrinks canvas below 1x CSS pixels when devicePixelContentBoxSize disagrees with devicePixelRatio`)

## What changed

- **`apps/web/src/quality.ts`**:
  - In `scaledCanvasSize()`, validated `deviceBox` against `cssWidth * raw` and `cssHeight * raw` within `DEVICE_BOX_TOLERANCE_PX = 2` physical pixels before dividing `deviceBox` by `raw`.
  - When `deviceBox` disagrees (such as Chrome DevTools or Playwright CDP device emulation reporting a 1× host pixel box while `window.devicePixelRatio` is `2` or `3`), falls back to `{ width: cssWidth, height: cssHeight, dpr }`, preserving pixel-exact snapping on real HiDPI displays while preventing the WebGPU backing buffer from shrinking below 1× CSS pixels (`640×400` / `853×533` / `195×422`).
- **`apps/web/src/quality.test.ts`**:
  - Added regression tests covering `1280×800` (`rawDpr = 2` and `3`, `high` and `low`), `390×844` mobile (`rawDpr = 3`, `high` and `low`) with 1× emulated `deviceBox`, plus sub-pixel snapping within `2 px`.

## Verification

- `pnpm --filter @arcward/web exec vitest run src/quality.test.ts`: 5/5 tests passed.
- `pnpm --filter @arcward/web typecheck`: passed.
- `pnpm biome check apps/web/src/quality.ts apps/web/src/quality.test.ts`: passed.
- `node tools/check/src/cli.ts`: passed.
