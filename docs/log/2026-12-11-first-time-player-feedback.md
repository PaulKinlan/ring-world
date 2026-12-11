# 2026-12-11: first-time player feedback triage

- Paul passed on feedback from a non-gamer playtester (layout, button states, graphics offer,
  dig cursor, pointer-lock hint, building, and a Linux WebGPU failure).
- Checked each point on arcward.app (headless Chromium, 1440x900, HUD only) and in the code.
- Filed issues #4827 to #4834, one per problem; related existing work linked: #4603 (four
  quality levels, auto step-down) and #4799 (anchor positioning, focusgroup).
- Full write-up: `docs/reviews/2026-12-11-first-time-player-feedback.md`.
- Layout for #4827: Paul chose play controls together on the right (decision record added). No code changed.
