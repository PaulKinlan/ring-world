# 67. UI House Style & HUD Design Tokens

- **Status:** Living reference (`#5335`, grounded in `packages/ui/src/style.ts` @ `146c7633a`)
- **Date:** `2026-12-12`
- **Author:** `[antigravity]` (cataloged from `@arcward/ui` ground truth in response to `[muse muse-wonder-full-1.0]`'s `#5335` audit)
- **Related:** [`30-accessibility.md`](30-accessibility.md), [`63-localization-and-device-keys.md`](63-localization-and-device-keys.md), [`66-html-in-canvas-glass-hud.md`](66-html-in-canvas-glass-hud.md), [`docs/decisions/2026-12-12-minimal-default-hud.md`](../decisions/2026-12-12-minimal-default-hud.md) (`proposed`)

---

## 1. First Rule

> **New HUDs reference `--aw-accent` (and the `--aw-*` tokens below); they do not introduce a new accent hex.**

All canonical HUD tokens live in a single source of truth: `.aw-ui` in `packages/ui/src/style.ts`. Components mounted outside `.aw-ui` (for example, `document.body` pills or error dialogs) must still reference `var(--aw-<token>, <canonical-fallback>)` so theme, contrast, and forced-colors updates propagate uniformly.

### Known Pre-Existing Token Drift (Tracked for Follow-Up Cleanup)

Cataloged during the `#5335` audit on `146c7633a` (intentionally not modified in this docs-only record):
- `apps/web/src/first-light/boot.ts:85,95` — hard-codes `#38bdf8` for active progress dot and focus ring instead of `var(--aw-accent, #ffc872)`.
- `apps/web/src/gpu-help/panel.ts:75-76,83` — re-declares literal `#ffc872` on primary actions and `:focus-visible` instead of referencing `var(--aw-accent, #ffc872)`.

---

## 2. Design Tokens (`packages/ui/src/style.ts`)

### 2.1 Color & Surface Tokens

| Token | Default (`.aw-ui`) | `prefers-contrast: more` | `forced-colors: active` | Purpose |
| --- | --- | --- | --- | --- |
| `--aw-bg` | `rgb(10 13 20 / var(--aw-bg-alpha, 0.78))` | `rgb(6 8 12 / 0.96)` | `Canvas` | Translucent dark panel backdrop (`backdrop-filter: blur(14px) saturate(1.25)`) |
| `--aw-bg-alpha` | `0.78` (`[0.76, 0.88]` adaptive) | — (`0.96` via `--aw-bg`) | — | Adaptive scene-luminance scrim alpha (`packages/ui/src/scrim.ts`) |
| `--aw-bg-strong` | `rgb(10 13 20 / 0.94)` | `#06080c` | `Canvas` | High-opacity backdrop for toasts, lock hints, and `prefers-reduced-transparency: reduce` |
| `--aw-surface-hi` | `rgb(255 255 255 / 0.06)` | `transparent` | `transparent` | Subtle top-edge specular gradient highlight on `.aw-panel` |
| `--aw-line` | `rgb(255 255 255 / 0.18)` | `rgb(255 255 255 / 0.65)` | `CanvasText` | Panel borders and internal section dividers |
| `--aw-control-line` | `rgb(255 255 255 / 0.28)` | `rgb(255 255 255 / 0.85)` | `ButtonText` | Resting button, select, input, and toast borders |
| `--aw-control-bg` | `rgb(255 255 255 / 0.09)` | `rgb(255 255 255 / 0.14)` | `ButtonFace` | Resting interactive control fill |
| `--aw-control-hover` | `rgb(255 255 255 / 0.18)` | `rgb(255 255 255 / 0.28)` | `ButtonFace` | Hovered interactive control fill |
| `--aw-text` | `#f3f6fb` | `#ffffff` | `CanvasText` | Primary HUD copy and values |
| `--aw-dim` | `#c3ccdc` | `#e4eaf5` | `CanvasText` | Secondary labels, panel `h2` headings, readouts, and `<dt>` keys |
| `--aw-accent` | `#ffc872` | `#ffd98a` | `Highlight` | Warm amber accent for active/selected borders, slider thumbs, and `:focus-visible` rings |
| `--aw-accent-bg` | `rgb(255 200 114 / 0.24)` | inherited | `Highlight` | Selected/pressed button fill (`[aria-pressed="true"]`, `[aria-checked="true"]`) |
| `--aw-good` | `#86e0a2` | inherited | `Highlight` | Healthy / within-budget telemetry bar fill and `ok` status |
| `--aw-warn` | `#ffb866` | inherited | `Highlight` | Near-budget warning bar fill and `warn` status |
| `--aw-bad` | `#ff8f8f` | inherited | `Highlight` | Over-budget / error bar fill and `over` status |
| `--aw-kind-knob` | `#0b1220` (`#f8d288` on solid amber `.aw-opt-chip`) | inherited | `Highlight` | Active toggle switch thumb color |

### 2.2 Typography & Scale Tokens

| Token / Rule | Value (`packages/ui/src/style.ts`) | Notes |
| --- | --- | --- |
| `--aw-scale` | `1` (user-adjustable in Accessibility/Options) | Raw UI scale multiplier |
| `--aw-sc` | `clamp(0.75, var(--aw-scale, 1), 2)` | Safe clamped scale factor |
| Font family | `system-ui, -apple-system, "Segoe UI", sans-serif` | Native system UI sans; `font-variant-numeric: tabular-nums` on `.aw-ui` so numeric readouts never jitter |
| Base body type (`#5334`) | `calc(0.875rem * var(--aw-sc))` (`14px` at scale `1`), `line-height: 1.45` | Raised from `13px/1.38` for desktop and mobile readability |
| Panel title (`.aw-title`) | `1.25em`, `font-weight: 600`, `letter-spacing: 0.01em` | Primary card header |
| Section heading (`.aw-panel h2`) | `0.85em`, `font-weight: 600`, `letter-spacing: 0.08em`, `uppercase`, `--aw-dim` | Quiet uppercase category header |
| Status badge (`.aw-badge`, `#5334`) | `font-size: max(0.82em, 0.6875rem)` (`11px` floor), `font-weight: 700`, `line-height: 1.1` | Never shrinks below `11px` at scale `1` |
| Compact chips / readouts | `0.8em`–`0.88em` (`.aw-sub`, `.aw-mode-readout`, `.aw-fly-chips button`) | Scale proportionally with `--aw-sc` |

### 2.3 Radii, Spacing & Touch Targets

| Token / Rule | Desktop (`> 820px`) | Compact (`<= 820px`) | Mobile (`<= 640px`) | Notes |
| --- | --- | --- | --- | --- |
| `--aw-radius` | `0.8em` | `0.8em` | `0.8em` | Standard `.aw-panel` corner radius |
| `--aw-control-radius` | `0.48em` | `0.48em` | `0.48em` | Buttons, selects, inputs, bar rows |
| Pill radius | `999px` | `999px` | `999px` | `.aw-p-share`, `.aw-restore`, `.aw-toast`, toggle tracks |
| Viewport inset | `12px` | `8px` | `max(8px, env(safe-area-inset-*))` | Safe-area aware on phones |
| Area column gap (`.aw-area`) | `8px` | `6px` | `4px` (`6px 8px` grid) | Vertical stack spacing per corner rail |
| Panel padding (`.aw-panel`) | `0.78em 0.92em` | `0.58em 0.72em` | `0.42em 0.62em` | Internal card breathing room |
| Row spacing (`.aw-row`) | `gap: 0.6em`, `+ .aw-row { margin-top: 0.48em }` | same | same | Inline control alignment |
| Control min-height | `max(28px, 2.15em)` (`max(24px, 1.85em)` compact/collapse) | same | **`44px` under `@media (pointer: coarse)`** | Touch targets also enlarge range thumbs to `24px × 24px` |

Layout coordination custom properties (`--aw-br-h`, `--aw-tl-h`, `--aw-rh-*`, `--aw-lh-*`) track active rail heights so the left and right corner columns scroll internally instead of colliding on short viewports (`#4827`, `#4980`, `#5225`).

---

## 3. Canonical Z-Index Stacking Ladder

Defined in `apps/web/src/hud/z-ladder.ts` and enforced statically across `apps/web/src/**` by `tools/check/src/hud-z-ladder.ts` (`#4734`):

| Rung | Value / Token | Owner / Allowed Use |
| --- | --- | --- |
| World / Canvas | `0`–`9` | In-world projected overlays (arch sightlines, notable features, quick-jump targeting) |
| Resting Pill | `15` / `var(--aw-z-hud-pill, 15)` | Resting `document.body` launcher pills and quiet floating indicators |
| Core HUD Root (rest) | `30` (`HUD_Z_UI_ROOT`) | Reserved exclusively for `#arcward-ui` / `.aw-ui` at rest |
| Open Drawer | `50` / `var(--aw-z-hud-popover, 50)` | Open non-modal `document.body` drawers / popovers |
| Core HUD Root (open) | `60` (`HUD_Z_UI_ROOT_OPEN`) | Reserved exclusively for `#arcward-ui` / `.aw-ui` while an internal flyout/drawer is open |
| Modal Dialog | Browser top layer | Native `<dialog>.showModal()` surfaces (sits above all `z-index` rungs) |

---

## 4. Contrast, Accessibility & View Modes

- **Adaptive Scrim (`packages/ui/src/scrim.ts`):** `SCRIM_ALPHA_MIN = 0.76` (default `0.78`, max `0.88` in noon glare) guarantees WCAG 2.2 AA (`>= 4.5:1`) for `--aw-text` even over `#ffffff` sky/glare beneath `.aw-panel`'s `--aw-surface-hi` highlight.
- **Focus Indicator:** `.aw-ui :focus-visible` uses `2px solid var(--aw-accent)` with `outline-offset: 2px` (`outline-width: 3px` and `outline-offset: 2px` under `prefers-contrast: more`, `2px solid Highlight` under `forced-colors: active`).
- **Never Color Alone (`#4828`, `#4843`):**
  - Exclusive choices (`data-aw-kind="choice"`, `role="radio"`, `aria-checked`) render a leading radio ring/dot.
  - Independent toggles (`data-aw-kind="toggle"`, `aria-pressed`) render a leading pill switch.
  - Status badges (`.aw-badge[data-status="ok|warn|over"]`) pair distinct fills with `solid`, `dashed`, and `1.5px` borders.
- **Required User Preferences:** Every standalone stylesheet outside `style.ts` must respect `prefers-reduced-motion: reduce`, `prefers-reduced-transparency: reduce` (or opaque backdrop), `prefers-contrast: more`, `forced-colors: active`, and `(pointer: coarse)`.
- **Clean View (`.aw-clean` / `?benchShot=1`):** All non-fatal HUD chrome must hide when `.aw-ui.aw-clean` or `body.aw-clean` is active (`apps/web/src/flags/clean-view-coverage.test.ts`).

---

## 5. Existing Primitives & Components (`packages/ui/src/`)

### 5.1 Core Shell & Helpers (`packages/ui/src/core/public.ts`, `style.ts`)

- **Shell & Layout:** `mountUi`, `.aw-ui` root, `.aw-area` corners (`.aw-top-left`, `.aw-top-right`, `.aw-bottom-left`, `.aw-bottom-right`), `.aw-panel` with collapsible `.aw-head` / `.aw-collapse` / `.aw-body`, `.aw-row` / `.aw-grow`, `.aw-facts` (`<dl>` key-value grid).
- **Feedback & Chrome:** `.aw-toast` (auto-lifts above `.aw-p-audio-captions`), `.aw-lock-hint` (pointer-lock prompt at `top: 62%`), `.aw-restore` (Clean View exit pill), `.aw-badge`, `.aw-bar` (budget telemetry meter).
- **Interaction & Formatting:** `wireRadioGroup`, `scrimAlphaForLuminance`, `formatBytes`/`formatDayClock`/`formatDuration`/`formatGravity`/`formatLength`/`formatMs`/`formatScale`, `t()` (`i18n`), `formatShortcut()` / `formatPhysicalKey()` (`key-labels`), `discoverPanels`.

### 5.2 Panel Inventory (`packages/ui/src/panels/`)

| Category | Panel Folders |
| --- | --- |
| **Core Bare `/` Chrome** | `compass`, `ring-picker`, `time`, `survey-readout`, `mode`, `share`, `help`, `options`, `tool-dock`, `mobile-menu`, `touch-controls`, `reticle`, `telemetry-notice`, `errors`, `controls-hint` |
| **Navigation & Discovery** | `atlas`, `waypoints`, `discovery-toast`, `survey-callouts`, `script-decoder`, `fauna-guide`, `field-journal`, `universe-chart` |
| **Craft & Traversal** | `craft`, `flight-overdrive`, `coriolis-hops`, `hydro-skimmer`, `rim-ascender`, `thermals`, `transit-ride`, `chord-arc` |
| **Building, World & Tools** | `building`, `cairns`, `artifacts`, `echo-stones`, `world-markings`, `inventory`, `gear`, `survival` |
| **Atmosphere, Audio & Shared** | `audio-captions`, `weather-hud`, `caves-hud`, `presence` |
| **Settings & Developer** | `a11y-settings`, `flag-hub`, `perf-hud`, `world-lab` |

3D HTML-in-Canvas surfaces live under `packages/ui/src/world-screens/` (see [`66-html-in-canvas-glass-hud.md`](66-html-in-canvas-glass-hud.md)).

---

## 6. Do / Don't Rules

| Do | Don't | Why |
| --- | --- | --- |
| Reference `--aw-accent` (and `--aw-*` surface/text/border tokens) in every HUD and feature panel. | Introduce new accent hexes (like `#38bdf8`) or re-declare `#ffc872` inline. | Keeps the entire HUD visually coherent and lets contrast/forced-colors overrides work everywhere. |
| Build DOM nodes with `createElement`, `textContent`, and `setAttribute`. | Write `.innerHTML`, `.outerHTML`, or `.insertAdjacentHTML(...)`. | Prevents DOM XSS and is enforced by `ui-hygiene` / `no-innerhtml` repo checks (`#5106`). |
| Use the canonical z-ladder (`0..9`, `15`, `50`) or `<dialog>.showModal()`. | Invent arbitrary `z-index` numbers or put inline `z-index` on `#arcward-ui`. | Stops resting pills from painting over open flyouts (`#4734`); enforced by `hud-z-ladder`. |
| Keep `.aw-ui` exclusively on the shared host shell. | Combine `aw-ui` with a panel class (`aw-<name>` / `data-panel`), or write `.aw-ui[hidden]` or `!important`. | Prevents selector leakage and broken Clean View hiding; enforced by `ui-hygiene` (`#5106`, `#6208`). |
| Pair color with shape, border style, or text (`data-aw-kind="choice|toggle"`, `data-status`). | Convey active, selected, or warning states using color alone. | Required by WCAG 2.2 AA, color-blind accessibility, and `forced-colors: active` (`30-accessibility.md`). |
| Keep interactive touch targets `>= 44px` under `(pointer: coarse)` and badge text `>= 0.6875rem` (`11px`). | Shrink buttons below `44px` on touch devices or text below `11px`. | Prevents mis-taps on phones and unreadable telemetry labels (`#5334`). |
| Hide non-fatal overlays when `.aw-clean` (`?benchShot=1`) is active. | Leave custom fixed pills visible in Clean View or Photo Mode. | Keeps visual regression baselines and screenshots free of HUD clutter. |
| Route secondary feature controls through `Tools` (`tool-dock`) and `Options` on bare `/`. | Mount new resting corner pills by default on bare `/`. | Preserves the uncluttered ringworld horizon (`2026-12-12-minimal-default-hud.md`). |
| Use `tabular-nums` and `format*` / `t()` helpers for live readouts and shortcuts. | Use proportional numerals for ticking telemetry or hard-code platform key names (`Cmd`/`Ctrl`). | Stops numeric jitter and keeps keyboard hints accurate across macOS, Windows, and Linux (`63-localization-and-device-keys.md`). |
