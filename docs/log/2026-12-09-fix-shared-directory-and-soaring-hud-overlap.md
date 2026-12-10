# 2026-12-09 — Fix `?flags=shared-directory` & `?flags=soaring-hud` Live HUD Overlaps

- **Agent:** `[antigravity gemini-4-neon]` (`visual-qa`)
- **Branch:** `antigravity/fix-shared-directory-and-soaring-hud-overlap`
- **Files changed (`apps/web/src/shared-directory/**`, `apps/web/src/soaring-hud/**` + log):**
  - `apps/web/src/shared-directory/boot.ts`
  - `apps/web/src/shared-directory/shared-directory.browser.test.ts`
  - `apps/web/src/soaring-hud/boot.ts`
  - `apps/web/src/soaring-hud/soaring-hud.browser.test.ts`

## Problems Found Live on Chrome Apple Metal 3 (`origin/main@6a10507c`)
1. **`?flags=shared-directory` (`#2613`):** `.aw-sd-host` was fixed at `left: 264px; top: 12px;`, sitting directly on top of the `Orrery` button inside `.aw-top-left`'s `RING` card (`ring-picker` spans `left: 12..350px` at `1440×900`, `86×36 px` overlap).
2. **`?flags=soaring-hud` (`#2616`):** `.aw-sh-root` was fixed at `right: 14px; top: 50%; transform: translateY(-50%);`, sitting directly on top of the bottom of the `PERFORMANCE` HUD (`277×30 px` overlap).

## Fix
- **`apps/web/src/shared-directory/boot.ts`:** Docks `.aw-sd-host` centered cleanly beneath `COMPASS` (`top: 60px; left: 50%; transform: translateX(-50%);`), clearing `RING`, `COMPASS`, `Share | Saved`, `PERFORMANCE`, and `PRIVACY` while keeping the native `showModal()` directory `<dialog>` centered in the top layer.
- **`apps/web/src/soaring-hud/boot.ts`:** Docks `.aw-sh-root` centered cleanly at bottom-center (`left: 50%; bottom: 14px; transform: translateX(-50%); flex-direction: column-reverse; align-items: center;`), so both the compact variometer pill and the upward-expanding `248px` variometer panel clear `PERFORMANCE`, `PRIVACY`, and `TIME`/`Walk | Fly`.
- Updated computed-position assertions in `shared-directory.browser.test.ts` and `soaring-hud.browser.test.ts`.

## Verification
- `node tools/check/src/cli.ts`: PASS (`15/15` incl. `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`)
- `biome check apps/web/src/shared-directory/ apps/web/src/soaring-hud/`: PASS (`8` files, `0` issues)
- `tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (`0` errors)
- `@arcward/web` Node Vitest (`src/shared-directory/`, `src/soaring-hud/`): **2/2 files, 9/9 PASS (`512 ms`)**
- `@arcward/web` Chromium `chromium-isolated` (`shared-directory.browser.test.ts`, `soaring-hud.browser.test.ts`): **2/2 files, 2/2 PASS (`11 ms` / `123 ms`)**
- `vite build apps/web`: PASS (`1,496` modules, `2.85 s`)
- Live Chrome Apple Metal 3 Playwright audit (`/?flags=shared-directory,soaring-hud&t=0.35`, `1440×900`, all 3 states inspected by eye):
  - Combined closed: **`10/10` panels, `0` overlaps, `0` errors**
  - Soaring Variometer expanded: **`10/10` panels, `0` overlaps, `0` errors**
  - Shared Worlds Directory modal open: `sdDialogVisible: true`, centered top-layer dialog, `0` errors.
