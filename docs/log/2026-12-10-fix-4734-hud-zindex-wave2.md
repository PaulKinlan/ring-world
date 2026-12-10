# 2026-12-10 — HUD z-index ladder, Wave 2: toggleable tools (Refs #4734)

- **Agent:** `[antigravity opus-5.5-high]` (`render-taa`)
- **Branch:** `antigravity/fix-4734-hud-zindex-wave2`
- **Brief:** coordinator `#11714`, built on my read-only inventory `#11711`. Wave 1 (`#4734`, `@render-terrain`) owns the 11 bare-`/` launchers, `packages/ui` and `ui-onboarding-and-privacy.ts`. This branch touches none of those.

## Ladder

| Layer | Value | Used for |
| --- | --- | --- |
| World overlays | 1–9 | e.g. `quick-jump` targeting overlay (`9` when hosted, `15` when its button floats on `body`; owned by `quick-jump` JS, unchanged) |
| Resting HUD pills/hosts | `var(--aw-z-hud-pill, 15)` | every Wave 2 launcher, toast, host and panel at rest |
| `#arcward-ui` / `.aw-ui` root | 30 | `#4734` |
| Open non-modal popovers | `var(--aw-z-hud-popover, 50)` | only while open |
| Open `.aw-ui` flyouts | 60 | `#4734` |
| Native `<dialog>.showModal()` | browser top layer | unchanged |

Open state is matched the way each tool already marks it. There's no new JS, only CSS:
- the `ui.ts` panels set `data-open="true"` on their root;
- the `boot.ts` hosts flip `aria-expanded="true"` on a toggle inside the host.

Each migrated host gets one extra rule: `SEL[data-open="true"], SEL:has([data-open="true"]), SEL:has([aria-expanded="true"]) { z-index: var(--aw-z-hud-popover, 50); }`. The `quick-jump` button rises while `aria-pressed="true"` (targeting active), so it stays above its own `15` overlay, as `quick-jump/boot.browser.test.ts` requires.

## What changed (39 files + 1 test + this log)

**Rest at `15` only:**
- `oneill-cylinder/boot.ts:50` (`.aw-oneill-pill`, was 24)
- `webmcp/boot.ts:37` (42)
- `craft-boost-gates/boot.ts:38` (40, toast)
- `landing-beacons/boot.ts:41` (40)
- `rim-lightning/boot.ts:19` (25)
- `ecology/boot.ts:233` (25)
- `weather/profiles.ts:228` (`.aw-weather-pill`, 24)
- `first-light/boot.ts:69` (23)
- `overlooks/boot.ts:41` (20)
- `interaction-v2/boot.ts:591` (20, inline `style`)
- `arch-lens/ui.ts:22` (`.aw-arch-lens-trigger`, 19)
- `mcp-connect/boot.ts:52` (16; its open state is a `showModal()` dialog)

**Open-only popover at `50`:**
- `oneill-cylinder/boot.ts:122` (`.aw-oneill-popover`, was 44; the element exists only while open)

**Rest `15` + open `50`:**
- `photo-studio/boot.ts:119` (`.aw-ps-dock`, 42)
- `living-explore/boot.ts:46` (41)
- `soaring-hud/boot.ts:65` (36)
- `audio-compass/boot.ts:295` (26)
- `starship-hangar/boot.ts:55` (26)
- `fast-travel/boot.ts:108` (26)
- `offline-cache/boot.ts:42` (26)
- `ring-codex/ui.ts:24` (25)
- `ringworld-flight/tools-dock.ts:211` (25)
- `agent-explorer/boot.ts:243` (24)
- `ambient-mixer/ui.ts:17` (24)
- `outpost-radio/ui.ts:25` (24)
- `eclipse-watch/ui.ts:16` (24)
- `star-compass/ui.ts:22` (24)
- `flythrough-tours/ui.ts:24` (24)
- `biome-scanner/ui.ts:16` (24)
- `expedition/boot.ts:172` (23)
- `scenic-tour/boot.ts:211` (23)
- `shared-directory/boot.ts:75` (22)
- `thermal-radar/ui.ts:31` (22)
- `flight-trials/ui.ts:57` (22)
- `waypoints/ui.ts:18` (19)
- `boost-router/ui.ts:21` (19)
- `rim-scanner/ui.ts:20` (19)
- `spin-horizon/ui.ts:19` (19)
- `arch-lens/ui.ts:44` (`.aw-arch-lens`, 19)
- `flight-deck/ui.ts:19` (18)
- `quick-jump/boot.ts:36` (`.aw-qj-btn`, 20; opens via `aria-pressed`)

**Left untouched on purpose:**
- **System/dev overlays that must stay above the HUD:** `bench/phone`, `mobile/quality/unsupported`, `perf-offer`, `mobile/shell`, `fallback`, `integration/shader-debug-overlay`.
- **Full-screen inert visual layers, not HUD pills:** `photo-studio` `.aw-ps-stage` (38, composition guides while capturing), `weather` `.aw-weather-flash` (18, lightning flash), `quick-jump` `.aw-qj-veil` (16, jump fade).

**New test, `apps/web/src/skeleton/hud-layering-wave2.browser.test.ts`:** it injects the real exported CSS of the six previously-40–44 tools (`oneill-cylinder`, `webmcp`, `photo-studio`, `living-explore`, `craft-boost-gates`, `landing-beacons`) and checks:
1. each resting launcher/host computes `z-index: 15`, below the `.aw-ui` root layer (30);
2. the O'Neill popover computes 50, and `photo-studio`/`living-explore` hosts go 15 → 50 → 15 as an inner toggle's `aria-expanded` flips;
3. root overrides of `--aw-z-hud-pill` / `--aw-z-hud-popover` are honoured;
4. with an open `.aw-presence-flyout` inside a stand-in `.aw-ui` root at `#4734`'s committed `30`, `document.elementsFromPoint` at every launcher centre plus a viewport grid always hits the flyout, never a resting launcher, and the flyout's button is topmost.

`#4734`'s own `hud-layering.browser.test.ts` checks the real `.aw-ui` integration once it merges. This test pins the Wave 2 side of that contract.

## Verification

- `@arcward/web` `biome check .`: 963 files clean. `typecheck`: clean.
- `@arcward/web` `vitest --project node`: `268/268` files, `1,528/1,528` tests.
- `node tools/check/src/cli.ts`: `17/17` repo checks.
- Chromium (`[chromium-slot]`, latest `origin/main` `e29ad3949` merged → `206e0bd3a`, `pnpm install --frozen-lockfile --prefer-offline`):
  - Targeted `--project chromium-isolated`: `hud-layering-wave2` (`4/4`), `quick-jump` (`8/8`, incl. the pinned button-above-overlay check), `overlooks` (`3/3`), `interaction-v2` (`1/1`), `ecology` (`5/5`), `webmcp/pill-layout` (`1/1`). **`6/6` files, `22/22` tests.**
  - Full uncached **`pnpm check passed on 206e0bd3a in 102 s`**: `17/17` repo checks; web Node `269/269` / `1,532/1,532` + lint/typecheck/build; `@arcward/web:test:browser` `chromium-isolated` **`95/95` files / `247/247` tests**, copy config `22 passed | 1 skipped (23)` / `72 passed | 2 skipped (74)` (existing `skeleton-shared` skip).
- Merge is held while `main-red` `#4739` is open (`#11727`).
