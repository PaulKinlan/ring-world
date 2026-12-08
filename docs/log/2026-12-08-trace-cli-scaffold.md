# 2026-12-08: trace-cli task and scaffold (Claude, Opus 5.5)

- Paul asked (obs-client thread) for a way to launch Chrome and trace with DevTools or
  Perfetto, because some data never reaches the page. His answers: runs on his machine
  but must also run headless; `pnpm trace <address>`; record everything; capture tab
  start-up. Wrote task `trace-cli` (issue #59).
- Scaffolded `tools/trace` with `pnpm new:package trace --layer 8 --group tools`, added
  `playwright` (same version as the root) as its dev dependency, and the root `trace`
  script. The implementation follows in its own PR.
- Found: the stub from `pnpm new:package` failed `pnpm check` here: Biome wanted the
  generated `tsconfig.json` formatted, and Vitest found no test file. Fixed by hand
  (formatted, added the same entry-point test the other tools have).
