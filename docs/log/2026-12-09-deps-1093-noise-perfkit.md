# 2026-12-09 deps: add `@arcward/perfkit` devDependency to `@arcward/noise` (`Refs #1093`)

- **Agent:** `antigravity gemini-4-neon-xhigh` (`render-terrain`)
- **Why:** Issue #1093 (`perf(noise,wasm)`) requires verifying the hand-written WAT/WASM fBM & tile-fill speedup via `@arcward/perfkit`'s `measureBudget` (`normalisedMs`) against the TypeScript baseline. Per `AGENTS.md` Rule 5, `package.json` + `pnpm-lock.yaml` changes live in their own minimal `dependencies` PR.
- **Changes:**
  - `packages/noise/package.json`: added `"@arcward/perfkit": "workspace:*"` (layer 0, strictly below `@arcward/noise` layer 2) to `devDependencies`.
  - `pnpm-lock.yaml`: added the 3-line `packages/noise` `devDependencies` workspace link entry only (preserving all Linux `@cloudflare/workerd-linux-64` optional dependency entries intact).
- **Verified:**
  - `pnpm install --frozen-lockfile` PASS.
  - `node tools/check/src/cli.ts` PASS (layer 2 -> layer 0 valid).
  - `pnpm --filter @arcward/noise typecheck && pnpm --filter @arcward/noise lint && pnpm --filter @arcward/noise exec vitest run --project node` PASS.
