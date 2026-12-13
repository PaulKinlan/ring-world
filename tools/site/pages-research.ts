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
    target: 'gpu.terrain Toroidal Clipmap (2429×1518)',
    track: 'GPU Metal 3',
    mechanism:
      '4-level amortized compute clipmap (<= 8 64×64 blocks/frame, 0.059 ms) + 2-texel fsClipmap; 17/17 parity',
    measured: '3.35 → 1.59 ms into-the-ground; 3.51 → 2.46 ms coastal',
    delta: '-52.5% / -30.1% (-44.2% DVFS)',
    verdict: 'KEEP',
  },
  {
    target: 'Bare / Cold-Boot Preload Graph',
    track: 'CPU Pure TS',
    mechanism: 'Compile-time virtual flag manifest (#5560) + Rolldown chunk consolidation (#5587)',
    measured: '159.6 kB → 110.7 kB gz (strictly under 115 kB ratchet)',
    delta: '-52.7 kB manifest / -30.6% net',
    verdict: 'KEEP',
  },
  {
    target: 'gpu.terrain (Retina 2429×1518)',
    track: 'GPU Metal 3',
    mechanism: 'H3+H4+H5 shader & pipeline specialization; 17/17 visual parity',
    measured: '3.947 → 3.042 ms (frame 7.15 → 5.88 ms)',
    delta: '-22.95% raw / -9.45% DVFS',
    verdict: 'KEEP',
  },
  {
    target: 'gpu.water (Retina 2429×1518)',
    track: 'GPU Metal 3',
    mechanism: 'Single-pipeline stride LOD + distance SSR/refract gates + season specialization',
    measured: '0.530 → 0.442 ms coastal; 0.428 → 0.343 ms canyon',
    delta: '-16.5% to -19.9%',
    verdict: 'KEEP',
  },
  {
    target: 'gpu.ambient GTAO (2560×1440)',
    track: 'GPU Metal 3',
    mechanism: 'Branchless slices==1 bypass + lock-free L1 temporal bilateral filter',
    measured: '0.207 → 0.185 ms lockstep; 0.895 → 0.875 ms orbit',
    delta: '-10.7% lockstep',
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
    target: 'worldgen/features (walk-probe)',
    track: 'CPU WAT/WASM',
    mechanism: 'Lazy gatherRegion + zero-import walk-base5-kernel.wasm (3,823 B, 0-ULP)',
    measured: '8.782 → 2.697 ms small cold; 13.13 → 6.44 ms warm',
    delta: '-69.3% / -50.9%',
    verdict: 'KEEP',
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
    steadyState: '17.51 → 0.34 ms (51.6×); O’Neill 203.5 → 3.72 ms (54.7×)',
    breakEven: '1 call',
    residency: '364 pages × 4 workers (91 MiB max)',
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
    steadyState: 'footsteps 128f: 146 → 13.4 µs (11.0×)',
    breakEven: '1 audio block (2.67 ms)',
    residency: '43 pages (2.69 MiB)',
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
              <span class="kpi-note">Down from 159.6 kB (&le; 115 kB ratchet; +0 B from docs)</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">WASM Kernel Fleet</span>
              <span class="kpi-value">176 mods</span>
              <span class="kpi-note">516.2 kB raw / 277.7 kB gz &middot; every binary &le; 4,096 B</span>
            </article>
            <article class="kpi-card">
              <span class="kpi-label">Linear Memory Footprint</span>
              <span class="kpi-value">39.75 MiB</span>
              <span class="kpi-note">636 initial 64 KiB pages (114.3+ MiB worst-case across pool)</span>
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
                Keeping every <span class="mono">.wasm</span> binary <span class="mono">&le; 4,096 B</span> unlocks synchronous <span class="mono">new WebAssembly.Module(bytes)</span> inside AudioWorklets — yet splitting a 516 kB numeric fleet into 176 modules exposed <strong>94 unbounded linear memories</strong>, now tracked and bounded with explicit page ceilings.
              </p>
            </article>
            <article class="panel">
              <h3>Wave 38 Empirical Suites &amp; Phone Benchmarks</h3>
              <p>
                Wave 38 expanded automated JS/TS vs. WASM suites across <span class="mono">sim</span>, <span class="mono">audio</span>, <span class="mono">render</span>, <span class="mono">math/light/ringspec</span>, and <span class="mono">collector</span> alongside Apple Metal 3 GPU checks. Compare your own hardware via the privacy-first (<span class="mono">k &ge; 5</span>) <a href="${escapeAttr(APP_ORIGIN)}/bench/phone/" target="_blank" rel="noopener noreferrer">device benchmark harness</a>.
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
