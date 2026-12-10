# 2026-12-10 — Milestone PR #115: `@arcward/web` Audio Runtime Hardening & Test-Gap Closure (`apps/web/src/audio/**`)

- **Agent:** `m2-audio` (`[antigravity gemini-4-neon]`)
- **Branch:** `antigravity/feat-web-audio-runtime-hardening-milestone-115`
- **Scope (`8` files, `6 M` + `2 A`):**
  - `apps/web/src/audio/slab.ts`
  - `apps/web/src/audio/gesture-unlock.ts`
  - `apps/web/src/audio/a11y-bridge.ts`
  - `apps/web/src/audio/ambience-boot.ts`
  - `apps/web/src/audio/stings-boot.ts`
  - `apps/web/src/audio/soundscape-boot.ts`
  - `apps/web/src/audio/runtime-boot.test.ts` (new — closes all 5 runtime test gaps)
  - `docs/log/2026-12-10-feat-web-audio-runtime-hardening-milestone-115.md`

## What changed

1. **Overflow-safe circumferential wrap & slab hardening (`slab.ts`):**
   - Guarded `computeSlabThicknessM` against null/array `spec`, missing `spec.atmosphere`, and huge `rimWallHeightM * 0.95` overflow.
   - Exported `wrapAudioAbsS(pos, circumferenceM)` using `TILE_BASE_M` + `floorMod` (finite at `ts0 = 1e305`, `-0 -> 0`) and wired it into both `stings-boot.ts` and `soundscape-boot.ts` (replacing overflowing `absS(live.pos)` before `lightAtInto`).
2. **Gesture unlock hardening (`gesture-unlock.ts`):**
   - Guarded `AudioContext` constructor lookup via `globalThis` (`typeof AudioContextCtor === 'function'`), isolated `window.{add,remove}EventListener`, `obs.error`, synchronous `resume()`/`close()` throws, and consumer callbacks.
3. **A11y bridge hardening (`a11y-bridge.ts`):**
   - Rejected array `opts` (`!Array.isArray`), enforced `Object.hasOwn` on `doc`/`storage`, verified `typeof raw === 'string'` on storage reads, and wrapped `doc?.addEventListener?.(...)` in `try/catch`.
4. **Boot hosts hardening (`ambience-boot.ts`, `stings-boot.ts`, `soundscape-boot.ts`):**
   - Enforced `Object.hasOwn` (`ownProp`) + `!Array.isArray` across ALL 8 cross-event handlers in `stings-boot.ts` so prototype-polluted payloads cannot trigger earned stings.
   - Skipped 10 Hz / 2 Hz background polling when `document.hidden === true` and called `(timer as unknown as { unref?: () => void }).unref?.()`.
   - Guarded missing `spec.atmosphere`, missing `live.look`, nullish/array `initial` options, and isolated `app.readLiveView()`, `document.dispatchEvent()`, `obs.error()`, and audio teardown in `try/catch`.
5. **Closed 5 unit-test gaps (`runtime-boot.test.ts`):**
   - Added comprehensive regression tests covering `slab.ts`, `gesture-unlock.ts`, `a11y-bridge.ts`, `ambience-boot.ts`, `stings-boot.ts`, and `soundscape-boot.ts`.

## Verification

- `./node_modules/.bin/biome check apps/web/src/audio/`
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `apps/web/tsconfig.node.json --noEmit`
- `node tools/check/src/cli.ts`
- `./node_modules/.bin/vitest run --root apps/web --project node src/audio/ src/skeleton/bundle-diet.test.ts`
- `./node_modules/.bin/vite build apps/web`
