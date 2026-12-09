# Session Log: Live `InscriptionPass` render-bridge for `?flags=lore-decoder`

- **Date:** 2026-12-09
- **Tool / model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1801` (`Refs #1353`, `#1347`, `#1644`)
- **Branch:** `antigravity/feat-web-lore-inscriptions-bridge` (from `origin/main@994184c0`)

## Summary

Wired live `?flags=lore-decoder` scene inscriptions, builders' glyph culture scripts, progressive decoded concept glow, and `prefers-reduced-motion` state from the main thread into WebGPU `InscriptionPass` (`packages/render/src/inscriptions/pass.ts`) via an auto-discovered `render-bridge.ts` MessagePort adapter, with zero edits to `apps/web/src/workers/render.ts`, `packages/core`, `packages/render`, or `pnpm-lock.yaml`.

## Changes

- [`apps/web/src/lore-decoder/render-bridge.ts`](../../apps/web/src/lore-decoder/render-bridge.ts):
  - Added zero-`@arcward/core`-change MessagePort receiver `attachLoreInscriptionsRenderBridge(scope, baseHooks)` auto-discovered by `apps/web/src/workers/render-bridges.ts` (`#1644`), plus `LORE_INSCRIPTIONS_PORT_FLAG`, `isLoreInscriptionsPortMessage`, and `createLoreInscriptionsSender`.
  - Tracks per-taker ring keys & `RingHistoryRenderSpec` references (`WeakMap`) so incremental movement scans (`items`), decoded concept study updates (`decodedConcepts`), and `reducedMotion` changes do not redundantly trigger `InscriptionPass.setRingHistory(...)` `768x512` SDF atlas rebakes, while device recovery (`onPasses`) and ring switches (`onRing`) replay or isolate cleanly.
- [`apps/web/src/flags/lore-decoder.ts`](../../apps/web/src/flags/lore-decoder.ts):
  - Added `configure(boot)` `MessageChannel` handoff transferring `port2` to the `'render'` worker on launch and passing `{ renderPort }` lazily into `attachLoreDecoder`, keeping zero top-level runtime imports so default `/` retains zero bundle/CPU overhead.
- [`apps/web/src/lore-decoder/boot.ts`](../../apps/web/src/lore-decoder/boot.ts):
  - Accepts optional `{ renderPort, renderSender }` without breaking DOM-event-only callers/tests.
  - Clamps local inscription anchors (`ANCHOR_OFFSETS_M`: `[12, 0]`, `[48, 22]`, `[-42, -18]`, `[8, -64]`, inside `180 m` draw range and centered along `+s` forward sightline) plus nearby `@arcward/worldgen` landmarks (`<= 175 m`) onto ground surface `heightAt(ctx, ts0, s, u)` with flush terrain-slab normals (`[0, 0, 1]`, `depthHalfM: 1.5`).
  - Streams `RingHistoryRenderSpec` once per ring (`sentHistoryKey`), live `items`, `decodedConcepts` (updated immediately on `studyInscription`), and `prefers-reduced-motion` (`matchMedia` listener cleaned up in `stop()`).
- Tests:
  - [`apps/web/src/lore-decoder/render-bridge.test.ts`](../../apps/web/src/lore-decoder/render-bridge.test.ts): port message validation, `collectRenderWorkerBridgeAttachers` discovery, pre-mount buffering, no redundant atlas rebakes on incremental sends, `onPasses` device recovery replay, `onRing` isolation, and `clear()`.
  - [`apps/web/src/lore-decoder/boot.test.ts`](../../apps/web/src/lore-decoder/boot.test.ts): end-to-end `MessageChannel` integration verifying terrain-clamped heights (even when flying at `h = 500`), study glow updates without atlas rebake, `matchMedia` reduced-motion sync & listener cleanup, ring swap isolation, and `refreshNow` budget (`0.2403 ms/call` vs `0.5 ms` real / `5.0 ms` CI 10x limit).
  - [`apps/web/src/flags/lore-decoder.test.ts`](../../apps/web/src/flags/lore-decoder.test.ts): `configure(boot)` render worker `MessagePort` transfer and cleanup verification.

## Verification

- `pnpm exec biome check apps/web/src/lore-decoder/ apps/web/src/flags/lore-decoder.ts apps/web/src/flags/lore-decoder.test.ts` -> PASS (`0` issues)
- `pnpm --filter @arcward/web run typecheck` -> PASS (`tsconfig.json` & `tsconfig.node.json`)
- `pnpm --filter @arcward/web run lint` -> PASS (`331` files, `0` issues)
- `pnpm --filter @arcward/web exec vitest run --project node --reporter=dot` -> PASS (`99/99` files, `442/442` tests; `[web-lore-decoder] refreshNow: 0.2403 ms/call`, zero raw `performance.now()` in `*.test.ts`)
- `node tools/check/src/cli.ts` -> PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/web run build` -> PASS (`vite build` in `675 ms`)
