# 2026-12-08 — Fix #727: Harden `apps/web/dev` and `tools/bench/{visual,src}`

**Tool / model:** `[antigravity gemini-4-neon]` (`@water-border` swarm worker)
**Issue:** #727
**Branch:** `antigravity/fix-727-web-dev-bench-visual-guards`

## What I did

1. **`apps/web/dev/workbenches.ts` & `apps/web/dev/surfaces.ts`:**
   - Fixed URL-encoded path-traversal bypass in `workbenchTarget` by decoding up to 2 passes (`decodeURIComponent`), rejecting malformed `%`, `\`, `\0`, empty segments, `.` / `..`, and asserting `resolve(wbRoot, decoded).startsWith(wbRoot + sep)`.
   - Guarded `findWorkbenches` against missing `packages/` directories and non-directory `workbench` entries.
   - Destroyed the `createReadStream` handle in `surfaces.ts` when `res` closes before `writableEnded`.
2. **`tools/bench/visual/png.ts` & `tools/bench/visual/runner.ts`:**
   - Validated `IHDR` length (`=== 13`), rejected duplicate/misplaced `IHDR`, enforced `MAX_PNG_DIM = 16_384` / `MAX_PNG_PIXELS = 67_108_864`, and passed `{ maxOutputLength }` to `inflateSync`.
   - Rejected non-positive/non-integer/oversized RGBA dimensions in `encodePng`.
   - Validated positive safe-integer dimensions and non-truncated buffers in `compareRgba`, and sanitized non-finite `channelThreshold`/`maxDiffRatio`.
   - Nested `try { await browser?.close(); } finally { await server.close(); }` in `runVisualSuite`, sanitized `settleMs`/`channelThreshold`/`maxDiffRatio`, and omitted `currentPath` in error cards when failure occurred before writing the screenshot.
3. **`tools/bench/src/flash.ts` & `tools/bench/src/server.ts`:**
   - Guarded `srgbByteToRelativeLuminance`, `srgbByteToRedFlashValue`, `summarizeRgbaFrameGrid`, and `analyzeFlashSequence` against non-finite inputs, non-positive `cols`/`rows`, and invalid `windowMs <= 0` / `NaN`.
   - Closed the Vite dev server in `startBenchServer` if `server.listen()` throws.

## Checks

- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`).
- `biome check apps/web/dev tools/bench/visual tools/bench/src`: PASS.
- `tsc --noEmit` on `@arcward/web` (`tsconfig.json` & `tsconfig.dev.json`) and `@arcward/tool-bench`: PASS.
- `pnpm --filter @arcward/web exec vitest run --project node dev/workbenches.test.ts dev/surfaces.test.ts`: PASS.
- `pnpm --filter @arcward/tool-bench test`: PASS.
