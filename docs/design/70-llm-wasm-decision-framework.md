# 70 — An Objective LLM Decision Framework for WebAssembly vs. JavaScript/TypeScript

Status: **accepted engineering framework & Wave 38 implementation plan** (decision `2026-12-13-full-game-benchmark-coverage-and-wasm-lifecycle`)  
Related: `08-performance-and-observability.md`, `64-perf-dashboard-and-hill-climbing.md`, `docs/reviews/2026-12-13-wasm-residency-and-benchmark-coverage-audit.md`

---

## 1. Executive Hypothesis

**Hypothesis:** Autonomous coding LLMs can reliably decide *when to write WebAssembly, when to consolidate WebAssembly, and when to stay in (or optimize) JavaScript/TypeScript* — **if and only if** the decision is driven by a **full-lifecycle, machine-readable measurement framework** rather than steady-state microbenchmarks or intuition.

Today, LLMs systematically over-prescribe WebAssembly in web applications because of five structural blind spots in standard prompting and microbenchmarking workflows:

1. **Steady-state tunnel vision:** Agents compare warm loop throughput (`t_JS` vs `t_WASM` after 10,000 iterations) and ignore cold-start fixed costs: network transfer, base64-in-JS inflation, JS ESM parse/eval, base64 decode, `WebAssembly.Module` compilation, and `WebAssembly.Instance` instantiation.
2. **Memory-quantum & worker-fan-out blindness:** Every isolated WebAssembly module that declares its own `(memory ...)` reserves at least one `64 KiB` linear-memory page (often 4–96 pages for scratch buffers), and most module loaders keep that instance in a module-level singleton forever. In multi-worker web apps (e.g., `4×` compute workers + simulation + render + main + audio), a single `2.4 KiB` `.wasm` binary can silently pin **`36 MiB` of linear RAM** across threads.
3. **Bundler duplication blindness:** Inlining `.wasm` binaries as base64 string literals inside ES modules interacts poorly with multi-worker bundler sub-builds (e.g., Vite/Rolldown ES workers), duplicating the same base64 payload across many chunks and multiplying both network bytes and V8 JS parse time.
4. **Skipping `ALGO_TS_FIRST`:** When JS/TS code is slow due to cache thrashing, per-call object allocations, `Map`/`Set` string keys, or redundant recomputation, modern V8 TurboFan/Sparkplug often gets `5×–40×` faster from pure algorithmic TS fixes — with zero linear RAM overhead, zero marshaling boundary, and full tree-shaking.
5. **No structured feedback contract:** Without a single CLI tool returning a strict machine-readable verdict (`WAT_KEEP`, `WAT_CONSOLIDATE_SHARED_MODULE`, `ALGO_TS_FIRST`, `JS_WINS_REVERT`) backed by interleaved statistical gates, an LLM cannot verify its own choice or recognize when an existing WASM kernel should be merged or deleted.

This document specifies a **vendor-neutral 5-stage decision framework**, formalizes the **lifecycle cost & amortization equations**, validates the hypothesis against **real empirical telemetry from Arcward's 176-module production WebAssembly codebase**, and lays out the **10-task Wave 38 engineering plan** to cover every subsystem in pure JS/TS and WASM.

---

## 2. The Full-Lifecycle Cost & Amortization Model

Any comparison between a JavaScript/TypeScript implementation and a WebAssembly implementation MUST evaluate **total session cost** over $N$ expected invocations in a realistic user session, not just per-call steady-state latency.

### 2.1 Total Session Time Equations

For a candidate function or subsystem invoked $N$ times during a session (where $N = f_{\text{calls/s}} \cdot D_{\text{session}}$, e.g. $D_{\text{session}} = 300\text{ s}$ for a 5-minute interactive session):

$$
C_{\text{JS}}(N) = T_{\text{fetch,JS}} + T_{\text{parse,JS}} + N \cdot t_{\text{JS}}
$$

$$
C_{\text{WASM}}(N) = T_{\text{fetch,WASM+glue}} + T_{\text{parse,glue}} + T_{\text{decode}} + T_{\text{compile}} + T_{\text{instantiate}} + N \cdot (t_{\text{WASM}} + t_{\text{marshal}})
$$

Where:
- $T_{\text{fetch,WASM+glue}}$ accounts for **actual wire bytes shipped**, including base64 inflation ($\approx 1.33\times$ raw, $\approx 1.8\times$ gzipped in JS wrapper files) and any multi-worker bundler duplication factor $k_{\text{dup}}$ across chunks fetched during boot/session.
- $T_{\text{parse,glue}}$ is V8 ESM parse + bytecode compile time of the JS wrapper, base64 literal, and fallback code (note: when a pure-TS fallback is retained for restricted runtimes like `workerd`, the JS fallback bytes are *still* parsed unless dynamically split!).
- $T_{\text{decode}}$ is base64-to-`Uint8Array` decoding time (or `0` for streamed `.wasm` `WebAssembly.compileStreaming`).
- $T_{\text{compile}}$ is `WebAssembly.Module` compilation time (Liftoff baseline + background TurboFan tier-up).
- $T_{\text{instantiate}}$ is `WebAssembly.Instance` instantiation + memory zero-page reservation + JS typed-array view binding.
- $t_{\text{marshal}}$ is per-call JS $\leftrightarrow$ WASM boundary marshaling (copying arguments into linear memory, `.subarray().set()`, reading outputs back).

### 2.2 Amortized Break-Even Call Count ($N_{\text{amortize}}$)

Let $\Delta T_{\text{cold}} = (T_{\text{fetch,WASM+glue}} - T_{\text{fetch,JS}}) + T_{\text{parse,glue}} + T_{\text{decode}} + T_{\text{compile}} + T_{\text{instantiate}}$ be the net cold-start overhead (in ms), and let $\Delta t_{\text{call}} = t_{\text{JS}} - (t_{\text{WASM}} + t_{\text{marshal}})$ be the net per-call time saved (in ms).

- If $\Delta t_{\text{call}} \le 0$: WASM is **strictly negative ROI** ($N_{\text{amortize}} = \infty$) unless required by a non-speed correctness gate (§2.5).
- Otherwise, the **amortized break-even call count** is:

$$
N_{\text{amortize}} = \left\lceil \frac{\max(0,\ \Delta T_{\text{cold}})}{\Delta t_{\text{call}}} \right\rceil
$$

And the **time to break even** in wall-clock seconds is:

$$
\tau_{\text{break-even}} = \frac{N_{\text{amortize}}}{f_{\text{calls/s}}}
$$

**Decision rule:** If $N_{\text{amortize}} > N_{\text{session}}$ (or $\tau_{\text{break-even}} > 30\text{ s}$ for an interactive path that saves $< 0.05\text{ ms/frame}$), the WASM kernel **never pays back its own startup cost** within a typical user session and must be rejected (`JS_WINS_REVERT`) or consolidated into a shared module (`WAT_CONSOLIDATE_SHARED_MODULE`).

### 2.3 Multi-Thread Linear Memory Residency Model

Every WebAssembly module that defines its own linear memory allocates at least $P_{\text{initial}} \times 64\text{ KiB}$ per instance, and every independent JS execution context (main thread, dedicated Web Workers, AudioWorkletGlobalScope) holds its own `WebAssembly.Instance` unless explicitly disposed or sharing an imported `WebAssembly.Memory`:

$$
M_{\text{resident}} = T_{\text{threads}} \times P_{\text{initial}} \times 64\text{ KiB}
$$

$$
M_{\text{peak}} = T_{\text{threads}} \times P_{\text{max}} \times 64\text{ KiB} \quad (\infty \text{ / unbounded if } P_{\text{max}} \text{ omitted})
$$

Where $T_{\text{threads}}$ is the real runtime thread fan-out for the module's reachable bundle graph (e.g., on an 8-core desktop browser: `4× worldgen + 1× sim + 1× render = 6` threads; on a 4-core mobile browser: `1× worldgen + 1× sim + 1× render = 3` threads).

We compute **RAM-to-code bloat ratio** as:

$$
\rho_{\text{RAM/code}} = \frac{M_{\text{resident}}}{\text{rawWasmBytes}}
$$

And **memory-adjusted ROI** as saved CPU milliseconds per MiB of permanently pinned RAM (`savedMsPerSession / residentMiB`). A `230 B` module that pins `640 KiB` across threads ($\rho = 2{,}849\times$) or a `979 B` cold asset loader that pins `1.00 MiB` forever ($\rho = 1{,}071\times$) fails residency hygiene immediately.

### 2.4 Residency Lifecycle Taxonomy

Every `.wasm` module in a repository MUST be classified into one of five explicit residency classes:

| Residency Class | Lifecycle Semantics | Policy / Budget Guidance |
| --- | --- | --- |
| `eager-boot-resident` | Statically reachable from initial page/worker boot chunks; instantiated during cold load and cached in a module singleton forever. | **Strictest bar.** Must justify both `M_resident` and cold JS parse/fetch cost; `maxPages` MUST be bounded; zero top-level eager base64 decode on unused paths. |
| `lazy-resident` | Dynamically loaded on feature/biome/pass activation and kept in a module singleton for the rest of the session. | Must never appear in initial boot chunks; `maxPages` bounded; share linear memory across sibling kernels in the same pipeline. |
| `lazy-module-per-voice-instance` | `WebAssembly.Module` compiled once and cached; fresh `WebAssembly.Instance` created per active voice/entity and GC'd when the voice ends. | Acceptable for stateful DSP voices (e.g., `1` page = `64 KiB` per active voice) when active voice count is strictly capped. |
| `ephemeral/disposable` | Instantiated for a burst job (e.g., one-shot atlas bake, province prep, GLB parse) and explicitly released (`dispose()`) so its linear `ArrayBuffer` is GC-eligible immediately. | **Required default for any kernel with `P_initial >= 8` (`>= 512 KiB`) that runs intermittently** rather than every frame! |
| `shared-module-candidate` | Small sibling kernels in the same domain/worker that currently pay separate `64 KiB+` linear memories solely to stay under a per-module byte cap. | Consolidate onto a shared imported `WebAssembly.Memory` (or a single lazily-streamed async `.wasm` module off the main thread). |

### 2.5 Non-Speed Validity Gates (When WASM Wins Even Without Speedup)

Speed is not the only valid reason to ship WebAssembly. A module may still earn `WAT_KEEP` if it satisfies an explicit **correctness or portability gate**:
- **Cross-engine `0-ULP` bit-exact determinism:** Native JS `Math.sin` / `Math.cos` / `Math.exp` / `Math.pow` differ by 1–3 ULPs across V8 (Chrome), SpiderMonkey (Firefox), and JavaScriptCore (Safari). For deterministic procedural worlds where every client must generate identical terrain heights from a seed, a tiny `0-ULP` WASM math core (such as `@arcward/detmath`, `10.1 KiB` total across 4 modules) is justified on determinism alone — though it should still be pre-compiled once and transferred (`postMessage(WebAssembly.Module)`) across workers rather than re-parsed/re-compiled redundantly.

### 2.6 Fixed-Width `v128` SIMD vs. Relaxed SIMD & 3-Way Evaluation (`Pure JS/TS` vs. `Scalar WASM` vs. `Fixed-Width v128 SIMD`)

A two-way comparison (`Pure JS/TS` vs. `Scalar WASM`) systematically misclassifies data-parallel numeric kernels. Modern JS JITs (V8 TurboFan/Turboshaft, SpiderMonkey Ion, JSC FTL) compile tight scalar `Float32Array`/`Float64Array` loops to near-native scalar machine code, so a scalar WASM rewrite often delivers only **`1.2×–1.6×`** — failing the Stage 3 `>= 2.0×` gate — whereas **Fixed-Width 128-bit `v128` SIMD** (`f32x4`, `f64x2`, `i32x4`) exposes 2–4× lane-level hardware parallelism that JavaScript has no portable syntax to express. In practice, Fixed-Width `v128` SIMD is frequently the **exact inflection point** separating a marginal `1.3×` scalar WASM loop from a **`3×–6×` end-to-end win** over V8 TurboFan!

Every numeric WASM candidate MUST therefore run a **3-way evaluation**: `Pure JS/TS (ALGO_TS_FIRST)` -> `Scalar WASM` vs. `Fixed-Width v128 SIMD`.

| Execution Tier | Browser / Runtime Support | Cross-Arch Determinism (`arm64` NEON vs. `x86_64` SSE/AVX) | Typical Speedup vs. Optimized JS/TS | Policy in Deterministic Packages |
| --- | --- | --- | --- | --- |
| `Pure JS/TS` | Universal (incl. `workerd` / CSP-locked hosts) | Deterministic for IEEE-754 arithmetic; `Math.*` transcendentals vary 1–3 ULPs across engines | `1.0×` baseline | Always required as Stage 0 baseline and runtime fallback |
| `Scalar WASM` | Universal Baseline (WASM 1.0) | **Bit-exact `0-ULP` deterministic** | `1.2×–2.5×` (higher on 64-bit int/bitwise or `detmath` loops) | Allowed when `>= 3.0×` cold speedup or `0-ULP` determinism gate |
| `Fixed-Width v128 SIMD` (`0xfd 0x00..0xff`) | **Universal Baseline Widely Available** (Chrome 91+, Firefox 89+, Safari 16.4+, Node 16.4+) | **Bit-exact IEEE-754 deterministic** across ARM64 NEON and x86_64 SSE/AVX | **`3×–6×+`** on batch noise, LUTs, frustum culling, steering, and SoA geometry | **Explicitly ALLOWED** (preferred tier for data-parallel kernels) |
| `Relaxed SIMD` (`0xfd 0x100..0x114`) | Partial / non-Baseline (not shipped in Safari; enabled by default in Node 22+/V8) | **NON-DETERMINISTIC** (architecture-dependent FMA rounding, `trunc`/NaN saturation, `relaxed_min/max`, swizzle/laneselect) | Marginal over Fixed-Width `v128` | **STRICTLY BANNED** on deterministic packages (statically enforced by CI) |

#### Why Fixed-Width `v128` SIMD Is Safe & Deterministic

Fixed-Width 128-bit SIMD (`0xfd` followed by LEB128 sub-opcode `0x00..0xff`) is part of core WebAssembly 2.0:
- **Exact IEEE-754 arithmetic across architectures:** Every `f32x4.*` and `f64x2.*` instruction specifies exact single-operation IEEE-754 rounding, signed `-0.0` preservation, full subnormal (denormal) arithmetic with **no flush-to-zero (FTZ/DAZ)**, and deterministic `NaN` propagation — emitting identical bit patterns on Apple Silicon / ARM64 NEON and Intel/AMD x86_64 SSE/AVX.
- **Deterministic integer wraparound & saturation:** `i32x4.add`/`sub`/`mul` follow exact two's-complement wraparound with mod-32 shift masking, and `i32x4.trunc_sat_f32x4_s` saturates `NaN` to `0` and `±Infinity`/overflow to `[INT32_MIN, INT32_MAX]` identically on every CPU.
- **Proven in production across 8 Arcward kernels:** `packages/noise/wasm/{noise-tile,noise-warp}.wat`, `packages/worldgen/src/life/placement/wasm/pass2-batch/{pass2-noise-single,pass2-noise-dual}.wat`, `packages/render/src/atmosphere-hifi/wasm/luts-kernel.wat`, `packages/render/src/shadows/wasm/cascades-kernel.wat`, `packages/sim/src/fauna/wasm/fauna-kernel.wat`, and `packages/sim/src/presence/wasm/presence-kernel.wat` all use strictly Fixed-Width `v128` SIMD with `0` Relaxed SIMD opcodes.

#### Why Relaxed SIMD (`0xfd 0x100..0x114`) Is Strictly Banned on Deterministic Packages

The W3C Relaxed SIMD proposal deliberately permits CPU-dependent outputs to avoid extra instructions when lowering to NEON vs. SSE/AVX:
1. **FMA rounding divergence (`f32x4.relaxed_madd`, `f64x2.relaxed_madd`, `*_nmadd`, `0x105..0x108`):** ARM64 NEON and x86 FMA3 execute fused `fma(a, b, c)` (single rounding), whereas CPUs without FMA execute `round(a * b) + c` (double rounding). Even a 1-ULP difference compounds across multi-octave procedural noise, terrain carving, and deterministic simulation ticks.
2. **Truncation & NaN saturation divergence (`i32x4.relaxed_trunc_*`, `0x101..0x104`):** Out-of-range floats and `NaN` yield `INT32_MIN` (`0x80000000`) on x86 `cvttps2dq` vs. `0` / saturated bounds on ARM64 `fcvtzs`.
3. **Asymmetric / undefined lane semantics (`f32x4/f64x2.relaxed_min/max`, `i8x16.relaxed_swizzle`, `*_laneselect`, `relaxed_dot_*`):** Explicitly allow implementation-defined behavior on `NaN`, `-0.0`, out-of-range swizzle indices, and non-canonical lane masks.

Because modern V8 (Node 22+ / Chrome) validates Relaxed SIMD by default, **CI enforces the ban statically** in `tools/check/src/wasm-budget.ts`:
- Decodes every `.wasm` binary's Code section (id `10`) instruction stream (ignoring numeric/constant immediates to avoid false positives) AND scans sibling `.wat` sources (ignoring comments/strings).
- Strictly rejects any `0xfd 0x100..0x114` opcode or `*.relaxed_*` mnemonic across deterministic packages (`packages/core`, `packages/detmath`, `packages/noise`, `packages/worldgen`, `packages/sim`, `packages/light`, `packages/ringspec`, `packages/rng`), while explicitly allowing Fixed-Width `v128` SIMD (`0xfd 0x00..0xff`).

#### Required SIMD Testing Checklist (CI Gate: `tools/check/src/wasm-simd-fallback.test.ts`)

Every Fixed-Width `v128` SIMD kernel MUST pass three verification gates before merging:
1. **No-SIMD & restricted-host fallback gate:** Verify in an isolated child Node process that rejecting SIMD binaries (`WebAssembly.validate(bytes) === false`, `new WebAssembly.Module(bytes)` throwing `WebAssembly.CompileError`) cleanly activates the pure-TS fallback with zero crashes — while sibling scalar `.wasm` modules continue to compile. Use `node --no-experimental-wasm-simd` on engines exposing that V8 flag, or a child-process SIMD-rejecting `WebAssembly.Module`/`validate` shim on Node 22+/V8 (where Fixed-Width `v128` is permanently unflagged core WebAssembly 2.0). Verify bit-exact parity between the live SIMD path and the no-SIMD pure-TS fallback.
2. **Fixed-Width `v128` edge-case parity sweep (`Object.is` / IEEE-754 bit-exact):**
   - `-0.0` vs. `+0.0` preservation across `add`, `mul`, `neg`, `abs`, `min`, `max`.
   - `NaN` propagation in arithmetic, `sqrt(-1)`, and lane comparisons (`eq`/`lt`/`le`/`gt`/`ge` -> `0`; `ne` -> all-1s).
   - Subnormal preservation (`Number.MIN_VALUE`, `f32` `2**-149`, min-normal × `0.5`) proving zero FTZ/DAZ flushing.
   - `i32` two's-complement wraparound (`add`, `sub`, `mul`, mod-32 `shl`/`shr_u`) and deterministic `i32x4.trunc_sat_f32x4_s` clamping on `NaN` / `±Infinity`.
   - **`min`/`max` vs. `pmin`/`pmax` NaN and `-0.0` semantics:** `min`/`max` are symmetric (`Math.min`/`Math.max`, propagating `NaN` from either lane and ordering `-0.0 < +0.0`), whereas `pmin(a, b)` = `b < a ? b : a` and `pmax(a, b)` = `a < b ? b : a` are **asymmetric** and preserve operand `a` when `b` is `NaN` or on `(+0.0, -0.0)`. Pure-JS references MUST match whichever instruction the WAT kernel emits.
   - **Horizontal lane reduction order:** Floating-point addition is non-associative (e.g., `[1.0, 2^25, -2^25, 1.0]` in `f32` yields `1.0` under left-to-right `(((l0+l1)+l2)+l3)` vs. `0.0` under pairwise `(l0+l1)+(l2+l3)`). Deterministic SIMD kernels MUST match the exact reduction tree order of the JS reference.
3. **Cross-architecture parity (`arm64` NEON vs. `x86_64` SSE/AVX):** Run deterministic golden tests and CI checks on both ARM64 local developer machines and x86_64 CI runners to confirm `0-ULP` bit-exact output.

---

## 3. The 5-Stage LLM Decision Loop & Machine-Readable CLI Contract

To make this framework directly executable by **any LLM agent** (Claude, Gemini, Codex, or local models) without human hand-holding, the workflow is structured as a deterministic 5-stage pipeline behind a single CLI entrypoint (`pnpm bench --lifecycle --json`):

```mermaid
flowchart TD
    S0["Stage 0: Pure JS/TS Baseline Across ALL Subsystems (ALGO_TS_FIRST)"]
    S1["Stage 1: Static Workload-Shape, SIMD Tier & Determinism Classifier"]
    S2["Stage 2: Cold Load + Amortization + Thread-Residency Gate"]
    S3["Stage 3: 3-Way Paired ABBAABBA (JS vs Scalar WASM vs Fixed-Width v128 SIMD) + Edge Parity"]
    S4["Stage 4: Structured JSON Verdict + Commit Perf Ledger Update"]

    S0 -->|"Hotspot >= budget share; TS algo already optimized"| S1
    S0 -->|"Hotspot dominated by allocs / cache thrash / O(N^2)"| V_TS["Verdict: ALGO_TS_FIRST (optimize pure JS/TS first)"]
    S1 -->|"Host callbacks / DOM / JSON / strings / heap allocs"| V_TS
    S1 -->|"Relaxed SIMD (0xfd 0x100..0x114) in deterministic package"| V_BAN["CI Static Guard: REJECT Relaxed SIMD (use Fixed-Width v128)"]
    S1 -->|"Pure numeric / typed-array / Fixed-Width v128 SIMD / 0-ULP math"| S2
    S2 -->|"N_amortize > N_session OR negative net savings"| V_REV["Verdict: JS_WINS_REVERT (keep/return to pure JS/TS)"]
    S2 -->|"Multiple tiny sibling kernels fragmenting 64 KiB pages"| V_CON["Verdict: WAT_CONSOLIDATE_SHARED_MODULE"]
    S2 -->|"Bounded memory + fast break-even + clean residency"| S3
    S3 -->|"Scalar WASM 1.2x-1.6x on data-parallel loop"| S3_SIMD["Evaluate Fixed-Width v128 SIMD (f32x4 / f64x2 / i32x4)"]
    S3_SIMD --> S3
    S3 -->|"Parity / fallback fail OR IQR overlap OR < min speedup"| V_REV
    S3 -->|"Strict paired win + 0-ULP + no-SIMD fallback pass"| S4["Verdict: WAT_KEEP (append JSON receipt to ledger)"]
```

### Stage-by-Stage Rules

- **Stage 0 — Benchmark pure JS/TS FIRST across all subsystems:** Never start by writing `.wat`/Rust/C++. Measure the real subsystem in pure JS/TS (hot loop, allocations, cache hit rate, JS bundle parse/fetch). Apply algorithmic and data-layout optimizations in pure JS/TS first (`ALGO_TS_FIRST`: flat TypedArrays, integer keys, direct-mapped sliding-window caches, hoisted invariants, early-exits). Re-benchmark.
- **Stage 1 — Static workload-shape, SIMD tier & determinism classifier:** Reject WASM immediately if the inner loop invokes JS host callbacks, allocates JS objects/`Map`/`Set`/strings, manipulates DOM/CSS/JSON, or handles `< 0.25 ms` per batch with $< 0.05\text{ ms/frame}$ impact. Classify numeric candidates as **Scalar WASM** (branchy / `0-ULP` transcendental / 64-bit integer) vs. **Fixed-Width `v128` SIMD** (contiguous SoA / batch math / LUTs / frustum culling). **Reject Relaxed SIMD (`0xfd 0x100..0x114`)** statically on all deterministic packages (`tools/check/src/wasm-budget.ts`).
- **Stage 2 — Cold load, amortization & thread-residency gate:** Measure real cold `fetch` (raw + gz + duplication factor $k_{\text{dup}}$), JS parse (`vm.SourceTextModule`), base64 decode, `WebAssembly.Module` compile, `WebAssembly.Instance` instantiation, linear memory pages ($P_{\text{initial}}, P_{\text{max}}$), and worker fan-out ($T_{\text{threads}}$). Require:
  1. Explicit `maxPages` bound (`unboundedMemory === false`);
  2. `ephemeral/disposable` lifecycle if $P_{\text{initial}} \ge 8$ and call cadence is intermittent (non-per-frame);
  3. Break-even $N_{\text{amortize}} \le N_{\text{session}}$ (or documented non-speed `0-ULP` determinism gate);
  4. Shared linear memory / module consolidation if the domain already owns $\ge 3$ tiny sibling modules in the same worker thread.
- **Stage 3 — 3-way interleaved `ABBAABBA` (`Pure JS/TS` -> `Scalar WASM` vs. `Fixed-Width v128 SIMD`) + non-overlapping IQR + edge parity gate:** Run at least `8` interleaved pairs (`ABBAABBA`) comparing the *already-optimized* pure JS/TS baseline against Scalar WASM and — whenever the inner loop is vectorizable — **Fixed-Width `v128` SIMD** before accepting or rejecting WASM (a `1.3×` scalar WASM loop on a vectorizable batch frequently reaches `3×–6×` with `v128`!). Require `0-ULP` (or domain-declared numeric tolerance) parity including `-0.0`/`NaN`/subnormal/`pmin`/`pmax`/reduction-order edge cases, verified no-SIMD pure-TS fallback, paired majority wins (`> 50%`), non-overlapping interquartile range (`candidate.q3 < baseline.q1`), and `>= 2.0×` speedup (`>= 3.0×` for non-SIMD cold modules) unless exempt by `0-ULP` determinism.
- **Stage 4 — Machine-readable JSON verdict:** Emit a strict JSON payload consumable directly by an LLM tool call and persisted to the Commit Performance Ledger (recording `simdTier`: `"fixed-width-v128" | "scalar" | "none"` and `relaxedSimdOpcodes: []`):

```json
{
  "v": 2,
  "candidate": "worldgen/water/carve/carve-kernel",
  "package": "@arcward/worldgen",
  "verdict": "WAT_CONSOLIDATE_SHARED_MODULE",
  "determinismGate": false,
  "jsBaseline": {
    "medianMs": 12.40,
    "p95Ms": 13.10,
    "chunkGzipKiB": 14.2,
    "parseMs": 0.42
  },
  "wasmCandidate": {
    "rawBytes": 2431,
    "gzip9Bytes": 1296,
    "base64Bytes": 3244,
    "simdTier": "scalar",
    "relaxedSimdOpcodes": [],
    "distDuplicationFactor": 8,
    "coldDecodeMs": 0.006,
    "coldCompileMs": 0.036,
    "coldInstantiateMs": 0.019,
    "initialPages": 96,
    "maxPages": 512,
    "unboundedMemory": false,
    "residencyClass": "eager-boot-resident",
    "threadsDesktop": 6,
    "threadsMobile": 3,
    "residentDesktopMiB": 36.00,
    "residentMobileMiB": 18.00,
    "medianMs": 1.15,
    "p95Ms": 1.24
  },
  "amortization": {
    "speedupRatio": 10.78,
    "savedMsPerCall": 11.25,
    "expectedSessionCalls": 12,
    "nAmortize": 1,
    "ramToCodeRatio": 15528,
    "savedMsPerMiBResident": 3.75
  },
  "reasons": [
    "Strong compute speedup (10.78x) on province preparation, but pins 36.00 MiB across 6 threads (96 pages x 64 KiB x 6) despite intermittent invocation.",
    "Duplicated 8x in production dist bundles across worker sub-builds.",
    "Action: switch to ephemeral/disposable instance after province prep, restrict loading to worldgen workers, and deduplicate bundle chunk."
  ]
}
```

---

## 4. Empirical Case Study: Arcward's 176-Module Production Codebase

To test this framework against a real, large-scale WebGPU browser application — rather than synthetic toy benchmarks — we executed a full empirical audit on Arcward (`origin/main` `49f0dff4a`, Node `v26.8.2` V8 on `arm64`, 6 alternating forward/reverse fresh V8 isolates for WASM cold decode/compile/instantiate, 4 fresh isolates with `vm.SourceTextModule` for production JS ESM parse, and cryptographic SHA-256 + hidden sourcemap matching across all `990` built `apps/web/dist/assets/*.js` chunks). Full tables live in `docs/reviews/2026-12-13-wasm-residency-and-benchmark-coverage-audit.md`.

### 4.1 Headline Empirical Findings (All 176 `.wasm` Modules vs. Production JS Bundle)

| Metric | Measured Value | Key Takeaway |
| --- | ---: | --- |
| Checked-in `.wasm` modules across repo | **`176`** (`175` in `packages/`, `1` in `demos/`) | `161` shipped in `apps/web/dist`, **`14` dead/tree-shaken** in `packages/`, `1` demo-only |
| Total unique `.wasm` raw / gzip-9 / base64 bytes | **`504.1 KiB`** (`516,243 B`) / **`271.2 KiB`** / **`672.4 KiB`** | All `175` package modules pass the `<= 4,096 B` sync cap |
| Embedded WASM copies in `apps/web/dist/assets/*.js` | **`519`** blobs (`3.44×` duplication) | **`1,523.3 KiB` (`1.49 MiB`) pure wasted duplicate base64 JS** across Vite worker sub-builds |
| Duplicated JS `decodeBase64` / `B64_LUT` helpers | **`159 / 176`** loaders (`52` use `atob`) | `8` loaders decode base64 **eagerly at JS module top-level** |
| Cold V8 WASM decode + compile + instantiate (all `176`) | **`9.70 ms` total** (`0.052 ms` p50, `0.084 ms` p95) | V8 Liftoff compilation of `<= 4 KiB` WASM is **fast** (`0.072 ms` one-time engine init) |
| Cold V8 JS ESM parse (`990` built chunks, `20.15 MiB` raw / `7.49 MiB` gz) | **`246.5 ms` total** (**`112.6 ms`** boot worker CPU sum) | **JS parse + multi-worker duplication dominates WASM compile by >10×!** |
| Linear memory pages (single-instance sum, all `176`) | **`631` pages (`39.44 MiB`)** | **`92 / 176`** have **unbounded** `maxPages`; `65` use `memory.grow`; only `8` use SIMD (`v128`) |
| Estimated resident linear RAM (Desktop: `4×` worldgen + sim + render + main + audio) | **`126.19 MiB`** (**`103.75 MiB`** boot-reachable) | `packages/worldgen` alone = **`109.38 MiB` (`86.7%`)**; **`carve-kernel.wasm` alone = `36.00 MiB` (`28.5%`)** |
| Estimated resident linear RAM (Mobile: `1×` worldgen + sim + render + main + audio) | **`59.63 MiB`** | Severe memory pressure on mobile Safari/Chrome before WebGPU VRAM |
| Modules with explicit `dispose()` freeing linear RAM | **`1 / 176`** (`footsteps-kernel.wasm`) | `73` boot-path-resident + `83` lazy-resident singletons hold linear RAM forever |
| Current `.bench.ts` coverage across 21 workspaces | **`4` files in `3 / 21` workspaces (`14.3%`)** | `98.9%` of the repo's `972k` runtime TS LOC lacks `.bench.ts` coverage |

### 4.2 The Unintended Consequence of the `<= 4 KiB` + Zero-Import Rule

A major architectural insight from Arcward's data — directly relevant to browser WebAssembly best practices — is how **per-module size caps interact with memory residency**:

- To allow synchronous `new WebAssembly.Module(bytes)` on main threads and AudioWorklets without triggering Chrome's `4,096 B` synchronous compile limit, Arcward enforced `<= 4,096 B` per binary and `0` external imports.
- That constraint worked well for cold compile latency (`0.052 ms` median!), **but forced multi-stage numeric pipelines to split into many tiny modules — each forced to declare its own private `(memory ...)`** because importing a shared `WebAssembly.Memory` was disallowed!
- Concrete example: `packages/worldgen/src/life/placement/wasm/pass2-batch/` split one plant-placement pipeline into **4 separate `.wasm` files** (`pass2-prep-prov` `16 pg`, `pass2-noise-single` `13 pg`, `pass2-noise-dual` `13 pg`, `pass2-filter-emit` `8 pg`), pinning **`50` pages (`3.13 MiB`) × `4` worldgen workers = `12.50 MiB`** instead of sharing one reusable `16`-page scratch arena (`4.00 MiB` total — a **`68%` RAM reduction** with zero compute loss!).
- Similarly, cold one-shot kernels (`carve-kernel.wasm` `96 pg × 6 = 36.00 MiB`, `world-markings/atlas-kernel.wasm` `22 pg = 1.38 MiB`, `models/glb-wasm/glb-kernel.wasm` `979 B` code -> `16 pg = 1.00 MiB`, `inscriptions/atlas-kernel.wasm` `8 pg = 0.50 MiB`) pin `> 38 MiB` forever despite running only during cold province/asset setup.

### 4.3 Real Head-to-Head Evidence: Where Pure JS/TS Won vs. Where WASM Won

Arcward's paired `ABBAABBA` performance engineering logs (`docs/log/2026-12-12-perf-5376-hillclimb-iter-*.md`) provide textbook proof of **both sides** of the decision framework:

#### Case A — Pure JS/TS Algorithmic Wins (`ALGO_TS_FIRST`, zero new WASM)

| Subsystem | Problem Root Cause | Pure JS/TS Fix | Paired `ABBAABBA` Result | Why WASM Was Wrong First |
| --- | --- | --- | --- | --- |
| `sim/ecology` (`PR #5545`) | Redundant per-tick pose & 4-neighbor gradient recomputation | Exact-pose, cell-gradient, seed-bias & ring-invariant TS cache (`local-cache.ts`) | **`3.742 -> 0.089 µs` (`-97.62%`, `42×` stationary)**; **`3.626 -> 0.298 µs` (`-91.79%` moving)** | Memoization eliminated 97% of the work; an attempted JS loop rewrite inside `ecology/wasm` actually *regressed* (`0.028 -> 0.050 ms`) because V8 `TypedArray.prototype.set` uses native `memcpy`! |
| `worldgen/water/carve` (`PR #5524`) | 1-slot `pointSet` cache thrashed across `64 m` tile seams | Direct-mapped 16-slot `4×4` sliding-window TS block cache + empty-set fast exit | **`4.855 -> 0.352 ms` (`-92.8%`, `13.80×`)** seam carve; `ground.heightAt` **`5.43×`** faster | Object/cache lookup overhead dominated scalar arithmetic; single-point WASM was `SKIP` due to boundary marshaling. |
| `sim/fauna` (`PR #5535`) | Player-relative ground cache invalidated every tick at `>= 72 m/s` + full herd wipe on cell crossing | World-space `(nextS, nextU)` ground cache + incremental `3×3` herd window | **`181.18 -> 60.77 µs` (`-66.5%` at 150 m/s)**; `maxTick 449.2 -> 150.6 µs` | Host `ground.heightAt` calls (`184 -> 25.5/tick`) dominated `89%` of tick cost before inner steering math mattered. |
| `worldgen/caves` (`PR #5556`) | `${ix},${iu}` template-string `Map` keys + tuple/hit-object allocations + unnecessary callback probes on out-of-circle cells | Monomorphic packed numeric `Map<number>`, `[0.25, 0.75]` sub-cell pre-cull, and pooled zero-alloc hit slots | **`6.474 -> 4.023 µs` (`-37.86%` warm)**; **`386.4 -> 299.2 µs` (`-22.58%` cold 2 km)** | Host callbacks (`heightAt`, `sampleProvinceInto`) and JS object allocations dominated; pure-TS data-layout optimization won cleanly without touching WASM. |

#### Case B — Clear WebAssembly Wins (`WAT_KEEP`, `0-ULP` verified)

| Subsystem | Kernel & Size | Pure TS | WAT/WASM | Speedup | Break-Even & Rationale |
| --- | --- | ---: | ---: | ---: | --- |
| `worldgen/generators/overview-wasm` | `cylinder-overview-kernel.wasm` (`3,874 B`, `0` imports) | `203.5–405.0 ms` | `3.72–9.31 ms` | **`43.5×–54.7×`** | Pays back its `0.056 ms` compile cost in **`1` call** (`~395 ms` saved on first overview!). |
| `worldgen/telescope` | `telescope-base-kernel.wasm` (`3,656 B`, `0` imports) | `8.59 ms` | `0.365 ms` | **`23.5×`** | Pays back `0.060 ms` compile cost in **`1` call**. |
| `worldgen/terrain` | `scalar-kernel.wasm` (`3,508 B`) | `27.64 ms` (10k) | `1.575 ms` | **`17.55×`** | Per-frame hot capsule/height probe; adding a 36-slot octave grad cache inside WAT yielded another `2.08×` (`PR #5538`). |
| `worldgen/hull` | `hull-kernel.wasm` (`4,053 B`, `0` imports) | `2.81 ms` | `0.26 ms` | **`10.8×`** | Pays back compile cost in **`1` call** (`0-ULP` parity). |
| `sim/fauna/herd-wasm` | `herd-kernel.wasm` (`3,780 B`, `0` imports) | `0.277 ms` | `0.032 ms` | **`8.64×`** (`24.3×` steer) | 60 Hz inner loop; pays back compile cost in **`< 1` frame** (`~4 ms` saved/s). |
| `worldgen/features` | `walk-base5-kernel.wasm` (`3,823 B`, `0` imports) | `19.75 ms` | `12.18 ms` | **`1.62×` (`-38.3%`)** | Applied *only after* pure-TS `H1` cut `89.60 -> 48.00 ms` (`-46%`) first (`PR #5548`). |

#### Case C — Consolidation, Disposal, or Pure-TS Replacement Targets (`WAT_CONSOLIDATE_SHARED_MODULE` / `JS_WINS_REVERT`)

| Target | Empirical Issue Found in Audit | Recommended Action |
| --- | --- | --- |
| `worldgen/water/carve/wasm/carve-kernel.wasm` | `2,431 B` binary reserves **`96` pages (`6.0 MiB`) × `6` threads = `36.00 MiB`** forever; duplicated `8×` in dist | Make instance `ephemeral/disposable` after province prep, isolate from `sim`/`render` workers -> **reclaim `30–36 MiB` RAM**. |
| `worldgen/life/placement/wasm/pass2-batch/` (`4` kernels) | `50` pages (`3.13 MiB`) × `4` workers = **`12.50 MiB`** due to 4 separate private linear memories | Share a single bounded `WebAssembly.Memory` across the 4-stage pipeline -> **reclaim `~8.5 MiB` RAM**. |
| `worldgen/features/probe-wasm/probe-waterfall-kernel.wasm` | **`230 B`** bytecode reserves **`2` pages × `5` threads = `640 KiB`** (`2,849×` RAM/code bloat) | Benchmark pure-TS replacement (`JS_WINS_REVERT`) or fold into sibling `features-probe-kernel.wasm`. |
| `render/models/glb-wasm/glb-kernel.wasm`, `world-markings/atlas-kernel.wasm`, `inscriptions/atlas-kernel.wasm` | Cold one-shot asset/atlas builders holding **`16 + 22 + 8 = 46` pages (`2.88 MiB`)** permanently in render worker | Switch to `ephemeral/disposable` (or pure-TS for `979 B` GLB helper) -> **reclaim `2.88 MiB` RAM**. |
| `14` tree-shaken `packages/` `.wasm` modules | `0` chunks in `apps/web/dist` (e.g. `noise/*`, `worldgen/caves`, `sim/ecology`, `sim/survival`, `render/atmosphere/lut`, `audio/worklet/wind`) | Audit each: either wire where benchmark-justified or delete dead `.wat`/`.wasm`/`bytes.ts` maintenance burden. |
| `8` eager top-level base64 decoders + `159` copy-pasted decoders | Eager decode on module import + repeated `B64_LUT` JS boilerplate across chunks | Defer decode to lazy getter and share a single tree-shakeable `decodeBase64` helper (or `Uint8Array.fromBase64` with fallback). |

---

## 5. Wave 38 Full-Game Implementation Plan (10 Strictly Disjoint Tasks)

To operationalize this framework across **100% of Arcward's 21 workspaces** — putting **pure JS/TS subsystem benchmarking FIRST** so every single subsystem yields an objective JS/TS-vs-WASM decision table — Wave 38 shards the work into 10 strictly disjoint, immediately claimable tasks:

| # | Task Spec | Live Issue | Owned Scope | Pure JS/TS First + WASM Lifecycle Deliverable |
| --- | --- | --- | --- | --- |
| 1 | [`bench-wasm-js-lifecycle-harness`](../tasks/bench-wasm-js-lifecycle-harness.md) | `#5636` | `tools/bench/src/{lifecycle,auto-research,ledger,args,cli,index}` | Upgrade `wat-vs-ts.ts` + add `pnpm bench --lifecycle` measuring cold JS parse, WASM decode/compile/instantiate, linear pages × threads, duplication factor, `N_amortize`, and structured 4-verdict JSON into the Commit Perf Ledger. |
| 2 | [`bench-worldgen-suite`](../tasks/bench-worldgen-suite.md) | `#5637` | `packages/worldgen/src/**/*.bench.ts`, `package.json` | Pure-TS + WASM-vs-TS benchmark suite across terrain, water/carve, climate, features, caves, ecology, life/placement, overview, hull, telescope, transit (`71` WASMs + pure-TS stages). |
| 3 | [`bench-sim-suite`](../tasks/bench-sim-suite.md) | `#5638` | `packages/sim/src/**/*.bench.ts`, `package.json` | Pure-TS + WASM-vs-TS benchmark suite across all 23 sim systems (player, fauna, ecology, survival, soaring, craft, transit, weather-terminator, atlas, artifacts, building, presence, rim-ascender). |
| 4 | [`bench-audio-suite`](../tasks/bench-audio-suite.md) | `#5639` | `packages/audio/src/**/*.bench.ts`, `package.json` | Pure-TS + WASM DSP render-block (`128`-frame `2.67 ms` real-time quantum) + compile/residency benchmarks across all `41` AudioWorklet voices and soundscape mixers. |
| 5 | [`bench-render-cpu-suite`](../tasks/bench-render-cpu-suite.md) | `#5640` | `packages/render/src/**/*.bench.ts`, `package.json` | Pure-TS + WASM CPU `render.encode`, frustum culling, terrain/foliage/model geometry packing, atlas builders, and `29`-WASM residency scoreboard tied to Metal 3 GPU scoreboard. |
| 6 | [`bench-math-light-ringspec-suite`](../tasks/bench-math-light-ringspec-suite.md) | `#5641` | `packages/{detmath,noise,rng,light,ringspec,address,content}/` | Pure-TS baselines for zero-WASM foundation packages (`ringspec`, `address`, `content`, `rng`) + lifecycle/residency upgrades for `detmath`, `noise`, and `light`. |
| 7 | [`bench-platform-packages-suite`](../tasks/bench-platform-packages-suite.md) | `#5642` | `packages/{transport,input,obs,ui,capabilities}/` | Pure-TS subsystem benchmarks across `0`-WASM platform layers (`transport` framing/backpressure, `input` dispatch, `obs` histogram/ring-buffer overhead, `ui` HUD/layout pure-TS, `capabilities` registry/search). |
| 8 | [`bench-web-boot-parse-fetch`](../tasks/bench-web-boot-parse-fetch.md) | `#5643` | `apps/web/src/bench/{boot-lifecycle.*,wasm-residency-snapshot.ts}`, `package.json` | Production `dist` HTML/JS fetch/parse/eval profiler, worker cold-boot waterfall (`#5607`), OPFS/SW hit-vs-miss, SPA ring hop, and live multi-worker WASM residency snapshot. |
| 9 | [`bench-collector-edge-do-mcp`](../tasks/bench-collector-edge-do-mcp.md) | `#5644` | `apps/collector/src/**/*.bench.ts`, `package.json` | Pure-TS edge Worker benchmarks (`workerd` has no dynamic WASM!): cold router, CSP/header injection, D1 obs ingest/scrub, 44-byte Durable Object pose fan-out, and `/mcp` pure-TS worldgen. |
| 10 | [`perf-wasm-residency-and-consolidation`](../tasks/perf-wasm-residency-and-consolidation.md) | `#5645` | Top offending WASM kernels in `worldgen`, `render`, `sim`, `audio` | Concrete remediation: make `carve-kernel` (`36 MiB`) & cold render atlases/GLB loaders (`2.88 MiB`) disposable/bounded, consolidate `pass2-batch` (`12.5 MiB`) memory, remove eager top-level decoders (`6` shipped), and evaluate pure-TS replacement of low-ROI micro-kernels. |

---

## 6. Adoption Checklist for Any WebAssembly + LLM Engineering Team

Teams adopting this framework outside Arcward only need four lightweight components:

1. **A binary + bundle lifecycle scanner** (pure Node/JS, zero native deps) that parses WASM section headers (`memory` min/max pages, imports, exports, data segments) and Code-section `0xfd` opcodes (allowing deterministic Fixed-Width `v128` `0xfd 0x00..0xff` while banning Relaxed SIMD `0xfd 0x100..0x114` on deterministic packages), detects bundler base64 duplication across built chunks, maps runtime thread fan-out, and times cold decode/compile/instantiate alongside cold ESM JS parse (`vm.SourceTextModule`).
2. **A 3-way interleaved `ABBAABBA` statistical runner** (`Pure JS/TS` -> `Scalar WASM` vs. `Fixed-Width v128 SIMD`) requiring non-overlapping IQR and bit-exact (or tolerance-verified) parity against an already-optimized pure-JS/TS baseline.
3. **An automated SIMD fallback & edge-case parity gate** verifying clean pure-TS fallback when SIMD compilation is rejected (`CompileError`) plus bit-exact `Object.is` IEEE-754 parity on `-0.0`, `NaN`, subnormals, `i32` wraparound, `min`/`max` vs. `pmin`/`pmax`, and horizontal lane reduction order across ARM64 and x86_64.
4. **A strict 4-verdict JSON gate** (`WAT_KEEP`, `WAT_CONSOLIDATE_SHARED_MODULE`, `ALGO_TS_FIRST`, `JS_WINS_REVERT`) wired into CI and agent tool loops so every LLM optimization PR proves positive amortized session ROI and bounded multi-thread linear RAM before merging.
