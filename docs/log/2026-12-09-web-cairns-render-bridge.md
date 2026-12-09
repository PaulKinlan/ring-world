# 2026-12-09 — Live `?flags=signal-cairns` `SignalCairnsPass` Render Bridge (`#1868`)

- **Tool / Model:** `[antigravity gemini-flash-next]`
- **Issue:** Closes `#1868` (Refs `#1696`, `#171`)
- **Branch:** `antigravity/feat-web-cairns-render-bridge`

## Summary

Connected main-thread Trail Cairns and Signal Beacons (`apps/web/src/cairns/boot.ts`, `?flags=signal-cairns`) to the WebGPU `SignalCairnsPass` (`packages/render/src/signal-cairns/pass.ts`) running inside `apps/web/src/workers/render.ts` over an auto-discovered `MessagePort` bridge with zero edits to `@arcward/core`, `apps/web/src/workers/render.ts`, `packages/render/src/signal-cairns/**`, or `pnpm-lock.yaml`.

## Changes

- **`apps/web/src/cairns/render-bridge.ts`** (new):
  - Exports `attachSignalCairnsRenderBridge(scope, baseHooks)` for `#1644` `workers/render-bridges.ts` `import.meta.glob` auto-discovery.
  - Strictly sanitizes all incoming `MessagePort` payloads (`sanitizeSignalCairnItem`, `sanitizeSignalCairnItems`), dropping non-finite coordinates or invalid kinds (`'cairn' | 'beacon'` only), clamping `charge` `[0, 1]`, `scale` `[0.5, 2.5]`, `patina` `[0, 1]`, capping `id` at 64 chars, and bounding batch length to `SIGNAL_CAIRNS_MAX_BRIDGE_ITEMS` (`128`).
  - Buffers batches across early sends before `onPasses`, replays active batch + `reducedMotion` across WebGPU device recovery (`onPasses`), isolates and clears stale batches across ring switches (`onRing`), and exposes `createSignalCairnsSender` + `isSignalCairnsPortMessage`.
- **`apps/web/src/flags/signal-cairns.ts`**:
  - Preserves `#959` `?cairn=` query capture before `replaceState` while transferring `{ __arcwardSignalCairnsPort: true, port }` only to `'render'` workers (`MessageChannel`) and forwarding `renderPort` into lazily imported `attachSignalCairns`. Closes unclaimed/stopped ports cleanly even when `app.spec` is absent.
- **`apps/web/src/cairns/boot.ts`**:
  - Accepts `renderPort` / `renderSender` and optional `getGroundHeightM` override; leaves bare `/` and non-channel paths completely inert.
  - Maps `'trail'` -> `'cairn'` (`scale: 1.0`) and `'beacon'` -> `'beacon'` (`scale: 1.15`), links weathered patina (`computeCairnPatina`) to ember charge (`max(0.25, 1 - patina * 0.75)`), caches terrain base ground heights (`heightAt(sharedMainRingContext(spec), ...)`) per ring cairn ID, syncs on load / place / remove / proximity recharge / 300 sim-s patina drift / ring swap / `stop()`, and tracks `prefers-reduced-motion` + `A11Y_SETTINGS_EVENT` (`data-aw-reduced-motion`) live without per-frame allocations.
- **Tests:**
  - `apps/web/src/cairns/render-bridge.test.ts` (4 tests)
  - `apps/web/src/cairns/boot.test.ts` (+1 MessagePort end-to-end integration test covering ground clamping, trail/beacon mapping, patina weathering + recharge, removal, ring isolation, reduced-motion, and `stop()`)
  - `apps/web/src/flags/signal-cairns.test.ts` (+1 worker MessagePort handoff test)

## Verification

- `pnpm exec biome check apps/web/src/cairns/render-bridge.ts apps/web/src/cairns/render-bridge.test.ts apps/web/src/cairns/boot.ts apps/web/src/cairns/boot.test.ts apps/web/src/flags/signal-cairns.ts apps/web/src/flags/signal-cairns.test.ts`: PASS (`0` issues)
- `pnpm --filter @arcward/web lint` (`biome check .`): PASS (`334` files, `0` issues)
- `pnpm --filter @arcward/web typecheck` (`tsconfig.json` & `tsconfig.node.json`): PASS
- `pnpm --filter @arcward/web exec vitest run --project node src/cairns/ src/flags/signal-cairns.test.ts src/workers/render-bridges.test.ts`: PASS (`5/5` files, `18/18` tests)
- `pnpm --filter @arcward/web exec vitest run --project node`: `99/100 (448/449)` passed (`1` pre-existing flake in unrelated `src/flags/audio-stings.test.ts`, tracked in open `#1851`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl, lockfile, decisions, models, perf-now, exports`)
- `pnpm --filter @arcward/web build`: PASS (`744` modules transformed)

