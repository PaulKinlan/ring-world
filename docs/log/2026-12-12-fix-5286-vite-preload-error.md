# Log: #5286 — Do not preventDefault() `vite:preloadError` in `stale-chunk.ts`

- **Issue:** `#5286` (live prod telemetry catch on build `9c338cc03815` during `18:40 PST` hourly sweep; follow-up to `#5233` / `PR #5244`)
- **Branch:** `antigravity/fix-5286-vite-preload-error` (based on `origin/main` `40b098df5`)
- **Date:** 2026-12-12

## Problem

Live production `/admin/api` telemetry hit two crashes right after deploys:
1. `TypeError: Cannot destructure property 'attachFieldGuide' of 'undefined' as it is undefined.` (`apps/web/src/field-guide/stub.ts:197`)
2. `TypeError: Cannot read properties of undefined (reading 'createSoundscapeCueTracker')` (`apps/web/src/audio/soundscape-boot.ts:194,365`)

In `apps/web/src/skeleton/stale-chunk.ts`, `onPreloadError` called `ev.preventDefault()` on `vite:preloadError`. Because Vite's `__vitePreload` helper runs `window.dispatchEvent(e); if (!e.defaultPrevented) throw err;`, preventing default caused dynamic `import()` promises to swallow the rejection and resolve to `undefined`, immediately crashing downstream `.then(...)` destructurers/dereferencers.

## Changes

- **`apps/web/src/skeleton/stale-chunk.ts`:**
  - Stopped calling `ev.preventDefault()` inside `onPreloadError` so Vite rejects failed dynamic `import()` promises cleanly instead of resolving `undefined`, while continuing to record one deduplicated `web.stale-chunk` event, show the gentle reload notice, and keep `ev.preventDefault()` on `unhandledrejection`.
  - Tracked intercepted preload error objects in `seenPreloadErrors: WeakSet<object>` so rethrown preload failures are still recognized and suppressed in `unhandledrejection` and `reportIfStaleChunk` even if a runtime formats the error message atypically.
  - Exported shared `reportLazyImportError(err, source, data)` helper combining `reportIfStaleChunk` suppression with isolated `obs.error` fallback.
- **`apps/web/src/field-guide/stub.ts` & `apps/web/src/audio/soundscape-boot.ts` (+ sibling default-on lazy stubs/boot/flags):**
  - Routed caught lazy-import rejections in `field-guide/stub.ts`, `audio/{soundscape,ambience}-boot.ts`, `skeleton/bare-launchers.ts`, `{controls-guide,photo-mode,ring-minimap,flight-autopilot,chord-drive,live-presence,shared-edits}/stub.ts`, and `flags/{field-guide,audio-soundscape,audio-ambience,audio-director,controls-guide,photo-mode,ring-minimap,flight-autopilot,chord-drive,shared-edits,ui-onboarding-and-privacy}.ts` through `reportLazyImportError`.
  - Strictly disjoint from active open PRs (`#5216`, `#5259`, `#5264`, `#5265`, `#5276`, `#5280`, `#5282`, `#5285`).
- **`apps/web/src/skeleton/stale-chunk.test.ts`:**
  - Updated `vite:preloadError` assertion to verify `defaultPrevented === false`, added `seenPreloadErrors` + `reportLazyImportError` assertions, and added `__vitePreload` rejection simulation verifying `.then(({ attachFieldGuide }) => ...)` never executes with `undefined` and emits zero `obs.error` entries.

## Verification

- **Off-GPU uncached (`7dba8edad`, merged `origin/main` `3d476b40d`):** `TURBO_FORCE=true pnpm check --strict --browser=none` -> `pnpm check passed on 7dba8edad in 16 s` (`0` cached, `4/4` tasks, `19/19` repo checks, `@arcward/web` lint `1358` files / tsc / `vite build` `2806` modules / Node `358/358` `2182/2182`).
- **Full uncached browser + WebGPU check:** Run on latest commit SHA (`pnpm check passed on <sha>` posted on PR `#5289`).
