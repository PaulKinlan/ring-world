# 2026-12-08 — Fix `#1024`: `mount.ts` modal `<dialog>` Escape guard & composable `perf-hud` `max-height`

Tool / model: `antigravity gemini-4-neon` (`@water-border` swarm worker).

## What I did

Ran a **Full 21/22-Flag Combined Live Chrome Apple Metal 3 Stress Audit** on `origin/main@82a701f` (`render-hifi,atmo-hifi,taa,render-shadows,render-ambient,render-reflections,render-clouds,render-post,render-water,render-waterfalls,sky-delighters,ui-adaptive-scrim,craft,audio-soundscape,sky-living-artefact-signals,signal-cairns,sky-arch-beacons,postcard,digging,instant-class-switch,crash-replay` ± `ui-atlas-and-waypoints`) at `1280×720` and `1920×1080`:

- **Verified healthy across all 22 flags on Apple Metal 3:** `60.0 fps` locked (`rAF p50 = 16.66 ms`, `p95 = 16.67 ms`), `0` page errors, `0` WebGPU errors, `0` console warnings, `0` overlaps with `perf-hud` closed at both `1280×720` and `1920×1080`, `KeyU` presence toggle clean, `KeyH` clean-view hides all panels + layers and blocks `KeyB`/`KeyP`/`KeyU`/`KeyG`, `Digit2` instant-class-switch (`Great -> Orbital`) keeps all flag panels alive cleanly.
- **Caught and fixed 2 real cross-feature UI bugs (`Closes #1024`):**
  1. **`packages/ui/src/mount.ts` (`onOverlayKey`):** Guarded the `Escape` blur + `e.preventDefault()` handler with `!active.closest('dialog[open]') && doc.querySelector('dialog[open]') === null`. Previously, pressing `Escape` while focus was inside any modal `<dialog>` mounted in `.aw-ui` (`.aw-cairn-dialog`, `.aw-artifacts-dialog`, etc.) called `e.preventDefault()`, cancelling Chromium's native modal `<dialog>` close handler (`bOpen: true, bAfterEsc: true`). Now `Escape` closes the `<dialog>` natively (`bOpen: true, bAfterEsc: false`) while `e.stopPropagation()` still prevents leakage to `window`/game input.
  2. **`packages/ui/src/style.ts` (`.aw-panel.aw-p-perf-hud`):** Replaced the 4 non-composable `:has()` `max-height` overrides with additive CSS custom properties on `.aw-ui` (`--aw-rh-craft`, `--aw-rh-atlas`, `--aw-rh-privacy`, `--aw-rh-presence`) subtracted cleanly from `perf-hud`'s `max-height`. Eliminated all right-column overlaps (`perf-hud × craft` `28,731 px²`, `perf-hud × atlas` `3,503 px²`, `presence × atlas` `1,743 px²`, `presence × telemetry-notice` `2,176 px²` -> **`0` overlaps** at both `1280×720` and `1920×1080`!).
  3. **`packages/ui/src/mount.browser.test.ts`:** Added Chromium regression tests for real `Escape` closing modal `<dialog>` inside `.aw-ui` (without leaking to `window`) and composable `--aw-rh-*` `perf-hud` `max-height` calculation.

## Checks run

- `node tools/check/src/cli.ts`: **PASS** (`layers, imports, determinism, task files, wgsl`)
- `pnpm --filter @arcward/ui typecheck` & `lint`: **PASS** (`99` files, `0` issues)
- `pnpm --filter @arcward/ui exec vitest run --project node`: **19/19** files, **83/83** tests **PASS**
- `pnpm --filter @arcward/ui exec vitest run --project chromium-isolated src/mount.browser.test.ts`: **22/22** tests **PASS** (`ui: 0.0104 ms/frame`, `cold mount: 1.235 ms`)
- Live 22-flag Apple Metal 3 Chrome re-audit (`1280×720`): **PASS** (`perf-hud OPEN`: `0` overlaps, `0` clipped; `perf-hud CLOSED`: `0` overlaps; `KeyB dialog`: `{ bOpen: true, bAfterEsc: false }`; `0` page errors)

## Left unfinished

- None.
