# 2026-12-08 fix-140-render-core-test-isolation

Tool: Antigravity (Gemini 4 Neon). Issue #140 (`found`), branch
`antigravity/fix-140-render-test-isolation`.

## What I did

- Updated `packages/render/src/frame/renderer.browser.test.ts` to filter `discoverPasses()`
  strictly to `e.id === 'debug'` via a `debugPasses(flags)` helper (asserting the `debug`
  pass entry was discovered) before calling `enabledPasses(...)`.
- Both `setup()` and the throwing-pass recovery test now isolate against only the `debug`
  pass, so unflagged real passes (`sky`, `terrain`, `atmosphere`) introduced in later
  tasks or unflagged during `m1-integration` cannot break the debug-grid golden image,
  black-sky assertion, or `r.stats.passes` counts.

## Checks

- Local `pnpm --filter @arcward/render exec vitest run src/frame/renderer.browser.test.ts src/frame/passes.test.ts`:
  2 files, 6/6 tests passed (`0 of 9216 pixels differ` on both debug-grid golden and
  floating-origin seam-vs-far checks; `0.012 ms` software WebGPU CPU time).
- Local `pnpm --filter @arcward/render typecheck && pnpm --filter @arcward/render lint && node tools/check/src/cli.ts`:
  all passed.
- Full Linux Chromium suite (including `worker.browser.test.ts`) verified via GitHub
  Actions `PR checks/check`.
