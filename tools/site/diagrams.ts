// Hairline observatory-grade inline SVG artwork and engineering diagrams for Arcward Pages.

/** Geometric orbital crest matching the editorial wordmark. */
export function brandMarkSvg(): string {
  return `<svg class="brand-mark" viewBox="0 0 28 28" width="24" height="24" aria-hidden="true" focusable="false">
  <circle cx="14" cy="14" r="10.5" fill="none" stroke="rgba(125,211,252,0.38)" stroke-width="1.25" />
  <path d="M5.5 18.5 A11 11 0 0 1 20.8 6.4" fill="none" stroke="#e8b86d" stroke-width="2" stroke-linecap="round" />
  <circle cx="20.8" cy="6.4" r="2" fill="#e8b86d" />
</svg>`;
}

/** Bento preview diagram 01: orbital concentric compute & pipeline schematic. */
export function bentoArchSvg(): string {
  return `<svg class="bento-svg" viewBox="0 0 160 110" width="160" height="110" role="img" aria-label="Orbital pipeline geometry schematic">
  <title>Technical Architecture schematic</title>
  <g fill="none" stroke-linecap="round">
    <circle cx="80" cy="56" r="40" stroke="rgba(125,211,252,0.28)" stroke-width="1" stroke-dasharray="3 3" />
    <circle cx="80" cy="56" r="26" stroke="rgba(125,211,252,0.52)" stroke-width="1.2" />
    <ellipse cx="80" cy="56" rx="54" ry="18" transform="rotate(-16 80 56)" stroke="rgba(232,184,109,0.58)" stroke-width="1.1" />
    <line x1="20" y1="56" x2="140" y2="56" stroke="rgba(203,213,225,0.2)" stroke-width="0.9" />
    <line x1="80" y1="10" x2="80" y2="102" stroke="rgba(203,213,225,0.2)" stroke-width="0.9" />
    <circle cx="80" cy="56" r="5" fill="rgba(232,184,109,0.22)" stroke="#e8b86d" stroke-width="1.3" />
    <circle cx="116" cy="44" r="3" fill="#7dd3fc" />
    <circle cx="48" cy="70" r="2.5" fill="#e8b86d" />
  </g>
</svg>`;
}

/** Bento preview diagram 02: hill-climbing convergence and WASM break-even curves. */
export function bentoResearchSvg(): string {
  return `<svg class="bento-svg" viewBox="0 0 160 110" width="160" height="110" role="img" aria-label="Performance curves and break-even chart">
  <title>Benchmarks and LLM-WASM curves</title>
  <g fill="none" stroke-linecap="round" stroke-linejoin="round">
    <line x1="16" y1="88" x2="146" y2="88" stroke="rgba(203,213,225,0.24)" stroke-width="1" />
    <line x1="16" y1="20" x2="16" y2="88" stroke="rgba(203,213,225,0.24)" stroke-width="1" />
    <line x1="16" y1="54" x2="146" y2="54" stroke="rgba(203,213,225,0.12)" stroke-width="0.8" stroke-dasharray="2 3" />
    <polyline points="20,76 46,66 72,58 98,42 122,34 142,24" stroke="#7dd3fc" stroke-width="1.6" />
    <polyline points="20,30 48,46 76,56 106,68 142,78" stroke="#e8b86d" stroke-width="1.5" />
    <circle cx="74" cy="56" r="3.4" fill="#0b1120" stroke="#e8b86d" stroke-width="1.4" />
    <rect x="26" y="76" width="10" height="12" fill="rgba(125,211,252,0.18)" stroke="rgba(125,211,252,0.5)" stroke-width="0.9" />
    <rect x="44" y="68" width="10" height="20" fill="rgba(125,211,252,0.18)" stroke="rgba(125,211,252,0.5)" stroke-width="0.9" />
    <rect x="114" y="60" width="10" height="28" fill="rgba(232,184,109,0.2)" stroke="rgba(232,184,109,0.6)" stroke-width="0.9" />
    <rect x="130" y="48" width="10" height="40" fill="rgba(232,184,109,0.24)" stroke="rgba(232,184,109,0.7)" stroke-width="0.9" />
  </g>
</svg>`;
}

/** Bento preview diagram 03: arc elevation and decision timeline ticks. */
export function bentoDecisionsSvg(): string {
  return `<svg class="bento-svg" viewBox="0 0 160 110" width="160" height="110" role="img" aria-label="Orbital arc sightlines and milestone ticks">
  <title>Design decisions and changelog arc</title>
  <g fill="none" stroke-linecap="round">
    <path d="M 32 94 A 72 72 0 0 1 134 22" stroke="rgba(125,211,252,0.55)" stroke-width="1.5" />
    <path d="M 46 94 A 58 58 0 0 1 134 36" stroke="rgba(125,211,252,0.24)" stroke-width="1" stroke-dasharray="3 3" />
    <line x1="22" y1="88" x2="122" y2="26" stroke="#e8b86d" stroke-width="1.3" />
    <circle cx="58" cy="66" r="3" fill="#e8b86d" />
    <circle cx="84" cy="50" r="2.6" fill="#7dd3fc" />
    <circle cx="110" cy="34" r="3" fill="#e8b86d" />
    <path d="M 116 24 L 124 25 L 121 32" stroke="#e8b86d" stroke-width="1.2" />
  </g>
</svg>`;
}

/** Architecture diagram 1: 4-worker + AudioWorklet thread topology. */
export function workerTopologySvg(): string {
  return `<svg class="arch-diagram" viewBox="0 0 920 330" role="img" aria-label="Arcward 4-worker and AudioWorklet thread topology">
  <title>Arcward 4-Worker and AudioWorklet Thread Topology</title>
  <defs>
    <marker id="arrow-cyan" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 1 1 L 9 5 L 1 9 z" fill="#7dd3fc" />
    </marker>
    <marker id="arrow-amber" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
      <path d="M 1 1 L 9 5 L 1 9 z" fill="#e8b86d" />
    </marker>
  </defs>
  <rect x="1" y="1" width="918" height="328" rx="14" fill="#0b1120" stroke="rgba(203,213,225,0.16)" />

  <g font-family="ui-sans-serif, system-ui, -apple-system, sans-serif">
    <!-- Main Thread -->
    <rect x="34" y="34" width="210" height="106" rx="10" fill="#111a2e" stroke="rgba(232,184,109,0.5)" stroke-width="1.2" />
    <text x="50" y="60" fill="#e8b86d" font-size="11" font-weight="600" letter-spacing="1.2">MAIN THREAD (&lt; 2 MS)</text>
    <text x="50" y="84" fill="#eef2f8" font-size="15" font-weight="600">DOM, Input &amp; SPA Shell</text>
    <text x="50" y="106" fill="#9fb0c8" font-size="12">Pointer lock, accessible HUD,</text>
    <text x="50" y="124" fill="#9fb0c8" font-size="12">URL routing, channel wiring</text>

    <!-- Sim Worker -->
    <rect x="354" y="34" width="212" height="106" rx="10" fill="#111a2e" stroke="rgba(125,211,252,0.45)" stroke-width="1.2" />
    <text x="370" y="60" fill="#7dd3fc" font-size="11" font-weight="600" letter-spacing="1.2">SIM WORKER (&lt;= 2.0 MS)</text>
    <text x="370" y="84" fill="#eef2f8" font-size="15" font-weight="600">Fixed-Tick Local Server</text>
    <text x="370" y="106" fill="#9fb0c8" font-size="12">Physics, flight, fauna, ecology,</text>
    <text x="370" y="124" fill="#9fb0c8" font-size="12">edits &amp; local saves</text>

    <!-- Render Worker -->
    <rect x="674" y="34" width="212" height="106" rx="10" fill="#111a2e" stroke="rgba(232,184,109,0.5)" stroke-width="1.2" />
    <text x="690" y="60" fill="#e8b86d" font-size="11" font-weight="600" letter-spacing="1.2">RENDER WORKER (&lt;= 3 MS CPU)</text>
    <text x="690" y="84" fill="#eef2f8" font-size="15" font-weight="600">OffscreenCanvas WebGPU</text>
    <text x="690" y="106" fill="#9fb0c8" font-size="12">Prepass, Hi-Z, PBR terrain,</text>
    <text x="690" y="124" fill="#9fb0c8" font-size="12">froxels, TAAU &amp; post RCAS</text>

    <!-- Worldgen Pool -->
    <rect x="194" y="196" width="256" height="104" rx="10" fill="#111a2e" stroke="rgba(110,231,183,0.45)" stroke-width="1.2" />
    <text x="210" y="222" fill="#6ee7b7" font-size="11" font-weight="600" letter-spacing="1.2">WORLDGEN POOL (N WORKERS)</text>
    <text x="210" y="246" fill="#eef2f8" font-size="15" font-weight="600">Stateless Tile &amp; Mesh Jobs</text>
    <text x="210" y="268" fill="#9fb0c8" font-size="12">71 WASM kernels + OPFS packfile</text>
    <text x="210" y="286" fill="#9fb0c8" font-size="12">Zero-copy ArrayBuffer transfer</text>

    <!-- AudioWorklet -->
    <rect x="520" y="196" width="256" height="104" rx="10" fill="#111a2e" stroke="rgba(125,211,252,0.45)" stroke-width="1.2" />
    <text x="536" y="222" fill="#7dd3fc" font-size="11" font-weight="600" letter-spacing="1.2">AUDIOWORKLET THREAD</text>
    <text x="536" y="246" fill="#eef2f8" font-size="15" font-weight="600">128-Frame Procedural DSP</text>
    <text x="536" y="268" fill="#9fb0c8" font-size="12">41 GC-free WASM voice modules</text>
    <text x="536" y="286" fill="#9fb0c8" font-size="12">Never stalls behind GPU frames</text>

    <!-- Connections -->
    <line x1="244" y1="86" x2="348" y2="86" stroke="#e8b86d" stroke-width="1.5" marker-end="url(#arrow-amber)" />
    <text x="296" y="75" text-anchor="middle" fill="#b4c0d4" font-size="11">Input SAB</text>

    <line x1="566" y1="86" x2="668" y2="86" stroke="#e8b86d" stroke-width="1.5" marker-end="url(#arrow-amber)" />
    <text x="617" y="75" text-anchor="middle" fill="#b4c0d4" font-size="11">Pose SAB</text>

    <path d="M 412 140 L 348 192" stroke="#7dd3fc" stroke-width="1.4" fill="none" marker-end="url(#arrow-cyan)" />
    <text x="330" y="170" text-anchor="end" fill="#9fb0c8" font-size="11">Job Ports</text>

    <path d="M 450 232 L 736 144" stroke="#7dd3fc" stroke-width="1.4" stroke-dasharray="5 4" fill="none" marker-end="url(#arrow-cyan)" />
    <text x="618" y="182" text-anchor="middle" fill="#9fb0c8" font-size="11">Transferred Meshes</text>

    <path d="M 518 140 L 604 192" stroke="#7dd3fc" stroke-width="1.4" fill="none" marker-end="url(#arrow-cyan)" />
    <text x="598" y="164" fill="#9fb0c8" font-size="11">Audio Ring</text>
  </g>
</svg>`;
}

/** Architecture diagram 2: WebGPU forward+compute rendering pass sequence. */
export function webgpuPipelineSvg(): string {
  const stages: ReadonlyArray<{
    readonly order: string;
    readonly title: string;
    readonly detail: string;
    readonly accent: string;
  }> = [
    { order: '20–50', title: 'Prepare & CSM', detail: 'Sky LUTs · Shadows', accent: '#7dd3fc' },
    { order: '150', title: 'Prepass', detail: 'Rev-Z Depth · Motion', accent: '#7dd3fc' },
    { order: '155–160', title: 'Hi-Z & GTAO', detail: 'Occlusion Pyramid', accent: '#6ee7b7' },
    {
      order: '200–280',
      title: 'Opaque & Water',
      detail: 'Terrain · Trees · SSR',
      accent: '#e8b86d',
    },
    { order: '300–310', title: 'Volumetrics', detail: 'Froxels · 1/4 Clouds', accent: '#7dd3fc' },
    { order: '800', title: 'TAAU Reactive', detail: '0.67x–1.0x Upscale', accent: '#e8b86d' },
    { order: '850', title: 'Post RCAS', detail: 'Histogram · Grade', accent: '#e8b86d' },
  ];

  const boxes = stages
    .map((s, idx) => {
      const x = 18 + idx * 128;
      const arrow =
        idx < stages.length - 1
          ? `<line x1="${x + 116}" y1="86" x2="${x + 126}" y2="86" stroke="rgba(203,213,225,0.45)" stroke-width="1.4" />`
          : '';
      return `
    <g>
      <rect x="${x}" y="38" width="116" height="96" rx="9" fill="#111a2e" stroke="${s.accent}" stroke-opacity="0.45" stroke-width="1.2" />
      <text x="${x + 10}" y="58" fill="${s.accent}" font-size="10" font-weight="600" letter-spacing="0.8">ORDER ${s.order}</text>
      <text x="${x + 10}" y="84" fill="#eef2f8" font-size="13" font-weight="600">${s.title}</text>
      <text x="${x + 10}" y="106" fill="#9fb0c8" font-size="10.5">${s.detail}</text>
    </g>${arrow}`;
    })
    .join('');

  return `<svg class="arch-diagram" viewBox="0 0 920 176" role="img" aria-label="WebGPU frame pass sequence from Prepass through Post RCAS">
  <title>WebGPU Forward and Compute Pass Sequence</title>
  <rect x="1" y="1" width="918" height="174" rx="14" fill="#0b1120" stroke="rgba(203,213,225,0.16)" />
  <g font-family="ui-sans-serif, system-ui, -apple-system, sans-serif">
    <text x="20" y="24" fill="#9fb0c8" font-size="11" letter-spacing="1">RGBA16FLOAT HDR TARGETS · REVERSED-Z DEPTH32FLOAT · 8 MS LAPTOP / 12 MS RETINA GPU BUDGET</text>
    ${boxes}
    <text x="20" y="158" fill="#8a99b2" font-size="11">Single unified physical atmosphere lights terrain, clouds, water reflections, and the overhead arch.</text>
  </g>
</svg>`;
}

/** Architecture diagram 3: Tier 0 / Tier 1 / Tier 2 client-first edge layering. */
export function edgeTiersSvg(): string {
  return `<svg class="arch-diagram" viewBox="0 0 920 220" role="img" aria-label="Tier 0 Offline Client, Tier 1 Edge Persistence, and Tier 2 Durable Object Hibernation architecture">
  <title>Tier 0, Tier 1, and Tier 2 Client-First Edge Architecture</title>
  <rect x="1" y="1" width="918" height="218" rx="14" fill="#0b1120" stroke="rgba(203,213,225,0.16)" />
  <g font-family="ui-sans-serif, system-ui, -apple-system, sans-serif">
    <rect x="24" y="28" width="276" height="164" rx="10" fill="#111a2e" stroke="rgba(110,231,183,0.52)" stroke-width="1.3" />
    <text x="42" y="54" fill="#6ee7b7" font-size="11" font-weight="600" letter-spacing="1.1">TIER 0 · 100% OFFLINE CLIENT</text>
    <text x="42" y="78" fill="#eef2f8" font-size="15" font-weight="600">Solo Rings (/ &amp; /r/*)</text>
    <text x="42" y="102" fill="#9fb0c8" font-size="12">Zero server round-trips after boot.</text>
    <text x="42" y="122" fill="#9fb0c8" font-size="12">WebGPU + Worldgen + Sim + Audio,</text>
    <text x="42" y="142" fill="#9fb0c8" font-size="12">OPFS tile cache &amp; .arcward saves.</text>
    <text x="42" y="172" fill="#6ee7b7" font-size="11">Idle server cost: $0</text>

    <rect x="322" y="28" width="276" height="164" rx="10" fill="#111a2e" stroke="rgba(125,211,252,0.48)" stroke-width="1.3" />
    <text x="340" y="54" fill="#7dd3fc" font-size="11" font-weight="600" letter-spacing="1.1">TIER 1 · THIN EDGE PERSISTENCE</text>
    <text x="340" y="78" fill="#eef2f8" font-size="15" font-weight="600">Cloudflare Workers + D1 + R2</text>
    <text x="340" y="102" fill="#9fb0c8" font-size="12">Stateless async queues for shared</text>
    <text x="340" y="122" fill="#9fb0c8" font-size="12">ops, Ring of the Day surveys,</text>
    <text x="340" y="142" fill="#9fb0c8" font-size="12">echo-stone audio &amp; postcards.</text>
    <text x="340" y="172" fill="#7dd3fc" font-size="11">Zero boot-path blocking</text>

    <rect x="620" y="28" width="276" height="164" rx="10" fill="#111a2e" stroke="rgba(232,184,109,0.52)" stroke-width="1.3" />
    <text x="638" y="54" fill="#e8b86d" font-size="11" font-weight="600" letter-spacing="1.1">TIER 2 · REAL-TIME TRANSPORT</text>
    <text x="638" y="78" fill="#eef2f8" font-size="15" font-weight="600">DO Hibernation &amp; UDP Overlay</text>
    <text x="638" y="102" fill="#9fb0c8" font-size="12">Level-5 2,048 m RegionShardDOs</text>
    <text x="638" y="122" fill="#9fb0c8" font-size="12">hibernate when empty; 44 B binary</text>
    <text x="638" y="142" fill="#9fb0c8" font-size="12">PosePackets + optional WebRTC.</text>
    <text x="638" y="172" fill="#e8b86d" font-size="11">Spawned strictly on /w/* routes</text>

    <line x1="300" y1="110" x2="320" y2="110" stroke="#7dd3fc" stroke-width="1.6" />
    <line x1="598" y1="110" x2="618" y2="110" stroke="#e8b86d" stroke-width="1.6" />
  </g>
</svg>`;
}

/** Research diagram: LLM "When to WASM or Not" lifecycle cost & break-even curve. */
export function wasmLifecycleSvg(): string {
  return `<svg class="arch-diagram" viewBox="0 0 920 268" role="img" aria-label="Amortized WASM vs Pure TypeScript lifecycle cost and break-even call count diagram">
  <title>LLM When-to-WASM Lifecycle Cost and Break-Even Diagram</title>
  <rect x="1" y="1" width="918" height="266" rx="14" fill="#0b1120" stroke="rgba(203,213,225,0.16)" />
  <g font-family="ui-sans-serif, system-ui, -apple-system, sans-serif">
    <text x="28" y="34" fill="#e8b86d" font-size="11" font-weight="600" letter-spacing="1.1">TOTAL SESSION COST = T_COLD (FETCH + COMPILE + INIT) + N × T_CALL</text>

    <!-- Axes -->
    <line x1="68" y1="216" x2="540" y2="216" stroke="rgba(203,213,225,0.34)" stroke-width="1.2" />
    <line x1="68" y1="56" x2="68" y2="216" stroke="rgba(203,213,225,0.34)" stroke-width="1.2" />
    <text x="536" y="238" text-anchor="end" fill="#9fb0c8" font-size="11">Session Calls (N)</text>
    <text x="26" y="138" fill="#9fb0c8" font-size="11" transform="rotate(-90 26 138)" text-anchor="middle">Cumulative ms</text>

    <!-- Pure TS line (low cold start, steeper slope on dense SoA math) -->
    <line x1="68" y1="202" x2="520" y2="74" stroke="#7dd3fc" stroke-width="2" />
    <text x="412" y="92" fill="#7dd3fc" font-size="11.5" font-weight="600">Pure JS/TS (Dense SoA Math)</text>

    <!-- WASM line (higher cold intercept, shallow slope on dense SoA math) -->
    <line x1="68" y1="162" x2="520" y2="140" stroke="#e8b86d" stroke-width="2" />
    <text x="364" y="132" fill="#e8b86d" font-size="11.5" font-weight="600">WAT/WASM (&lt;= 4 KiB, 18×–55×)</text>

    <!-- Break-even intersection -->
    <line x1="244" y1="153" x2="244" y2="216" stroke="rgba(110,231,183,0.7)" stroke-width="1.2" stroke-dasharray="4 3" />
    <circle cx="244" cy="153" r="5" fill="#0b1120" stroke="#6ee7b7" stroke-width="2" />
    <text x="244" y="236" text-anchor="middle" fill="#6ee7b7" font-size="11.5" font-weight="600">N_amortize</text>

    <!-- Cold delta annotation -->
    <line x1="82" y1="162" x2="82" y2="202" stroke="#e8b86d" stroke-width="1.3" />
    <text x="92" y="186" fill="#e8b86d" font-size="11">T_cold_delta</text>

    <!-- Decision Panel on right -->
    <rect x="576" y="48" width="316" height="186" rx="10" fill="#111a2e" stroke="rgba(203,213,225,0.16)" />
    <text x="594" y="74" fill="#eef2f8" font-size="13" font-weight="600">Three-Bucket Verdict</text>

    <text x="594" y="102" fill="#e8b86d" font-size="11.5" font-weight="600">1. WAT_RECOMMENDED</text>
    <text x="594" y="118" fill="#9fb0c8" font-size="11">Dense SoA loops, 0 allocs, N_session &gt;&gt; N_amortize</text>

    <text x="594" y="148" fill="#6ee7b7" font-size="11.5" font-weight="600">2. ALGO_TS_FIRST</text>
    <text x="594" y="164" fill="#9fb0c8" font-size="11">Cache thrash, Map/Set keys, or JS tails dominate</text>

    <text x="594" y="194" fill="#7dd3fc" font-size="11.5" font-weight="600">3. PURE_TS (N_amortize = ∞)</text>
    <text x="594" y="210" fill="#9fb0c8" font-size="11">DOM, WebGPU/SAB host APIs, strings, scalar PRNG</text>
  </g>
</svg>`;
}
