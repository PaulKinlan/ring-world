# 38 — Advanced Chrome Capabilities Roadmap

Status: **approved roadmap** (Paul selected Bundles B, C, D + Crash Reporting & LoAF telemetry from Bundle A on 2026-12-10).

## Guiding principles

1. **Strictly progressive enhancement.** Every capability is feature-detected (`'yield' in (globalThis.scheduler ?? {})`, `adapter.features.has(...)`, `@supports (...)`, `'crashReport' in window`) so Safari, Firefox, and older Chromium releases degrade cleanly with zero polyfills and zero runtime errors.
2. **Zero cold-boot regression (`#4765`).** Interactive UX, media, and on-device AI modules load strictly on demand (0 B added to bare `/` entry chunks).
3. **Privacy & opt-out parity (`docs/design/32-telemetry-privacy.md`).** `window.crashReport` tags and extended LoAF attribution honor `arcward_telemetry=off` and `Sec-GPC: 1`, stay strictly low-cardinality, and strip any non-same-origin URLs.
4. **Measured GPU wins only (`docs/design/08-performance-and-observability.md`).** Every WebGPU extension change is benchmarked with paired Metal 3 runs before merging.

## Approved tracks & linked issues

### 1. Crash Reporting & LoAF Telemetry (`#4796`)
- **`window.crashReport` Key-Value API:** `apps/collector/src/headers.ts` already sends `Document-Policy: include-js-call-stacks-in-crash-reports` and `Reporting-Endpoints`. Attach bounded diagnostic keys (`ringClass`, `habitat`, `qualityTier`, `gpuVendor` (allowlisted group only), `mode`, `activeFlags`) via `window.crashReport` when available and telemetry is opted in.
- **LoAF (`long-animation-frame`) Attribution:** Capture `styleDuration`, `forcedStyleDuration`, and sanitized same-origin top script invoker/source metadata in `packages/obs/src/browser-sources.ts` so `/admin` separates HUD style/layout thrash from JS/worker overhead.

### 2. Scheduling, Hardware Tier, Network & Storage (`#4797`)
- **`scheduler.yield()`:** Upgrade `apps/web/src/skeleton/frame-yield.ts` to yield with inherited task priority before macrotask fallback, cutting INP and LoAF stalls during cold boot and class hot-swaps.
- **CPU Performance API (`navigator.cpuPerformance`, Chrome 152):** Record low-entropy hardware tier (`1..4`) in `@arcward/obs` and expose to the quality-tier heuristic (`#4603` companion; does not alter `#4603` bare `/` default without Paul's decision).
- **Speculation Rules API:** Progressive `<script type="speculationrules">` (`moderate` eagerness) for same-origin `/r/*` and `/w/*` navigation links.
- **Compression Dictionary Transport & OPFS `FileSystemSyncAccessHandle`:** Follow-up investigation for delta-compressed repeat deploys (`Use-As-Dictionary`) and zero-copy worker binary terrain tile caching in OPFS.

### 3. Next-Gen WebGPU Extensions (`#4798`)
- **WebGPU `subgroups` + `subgroup-size-control` (Chrome 144–152):** Zero-workgroup-memory, zero-barrier SIMD32 quarter-res bloom seed in `csResolve` (targeting the `41.5 MB` `gpu.post` DRAM floor) and parallel compute reductions.
- **WebGPU `TRANSIENT_ATTACHMENT` (Chrome 146):** Keep render-pass-local TBDR attachments strictly in Apple Silicon / mobile tile memory (`0` VRAM allocation and `0` DRAM writeback).
- **WebGPU `texture-formats-tier1` compact storage formats:** When `device.features.has('texture-formats-tier1')` and WGSL exposes `texture_formats_tier1`, RGB-only HDR compute intermediates (`BloomPyramid` mips, `ResolvePass` `bloomSeedOut`, `ReflectionProbe` octahedral mips, `SsrEngine` `wetOpaque`) switch from `rgba16float` (`8 B/px`) to `rg11b10ufloat` (`4 B/px`, clamped to `64512.0` so the 10-bit blue channel never overflows), `CloudShadowMap` switches from `rgba16float` to `rg16float` (`4 B/px`, bit-exact fp16 transmittance & optical depth), and `HifiTargets` + `AmbientPass` fuse direct `texture_storage_2d<r8unorm, write>` output inside `csTemporalBilateral` (eliminating `#r8StageBuf`, `csPackR8`, and `copyBufferToTexture`), with transparent baseline WebGPU fallback everywhere.
- **WebGPU `texture-compression-astc`, `uniform-buffer-standard-layout`, `texture-formats-tier1/2`, and `Immediates` (`setImmediateData()`, Chrome 150):** Negotiate ASTC alongside BC in `packages/render/src/device/device.ts` and evaluate immediate data for hot per-draw CDLOD tile constants.

### 4. Modern HUD & Accessibility (`#4799`)
- **CSS Anchor Positioning (`anchor-name`, `position-anchor`, `position-try-fallbacks`):** The goal is to keep HUD popovers and flyouts within the viewport without JS geometry polling. The HUD does not currently use anchor positioning; #6324 removed the unused launcher dock that implemented it.
- **`<dialog closedby="any">` & Invoker Commands (`command` / `commandfor`):** Declarative modal/popover wiring and native light-dismiss across Options Drawer, World Lab, and Controls Guide.
- **`@starting-style`, `content-visibility: auto`, `@container scroll-state()`, `text-box-trim`, `appearance: base-select`, `interestfor`, and `startViewTransition`:** Smooth GPU-composited transitions, skipped offscreen list layout, and styled native Ring Picker dropdowns (all honoring `prefers-reduced-motion`).
- **Accessibility:** CSS `contrast-color()` (`@supports`), `reading-flow` / `reading-order` matching visual HUD order across breakpoints, `focusgroup` declarative roving focus for HUD dock & toolbars, and `scroll-marker-group` tabs.

### 5. Immersion, Input & Media (`#4800`)
- **Keyboard Lock (`navigator.keyboard.lock(['Escape'])`):** Keeps quick `Esc` presses inside the game during Fullscreen + Pointer Lock while preserving browser hold-`Esc` exit.
- **Gamepad Haptics (`dual-rumble`):** Subtle, toggleable tactile feedback (honoring Reduced Motion) for craft boost, touchdown, thermal updrafts, and digging.
- **Document Picture-in-Picture (`documentPictureInPicture`):** Pop-out always-on-top Ring Map / Orrery / Telemetry window for dual-monitor setups.
- **WebCodecs (`VideoEncoder` + `AudioEncoder`):** 60 fps hardware-encoded flight clip capture from `OffscreenCanvas` + Web Audio.

### 6. WebMCP Alignment & Built-in On-Device AI (`#4801`)
- **WebMCP (`document.modelContext` + `navigator.modelContext`):** Support both resolvers in `apps/web/src/webmcp/boot.ts` as Chrome's 2026 WebMCP Origin Trial converges.
- **Built-in AI (`LanguageModel`, `Summarizer`, `Translator` — Gemini Nano):** 100% lazy, zero-cost, offline progressive enhancements for Expedition Journal summaries, natural-language Flight Copilot backed by Arcward's WebMCP tools, and on-device Field Guide translation (hidden when unsupported).

### Deferred (Held for Later)
- **Bundle A Security Headers** (`CSP` / Trusted Types / `Connection-Allowlist` / `Document-Isolation-Policy` / HTML Sanitizer API) — documented in the audit and held until explicitly prioritized. `Permissions-Policy` is no longer wholly deferred: `compute-pressure=(self)` ships for the automatic quality governor (`apps/collector/src/headers.ts`, 433ceae3a #5369); the rest of the policy stays held.
