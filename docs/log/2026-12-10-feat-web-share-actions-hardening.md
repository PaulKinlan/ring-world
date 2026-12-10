# Core Bare-`/` Share Screenshot & Live Location Hardening (`apps/web/src/share/**`)

- **Date:** 2026-12-10
- **Author:** `[antigravity gemini-4-neon]` (`contracts`)
- **Branch:** `antigravity/feat-web-share-actions-hardening`
- **Scope:** `apps/web/src/share/{api.ts,actions.ts,actions.test.ts}`

## Summary

Hardened bare-`/` 1-Click Screenshot & Share and 1-Click Share Live Location (`apps/web/src/share/**`):

1. **Concurrent Double-Click Activation Serialization (`api.ts`):**
   - Serialized overlapping `shareLiveLocation` clicks via an in-flight `activating` promise so double-clicking "Share live location" cannot spawn duplicate `/w/` shared-world & live-presence WebSocket sessions or DOM pills.
   - Guarded against attaching live sync after `dispose()` has run.
2. **Safe `http(s)` Origin Validation & Non-Finite View Guards (`actions.ts`):**
   - Hardened `resolveOrigin` via `parseSafeHttpOrigin` requiring valid `http:`/`https:` URLs (falling back cleanly to `https://arcward.app` instead of throwing `TypeError: Invalid URL` on malformed or `javascript:` origins).
   - Validated `readCurrentView()` payloads with `isFiniteLiveView` before invoking `addressFromView`, and trimmed/filtered `address.flags` in `buildLiveLocationLink`.
3. **Partial-Activation Cleanup & Resilient Share Fallbacks (`actions.ts`):**
   - Wrapped `defaultActivateLiveSync` in `try/catch` calling `runCleanups()` so a throwing `attachLivePresence` cannot leak an already-started `attachSharedWorldSync` controller.
   - Wrapped `navigator.canShare(...)`, `downloadBlob(...)`, and `canvas.toBlob(...)` in `try/catch` so browser `TypeError`/`SecurityError` exceptions fall through cleanly to download + clipboard URL copy.
4. **Tests (`actions.test.ts`):**
   - Added targeted regression tests for malformed/non-`http(s)` origins, flag sanitization, non-finite live views, throwing `canShare`/`downloadBlob`, and disposed-binding calls.

## Verification

- `pnpm exec biome check apps/web/src/share/`: PASS (0 issues)
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (0 errors)
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/share/actions.test.ts src/skeleton/bundle-diet.test.ts`): PASS
- `./node_modules/.bin/vite build apps/web`: PASS
