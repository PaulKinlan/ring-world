# 2026-12-10 — Bundled Sky Patrol & Tool Dock Hardening (`apps/web/src/{sky-patrol,tool-dock}/**`)

- **Agent:** `[antigravity gemini-4-neon]` (`testkit-fix`)
- **Branch:** `antigravity/feat-sky-patrol-tool-dock-hardening`
- **Scope:** `apps/web/src/sky-patrol/{boot.ts,overlay.ts,boot.test.ts}`, `apps/web/src/tool-dock/{boot.ts,boot.test.ts}` + this log.

## Real Bugs Fixed & Hardening
### 1. `apps/web/src/sky-patrol/**`
- **Eliminated 60 Hz idle rAF CPU burn (`boot.ts`):** paused `requestAnimationFrame` when `document.hidden === true` OR when the overlay is toggled off (`Shift+Y`), resuming cleanly on `visibilitychange` or toggle-on.
- **Hotkey & runtime isolation (`boot.ts`):** added IME `keyCode === 229`, full `e.composedPath()` walk in `try/catch`, `body.aw-clean` + `.aw-clean` checks, and `try/catch` isolation on `win.location?.search`, `readCurrentView`, `readLiveView`, `obs.event`, `app.sim.on`, `app.onRingChange`, and `requestAnimationFrame`.
- **5-selector Clean View, forced-colors ordering & mobile touch targets (`overlay.ts`):** added `body.aw-clean`/`.aw-clean`/`.aw-ui.aw-clean` CSS selectors and `syncVisibility()` parity, moved `@media (max-width: 680px)` with `min-width/min-height: 36px` touch targets before `@media (forced-colors: active)`, and added `forced-color-adjust: auto` inside `@media (forced-colors: active)` (zero `!important`).

### 2. `apps/web/src/tool-dock/**`
- **Prototype-safe `onAction` & `lazyLaunchers` (`boot.ts`):** enforced `!Array.isArray` + `Object.hasOwn` on `CustomEvent.detail` and `Object.hasOwn(lazyLaunchers, entry.id)` so catalog IDs matching `Object.prototype` keys never invoke inherited methods.
- **Control-char & pathname-hardened `buildFlagEnableUrl` (`boot.ts`):** rejected C0/DEL/C1 control characters, capped flag length (`<= 64`), and neutralized protocol-relative `//` or `/\` paths.
- **Full runtime isolation (`boot.ts`):** guarded nullish/array `opts`/`app.flags`/`opts.catalog` and isolated `isLazyLoaded`, `dispatchEvent`, `addEventListener`, `querySelector`, `btn.click`, `obs.event`/`obs.error`, `navigate`, and `window.location.assign` in `try/catch`.

## Verification
- `pnpm exec biome check apps/web/src/sky-patrol/ apps/web/src/tool-dock/`: **10 files, 0 issues**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `./node_modules/.bin/vitest run --root apps/web --project node src/sky-patrol/ src/tool-dock/ src/skeleton/bundle-diet.test.ts`: **5/5 files, 19/19 PASS (`896 ms`)**
- `./node_modules/.bin/vite build apps/web`: **PASS (`2,185` modules)**
