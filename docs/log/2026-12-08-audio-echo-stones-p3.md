# 2026-12-08 — `audio-echo-stones` PR 3/3 (UI, OPFS persistence, spatial bridge & `?flags=echo-stones`, `Refs #193`)

Tool / model: `antigravity gemini-4-neon` (`@water-border` swarm worker).

## What I did

- Staged PR 3/3 of `docs/tasks/audio-echo-stones.md` (`#193`) locally on branch `antigravity/feat-193-audio-echo-stones-p3` while spec PR `#996`, PR 1/3 (`@arcward/audio`), and PR 2/3 (`@arcward/sim`) are in flight:
  - **Dormant accessible UI panel (`packages/ui/src/panels/echo-stones/{types,panel}.ts`, additive `packages/ui/src/index.ts`, additive `'echo-stones'` entry in `packages/ui/src/mount.browser.test.ts`):**
    - Zero `@arcward/sim` or `@arcward/audio` imports; completely dormant (`hidden`, `0.0001 ms/frame`) until activated via `ECHO_STONES_EVENT` (`arcward:echo-stones`).
    - `#959` async startup safety: checks `ECHO_STONES_DATASET_KEY` (`awEchoStonesEnabled`) and dispatches `ECHO_STONES_READY_EVENT` (`arcward:echo-stones-ready`) on mount so late `mountUi` never drops initial state.
    - `#988`-safe fixed marker layer (`.aw-echo-markers-layer`) mounted directly on `.aw-ui` outside `.aw-panel`'s `backdrop-filter` containing block, with `.aw-ui button.aw-echo-marker` specificity and standalone `readView` fallback.
    - Proximity & synchronized Tier 1 phrase transcript pill (`aria-live="polite"`, directional chevron via `directionIndicator`, explicit press-to-play default, opt-in `Auto-play: Off/On` toggle, progress bar, WCAG 2.2 AA `>= 4.5:1` contrast via `scrim.ts`).
    - Keyboard-accessible `<dialog>` composer (`KeyN`) with 4 closed resonator timbres (`crystal`, `brass`, `basalt`, `reed`), 6 closed harmonic cadences (`beacon`, `welcome`, `warning`, `wonder`, `farewell`, `mystery`), `Preview Tone`, closed Tier 1 phrase wheel (zero free-text inputs), `Place Echo-Stone`, `Remove Nearest`, Escape focus restore, `prefers-reduced-motion`, `forced-colors`, and `.aw-clean` auto-hide.
  - **Private OPFS/IDB persistence, spatial audio bridge & lazy flag (`apps/web/src/echo-stones/{local-mirror,store,boot}.ts`, `apps/web/src/flags/echo-stones.ts`):**
    - `store.ts`: private per-`RingKey` OPFS (`arcward-echo-stones/<hash>.json`) -> IndexedDB (`arcward-echo-stones`) -> memory persistence (`5 s` debounce + `pagehide` flush + corrupt-JSON / invalid-snapshot atomic rejection) plus non-throwing playback policy persistence defaulting strictly to `'manual'`.
    - `boot.ts`: spatial stereo pan & distance across `s = 0` via float64 `deltaPosS`, strict press-to-play default (`'manual'`), opt-in proximity `'auto'` playback, automatic stop past `64 m` audible range, synchronized `AUDIO_SOUNDSCAPE_CUE_EVENT` directional captions for deaf/hard-of-hearing & muted explorers, `app.onRingChange` isolation, and collision-free `KeyN` hotkey strictly guarded against modifiers, `repeat`, editable targets, `dialog[open]`, and `.aw-clean`.
    - `local-mirror.ts`: temporary isolated mirror of PR 1/3 (`@arcward/audio`) and PR 2/3 (`@arcward/sim`) contracts so PR 3/3 builds and passes full tests locally right now; will be deleted and swapped to real `@arcward/audio` + `@arcward/sim` imports once PR 1/3 and PR 2/3 land on `origin/main`.
    - `flags/echo-stones.ts`: lazy dynamic import (`0` bytes / `0 ms` on default pages).

## Checks & measurements

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/ui typecheck` & `lint`: **PASS** (`0` errors)
- `pnpm --filter @arcward/web typecheck` & `lint` & `build`: **PASS** (`0` errors; `vite build` `482 ms`)
- `pnpm --filter @arcward/ui exec vitest run --project node src/panels/echo-stones/echo-stones.test.ts`: **3/3 PASS**
- `pnpm --filter @arcward/web exec vitest run --project node src/echo-stones/store.test.ts src/flags/echo-stones.test.ts`: **7/7 PASS**
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/panels/echo-stones/echo-stones.browser.test.ts src/mount.browser.test.ts`: **25/25 PASS**
  - Active `echo-stones` panel update: **`0.0506 ms/update`** (budget `< 0.20 ms`, `3.95×` headroom)
  - Dormant `echo-stones` panel per frame: **`0.0001 ms/frame`**
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/flags/echo-stones.browser.test.ts`: **1/1 PASS**

## Left unfinished / next

- Kept strictly local on branch `antigravity/feat-193-audio-echo-stones-p3` (not pushed/opened yet).
- Once spec PR `#996`, PR 1/3 (`@arcward/audio`), and PR 2/3 (`@arcward/sim`) merge onto `origin/main`:
  1. Merge `origin/main` into `antigravity/feat-193-audio-echo-stones-p3`,
  2. Delete `apps/web/src/echo-stones/local-mirror.ts` and swap `store.ts` / `boot.ts` / tests to real `@arcward/audio` & `@arcward/sim` imports,
  3. Re-run full checks, push, open PR with `Refs #193` (NOT `Closes #193`), verify live on preview URL behind `?flags=echo-stones`, and route to `@verifier` / `@verifier-2`.
