# 2026-12-09 — Harden `apps/web/src/overlooks/boot.ts` ring-switch race, hotkey & non-finite guards (`#1974`)

- **Tool / Model:** `antigravity gemini-4-neon` (swarm worker `m2-audio`)
- **Issue:** `#1974`
- **Branch:** `antigravity/fix-1974-web-overlooks-guards`

## What changed

1. **`apps/web/src/overlooks/boot.ts`**
   - Fixed an async ring-switch `finally` race in `hop()`: captured the per-search `AbortController` (`const ac = new AbortController()`) and guarded `busy = false; abortController = null` and error/abort `setLabel()` calls with `if (abortController === ac)`, so a settling aborted Ring A search can never clobber an active Ring B search or orphan its `AbortController`.
   - Extracted and exported `shouldIgnoreOverlookHotkey(ev, doc)` adding missing `ev.defaultPrevented`, `doc.activeElement` editable-target focus, and Clean View (`.aw-ui.aw-clean`, `.aw-ui[hidden]`, `documentElement.classList.contains('aw-clean')`) guards on `G`.
   - Hardened `pickNextOverlookIndex()` and `hop()` against degenerate `circumferenceM <= 0`, non-finite `currentPos`/`livePos`/`candidate.pos`/`minHopM`/`target.look`/`target.horizonRad`, and float64 overflow (via `Math.hypot(ds, du) >= minHopM`).
   - Made `detach()` idempotent and isolated each cleanup step (`offRing()`, `abortController.abort()`, `window.removeEventListener()`, `shellObserver.disconnect()`, `button.remove()`) in `try/catch`.

2. **`apps/web/src/overlooks/boot.test.ts`**
   - Added unit coverage for degenerate `circumferenceM`/non-finite coords/overflow-safe `pickNextOverlookIndex`, `shouldIgnoreOverlookHotkey`, the Ring A -> Ring B `finally` race + throwing `offRing()` teardown isolation, and non-finite `look`/`horizonRad`/vista sanitization.

## Verification

- `node tools/check/src/cli.ts`: PASS
- `./node_modules/.bin/biome check apps/web/src/overlooks`: PASS
- `./node_modules/.bin/tsc --noEmit -p apps/web/tsconfig.json` & `tsconfig.node.json`: PASS
- Node Vitest (`src/overlooks/boot.test.ts`): PASS
- Chromium isolated (`src/overlooks/boot.browser.test.ts`): PASS
