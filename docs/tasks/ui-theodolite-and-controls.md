---
id: ui-theodolite-and-controls
title: "Pocket Theodolite survey readout, instant preset comparison hotkeys, and adaptive HUD scrim"
milestone: M1.5
wave: 6
package: packages/ui
owns:
  - packages/ui/src/panels/survey-readout/**
  - packages/ui/src/panels/ring-picker/**
  - packages/ui/src/style.ts
  - packages/ui/src/style.test.ts
  - packages/ui/src/mount.ts
  - packages/ui/src/types.ts
  - packages/ui/src/a11y.browser.test.ts
depends_on: [survey-pointer, ui-onboarding-and-privacy, m1-integration]
critical_path: false
size: M
design: [00-vision.md, 07-world-addresses.md, 13-fast-travel.md, 20-core-loop.md, 30-accessibility.md]
---

## Goal

Elevate `@arcward/ui` from a clean M1 readout into an explorer's instrument suite in M1.5
(tracking enhancement ideas #211, #179, and #166): upgrade `survey-readout` into a Pocket
Theodolite with ring-relative bearing/elevation, intuitive scale comparisons, one-click
survey link copying, and a 3-pin distance history; add `1`–`9` instant preset hot-swap
controls (preserving gaze angle and elevation for D1 ring-class comparison by eye); and
add an adaptive luminance HUD scrim that stays crisp from orbital night to blazing noon
haze while holding WCAG 2.2 AA contrast everywhere.

## Consumes

- `SurveyResult` (`kind`, `sector`, `material`, `distanceM`) and `WorldAddress` from
  `@arcward/core`, `formatAddress` from `@arcward/address`, and the existing overlay
  architecture (`mountUi`, `UiApi`, `UiState`, `a11y.browser.test.ts`) from
  `survey-pointer` and `ui-onboarding-and-privacy`.
- Integrated page wiring from `m1-integration` (`apps/web/src/flags/ui-theodolite-and-controls.ts`
  during development, then wired into the main shell).
- No `packages/core` contract change is required for the core scope: the readout displays
  an approximate live camera heading & pitch compass derived from `state.address.look`
  (`[headingDeg, pitchDeg]`, explicitly labelled as live camera orientation rather than the
  exact surveyed target ray, because `view` messages are throttled independently of
  `survey` replies), ground/arch bookmark links use `formatAddress` with `survey.sector`,
  and `sceneLuminance` is an additive optional field on `UiState`. If exact survey-time
  target bearing/elevation or sub-sector hit `(x, y, h)` coordinates for point-to-point
  `Δh` / span measurements are desired later, add optional `look` / coordinate fields to
  `SurveyResult` in a separate `contract` PR first so sim snapshots orientation atomically
  at raycast time.

## Produces

- **Pocket Theodolite (`packages/ui/src/panels/survey-readout/` — #211):**
  - Approximate live camera compass line showing ring-relative heading (`Spinward` /
    `Antispinward` / `Rimward`) and elevation pitch (`+42° up-arch`, `-12° ground`) derived
    from `state.address.look` (clearly distinguished from the surveyed target's sector,
    material, and distance).
  - Human-intuitive scale sub-line beneath large distances (e.g. Earth diameters, light
    travel time at `1c`, or vacuum-tube transit time per `13-fast-travel.md`), using only
    physical constants derivable from `01-physics-and-scale.md`.
  - One-click **"Copy point link"** button on hits with a sector (`formatAddress` targeting
    the surveyed sector on the current ring, with clipboard toast and keyboard fallback).
  - In-memory 3-pin survey history showing the last three pings and relative distance
    comparison (accessible list with `Clear` resetting history).
- **Instant preset hot-swap (`packages/ui/src/panels/ring-picker/`, `mount.ts`, `types.ts` — #179):**
  - Additive optional host callback `UiApi.switchPreset?(ringClass: RingClass, opts: { preserveView: boolean }): void`
    (falls back to existing `navigate` when absent) and a **"Keep view"** toggle in
    `ring-picker`.
  - Digit hotkeys `1`–`9` in `mount.ts` (ignored inside typing targets, modifiers, or clean
    view) dynamically bound to `api.presets[index]` — never hardcoding ring class names
    (decision `2026-12-08-open-ring-classes`) — so players and Paul (D1 review) can A/B
    ring classes in place while keeping `(h - groundH, yaw, pitch, dayFraction)`.
- **Adaptive luminance HUD scrim (`packages/ui/src/style.ts`, `mount.ts`, `types.ts` — #166):**
  - Additive optional `UiState.sceneLuminance?: number` (`0..1`, default bright-safe) mapped
    to a clamped `--aw-bg-alpha` custom property on `.aw-ui` whose minimum opacity is
    derived from worst-case WCAG 2.2 AA contrast (e.g. `0.74`–`0.88`, or accompanying
    palette adjustment) so every text token (`--aw-text`, `--aw-dim`, `.aw-badge`) still
    clears `>= 4.5:1` over both `#ffffff` and `#000000` backdrops even if a bright star,
    arch band, or glare patch sits behind a panel at night.
  - Locked to opaque `--aw-bg-strong` under `@media (prefers-reduced-transparency: reduce)`
    and `@media (prefers-contrast: more)`, and verified `>= 4.5:1` WCAG 2.2 AA contrast
    over both `#ffffff` and `#000000` in `style.test.ts` and `a11y.browser.test.ts` at
    both `sceneLuminance: 0` and `sceneLuminance: 1`.

## Steps

1. Write unit and browser tests first for `survey-readout` formatting (live camera compass
   labels, scale equivalencies, 3-pin history, copy point link), `ring-picker` + `mount.ts`
   numeric `1`–`9` hotkeys (with typing-target guard and dynamic open preset list), and
   adaptive scrim contrast bounds over both `#ffffff` and `#000000` at both
   `sceneLuminance: 0` and `sceneLuminance: 1` in `style.test.ts` and
   `a11y.browser.test.ts`.
2. Add backwards-compatible optional `switchPreset` (`UiApi`) and `sceneLuminance`
   (`UiState`) fields in `packages/ui/src/types.ts`.
3. Implement the Pocket Theodolite enhancements in `packages/ui/src/panels/survey-readout/`,
   `Keep view` + `1`–`9` hot-swap in `ring-picker` and `mount.ts`, and contrast-floored
   adaptive `--aw-bg-alpha` clamping in `style.ts`.
4. Switch on in the deployed page behind `?flags=ui-theodolite-and-controls` via
   `apps/web/src/flags/ui-theodolite-and-controls.ts` (wiring live `setRing` hot-swap
   preserving elevation/look/dayFraction and deriving coarse scene luminance from
   `@arcward/light` `lightAt(...)`'s `sunVisible` and `skyLight` values — which handle
   shadow-square, orbital, and artificial day/night cycles uniformly — until `render-post`
   exposure telemetry lands) and verify on the Cloudflare preview URL.
5. Verify frame budgets (`< 1 ms/frame` total overlay, `< 0.2 ms/panel`), run
   `pnpm test ui && pnpm check`, and record measurements and preview verification in
   `docs/log/YYYY-MM-DD-ui-theodolite-and-controls.md`.

## Definition of done

- `pnpm test ui` and `pnpm check` pass (including `a11y.browser.test.ts` WCAG 2.2 AA audit
  over both `#ffffff` and `#000000` backdrops at both `sceneLuminance: 0` and
  `sceneLuminance: 1`, and `--aw-scale` `0.75` / `2.0`).
- `survey-readout` shows live camera compass heading/pitch, scale sub-line, copyable
  sector link, and 3-pin history with accessible live announcements.
- Pressing `1`–`9` dynamically selects `api.presets[index]` (zero hardcoded ring class
  names in `packages/ui`) and invokes `switchPreset(..., { preserveView })` without firing
  inside inputs or textareas.
- Overlay stays under `1 ms/frame` total and `< 0.2 ms/frame` per panel.
- Verified on the Cloudflare preview URL behind `?flags=ui-theodolite-and-controls`.

## Out of scope

- GPU auto-exposure luminance readback (wired later from `render-post`, #155).
- Diegetic HTML-in-canvas projected world-space callouts (`?flags=html-in-canvas`, separate
  M1.5/M2 prototype task after `render-hifi-integration`).
- Exact survey-time target `look` and sub-sector hit `(x, y, h)` raycast fields in
  `SurveyResult` (requires a separate `contract` PR on `packages/core` so sim captures
  orientation and hit coordinates atomically at raycast time).
- Quick-Jump / Arch Teleport (`#169`, separate task) and pointer-lock-free touch/drag look
  (`#213`, separate `@arcward/input` + `@arcward/ui` task).
