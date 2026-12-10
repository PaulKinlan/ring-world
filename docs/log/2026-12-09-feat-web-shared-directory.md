# 2026-12-09 — Shared-Worlds Active Directory & 1-Click Join Modal (`?flags=shared-directory`)

- **Author:** `[antigravity gemini-4-neon]` (`@waterfalls`)
- **Branch:** `antigravity/feat-web-shared-directory`
- **Scope (6 new files strictly inside `apps/web/src/shared-directory/**`, `apps/web/src/flags/shared-directory.ts`, and log; zero edits to `packages/core`, `pnpm-lock.yaml`, `flag-hub`, `ring-atlas`, `live-presence`, `shared-edits`, `agent-explorer`, or `scenic-tour`):**
  - `apps/web/src/shared-directory/model.ts` — Pure directory parser & validator (`parseDirectoryResponse`, `sanitizeRingSlug`, `isSafeRelativeUrl` rejecting `//` and schemes, `buildJoinSharedWorldUrl` targeting `/w/<ringKey>?flags=live-presence,explorer-avatars,shared-edits`, `formatRelativeActivity`, `fetchSharedDirectory`, and collision-free **`Alt+Shift+7`** `Digit7` hotkey guard).
  - `apps/web/src/shared-directory/boot.ts` — Privacy-first WCAG 2.2 AA (`>= 4.5:1`), zero-`innerHTML`, `#5106`-compliant centered `<dialog>` + top-bar pill (`left: 264px; top: 12px`, strictly clear of `.aw-top-left` `RING` `left: 12..250px` / `ring-atlas` / `COMPASS` / `Share` / `PERFORMANCE` / `Walk|Fly` / `PRIVACY`). Sends **zero** automatic network requests on private `/r/` worlds until the user clicks **Browse Live Worlds** (auto-fetches `GET /_/w/directory?limit=20` when opened on `/w/`), renders rich world cards with **AI Explorers Active** badges & 1-click **Join World** links, includes a **Start a New Shared World** form, handles offline/5xx with Retry, supports capture-phase `Escape` & backdrop close, Clean View (`body:has(.aw-ui.aw-clean)`), `prefers-reduced-motion`, `forced-colors`, and full idempotent `stop()` teardown.
  - `apps/web/src/flags/shared-directory.ts` — Cold-boot-diet-safe lazy `FeatureFlag` (`?flags=shared-directory`, zero static heavy-package value imports).
  - `apps/web/src/shared-directory/{shared-directory.test.ts,shared-directory.browser.test.ts}` — Full Node + real Chromium DOM/privacy verification.

## Verification

- `pnpm exec biome check apps/web/src/shared-directory/ apps/web/src/flags/shared-directory.ts`: PASS (`5` files, `0` issues).
- `pnpm --filter @arcward/web exec tsc -p tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: PASS (`0` errors).
- `node tools/check/src/cli.ts`: PASS (all `15` repo checks including `ui-hygiene`, `no-innerhtml`, `no-aw-ui-hidden`, `layers`, `exports`, `content-manifest`).
- `pnpm --filter @arcward/web exec vitest run --project node src/shared-directory/shared-directory.test.ts src/flag-hub/catalog.test.ts src/skeleton/flags.test.ts src/skeleton/bundle-diet.test.ts`: **4/4 files, 16/16 tests PASS** (`1.11 s`, incl. cold-boot bundle diet).
- `pnpm --filter @arcward/web exec vitest run --project chromium-isolated src/shared-directory/shared-directory.browser.test.ts`: **1/1 file, 1/1 test PASS** (`121 ms`, real Chromium privacy-consent on `/r/`, 503 Retry recovery, AI Explorers Active badge, safe Join World href, Start New Shared World form, capture-phase `Escape`, `.aw-clean`, and `stop()` teardown).
- `pnpm --filter @arcward/web build`: PASS (`1,439` modules, `902 ms`).
