# Session log — Issue #1644: Web atlas-store defensive guards

- **Tool / model:** `[antigravity hydrogen-l-tf-high]`
- **Date:** 2026-12-09
- **Branch:** `antigravity/fix-web-atlas-store-guards` (atop `origin/main`)
- **Refs:** #1644

## Summary

Extracted the `apps/web/src/atlas-store/` defensive guards from `origin/antigravity/fix-web-system-space-atlas-guards` (`00e8272a`) onto a clean `origin/main` branch (omitting `system-space/`, which `#2175` already merged).

## Changes

- `apps/web/src/atlas-store/boot.ts`: guarded `sim.on('atlas', ...)` so malformed or missing `msg` / `msg.snapshot` messages are ignored without throwing.
- `apps/web/src/atlas-store/store.ts`:
  - Wrapped `eventTarget?.addEventListener('pagehide', onPageHide)` in `try/catch` to isolate restricted `EventTarget` registrations.
  - Rejected array snapshots (`Array.isArray(snapshot)`) and oversized `ringKey` strings (`> 256` chars) in `save()`.
  - Guarded the debounce timeout callback (`if (!disposed) void flush()`).
- `apps/web/src/atlas-store/store.test.ts`: added regression coverage for array/oversized snapshots, throwing `eventTarget.addEventListener`, and null/empty `atlas` channel payloads (`0` raw `performance.now()`).

## Verification

- `pnpm exec biome check apps/web/src/atlas-store/ docs/log/2026-12-09-fix-web-atlas-store-guards.md`: PASS
- `pnpm --filter @arcward/web exec tsc --noEmit`: PASS
- `pnpm --filter @arcward/web exec vitest run --project node`: PASS (`127/127` files, `625/625` tests; `src/atlas-store/store.test.ts` `5/5`, `src/flags/app-atlas-store.test.ts` `4/4`)
- `node tools/check/src/cli.ts`: PASS
- `pnpm --filter @arcward/web run build`: PASS (`835ms`)
