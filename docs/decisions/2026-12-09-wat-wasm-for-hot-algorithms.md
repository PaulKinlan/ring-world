# Direct WAT-to-WASM authorized for hot algorithms

- Status: accepted
- Date: 2026-12-09
- Decided by: Paul (2026-12-08: approved writing `.wat` -> `.wasm` directly for hot algorithms wherever measurably faster than TypeScript)

## Context

Decision `2026-12-08-detmath-webassembly` and proposed toolchain record `2026-12-08-detmath-wasm-toolchain` established a zero-CI-toolchain pattern in `packages/detmath` using modular WebAssembly Text Format (`.wat`) compiled locally via `wat2wasm` (`wabt`, `/opt/homebrew/bin/wat2wasm`), with committed `.wasm` binaries and generated base64 `bytes.ts` modules. Profiling across `@arcward/noise` (`#1093`), `packages/render/src/digging` Surface Nets (`#1094`), and `packages/worldgen/src/terrain` height/erosion kernels (`#1096`) identified inner loops where hand-written WAT/WASM can cut CPU frame/generation cost significantly beyond TypeScript.

## Decision

Contributors may write direct `.wat` -> `.wasm` kernels for hot algorithms wherever profiling via `@arcward/perfkit` (`measureBudget`) demonstrates a clear speedup over TypeScript, following the `packages/detmath/wasm/build.ts` pattern:

1. **Sources and artifacts stay together (`AGENTS.md` Rule 5):** Commit the `.wat` source, the compiled `.wasm` binary, and the generated `bytes.ts` loader together, alongside a `build.ts --check` verification script so CI needs no native compiler installation.
2. **Synchronous size limit:** Modules instantiated synchronously on the main thread via `new WebAssembly.Module(bytes)` must remain `<= 4,096` bytes (split into multiple sub-4 KB modules if needed, matching `packages/detmath`). Worker-only async modules are exempt from the 4 KB limit.
3. **Retained TypeScript reference and runtime fallback:** Always retain the TypeScript reference implementation, verify bit-exact parity against it in tests, and fall back to TypeScript cleanly in environments that disallow dynamic `WebAssembly.Module` instantiation (such as Cloudflare `workerd` in `apps/collector`, see `#878`).
4. **Performance proof:** Include a `measureBudget` (`@arcward/perfkit`) benchmark comparison in the PR and session log showing the speedup over the TypeScript path.
5. **Strict boundaries:** Never add `.wat`/`.wasm` modules inside `packages/core` (contracts and pure types/small helpers only).

## Consequences

- Hot-path tasks (`#1093` `@arcward/noise` fBM/tile fill, `#1094` `render/digging` Surface Nets `32^3` mesher, `#1096` `worldgen/terrain` height/erosion) can ship direct WAT/WASM kernels immediately without introducing Rust/Clang/Emscripten into CI.
- `pnpm check` remains self-contained with zero new toolchain dependencies or external packages.
- `packages/core` stays pure TypeScript and `apps/collector` (`workerd`) stays protected by the TypeScript fallback requirement.
