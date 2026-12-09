import type { LightSample, RingSpec } from '../../packages/core/src/index.ts';
import {
  clamp,
  dexp,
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

export interface CaveGeologyPreset {
  readonly id: PresetId;
  readonly label: string;
  readonly lithology: string;
  readonly overburdenDepthM: number;
  readonly scrithPlateThicknessM: number;
  readonly baseChamberLengthM: number;
  readonly baseChamberWidthM: number;
  readonly baseChamberHeightM: number;
  readonly wallAbsorptionCoeff: number;
  readonly scrithReflectivity: number;
  readonly ambientCaveTempC: number;
  readonly ruinGlyphCount: number;
  readonly spec: RingSpec;
}

export interface ResonanceMode {
  readonly label: string;
  readonly nx: number;
  readonly ny: number;
  readonly nz: number;
  readonly frequencyHz: number;
  readonly amplitude: number;
}

export interface GlyphInterval {
  readonly glyphId: string;
  readonly intervalName: string;
  readonly ratioLabel: string;
  readonly frequencyHz: number;
  readonly phaseRad: number;
}

export interface CaveArcheologySnapshot {
  readonly preset: CaveGeologyPreset;
  readonly dayPhase: number;
  readonly chamberScale: number;
  readonly waterTableFraction: number;
  readonly chamberLengthM: number;
  readonly chamberWidthM: number;
  readonly chamberHeightM: number;
  readonly chamberVolumeM3: number;
  readonly speedOfSoundMps: number;
  readonly rt60Seconds: number;
  readonly sunVisible: number;
  readonly skyLight: number;
  readonly starwellShaftLux: number;
  readonly scrithExposed: boolean;
  readonly modes: readonly ResonanceMode[];
  readonly glyphs: readonly GlyphInterval[];
}

const SVG_NS = 'http://www.w3.org/2000/svg';
const SCRITH_PLATE_THICKNESS_M = 30;
const SURFACE_SOLAR_LUX = 105_000;
const TWO_PI = 6.283185307179586;

export const CAVE_PRESETS: Record<PresetId, CaveGeologyPreset> = {
  great: {
    id: 'great',
    label: 'Great Ring — Deep Starwell Karst',
    lithology: 'Dolomitic limestone & Builder basalt resting on 30 m Scrith',
    overburdenDepthM: 145,
    scrithPlateThicknessM: SCRITH_PLATE_THICKNESS_M,
    baseChamberLengthM: 64,
    baseChamberWidthM: 38,
    baseChamberHeightM: 22,
    wallAbsorptionCoeff: 0.14,
    scrithReflectivity: 0.992,
    ambientCaveTempC: 11.5,
    ruinGlyphCount: 5,
    spec: {
      gen: 'cave-lab-1',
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
    label: 'Small Ring — Basalt Lava Tube',
    lithology: 'Vesicular basalt tube shielding an illuminated Builder conduit',
    overburdenDepthM: 88,
    scrithPlateThicknessM: SCRITH_PLATE_THICKNESS_M,
    baseChamberLengthM: 42,
    baseChamberWidthM: 18,
    baseChamberHeightM: 14,
    wallAbsorptionCoeff: 0.22,
    scrithReflectivity: 0.99,
    ambientCaveTempC: 14.0,
    ruinGlyphCount: 4,
    spec: {
      gen: 'cave-lab-1',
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
    label: 'Bishop Ring — Scrith Vault Ruin',
    lithology: 'Shallow regolith vault uncovering bare mirror-polished Scrith floor',
    overburdenDepthM: 52,
    scrithPlateThicknessM: SCRITH_PLATE_THICKNESS_M,
    baseChamberLengthM: 28,
    baseChamberWidthM: 24,
    baseChamberHeightM: 16,
    wallAbsorptionCoeff: 0.09,
    scrithReflectivity: 0.996,
    ambientCaveTempC: 9.0,
    ruinGlyphCount: 5,
    spec: {
      gen: 'cave-lab-1',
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

export const PHASE_STOPS: readonly {
  readonly id: string;
  readonly label: string;
  readonly phase: number;
}[] = [
  { id: 'umbra', label: 'Umbra (0.00)', phase: 0.0 },
  { id: 'dusk', label: 'Terminator (0.25)', phase: 0.25 },
  { id: 'noon', label: 'Starwell Noon (0.50)', phase: 0.5 },
];

const GLYPH_INTERVAL_SPECS: readonly {
  readonly ratio: number;
  readonly name: string;
  readonly ratioLabel: string;
}[] = [
  { ratio: 1.0, name: 'Fundamental Vault Tone', ratioLabel: '1:1' },
  { ratio: 1.5, name: 'Builder Fifth Chime', ratioLabel: '3:2' },
  { ratio: 2.0, name: 'First Octave Harmonics', ratioLabel: '2:1' },
  { ratio: 2.6666666667, name: 'Starwell Shaft Fourth', ratioLabel: '8:3' },
  { ratio: 3.1415926536, name: 'Ring Pi Inharmonic Bell', ratioLabel: 'pi:1' },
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

export function computeCaveSpeedOfSound(tempC: number, humidityFraction: number): number {
  const safeTemp = clamp(Number.isFinite(tempC) ? tempC : 12, -50, 60);
  const safeHum = clamp(Number.isFinite(humidityFraction) ? humidityFraction : 0.4, 0, 1);
  // Ideal gas sound speed + minor moist air factor (~+0.6 m/s per saturated cave).
  return 331.3 * dsqrt(1 + safeTemp / 273.15) + 0.65 * safeHum;
}

export function computeChamberModeFrequency(
  speedOfSoundMps: number,
  lengthM: number,
  widthM: number,
  heightM: number,
  nx: number,
  ny: number,
  nz: number,
): number {
  const lx = lengthM > 0 ? nx / lengthM : 0;
  const ly = widthM > 0 ? ny / widthM : 0;
  const lz = heightM > 0 ? nz / heightM : 0;
  return 0.5 * speedOfSoundMps * dsqrt(lx * lx + ly * ly + lz * lz);
}

export function analyzeCaveAndArcheology(
  preset: CaveGeologyPreset,
  dayPhase = 0.5,
  chamberScale = 1.0,
  waterTableFraction = 0.42,
): CaveArcheologySnapshot {
  const phase = floorMod(Number.isFinite(dayPhase) ? dayPhase : 0.5, 1);
  const scale = clamp(Number.isFinite(chamberScale) ? chamberScale : 1, 0.5, 2.0);
  const waterFrac = clamp(Number.isFinite(waterTableFraction) ? waterTableFraction : 0.4, 0, 1);

  const lengthM = preset.baseChamberLengthM * scale;
  const widthM = preset.baseChamberWidthM * scale;
  const heightM = preset.baseChamberHeightM * scale;
  const volumeM3 = lengthM * widthM * heightM;

  // Compute @arcward/light Starwell skylight illumination entering the cavern shaft.
  const lightOut: LightSample = createLightSample();
  const timeS = timeForDayFraction(preset.spec, 0, phase);
  lightAtInto(preset.spec, 0, 0, timeS, lightOut);
  const zenithCos = clamp(lightOut.sunDirLocal[2], 0.05, 1);
  // Shaft column bounces & scatters sunlight down depth `overburdenDepthM` into the Builder chamber.
  const shaftTransmittance = dexp(-0.0085 * preset.overburdenDepthM);
  const directShaftLux =
    SURFACE_SOLAR_LUX * preset.spec.star.luminositySun * lightOut.sunVisible * zenithCos * shaftTransmittance;
  const diffuseSkyLux = 1800 * lightOut.skyLight * dexp(-0.006 * preset.overburdenDepthM);
  const starwellShaftLux = directShaftLux + diffuseSkyLux;

  // Standing wave cavity acoustic solver (Rayleigh 3D modes + Sabine RT60).
  const speedOfSoundMps = computeCaveSpeedOfSound(preset.ambientCaveTempC, waterFrac);
  const floorArea = lengthM * widthM;
  const ceilingArea = floorArea;
  const wallArea = 2 * heightM * (lengthM + widthM);

  // Bare Scrith floor reflects sound virtually lossless (alpha = 1 - scrithReflectivity); water absorbs slightly more, rock fills walls.
  const scrithAlpha = 1 - preset.scrithReflectivity;
  const poolArea = floorArea * minVal(0.9, waterFrac);
  const dryFloorArea = maxVal(0, floorArea - poolArea);
  const rockAbsorption =
    (wallArea + ceilingArea) * preset.wallAbsorptionCoeff + dryFloorArea * scrithAlpha;
  const waterAbsorption = poolArea * 0.035;
  const moistAirAbsorption = 0.0018 * volumeM3 * (0.3 + waterFrac);
  const totalSabineA = maxVal(1.5, rockAbsorption + waterAbsorption + moistAirAbsorption);
  const rt60Seconds = clamp((0.161 * volumeM3) / totalSabineA, 0.35, 14.0);

  // Compute lowest fundamental axial + tangential/oblique standing-wave eigenmodes.
  const modeTriples: readonly [string, number, number, number, number][] = [
    ['Axial L (1,0,0)', 1, 0, 0, 1.0],
    ['Axial W (0,1,0)', 0, 1, 0, 0.88],
    ['Axial H (0,0,1)', 0, 0, 1, 0.92],
    ['Tangential (1,1,0)', 1, 1, 0, 0.72],
    ['Tangential (2,0,1)', 2, 0, 1, 0.64],
    ['Oblique (2,1,1)', 2, 1, 1, 0.54],
  ];
  const modes: ResonanceMode[] = [];
  for (const [label, nx, ny, nz, amp] of modeTriples) {
    modes.push({
      label,
      nx,
      ny,
      nz,
      frequencyHz: computeChamberModeFrequency(speedOfSoundMps, lengthM, widthM, heightM, nx, ny, nz),
      amplitude: amp * clamp(rt60Seconds / 5.5, 0.35, 1.0),
    });
  }

  // Tune Echo-Stone Builder glyph harmonic bank off chamber vertical height mode shifted into audible register.
  const baseVerticalHz = computeChamberModeFrequency(
    speedOfSoundMps,
    lengthM,
    widthM,
    heightM,
    0,
    0,
    1,
  );
  // Project sub-bass vault fundamental x8 into Echo-Stone crystal chime band (~60..900 Hz).
  const chimeRootHz = clamp(baseVerticalHz * 8, 48, 360);
  const glyphs: GlyphInterval[] = [];
  for (let i = 0; i < preset.ruinGlyphCount; i++) {
    const spec = GLYPH_INTERVAL_SPECS[i % GLYPH_INTERVAL_SPECS.length];
    glyphs.push({
      glyphId: `G-${i + 1}`,
      intervalName: spec.name,
      ratioLabel: spec.ratioLabel,
      frequencyHz: chimeRootHz * spec.ratio,
      phaseRad: ((i + 1) / preset.ruinGlyphCount) * TWO_PI * 0.5,
    });
  }

  return {
    preset,
    dayPhase: phase,
    chamberScale: scale,
    waterTableFraction: waterFrac,
    chamberLengthM: lengthM,
    chamberWidthM: widthM,
    chamberHeightM: heightM,
    chamberVolumeM3: volumeM3,
    speedOfSoundMps,
    rt60Seconds,
    sunVisible: lightOut.sunVisible,
    skyLight: lightOut.skyLight,
    starwellShaftLux,
    scrithExposed: true,
    modes,
    glyphs,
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

export function renderGeologicalStrataSvg(
  doc: Document,
  snapshot: CaveArcheologySnapshot,
): SVGSVGElement {
  const width = 620;
  const height = 370;
  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'strata-svg',
    role: 'img',
    'aria-label': `${snapshot.preset.label} subterranean cavern, water table, Starwell skylight shaft, and 30 m Scrith cross-section`,
  });

  svg.appendChild(
    svgEl(
      doc,
      'title',
      {},
      `${snapshot.preset.label} geological cross-section and Starwell skylight shaft`,
    ),
  );

  // Layer bands: Sky/Surface (0..52), Topsoil (52..68), Limestone/Basalt (68..304), 30m Scrith Plate (304..344), Vacuum Space below (344..370).
  const surfaceY = 58;
  const rockTopY = 72;
  const scrithTopY = 302;
  const scrithBotY = 342;

  // Sky tint scaled by @arcward/light skyLight.
  const skyBright = roundInt(lerp(8, 38, snapshot.skyLight));
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: 0,
      y: 0,
      width,
      height: surfaceY,
      fill: `rgb(${skyBright}, ${roundInt(skyBright * 1.4)}, ${roundInt(skyBright * 2.1)})`,
    }),
  );

  // Topsoil & surface flora strip.
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: 0,
      y: surfaceY,
      width,
      height: rockTopY - surfaceY,
      fill: '#1f4d36',
    }),
  );

  // Geological rock overburden.
  const rockFill = snapshot.preset.id === 'small' ? '#1e2430' : '#262b38';
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: 0,
      y: rockTopY,
      width,
      height: scrithTopY - rockTopY,
      fill: rockFill,
    }),
  );

  // Subterranean water-table strata dashed line behind chamber.
  const waterTableY = lerp(scrithTopY - 8, scrithTopY - 78, snapshot.waterTableFraction);
  svg.appendChild(
    svgEl(doc, 'line', {
      x1: 0,
      y1: waterTableY,
      x2: width,
      y2: waterTableY,
      stroke: 'rgba(59, 130, 246, 0.35)',
      'stroke-width': 1.5,
      'stroke-dasharray': '5 4',
    }),
  );

  // 30 m Scrith structural ring floor foundation.
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: 0,
      y: scrithTopY,
      width,
      height: scrithBotY - scrithTopY,
      fill: '#64748b',
      stroke: '#cbd5e1',
      'stroke-width': 1.2,
    }),
  );

  // Cavern cavity silhouette sitting down on the Scrith foundation.
  const cavHalfW = lerp(110, 235, clamp((snapshot.chamberScale - 0.5) / 1.5, 0, 1));
  const cavHeightPx = lerp(85, 165, clamp((snapshot.chamberScale - 0.5) / 1.5, 0, 1));
  const cavLeft = width * 0.5 - cavHalfW;
  const cavRight = width * 0.5 + cavHalfW;
  const cavCeilingY = scrithTopY - cavHeightPx;

  const vaultPath = `M ${cavLeft} ${scrithTopY} C ${cavLeft} ${cavCeilingY}, ${cavRight} ${cavCeilingY}, ${cavRight} ${scrithTopY} Z`;
  svg.appendChild(
    svgEl(doc, 'path', {
      d: vaultPath,
      fill: '#0a0e17',
      stroke: '#475569',
      'stroke-width': 2,
    }),
  );

  // Subterranean water pool inside cavern floor.
  if (snapshot.waterTableFraction > 0.04) {
    const poolTop = maxVal(cavCeilingY + 24, waterTableY);
    const poolHeight = maxVal(4, scrithTopY - poolTop);
    svg.appendChild(
      svgEl(doc, 'rect', {
        x: cavLeft + 14,
        y: poolTop,
        width: cavHalfW * 2 - 28,
        height: poolHeight,
        fill: 'rgba(37, 99, 235, 0.55)',
      }),
    );
  }

  // Starwell Skylight Shaft breaching overburden directly into Builder chamber ceiling.
  const shaftX = width * 0.44;
  const shaftHalfW = 16;
  svg.appendChild(
    svgEl(doc, 'rect', {
      x: shaftX - shaftHalfW,
      y: surfaceY,
      width: shaftHalfW * 2,
      height: cavCeilingY + 28 - surfaceY,
      fill: '#0f172a',
      stroke: '#334155',
      'stroke-width': 1,
    }),
  );

  // Illuminated Starwell sunbeam cone driven by @arcward/light sunVisible & skyLight.
  const beamOpacity = clamp(0.08 + 0.48 * snapshot.sunVisible, 0.05, 0.6);
  const beamSpread = shaftHalfW + 46;
  svg.appendChild(
    svgEl(doc, 'polygon', {
      points: `${shaftX - shaftHalfW + 2},${surfaceY} ${shaftX + shaftHalfW - 2},${surfaceY} ${shaftX + beamSpread},${scrithTopY} ${shaftX - beamSpread},${scrithTopY}`,
      fill: `rgba(251, 191, 36, ${formatFixed(beamOpacity, 2)})`,
    }),
  );

  // Builder Ruin Shrine & Echo-Stone Pillars inside vault.
  const glyphCount = snapshot.glyphs.length;
  for (let i = 0; i < glyphCount; i++) {
    const t = glyphCount > 1 ? i / (glyphCount - 1) : 0.5;
    const gx = lerp(width * 0.5 - cavHalfW * 0.62, width * 0.5 + cavHalfW * 0.62, t);
    const pillarH = 26 + (i % 2) * 10;
    svg.appendChild(
      svgEl(doc, 'rect', {
        x: gx - 6,
        y: scrithTopY - pillarH,
        width: 12,
        height: pillarH,
        rx: 2,
        fill: '#334155',
        stroke: '#c084fc',
        'stroke-width': 1.3,
      }),
    );
    svg.appendChild(
      svgEl(doc, 'circle', {
        cx: gx,
        cy: scrithTopY - pillarH + 7,
        r: 2.8,
        fill: '#c084fc',
      }),
    );
  }

  // Labels.
  const labels: readonly { readonly x: number; readonly y: number; readonly text: string }[] = [
    { x: 14, y: 42, text: `Ring Surface (${roundInt(snapshot.starwellShaftLux)} lux Starwell bottom)` },
    { x: 14, y: rockTopY + 20, text: `${snapshot.preset.overburdenDepthM} m Overburden` },
    { x: shaftX + 24, y: rockTopY + 48, text: 'Starwell Shaft' },
    { x: 14, y: scrithTopY + 24, text: '30 m Scrith Floor Foundation (99%+ acoustic mirror)' },
  ];
  for (const lbl of labels) {
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: lbl.x,
          y: lbl.y,
          fill: lbl.y > scrithTopY ? '#05070d' : '#cbd5e1',
          'font-size': 11,
          'font-weight': 600,
        },
        lbl.text,
      ),
    );
  }

  return svg;
}

export function renderResonanceSpectrumSvg(
  doc: Document,
  snapshot: CaveArcheologySnapshot,
): SVGSVGElement {
  const width = 440;
  const height = 270;
  const padL = 42;
  const padR = 16;
  const padT = 26;
  const padB = 42;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const baseLineY = padT + plotH;

  const svg = svgEl(doc, 'svg', {
    viewBox: `0 0 ${width} ${height}`,
    class: 'reverb-svg',
    role: 'img',
    'aria-label': 'Chamber standing-wave acoustic modes and Echo-Stone glyph harmonic spectrum',
  });

  svg.appendChild(
    svgEl(doc, 'title', {}, 'Chamber standing-wave modes & Builder glyph harmonic frequencies'),
  );

  // Grid & horizontal reference lines.
  for (const frac of [0, 0.5, 1]) {
    const y = baseLineY - frac * plotH;
    svg.appendChild(
      svgEl(doc, 'line', {
        x1: padL,
        y1: y,
        x2: width - padR,
        y2: y,
        stroke: '#1e293b',
        'stroke-width': 1,
      }),
    );
  }

  // Plot Echo-Stone glyph harmonic peaks alongside structural chamber modes in normalized frequency slots.
  const totalSlots = snapshot.modes.length + snapshot.glyphs.length;
  const stepW = plotW / maxVal(1, totalSlots);

  for (let i = 0; i < snapshot.modes.length; i++) {
    const m = snapshot.modes[i];
    const barH = clamp(m.amplitude, 0.08, 1) * (plotH * 0.85);
    const x = padL + i * stepW + stepW * 0.18;
    const barW = stepW * 0.64;
    svg.appendChild(
      svgEl(doc, 'rect', {
        x,
        y: baseLineY - barH,
        width: barW,
        height: barH,
        rx: 2,
        fill: '#38bdf8',
      }),
    );
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: x + barW * 0.5,
          y: baseLineY + 14,
          fill: '#93a6c2',
          'font-size': 9,
          'text-anchor': 'middle',
        },
        `${roundInt(m.frequencyHz)}`,
      ),
    );
  }

  for (let j = 0; j < snapshot.glyphs.length; j++) {
    const g = snapshot.glyphs[j];
    const slot = snapshot.modes.length + j;
    const chimeAmp = clamp(0.85 - j * 0.08, 0.3, 0.95);
    const barH = chimeAmp * (plotH * 0.9);
    const x = padL + slot * stepW + stepW * 0.18;
    const barW = stepW * 0.64;
    // Oscillating wave stem to visually distinguish Builder crystal chimes.
    svg.appendChild(
      svgEl(doc, 'rect', {
        x,
        y: baseLineY - barH,
        width: barW,
        height: barH,
        rx: 2,
        fill: '#c084fc',
      }),
    );
    svg.appendChild(
      svgEl(
        doc,
        'text',
        {
          x: x + barW * 0.5,
          y: baseLineY + 14,
          fill: '#c084fc',
          'font-size': 9,
          'text-anchor': 'middle',
        },
        `${roundInt(g.frequencyHz)}`,
      ),
    );
  }

  svg.appendChild(
    svgEl(
      doc,
      'text',
      { x: padL, y: height - 8, fill: '#93a6c2', 'font-size': 10, 'text-anchor': 'start' },
      'Blue: Cavity Modes (Hz) | Violet: Echo-Stone Glyphs (Hz)',
    ),
  );

  return svg;
}

export interface CaveArcheologyController {
  readonly getSnapshot: () => CaveArcheologySnapshot;
  readonly setPreset: (id: PresetId) => void;
  readonly setDayPhase: (phase: number) => void;
  readonly setChamberScale: (scale: number) => void;
  readonly setWaterTable: (frac: number) => void;
  readonly dispose: () => void;
}

export function mountCaveArcheologyLab(
  root: HTMLElement,
  win?: Window,
): CaveArcheologyController {
  const doc = root.ownerDocument;
  const hostWin = win ?? doc.defaultView ?? undefined;

  let currentPresetId: PresetId = 'great';
  let currentPhase = 0.5;
  let currentScale = 1.0;
  let currentWater = 0.42;
  let snapshot = analyzeCaveAndArcheology(
    CAVE_PRESETS[currentPresetId],
    currentPhase,
    currentScale,
    currentWater,
  );
  let abortController: AbortController | null = null;

  const header = htmlEl(doc, 'header', 'panel');
  header.append(
    htmlEl(
      doc,
      'h1',
      undefined,
      'Ringworld Underground Caves, 30 m Scrith Bedrock & Builder Archeology Lab',
    ),
    htmlEl(
      doc,
      'p',
      undefined,
      'Starwell skylight shaft penetration (@arcward/light), geological overburden over 30 m Scrith, Sabine RT60 cavity reverb, and Echo-Stone Builder glyph harmonic intervals (@arcward/detmath).',
    ),
  );

  const controlsPanel = htmlEl(doc, 'section', 'panel controls-grid');

  // Preset buttons.
  const presetGroup = htmlEl(doc, 'div', 'control-group');
  presetGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Ring Cavern & Lithology'));
  const presetRow = htmlEl(doc, 'div', 'button-row');
  const presetButtons = new Map<PresetId, HTMLButtonElement>();
  for (const id of ['great', 'small', 'bishop'] as const) {
    const btn = htmlEl(doc, 'button', undefined, CAVE_PRESETS[id].label);
    btn.type = 'button';
    btn.dataset.preset = id;
    presetButtons.set(id, btn);
    presetRow.appendChild(btn);
  }
  presetGroup.appendChild(presetRow);

  // Starwell Day Phase controls.
  const phaseGroup = htmlEl(doc, 'div', 'control-group');
  phaseGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Starwell Skylight Day Phase'));
  const phaseSlider = htmlEl(doc, 'input');
  phaseSlider.type = 'range';
  phaseSlider.min = '0';
  phaseSlider.max = '1';
  phaseSlider.step = '0.01';
  phaseSlider.setAttribute('aria-label', 'Starwell day fraction phase');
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

  // Vault Scale & Water Table sliders.
  const cavGroup = htmlEl(doc, 'div', 'control-group');
  cavGroup.appendChild(htmlEl(doc, 'span', 'control-label', 'Cavern Vault Scale & Water Table'));
  const scaleSlider = htmlEl(doc, 'input');
  scaleSlider.type = 'range';
  scaleSlider.min = '0.5';
  scaleSlider.max = '2.0';
  scaleSlider.step = '0.05';
  scaleSlider.setAttribute('aria-label', 'Builder cavern size scale factor');
  const waterSlider = htmlEl(doc, 'input');
  waterSlider.type = 'range';
  waterSlider.min = '0';
  waterSlider.max = '1';
  waterSlider.step = '0.02';
  waterSlider.setAttribute('aria-label', 'Subterranean water table level');
  const cavReadout = htmlEl(doc, 'div', 'value-readout');
  cavGroup.append(scaleSlider, waterSlider, cavReadout);

  controlsPanel.append(presetGroup, phaseGroup, cavGroup);

  // SVG stages.
  const stagesPanel = htmlEl(doc, 'section', 'panel stages-grid');
  const strataBox = htmlEl(doc, 'div', 'svg-box');
  const strataHost = htmlEl(doc, 'div');
  const legendRow = htmlEl(doc, 'div', 'legend-row');
  for (const [color, label] of [
    ['#fbbf24', 'Starwell Shaft Light'],
    ['#2563eb', 'Subterranean Water Table'],
    ['#64748b', '30 m Scrith Bedrock'],
    ['#c084fc', 'Echo-Stone Glyph Pillars'],
  ] as const) {
    const item = htmlEl(doc, 'span', 'legend-item');
    const swatch = htmlEl(doc, 'span', 'legend-swatch');
    swatch.style.backgroundColor = color;
    item.append(swatch, doc.createTextNode(label));
    legendRow.appendChild(item);
  }
  strataBox.append(strataHost, legendRow);

  const reverbBox = htmlEl(doc, 'div', 'svg-box');
  const reverbHost = htmlEl(doc, 'div');
  const reverbNote = htmlEl(doc, 'div', 'value-readout');
  reverbBox.append(reverbHost, reverbNote);

  stagesPanel.append(strataBox, reverbBox);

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
  const cardReverb = makeCard('Sabine Reverb & Sound Speed');
  const cardModes = makeCard('Lowest Vault Standing Mode');
  const cardGlyph = makeCard('Echo-Stone Glyph Harmonic');
  const cardStarwell = makeCard('Starwell Chamber Illumination');
  metricsGrid.append(cardReverb.card, cardModes.card, cardGlyph.card, cardStarwell.card);

  const statusLine = htmlEl(doc, 'p', 'status-line');
  statusLine.setAttribute('role', 'status');
  statusLine.setAttribute('aria-live', 'polite');

  root.replaceChildren(header, controlsPanel, stagesPanel, metricsGrid, statusLine);

  const render = (announce: boolean): void => {
    snapshot = analyzeCaveAndArcheology(
      CAVE_PRESETS[currentPresetId],
      currentPhase,
      currentScale,
      currentWater,
    );

    for (const [id, btn] of presetButtons) {
      btn.setAttribute('aria-pressed', id === currentPresetId ? 'true' : 'false');
    }
    for (const [, st] of phaseButtons) {
      const diff = st.phase - snapshot.dayPhase;
      btnActive(st.el, (diff < 0 ? -diff : diff) < 0.015);
    }

    phaseSlider.value = formatFixed(snapshot.dayPhase, 2);
    phaseReadout.textContent = `Phase ${formatFixed(snapshot.dayPhase, 2)} | Sun ${formatFixed(snapshot.sunVisible * 100, 1)}% | Day ${roundInt(dayLengthS(snapshot.preset.spec) / 3600)} h`;

    scaleSlider.value = formatFixed(snapshot.chamberScale, 2);
    waterSlider.value = formatFixed(snapshot.waterTableFraction, 2);
    cavReadout.textContent = `Vault ${roundInt(snapshot.chamberLengthM)} x ${roundInt(snapshot.chamberWidthM)} x ${roundInt(snapshot.chamberHeightM)} m | Water ${roundInt(snapshot.waterTableFraction * 100)}%`;

    strataHost.replaceChildren(renderGeologicalStrataSvg(doc, snapshot));
    reverbHost.replaceChildren(renderResonanceSpectrumSvg(doc, snapshot));
    reverbNote.textContent = `${snapshot.glyphs.map((g) => `${g.glyphId} (${g.ratioLabel}) ${roundInt(g.frequencyHz)}Hz`).join(' | ')}`;

    cardReverb.val.textContent = `RT60 = ${formatFixed(snapshot.rt60Seconds, 2)} s`;
    cardReverb.sub.textContent = `Volume ${roundInt(snapshot.chamberVolumeM3)} m^3 | c = ${formatFixed(snapshot.speedOfSoundMps, 1)} m/s`;

    const f0 = snapshot.modes[0];
    cardModes.val.textContent = `${formatFixed(f0.frequencyHz, 2)} Hz`;
    cardModes.sub.textContent = `${f0.label} | Oblique ${formatFixed(snapshot.modes[5].frequencyHz, 2)} Hz`;

    const g1 = snapshot.glyphs[0];
    const gLast = snapshot.glyphs[snapshot.glyphs.length - 1];
    cardGlyph.val.textContent = `${roundInt(g1.frequencyHz)}–${roundInt(gLast.frequencyHz)} Hz`;
    cardGlyph.sub.textContent = `${snapshot.glyphs.length} Echo-Stone glyphs (${gLast.intervalName})`;

    cardStarwell.val.textContent = `${roundInt(snapshot.starwellShaftLux)} lux`;
    cardStarwell.sub.textContent = `Overburden ${snapshot.preset.overburdenDepthM} m | 30 m Scrith intact`;

    if (announce) {
      statusLine.textContent = `${snapshot.preset.label} (scale ${formatFixed(snapshot.chamberScale, 2)}x): RT60 ${formatFixed(snapshot.rt60Seconds, 2)} s, fundamental mode ${formatFixed(f0.frequencyHz, 2)} Hz, Starwell chamber light ${roundInt(snapshot.starwellShaftLux)} lux.`;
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

    scaleSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(scaleSlider.value);
        if (Number.isFinite(val)) {
          currentScale = clamp(val, 0.5, 2.0);
          render(true);
        }
      },
      { signal },
    );

    waterSlider.addEventListener(
      'input',
      () => {
        const val = Number.parseFloat(waterSlider.value);
        if (Number.isFinite(val)) {
          currentWater = clamp(val, 0, 1);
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
      render(true);
    },
    setDayPhase: (phase: number) => {
      currentPhase = floorMod(phase, 1);
      render(true);
    },
    setChamberScale: (scale: number) => {
      currentScale = clamp(scale, 0.5, 2.0);
      render(true);
    },
    setWaterTable: (frac: number) => {
      currentWater = clamp(frac, 0, 1);
      render(true);
    },
    dispose: () => {
      unbindListeners();
      lifecycleAbort.abort();
    },
  };
}

function btnActive(el: HTMLButtonElement, active: boolean): void {
  el.setAttribute('aria-pressed', active ? 'true' : 'false');
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  const root = document.getElementById('app');
  if (root) {
    mountCaveArcheologyLab(root, window);
  }
}
