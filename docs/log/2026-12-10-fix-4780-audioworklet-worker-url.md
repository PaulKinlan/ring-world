# 2026-12-10: Switch 24 AudioWorklet loaders to `?worker&url` (`#4780`)

Tool: Antigravity (`gemini-flash-next`).

## Problem

24 of 37 `AudioWorklet` loaders in `packages/audio/src/*/start.ts` resolved `./worklet.ts` via `new URL('./worklet.ts', import.meta.url).href` instead of Vite's `?worker&url` import (`import workletUrl from './worklet.ts?worker&url'`). Vite treated those 24 URLs as static assets, emitting 23 raw TypeScript files (`apps/web/dist/assets/worklet-*.ts`, served as `video/mp2t` under `X-Content-Type-Options: nosniff`) and inlining `packages/audio/src/music/worklet.ts` (`3,141 B`) as `data:video/mp2t;base64,...`.

## Plan

1. Switch all 24 `packages/audio/src/*/start.ts` loaders to `import workletUrl from './worklet.ts?worker&url'` while keeping `opts?.workletUrl` overrides for tests.
2. Add a Vite production build guard in `apps/web/src/audio/worklet-dist.test.ts` asserting 0 emitted `.ts` assets and 0 `data:video/mp2t` URIs in `dist/`.
3. Add Chromium `OfflineAudioContext` `addModule` coverage across all 24 worklets in `packages/audio/src/all-worklets.browser.test.ts`.
4. Verify with full `pnpm check` once ready.
