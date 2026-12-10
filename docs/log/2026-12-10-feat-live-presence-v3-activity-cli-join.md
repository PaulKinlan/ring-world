# 2026-12-10 — M4 Live Presence v3 (`?flags=live-presence`)

- **Tool / Model:** `[antigravity gemini-4-neon]` (`contracts` worker)
- **Branch:** `antigravity/feat-live-presence-v3-activity-cli-join`
- **Scope (`owns`):** `apps/web/src/live-presence/{activity.ts,coexplore.ts,boot.ts,live-presence.test.ts,live-presence.browser.test.ts}` + this log file (zero edits to `apps/web/src/flags/live-presence.ts`, `packages/core`, or `pnpm-lock.yaml`; zero new floating HUD pills).

## What Changed

1. **Live M3/M5/M6 Co-Explorer Activity Status (`activity.ts`, `boot.ts`):**
   - Added pure zero-DOM parsers and stateful tracker (`createCoExplorerActivityTracker`) for `arcward:building-enclosure` (*Sheltered*), `arcward:fauna-call` (*Wildlife Call*), `arcward:transit-relay-repaired` (*Transit Relay*), and `arcward:craft-flight-envelope` (*Orbital Ascent*).
   - Wired passive (`{ passive: true }`) `doc -> win` `WeakSet<Event>`-deduplicated listeners into `attachLivePresence`, rendering compact WCAG 2.2 AA chips (`[data-role="activity-strip"]`) strictly inside the existing `.aw-live-presence__drawer` (zero new floating pills).
   - Cleanly resets on `onRingChange` and detaches all listeners on `stop()`.
2. **1-Click "Copy AI Agent CLI Join" Button (`coexplore.ts`, `boot.ts`):**
   - Added strict ring-key validation (`isStrictCliRingKey`, `resolveStrictCliRingKey`) rejecting `..`, `:`, slashes, and shell metacharacters without silently falling back on malformed `/w/` or `/r/` pathnames.
   - Added `buildAgentCliJoinCommand` emitting a copy-ready habitat-aware `tools/mcp-explorer` CLI join command (`--ring`, `--generator`, `--ends caps --bands <n> --avoid-windows`) and wired `button[data-role="copy-cli-join"]` inside the existing roster drawer.
3. **Layout & Accessibility Parity (`boot.ts`):**
   - Preserved `#4530` `.aw-p-perf-hud` zero-overlap and `#4534` capture-phase `Escape` modal guard.
   - Added `body.aw-clean` Clean View hide + hotkey guard, zero `!important`, and matched `:hover:not(:disabled)` + `:disabled` (`ButtonFace`/`GrayText`, `opacity: 1`) + `[aria-pressed="true"]:hover:not(:disabled)` + `:focus-visible` (`2px solid Highlight`) inside `@media (forced-colors: active)`.

## Verification

- `node tools/check/src/cli.ts`: 17/17 PASS
- `biome check apps/web/src/live-presence/`: 0 issues
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `@arcward/web` Node Vitest (`live-presence.test.ts`, `bundle-diet.test.ts`): PASS
- `@arcward/web` real Chromium `1440×900` (`live-presence.browser.test.ts`): PASS (`0 px` overlap, WCAG 2.2 AA `>= 4.5:1`)
- `@arcward/web` `vite build`: PASS
