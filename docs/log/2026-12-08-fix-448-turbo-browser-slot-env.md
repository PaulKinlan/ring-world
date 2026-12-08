# 2026-12-08 — fix #448: pass browser slot env overrides through Turbo

Tool/model: Antigravity (`gemini-pro-next` / `auto`)
Issue: `#448` (`turbo: pass through ARCWARD_BROWSER_SLOTS and ARCWARD_BROWSER_SLOT_DIR in globalPassThroughEnv`)
Branch: `antigravity/fix-448-turbo-browser-slot-env` (off `origin/main` `5060c7b`)

## Change

- `turbo.json`: added `ARCWARD_BROWSER_SLOTS` and `ARCWARD_BROWSER_SLOT_DIR` to `globalPassThroughEnv` (matching `packages/testkit/src/browser-slots.ts` in PR `#438`) so explicit caller overrides reach child `vitest` tasks under `pnpm check` / `pnpm check:all` without affecting Turbo cache hashes.

## Verification

- `pnpm exec biome check turbo.json` — PASS (`1` file, `0` errors, `0` warnings).
- `node tools/check/src/cli.ts` — PASS (`layers, imports, determinism, task files, wgsl`).
- `turbo run typecheck --filter=@arcward/testkit --dry=json` (with `ARCWARD_BROWSER_SLOTS=2 ARCWARD_BROWSER_SLOT_DIR=/tmp/arcward-slot-check` unset vs set) — confirmed Turbo accepts `turbo.json`, lists all five entries in `globalCacheInputs.environmentVariables.specified.passThroughEnv`, passes both active overrides through in `globalCacheInputs.environmentVariables.passthrough`, and keeps the task hash identical (`2926489857c4a9fd`).
