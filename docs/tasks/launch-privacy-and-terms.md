---
id: launch-privacy-and-terms
title: "Privacy and terms pages, linked from the game"
milestone: launch
wave: 31
package: apps/web
owns:
  - apps/web/public/legal/**
  - apps/collector/src/legal-pages.test.ts
  - docs/ops/legal-pages.md
depends_on: []
critical_path: false
size: S
design: [32-telemetry-privacy.md, 22-multiplayer.md]
---

## Goal

A public game with telemetry and player-made content needs a privacy page and terms.
Draft both as plain static pages (`/legal/privacy` and `/legal/terms`), served with
the same security headers as every other page, and link them from Help and Options.

## Steps

1. **Privacy**: what telemetry is collected and why (design 32 and
   `docs/decisions/2026-12-08-telemetry-on-by-default.md`), the opt-out (Options and
   Global Privacy Control), what is kept in the browser (every entry in `SAVE_SPECS`,
   generated from the registry rather than hand-copied if practical), what shared
   worlds store (anonymous server id, edits, reports), retention, and who to contact.
2. **Terms**: acceptable use in shared worlds, that player content can be removed,
   that worlds are procedurally generated and may change before generator freeze, no
   warranty.
3. Leave the operator name and contact as clearly marked placeholders for Paul; never
   put a personal email address in the repo.
4. Link both from the Help page and the Options dialog footer.
5. **Paul reviews the text before merge.** The pull request stays open until he says
   it is good.

## Definition of done

- Both pages load on the branch preview with CSP enforced and no inline script.
- Links from Help and Options work on the default page.
- Paul has approved the text in the pull request or the project thread.

## Out of scope

- Legal review by a lawyer (Paul's call).
