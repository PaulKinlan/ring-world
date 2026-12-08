# 2026-12-08 — Fix SwiftShader CI timeout in `hifi.browser.test.ts:294` (#489)

- **Agent:** `[antigravity auto]` (`ui-craft` swarm worker)
- **Branch:** `antigravity/fix-489-hifi-test-timeout` (from `origin/main` `ed0af7e`)
- **Closes:** #489

## What changed

- `packages/render/src/frame/hifi.browser.test.ts` (`produces a pixel-identical terrain capture with prepass + neutral stubs vs M1 terrain alone`):
  - Wrapped each `makeRun(withHifi)` renderer lifecycle in `try { ... } finally { r.destroy(); }` so the baseline M1 `Renderer` and its WebGPU device/targets are destroyed immediately after `captureFrame(r)` returns its copied `rgba` bytes, instead of remaining live alongside the second HiFi `Renderer` under SwiftShader.
  - Granted an explicit `120_000` ms Vitest timeout (matching `packages/render/src/terrain/pass.browser.test.ts:321`) so concurrent 50-file Linux SwiftShader CI runs do not abort the sequential dual-renderer capture at the default 60 s limit.

## Verification

- `pnpm exec biome check packages/render/src/frame/hifi.browser.test.ts` — pass.
- `pnpm --filter @arcward/render typecheck` — pass.
- `node tools/check/src/cli.ts` — pass (`layers, imports, determinism, task files, wgsl`).
- Full WebGPU browser execution verified on Linux CI `check` (no production code changed).
