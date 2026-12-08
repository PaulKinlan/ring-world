# 2026-12-08 — Additive render-worker `captureFrame` contract (`Refs #251`)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/contract-251-capture-frame` off `origin/main` (`dd0bf59`, strictly after `PR #554` merged)
- **Tracking:** `Refs #251` (label `contract`; strictly additive message types in `packages/core/src/messages.ts` to unblock PR 2 of `#251`: one-shot true-`2×` render-target readback in `@arcward/render` plugged into `PR #582`'s `CaptureCanvasOptions.provider` without toggling persistent swapchain `COPY_SRC`)

## Changes (3 files)

- `packages/core/src/messages.ts`: adds DOM-free `FrameCaptureRequest` (`id`, optional `scale?: 1 | 2`, optional `maxDim?: number`), `FrameCaptureResult` (`id`, `width`, `height`, zero-copy transferable `rgba: ArrayBuffer | null`, optional `error?: string`), `captureFrame` member on `MainToRender`, `capturedFrame` member on `RenderToMain`, and both entries in `MESSAGE_TYPES`. Zero breaking edits to existing message types.
- `packages/core/src/messages.test.ts`: adds `captureFrame` and `capturedFrame` to `allTypes` and checks typed request, success (`ArrayBuffer`), and failure (`rgba: null`, `error`) envelopes with `isMessage()`.
- `docs/log/2026-12-08-contract-251-capture-frame.md`: this log.

## Verification (`0` Mac GPU)

- `pnpm exec biome check packages/core/src/messages.ts packages/core/src/messages.test.ts` — 0 errors, 0 warnings (`30 ms`).
- `pnpm --filter @arcward/core test` — **10/10 files, 86/86 tests PASS (`367 ms`)**.
- `pnpm exec turbo run typecheck` — **25/25 packages PASS (`2.414 s`)**.
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
