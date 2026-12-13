// Page renderer for Research, Benchmarks & LLM-WASM Framework (`docs/research/index.html`).
import { wasmLifecycleSvg } from './diagrams.ts';
import {
  APP_ORIGIN,
  escapeAttr,
  escapeHtml,
  REPO_URL,
  renderChapterHero,
  renderLayout,
} from './templates.ts';

interface HillClimbRow {
  readonly target: string;
  readonly track: 'GPU Metal 3' | 'CPU Pure TS' | 'CPU WAT/WASM';
  readonly mechanism: string;
  readonly measured: string;
  readonly delta: string;
  readonly verdict: 'KEEP' | 'REVERT';
}

const HILL_CLIMB_ROWS: readonly HillClimbRow[] = [
  {
    target: 'gpu.hero-landmarks (2560×1440)',
    track: 'GPU Metal 3',
    mechanism:
      'M1.5 PrepassPass participation + discard-free sharedColorPass TBDR coalescing (#5716)',
    measured: '2.566 → 0.064 ms p50 (0 standalone render passes)',
    delta: '-97.5%',
    verdict: 'KEEP',
  },
  {
    target: 'gpu.caves-lighting (2560×1440)',
    track: 'GPU Metal 3',
    mechanism: 'Uniform depth-gradient 1-tap composite.wgsl + bilateral edge fallback (#5714)',
    measured: '0.723 → 0.263 ms sky_shafts_1440p; 0.611 → 0.462 ms wall_mixed',
    delta: '-63.6% / -24.4%',
    verdict: 'KEEP',
  },
  {
    target: 'gpu.terrain Toroidal Clipmap (2429×1518)',
    track: 'GPU Metal 3',
    mechanism:
      '4-level amortized compute clipmap (<= 8 64×64 blocks/frame, 0.059 ms) + 2-texel fsClipmap; 17/17 parity',
    measured: '3.35 → 1.59 ms into-the-ground; 3.51 → 2.46 ms coastal',
    delta: '-52.5% / -30.1% (-44.2% DVFS)',
    verdict: 'KEEP',
  },
  {
    target: 'Bare / Cold-Boot & JS Waterfall',
    track: 'CPU Pure TS',
    mechanism: 'Virtual flag manifest (#5560) + Rolldown chunk trim + lazy bridges (#5607)',
    measured: '159.6 → 110.7 kB gz; cold-load JS URLs 329 → 67',
    delta: '-52.7 kB gz / -79.6% URLs',
    verdict: 'KEEP',
  },
  {
    target: 'worldgen/volume (v128 f64x2 SIMD)',
    track: 'CPU WAT/WASM',
    mechanism: 'Iter #10 fillPaddedVoxels/fillPaddedChunk f64x2 SIMD (3,333 B, mem 8/8, 0-ULP)',
    measured: '950.5 → 50.4 us fillPaddedChunk 34^3; 180.1 → 36.7 us voxels',
    delta: '-94.7% (18.86×) / -79.6%',
    verdict: 'KEEP',
  },
  {
    target: 'worldgen/climate & terrain (v128 SIMD)',
    track: 'CPU WAT/WASM',
    mechanism: 'Iter #7+#9 v128 hashY/f64x2 LUT + bounded linear memory (mem 4/4, 1/1)',
    measured: 'climate 1.760 → 0.784 ms; terrain L0 15.61 → 0.386 ms',
    delta: '-55.5% (2.24×) / 40.42×',
    verdict: 'KEEP',
  },
  {
    target: 'sim/fauna (192 boids + 72 herds)',
    track: 'CPU WAT/WASM',
    mechanism: 'Iter #8 32 m spatial hash, row-coalesced f64x2/i64x2 SIMD + fused steerAndAdvance',
    measured: 'WASM 48.49 → 37.09 us 8flocks; TS 91.01 → 63.00 us',
    delta: '-23.5% WASM / -30.8% TS',
    verdict: 'KEEP',
  },
  {
    target: 'sim/ecology (60 Hz tick)',
    track: 'CPU Pure TS',
    mechanism: 'ALGO_TS_FIRST: exact-pose, cell-gradient & ring-invariant local-cache.ts (0-ULP)',
    measured: '3.742 → 0.089 µs stationary; 3.626 → 0.298 µs moving',
    delta: '-97.6% / -91.8%',
    verdict: 'KEEP',
  },
  {
    target: 'worldgen/water/carve (64 m seams)',
    track: 'CPU Pure TS',
    mechanism: 'ALGO_TS_FIRST: direct-mapped 4×4 sliding-window point-cache.ts (0-ULP)',
    measured: '4.855 → 0.352 ms (2000× seam carvePoint)',
    delta: '-92.8% (13.8×)',
    verdict: 'KEEP',
  },
  {
    target: 'probe-waterfall & slow WASM wrappers',
    track: 'CPU Pure TS',
    mechanism: 'Wave 38 Design 70 audit: JS_WINS_REVERT where marshaling erases WASM gain',
    measured: 'probe-waterfall 2.5 us TS vs 2.8 us WASM (0.89×); -57.63 MiB steady RAM',
    delta: '0.89× (reverted -57.63 MiB)',
    verdict: 'REVERT',
  },
  {
    target: 'render/shadows (32 Metal 3 runs)',
    track: 'GPU Metal 3',
    mechanism: '3 uniform & div-free shadow projection hypotheses across ABBAABBA blocks',
    measured: 'Failed >= 2% + non-overlapping IQR gate',
    delta: 'Pareto frontier',
    verdict: 'REVERT',
  },
  {
    target: 'render/ambient (H1/H3/H4)',
    track: 'GPU Metal 3',
    mechanism: 'SIMT early-exit branches, subgroupAll collectives, and f16 tap dot products',
    measured: 'Regressed +1.1% to +8.3% on Metal 3 waves',
    delta: '+1.1% to +8.3%',
    verdict: 'REVERT',
  },
];

interface WasmDecisionRow {
  readonly subsystem: string;
  readonly mode: 'WAT_RECOMMENDED' | 'ALGO_TS_FIRST' | 'PURE_TS';
  readonly steadyState: string;
  readonly breakEven: string;
  readonly residency: string;
  readonly rationale: string;
}

const WASM_FRAMEWORK_ROWS: readonly WasmDecisionRow[] = [
  {
    subsystem: 'worldgen/generators (71 .wasm)',
    mode: 'WAT_RECOMMENDED',
    steadyState: '187.40× alpine-fjord; 176.60× O’Neill; terrain L0 40.42×',
    breakEven: '1 call',
    residency: '362 pages × worker pool',
    rationale: 'Dense SoA 65×65 height/hash loops with 0 heap allocations amortize on first tile.',
  },
  {
    subsystem: 'noise/wasm SIMD (3 .wasm)',
    mode: 'WAT_RECOMMENDED',
    steadyState: 'fbm2Tile 65×65: 3.19 → 0.071 ms (45.2× v128)',
    breakEven: '1 tile',
    residency: '11 pages × 6 threads (4.13 MiB)',
    rationale: 'Contiguous Float32/Float64 tiles exploit v128 SIMD with tiny 4.6 kB gz footprint.',
  },
  {
    subsystem: 'audio/worklets (41 .wasm)',
    mode: 'WAT_RECOMMENDED',
    steadyState: 'Ambience 3.95×; CaveReverb 14.35×; soundscape 1.69×',
    breakEven: '1 audio block (2.67 ms)',
    residency: 'Fixed small page tables (0 GC)',
    rationale:
      'Zero-GC linear voice tables guarantee glitch-free real-time AudioWorklet rendering.',
  },
  {
    subsystem: 'sim/ecology & water/carve',
    mode: 'ALGO_TS_FIRST',
    steadyState: '-97.6% ecology & -92.8% seam cache in pure TS',
    breakEven: 'Algorithm beat WASM',
    residency: '0 new WASM pages',
    rationale: 'Cache thrash, host callbacks, and Map/Set tails must be fixed before writing WAT.',
  },
  {
    subsystem: 'packages/rng & address',
    mode: 'PURE_TS',
    steadyState: 'Sub-ns TurboFan scalar PRNG & < 10 µs URL parse',
    breakEven: '∞ (JS/TS wins)',
    residency: '0 WASM pages',
    rationale: 'Scalar JS→WASM boundary crossings and UTF-8 string marshaling erase compute gain.',
  },
  {
    subsystem: 'transport, ui, obs & collector',
    mode: 'PURE_TS',
    steadyState: '< 0.05 ms SAB swap; 0.11 ms ui.update p50',
    breakEven: '∞ (host API bound)',
    residency: '0 WASM pages',
    rationale: 'DOM, WebGPU, Atomics/SAB, and Cloudflare workerd I/O live on host APIs.',
  },
];

/** Renders `docs/research/index.html`. */
export function renderResearchPage(): string {
  const hillClimbRowsHtml = HILL_CLIMB_ROWS.map((row) => {
    const tagClass = row.verdict === 'KEEP' ? 'tag tag-keep' : 'tag tag-revert';
    return `
                <tr>
                  <td><strong>${escapeHtml(row.target)}</strong></td>
                  <td><span class="mono">${escapeHtml(row.track)}</span></td>
                  <td>${escapeHtml(row.mechanism)}</td>
                  <td class="num">${escapeHtml(row.measured)}</td>
                  <td class="num"><strong>${escapeHtml(row.delta)}</strong></td>
                  <td><span class="${tagClass}">${escapeHtml(row.verdict)}</span></td>
                </tr>`;
  }).join('');

  const wasmRowsHtml = WASM_FRAMEWORK_ROWS.map((row) => {
    const tagClass =
      row.mode === 'WAT_RECOMMENDED'
        ? 'tag tag-wasm'
        : row.mode === 'ALGO_TS_FIRST'
          ? 'tag tag-keep'
          : 'tag tag-ts';
    return `
                <tr>
                  <td><strong>${escapeHtml(row.subsystem)}</strong></td>
                  <td><span class="${tagClass}">${escapeHtml(row.mode)}</span></td>
                  <td class="num">${escapeHtml(row.steadyState)}</td>
                  <td class="num">${escapeHtml(row.breakEven)}</td>
                  <td class="num">${escapeHtml(row.residency)}</td>
                  <td>${escapeHtml(row.rationale)}</td>
                </tr>`;
  }).join('');

  const bodyHtml = `${renderChapterHero({
    eyebrow: '02 / Performance Engineering & Research',
    title: 'Auto-research hill-climbing & when to WASM (or not)',
    lead: 'Every optimization in Arcward clears 0-ULP or pixel parity, interleaved ABBAABBA statistics against DVFS drift, and full lifecycle memory accounting — and we publish honest reverts alongside our wins.',
    imageSrc: '../site-assets/research-lattice.jpg',
    imageAlt:
      'Procedural golden terrain elevation wireframe transitioning into translucent cyan volumetric froxels and multi-resolution clipmap tiles on deep obsidian',
    actionsHtml: `<a class="btn btn-primary" href="${escapeAttr(APP_ORIGIN)}/bench/phone/" target="_blank" rel="noopener noreferrer">Run benchmark on your device &rarr;</a>
              <a class="btn btn-secondary" href="${escapeAttr(`${REPO_URL}/blob/main/docs/design/69-public-changelog-and-benchmarks.md`)}" target="_blank" rel="noopener noreferrer">Read Public Benchmarks Spec &rarr;</a>`,
  })}

      <section class="section">
        <div class="container">
          <div class="grid-4">
            <article class="kpi-card">
              <span class="kpi-label">60 fps Frame Budget</span>
              <span class="kpi-value">16.6 ms</span>
              <span class="kpi-note">8 ms GPU laptop / mobile &middot; 12 ms desktop / Retina</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Bare / Cold-Boot Gzip</span>
              <span class="kpi-value">110.7 kB</span>
              <span class="kpi-note">&minus;79.6% cold-load URLs (329 &rarr; 67) &middot; +0 B from docs</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">WASM Kernel Fleet</span>
              <span class="kpi-value">166 mods</span>
              <span class="kpi-note">493.1 kB raw / 269.6 kB gz &middot; every binary &le; 4,096 B</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Linear Memory Fleet</span>
              <span class="kpi-value">37.88 MiB</span>
              <span class="kpi-note">606 initial pages &middot; &minus;57.63 MiB steady RAM reclaimed</span>
            </article>
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Design 64 Auto-Research Engine</p>
              <h2>Verified hill-climbing scoreboard: real wins &amp; honest reverts</h2>
              <p class="lead">
                Contiguous AAAA&hellip;BBBB benchmarks lie under Apple Silicon thermal ramp and DVFS scaling. Our hill-climber runs interleaved <span class="mono">ABBAABBA</span> paired blocks with non-overlapping IQR gates (<span class="mono">cand Q3 &lt; base Q1</span>) and records failed ideas so agents never retry dead ends.
              </p>
            </div>
            <a class="btn btn-secondary" href="${escapeAttr(`${REPO_URL}/blob/main/docs/design/64-perf-dashboard-and-hill-climbing.md`)}" target="_blank" rel="noopener noreferrer">Design 64 Spec &rarr;</a>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Target Subsystem</th>
                  <th>Track</th>
                  <th>Hypothesis &amp; Mechanism</th>
                  <th>Measured (ABBAABBA)</th>
                  <th>Delta</th>
                  <th>Verdict</th>
                </tr>
              </thead>
              <tbody>${hillClimbRowsHtml}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section id="llm-wasm" class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Design 70 &middot; The LLM &ldquo;When to WASM or Not&rdquo; Framework</p>
              <h2>Measuring full lifecycle cost instead of micro-benchmark folklore</h2>
              <p class="lead">
                Coding agents systematically over-prescribe WebAssembly due to steady-state tunnel vision, worker memory-quantum fan-out, base64 bundler duplication, and skipping <span class="mono">ALGO_TS_FIRST</span>. Design 70 replaces intuition with a machine-readable contract (<span class="mono">WAT_KEEP</span>, <span class="mono">WAT_CONSOLIDATE_SHARED_MODULE</span>, <span class="mono">ALGO_TS_FIRST</span>, <span class="mono">JS_WINS_REVERT</span>).
              </p>
            </div>
            <a class="btn btn-secondary" href="${escapeAttr(`${REPO_URL}/blob/main/docs/design/70-llm-wasm-decision-framework.md`)}" target="_blank" rel="noopener noreferrer">Read Design 70 Spec &rarr;</a>
          </div>

          <div class="formula-box" role="region" aria-label="WASM lifecycle amortization formulas">
            <div><strong>Cold Overhead Delta:</strong> T_cold_delta = [T_fetch(wasm_gz) + T_decode + T_compile + T_init] &minus; [T_fetch(ts_gz) + T_js_parse_eval]</div>
            <div><strong>Break-Even Calls:</strong>    N_amortize = ceil(T_cold_delta / (T_ts_call &minus; T_wasm_call))  &nbsp;(or &infin; when T_ts_call &le; T_wasm_call)</div>
            <div><strong>Memory Residency:</strong>    ResidentLinearKiB = initialPages &times; 64 KiB &times; residentThreads &nbsp;(flagging unbounded memories without max)</div>
          </div>

          <div class="diagram-frame">${wasmLifecycleSvg()}</div>

          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Subsystem</th>
                  <th>Classification</th>
                  <th>Steady-State Evidence</th>
                  <th>Break-Even</th>
                  <th>Memory Residency</th>
                  <th>Engineering Rationale</th>
                </tr>
              </thead>
              <tbody>${wasmRowsHtml}
              </tbody>
            </table>
          </div>

          <div class="grid-3 mt-md">
            <article class="panel">
              <h3>Fixed-Width v128 SIMD vs. Relaxed SIMD (Design 70 &sect;2.6)</h3>
              <p>
                Every numeric hotspot runs a 3-way <span class="mono">ABBAABBA</span> comparison: <strong>Stage-0 Pure TS</strong> vs. <strong>Scalar WASM</strong> vs. <strong>Fixed-Width <span class="mono">v128</span> SIMD</strong>. Relaxed SIMD is explicitly banned so IEEE-754 rounding stays <strong>0-ULP identical</strong> across V8, SpiderMonkey, and JSC.
              </p>
            </article>
            <article class="panel">
              <h3>The Hidden Cost of the 4 KiB Sync Cap</h3>
              <p>
                Keeping every <span class="mono">.wasm</span> binary <span class="mono">&le; 4,096 B</span> unlocks synchronous <span class="mono">new WebAssembly.Module(bytes)</span> inside AudioWorklets — yet bundling across worker chunks caused a <strong>3.238&times;</strong> base64 duplication factor (<span class="mono">518</span> blobs for <span class="mono">160</span> hashes), now surfaced by our automated <span class="mono">dist/</span> scanner alongside <span class="mono">57</span> remaining unbounded linear memories.
              </p>
            </article>
            <article class="panel">
              <h3>Wave 38 Suites (10/10) &amp; Phone Benchmarks</h3>
              <p>
                Wave 38 completed automated JS/TS vs. WASM suites across <span class="mono">worldgen</span>, <span class="mono">sim</span>, <span class="mono">audio</span>, <span class="mono">render</span>, <span class="mono">math/light/ringspec</span>, <span class="mono">collector</span>, and <span class="mono">web</span> alongside Apple Metal 3 GPU checks. Compare your own hardware via the privacy-first (<span class="mono">k &ge; 5</span>) <a href="${escapeAttr(APP_ORIGIN)}/bench/phone/" target="_blank" rel="noopener noreferrer">device benchmark harness</a>.
              </p>
            </article>
          </div>
        </div>
      </section>`;

  return renderLayout({
    title: 'Benchmarks & LLM-WASM Framework — Arcward',
    description:
      'Design 64 ABBAABBA auto-research hill-climbing scoreboard with verified wins and honest reverts, plus Arcward’s LLM When-to-WASM lifecycle decision framework.',
    activeNav: 'research',
    depth: 1,
    canonicalSubpath: 'research/',
    ogImageFile: 'research-lattice.jpg',
    bodyHtml,
  });
}
