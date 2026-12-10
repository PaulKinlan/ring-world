# 2026-12-09 — Resilient Asset Pre-Warm & Tab-Resume Cache (`?flags=offline-cache`)

**Agent:** `[antigravity gemini-4-neon]` (`m2-audio`)
**Branch:** `antigravity/feat-web-offline-cache`

## What was built

Added a strictly opt-in, cold-boot-diet-safe resilient asset pre-warm & tab-discard recovery feature behind `?flags=offline-cache` (6 new files strictly inside `apps/web/src/offline-cache/**` + `apps/web/src/flags/offline-cache.ts`; zero edits to `packages/core`, `flag-hub`, `packages/audio`, `perf-profiler`, `app.ts`, or `pnpm-lock.yaml`):

1. **`apps/web/src/offline-cache/cache.ts` — Bounded Cache Storage Manager (`arcward-assets-v1`):**
   - Strict same-origin static-asset allowlist (`/assets/`, `/models/`, `/surfaces/` with static extensions `.js`, `.mjs`, `.css`, `.wasm`, `.glb`, `.bin`, `.json`, `.woff2`, `.png`, `.webp`) that explicitly blocks `/admin`, `/_/`, `/api/`, `/mcp`, `/obs`, cross-origin URLs, non-http(s) schemes, and query-string routes.
   - Enforces a strict `32 MiB` (`OFFLINE_CACHE_BUDGET_BYTES`) LRU byte-budget eviction policy persisted across reloads in `arcward.offline-cache.meta.v1` and reconciled via `sync()`.
   - Recovers cleanly from `QuotaExceededError` (shedding half the cache and retrying once) and degrades cleanly to network bypass when `CacheStorage` is unavailable (incognito / restricted sandboxes) without throwing.
   - Emits `@arcward/obs` hit/miss/evict/disallowed/quota/unavailable/prewarm/cleared telemetry.
2. **`apps/web/src/offline-cache/session.ts` — Tab-Discard & Crash State Saver (`arcward.resume.v1`):**
   - Debounced (`1,500 ms`) + immediate `visibilitychange` (`hidden`) and `pagehide` persistence of ring name, class, O'Neill/generator preset, `ends`, sanitized same-origin path, `(ts0, s, u, h)`, `(yaw, pitch)`, and `walk | fly` mode across both `sessionStorage` and `localStorage`.
   - Reads the freshest valid snapshot across both stores, sanitizes resume paths against open-redirect / `javascript:` / `/admin`, and avoids redundant prompts when displacement is `< 5 m`.
3. **`apps/web/src/offline-cache/boot.ts` & `apps/web/src/flags/offline-cache.ts`:**
   - Thin lazy flag shell (zero static heavy-package value imports; verified by `bundle-diet.test.ts`).
   - Compact WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant status pill (`left: 12px; bottom: 112px`), collapsible drawer (`Pre-warm Assets`, `Clear Cache`, `Resume Last Spot`, `Forget Spot`), and dismissible boot quick-resume toast.
   - Verified collision-free hotkey **`Alt+Shift+Q`** (`KeyQ` with `altKey && shiftKey && !ctrlKey && !metaKey`, checked against all merged and in-flight flags in `apps/web/src/` and `packages/ui/src/` — `Alt+Shift+K` belongs to `contextual-hud`, `Alt+Shift+R` to `crash-replay`, `Alt+Shift+Z` to `ring-atlas`, `Alt+Shift+N` to `mcp-connect`, `Alt+Shift+G` to `agent-explorer`, while `digging` uses `KeyQ`/`Shift+Q` with `!altKey`), paired capture-phase `Escape` close, Clean View `.aw-clean` auto-hide, ref-counted `<style>`, `window.__arcwardOfflineCache` handle, and idempotent `stop()`.
   - Resuming a spot on the same ring/preset sends an instant `app.sim.send({ v: 1, type: 'teleport', ... })` (+ `setMode` if needed) without reloading; resuming a spot on a different ring/preset navigates safely via `sanitizeResumePath`.

## Verification

- `node tools/check/src/cli.ts`: PASS (`14/14` incl. `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`)
- `biome check apps/web/src/offline-cache apps/web/src/flags/offline-cache.ts`: PASS (`6` files, `0` issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsc -p apps/web/tsconfig.node.json --noEmit`: PASS (`0` errors)
- Node Vitest (`offline-cache.test.ts`, `bundle-diet.test.ts`, `flags.test.ts`, `catalog.test.ts`): PASS (`4/4` files, `18/18` tests)
- Chromium Vitest (`--project chromium-isolated src/offline-cache/offline-cache.browser.test.ts`): PASS
- `vite build apps/web`: PASS (`1,385` modules, zero `offline-cache` warnings)
