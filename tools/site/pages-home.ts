// Page renderers for the Homepage (`docs/index.html`) and Architecture (`docs/architecture/index.html`).
import {
  bentoArchSvg,
  bentoDecisionsSvg,
  bentoResearchSvg,
  edgeTiersSvg,
  webgpuPipelineSvg,
  workerTopologySvg,
} from './diagrams.ts';
import type { ChangelogEntry, DecisionsSummary, DesignDocEntry } from './parse-docs.ts';
import {
  APP_ORIGIN,
  escapeAttr,
  escapeHtml,
  REPO_URL,
  renderChapterHero,
  renderLayout,
} from './templates.ts';

interface HomePageInput {
  readonly decisions: DecisionsSummary;
  readonly designDocs: readonly DesignDocEntry[];
  readonly changelog: readonly ChangelogEntry[];
}

const FEATURED_DESIGN_NUMBERS = new Set([
  '01',
  '04',
  '14',
  '34',
  '64',
  '65',
  '66',
  '70',
  '71',
  '72',
  '73',
]);

const PLAYABLE_VISTAS: ReadonlyArray<{
  readonly tag: string;
  readonly title: string;
  readonly desc: string;
  readonly url: string;
  readonly cta: string;
}> = [
  {
    tag: 'SERENE DEFAULT',
    title: 'Lake Overlook at Golden Hour',
    desc: 'Stand above an inland sea while the sunlit orbital arch rises cleanly through thin atmospheric haze.',
    url: `${APP_ORIGIN}/r/delvor-furraszen/ba-bil/-2.5,1?look=15,-8&t=0.38`,
    cta: 'Open overlook',
  },
  {
    tag: 'DAILY SHARED RING',
    title: 'Ring of the Day',
    desc: 'Join everyone on a freshly seeded habitat for 24 hours, survey landmarks, and view shared postcards.',
    url: `${APP_ORIGIN}/day/today`,
    cta: 'Visit /day/today',
  },
  {
    tag: 'CLOSED HABITAT',
    title: "Parametric O'Neill Cylinder",
    desc: 'Look straight up through alternating land valleys and sunlit window strips toward distant end-cap mountains.',
    url: `${APP_ORIGIN}/?flags=oneill-cylinder`,
    cta: 'Enter cylinder',
  },
  {
    tag: 'LIVING RING',
    title: 'Seasons, Wildlife & Chorus',
    desc: 'Roam across shifting seasonal biomes with migrating sky flocks, ground herds, and spatial AudioWorklet sound.',
    url: `${APP_ORIGIN}/?flags=ecology,fauna`,
    cta: 'Explore wildlife',
  },
  {
    tag: 'FLIGHT & TERRAIN',
    title: 'Gliders, Craft & Digging',
    desc: 'Catch thermal updrafts across canyon walls, cruise oceans on a flycycle, or carve shelters into rock.',
    url: `${APP_ORIGIN}/?flags=craft,digging`,
    cta: 'Take flight',
  },
  {
    tag: 'LIVE TELEMETRY',
    title: 'Benchmark Your GPU',
    desc: 'Run the live WebGPU frame and cold-boot harness on your laptop or phone and compare against Metal 3 targets.',
    url: `${APP_ORIGIN}/bench/phone/`,
    cta: 'Run device benchmark',
  },
];

/** Renders `docs/index.html`. */
export function renderHomePage(input: HomePageInput): string {
  const featuredDesigns = input.designDocs.filter((d) => FEATURED_DESIGN_NUMBERS.has(d.number));
  const latestRelease = input.changelog[0];

  const vistaCards = PLAYABLE_VISTAS.map(
    (v) => `
            <a class="link-card" href="${escapeAttr(v.url)}" target="_blank" rel="noopener noreferrer">
              <div>
                <div class="card-meta"><span>${escapeHtml(v.tag)}</span></div>
                <h3>${escapeHtml(v.title)}</h3>
                <p>${escapeHtml(v.desc)}</p>
              </div>
              <span class="card-cta">${escapeHtml(v.cta)} &rarr;</span>
            </a>`,
  ).join('');

  const designCards = featuredDesigns
    .map(
      (doc) => `
            <a class="link-card" href="${escapeAttr(`${REPO_URL}/blob/main/docs/design/${doc.file}`)}" target="_blank" rel="noopener noreferrer">
              <div>
                <div class="card-meta">
                  <span class="mono">DESIGN ${escapeHtml(doc.number)}</span>
                  <span class="mono">${escapeHtml(doc.file)}</span>
                </div>
                <p>${escapeHtml(doc.topic)}</p>
              </div>
              <span class="card-cta">Read specification &rarr;</span>
            </a>`,
    )
    .join('');

  const latestHighlightHtml = latestRelease
    ? `
            <div class="panel">
              <div class="card-meta">
                <span>LATEST MILESTONE</span>
                <time class="num" datetime="${escapeAttr(latestRelease.date)}">${escapeHtml(latestRelease.date)}</time>
              </div>
              <h3>${escapeHtml(latestRelease.title)}</h3>
              <p>${escapeHtml(latestRelease.summary)}</p>
              <div class="hero-actions">
                <a class="btn btn-secondary" href="${escapeAttr(`${APP_ORIGIN}${latestRelease.tryUrl}`)}" target="_blank" rel="noopener noreferrer">${escapeHtml(latestRelease.tryLabel)} &rarr;</a>
                <a class="btn btn-ghost" href="./changelog/">Read full changelog &rarr;</a>
              </div>
            </div>`
    : '';

  const bodyHtml = `
      <section class="hero" aria-labelledby="hero-heading">
        <div class="hero-media">
          <img
            src="./site-assets/hero-ringworld.jpg"
            alt="Dawn vista from a coastal cliff inside an orbital ring habitat, looking toward a stone monolith and the lit planetary arch curving overhead into stars"
            width="1344"
            height="756"
            fetchpriority="high"
            decoding="async"
          />
        </div>
        <div class="container">
          <div class="hero-copy">
            <p class="eyebrow">Open-Source WebGPU Orbital Engine</p>
            <h1 id="hero-heading" class="hero-title">ARCWARD</h1>
            <p class="hero-subtitle">Procedural orbital rings in WebGPU</p>
            <p class="lead">
              Stand on spinning ring habitats and closed O&rsquo;Neill cylinders directly in your browser.
              Physically grounded optics, deterministic math across workers, and zero server round-trips.
            </p>
            <div class="hero-actions">
              <a class="btn btn-primary" href="${escapeAttr(APP_ORIGIN)}/" target="_blank" rel="noopener noreferrer">Launch on arcward.app &rarr;</a>
              <a class="btn btn-ghost" href="./architecture/">Explore the Architecture &rarr;</a>
            </div>
          </div>
        </div>
      </section>

      <section class="bento-band" aria-label="Core sections">
        <div class="container">
          <div class="bento-grid">
            <div class="bento-wrap">
              <a class="bento-card" href="./architecture/">
                <div class="bento-top">
                  <div>
                    <h2>Technical Architecture</h2>
                    <p class="bento-desc">
                      Four-worker topology, raw WebGPU forward+compute passes, and Tier 0/1/2 offline-first edge layering.
                    </p>
                  </div>
                  ${bentoArchSvg()}
                </div>
                <div class="bento-foot">
                  <span>01 / WebGPU Pipeline &middot; Worker Isolation</span>
                  <span>Explore &rarr;</span>
                </div>
              </a>
            </div>

            <div class="bento-wrap">
              <a class="bento-card" href="./research/">
                <div class="bento-top">
                  <div>
                    <h2>Benchmarks &amp; LLM-WASM</h2>
                    <p class="bento-desc">
                      Design 64 ABBAABBA hill-climbing scoreboard, honest reverts, and the lifecycle cost framework for WASM vs. TS.
                    </p>
                  </div>
                  ${bentoResearchSvg()}
                </div>
                <div class="bento-foot">
                  <span>02 / 60 fps Metal 3 &middot; v128 SIMD &middot; Waves 38&ndash;41</span>
                  <span>Read &rarr;</span>
                </div>
              </a>
            </div>

            <div class="bento-wrap">
              <a class="bento-card" href="./decisions/">
                <div class="bento-top">
                  <div>
                    <h2>Design Decisions &amp; Changelog</h2>
                    <p class="bento-desc">
                      Every accepted architectural choice recorded in the repo alongside plain-English player release notes.
                    </p>
                  </div>
                  ${bentoDecisionsSvg()}
                </div>
                <div class="bento-foot">
                  <span class="num">03 / ${escapeHtml(String(input.decisions.accepted.length))} Accepted Decisions &middot; Releases</span>
                  <span>Browse &rarr;</span>
                </div>
              </a>
            </div>
          </div>
        </div>
      </section>

      <section id="goals" class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Goals &amp; Philosophy</p>
              <h2>Quiet wonder, grounded in orbital physics</h2>
              <p class="lead">
                Every pixel on the horizon obeys the same equations as the terrain beneath your boots — no painted skyboxes, no intrusive HUD clutter, and no mandatory server backend.
              </p>
            </div>
          </div>
          <div class="grid-4">
            <article class="panel">
              <p class="eyebrow">01 / Physics</p>
              <h3>Exact Spin Geometry</h3>
              <p>
                From 1,000 km Bishop rings to 153-million-km great rings, gravity, arch elevation
                <span class="mono">phi/2</span>, atmospheric scale height, and rise <span class="mono">d&sup2;/(2r)</span> derive from one <span class="mono">RingSpec</span>.
              </p>
            </article>
            <article class="panel">
              <p class="eyebrow">02 / Determinism</p>
              <h3>One World Function</h3>
              <p>
                <span class="mono">f(seed, position, detail)</span> evaluates identically across V8, SpiderMonkey, and JSC using 0-ULP math so every ridge on the overhead arch can be walked to.
              </p>
            </article>
            <article class="panel">
              <p class="eyebrow">03 / Client-First</p>
              <h3>100% Offline Core</h3>
              <p>
                Solo exploration, procedural AudioWorklet soundscapes, digging, flight, and portable
                <span class="mono">.arcward</span> saves run locally inside browser threads with $0 idle server cost.
              </p>
            </article>
            <article class="panel">
              <p class="eyebrow">04 / Restraint</p>
              <h3>Quiet Discovery Loop</h3>
              <p>
                Ancient monoliths, builders&rsquo; inscriptions, migrating fauna, and shifting seasons invite unhurried exploration rather than arcade telemetry overload.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Step Onto the Ring</p>
              <h2>Playable worlds &amp; live modes on arcward.app</h2>
              <p class="lead">
                Every location, orbital class, and time of day is a clean shareable URL — launch straight into a curated vista or run the live WebGPU benchmark on your hardware.
              </p>
            </div>
          </div>
          <div class="grid-3">${vistaCards}
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Shipped Milestones Live on main</p>
              <h2>Waves 38&ndash;41: Performance, Living Diversity &amp; Lean Tooling</h2>
              <p class="lead">
                Four completed engineering waves shipped across WebGPU rendering, deterministic CPU/WASM kernels, procedural flora/fauna, and zero-dependency build infrastructure.
              </p>
            </div>
            <a class="btn btn-secondary" href="./research/">Full Benchmarks &amp; Scoreboard &rarr;</a>
          </div>
          <div class="grid-4">
            <article class="panel">
              <p class="eyebrow">Wave 38 &middot; 10/10</p>
              <h3>WASM Lifecycle &amp; v128 SIMD</h3>
              <p>
                Audited 166 kernels (<span class="mono">187.40&times;</span> alpine-fjord &amp; <span class="mono">176.60&times;</span> O&rsquo;Neill down to <span class="mono">0.89&times;</span> reverts), flagged <span class="mono">3.238&times;</span> bundler duplication, reclaimed <strong>57.63 MiB</strong> RAM, and landed <span class="mono">v128</span> SIMD up to <strong>18.86&times;</strong> with 0 Relaxed SIMD.
              </p>
            </article>
            <article class="panel">
              <p class="eyebrow">Wave 39 &middot; 3/3</p>
              <h3>Nano Banana 3 PBR Pipeline</h3>
              <p>
                Generated 6 alien PBR terrain surfaces with active-province streaming (&gt;60% smaller payloads) and 5 fauna UV normal/metallic-roughness skins paired with Meshopt GLBs.
              </p>
            </article>
            <article class="panel">
              <p class="eyebrow">Wave 40 &middot; 8/8 + #5744</p>
              <h3>Living Ring Uniqueness</h3>
              <p>
                Shipped modular spline-kit creatures, 5 alien canopy archetypes + 4 frond cards across 19 surfaces, Serenity Director (&le; 2 active passes, 8 micro-ecologies in <span class="mono">0.206 ms</span>), and diegetic Horizon Pull + Field Guide.
              </p>
            </article>
            <article class="panel">
              <p class="eyebrow">Wave 41 &middot; 5/5 + GPU</p>
              <h3>Zero-Dep Build &amp; M3 Budgets</h3>
              <p>
                <strong>0 third-party runtime deps</strong> (<span class="mono">yaml</span>, <span class="mono">turbo</span>, <span class="mono">@cloudflare/vite-plugin</span> deleted; <span class="mono">760 KiB</span> DAG cache, <span class="mono">41 ms</span> dev boot, <span class="mono">168 KiB</span> GVS), <span class="mono">HeroLandmarks</span> <strong>0.064 ms</strong> (&minus;97.5%), <span class="mono">CavesLighting</span> <strong>0.263 ms</strong> (&minus;63.6%), &minus;79.6% cold-load URLs.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Living Engineering Record</p>
              <h2>Canonical blueprints &amp; latest milestone</h2>
              <p class="lead">
                Parsed straight from <span class="mono">docs/design/README.md</span> and <span class="mono">docs/decisions/</span> so this homepage stays anchored to the repository.
              </p>
            </div>
            <a class="btn btn-secondary" href="./research/">LLM-WASM &amp; Benchmarks &rarr;</a>
          </div>
          ${latestHighlightHtml}
          <div class="grid-2 mt-md">${designCards}
          </div>
        </div>
      </section>`;

  return renderLayout({
    title: 'Arcward — Procedural Orbital Rings in WebGPU',
    description:
      'Open-source WebGPU procedural engine for spinning orbital rings and closed O’Neill habitats — architecture, Design 64 hill-climbing benchmarks, LLM-WASM framework, and design decisions.',
    activeNav: 'home',
    depth: 0,
    canonicalSubpath: '',
    ogImageFile: 'hero-ringworld.jpg',
    bodyHtml,
  });
}

/** Renders `docs/architecture/index.html`. */
export function renderArchitecturePage(designDocs: readonly DesignDocEntry[]): string {
  const archDocs = designDocs.filter((d) =>
    ['01', '04', '05', '14', '34', '65', '66', '68', '70', '71', '72', '73'].includes(d.number),
  );
  const archLinks = archDocs
    .map(
      (doc) => `
            <a class="link-card" href="${escapeAttr(`${REPO_URL}/blob/main/docs/design/${doc.file}`)}" target="_blank" rel="noopener noreferrer">
              <div>
                <div class="card-meta"><span class="mono">DESIGN ${escapeHtml(doc.number)}</span></div>
                <p>${escapeHtml(doc.topic)}</p>
              </div>
              <span class="card-cta">Open ${escapeHtml(doc.file)} &rarr;</span>
            </a>`,
    )
    .join('');

  const bodyHtml = `${renderChapterHero({
    eyebrow: '01 / Technical Architecture',
    title: 'Built like a distributed simulator inside one browser tab',
    lead: 'Arcward separates DOM input, fixed-tick simulation, stateless worldgen workers, raw WebGPU rendering, and 128-frame procedural audio so the main thread stays under 2 ms and solo exploration never touches a server.',
    imageSrc: '../site-assets/architecture-plate.jpg',
    imageAlt:
      'Observatory cutaway technical illustration of a spinning orbital habitat showing atmospheric scattering bands, terrain silhouettes, and orbital geometry sightlines',
    actionsHtml: `<a class="btn btn-primary" href="${escapeAttr(APP_ORIGIN)}/" target="_blank" rel="noopener noreferrer">Launch on arcward.app &rarr;</a>
              <a class="btn btn-secondary" href="../research/">Read Performance Research &rarr;</a>`,
  })}

      <section class="section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Physics &amp; Scale (Design 01)</p>
              <h2>Four orbital classes from one parametric RingSpec</h2>
              <p class="lead">
                Every physical number in Arcward derives from spin speed <span class="mono">v = sqrt(g &middot; r)</span>, rotation period <span class="mono">T = 2&pi;r / v</span>, rim height <span class="mono">&ge; 12 H</span>, and forward rise <span class="mono">d&sup2; / (2r)</span> at 1 g.
              </p>
            </div>
          </div>
          <div class="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Ring Class (1 g)</th>
                  <th>Radius</th>
                  <th>Width</th>
                  <th>Spin Speed</th>
                  <th>Rotation Period</th>
                  <th>Surface Area</th>
                  <th>Rise @ 100 km</th>
                  <th>Overhead Arch</th>
                </tr>
              </thead>
              <tbody>
                <tr>
                  <td><strong>Great Ring</strong></td>
                  <td class="num">153,000,000 km</td>
                  <td class="num">1,600,000 km</td>
                  <td class="num">1,225 km/s</td>
                  <td class="num">9.1 days</td>
                  <td class="num">3,000,000 Earths</td>
                  <td class="num">3 cm</td>
                  <td class="num">0.3&deg;</td>
                </tr>
                <tr>
                  <td><strong>Orbital Habitat</strong></td>
                  <td class="num">1,860,000 km</td>
                  <td class="num">6,000 km</td>
                  <td class="num">135 km/s</td>
                  <td class="num">24 hours</td>
                  <td class="num">137 Earths</td>
                  <td class="num">2.7 m</td>
                  <td class="num">0.1&deg;</td>
                </tr>
                <tr>
                  <td><strong>Small Ring</strong></td>
                  <td class="num">5,000 km</td>
                  <td class="num">320 km</td>
                  <td class="num">7.0 km/s</td>
                  <td class="num">75 minutes</td>
                  <td class="num">2% of Earth</td>
                  <td class="num">1.0 km</td>
                  <td class="num">1.8&deg;</td>
                </tr>
                <tr>
                  <td><strong>Bishop Ring</strong></td>
                  <td class="num">1,000 km</td>
                  <td class="num">500 km</td>
                  <td class="num">3.13 km/s</td>
                  <td class="num">33.4 minutes</td>
                  <td class="num">0.6% of Earth</td>
                  <td class="num">5.0 km</td>
                  <td class="num">14.0&deg;</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Threads &amp; Isolation (Design 14)</p>
              <h2>Four-worker + AudioWorklet topology</h2>
              <p class="lead">
                Cross-origin isolation (<span class="mono">COOP: same-origin</span>, <span class="mono">COEP: require-corp</span>) unlocks lock-free <span class="mono">SharedArrayBuffer</span> camera and input snapshots with automatic MessagePort fallback.
              </p>
            </div>
          </div>
          <div class="diagram-frame">${workerTopologySvg()}</div>
          <div class="grid-3">
            <article class="panel">
              <h3>SharedArrayBuffer Snapshots</h3>
              <p>Single-writer, multi-reader camera poses, input states, and audio rings coordinated via <span class="mono">Atomics</span> so the main thread never blocks.</p>
            </article>
            <article class="panel">
              <h3>Zero-Copy Mesh Transfers</h3>
              <p>Worldgen workers pack terrain clipmaps, cave meshes, and plant buffers into transferable <span class="mono">ArrayBuffer</span>s sent straight to the Render Worker.</p>
            </article>
            <article class="panel">
              <h3>Server-Shaped Local Sim</h3>
              <p>Every solo session talks to its in-browser Sim Worker over <span class="mono">@arcward/transport</span> — the same seam used for shared <span class="mono">/w/*</span> worlds.</p>
            </article>
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">WebGPU Pipeline (Design 34 &amp; 66)</p>
              <h2>Forward + compute HDR frame graph</h2>
              <p class="lead">
                A unified physical atmosphere (transmittance, multi-scattering, sky-view LUTs, and 3D aerial-perspective froxels) lights terrain, clouds, water reflections, and the orbital arch within 8 ms laptop and 12 ms Retina GPU budgets.
              </p>
            </div>
          </div>
          <div class="diagram-frame">${webgpuPipelineSvg()}</div>
          <div class="grid-3">
            <article class="panel">
              <h3>Depth Prepass, Hi-Z &amp; TAAU Reactive</h3>
              <p>
                Reversed-Z <span class="mono">depth32float</span> prepass feeds a compute Hi-Z occlusion pyramid so hidden terrain tiles and foliage submit zero fragment work. Dynamic internal scale (<span class="mono">0.67&times;&ndash;1.0&times;</span>) resolves via reactive TAAU and RCAS sharpening.
              </p>
            </article>
            <article class="panel">
              <h3>Toroidal Terrain Material Clipmap</h3>
              <p>
                A 4-level amortized compute clipmap bakes PBR surface albedo, roughness, and octahedral normals into <span class="mono">&le; 8</span> dirty <span class="mono">64&times;64</span> blocks/frame (<span class="mono">0.059 ms</span>), cutting <span class="mono">gpu.terrain</span> by <strong>&minus;52.5%</strong> on steep cliffs and <strong>&minus;30.1%</strong> on coastal flights with <span class="mono">17/17</span> visual parity.
              </p>
            </article>
            <article class="panel">
              <h3>HTML-in-Canvas Frosted Glass HUD (Design 66)</h3>
              <p>
                Real accessible DOM panels stay on the main thread with automatic WCAG AA adaptive scrims and optional shader-composited frosted glass inside WebGPU under a strict <span class="mono">&lt;= 0.15 ms</span> active GPU ceiling.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Living Uniqueness &amp; Lean Tooling (Design 72 &amp; 73)</p>
              <h2>Spore-style procedural diversity &amp; zero-dep build architecture</h2>
              <p class="lead">
                Every ring synthesizes anatomically distinct life from its own physics while keeping the runtime bundle under <span class="mono">115 kB</span> gzip and eliminating third-party build bloat.
              </p>
            </div>
          </div>
          <div class="grid-3">
            <article class="panel">
              <h3>Deterministic MorphologyGenome (Design 72)</h3>
              <p>
                Each ring&rsquo;s phylogeny, gravity (<span class="mono">g</span>), air density, and star spectrum derive a deterministic <span class="mono">MorphologyGenome</span> — taller digitigrade striders in low-g, broad high-aspect sails in thin air, and spectrum-contrasting bioluminescence under red dwarfs.
              </p>
            </article>
            <article class="panel">
              <h3>Virtual Flag Manifest Cold-Boot Diet</h3>
              <p>
                Compile-time virtual flag modules strip dormant opt-in features out of the initial preload graph, dropping bare <span class="mono">/</span> cold-boot gzip from <span class="mono">159.6 kB</span> to <strong>110.7 kB</strong> (&minus;52.7 kB gz manifest win) with <span class="mono">+0 B</span> client JS from this static docs site.
              </p>
            </article>
            <article class="panel">
              <h3>Lean Zero-Dep Build &amp; Worktrees (Design 73)</h3>
              <p>
                Wave 41 shipped <strong>0 third-party runtime dependencies</strong> repo-wide: <span class="mono">yaml</span>, <span class="mono">turbo</span>, and <span class="mono">@cloudflare/vite-plugin</span> deleted in favor of a <span class="mono">760 KiB</span> native DAG cache (vs. <span class="mono">~22 GiB</span>), <span class="mono">41 ms</span> Vite dev boot, and <span class="mono">168 KiB</span> per-worktree GVS <span class="mono">node_modules</span> with reader-writer install locking.
              </p>
            </article>
          </div>
        </div>
      </section>

      <section class="section deferred-section">
        <div class="container">
          <div class="section-head">
            <div class="section-intro">
              <p class="eyebrow">Client-First Edge Layering (Design 65)</p>
              <h2>Tier 0 offline core, Tier 1 edge durability, Tier 2 DO hibernation</h2>
              <p class="lead">
                Multiplayer and persistence stay strictly additive outside the critical boot path so solo rings require zero server compute and unvisited shared worlds hibernate at $0 idle cost.
              </p>
            </div>
          </div>
          <div class="diagram-frame">${edgeTiersSvg()}</div>
          <div class="grid-4 mt-md">${archLinks}
          </div>
        </div>
      </section>`;

  return renderLayout({
    title: 'Technical Architecture — Arcward',
    description:
      'Arcward orbital physics scale, 4-worker + AudioWorklet topology, raw WebGPU forward+compute pipeline, HTML-in-Canvas Glass HUD, and Tier 0/1/2 Cloudflare Edge architecture.',
    activeNav: 'architecture',
    depth: 1,
    canonicalSubpath: 'architecture/',
    ogImageFile: 'architecture-plate.jpg',
    bodyHtml,
  });
}
