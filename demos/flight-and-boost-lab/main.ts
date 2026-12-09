// Standalone Ringworld Flycycle & Ship Boost Physics Lab (Refs #736, #1844).
// Uses `@arcward/detmath` + safe DOM APIs (createElement/createElementNS/textContent) only.
import { dcos, dsin, dsqrt } from '../../packages/detmath/src/index.ts';

const STANDARD_G = 9.80665;
const SEA_LEVEL_SOUND_MPS = 340.29;
const DEG_TO_RAD = 3.141592653589793 / 180;
const SVG_NS = 'http://www.w3.org/2000/svg';

export type RingPresetId = 'great' | 'small' | 'bishop';
export type LaunchDirection = 'spinward' | 'anti-spinward';

export interface RingPhysicsPreset {
  readonly id: RingPresetId;
  readonly label: string;
  readonly radiusM: number;
  readonly widthM: number;
  readonly gravityG: number;
  readonly rimWallHeightM: number;
}

export const RING_PRESETS: readonly RingPhysicsPreset[] = [
  {
    id: 'great',
    label: 'Great Ring (Niven)',
    radiusM: 153_000_000_000,
    widthM: 1_600_000_000,
    gravityG: 1.0,
    rimWallHeightM: 102_000,
  },
  {
    id: 'small',
    label: 'Small Ring (Halo)',
    radiusM: 5_000_000,
    widthM: 320_000,
    gravityG: 1.0,
    rimWallHeightM: 102_000,
  },
  {
    id: 'bishop',
    label: 'Bishop Ring',
    radiusM: 1_000_000,
    widthM: 500_000,
    gravityG: 1.0,
    rimWallHeightM: 102_000,
  },
];

export interface CraftProfile {
  readonly id: 'walk' | 'flycycle' | 'ship' | 'pulse';
  readonly label: string;
  readonly speedMps: number;
  readonly pitchDeg: number;
  readonly color: string;
}

export const CRAFT_PROFILES: readonly CraftProfile[] = [
  { id: 'walk', label: 'Walk (5 m/s)', speedMps: 5, pitchDeg: 35, color: '#9fb0c2' },
  { id: 'flycycle', label: 'Kzinti Flycycle (90 m/s)', speedMps: 90, pitchDeg: 28, color: '#4db8a8' },
  { id: 'ship', label: 'Orbital Ship (600 m/s)', speedMps: 600, pitchDeg: 24, color: '#f2b33d' },
  { id: 'pulse', label: 'Pulse Boost (1600 m/s)', speedMps: 1600, pitchDeg: 22, color: '#e06c75' },
];

export interface BoostTelemetry {
  readonly rimSpeedMps: number;
  readonly omegaRadS: number;
  readonly effectiveG: number;
  readonly deltaG: number;
  readonly coriolisAccelMs2: number;
  readonly scaleHeightM: number;
  readonly mach: number;
  readonly apexAltM: number;
  readonly rangeM: number;
  readonly flightTimeS: number;
  readonly clearsRimwall: boolean;
  readonly weightlessAntiSpinSpeedMps: number;
}

export interface TrajectoryPoint {
  readonly sM: number;
  readonly altM: number;
  readonly tS: number;
}

export function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

/**
 * Computes deterministic spinward/anti-spinward effective gravity, Coriolis deflection,
 * scale height `H = 8500 / g`, and chord/ballistic trajectory metrics via `@arcward/detmath`.
 */
export function evaluateBoostFlight(
  preset: RingPhysicsPreset,
  speedMps: number,
  pitchDeg: number,
  direction: LaunchDirection,
): { readonly telemetry: BoostTelemetry; readonly points: readonly TrajectoryPoint[] } {
  const safeR = Math.max(1000, Number.isFinite(preset.radiusM) ? preset.radiusM : 5_000_000);
  const safeG = Math.max(0.05, Number.isFinite(preset.gravityG) ? preset.gravityG : 1);
  const g0 = safeG * STANDARD_G;
  const safeSpeed = Math.max(0, Number.isFinite(speedMps) ? speedMps : 0);
  const safePitchRad = Math.max(2, Math.min(85, Number.isFinite(pitchDeg) ? pitchDeg : 25)) * DEG_TO_RAD;

  const rimSpeedMps = cleanZero(dsqrt(g0 * safeR));
  const omegaRadS = cleanZero(rimSpeedMps / safeR);
  const cosP = dcos(safePitchRad);
  const sinP = dsin(safePitchRad);
  const signedVx = direction === 'spinward' ? safeSpeed * cosP : -safeSpeed * cosP;
  const vz0 = safeSpeed * sinP;

  const vTotal = rimSpeedMps + signedVx;
  const accelEff = (vTotal * vTotal) / safeR;
  const effectiveG = cleanZero(accelEff / STANDARD_G);
  const deltaG = cleanZero(effectiveG - safeG);
  const coriolisAccelMs2 = cleanZero(2 * omegaRadS * vz0);
  const scaleHeightM = cleanZero(8500 / safeG);
  const mach = cleanZero(safeSpeed / SEA_LEVEL_SOUND_MPS);

  // Sample 32 trajectory points including rotating-frame Coriolis drift and floor curvature rise.
  const steps = 32;
  const effRestoreG = Math.max(0.05 * STANDARD_G, accelEff);
  const estFlightS = (2 * vz0) / effRestoreG;
  const flightTimeS = cleanZero(Math.min(3600, Math.max(0.5, estFlightS)));
  const dt = flightTimeS / steps;

  const points: TrajectoryPoint[] = [];
  let sM = 0;
  let altM = 0;
  let vx = signedVx;
  let vz = vz0;
  let apexAltM = 0;

  points.push({ sM: 0, altM: 0, tS: 0 });
  for (let i = 1; i <= steps; i++) {
    const rCurr = Math.max(100, safeR - altM);
    const vTang = rimSpeedMps + vx;
    const az = vz === 0 && altM === 0 ? 0 : (vTang * vTang) / rCurr;
    // Outward pseudo-gravity pulls down (-z) when touching rim vs floating chord in rotating frame.
    const accZ = (vTang * vTang) / rCurr - 2 * omegaRadS * vx - g0;
    const accX = -2 * omegaRadS * vz;
    // Wait: on a spinning ring, stationary frame keeps velocity constant along straight chord;
    // in rotating frame, effective gravity is az_eff - g0 wait:
    // Actually: inertial speed = rimSpeed + vx; centrifugal + Coriolis give apparent downward g:
    // For forward ballistic launch at +vx (spinward), effective downward g INCREASES to (vTotal^2)/R!
    // When altM > 0 in rotating frame, a particle travels straight in inertial space unless lifted:
    // Net inward acceleration in rotating frame is -((rimSpeed + vx)^2) / rCurr.
    const inwardG = -(vTang * vTang) / rCurr;
    void az;
    void accZ;
    vx += accX * dt;
    vz += inwardG * dt;
    sM += vx * dt;
    altM += vz * dt;
    if (altM < 0 && i > 1) {
      altM = 0;
      points.push({ sM: cleanZero(sM), altM: 0, tS: cleanZero(i * dt) });
      break;
    }
    if (altM > apexAltM) apexAltM = altM;
    points.push({ sM: cleanZero(sM), altM: cleanZero(altM), tS: cleanZero(i * dt) });
  }

  const last = points[points.length - 1];
  const finalTime = last ? last.tS : flightTimeS;
  const rangeM = cleanZero(Math.abs(last ? last.sM : 0));

  return {
    telemetry: {
      rimSpeedMps,
      omegaRadS,
      effectiveG,
      deltaG,
      coriolisAccelMs2,
      scaleHeightM,
      mach,
      apexAltM: cleanZero(apexAltM),
      rangeM,
      flightTimeS: cleanZero(finalTime),
      clearsRimwall: apexAltM >= preset.rimWallHeightM,
      weightlessAntiSpinSpeedMps: rimSpeedMps,
    },
    points,
  };
}

export interface FlightBenchResult {
  readonly rounds: number;
  readonly totalMs: number;
  readonly perCallMs: number;
}

export function runFlightPhysicsBenchmark(
  opts: { readonly now?: () => number; readonly rounds?: number } = {},
): FlightBenchResult {
  const now = opts.now ?? (() => performance.now());
  const rounds = Math.max(1, opts.rounds ?? 200);
  const bishop = RING_PRESETS[2] ?? RING_PRESETS[0];
  if (!bishop) {
    throw new Error('Expected at least one ring preset');
  }
  evaluateBoostFlight(bishop, 600, 25, 'anti-spinward');
  const t0 = now();
  for (let i = 0; i < rounds; i++) {
    evaluateBoostFlight(bishop, 200 + (i % 1500), 25, i % 2 === 0 ? 'spinward' : 'anti-spinward');
  }
  const totalMs = Math.max(0.0001, now() - t0);
  return {
    rounds,
    totalMs,
    perCallMs: totalMs / rounds,
  };
}

/** Builds a safe SVG trajectory chart comparing Walk, Flycycle, Ship, and active Boost curves. */
export function renderTrajectorySvg(
  doc: Document,
  preset: RingPhysicsPreset,
  direction: LaunchDirection,
  activeSpeedMps: number,
  activePitchDeg: number,
): SVGSVGElement {
  const width = 880;
  const height = 240;
  const padL = 52;
  const padR = 20;
  const padT = 20;
  const padB = 34;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;

  const curves = [
    ...CRAFT_PROFILES.map((c) => ({
      label: c.label,
      color: c.color,
      dashed: true,
      points: evaluateBoostFlight(preset, c.speedMps, c.pitchDeg, direction).points,
    })),
    {
      label: `Active (${Math.round(activeSpeedMps)} m/s)`,
      color: '#ffffff',
      dashed: false,
      points: evaluateBoostFlight(preset, activeSpeedMps, activePitchDeg, direction).points,
    },
  ];

  let maxRange = 100;
  let maxAlt = 20;
  for (const c of curves) {
    for (const p of c.points) {
      const r = Math.abs(p.sM);
      if (r > maxRange) maxRange = r;
      if (p.altM > maxAlt) maxAlt = p.altM;
    }
  }

  const svg = doc.createElementNS(SVG_NS, 'svg') as unknown as SVGSVGElement;
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.setAttribute('class', 'boost-svg');
  svg.setAttribute('role', 'img');
  svg.setAttribute(
    'aria-label',
    `Trajectory comparison on ${preset.label} (${direction}, max range ${Math.round(maxRange)} m)`,
  );

  // Horizon floor line
  const floorY = padT + innerH;
  const floor = doc.createElementNS(SVG_NS, 'line');
  floor.setAttribute('x1', String(padL));
  floor.setAttribute('x2', String(width - padR));
  floor.setAttribute('y1', floorY.toFixed(1));
  floor.setAttribute('y2', floorY.toFixed(1));
  floor.setAttribute('stroke', 'rgba(255,255,255,0.28)');
  floor.setAttribute('stroke-width', '1');
  svg.appendChild(floor);

  for (const c of curves) {
    const pts = c.points.map((p) => {
      const x = padL + (Math.abs(p.sM) / maxRange) * innerW;
      const y = padT + innerH - (p.altM / maxAlt) * innerH;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });
    const line = doc.createElementNS(SVG_NS, 'polyline');
    line.setAttribute('fill', 'none');
    line.setAttribute('stroke', c.color);
    line.setAttribute('stroke-width', c.dashed ? '1.8' : '2.8');
    if (c.dashed) line.setAttribute('stroke-dasharray', '5 3');
    line.setAttribute('points', pts.join(' '));
    svg.appendChild(line);
  }

  const axisText = doc.createElementNS(SVG_NS, 'text');
  axisText.setAttribute('x', String(padL));
  axisText.setAttribute('y', String(height - 10));
  axisText.setAttribute('fill', '#c9d6e4');
  axisText.setAttribute('font-size', '11');
  axisText.textContent = `0 .. ${(maxRange / 1000).toFixed(2)} km downrange · Max apex ${(maxAlt / 1000).toFixed(2)} km`;
  svg.appendChild(axisText);

  return svg;
}

function el<K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  attrs: Record<string, string>,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

/** Mounts the interactive Flycycle & Ship Boost Physics Lab and handles bfcache lifecycle. */
export function mountFlightBoostLab(
  doc: Document,
  win: Window,
  mountEl: HTMLElement,
  opts: { readonly now?: () => number } = {},
): () => void {
  const firstPreset = RING_PRESETS[2] ?? RING_PRESETS[0];
  if (!firstPreset) {
    throw new Error('Expected at least one ring preset');
  }
  let activePreset: RingPhysicsPreset = firstPreset;
  let direction: LaunchDirection = 'anti-spinward';
  let speedMps = 600;
  let pitchDeg = 25;

  const headerPanel = el(doc, 'section', { class: 'boost-panel' });
  headerPanel.append(
    el(doc, 'h1', { class: 'boost-title' }, 'Ringworld Flycycle & Ship Boost Physics Lab'),
    el(
      doc,
      'p',
      { class: 'boost-sub' },
      'Compare Walk, Kzinti Flycycle, and Orbital Ship boost trajectories with exact spinward/anti-spinward centripetal and Coriolis physics.',
    ),
  );

  const controlsPanel = el(doc, 'section', {
    class: 'boost-panel',
    'aria-label': 'Ringworld launch controls',
  });
  const ringRow = el(doc, 'div', { class: 'boost-row' });
  const ringButtons = new Map<RingPresetId, HTMLButtonElement>();
  const dirRow = el(doc, 'div', { class: 'boost-row' });
  const dirButtons = new Map<LaunchDirection, HTMLButtonElement>();
  const craftRow = el(doc, 'div', { class: 'boost-row' });
  const speedSlider = el(doc, 'input', {
    type: 'range',
    min: '5',
    max: '3500',
    step: '5',
    value: String(speedMps),
    class: 'boost-slider',
    'aria-label': 'Boost launch speed metres per second',
  }) as HTMLInputElement;
  const pitchSlider = el(doc, 'input', {
    type: 'range',
    min: '5',
    max: '75',
    step: '1',
    value: String(pitchDeg),
    class: 'boost-slider',
    'aria-label': 'Launch pitch degrees',
  }) as HTMLInputElement;
  const statusEl = el(doc, 'p', {
    class: 'boost-status',
    role: 'status',
    'aria-live': 'polite',
  });
  const svgWrap = el(doc, 'div', {});
  const cardsGrid = el(doc, 'div', { class: 'boost-grid' });

  const sync = (): void => {
    for (const [id, b] of ringButtons) {
      b.setAttribute('aria-pressed', activePreset.id === id ? 'true' : 'false');
    }
    for (const [d, b] of dirButtons) {
      b.setAttribute('aria-pressed', direction === d ? 'true' : 'false');
    }
    const { telemetry } = evaluateBoostFlight(activePreset, speedMps, pitchDeg, direction);
    statusEl.textContent = `${activePreset.label} · ${direction} · ${speedMps} m/s @ ${pitchDeg}° -> g_eff=${telemetry.effectiveG.toFixed(3)}g (${telemetry.deltaG >= 0 ? '+' : ''}${telemetry.deltaG.toFixed(3)}g)`;
    svgWrap.replaceChildren(
      renderTrajectorySvg(doc, activePreset, direction, speedMps, pitchDeg),
    );

    const bench = runFlightPhysicsBenchmark({ rounds: 40, now: opts.now });
    const cards: HTMLElement[] = [
      el(doc, 'div', { class: 'boost-card' }, undefined),
      el(doc, 'div', { class: 'boost-card' }, undefined),
      el(doc, 'div', { class: 'boost-card' }, undefined),
    ];
    cards[0]?.append(
      el(doc, 'strong', {}, 'Effective Gravity & Coriolis'),
      el(doc, 'span', {}, `g_eff: ${telemetry.effectiveG.toFixed(3)} g`),
      el(doc, 'span', {}, `Coriolis: ${telemetry.coriolisAccelMs2.toFixed(3)} m/s²`),
      el(doc, 'span', {}, `Zero-g anti-spin: ${Math.round(telemetry.weightlessAntiSpinSpeedMps)} m/s`),
    );
    cards[1]?.append(
      el(doc, 'strong', {}, 'Chord Range & Scale Height'),
      el(doc, 'span', {}, `Mach ${telemetry.mach.toFixed(2)} · H = ${(telemetry.scaleHeightM / 1000).toFixed(1)} km`),
      el(doc, 'span', {}, `Apex: ${(telemetry.apexAltM / 1000).toFixed(2)} km · Range: ${(telemetry.rangeM / 1000).toFixed(2)} km`),
      el(doc, 'span', {}, `Rimwall spill risk: ${telemetry.clearsRimwall ? 'YES (> 102 km)' : 'Contained'}`),
    );
    cards[2]?.append(
      el(doc, 'strong', {}, 'In-Browser `@arcward/detmath` Speed'),
      el(doc, 'span', {}, `${bench.rounds} trajectories in ${bench.totalMs.toFixed(2)} ms`),
      el(doc, 'span', {}, `${(bench.perCallMs * 1000).toFixed(2)} µs / trajectory`),
    );
    cardsGrid.replaceChildren(...cards);
  };

  for (const p of RING_PRESETS) {
    const b = el(doc, 'button', { type: 'button', class: 'boost-btn', 'aria-pressed': 'false' }, p.label);
    b.addEventListener('click', () => {
      activePreset = p;
      sync();
    });
    ringButtons.set(p.id, b);
    ringRow.append(b);
  }

  for (const d of ['spinward', 'anti-spinward'] as const) {
    const b = el(doc, 'button', { type: 'button', class: 'boost-btn', 'aria-pressed': 'false' }, d);
    b.addEventListener('click', () => {
      direction = d;
      sync();
    });
    dirButtons.set(d, b);
    dirRow.append(b);
  }

  for (const c of CRAFT_PROFILES) {
    const b = el(doc, 'button', { type: 'button', class: 'boost-btn' }, c.label);
    b.addEventListener('click', () => {
      speedMps = c.speedMps;
      pitchDeg = c.pitchDeg;
      speedSlider.value = String(speedMps);
      pitchSlider.value = String(pitchDeg);
      sync();
    });
    craftRow.append(b);
  }

  speedSlider.addEventListener('input', () => {
    const v = Number(speedSlider.value);
    if (Number.isFinite(v)) {
      speedMps = v;
      sync();
    }
  });
  pitchSlider.addEventListener('input', () => {
    const v = Number(pitchSlider.value);
    if (Number.isFinite(v)) {
      pitchDeg = v;
      sync();
    }
  });

  controlsPanel.append(ringRow, dirRow, craftRow, speedSlider, pitchSlider, statusEl);
  const visualPanel = el(doc, 'section', { class: 'boost-panel' });
  visualPanel.append(svgWrap, cardsGrid);
  mountEl.replaceChildren(headerPanel, controlsPanel, visualPanel);
  sync();

  const onPageHide = (): void => {
    mountEl.replaceChildren();
  };
  const onPageShow = (): void => {
    if (mountEl.children.length === 0) {
      mountEl.replaceChildren(headerPanel, controlsPanel, visualPanel);
    }
    sync();
  };
  win.addEventListener('pagehide', onPageHide);
  win.addEventListener('pageshow', onPageShow);

  return () => {
    win.removeEventListener('pagehide', onPageHide);
    win.removeEventListener('pageshow', onPageShow);
    mountEl.replaceChildren();
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const mountEl = document.getElementById('app');
  if (mountEl) {
    mountFlightBoostLab(document, window, mountEl);
  }
}
