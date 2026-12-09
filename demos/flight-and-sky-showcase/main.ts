// Standalone interactive showcase controller and Canvas 2D Ringworld flight preview
// (`demos/flight-and-sky-showcase/`). Pure safe DOM (`0` `innerHTML`), testable in Node.

export type ShowcaseCategory = 'all' | 'flight' | 'sky' | 'telemetry' | 'audio';

export interface ShowcaseFlagSpec {
  readonly id: string;
  readonly name: string;
  readonly category: Exclude<ShowcaseCategory, 'all'>;
  readonly hotkey: string;
  readonly summary: string;
}

export interface ShowcaseBundleSpec {
  readonly id: string;
  readonly label: string;
  readonly flags: readonly string[];
  readonly summary: string;
}

export const SHOWCASE_FLAGS: readonly ShowcaseFlagSpec[] = [
  {
    id: 'craft-boost-gates',
    name: 'Craft Boost Gates',
    category: 'flight',
    hotkey: 'Shift+H',
    summary: 'Procedural 8–12 gate valley slalom courses with emissive WebGPU rings and split timer.',
  },
  {
    id: 'craft-ghost',
    name: 'Craft Ghost Replay',
    category: 'flight',
    hotkey: 'Shift+R',
    summary: '10 Hz holographic PB & Ring-Champion ribbon ghost replay with live split-delta HUD.',
  },
  {
    id: 'landing-beacons',
    name: 'Landing Beacons',
    category: 'flight',
    hotkey: 'Shift+D',
    summary: 'Flat-terrain LZ scanner, approach light pillars, and glide-slope touchdown guidance.',
  },
  {
    id: 'thermal-plumes',
    name: 'Thermal Plumes',
    category: 'sky',
    hotkey: 'Shift+S',
    summary: 'Volumetric rising spiral thermal updraft columns & dust-lift ribbons in the sky.',
  },
  {
    id: 'sky-patrol',
    name: 'Sky Patrol & Soaring',
    category: 'sky',
    hotkey: 'Shift+Y',
    summary: 'High-altitude thermal flocks & distant Kzinti-inspired glider wings with sun-glint arcs.',
  },
  {
    id: 'thermal-radar',
    name: 'Thermal & Weather Radar',
    category: 'telemetry',
    hotkey: 'Shift+T',
    summary: 'Circular Canvas 2D pilot radar (2/8/25 km rings, storm cells, terminator bands).',
  },
  {
    id: 'photo-mode',
    name: 'Cinematic Photo Mode',
    category: 'telemetry',
    hotkey: 'Shift+P',
    summary: 'Solar day-fraction timelapse scrubber, viewfinder guides, and PNG Ring-Address postcard.',
  },
  {
    id: 'waypoints',
    name: 'Waypoints & Compass',
    category: 'telemetry',
    hotkey: 'Shift+M / Shift+N',
    summary: 'Top-edge shortest-arc azimuth compass, ETA telemetry, and custom landmark pins.',
  },
  {
    id: 'eclipse-watch',
    name: 'Eclipse Watch',
    category: 'telemetry',
    hotkey: 'Shift+I',
    summary: 'Shadow-square eclipse countdown, penumbra alerts, and orbital mini-diagram.',
  },
  {
    id: 'biome-scanner',
    name: 'Biome Field Scanner',
    category: 'telemetry',
    hotkey: 'Shift+J',
    summary: 'Local geology, slope, climate & solar exposure survey log with Ring-Address field notes.',
  },
  {
    id: 'ambient-mixer',
    name: 'Ambient Mixer',
    category: 'audio',
    hotkey: 'Shift+A',
    summary: '7-channel acoustic soundscape balance with Mute/Solo routing and 4 ring presets.',
  },
  {
    id: 'flythrough-tours',
    name: 'Flythrough Tours',
    category: 'flight',
    hotkey: 'Shift+Z',
    summary: 'Curated autopilot Ringworld sightseeing paths with pause/scrub & narration captions.',
  },
  {
    id: 'arch-lens',
    name: 'Arch Astronomy Lens',
    category: 'sky',
    hotkey: 'Shift+X',
    summary: 'Inspect overhead arch geometry, chord distances, and zenith illumination physics.',
  },
] as const;

export const SHOWCASE_BUNDLES: readonly ShowcaseBundleSpec[] = [
  {
    id: 'flight-thermal-stack',
    label: 'Flight & Thermal Stack',
    flags: [
      'craft',
      'ring-thermals',
      'craft-boost-gates',
      'craft-ghost',
      'landing-beacons',
      'thermal-radar',
      'thermal-plumes',
      'flag-hub',
    ],
    summary: 'Complete pilot cockpit: flycycle/ship, thermals, boost gates, ghost & radar.',
  },
  {
    id: 'sky-photo-expedition',
    label: 'Sky, Eclipse & Photo',
    flags: [
      'sky-patrol',
      'photo-mode',
      'eclipse-watch',
      'waypoints',
      'arch-lens',
      'flythrough-tours',
      'flag-hub',
    ],
    summary: 'Soaring sky flocks, shadow-square watch, flythrough autopilot & postcard mode.',
  },
  {
    id: 'complete-showcase',
    label: 'All 13 Showcase Flags + Hub',
    flags: [...SHOWCASE_FLAGS.map((f) => f.id), 'craft', 'ring-thermals', 'flag-hub'],
    summary: 'Enable every flight, sky, telemetry, and audio capability simultaneously.',
  },
] as const;

export interface PreviewSceneState {
  readonly dayFraction: number;
  readonly liftScale: number;
  readonly craftXNorm: number;
  readonly craftYNorm: number;
  readonly netLiftMps: number;
  readonly sunVisible: number;
  readonly flyers: readonly { xNorm: number; yNorm: number; glint: number }[];
  readonly gates: readonly { xNorm: number; yNorm: number; active: boolean }[];
}

/** Builds a clean share/launch URL targeting `baseOrigin/r/<ring>?flags=...`. */
export function buildShowcaseLaunchUrl(
  baseOrigin: string,
  ringName: string,
  flags: readonly string[],
  includeHub = true,
): string {
  const safeBase =
    typeof baseOrigin === 'string' && /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(baseOrigin.trim())
      ? baseOrigin.trim().replace(/\/+$/, '')
      : 'https://arcward.app';
  const safeRing =
    typeof ringName === 'string' && /^[a-z0-9-]+$/i.test(ringName.trim())
      ? ringName.trim().toLowerCase()
      : 'amber-reach';

  const list: string[] = [];
  const seen = new Set<string>();
  for (const flag of flags) {
    if (typeof flag !== 'string') continue;
    const clean = flag.trim();
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    list.push(clean);
  }
  if (includeHub && !seen.has('flag-hub')) {
    list.push('flag-hub');
  }
  const query = list.length > 0 ? `?flags=${list.join(',')}` : '';
  return `${safeBase}/r/${safeRing}${query}`;
}

/** Evaluates deterministic Ringworld flight/thermal preview kinematics at `timeS`. */
export function stepPreviewScene(
  timeS: number,
  dayFraction: number,
  liftScale: number,
): PreviewSceneState {
  const safeT = Number.isFinite(timeS) ? timeS : 0;
  const safeDay = Number.isFinite(dayFraction)
    ? ((dayFraction % 1) + 1) % 1
    : 0.38;
  const safeLift = Number.isFinite(liftScale) ? Math.max(0.5, Math.min(2.0, liftScale)) : 1;

  // Approximate Ringworld shadow-square noon illumination bell curve around dayFraction = 0.5.
  const sunDist = Math.abs(safeDay - 0.5);
  const sunVisible = Math.max(0, Math.min(1, 1 - sunDist / 0.32));

  const craftXNorm = ((safeT * 0.11) % 1 + 1) % 1;
  const thermalWave = Math.sin(craftXNorm * Math.PI * 4) * 0.5 + 0.5;
  const craftYNorm = 0.58 - thermalWave * 0.18 * safeLift;
  const netLiftMps = (1.2 + thermalWave * 4.8) * safeLift - 1.5;

  const gates = [0.22, 0.48, 0.74].map((gx, i) => ({
    xNorm: gx,
    yNorm: 0.52 - Math.sin((gx + i * 0.1) * Math.PI * 2) * 0.12,
    active: Math.abs(craftXNorm - gx) < 0.08,
  }));

  const flyers = [0, 1, 2, 3, 4].map((i) => {
    const phase = safeT * (0.28 + i * 0.05) + i * 1.3;
    const xNorm = (((0.18 + i * 0.16 + Math.cos(phase) * 0.06) % 1) + 1) % 1;
    const yNorm = 0.24 + Math.sin(phase * 1.2) * 0.07 + (i % 2) * 0.06;
    const glint = sunVisible * Math.max(0, Math.sin(phase * 2));
    return { xNorm, yNorm, glint };
  });

  return {
    dayFraction: safeDay,
    liftScale: safeLift,
    craftXNorm,
    craftYNorm,
    netLiftMps,
    sunVisible,
    flyers,
    gates,
  };
}

function drawPreviewCanvas(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  state: PreviewSceneState,
  showGates: boolean,
  showPatrol: boolean,
  forcedColors: boolean,
): void {
  ctx.clearRect(0, 0, w, h);

  // Sky backdrop transitioning smoothly with shadow-square daylight.
  const skyBright = Math.round(14 + state.sunVisible * 34);
  ctx.fillStyle = forcedColors
    ? 'Canvas'
    : `rgb(${Math.round(6 + state.sunVisible * 18)}, ${Math.round(10 + state.sunVisible * 28)}, ${skyBright + 12})`;
  ctx.fillRect(0, 0, w, h);

  // Overhead Ringworld Arch parabola.
  ctx.beginPath();
  ctx.moveTo(0, h * 0.22);
  ctx.quadraticCurveTo(w * 0.5, -h * 0.08, w, h * 0.22);
  ctx.strokeStyle = forcedColors
    ? 'CanvasText'
    : `rgba(255, 224, 168, ${(0.18 + state.sunVisible * 0.45).toFixed(2)})`;
  ctx.lineWidth = 3.5;
  ctx.stroke();

  // Rising thermal columns along the valley.
  for (const colXFrac of [0.25, 0.52, 0.78]) {
    const cx = colXFrac * w;
    const colW = 34 * state.liftScale;
    ctx.fillStyle = forcedColors
      ? 'rgba(128, 128, 128, 0.25)'
      : 'rgba(126, 231, 196, 0.16)';
    ctx.fillRect(cx - colW * 0.5, h * 0.26, colW, h * 0.62);
    ctx.strokeStyle = forcedColors ? 'Highlight' : 'rgba(126, 231, 196, 0.45)';
    ctx.lineWidth = 1;
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.moveTo(cx, h * 0.86);
    ctx.lineTo(cx, h * 0.28);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  // Valley floor terrain silhouette.
  ctx.beginPath();
  ctx.moveTo(0, h * 0.88);
  for (let x = 0; x <= w; x += 24) {
    const y = h * 0.84 - Math.sin((x / w) * Math.PI * 3) * 14;
    ctx.lineTo(x, y);
  }
  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fillStyle = forcedColors ? 'Canvas' : '#121b2b';
  ctx.fill();
  if (forcedColors) {
    ctx.strokeStyle = 'CanvasText';
    ctx.stroke();
  }

  // Boost gates along valley course.
  if (showGates) {
    for (const gate of state.gates) {
      const gx = gate.xNorm * w;
      const gy = gate.yNorm * h;
      ctx.beginPath();
      ctx.ellipse(gx, gy, 10, 22, 0, 0, Math.PI * 2);
      ctx.strokeStyle = forcedColors ? 'Highlight' : gate.active ? '#7ee7c4' : '#ffc872';
      ctx.lineWidth = gate.active ? 3 : 2;
      ctx.stroke();
    }
  }

  // Soaring sky-patrol gliders & sun-glint flares.
  if (showPatrol) {
    for (const flyer of state.flyers) {
      const fx = flyer.xNorm * w;
      const fy = flyer.yNorm * h;
      ctx.strokeStyle = forcedColors ? 'CanvasText' : '#d6e6fb';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(fx - 9, fy + 3);
      ctx.lineTo(fx, fy - 2);
      ctx.lineTo(fx + 9, fy + 3);
      ctx.stroke();
      if (flyer.glint > 0.35) {
        ctx.fillStyle = forcedColors ? 'Highlight' : '#fff3c4';
        ctx.beginPath();
        ctx.arc(fx, fy - 2, 2 + flyer.glint * 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  // Player flycycle/ship icon riding thermal lift.
  const px = state.craftXNorm * w;
  const py = state.craftYNorm * h;
  ctx.fillStyle = forcedColors ? 'Highlight' : '#84d6ff';
  ctx.beginPath();
  ctx.moveTo(px + 12, py);
  ctx.lineTo(px - 8, py - 6);
  ctx.lineTo(px - 4, py);
  ctx.lineTo(px - 8, py + 6);
  ctx.closePath();
  ctx.fill();
}

/** Mounts interactive DOM behaviors when running inside a browser document. */
export function mountFlightShowcase(doc: Document = document, win: Window = window): () => void {
  const originSelect = doc.getElementById('target-origin') as HTMLSelectElement | null;
  const ringSelect = doc.getElementById('ring-name') as HTMLSelectElement | null;
  const launchHub = doc.getElementById('launch-hub') as HTMLAnchorElement | null;
  const canvas = doc.getElementById('ring-preview') as HTMLCanvasElement | null;
  const telemetryLine = doc.getElementById('telemetry-status');
  const playToggle = doc.getElementById('play-toggle') as HTMLButtonElement | null;
  const gatesToggle = doc.getElementById('gates-toggle') as HTMLButtonElement | null;
  const patrolToggle = doc.getElementById('patrol-toggle') as HTMLButtonElement | null;
  const daySlider = doc.getElementById('day-slider') as HTMLInputElement | null;
  const dayValue = doc.getElementById('day-value');
  const liftSlider = doc.getElementById('lift-slider') as HTMLInputElement | null;
  const liftValue = doc.getElementById('lift-value');
  const bundleLinksWrap = doc.getElementById('bundle-links');
  const categoryFiltersWrap = doc.getElementById('category-filters');
  const cardsGrid = doc.getElementById('cards-grid');

  let origin = originSelect?.value ?? 'https://arcward.app';
  let ring = ringSelect?.value ?? 'amber-reach';
  let category: ShowcaseCategory = 'all';
  let playing = !win.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  let showGates = true;
  let showPatrol = true;
  let dayFraction = 0.38;
  let liftScale = 1.0;
  let simTimeS = 0;
  let lastFrameMs = 0;
  let rafId = 0;
  let disposed = false;

  if (playToggle) {
    playToggle.setAttribute('aria-pressed', String(playing));
    playToggle.textContent = playing ? 'Pause Preview' : 'Play Preview';
  }

  const cardRefs: Array<{
    card: HTMLElement;
    category: ShowcaseCategory;
    link: HTMLAnchorElement;
    flagId: string;
  }> = [];
  const bundleRefs: Array<{ link: HTMLAnchorElement; flags: readonly string[] }> = [];

  const updateLinks = () => {
    if (launchHub) {
      launchHub.href = buildShowcaseLaunchUrl(origin, ring, ['flag-hub'], false);
    }
    for (const ref of cardRefs) {
      ref.link.href = buildShowcaseLaunchUrl(origin, ring, [ref.flagId], true);
    }
    for (const ref of bundleRefs) {
      ref.link.href = buildShowcaseLaunchUrl(origin, ring, ref.flags, true);
    }
  };

  if (bundleLinksWrap) {
    bundleLinksWrap.replaceChildren();
    for (const bundle of SHOWCASE_BUNDLES) {
      const link = doc.createElement('a');
      link.className = 'launch-link';
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = `Launch ${bundle.label}`;
      link.title = bundle.summary;
      bundleLinksWrap.append(link);
      bundleRefs.push({ link, flags: bundle.flags });
    }
  }

  if (cardsGrid) {
    cardsGrid.replaceChildren();
    for (const spec of SHOWCASE_FLAGS) {
      const card = doc.createElement('article');
      card.className = 'flag-card';

      const top = doc.createElement('div');
      const head = doc.createElement('div');
      head.className = 'flag-head';

      const title = doc.createElement('h2');
      title.className = 'flag-title';
      title.textContent = spec.name;

      const badge = doc.createElement('span');
      badge.className = 'hotkey-badge';
      badge.textContent = spec.hotkey;

      const desc = doc.createElement('p');
      desc.className = 'flag-desc';
      desc.textContent = spec.summary;

      head.append(title, badge);
      top.append(head, desc);

      const actions = doc.createElement('div');
      actions.className = 'flag-actions';

      const code = doc.createElement('span');
      code.className = 'code-tag';
      code.textContent = `?flags=${spec.id}`;

      const link = doc.createElement('a');
      link.className = 'launch-link';
      link.target = '_blank';
      link.rel = 'noopener';
      link.textContent = 'Launch';

      actions.append(code, link);
      card.append(top, actions);
      cardsGrid.append(card);
      cardRefs.push({ card, category: spec.category, link, flagId: spec.id });
    }
  }

  const filterButtons: HTMLButtonElement[] = [];
  if (categoryFiltersWrap) {
    const cats: ReadonlyArray<{ id: ShowcaseCategory; label: string }> = [
      { id: 'all', label: 'All (13)' },
      { id: 'flight', label: 'Flight' },
      { id: 'sky', label: 'Sky & Arch' },
      { id: 'telemetry', label: 'Telemetry & Photo' },
      { id: 'audio', label: 'Soundscape' },
    ];
    for (const cat of cats) {
      const btn = doc.createElement('button');
      btn.type = 'button';
      btn.textContent = cat.label;
      btn.setAttribute('aria-pressed', String(cat.id === category));
      btn.addEventListener('click', () => {
        category = cat.id;
        for (let i = 0; i < filterButtons.length; i++) {
          const item = filterButtons[i];
          if (item) item.setAttribute('aria-pressed', String(cats[i]?.id === category));
        }
        for (const ref of cardRefs) {
          ref.card.hidden = category !== 'all' && ref.category !== category;
        }
      });
      categoryFiltersWrap.append(btn);
      filterButtons.push(btn);
    }
  }

  const ctx2d = canvas?.getContext('2d') ?? null;
  const renderFrame = () => {
    const state = stepPreviewScene(simTimeS, dayFraction, liftScale);
    if (ctx2d && canvas) {
      const forced = Boolean(win.matchMedia?.('(forced-colors: active)').matches);
      drawPreviewCanvas(ctx2d, canvas.width, canvas.height, state, showGates, showPatrol, forced);
    }
    if (telemetryLine) {
      const sign = state.netLiftMps >= 0 ? '+' : '';
      telemetryLine.textContent =
        `Solar ${(state.sunVisible * 100).toFixed(0)}% · Vario ${sign}${state.netLiftMps.toFixed(1)} m/s · ` +
        `Patrols ${showPatrol ? state.flyers.length : 0} · Gates ${showGates ? state.gates.length : 0}`;
    }
  };

  const onOriginChange = () => {
    if (originSelect) origin = originSelect.value;
    updateLinks();
  };
  const onRingChange = () => {
    if (ringSelect) ring = ringSelect.value;
    updateLinks();
  };
  const onPlayClick = () => {
    playing = !playing;
    if (playToggle) {
      playToggle.setAttribute('aria-pressed', String(playing));
      playToggle.textContent = playing ? 'Pause Preview' : 'Play Preview';
    }
  };
  const onGatesClick = () => {
    showGates = !showGates;
    gatesToggle?.setAttribute('aria-pressed', String(showGates));
    renderFrame();
  };
  const onPatrolClick = () => {
    showPatrol = !showPatrol;
    patrolToggle?.setAttribute('aria-pressed', String(showPatrol));
    renderFrame();
  };
  const onDayInput = () => {
    if (!daySlider) return;
    dayFraction = Number.parseFloat(daySlider.value);
    if (dayValue) dayValue.textContent = dayFraction.toFixed(2);
    renderFrame();
  };
  const onLiftInput = () => {
    if (!liftSlider) return;
    liftScale = Number.parseFloat(liftSlider.value);
    if (liftValue) liftValue.textContent = `${liftScale.toFixed(1)}×`;
    renderFrame();
  };

  originSelect?.addEventListener('change', onOriginChange);
  ringSelect?.addEventListener('change', onRingChange);
  playToggle?.addEventListener('click', onPlayClick);
  gatesToggle?.addEventListener('click', onGatesClick);
  patrolToggle?.addEventListener('click', onPatrolClick);
  daySlider?.addEventListener('input', onDayInput);
  liftSlider?.addEventListener('input', onLiftInput);

  const tick = (nowMs: number) => {
    if (disposed) return;
    if (lastFrameMs === 0) lastFrameMs = nowMs;
    const dtS = Math.min(0.1, Math.max(0, (nowMs - lastFrameMs) / 1000));
    lastFrameMs = nowMs;
    if (playing && !doc.hidden) {
      simTimeS += dtS;
    }
    renderFrame();
    rafId = win.requestAnimationFrame(tick);
  };

  updateLinks();
  renderFrame();
  rafId = win.requestAnimationFrame(tick);

  const cleanup = () => {
    if (disposed) return;
    disposed = true;
    win.cancelAnimationFrame(rafId);
    originSelect?.removeEventListener('change', onOriginChange);
    ringSelect?.removeEventListener('change', onRingChange);
    playToggle?.removeEventListener('click', onPlayClick);
    gatesToggle?.removeEventListener('click', onGatesClick);
    patrolToggle?.removeEventListener('click', onPatrolClick);
    daySlider?.removeEventListener('input', onDayInput);
    liftSlider?.removeEventListener('input', onLiftInput);
  };

  const onPageHide = () => cleanup();
  const onPageShow = (ev: PageTransitionEvent) => {
    if (ev.persisted) win.location.reload();
  };
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);

  return () => {
    win.removeEventListener('pagehide', onPageHide);
    win.removeEventListener('pageshow', onPageShow);
    cleanup();
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  mountFlightShowcase(document, window);
}
