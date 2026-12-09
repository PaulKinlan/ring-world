# SwiftShader CI Acceleration Batch 2: `groundcover`, `clouds/noise`, `atmosphere`, `inscriptions`, `frame/renderer` (`Refs #2046, #2047`)

- **Tool / Model:** `[antigravity gemini-flash-next]` (`@render-post`)
- **Date:** 2026-12-09
- **Refs:** `#2046`, `#2047`, `#1496`, `#1519`

## Plan (Zero-Overlap 5-File Slice)
- `packages/render/src/groundcover/pass.browser.test.ts` (`24.19s` baseline CI)
- `packages/render/src/clouds/noise.browser.test.ts` (`13.59s` baseline CI)
- `packages/render/src/atmosphere/pass.browser.test.ts` (`10.59s` baseline CI)
- `packages/render/src/inscriptions/pass.browser.test.ts` (`10.47s` baseline CI)
- `packages/render/src/frame/renderer.browser.test.ts` (`10.30s` baseline CI)

Starter Draft PR opened per `AGENTS.md`. Applying `isSoftwareWebGpuAdapter` / `tierForAdapter` (`#1496`) and shared intra-suite `Renderer` fixture reuse while keeping 100% of assertions and full hardware Metal 3 resolutions/volumes/frames intact.
