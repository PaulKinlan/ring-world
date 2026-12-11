# 2026-12-10 — Document Picture-in-Picture Telemetry Mini-HUD (`Refs #4800` Slice 2)

- **Tool / Agent:** Antigravity (`render-taa`)
- **Branch:** `antigravity/feat-4800-document-pip` (base: `origin/main` `e4c4b292c`)
- **Design reference:** `docs/design/38-chrome-capabilities.md` §5 (Immersion, Input & Media — Document Picture-in-Picture)

## What was built

Added a 100% lazy, strictly progressive Document Picture-in-Picture Telemetry / Compass / Ring Coordinates mini-HUD inside `apps/web/src/pip-hud/` (`0 B` added to bare `/` cold boot, `0` edits outside `apps/web/src/pip-hud/` + `docs/log/`):

1. **`apps/web/src/pip-hud/types.ts`** — W3C Document Picture-in-Picture window & API surface types (`DocumentPictureInPictureLike`, `PipWindowLike`, `PipOpenerWindowLike`), telemetry snapshot (`PipHudTelemetrySnapshot`), lifecycle options/states (`PipHudState`, `PipHudRestoreReason`), controller handle (`PipHudHandle`), and progressive trigger types (`PipHudTriggerOptions`, `PipHudTriggerHandle`).
2. **`apps/web/src/pip-hud/telemetry.ts`** — Strict `'documentPictureInPicture' in window` feature detection (`isDocumentPipSupported`, `resolveDocumentPipApi`), hard-SF habitat labels (`habitatLabelForSpec`, zero external IP terms), heading/cardinal/ring-bearing conversion (`headingFromYawRad`), local solar clock (`formatLocalSolarClock`), distance/speed/rim formatters (`formatAltitude`, `formatSpeed`, `formatRimOffset`), and finite seam-wrapped speed/coordinate sampling (`samplePipTelemetry` using `@arcward/core` `deltaPosS` and `TILE_BASE_M`, resetting stale `>= 10 s` deltas).
3. **`apps/web/src/pip-hud/render.ts`** — Standalone dark-theme WCAG 2.2 AA PiP stylesheet (`PIP_HUD_CSS`, `tabular-nums`, `100dvw`/`100dvh`, `prefers-reduced-motion`, `forced-colors`, `0` `!important`, `0` `aw-ui` rules), scoped trigger button stylesheet (`PIP_TRIGGER_CSS`), idempotent `<style>` injectors (`injectPipStyles`, `injectPipTriggerStyles`), and zero-`innerHTML` DOM renderer (`createPipHudView`) that updates only changed text nodes in place.
4. **`apps/web/src/pip-hud/boot.ts`** —
   - `createPipHudController(app, opts)`:
     - Invokes `documentPictureInPicture.requestWindow({ width, height, disallowReturnToOpener, preferInitialWindowPlacement })` **synchronously before any `await`** so Chrome's transient user activation is preserved, with clamped dimensions (`[260, 640]` × `[200, 520]`, default `340 × 260`).
     - Deduplicates concurrent `open()` calls, focuses an already-open PiP window, and generation-guards against `close()`/`dispose()` racing a pending `requestWindow()` Promise (closing any late-resolving PiP window immediately).
     - Drives live updates ONLY while open via `app.sim?.on('view', ...)`, `app.onRingChange?.(...)`, and `subscribeSharedRaf(..., { win: pipWin, doc: pipWin.document, intervalMs })` (continuing smoothly while the opener tab is backgrounded, with `setInterval` fallback if `pipWin.requestAnimationFrame` is absent).
     - Cleanly and idempotently restores on `pipWin` `pagehide`, in-PiP "Return" button click (focuses opener tab), opener `pagehide`, `close()`, or `dispose()` — detaching all listeners/subscriptions/timers before calling `pipWin.close()` so `onRestore(reason)` fires exactly once per session and moving `view.root` into `opts.restoreHost` (with the Return button hidden) when provided.
   - `createPipHudTrigger(app, opts)`: strictly progressive button helper returning `null` (0 DOM, 0 `<style>`, 0 listeners) when Document PiP is unsupported; syncs `aria-pressed`, `disabled`, and label across open/close/OS-close transitions.
5. **`apps/web/src/pip-hud/index.ts`** — Barrel exporting all public helpers, CSS constants, dimension bounds, and types.
6. **`apps/web/src/pip-hud/pip-hud.test.ts`** — 11-test unit suite covering feature detection, telemetry formatting, seam-wrapped speed + stale reset, unsupported Safari/Firefox fallback, synchronous `requestWindow()` user-activation contract, option clamping & dedup, live `sim`/`onRingChange`/`pipWin` rAF + `setInterval` fallback updates, all 4 restore paths (`user-close`, `programmatic`, `opener-hide`, `dispose`) with `restoreHost` adoption & re-open dedup, pending-open cancel races, rejected/throwing `requestWindow()` recovery, `createPipHudTrigger`, CSS hygiene, and cold-boot 0-static-import guard.

## Verification & Measurements

- **Cold-boot impact (`#4765`):** `pnpm --filter @arcward/web build` confirmed **`0 B` added to bare `/` HTML JS** (`hasPipChunk: false`, `0` pip chunks emitted in bare dist, cold-boot static-import guard verified across `main.ts`, `app.ts`, `skeleton/wire.ts`, `skeleton/flags.ts`).
- **Targeted unit suite (`--repeats 5`):** `pnpm --filter @arcward/web exec vitest run --project node --repeats 5 src/pip-hud/pip-hud.test.ts` — **`11/11` × 5 PASS (`42 ms`)**.
- **Off-GPU workspace check:** `pnpm check --browser=none --no-shared-browser` — **`pnpm check passed on d238dcb4f in 23 s`** (`0` cached: `19/19` repo checks incl. `no-innerhtml`, `ui-hygiene`, `hud-z-ladder`, `ip-hygiene`, `test-hygiene`, `pr-quality-guards` in `2.5 s`; `@arcward/web` `lint` `1,001` files, `typecheck`, `build`, `test:node` **`279/279` files / `1,578/1,578` tests**). Full `[chromium-slot]` `pnpm check` queued next before marking ready to merge.
