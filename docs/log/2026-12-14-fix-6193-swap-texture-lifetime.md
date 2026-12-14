# 2026-12-14 — `#6193` (`fix-6193-swap-texture-lifetime`)

- **Issue:** `#6193` (`web/mobile laptop parity sometimes captures invalid GPU texture in tonemap pass`)
- **Failure symptom:** During `apps/web/src/mobile/integration.browser.test.ts` laptop comparison (`1280x720`, mouse), WebGPU sometimes captured:
  1. `Invalid Texture on CreateView`
  2. `Invalid TextureView at colorAttachments[0] of tonemap`
  3. `Invalid CommandBuffer on submit`

## Session Log

- Claimed `#6193` on branch `antigravity/fix-6193-swap-texture-lifetime` from `origin/main` (`0c8646804`).
- Opened initial draft PR within 30 minutes while investigating swap-texture lifetime across `packages/render/src/frame/` and `apps/web/src/mobile/integration.browser.test.ts`.
