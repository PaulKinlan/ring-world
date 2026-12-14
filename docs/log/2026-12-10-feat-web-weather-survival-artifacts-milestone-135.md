---
date: 2026-12-10
agent: antigravity previous model (m2-world)
topic: feat-web-weather-survival-artifacts-milestone-135
---

# 2026-12-10 — Harden `apps/web/src/{weather,survival,artifacts}/**` (Milestone PR #135)

## Summary
Hardened the cohesive 3-module M3/M5 environment, survival, and physical-artifacts web bridges (`apps/web/src/weather/`, `apps/web/src/survival/`, and `apps/web/src/artifacts/`, 100% file-disjoint from `weather-coupled/` in `#4357` and all open PRs) against prototype-inherited MessagePort payloads, unbounded `bands` / `ringKey` / OPFS byte reads, `100vw` mobile scrollbar overflow, control-char URL/generator injections, and nullish/array options or throwing worker hooks.

## Root Causes Fixed
1. **`apps/web/src/weather/{render-bridge,profiles}.ts`:**
   - Hardened `weather/render-bridge.ts`: enforced `Object.hasOwn` across `sanitizeWeatherSample`, `isWeatherPortMessage` (`port` included), and `onPortMessage` (WebIDL-safe `ev?.data`), added `MAX_WEATHER_RING_KEY_CHARS = 256`, guarded nullish `port` in `createWeatherRenderSender`, added DOM-safe `.unref?.()` on lightning-flash decay timers, normalized `-0 -> 0` in `sanitizeDistanceM`, and isolated `bindPort`/`scope`/`baseHooks`/`obs.error`.
   - Hardened `weather/profiles.ts`: upgraded `WEATHER_HUD_CSS` mobile/max-width `100vw -> 100dvw`, capped `resolveOptionBPairCountSafe` at `12` pairs with `!Array.isArray(spec)`, guarded finite `pos.ts0`/`pos.s` in `resolveOptionBWindowSafe`, and added control-char stripping to `hasCuratedWeatherGenerator`.
2. **`apps/web/src/artifacts/{render-bridge,permalink,store}.ts`:**
   - Hardened `artifacts/render-bridge.ts`: enforced `Object.hasOwn` on `port` in `isPhysicalArtifactsPortMessage` and all fields in `onPortMessage`, added `MAX_ARTIFACTS_RING_KEY_CHARS = 256`, guarded nullish `port` in `createPhysicalArtifactsSender`, normalized non-object/array `baseHooks`, and isolated `scope`/`baseHooks`/`obs.error`.
   - Hardened `artifacts/permalink.ts`: rejected C0/DEL/C1 control chars in `parseSafeHttpOrigin`, normalized `-0 -> 0` in `roundKm`, and guarded nullish/array `opts` (`safeOpts`) in `buildArtifactPermalink`.
   - Hardened `artifacts/store.ts`: guarded non-string `artifactFileNameForRingKey`, nullish/array `opts` (`safeOpts`, zero raw `opts.` leaks), UTF-8 byte budget check before `JSON.parse`, `MAX_ARTIFACT_RING_KEY_LEN = 256` & `!Array.isArray(snapshot)` in `save()`, DOM-safe `.unref?.()` on debounce timer, and isolated `eventTarget` & `reportRejected`.
3. **`apps/web/src/survival/{audio,progression}.ts`:**
   - Hardened `survival/audio.ts`: normalized nullish/array `opts` (`safeOpts`, zero raw `opts.` leaks) and isolated `gestureTarget.addEventListener` with `safeCall`.
   - Hardened `survival/progression.ts`: stripped C0/DEL/C1 control chars, capped fallback generator slug at `128` chars, and guarded array `spec` in `hasCuratedSurvivalBiomeProfile`, `resolveSurvivalBiomeProfile`, and `resolveSurvivalOptionBStripCount`.

## Verification
- `./node_modules/.bin/biome check apps/web/src/weather/ apps/web/src/survival/ apps/web/src/artifacts/`: 24 files, 0 issues
- `./node_modules/.bin/tsc -p apps/web/tsconfig.json --noEmit` & `tsconfig.node.json --noEmit`: 0 errors
- `node tools/check/src/cli.ts`: 17/17 PASS
- `@arcward/web` Node Vitest (`src/weather/ src/survival/ src/artifacts/ src/skeleton/bundle-diet.test.ts`): 10/10 files, 50/50 PASS
- `./node_modules/.bin/vite build apps/web`: PASS
