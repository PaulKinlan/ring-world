import type { RingSpec } from '../../packages/core/src/index.ts';
import {
  clamp,
  datan2,
  dcos,
  dsin,
  dsqrt,
  floorMod,
} from '../../packages/detmath/src/index.ts';

export type PresetId = 'great' | 'small' | 'bishop';
export type AccelG = 0.5 | 1.0 | 2.0;

export interface TransitPreset {
  readonly id: PresetId;
  readonly label: string;
  readonly defaultTripKm: number;
  readonly maxTripKm: number;
  readonly spec: RingSpec;
}

export interface TransitProfilePoint {
  readonly progress: number;
  readonly speedMps: number;
  readonly spinwardEffectiveG: number;
  readonly coriolisAccelMps2: number;
  readonly bankAngleDeg: number;
  readonly netLoadG: number;
}

export interface RegimeComparison {
  readonly accelG: AccelG;
  readonly tripDurationS: number;
  readonly peakSpeedMps: number;
  readonly netEnergyKwhPerPax: number;
  readonly peakBankDeg: number;
}

export interface TransitSnapshot {
  readonly preset: TransitPreset;
  readonly accelG: AccelG;
  readonly tripDistanceKm: number;
  readonly headingDeg: number;
  readonly spinSpeedMps: number;
  readonly omegaRadS: number;
  readonly tripDurationS: number;
  readonly peakSpeedMps: number;
  readonly netEnergyKwhPerPax: number;
  readonly peakCoriolisAccelMps2: number;
  readonly peakBankDeg: number;
  readonly minEffectiveG: number;
  readonly maxEffectiveG: number;
  readonly peakNetLoadG: number;
  readonly spinCancelRisk: boolean;
  readonly regimes: readonly [RegimeComparison, RegimeComparison, RegimeComparison];
  readonly profile: readonly TransitProfilePoint[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const PI = 3.141592653589793;
const DEG_TO_RAD = PI / 180;
const RAD_TO_DEG = 180 / PI;
const G0_MPS2 = 9.80665;
const PAX_MASS_KG = 205; // 85 kg passenger + 120 kg vacuum maglev pod structural share.
const REGEN_EFFICIENCY = 0.88;

export const TRANSIT_PRESETS: Record<PresetId, TransitPreset> = {
  great: {
    id: 'great',
    label: 'Great Ring (153M km)',
    defaultTripKm: 100_000,
    maxTripKm: 2_000_000,
    spec: {
      gen: 'transit-sim-1',
      name: 'Great Ring',
      seed: 101n,
      ringClass: 'great',
      radiusM: 1.53e11,
      widthM: 1.6e9,
      circumferenceM: 961_327_351_200,
      gravityG: 1,
      spinMps: 1_224_903,
      rotationS: 784_819,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [1, 0.97, 0.9],
        angularRadiusRad: 0.00465,
      },
      light: {
        kind: 'squares',
        plates: {
          count: 20,
          plateRadiusM: 3.06e10,
          angularLength: 0.15707963267948966,
          periodS: 1_728_000,
          phase: 0,
        },
      },
      oceanFraction: 0.36,
      atmosphere: { density: 1, tintRGB: [0.13, 0.37, 1], haze: 0.24 },
      condition: 'pristine',
      rimWallHeightM: 1_600_000,
    },
  },
  small: {
    id: 'small',
    label: 'Small Ring (5,000 km)',
    defaultTripKm: 4_000,
    maxTripKm: 15_700,
    spec: {
      gen: 'transit-sim-1',
      name: 'Small Ring',
      seed: 202n,
      ringClass: 'small',
      radiusM: 5.0e6,
      widthM: 3.2e5,
      circumferenceM: 31_415_926.5,
      gravityG: 1,
      spinMps: 7_002,
      rotationS: 4_487,
      star: {
        starClass: 'yellow',
        luminositySun: 1,
        colorRGB: [0.98, 0.96, 0.91],
        angularRadiusRad: 0.00465,
      },
      light: {
        kind: 'orbital',
        orbit: {
          tiltRad: 0.35,
          dayLengthS: 43_200,
          phase: 0,
        },
      },
      oceanFraction: 0.42,
      atmosphere: { density: 0.95, tintRGB: [0.15, 0.52, 1], haze: 0.18 },
      condition: 'pristine',
      rimWallHeightM: 3.0e5,
    },
  },
  bishop: {
    id: 'bishop',
    label: 'Bishop Ring (1,000 km)',
    defaultTripKm: 1_000,
    maxTripKm: 3_140,
    spec: {
      gen: 'transit-sim-1',
      name: 'Bishop Ring',
      seed: 303n,
      ringClass: 'bishop',
      radiusM: 1.0e6,
      widthM: 5.0e5,
      circumferenceM: 6_283_185.3,
      gravityG: 1,
      spinMps: 3_132,
      rotationS: 2_006,
      star: {
        starClass: 'white',
        luminositySun: 1.15,
        colorRGB: [0.9, 0.94, 1],
        angularRadiusRad: 0.0038,
      },
      light: {
        kind: 'artificial',
        artificial: {
          kind: 'track-sun',
          dayLengthS: 28_800,
          phase: 0,
          condition: 1,
        },
      },
      oceanFraction: 0.3,
      atmosphere: { density: 0.85, tintRGB: [0.11, 0.29, 1], haze: 0.12 },
      condition: 'pristine',
      rimWallHeightM: 2.0e5,
    },
  },
};

export const HEADING_PRESETS: readonly {
  readonly id: string;
  readonly label: string;
  readonly deg: number;
}[] = [
  { id: 'spinward', label: 'Spinward (0°)', deg: 0 },
  { id: 'cross', label: 'Cross-Ring (90°)', deg: 90 },
  { id: 'antispin', label: 'Anti-Spinward (180°)', deg: 180 },
];

export const ACCEL_REGIMES: readonly AccelG[] = [0.5, 1.0, 2.0];

function maxVal(a: number, b: number): number {
  return a > b ? a : b;
}

function absVal(x: number): number {
  return x < 0 ? -x : x;
}

function roundInt(x: number): number {
  return x >= 0 ? (x + 0.5) | 0 : (x - 0.5) | 0;
}

function formatFixed(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '0';
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0 s';
  if (seconds < 120) return `${formatFixed(seconds, 1)} s`;
  if (seconds < 7200) return `${formatFixed(seconds / 60, 1)} min`;
  return `${formatFixed(seconds / 3600, 2)} h`;
}

// Compute brachistochrone kinematics for distance `dM` and acceleration `accelG`.
export function computeBrachistochrone(
  distanceM: number,
  accelG: number,
): {
  readonly tripDurationS: number;
  readonly peakSpeedMps: number;
  readonly netEnergyKwhPerPax: number;
} {
  const safeDist = maxVal(0, Number.isFinite(distanceM) ? distanceM : 0);
  const safeAccel = maxVal(0.05, Number.isFinite(accelG) ? accelG : 1) * G0_MPS2;
  const tripDurationS = safeDist > 0 ? 2 * dsqrt(safeDist / safeAccel) : 0;
  const peakSpeedMps = safeDist > 0 ? dsqrt(safeAccel * safeDist) : 0;
  const peakKineticJ = 0.5 * PAX_MASS_KG * peakSpeedMps * peakSpeedMps;
  const netJ = peakKineticJ * (1 - REGEN_EFFICIENCY);
  const netEnergyKwhPerPax = netJ / 3_600_000;
  return { tripDurationS, peakSpeedMps, netEnergyKwhPerPax };
}

// Exact Coriolis banking cant angle: datan2(2 * omega * v_cross, g_eff).
export function computeCoriolisBankDeg(
  omegaRadS: number,
  crossVelocityMps: number,
  effectiveFloorG: number,
): {
  readonly coriolisAccelMps2: number;
  readonly bankAngleDeg: number;
} {
  const coriolisAccelMps2 = 2 * omegaRadS * crossVelocityMps;
  const floorAccelMps2 = maxVal(0.05 * G0_MPS2, effectiveFloorG * G0_MPS2);
  const cantRad = datan2(coriolisAccelMps2, floorAccelMps2);
  return {
    coriolisAccelMps2,
    bankAngleDeg: cantRad * RAD_TO_DEG,
  };
}

export function simulateBuilderTransit(
  preset: TransitPreset,
  accelG: AccelG = 1.0,
  tripDistanceKm = preset.defaultTripKm,
  headingDeg = 90,
): TransitSnapshot {
  const safeKm = clamp(
    Number.isFinite(tripDistanceKm) ? tripDistanceKm : preset.defaultTripKm,
    20,
    preset.maxTripKm,
  );
  const safeHeading = floorMod(Number.isFinite(headingDeg) ? headingDeg : 90, 360);
  const headingRad = safeHeading * DEG_TO_RAD;
  const cosSpin = dcos(headingRad);
  const sinCross = dsin(headingRad);

  const spec = preset.spec;
  const spinSpeedMps = dsqrt(spec.gravityG * G0_MPS2 * spec.radiusM);
  const omegaRadS = spec.radiusM > 0 ? spinSpeedMps / spec.radiusM : 0;

  const evalRegime = (gRegime: AccelG): RegimeComparison => {
    const k = computeBrachistochrone(safeKm * 1000, gRegime);
    const midSpinG =
      (spinSpeedMps + k.peakSpeedMps * cosSpin) *
      (spinSpeedMps + k.peakSpeedMps * cosSpin) /
      (spec.radiusM * G0_MPS2);
    const { bankAngleDeg } = computeCoriolisBankDeg(omegaRadS, k.peakSpeedMps * sinCross, midSpinG);
    return {
      accelG: gRegime,
      tripDurationS: k.tripDurationS,
      peakSpeedMps: k.peakSpeedMps,
      netEnergyKwhPerPax: k.netEnergyKwhPerPax,
      peakBankDeg: bankAngleDeg,
    };
  };

  const regimes: readonly [RegimeComparison, RegimeComparison, RegimeComparison] = [
    evalRegime(0.5),
    evalRegime(1.0),
    evalRegime(2.0),
  ];

  const mainKin = computeBrachistochrone(safeKm * 1000, accelG);
  const points = 25;
  const profile: TransitProfilePoint[] = [];
  let peakCoriolisAccelMps2 = 0;
  let peakBankDeg = 0;
  let minEffectiveG = Number.POSITIVE_INFINITY;
  let maxEffectiveG = 0;
  let peakNetLoadG = 0;
  let spinCancelRisk = false;

  for (let i = 0; i < points; i++) {
    const p = i / (points - 1);
    // Triangular brachistochrone velocity ramps linearly 0 -> v_peak (p <= 0.5) -> 0 (p >= 0.5).
    const speedFrac = p <= 0.5 ? 2 * p : 2 * (1 - p);
    const speedMps = mainKin.peakSpeedMps * speedFrac;
    const vSpinward = speedMps * cosSpin;
    const vCross = speedMps * sinCross;
    const inertialTangent = spinSpeedMps + vSpinward;
    if (inertialTangent <= 0) {
      spinCancelRisk = true;
    }
    const spinwardEffectiveG = (inertialTangent * inertialTangent) / (spec.radiusM * G0_MPS2);
    const { coriolisAccelMps2, bankAngleDeg } = computeCoriolisBankDeg(
      omegaRadS,
      vCross,
      spinwardEffectiveG,
    );

    // Combined floor gravity + longitudinal acceleration (`accelG`) + Coriolis load (`g0` units).
    const floorN = spinwardEffectiveG * G0_MPS2;
    const netAccelMps2 = dsqrt(
      floorN * floorN +
        coriolisAccelMps2 * coriolisAccelMps2 +
        accelG * G0_MPS2 * (accelG * G0_MPS2),
    );
    const netLoadG = netAccelMps2 / G0_MPS2;

    if (absVal(coriolisAccelMps2) > peakCoriolisAccelMps2) {
      peakCoriolisAccelMps2 = absVal(coriolisAccelMps2);
    }
    if (absVal(bankAngleDeg) > peakBankDeg) {
      peakBankDeg = absVal(bankAngleDeg);
    }
    if (spinwardEffectiveG < minEffectiveG) minEffectiveG = spinwardEffectiveG;
    if (spinwardEffectiveG > maxEffectiveG) maxEffectiveG = spinwardEffectiveG;
    if (netLoadG > peakNetLoadG) peakNetLoadG = netLoadG;

    profile.push({
      progress: p,
      speedMps,
      spinwardEffectiveG,
      coriolisAccelMps2,
      bankAngleDeg,
      netLoadG,
    });
  }

  return {
    preset,
    accelG,
    tripDistanceKm: safeKm,
    headingDeg: safeHeading,
    spinSpeedMps,
    omegaRadS,
    tripDurationS: mainKin.tripDurationS,
    peakSpeedMps: mainKin.peakSpeedMps,
    netEnergyKwhPerPax: mainKin.netEnergyKwhPerPax,
    peakCoriolisAccelMps2,
    peakBankDeg,
    minEffectiveG: Number.isFinite(minEffectiveG) ? minEffectiveG : 1,
    maxEffectiveG,
    peakNetLoadG,
    spinCancelRisk,
    regimes,
    profile,
  };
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

export function renderTransitProfileSvg(
  doc: Document,
  snapshot: TransitSnapshot,
): SVGSVGElement {
  const width = 620;
  const height = 320;
  const padL = 48;
  const padR = 20;
  const padT = 26;
  const padB = 42;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const baseY = padT + plotH;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'profile-svg',
    role: 'img',
    'aria-label': `${snapshot.preset.label} brachistochrone velocity and Coriolis cant profile across trip`,
  });

  svg.appendChild(
    svgEl(doc, 'title', {}, 'Brachistochrone velocity, effective-g, and Coriolis bank angle profile'),
  );

  const mapX = (p: number): number => padL + clamp(p, 0, 1) * plotW;
  const mapY = (norm01: number): number => baseY - clamp(norm01, 0, 1) * plotH;

  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const y = mapY(frac);
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: padL,
        y1: y,
        x2: width - padR,
        y2: y,
        stroke: '#1e293b',
        'stroke-width': 1,
        'stroke-dasharray': frac === 0 ? '' : '3 4',
      }),
    );
  }

  // Midpoint flip-burn vertical marker.
  const midX = mapX(0.5);
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: midX,
      y1: padT,
      x2: midX,
      y2: baseY,
      stroke: '#334155',
      'stroke-width': 1.5,
      'stroke-dasharray': '4 3',
    }),
  );

  const maxSpeed = maxVal(1, snapshot.peakSpeedMps);
  const maxGScale = maxVal(2.0, snapshot.maxEffectiveG * 1.15);

  let speedPath = '';
  let gPath = '';
  let bankPath = '';
  for (let i = 0; i < snapshot.profile.length; i++) {
    const pt = snapshot.profile[i];
    const x = mapX(pt.progress);
    const cmd = i === 0 ? 'M' : ' L';
    speedPath += `${cmd} ${x} ${mapY(pt.speedMps / maxSpeed)}`;
    gPath += `${cmd} ${x} ${mapY(pt.spinwardEffectiveG / maxGScale)}`;
    bankPath += `${cmd} ${x} ${mapY(absVal(pt.bankAngleDeg) / 90)}`;
  }

  svg.appendChild(svgEl(doc, 'path', { d: speedPath, fill: 'none', stroke: '#38bdf8', 'stroke-width': 2.5 }));
  svg.appendChild(svgEl(doc, 'path', { d: gPath, fill: 'none', stroke: '#34d399', 'stroke-width': 2.1 }));
  svg.appendChild(
    svgEl(doc, 'path', {
      d: bankPath,
      fill: 'none',
      stroke: '#f59e0b',
      'stroke-width': 2.1,
      'stroke-dasharray': '5 3',
    }),
  );

  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: padL, y: height - 12, fill: '#93a6c2', 'font-size': 10, 'text-anchor': 'start' },
      '0% Boost',
    ),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: midX, y: height - 12, fill: '#cbd5e1', 'font-size': 10, 'text-anchor': 'middle' },
      `50% Flip (${formatFixed(snapshot.peakSpeedMps / 1000, 2)} km/s)`,
    ),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: width - padR, y: height - 12, fill: '#93a6c2', 'font-size': 10, 'text-anchor': 'end' },
      '100% Decel',
    ),
  );

  return svg;
}

export function renderCoriolisBankingSvg(
  doc: Document,
  snapshot: TransitSnapshot,
): SVGSVGElement {
  const width = 420;
  const height = 270;
  const cx = width * 0.5;
  const cy = height * 0.52;
  const midPt = snapshot.profile[(snapshot.profile.length / 2) | 0];
  const cantDeg = midPt ? midPt.bankAngleDeg : 0;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'bank-svg',
    role: 'img',
    'aria-label': `Evacuated maglev capsule banked ${formatFixed(absVal(cantDeg), 1)} degrees against Coriolis force`,
  });

  svg.appendChild(
    svgEl(doc, 'title', {}, `Maglev tunnel Coriolis sidewall bank (${formatFixed(absVal(cantDeg), 1)} degrees)`),
  );

  // Evacuated tunnel circle & upright reference horizon.
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx,
      cy,
      r: 86,
      fill: '#0a1220',
      stroke: '#334155',
      'stroke-width': 2.5,
    }),
  );
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: cx - 104,
      y1: cy,
      x2: cx + 104,
      y2: cy,
      stroke: '#1e293b',
      'stroke-width': 1,
      'stroke-dasharray': '4 4',
    }),
  );

  // Banked train capsule group tilted by `cantDeg`.
  const group = svgEl(doc, 'g', {
    transform: `rotate(${formatFixed(-cantDeg, 2)} ${cx} ${cy})`,
  });
  group.appendChild(
    svgEl(doc, 'rect', {
      x: cx - 54,
      y: cy + 20,
      width: 108,
      height: 10,
      rx: 3,
      fill: '#475569',
    }),
  );
  group.appendChild(
    svgEl(doc, 'rect', {
      x: cx - 38,
      y: cy - 22,
      width: 76,
      height: 38,
      rx: 12,
      fill: '#1e3a5f',
      stroke: '#38bdf8',
      'stroke-width': 2,
    }),
  );
  svg.appendChild(group);

  // Coriolis horizontal thrust arrow when cross-ring velocity is non-zero.
  if (absVal(snapshot.peakCoriolisAccelMps2) > 0.05) {
    const dir = midPt && midPt.coriolisAccelMps2 < 0 ? -1 : 1;
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: cx,
        y1: cy,
        x2: cx + dir * 64,
        y2: cy,
        stroke: '#f59e0b',
        'stroke-width': 2.6,
      }),
    );
  }

  // Vertical effective-g vector downward.
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: cx,
      y1: cy,
      x2: cx,
      y2: cy + 62,
      stroke: '#34d399',
      'stroke-width': 2.4,
    }),
  );

  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: 14, y: 24, fill: '#f8fafc', 'font-size': 11, 'font-weight': 600 },
      `Midpoint Cant: ${formatFixed(absVal(cantDeg), 1)}° | Coriolis ${formatFixed(absVal(midPt?.coriolisAccelMps2 ?? 0), 2)} m/s^2`,
    ),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: 14, y: height - 12, fill: '#93a6c2', 'font-size': 10 },
      `Floor weight ${formatFixed(midPt?.spinwardEffectiveG ?? 1, 3)} g | Net load ${formatFixed(midPt?.netLoadG ?? 1, 2)} g`,
    ),
  );

  return svg;
}

export interface TransitController {
  readonly getSnapshot: () => TransitSnapshot;
  readonly setPreset: (id: PresetId) => void;
  readonly setAccelG: (g: AccelG) => void;
  readonly setTripDistanceKm: (km: number) => void;
  readonly setHeadingDeg: (deg: number) => void;
  readonly dispose: () => void;
}

export function mountBuilderTransitSim(
  root: HTMLElement,
  win?: Window,
): TransitController {
  const doc = root.ownerDocument;
  const hostWin = win ?? doc.defaultView ?? undefined;

  let currentPresetId: PresetId = 'small';
  let currentAccelG: AccelG = 1.0;
  let currentDistKm = TRANSIT_PRESETS[currentPresetId].defaultTripKm;
  let currentHeadingDeg = 90;
  let snapshot = simulateBuilderTransit(
    TRANSIT_PRESETS[currentPresetId],
    currentAccelG,
    currentDistKm,
    currentHeadingDeg,
  );
  let abortController: AbortController | null = null;

  const header = htmlEl(doc, 'header', 'panel');
  header.append(
    htmlEl(doc, 'h1', undefined, 'Ringworld Builder Hyper-Transit & Coriolis Banking Simulator'),
    htmlEl(
      doc,
      'p',
      undefined,
      'Brachistochrone maglev kinematics (0.5g / 1.0g / 2.0g), Coriolis sidewall cant angles, and spinward/anti-spinward effective-g across Great, Small, and Bishop Ringworlds (@arcward/detmath).',
    ),
  );

  const controlsPanel = htmlEl(doc, 'section', 'panel controls-grid');

  // Preset selector.
  const presetGroup = htmlEl(doc, 'div', 'control-group');
  presetGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Ring Scale & Spin Rate'));
  const presetRow = htmlEl(doc, 'div', 'button-row');
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  for (const id of ['great', 'small', 'bishop'] as const) {
    const btn = htmlEl(doc, 'button', undefined, TRANSIT_PRESETS[id].label);
    btn.type = 'button';
    btn.dataset.preset = id;
    presetButtons.set(id, btn);
    presetRow.appendChild(btn);
  }
  presetGroup.appendChild(presetRow);

  // Accel regime & Trip Distance controls.
  const accelGroup = htmlEl(doc, 'div', 'control-group');
  accelGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Accel Regime & Trip Distance'));
  const accelRow = htmlEl(doc, 'div', 'button-row');
  const accelButtons = new Map<AccelG, HTMLButtonElement>();
  for (const g of ACCEL_REGIMES) {
    const btn = htmlEl(doc, 'button', undefined, `${formatFixed(g, 1)} g`);
    btn.type = 'button';
    btn.dataset.accelG = String(g);
    accelButtons.set(g, btn);
    accelRow.appendChild(btn);
  }
  const distSlider = htmlEl(doc, 'input');
  distSlider.type = 'range';
  distSlider.min = '20';
  distSlider.max = String(TRANSIT_PRESETS[currentPresetId].maxTripKm);
  distSlider.step = '20';
  distSlider.setAttribute('aria-label', 'Transit route distance kilometers');
  const distReadout = htmlEl(doc, 'div', 'value-readout');
  accelGroup.append(accelRow, distSlider, distReadout);

  // Track Heading controls.
  const headingGroup = htmlEl(doc, 'div', 'control-group');
  headingGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Track Heading Bearing'));
  const headingSlider = htmlEl(doc, 'input');
  headingSlider.type = 'range';
  headingSlider.min = '0';
  headingSlider.max = '355';
  headingSlider.step = '5';
  headingSlider.setAttribute('aria-label', 'Track heading degrees relative to spinward');
  const headingReadout = htmlEl(doc, 'div', 'value-readout');
  const headingRow = htmlEl(doc, 'div', 'button-row');
  const headingButtons = new Map<string, { readonly deg: number; readonly el: HTMLButtonElement }>();
  for (const hp of HEADING_PRESETS) {
    const btn = htmlEl(doc, 'button', undefined, hp.label);
    btn.type = 'button';
    btn.dataset.headingStop = hp.id;
    headingButtons.set(hp.id, { deg: hp.deg, el: btn });
    headingRow.appendChild(btn);
  }
  headingGroup.append(headingSlider, headingReadout, headingRow);

  controlsPanel.append(presetGroup, accelGroup, headingGroup);

  // Stages.
  const stagesPanel = htmlEl(doc, 'section', 'panel stages-grid');
  const profileBox = htmlEl(doc, 'div', 'svg-box');
  const profileHost = htmlEl(doc, 'div');
  const legendRow = htmlEl(doc, 'div', 'legend-row');
  for (const [color, label] of [
    ['#38bdf8', 'Speed Curve (km/s)'],
    ['#34d399', 'Floor Effective-g'],
    ['#f59e0b', 'Coriolis Cant (dashed, 0..90°)'],
  ] as const) {
    const item = htmlEl(doc, 'span', 'legend-item');
    const swatch = htmlEl(doc, 'span', 'legend-swatch');
    swatch.style.backgroundColor = color;
    item.append(swatch, doc.createTextNode(label));
    legendRow.appendChild(item);
  }
  profileBox.append(profileHost, legendRow);

  const bankBox = htmlEl(doc, 'div', 'svg-box');
  const bankHost = htmlEl(doc, 'div');
  const bankNote = htmlEl(doc, 'div', 'value-readout');
  bankBox.append(bankHost, bankNote);
  stagesPanel.append(profileBox, bankBox);

  // Metric cards.
  const metricsGrid = htmlEl(doc, 'section', 'metrics-grid');
  const makeCard = (titleText: string) => {
    const card = htmlEl(doc, 'div', 'metric-card');
    const label = htmlEl(doc, 'span', 'label', titleText);
    const val = htmlEl(doc, 'span', 'val');
    const sub = htmlEl(doc, 'span', 'sub');
    card.append(label, val, sub);
    return { card, val, sub };
  };
  const cardTrip = makeCard('Selected Regime Duration');
  const cardEnergy = makeCard('Peak Speed & Energy');
  const cardCoriolis = makeCard('Coriolis & Bank Requirement');
  const cardRegimes = makeCard('0.5g / 1.0g / 2.0g Comparison');
  metricsGrid.append(cardTrip.card, cardEnergy.card, cardCoriolis.card, cardRegimes.card);

  const statusLine = htmlEl(doc, 'p', 'status-line');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  root.replaceChildren(header, controlsPanel, stagesPanel, metricsGrid, statusLine);

  const render = (announce: boolean): void => {
    snapshot = simulateBuilderTransit(
      TRANSIT_PRESETS[currentPresetId],
      currentAccelG,
      currentDistKm,
      currentHeadingDeg,
    );

    for (const [id, btn] of presetButtons) {
      btn.setAttribute('aria-pressed', id === currentPresetId ? 'true' : 'false');
    }
    for (const [g, btn] of accelButtons) {
      btn.setAttribute('aria-pressed', g === snapshot.accelG ? 'true' : 'false');
    }
    for (const [, hp] of headingButtons) {
      const diff = hp.deg - snapshot.headingDeg;
      hp.el.setAttribute('aria-pressed', (diff < 0 ? -diff : diff) < 3 ? 'true' : 'false');
    }

    distSlider.max = String(snapshot.preset.maxTripKm);
    distSlider.value = String(roundInt(snapshot.tripDistanceKm));
    distReadout.textContent = `Route ${roundInt(snapshot.tripDistanceKm)} km | ${formatFixed(snapshot.accelG, 1)} g flip at ${roundInt(snapshot.tripDistanceKm * 0.5)} km`;

    headingSlider.value = String(roundInt(snapshot.headingDeg));
    headingReadout.textContent = `Bearing ${roundInt(snapshot.headingDeg)}° | Spin v = ${formatFixed(snapshot.spinSpeedMps / 1000, 2)} km/s`;

    profileHost.replaceChildren(renderTransitProfileSvg(doc, snapshot));
    bankHost.replaceChildren(renderCoriolisBankingSvg(doc, snapshot));

    bankNote.textContent = snapshot.spinCancelRisk
      ? 'SPIN-CANCEL INVERSION: rail hold-down magnets engaged'
      : `Effective floor gravity range ${formatFixed(snapshot.minEffectiveG, 3)}–${formatFixed(snapshot.maxEffectiveG, 3)} g`;

    cardTrip.val.textContent = formatDuration(snapshot.tripDurationS);
    cardTrip.sub.textContent = `Peak net passenger load ${formatFixed(snapshot.peakNetLoadG, 2)} g`;

    cardEnergy.val.textContent = `${formatFixed(snapshot.peakSpeedMps / 1000, 2)} km/s`;
    cardEnergy.sub.textContent = `${formatFixed(snapshot.netEnergyKwhPerPax, 2)} kWh/pax (88% regen)`;

    cardCoriolis.val.textContent = `${formatFixed(snapshot.peakBankDeg, 1)}° max bank`;
    cardCoriolis.sub.textContent = `Peak Coriolis ${formatFixed(snapshot.peakCoriolisAccelMps2, 2)} m/s^2`;

    const [r05, r10, r20] = snapshot.regimes;
    cardRegimes.val.textContent = `${formatDuration(r05.tripDurationS)} / ${formatDuration(r10.tripDurationS)} / ${formatDuration(r20.tripDurationS)}`;
    cardRegimes.sub.textContent = `Peak ${formatFixed(r05.peakSpeedMps / 1000, 1)} / ${formatFixed(r10.peakSpeedMps / 1000, 1)} / ${formatFixed(r20.peakSpeedMps / 1000, 1)} km/s`;

    if (announce) {
      statusLine.textContent = `${snapshot.preset.label} ${roundInt(snapshot.tripDistanceKm)} km at ${formatFixed(snapshot.accelG, 1)} g (heading ${roundInt(snapshot.headingDeg)}°): ${formatDuration(snapshot.tripDurationS)}, peak ${formatFixed(snapshot.peakSpeedMps / 1000, 2)} km/s, max cant ${formatFixed(snapshot.peakBankDeg, 1)}°.`;
    }
  };

  const bindListeners = (): void => {
    if (abortController) return;
    abortController = new AbortController();
    const signal = abortController.signal;

    for (const [id, btn] of presetButtons) {
      btn.addEventListener(
        'click',
        () => {
          currentPresetId = id;
          currentDistKm = TRANSIT_PRESETS[id].defaultTripKm;
          render(true);
        },
        { signal },
      );
    }

    for (const [g, btn] of accelButtons) {
      btn.addEventListener(
        'click',
        () => {
          currentAccelG = g;
          render(true);
        },
        { signal },
      );
    }

    for (const [, hp] of headingButtons) {
      hp.el.addEventListener(
        'click',
        () => {
          currentHeadingDeg = hp.deg;
          render(true);
        },
        { signal },
      );
    }

    distSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(distSlider.value);
        if (Number.isFinite(val)) {
          currentDistKm = clamp(val, 20, TRANSIT_PRESETS[currentPresetId].maxTripKm);
          render(true);
        }
      },
      { signal },
    );

    headingSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(headingSlider.value);
        if (Number.isFinite(val)) {
          currentHeadingDeg = floorMod(val, 360);
          render(true);
        }
      },
      { signal },
    );
  };

  const unbindListeners = (): void => {
    if (!abortController) return;
    abortController.abort();
    abortController = null;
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
      },
      { signal: lifecycleAbort.signal },
    );
  }

  bindListeners();
  render(true);

  return {
    getSnapshot: () => snapshot,
    setPreset: (id: PresetId) => {
      currentPresetId = id;
      currentDistKm = TRANSIT_PRESETS[id].defaultTripKm;
      render(true);
    },
    setAccelG: (g: AccelG) => {
      currentAccelG = g;
      render(true);
    },
    setTripDistanceKm: (km: number) => {
      currentDistKm = clamp(km, 20, TRANSIT_PRESETS[currentPresetId].maxTripKm);
      render(true);
    },
    setHeadingDeg: (deg: number) => {
      currentHeadingDeg = floorMod(deg, 360);
      render(true);
    },
    dispose: () => {
      unbindListeners();
      lifecycleAbort.abort();
    },
  };
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const root = document.getElementById('app');
  if (root) {
    mountBuilderTransitSim(root, window);
  }
}
