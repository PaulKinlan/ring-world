# Six-Pillar PR Quality Review Checklist

Use `pillarsForPaths(changedPaths)` / `formatReviewMatrixPrompt(changedPaths)` in `tools/check/src/pr-quality-guards.ts` to select every required review pillar for a PR. Pillars 1–3 (**Correctness**, **Performance**, **Security**) are mandatory on **every** PR's current head (`AGENTS.md`); Pillars 4–6 activate automatically from changed file paths.

## 1. Correctness (`correctness` — always active)

- **State & invariants:** Verify deterministic behavior across ring classes, edge coordinates, nulls, shutdown/teardown order, and error isolation.
- **No silent regressions:** Check callers/dependents across workspace packages; verify tests cover both valid paths and realistic failure cases without mocked-out tautologies.
- **Zero workaround masking:** Confirm errors surface clearly rather than getting swallowed, retried blindly, or masked by broadened tolerances.

## 2. Performance (`performance` — always active; deepened on render/assets)

- **Hot paths & allocations:** Avoid per-frame heap allocations, redundant regex/object construction, synchronous layout thrash, and uncached whole-repo scans.
- **Budgets & cold boot:** Verify frame/pass GPU timing budgets (`08-performance-and-observability.md`), lazy dynamic `import()` boundaries for heavy modules/panels, and cold-boot gzip ceilings (`tools/check/src/ratchets/bundle-budget.ts`).
- **Evidence:** Require before/after measurements matching the changed scope (or explicit off-GPU / Chromium deferral noted cleanly).

## 3. Security (`security` — always active; deepened on collector/MCP/auth)

- **Trust boundaries (`40-security-and-agent-threat-model.md`):** Validate every untrusted input (query params, payloads, tool args) for shape, range, enum, and byte size on the Worker/server side.
- **Isolation & origin safety:** Verify auth/CF Access headers, CORS/COEP/CORP static headers, XSS prevention (`createElement`/`textContent`, zero `.innerHTML`), and cross-player prompt-injection isolation for MCP/agent features.
- **Secrets & hygiene:** Confirm zero tokens, keys, or host-specific paths appear in code, logs, or test fixtures.

## 4. Visual Fidelity & Subtlety (`visual-fidelity` — `packages/render/**`, `assets/**`, `*.wgsl`, `33-visual-target.md`, `34-rendering-architecture.md`)

- **Serene-world restraint:** Reject garish billboards, noisy screen clutter, blown-out emissives, and jarring seams where sky, haze, water, or terrain meet.
- **Tone & light continuity (`33-visual-target.md`):** Check physical solar/sky colour response across star elevations, aerial perspective coherence, grounded terrain/foliage contact (roots, shadows, AO), and stable LOD transitions without popping or shimmer.
- **Visual proof:** Inspect PNG captures on representative vantages (`?seed=`, day/twilight) whenever rendering shaders, passes, or materials change.

## 5. Accessibility & Mobile Ergonomics (`a11y-mobile` — `packages/ui/**`, `apps/web/src/**`, `apps/web/index.html`, `30-accessibility.md`)

- **Touch & typography:** Enforce `>= 44x44` CSS px interactive tap targets and readable `>= 0.875rem` base HUD copy without tiny sub-12px labels for critical controls.
- **Mobile viewport (`390x844`):** Verify above-the-fold legibility, non-overlapping HUD/panel placement, safe-area insets, and clean landscape/desktop parity.
- **Forced-colors & contrast:** Keep buttons on `ButtonFace`/`ButtonText`, interactive `:focus-visible` outlines on `Highlight`, and match selector specificity inside `@media (forced-colors: active)`.
- **Motion, keyboard & screen readers (`30-accessibility.md`):** Respect `prefers-reduced-motion`, full keyboard focus/Escape handling, semantic HTML landmarks/labels (`aria-*`), and the `<= 3 Hz` flash threshold.

## 6. Architecture & Anti-Bloat (`architecture-bloat` — all code/config PRs)

- **Single-responsibility modules:** Keep new source files focused and `<= 600` LOC without growing frozen legacy files (`tools/check/src/ratchets/max-loc.ts`).
- **Zero duplicated registries:** Reuse canonical constants/helpers (`PASS_METADATA`, flag metadata, allowlist helpers) instead of parallel hand-maintained copies.
- **Clean boundaries & lazy isolation:** Keep `packages/core` minimal and layered cleanly (`checkLayers`/`checkImports`), guard heavy optional code behind dynamic `import()`, avoid default-on flag creep (`MAX_DEFAULT_ON_FLAGS`), and leave zero dead exports (`checkDeadPassesAndExports`).
