# 2026-12-11 web-pressure-signal on by default

Claude Code (Fable 5.2). Paul chose "On by default" on a card (decision
`2026-12-11-pressure-recording-on-by-default`). `defaultEnabled: true` in
`apps/web/src/flags/web-pressure-signal.ts`; the flags table and design 45 updated. It is
a page-only flag (no render pass), so `SKELETON_DEFAULT_FLAGS` is untouched.
