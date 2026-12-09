import { clamp } from '../../packages/detmath/src/index.ts';

export type CategoryId =
  | 'all'
  | 'flight-boost'
  | 'sky-atmosphere'
  | 'exploration-tools'
  | 'standalone-labs';

export type RingPresetSlug = 'great' | 'small' | 'bishop';

export interface ShowcaseItem {
  readonly id: string;
  readonly category: Exclude<CategoryId, 'all'>;
  readonly title: string;
  readonly badge: string;
  readonly description: string;
  readonly flags: readonly string[];
  readonly demoPath?: string;
}

export interface ShowcaseBundle {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly flags: readonly string[];
  readonly preset: RingPresetSlug;
}

export interface BudgetSummaryBucket {
  readonly id: string;
  readonly label: string;
  readonly count: number;
  readonly budgetLabel: string;
  readonly color: string;
}

export interface ShowcaseStateSnapshot {
  readonly originUrl: string;
  readonly category: CategoryId;
  readonly preset: RingPresetSlug;
  readonly selectedFlags: readonly string[];
  readonly activeBundleId: string | null;
  readonly activeDemoPath: string | null;
  readonly composedUrl: string;
  readonly visibleItems: readonly ShowcaseItem[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
export const DEFAULT_SHOWCASE_ORIGIN = 'https://arcward.app';

export const CATEGORY_LABELS: readonly { readonly id: CategoryId; readonly label: string }[] = [
  { id: 'all', label: 'All Capabilities' },
  { id: 'flight-boost', label: 'Flight & Boost' },
  { id: 'sky-atmosphere', label: 'WebGPU Sky & Atmosphere' },
  { id: 'exploration-tools', label: 'Ringworld Exploration Tools' },
  { id: 'standalone-labs', label: 'Standalone Physics & WASM Labs' },
];

export const RING_PRESET_QUERY: Record<RingPresetSlug, { readonly label: string; readonly ringClass: string }> = {
  great: { label: 'Great Ring (153M km)', ringClass: 'great' },
  small: { label: 'Small Ring (5,000 km)', ringClass: 'small' },
  bishop: { label: 'Bishop Ring (1,000 km)', ringClass: 'bishop' },
};

export const SHOWCASE_BUNDLES: readonly ShowcaseBundle[] = [
  {
    id: 'kzinti-flight',
    label: 'Kzinti Flycycle Flight Pack',
    description: 'Mounted Flycycle/Ship cycling (G), Chord Drive pulse climbs (H), boost gates, thermals & sky patrol.',
    flags: [
      'render-hifi',
      'models',
      'craft',
      'craft-boost-gates',
      'chord-drive',
      'ring-thermals',
      'arch-sightlines',
      'sky-patrol',
      'audio-soundscape',
      'audio-stings',
    ],
    preset: 'small',
  },
  {
    id: 'terminator-storm',
    label: 'Terminator Storm & Sky Pack',
    description: 'High-detail atmosphere LUTs, volumetric clouds, shadow-square terminator fronts, precip & sky beacons.',
    flags: [
      'render-hifi',
      'atmo-hifi',
      'weather',
      'weather-precip',
      'terminator-weather',
      'sky-arch-beacons',
      'sky-delighters',
      'sky-living-artefact-signals',
    ],
    preset: 'great',
  },
  {
    id: 'field-explorer',
    label: 'Field Explorer & Caves Pack',
    description: 'Surface digging, subterranean bioluminescent caves, echo-stones, signal cairns, lore decoder & waypoints.',
    flags: [
      'render-hifi',
      'digging',
      'underground-caves',
      'caves-lighting',
      'echo-stones',
      'signal-cairns',
      'lore-decoder',
      'world-markings',
      'field-journal',
      'ui-atlas-and-waypoints',
    ],
    preset: 'bishop',
  },
  {
    id: 'tonight-full',
    label: 'M2-M6 Showcase Bundle (24 flags)',
    description: 'Full live web Flag Hub Showcase Tonight bundle.',
    flags: [
      'render-hifi',
      'atmo-hifi',
      'models',
      'craft',
      'digging',
      'audio-stings',
      'audio-soundscape',
      'fauna',
      'ecology',
      'weather',
      'weather-precip',
      'terminator-weather',
      'underground-caves',
      'caves-lighting',
      'ring-thermals',
      'transit',
      'signal-cairns',
      'echo-stones',
      'world-markings',
      'lore-decoder',
      'building',
      'gear',
      'survival',
      'system-space',
    ],
    preset: 'great',
  },
];

export const SHOWCASE_ITEMS: readonly ShowcaseItem[] = [
  {
    id: 'craft-flight',
    category: 'flight-boost',
    title: 'Flycycle & Personal Ship Flight',
    badge: 'G / H',
    description: 'Cycle Flycycle, Personal Ship, and Orbital Chord Drive trajectories over thermal updrafts.',
    flags: ['craft', 'chord-drive', 'ring-thermals', 'models'],
  },
  {
    id: 'boost-gates',
    category: 'flight-boost',
    title: 'Ring Boost Gates & Sky Patrol',
    badge: 'PASS',
    description: 'High-speed ring aerial boost hoops paired with soaring sky-patrol flocks.',
    flags: ['craft', 'craft-boost-gates', 'sky-patrol'],
  },
  {
    id: 'sky-atmosphere',
    category: 'sky-atmosphere',
    title: 'Spectral Atmo & Arch Sky Pass',
    badge: 'ORDER 260-310',
    description: 'Physically coupled Rayleigh/Mie atmosphere LUTs, shadow-square horizon twilight, and overhead Arch.',
    flags: ['render-hifi', 'atmo-hifi', 'arch-sightlines'],
  },
  {
    id: 'terminator-weather',
    category: 'sky-atmosphere',
    title: 'Terminator Storms & Sky Delighters',
    badge: 'SHIFT+W',
    description: 'Shadow-square terminator dusk fronts, precipitation ribbons, sky beacons, and living artefact signals.',
    flags: ['weather', 'weather-precip', 'terminator-weather', 'sky-arch-beacons', 'sky-delighters'],
  },
  {
    id: 'caves-and-echoes',
    category: 'exploration-tools',
    title: 'Subterranean Caves & Echo-Stones',
    badge: 'SHIFT+C',
    description: 'Explore bioluminescent underground vaults with Builder Echo-Stone chime acoustics and headlamps.',
    flags: ['underground-caves', 'caves-lighting', 'echo-stones'],
  },
  {
    id: 'field-archive',
    category: 'exploration-tools',
    title: 'Lore Decoder, Cairns & Field Journal',
    badge: 'TOOLS',
    description: 'Survey callouts, Builder inscriptions decoder, signal cairns, scale guide, and atlas waypoints.',
    flags: ['lore-decoder', 'signal-cairns', 'field-journal', 'ui-survey-callouts', 'scale-guide', 'ui-atlas-and-waypoints'],
  },
  {
    id: 'demo-m2-m6',
    category: 'standalone-labs',
    title: 'Live M2-M6 Feature Showcase',
    badge: 'DEMO (main)',
    description: 'Unified interactive M2-M6 feature bundle switcher and workbench index.',
    flags: ['flag-hub'],
    demoPath: '/demos/m2-m6-showcase/index.html',
  },
  {
    id: 'demo-wasm-audio',
    category: 'standalone-labs',
    title: 'WASM Budgets & Sound Lab',
    badge: 'LAB',
    description: 'Zero-import WAT/WASM kernel ceiling analyzer (77 kernels <= 4,096 B) and procedural synth lab.',
    flags: ['audio-soundscape', 'audio-stings'],
    demoPath: '/demos/wasm-and-audio-lab/index.html',
  },
  {
    id: 'demo-ecology-weather',
    category: 'standalone-labs',
    title: 'Terminator Weather & Ecology Atlas',
    badge: 'LAB',
    description: '65-station @arcward/light cross-ring transect of eclipse fronts, rain shadows, and thermal corridors.',
    flags: ['terminator-weather', 'ecology', 'ring-thermals'],
    demoPath: '/demos/ecology-and-weather-atlas/index.html',
  },
  {
    id: 'demo-orbital-map',
    category: 'standalone-labs',
    title: '360° Orbital Map & Chord Planner',
    badge: 'LAB',
    description: 'Rotating Shadow-Square sector ring compared against Flycycle arcs and vacuum ballistic chords.',
    flags: ['chord-drive', 'arch-sightlines'],
    demoPath: '/demos/ringworld-orbital-map/index.html',
  },
  {
    id: 'demo-cave-archeology',
    category: 'standalone-labs',
    title: 'Caves, 30 m Scrith & Archeology Lab',
    badge: 'LAB',
    description: 'Starwell shaft illumination, Sabine RT60 cavity reverb, and Echo-Stone glyph harmonic intervals.',
    flags: ['underground-caves', 'echo-stones'],
    demoPath: '/demos/cave-and-archeology-lab/index.html',
  },
  {
    id: 'demo-sky-optics',
    category: 'standalone-labs',
    title: 'Sky, Arch Luminance & Optics Lab',
    badge: 'LAB',
    description: 'Rayleigh spectral extinction, Henyey-Greenstein haze, and overhead Arch crossover altitude.',
    flags: ['atmo-hifi', 'arch-sightlines'],
    demoPath: '/demos/sky-and-atmosphere-optics-lab/index.html',
  },
  {
    id: 'demo-builder-transit',
    category: 'standalone-labs',
    title: 'Builder Hyper-Transit & Coriolis Sim',
    badge: 'LAB',
    description: 'Evacuated maglev brachistochrone runs (0.5g/1g/2g) and exact Coriolis sidewall cant banking.',
    flags: ['transit'],
    demoPath: '/demos/builder-transit-sim/index.html',
  },
];

export const VERIFIED_MILESTONE_BUDGETS: readonly BudgetSummaryBucket[] = [
  {
    id: 'wasm',
    label: 'WAT/WASM Kernels (<= 4,096 B)',
    count: 77,
    budgetLabel: '77 kernels',
    color: '#34d399',
  },
  {
    id: 'flags',
    label: 'Modular Flag Modules (main)',
    count: 59,
    budgetLabel: '59 flags/*.ts',
    color: '#38bdf8',
  },
  {
    id: 'passes',
    label: 'Render Pass Modules (main)',
    count: 47,
    budgetLabel: '47 pass.ts',
    color: '#a78bfa',
  },
  {
    id: 'demos',
    label: 'Standalone Demos & Labs',
    count: 15,
    budgetLabel: '15 total (6 main + 9 branches)',
    color: '#f59e0b',
  },
];

// Sanitize base origin strictly to http/https schemes; reject javascript:, data:, vbscript:, or malformed strings.
export function sanitizeShowcaseOrigin(rawOrigin: string): string {
  const trimmed = rawOrigin.trim();
  if (trimmed.length === 0) return DEFAULT_SHOWCASE_ORIGIN;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
      return DEFAULT_SHOWCASE_ORIGIN;
    }
    return parsed.origin;
  } catch {
    return DEFAULT_SHOWCASE_ORIGIN;
  }
}

export function buildShowcaseUrl(
  baseOrigin: string,
  flags: readonly string[],
  preset: RingPresetSlug,
  demoPath?: string | null,
): string {
  const safeOrigin = sanitizeShowcaseOrigin(baseOrigin);
  if (demoPath && demoPath.startsWith('/demos/')) {
    return `${safeOrigin}${demoPath}`;
  }
  const url = new URL('/', safeOrigin);
  const cleanFlags: string[] = [];
  const seen = new Set<string>();
  for (const raw of flags) {
    const token = raw.trim();
    if (token.length === 0 || seen.has(token)) continue;
    seen.add(token);
    cleanFlags.push(token);
  }
  if (cleanFlags.length > 0) {
    url.searchParams.set('flags', cleanFlags.join(','));
  }
  url.searchParams.set('class', RING_PRESET_QUERY[preset].ringClass);
  return url.toString();
}

function svgEl<K extends keyof SVGElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string | number>,
  text?: string,
): SVGElementTagNameMap[K] {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    node.setAttribute(k, String(v));
  }
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
}

function htmlEl<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function renderCapabilitySummarySvg(
  doc: Document,
  buckets: readonly BudgetSummaryBucket[] = VERIFIED_MILESTONE_BUDGETS,
): SVGSVGElement {
  const width = 920;
  const height = 190;
  const padL = 230;
  const padR = 110;
  const padT = 22;
  const rowH = 38;
  const plotW = width - padL - padR;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'summary-svg',
    role: 'img',
    'aria-label': 'Arcward milestone counts across WAT/WASM kernels, flags, render passes, and standalone demos',
  });

  svg.appendChild(
    svgEl(doc, 'title', {}, 'Verified repository capability counts and WASM size budget'),
  );

  let maxCount = 1;
  for (const b of buckets) {
    if (b.count > maxCount) maxCount = b.count;
  }

  for (let i = 0; i < buckets.length; i++) {
    const b = buckets[i];
    const y = padT + i * rowH;
    const barW = clamp(b.count / maxCount, 0.05, 1) * plotW;

    svg.appendChild(
      svgEl(
        doc,
        'text',
        { x: padL - 12, y: y + 18, fill: '#cbd5e1', 'font-size': 12, 'text-anchor': 'end' },
        b.label,
      ),
    );
    svg.appendChild(
      svgEl(doc, 'rect', {
        x: padL,
        y: y + 4,
        width: plotW,
        height: 20,
        rx: 4,
        fill: '#0f172a',
      }),
    );
    svg.appendChild(
      svgEl(doc, 'rect', {
        x: padL,
        y: y + 4,
        width: barW,
        height: 20,
        rx: 4,
        fill: b.color,
      }),
    );
    svg.appendChild(
      svgEl(
        doc,
        'text',
        { x: padL + barW + 10, y: y + 18, fill: b.color, 'font-size': 12, 'font-weight': 600 },
        b.budgetLabel,
      ),
    );
  }

  return svg;
}

export interface ShowcaseHubController {
  readonly getSnapshot: () => ShowcaseStateSnapshot;
  readonly setCategory: (cat: CategoryId) => void;
  readonly setOrigin: (origin: string) => void;
  readonly setPreset: (preset: RingPresetSlug) => void;
  readonly selectBundle: (bundleId: string) => void;
  readonly selectItem: (itemId: string) => void;
  readonly dispose: () => void;
}

export function mountOvernightShowcaseHub(
  root: HTMLElement,
  win?: Window,
): ShowcaseHubController {
  const doc = root.ownerDocument;
  const hostWin = win ?? doc.defaultView ?? undefined;

  let currentOrigin = DEFAULT_SHOWCASE_ORIGIN;
  let currentCategory: CategoryId = 'all';
  let currentPreset: RingPresetSlug = SHOWCASE_BUNDLES[0].preset;
  let currentFlags: readonly string[] = [...SHOWCASE_BUNDLES[0].flags];
  let activeBundleId: string | null = SHOWCASE_BUNDLES[0].id;
  let activeDemoPath: string | null = null;
  let abortController: AbortController | null = null;

  const computeSnapshot = (): ShowcaseStateSnapshot => {
    const visibleItems =
      currentCategory === 'all'
        ? SHOWCASE_ITEMS
        : SHOWCASE_ITEMS.filter((item) => item.category === currentCategory);
    return {
      originUrl: currentOrigin,
      category: currentCategory,
      preset: currentPreset,
      selectedFlags: currentFlags,
      activeBundleId,
      activeDemoPath,
      composedUrl: buildShowcaseUrl(currentOrigin, currentFlags, currentPreset, activeDemoPath),
      visibleItems,
    };
  };

  let snapshot = computeSnapshot();

  const header = htmlEl(doc, 'header', 'panel');
  header.append(
    htmlEl(doc, 'h1', undefined, 'Arcward Capabilities, WebGPU Passes & Standalone Labs Launcher'),
    htmlEl(
      doc,
      'p',
      undefined,
      'Curated deep-link launcher for opt-in ?flags= bundles, Flycycle flight, WebGPU atmospheric passes, Ringworld exploration tools, and standalone Rule-6 physics/WASM labs.',
    ),
  );

  const controlsPanel = htmlEl(doc, 'section', 'panel controls-grid');

  // Category filter buttons.
  const catGroup = htmlEl(doc, 'div', 'control-group');
  catGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Filter Capability Category'));
  const catRow = htmlEl(doc, 'div', 'button-row');
  const catButtons = new Map<CategoryId, HTMLButtonElement>();
  for (const cat of CATEGORY_LABELS) {
    const btn = htmlEl(doc, 'button', undefined, cat.label);
    btn.type = 'button';
    btn.dataset.category = cat.id;
    catButtons.set(cat.id, btn);
    catRow.appendChild(btn);
  }
  catGroup.appendChild(catRow);

  // Curated bundles.
  const bundleGroup = htmlEl(doc, 'div', 'control-group');
  bundleGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Curated Flag Bundles'));
  const bundleRow = htmlEl(doc, 'div', 'button-row');
  const bundleButtons = new Map<string, HTMLButtonElement>();
  for (const b of SHOWCASE_BUNDLES) {
    const btn = htmlEl(doc, 'button', undefined, b.label);
    btn.type = 'button';
    btn.dataset.bundle = b.id;
    bundleButtons.set(b.id, btn);
    bundleRow.appendChild(btn);
  }
  bundleGroup.appendChild(bundleRow);

  // Origin & Ring Preset selector.
  const targetGroup = htmlEl(doc, 'div', 'control-group');
  targetGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Target Origin & Ring Preset'));
  const originInput = htmlEl(doc, 'input');
  originInput.type = 'url';
  originInput.value = currentOrigin;
  originInput.setAttribute('aria-label', 'Target deployment base origin URL');
  const presetRow = htmlEl(doc, 'div', 'button-row');
  const presetButtons = new Map<RingPresetSlug, HTMLButtonElement>();
  for (const slug of ['great', 'small', 'bishop'] as const) {
    const btn = htmlEl(doc, 'button', undefined, RING_PRESET_QUERY[slug].label);
    btn.type = 'button';
    btn.dataset.preset = slug;
    presetButtons.set(slug, btn);
    presetRow.appendChild(btn);
  }
  targetGroup.append(originInput, presetRow);

  controlsPanel.append(catGroup, bundleGroup, targetGroup);

  // Live deep-link compositor bar + SVG capability overview.
  const compositorPanel = htmlEl(doc, 'section', 'panel');
  const urlBar = htmlEl(doc, 'div', 'url-bar');
  const urlCode = htmlEl(doc, 'code', 'url-code');
  const launchLink = htmlEl(doc, 'a', 'launch-link', 'Open Deep Link');
  launchLink.rel = 'noopener noreferrer';
  urlBar.append(urlCode, launchLink);
  const svgHost = htmlEl(doc, 'div');
  svgHost.style.marginTop = '12px';
  svgHost.appendChild(renderCapabilitySummarySvg(doc));
  compositorPanel.append(urlBar, svgHost);

  // Launcher cards container.
  const cardsGrid = htmlEl(doc, 'section', 'cards-grid');

  const statusLine = htmlEl(doc, 'p', 'status-line');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  root.replaceChildren(header, controlsPanel, compositorPanel, cardsGrid, statusLine);

  const selectItem = (itemId: string): void => {
    const found = SHOWCASE_ITEMS.find((it) => it.id === itemId);
    if (!found) return;
    activeBundleId = null;
    currentFlags = [...found.flags];
    activeDemoPath = found.demoPath ?? null;
    render(true);
  };

  const render = (announce: boolean): void => {
    snapshot = computeSnapshot();

    for (const [id, btn] of catButtons) {
      btn.setAttribute('aria-pressed', id === snapshot.category ? 'true' : 'false');
    }
    for (const [id, btn] of bundleButtons) {
      btn.setAttribute('aria-pressed', id === snapshot.activeBundleId ? 'true' : 'false');
    }
    for (const [slug, btn] of presetButtons) {
      btn.setAttribute('aria-pressed', slug === snapshot.preset ? 'true' : 'false');
    }

    urlCode.textContent = snapshot.composedUrl;
    launchLink.setAttribute('href', snapshot.composedUrl);

    const cardNodes: HTMLElement[] = [];
    for (const item of snapshot.visibleItems) {
      const card = htmlEl(doc, 'article', 'launcher-card');
      const top = htmlEl(doc, 'div', 'card-top');
      top.append(
        htmlEl(doc, 'span', 'card-title', item.title),
        htmlEl(doc, 'span', 'card-badge', item.badge),
      );
      const desc = htmlEl(doc, 'p', 'card-desc', item.description);
      const flagsLine = htmlEl(
        doc,
        'div',
        'card-flags',
        item.demoPath ? `Path: ${item.demoPath}` : `?flags=${item.flags.join(',')}`,
      );
      const loadBtn = htmlEl(doc, 'button', undefined, 'Load Into URL Compositor');
      loadBtn.type = 'button';
      loadBtn.dataset.item = item.id;
      loadBtn.addEventListener(
        'click',
        () => {
          selectItem(item.id);
        },
        abortController ? { signal: abortController.signal } : undefined,
      );
      card.append(top, desc, flagsLine, loadBtn);
      cardNodes.push(card);
    }
    cardsGrid.replaceChildren(...cardNodes);

    if (announce) {
      statusLine.textContent = `Showing ${snapshot.visibleItems.length} capabilities. Deep link ready: ${snapshot.composedUrl}`;
    }
  };

  const bindListeners = (): void => {
    if (abortController) return;
    abortController = new AbortController();
    const signal = abortController.signal;

    for (const [catId, btn] of catButtons) {
      btn.addEventListener(
        'click',
        () => {
          currentCategory = catId;
          render(true);
        },
        { signal },
      );
    }

    for (const [bundleId, btn] of bundleButtons) {
      btn.addEventListener(
        'click',
        () => {
          const found = SHOWCASE_BUNDLES.find((b) => b.id === bundleId);
          if (!found) return;
          activeBundleId = found.id;
          currentPreset = found.preset;
          currentFlags = [...found.flags];
          activeDemoPath = null;
          render(true);
        },
        { signal },
      );
    }

    for (const [slug, btn] of presetButtons) {
      btn.addEventListener(
        'click',
        () => {
          currentPreset = slug;
          render(true);
        },
        { signal },
      );
    }

    originInput.addEventListener(
      'input',
      () => {
        currentOrigin = sanitizeShowcaseOrigin(originInput.value);
        render(true);
      },
      { signal },
    );
  };

  const unbindListeners = (): void => {
    if (!abortController) return;
    abortController.abort();
    abortController = null;
    // Re-render card buttons cleanly so unbound card listeners are dropped too.
    render(false);
  };

  const lifecycleAbort = new AbortController();
  if (hostWin) {
    hostWin.addEventListener(
      'pagehide',
      () => {
        unbindListeners();
      },
      { signal: lifecycleAbort.signal },
    );
    hostWin.addEventListener(
      'pageshow',
      () => {
        bindListeners();
        render(false);
      },
      { signal: lifecycleAbort.signal },
    );
  }

  bindListeners();
  render(true);

  return {
    getSnapshot: () => snapshot,
    setCategory: (cat: CategoryId) => {
      currentCategory = cat;
      render(true);
    },
    setOrigin: (origin: string) => {
      currentOrigin = sanitizeShowcaseOrigin(origin);
      originInput.value = currentOrigin;
      render(true);
    },
    setPreset: (preset: RingPresetSlug) => {
      currentPreset = preset;
      render(true);
    },
    selectBundle: (bundleId: string) => {
      const found = SHOWCASE_BUNDLES.find((b) => b.id === bundleId);
      if (!found) return;
      activeBundleId = found.id;
      currentPreset = found.preset;
      currentFlags = [...found.flags];
      activeDemoPath = null;
      render(true);
    },
    selectItem,
    dispose: () => {
      unbindListeners();
      lifecycleAbort.abort();
    },
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const root = document.getElementById('app');
  if (root) {
    mountOvernightShowcaseHub(root, window);
  }
}
