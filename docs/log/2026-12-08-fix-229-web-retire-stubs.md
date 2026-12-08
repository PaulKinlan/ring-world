# 2026-12-08 fix-229-web-retire-stubs

Tool: Antigravity (Gemini 4 Neon). Issue #229 (`found`, `size-S`, `bug`), branch
`antigravity/fix-229-web-retire-stubs`.

## What I did

- **`apps/web/src/world.ts` & `world.test.ts`:**
  - Switched `world.ts` from `./stubs/light.ts` to `@arcward/light` (`dayFractionAt`,
    `timeForDayFraction`), simplifying `tAt` directly to `dayFractionAt(spec, absS(pos), timeS)`
    so `?t=` matches the rendered sky and Time panel across all ring positions and light
    schemes (`squares`, `orbital`, `artificial`).
  - Expanded `world.test.ts` to verify round-trip `?t=` agreement with `@arcward/light`
    and lit noon (`sunVisible > 0.5`) across all three lighting schemes and non-zero `absS`.
- **`apps/web/src/workers/worldgen.ts`:**
  - Switched from `../stubs/worldgen.ts` to `@arcward/worldgen` (`startWorldgenWorker`).
- **`apps/web/src/stubs/`:**
  - Deleted retired stand-ins `light.ts`, `worldgen.ts`, and `worker-common.ts` and
    updated `apps/web/src/stubs/README.md`.
- **`apps/web/src/flags/ui-onboarding-and-privacy.ts`:**
  - Made `@arcward/light` a static import now that `world.ts` statically imports it,
    eliminating Vite's `[INEFFECTIVE_DYNAMIC_IMPORT]` warning.

## Checks

- `pnpm --filter @arcward/web lint && typecheck && build`: PASS (0 warnings).
- `pnpm test web` (isolated + copy fallback, Node + Apple Metal 3 Chromium): PASS.
- `node tools/check/src/cli.ts`: PASS (layers, imports, determinism, task files).

## Review round 1

- Addressed Copilot thread `PRRT_kwDOWKvz287BBaWl`: paired each light scheme in
  `apps/web/src/world.test.ts` with a compatible `ringClass` (`great`/`squares`,
  `orbital`/`orbital`, `small`/`artificial`) and asserted `expect(s.light.kind).toBe(lightKind)`.
