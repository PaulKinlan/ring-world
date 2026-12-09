import type { LightSample, RingSpec } from '../../packages/core/src/index.ts';
import {
  clamp,
  dexp,
  dpow,
  dsqrt,
  floorMod,
  lerp,
} from '../../packages/detmath/src/index.ts';
import {
  createLightSample,
  dayLengthS,
  lightAtInto,
  timeForDayFraction,
} from '../../packages/light/src/index.ts';

export type PresetId = 'great' | 'small' | 'bishop';

export interface SkyOpticsPreset {
  readonly id: PresetId;
  readonly label: string;
  readonly archAlbedo: number;
  readonly spec: RingSpec;
}

export interface AltitudeOpticsSample {
  readonly altitudeKm: number;
  readonly airDensityNorm: number;
  readonly rayleighBlue: number;
  readonly rayleighGreen: number;
  readonly rayleighRed: number;
  readonly mieForwardScatter: number;
  readonly archTransmitted: number;
  readonly archContrastRatio: number;
  readonly skyRgb: readonly [number, number, number];
}

export interface SkyOpticsSnapshot {
  readonly preset: SkyOpticsPreset;
  readonly altitudeKm: number;
  readonly haze: number;
  readonly dayPhase: number;
  readonly scaleHeightKm: number;
  readonly archAngularDeg: number;
  readonly localSunVisible: number;
  readonly localSkyLight: number;
  readonly zenithArchSunVisible: number;
  readonly crossoverAltitudeKm: number | null;
  readonly selected: AltitudeOpticsSample;
  readonly profile: readonly AltitudeOpticsSample[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const PI = 3.141592653589793;
const FOUR_PI = 12.566370614359172;
const RAD_TO_DEG = 180 / PI;
const BASE_SCALE_HEIGHT_KM = 8.5;
const MIE_SCALE_HEIGHT_KM = 2.2;
const MIE_ASYMMETRY_G = 0.72;
const MAX_ALTITUDE_KM = 80;

export const SKY_OPTICS_PRESETS: Record<PresetId, SkyOpticsPreset> = {
  great: {
    id: 'great',
    label: 'Great Ring (Shadow Squares)',
    archAlbedo: 0.34,
    spec: {
      gen: 'optics-lab-1',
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
      atmosphere: { density: 1.0, tintRGB: [0.13, 0.37, 1], haze: 0.24 },
      condition: 'pristine',
      rimWallHeightM: 1_600_000,
    },
  },
  small: {
    id: 'small',
    label: 'Small Ring (Orbital)',
    archAlbedo: 0.38,
    spec: {
      gen: 'optics-lab-1',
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
      atmosphere: { density: 0.95, tintRGB: [0.15, 0.52, 1], haze: 0.2 },
      condition: 'pristine',
      rimWallHeightM: 3.0e5,
    },
  },
  bishop: {
    id: 'bishop',
    label: 'Bishop Ring (White Star)',
    archAlbedo: 0.42,
    spec: {
      gen: 'optics-lab-1',
      name: 'Bishop Ring',
      seed: 303n,
      ringClass: 'bishop',
      radiusM: 1.0e6,
      widthM: 5.0e5,
      circumferenceM: 6_283_185.3,
      gravityG: 0.85,
      spinMps: 2_887,
      rotationS: 2_176,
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
      atmosphere: { density: 0.85, tintRGB: [0.11, 0.29, 1], haze: 0.14 },
      condition: 'pristine',
      rimWallHeightM: 2.0e5,
    },
  },
};

export const ALTITUDE_STOPS: readonly {
  readonly id: string;
  readonly label: string;
  readonly km: number;
}[] = [
  { id: 'sea', label: 'Sea Level (0 km)', km: 0 },
  { id: 'tropo', label: 'Tropopause (12 km)', km: 12 },
  { id: 'strato', label: 'Stratopause (50 km)', km: 50 },
];

export const PHASE_STOPS: readonly {
  readonly id: string;
  readonly label: string;
  readonly phase: number;
}[] = [
  { id: 'umbra', label: 'Umbra (0.00)', phase: 0.0 },
  { id: 'twilight', label: 'Twilight (0.25)', phase: 0.25 },
  { id: 'noon', label: 'Noon (0.50)', phase: 0.5 },
  { id: 'dusk', label: 'Dusk (0.75)', phase: 0.75 },
];

function minVal(a: number, b: number): number {
  return a < b ? a : b;
}

function maxVal(a: number, b: number): number {
  return a > b ? a : b;
}

function roundInt(x: number): number {
  return x >= 0 ? (x + 0.5) | 0 : (x - 0.5) | 0;
}

function formatFixed(value: number, digits: number): string {
  return Number.isFinite(value) ? value.toFixed(digits) : '0';
}

export function scaleHeightKmForGravity(gravityG: number): number {
  const safeG = Number.isFinite(gravityG) && gravityG > 0.05 ? gravityG : 1;
  return BASE_SCALE_HEIGHT_KM / safeG;
}

// Henyey-Greenstein Mie forward-scattering phase function at cos(theta).
export function henyeyGreensteinPhase(cosTheta: number, asymmetryG = MIE_ASYMMETRY_G): number {
  const g = clamp(asymmetryG, -0.95, 0.95);
  const c = clamp(cosTheta, -1, 1);
  const denomBase = maxVal(1e-4, 1 + g * g - 2 * g * c);
  return (1 - g * g) / (FOUR_PI * denomBase * dsqrt(denomBase));
}

export function computeAltitudeOptics(
  preset: SkyOpticsPreset,
  altitudeKm: number,
  haze: number,
  localLight: LightSample,
  archLight: LightSample,
): AltitudeOpticsSample {
  const safeAlt = clamp(Number.isFinite(altitudeKm) ? altitudeKm : 0, 0, MAX_ALTITUDE_KM);
  const safeHaze = clamp(Number.isFinite(haze) ? haze : preset.spec.atmosphere.haze, 0, 1);
  const spec = preset.spec;
  const hKm = scaleHeightKmForGravity(spec.gravityG);

  const airDensityNorm = spec.atmosphere.density * dexp(-safeAlt / hKm);
  const hazeColumn = safeHaze * dexp(-safeAlt / MIE_SCALE_HEIGHT_KM);

  // Rayleigh spectral single-scattering optical depths at zenith.
  const tauB = 0.24 * airDensityNorm;
  const tauG = 0.11 * airDensityNorm;
  const tauR = 0.052 * airDensityNorm;

  const skyDrive = clamp(0.12 + 0.88 * localLight.skyLight, 0.02, 1) * spec.star.luminositySun;
  const twilightWarmShift = localLight.sunVisible > 0.05 && localLight.sunVisible < 0.7 ? 1.38 : 1.0;

  const rayleighBlue = clamp((1 - dexp(-tauB * 2.3)) * skyDrive, 0, 1.2);
  const rayleighGreen = clamp((1 - dexp(-tauG * 2.1)) * skyDrive, 0, 1.2);
  const rayleighRed = clamp((1 - dexp(-tauR * 2.0)) * skyDrive * twilightWarmShift, 0, 1.2);

  // Mie aerosol forward scattering peaking around solar halo / low haze angles.
  const forwardPhase = henyeyGreensteinPhase(0.76, MIE_ASYMMETRY_G);
  const mieForwardScatter = clamp(
    hazeColumn * forwardPhase * 0.42 * (0.15 + 0.85 * localLight.sunVisible) * spec.star.luminositySun,
    0,
    1.2,
  );

  // Opposite-side Ringworld Arch surface reflectance attenuated cleanly by overhead optical depth.
  const avgExtinctionTau = 0.13 * airDensityNorm + 0.22 * hazeColumn;
  const archTransmittance = dexp(-avgExtinctionTau);
  const archIntrinsic =
    0.36 *
    preset.archAlbedo *
    spec.star.luminositySun *
    clamp(0.06 + 0.94 * archLight.sunVisible, 0.02, 1);
  const archTransmitted = clamp(archIntrinsic * archTransmittance, 0, 1);

  const zenithRayleighLuminance =
    0.2126 * rayleighRed +
    0.7152 * rayleighGreen +
    0.0722 * rayleighBlue +
    0.55 * mieForwardScatter;
  const archContrastRatio = archTransmitted / maxVal(0.008, zenithRayleighLuminance);

  // Convert computed spectral scattering into displayable zenith sRGB swatch (star + atmosphere tint).
  const rawR =
    (rayleighRed * spec.star.colorRGB[0] * (0.45 + 0.55 * spec.atmosphere.tintRGB[0]) +
      mieForwardScatter * 0.65) *
    255;
  const rawG =
    (rayleighGreen * spec.star.colorRGB[1] * (0.45 + 0.55 * spec.atmosphere.tintRGB[1]) +
      mieForwardScatter * 0.62) *
    255;
  const rawB =
    (rayleighBlue * spec.star.colorRGB[2] * (0.4 + 0.85 * spec.atmosphere.tintRGB[2]) +
      mieForwardScatter * 0.52) *
    255;

  return {
    altitudeKm: safeAlt,
    airDensityNorm,
    rayleighBlue: minVal(1, rayleighBlue),
    rayleighGreen: minVal(1, rayleighGreen),
    rayleighRed: minVal(1, rayleighRed),
    mieForwardScatter: minVal(1, mieForwardScatter),
    archTransmitted,
    archContrastRatio,
    skyRgb: [roundInt(clamp(rawR, 4, 248)), roundInt(clamp(rawG, 7, 248)), roundInt(clamp(rawB, 14, 255))],
  };
}

export function sampleSkyOpticsProfile(
  preset: SkyOpticsPreset,
  altitudeKm = 0,
  haze = preset.spec.atmosphere.haze,
  dayPhase = 0.5,
): SkyOpticsSnapshot {
  const safeAlt = clamp(Number.isFinite(altitudeKm) ? altitudeKm : 0, 0, MAX_ALTITUDE_KM);
  const safeHaze = clamp(Number.isFinite(haze) ? haze : preset.spec.atmosphere.haze, 0, 1);
  const safePhase = floorMod(Number.isFinite(dayPhase) ? dayPhase : 0.5, 1);
  const spec = preset.spec;

  const localLight: LightSample = createLightSample();
  const archLight: LightSample = createLightSample();
  const timeS = timeForDayFraction(spec, 0, safePhase);
  lightAtInto(spec, 0, 0, timeS, localLight);
  lightAtInto(spec, spec.circumferenceM * 0.5, 0, timeS, archLight);

  const count = 41;
  const profile: AltitudeOpticsSample[] = [];
  let crossoverAltitudeKm: number | null = null;
  for (let i = 0; i < count; i++) {
    const h = lerp(0, MAX_ALTITUDE_KM, i / (count - 1));
    const sample = computeAltitudeOptics(preset, h, safeHaze, localLight, archLight);
    profile.push(sample);
    if (crossoverAltitudeKm === null && sample.archContrastRatio >= 1.0) {
      crossoverAltitudeKm = h;
    }
  }

  const selected = computeAltitudeOptics(preset, safeAlt, safeHaze, localLight, archLight);
  const archAngularDeg = (spec.widthM / (2 * spec.radiusM)) * RAD_TO_DEG;

  return {
    preset,
    altitudeKm: safeAlt,
    haze: safeHaze,
    dayPhase: safePhase,
    scaleHeightKm: scaleHeightKmForGravity(spec.gravityG),
    archAngularDeg,
    localSunVisible: localLight.sunVisible,
    localSkyLight: localLight.skyLight,
    zenithArchSunVisible: archLight.sunVisible,
    crossoverAltitudeKm,
    selected,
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

export function renderAtmosphereProfileSvg(
  doc: Document,
  snapshot: SkyOpticsSnapshot,
): SVGSVGElement {
  const width = 620;
  const height = 340;
  const padL = 48;
  const padR = 20;
  const padT = 26;
  const padB = 42;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const baseY = padT + plotH;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'optics-svg',
    role: 'img',
    'aria-label': `${snapshot.preset.label} spectral Rayleigh extinction, Mie haze, and Ringworld Arch luminance across 0 to 80 km altitude`,
  });

  svg.appendChild(
    svgEl(
      doc,
      'title',
      {},
      `${snapshot.preset.label} spectral transmittance and Arch contrast crossover`,
    ),
  );

  const mapX = (altKm: number): number => padL + clamp(altKm / MAX_ALTITUDE_KM, 0, 1) * plotW;
  const mapY = (val01: number): number => baseY - clamp(val01, 0, 1) * plotH;

  for (const tick of [0, 0.25, 0.5, 0.75, 1.0]) {
    const y = mapY(tick);
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: padL,
        y1: y,
        x2: width - padR,
        y2: y,
        stroke: '#1e293b',
        'stroke-width': 1,
        'stroke-dasharray': tick === 0 ? '' : '3 4',
      }),
    );
  }

  let pathBlue = '';
  let pathRed = '';
  let pathMie = '';
  let pathArch = '';
  for (let i = 0; i < snapshot.profile.length; i++) {
    const pt = snapshot.profile[i];
    const x = mapX(pt.altitudeKm);
    const cmd = i === 0 ? 'M' : ' L';
    pathBlue += `${cmd} ${x} ${mapY(pt.rayleighBlue)}`;
    pathRed += `${cmd} ${x} ${mapY(pt.rayleighRed)}`;
    pathMie += `${cmd} ${x} ${mapY(pt.mieForwardScatter)}`;
    pathArch += `${cmd} ${x} ${mapY(pt.archTransmitted)}`;
  }

  svg.appendChild(svgEl(doc, 'path', { d: pathBlue, fill: 'none', stroke: '#60a5fa', 'stroke-width': 2.4 }));
  svg.appendChild(
    svgEl(doc, 'path', {
      d: pathRed,
      fill: 'none',
      stroke: '#f87171',
      'stroke-width': 1.8,
      'stroke-dasharray': '5 3',
    }),
  );
  svg.appendChild(svgEl(doc, 'path', { d: pathMie, fill: 'none', stroke: '#fbbf24', 'stroke-width': 2.0 }));
  svg.appendChild(svgEl(doc, 'path', { d: pathArch, fill: 'none', stroke: '#f8fafc', 'stroke-width': 2.5 }));

  // Crossover marker where Arch luminance surpasses Rayleigh sky glare.
  if (snapshot.crossoverAltitudeKm !== null) {
    const cx = mapX(snapshot.crossoverAltitudeKm);
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: cx,
        y1: padT,
        x2: cx,
        y2: baseY,
        stroke: '#34d399',
        'stroke-width': 1.4,
        'stroke-dasharray': '4 3',
      }),
    );
    svg.appendChild(
      svgEl(
        doc,
        'text',
        { x: cx + 4, y: padT + 14, fill: '#34d399', 'font-size': 10 },
        `Arch > Sky (${roundInt(snapshot.crossoverAltitudeKm)} km)`,
      ),
    );
  }

  // Selected altitude cursor.
  const selX = mapX(snapshot.altitudeKm);
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: selX,
      y1: padT,
      x2: selX,
      y2: baseY,
      stroke: '#38bdf8',
      'stroke-width': 1.8,
    }),
  );
  svg.appendChild(
    svgEl(doc, 'circle', {
      cx: selX,
      cy: mapY(snapshot.selected.archTransmitted),
      r: 4.5,
      fill: '#f8fafc',
      stroke: '#050811',
      'stroke-width': 1.5,
    }),
  );

  for (const km of [0, 20, 40, 60, 80]) {
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: mapX(km),
          y: height - 14,
          fill: '#93a6c2',
          'font-size': 10,
          'text-anchor': km === 0 ? 'start' : km === 80 ? 'end' : 'middle',
        },
        `${km} km`,
      ),
    );
  }

  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: padL - 6, y: padT + 8, fill: '#93a6c2', 'font-size': 10, 'text-anchor': 'end' },
      '1.0',
    ),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: padL - 6, y: baseY, fill: '#93a6c2', 'font-size': 10, 'text-anchor': 'end' },
      '0.0',
    ),
  );

  return svg;
}

export function renderSkyDomePreviewSvg(
  doc: Document,
  snapshot: SkyOpticsSnapshot,
): SVGSVGElement {
  const width = 420;
  const height = 270;
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'dome-svg',
    role: 'img',
    'aria-label': `Zenith sky color swatch and Ringworld overhead Arch ribbon (${formatFixed(snapshot.archAngularDeg, 1)} deg wide)`,
  });

  svg.appendChild(
    svgEl(doc, 'title', {}, 'Simulated zenith sky color and opposite Arch ribbon'),
  );

  const [r, g, b] = snapshot.selected.skyRgb;
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: 0,
      y: 0,
      width,
      height,
      fill: `rgb(${r}, ${g}, ${b})`,
    }),
  );

  // Distant Arch ribbon arcing overhead across zenith, width scaled cleanly by archAngularDeg.
  const ribbonWidthPx = clamp(dpow(snapshot.archAngularDeg, 0.55) * 8.5, 4, 52);
  const archGlow = clamp(snapshot.selected.archTransmitted * 1.4, 0.12, 0.96);
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: width * 0.5 - ribbonWidthPx * 0.5,
      y: 0,
      width: ribbonWidthPx,
      height,
      fill: `rgba(226, 238, 255, ${formatFixed(archGlow, 2)})`,
    }),
  );

  // Horizon scatter haze band along bottom edge.
  const hazeAlpha = clamp(snapshot.selected.mieForwardScatter * 1.15, 0.02, 0.65);
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: 0,
      y: height - 64,
      width,
      height: 64,
      fill: `rgba(251, 191, 36, ${formatFixed(hazeAlpha, 2)})`,
    }),
  );

  // Ground silhouette band.
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: 0,
      y: height - 28,
      width,
      height: 28,
      fill: '#070b14',
    }),
  );

  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: 14, y: 24, fill: '#f8fafc', 'font-size': 11, 'font-weight': 600 },
      `Zenith rgb(${r}, ${g}, ${b}) | Arch width ${formatFixed(snapshot.archAngularDeg, 2)}°`,
    ),
  );
  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: 14, y: height - 10, fill: '#93a6c2', 'font-size': 10 },
      `Altitude ${roundInt(snapshot.altitudeKm)} km | Far-side Arch sunlit ${roundInt(snapshot.zenithArchSunVisible * 100)}%`,
    ),
  );

  return svg;
}

export interface SkyOpticsController {
  readonly getSnapshot: () => SkyOpticsSnapshot;
  readonly setPreset: (id: PresetId) => void;
  readonly setAltitudeKm: (km: number) => void;
  readonly setHaze: (haze: number) => void;
  readonly setDayPhase: (phase: number) => void;
  readonly dispose: () => void;
}

export function mountSkyOpticsLab(
  root: HTMLElement,
  win?: Window,
): SkyOpticsController {
  const doc = root.ownerDocument;
  const hostWin = win ?? doc.defaultView ?? undefined;

  let currentPresetId: PresetId = 'small';
  let currentAltKm = 0;
  let currentHaze = SKY_OPTICS_PRESETS[currentPresetId].spec.atmosphere.haze;
  let currentPhase = 0.0;
  let snapshot = sampleSkyOpticsProfile(
    SKY_OPTICS_PRESETS[currentPresetId],
    currentAltKm,
    currentHaze,
    currentPhase,
  );
  let abortController: AbortController | null = null;

  const header = htmlEl(doc, 'header', 'panel');
  header.append(
    htmlEl(doc, 'h1', undefined, 'Ringworld Sky, Arch Luminance & Atmosphere Optics Lab'),
    htmlEl(
      doc,
      'p',
      undefined,
      'Spectral Rayleigh extinction, Henyey-Greenstein Mie haze, and overhead Ringworld Arch luminance driven by @arcward/light and @arcward/detmath across 0 to 80 km altitude.',
    ),
  );

  const controlsPanel = htmlEl(doc, 'section', 'panel controls-grid');

  // Presets.
  const presetGroup = htmlEl(doc, 'div', 'control-group');
  presetGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Ring Scale & Atmosphere'));
  const presetRow = htmlEl(doc, 'div', 'button-row');
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  for (const id of ['great', 'small', 'bishop'] as const) {
    const btn = htmlEl(doc, 'button', undefined, SKY_OPTICS_PRESETS[id].label);
    btn.type = 'button';
    btn.dataset.preset = id;
    presetButtons.set(id, btn);
    presetRow.appendChild(btn);
  }
  presetGroup.appendChild(presetRow);

  // Altitude & Haze controls.
  const altGroup = htmlEl(doc, 'div', 'control-group');
  altGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Altitude (0..80 km) & Mie Haze'));
  const altSlider = htmlEl(doc, 'input');
  altSlider.type = 'range';
  altSlider.min = '0';
  altSlider.max = '80';
  altSlider.step = '1';
  altSlider.setAttribute('aria-label', 'Observer altitude kilometers');
  const hazeSlider = htmlEl(doc, 'input');
  hazeSlider.type = 'range';
  hazeSlider.min = '0';
  hazeSlider.max = '1';
  hazeSlider.step = '0.02';
  hazeSlider.setAttribute('aria-label', 'Mie aerosol haze fraction');
  const altReadout = htmlEl(doc, 'div', 'value-readout');
  const altBtnRow = htmlEl(doc, 'div', 'button-row');
  const altButtons = new Map<string, { readonly km: number; readonly el: HTMLButtonElement }>();
  for (const stop of ALTITUDE_STOPS) {
    const btn = htmlEl(doc, 'button', undefined, stop.label);
    btn.type = 'button';
    btn.dataset.altStop = stop.id;
    altButtons.set(stop.id, { km: stop.km, el: btn });
    altBtnRow.appendChild(btn);
  }
  altGroup.append(altSlider, hazeSlider, altReadout, altBtnRow);

  // Day Phase controls.
  const phaseGroup = htmlEl(doc, 'div', 'control-group');
  phaseGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Shadow-Square / Day Phase'));
  const phaseSlider = htmlEl(doc, 'input');
  phaseSlider.type = 'range';
  phaseSlider.min = '0';
  phaseSlider.max = '1';
  phaseSlider.step = '0.01';
  phaseSlider.setAttribute('aria-label', 'Shadow-Square day fraction phase');
  const phaseReadout = htmlEl(doc, 'div', 'value-readout');
  const phaseBtnRow = htmlEl(doc, 'div', 'button-row');
  const phaseButtons = new Map<string, { readonly phase: number; readonly el: HTMLButtonElement }>();
  for (const stop of PHASE_STOPS) {
    const btn = htmlEl(doc, 'button', undefined, stop.label);
    btn.type = 'button';
    btn.dataset.phaseStop = stop.id;
    phaseButtons.set(stop.id, { phase: stop.phase, el: btn });
    phaseBtnRow.appendChild(btn);
  }
  phaseGroup.append(phaseSlider, phaseReadout, phaseBtnRow);

  controlsPanel.append(presetGroup, altGroup, phaseGroup);

  // Stages.
  const stagesPanel = htmlEl(doc, 'section', 'panel stages-grid');
  const chartBox = htmlEl(doc, 'div', 'svg-box');
  const chartHost = htmlEl(doc, 'div');
  const legendRow = htmlEl(doc, 'div', 'legend-row');
  for (const [color, label] of [
    ['#60a5fa', 'Rayleigh Blue (450 nm)'],
    ['#f87171', 'Rayleigh Red (dashed)'],
    ['#fbbf24', 'Mie Aerosol Haze'],
    ['#f8fafc', 'Overhead Arch Radiance'],
  ] as const) {
    const item = htmlEl(doc, 'span', 'legend-item');
    const swatch = htmlEl(doc, 'span', 'legend-swatch');
    swatch.style.backgroundColor = color;
    item.append(swatch, doc.createTextNode(label));
    legendRow.appendChild(item);
  }
  chartBox.append(chartHost, legendRow);

  const domeBox = htmlEl(doc, 'div', 'svg-box');
  const domeHost = htmlEl(doc, 'div');
  const domeNote = htmlEl(doc, 'div', 'value-readout');
  domeBox.append(domeHost, domeNote);

  stagesPanel.append(chartBox, domeBox);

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
  const cardScatter = makeCard('Rayleigh Blue / Red');
  const cardArch = makeCard('Arch Contrast & Crossover');
  const cardColumn = makeCard('Air Column & Scale Height');
  const cardCycle = makeCard('Local vs Far-Side Light');
  metricsGrid.append(cardScatter.card, cardArch.card, cardColumn.card, cardCycle.card);

  const statusLine = htmlEl(doc, 'p', 'status-line');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  root.replaceChildren(header, controlsPanel, stagesPanel, metricsGrid, statusLine);

  const render = (announce: boolean): void => {
    snapshot = sampleSkyOpticsProfile(
      SKY_OPTICS_PRESETS[currentPresetId],
      currentAltKm,
      currentHaze,
      currentPhase,
    );

    for (const [id, btn] of presetButtons) {
      btn.setAttribute('aria-pressed', id === currentPresetId ? 'true' : 'false');
    }
    for (const [, st] of altButtons) {
      const diff = st.km - snapshot.altitudeKm;
      st.el.setAttribute('aria-pressed', (diff < 0 ? -diff : diff) < 0.6 ? 'true' : 'false');
    }
    for (const [, st] of phaseButtons) {
      const diff = st.phase - snapshot.dayPhase;
      st.el.setAttribute('aria-pressed', (diff < 0 ? -diff : diff) < 0.015 ? 'true' : 'false');
    }

    altSlider.value = String(roundInt(snapshot.altitudeKm));
    hazeSlider.value = formatFixed(snapshot.haze, 2);
    altReadout.textContent = `Altitude ${roundInt(snapshot.altitudeKm)} km | Haze ${formatFixed(snapshot.haze, 2)} | Density ${formatFixed(snapshot.selected.airDensityNorm * 100, 1)}%`;

    phaseSlider.value = formatFixed(snapshot.dayPhase, 2);
    phaseReadout.textContent = `Phase ${formatFixed(snapshot.dayPhase, 2)} | Sun ${roundInt(snapshot.localSunVisible * 100)}% | Day ${roundInt(dayLengthS(snapshot.preset.spec) / 3600)} h`;

    chartHost.replaceChildren(renderAtmosphereProfileSvg(doc, snapshot));
    domeHost.replaceChildren(renderSkyDomePreviewSvg(doc, snapshot));

    const sel = snapshot.selected;
    domeNote.textContent = `Contrast ratio ${formatFixed(sel.archContrastRatio, 2)}x (${sel.archContrastRatio >= 1 ? 'Arch dominates zenith' : 'Rayleigh sky brighter'})`;

    cardScatter.val.textContent = `${formatFixed(sel.rayleighBlue, 3)} / ${formatFixed(sel.rayleighRed, 3)}`;
    cardScatter.sub.textContent = `Mie haze ${formatFixed(sel.mieForwardScatter, 3)} | Sky rgb(${sel.skyRgb.join(', ')})`;

    cardArch.val.textContent = `${formatFixed(sel.archTransmitted, 3)} rad`;
    cardArch.sub.textContent =
      snapshot.crossoverAltitudeKm !== null
        ? `Crossover at ${roundInt(snapshot.crossoverAltitudeKm)} km | Width ${formatFixed(snapshot.archAngularDeg, 2)}°`
        : `No daytime crossover < 80 km | Width ${formatFixed(snapshot.archAngularDeg, 2)}°`;

    cardColumn.val.textContent = `H = ${formatFixed(snapshot.scaleHeightKm, 1)} km`;
    cardColumn.sub.textContent = `Column ${formatFixed(sel.airDensityNorm, 4)} atm`;

    cardCycle.val.textContent = `Local ${roundInt(snapshot.localSunVisible * 100)}%`;
    cardCycle.sub.textContent = `Opposite Arch ${roundInt(snapshot.zenithArchSunVisible * 100)}% sunlit`;

    if (announce) {
      statusLine.textContent = `${snapshot.preset.label} at ${roundInt(snapshot.altitudeKm)} km (phase ${formatFixed(snapshot.dayPhase, 2)}): Rayleigh B ${formatFixed(sel.rayleighBlue, 2)}, Arch ${formatFixed(sel.archTransmitted, 2)}, contrast ${formatFixed(sel.archContrastRatio, 2)}x.`;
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
          currentHaze = SKY_OPTICS_PRESETS[id].spec.atmosphere.haze;
          render(true);
        },
        { signal },
      );
    }

    for (const [, st] of altButtons) {
      st.el.addEventListener(
        'click',
        () => {
          currentAltKm = st.km;
          render(true);
        },
        { signal },
      );
    }

    for (const [, st] of phaseButtons) {
      st.el.addEventListener(
        'click',
        () => {
          currentPhase = st.phase;
          render(true);
        },
        { signal },
      );
    }

    altSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(altSlider.value);
        if (Number.isFinite(val)) {
          currentAltKm = clamp(val, 0, MAX_ALTITUDE_KM);
          render(true);
        }
      },
      { signal },
    );

    hazeSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(hazeSlider.value);
        if (Number.isFinite(val)) {
          currentHaze = clamp(val, 0, 1);
          render(true);
        }
      },
      { signal },
    );

    phaseSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(phaseSlider.value);
        if (Number.isFinite(val)) {
          currentPhase = floorMod(val, 1);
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
      currentHaze = SKY_OPTICS_PRESETS[id].spec.atmosphere.haze;
      render(true);
    },
    setAltitudeKm: (km: number) => {
      currentAltKm = clamp(km, 0, MAX_ALTITUDE_KM);
      render(true);
    },
    setHaze: (haze: number) => {
      currentHaze = clamp(haze, 0, 1);
      render(true);
    },
    setDayPhase: (phase: number) => {
      currentPhase = floorMod(phase, 1);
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
    mountSkyOpticsLab(root, window);
  }
}
