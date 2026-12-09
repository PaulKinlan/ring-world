---
id: web-a11y-settings-flag
title: "Lazy ?flags=a11y-settings web boot applying scale, contrast & motion preferences (#1364)"
milestone: M4
wave: 20
package: apps/web
owns:
  - apps/web/src/a11y-settings/**
  - apps/web/src/flags/a11y-settings.ts
  - apps/web/src/flags/a11y-settings.test.ts
  - apps/web/src/flags/a11y-settings.browser.test.ts
depends_on:
  - core-contracts
  # Requires ui-a11y-settings (#1335 / PR #1340) once merged onto main
critical_path: false
size: S
design:
  - 05-architecture.md
  - 30-accessibility.md
---

## Goal

Wire lazy `?flags=a11y-settings` end-to-end runtime integration in `apps/web`:

- Auto-discovered `apps/web/src/flags/a11y-settings.ts` stays 100% inert when the query flag is off (`0` overhead, `0` DOM).
- When active, dynamically imports `apps/web/src/a11y-settings/boot.ts`: loads persisted preferences (`arcward.a11y.v1`) seeded cleanly with `prefers-reduced-motion` when unset, dispatches `A11Y_SETTINGS_EVENT` with `active: true` (and replays on `A11Y_SETTINGS_READY_EVENT`), listens for `A11Y_SETTINGS_CHANGE_EVENT`, and applies CSS/document accessibility attributes (`--aw-scale`, `--aw-caption-scale`, `--aw-bg-alpha`, `data-aw-hc`, `data-aw-reduced-motion`, `data-aw-soften-flashes`).
- Restores defaults & tears down listeners cleanly on `stop()`.
