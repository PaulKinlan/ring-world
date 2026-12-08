# 2026-12-08 sky pass order (#338)

Claude Code (Claude Opus 5.5), from Paul's Claude project.

- `SKY_PASS_ORDER` in `packages/render/src/sky/pass.ts` was 240, the same as
  `PASS_ORDER.groundcover`, so the frame loop's tie-break decided whether ground cover
  pixels were shaded twice. It is now 260: after terrain (200), trees (220), ground cover
  (240) and the terrain depth probe (250), before the scene copy (270), water (280) and
  atmosphere (300) in design 34.
- `pass.browser.test.ts` now also asserts the sky order is strictly greater than trees and
  ground cover.
- Design 34 gets a note: the sky draws at 260 until the prepass exists, then returns to 100.
  `PASS_ORDER.sky` in `packages/core` is untouched (core changes go in a `contract` PR).
- Browser tests do not run in this container; CI runs them.
