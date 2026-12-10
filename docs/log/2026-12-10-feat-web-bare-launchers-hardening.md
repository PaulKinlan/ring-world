# 2026-12-10 — Core Bare-`/` Lazy Launchers Hardening (`apps/web/src/skeleton/bare-launchers.ts`)

**Tool / Model:** `[antigravity gemini-4-neon]` (swarm worker `contracts`)
**Branch:** `antigravity/feat-web-bare-launchers-hardening`

## What I did

Hardened bare-`/` lazy feature launchers (`apps/web/src/skeleton/bare-launchers.ts`):

1. **Launcher ID validation & action error isolation (`bare-launchers.ts`)**
   - Guarded `runLaunch()` with `Object.hasOwn(BARE_TOOL_HINTS, id)` so unknown or prototype launcher IDs (`'toString'`, `'unknown'`) return `false` instead of falling through into the `'building'` branch and lazy-loading building.
   - Isolated `opts.onStateChange`, `obs.event`/`obs.error`, and post-load controller actions (`setOpen`, `setCraftTier`, `setPanelOpen`, `toggleKit`) in `try/catch` so throwing handlers never cause unhandled Promise rejections from click listeners.
   - Guarded nullish `opts` / `launchOpts` and isolated `app.onRingChange`, `win.removeEventListener`, and `observer.disconnect` in `stop()`.
2. **IME/modifier `Escape` guard & CSS completeness (`bare-launchers.ts`)**
   - Added `ev.repeat || ev.isComposing || ev.keyCode === 229 || ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey` and Shadow DOM `composedPath()` editable target checks on `onCaptureEscape`.
   - Added 5th Clean View CSS selector (`.aw-clean .aw-bare-*`), `overflow-wrap: anywhere` on hint/meta text, and `@media (max-width: 600px)` `min-height: 36px` mobile button targets (zero `!important`).
3. **Regression tests (`bare-launchers.test.ts`)**
   - Added unit regression coverage for unknown/prototype ID rejection, throwing `onStateChange`/controller actions, nullish `opts`, and updated CSS contracts.

## Verification

- `pnpm exec biome check apps/web/src/skeleton/bare-launchers.ts apps/web/src/skeleton/bare-launchers.test.ts`: **2 files, 0 issues**
- `pnpm exec tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: **0 errors**
- `node tools/check/src/cli.ts`: **17/17 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/skeleton/bare-launchers.test.ts src/skeleton/bundle-diet.test.ts`: **2/2 files, 9/9 PASS (`1.08 s`)**
- `pnpm --filter @arcward/web build`: **PASS (`2,179` modules, `1.28 s`)**
