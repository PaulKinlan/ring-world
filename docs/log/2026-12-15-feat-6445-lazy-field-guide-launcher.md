# 2026-12-15 — Zero-reload in-place Field Guide lazy launcher in Tools (#6445)

Refs #5375, Closes #6445.

## Problem
On bare `/`, `field-guide` is opt-in so zero bytes load during cold boot (`0 B` on `index.html` preload graph). However `apps/web/src/tool-dock/boot.ts` lacked an in-page `lazyLaunchers` entry for `field-guide`, so `Tools` showed `Enable` and clicking Field Guide reloaded the entire page to `?flags=field-guide`. Meanwhile `apps/web/src/flags/field-guide.ts` still carried an outdated comment claiming bare `/` mounted a resting pill stub.

## Changes
- `apps/web/src/tool-dock/{boot,field-guide-launcher}.ts`:
  - Registered an in-place `field-guide` lazy launcher inside `attachToolDock` when `field-guide` is inactive and not opted out (`no-field-guide` / `-field-guide`) and no custom `lazyLaunchers['field-guide']` was supplied.
  - Extracted `createFieldGuideLazyLauncher` (`field-guide-launcher.ts`) keeping `tool-dock/boot.ts` under its frozen max-loc cap: dynamically imports `../field-guide/boot.ts` on first activation, calls `attachFieldGuide(app, { mountTrigger: false, startOpen: true })`, opens the modal cleanly on repeat clicks via `setOpen(true)`, flips the Tools badge from `Launch` to `Open` (`collectLoadedIds`), and stops `handle` cleanly on teardown.
- `apps/web/src/flags/field-guide.ts`:
  - Updated stale header comment to reflect bare `/` Tools in-place lazy launch vs explicit `?flags=field-guide`.
- `apps/web/src/tool-dock/boot.test.ts` & `apps/web/src/tool-dock/field-guide-launcher.test.ts`:
  - Added unit tests covering `Launch` badge on bare `/`, `no-field-guide` / `-field-guide` opt-outs falling back to `Enable`, zero-reload dynamic attach (`mountTrigger: false, startOpen: true`), `Launch -> Open` badge refresh, repeat-open without re-attaching, and teardown cleanup.

## Verification
- Stage 1 off-GPU checks (`CI=true pnpm install --offline --frozen-lockfile && env -u CI TURBO_FORCE=true pnpm check --strict --browser=none`, `0` Chromium) and `@arcward/web build` bare `/` `gz9` preload closure check: recorded on #6445 PR head.
