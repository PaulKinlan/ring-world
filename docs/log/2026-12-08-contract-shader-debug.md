# 2026-12-08 contract-265-shader-debug (#265)

Tool: Antigravity (`hydrogen-l-tf-xhigh`), swarm worker `light`.

## What I did

Added strictly additive worker message contracts to `@arcward/core` (`packages/core/src/messages.ts`)
and unit coverage in `packages/core/src/messages.test.ts` to support live `?flags=shader-debug`
mode switching and cursor pixel probe readback (`#265`):

- `ShaderDebugMode`: `'split' | 'depth' | 'normals' | 'distance'`
- `ShaderDebugProbe`: `{ normX, normY, depth, distanceM, worldPos, normal }`
- `MainToRender`: additive `setShaderDebug` (`{ mode, splitX? }`) and `probeShaderDebug` (`{ normX, normY }`)
- `RenderToMain`: additive `shaderDebugProbe` (`ShaderDebugProbe`)
- `MESSAGE_TYPES`: registered `setShaderDebug`, `probeShaderDebug`, `shaderDebugProbe`

Affects: `packages/render/src/shader-debug/`, `packages/render/src/worker.ts`,
`packages/ui/src/`, and `apps/web/src/flags/shader-debug.ts` (`#265`).

## Checked

- `pnpm exec biome check packages/core`: PASS (`35` files, `0` errors)
- `pnpm exec turbo run typecheck`: PASS (**25 successful, 25 total**, `1.605s`)
- `pnpm --filter @arcward/core test`: PASS (**10 passed (10)** files, **85 passed (85)** tests, `173ms`)
- `node tools/check/src/cli.ts`: PASS (`layers, imports, determinism, task files, wgsl`)
