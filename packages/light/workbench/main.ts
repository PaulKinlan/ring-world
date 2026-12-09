// Enhanced @arcward/light interactive workbench: all 5 ring classes, shadow-square
// eclipse phase scrub, opposite-arch bounce & irradiance breakdown, and artificial lamp controls.

import { LIGHT_BLOCK_FLOATS, type LightSample, type RingSpec } from '@arcward/core';
import { dcos, dsin } from '@arcward/detmath';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  ARTIFICIAL_SEGMENTS,
  createLightSample,
  dayFractionAt,
  lightAtInto,
  lightUniforms,
  sampleLightMirror,
  spectacleLabel,
} from '../src/index.ts';
import {
  buildWorkbenchSpec,
  computeIrradianceBreakdown,
  countArtificialSegments,
  evaluateArtificialRingDiagnostics,
  type IrradianceBreakdown,
  jumpFractionForSpectacle,
  type LightChoice,
  RING_PRESET_ORDER,
  safeTimings,
  wrapUnit,
} from './model.ts';

function byId<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) throw new Error(`Missing workbench element #${id}`);
  return el as T;
}

const form = byId<HTMLFormElement>('controls');
const presetBar = byId<HTMLDivElement>('preset-bar');
const canvas = byId<HTMLCanvasElement>('strip');
const ringCanvas = byId<HTMLCanvasElement>('ring-diagram');
const irrGrid = byId<HTMLElement>('irradiance');
const stats = byId<HTMLDivElement>('stats');
const hover = byId<HTMLDivElement>('hover');
const squaresPanel = byId<HTMLFieldSetElement>('squares-panel');
const artPanel = byId<HTMLFieldSetElement>('art-panel');
const artFaultControls = byId<HTMLDivElement>('art-fault-controls');
const segGrid = byId<HTMLDivElement>('seg-grid');

const btnPhaseReset = byId<HTMLButtonElement>('btn-phase-reset');
const btnLampPreset = byId<HTMLButtonElement>('btn-lamp-preset');
const btnLampAxis = byId<HTMLButtonElement>('btn-lamp-axis');
const btnLampTrack = byId<HTMLButtonElement>('btn-lamp-track');
const btnRepairAll = byId<HTMLButtonElement>('btn-repair-all');
const btnClearRepairs = byId<HTMLButtonElement>('btn-clear-repairs');
const btnJumpDawn = byId<HTMLButtonElement>('btn-jump-dawn');
const btnJumpNoon = byId<HTMLButtonElement>('btn-jump-noon');
const btnJumpDusk = byId<HTMLButtonElement>('btn-jump-dusk');
const btnJumpEclipse = byId<HTMLButtonElement>('btn-jump-eclipse');

const presetSelect = form.elements.namedItem('preset') as HTMLSelectElement;
const nameInput = form.elements.namedItem('name') as HTMLInputElement;
const lightSelect = form.elements.namedItem('light') as HTMLSelectElement;
const artificialOptions = [
  lightSelect.querySelector('option[value="artificial"]') as HTMLOptionElement,
  lightSelect.querySelector('option[value="axis-line"]') as HTMLOptionElement,
  lightSelect.querySelector('option[value="track-sun"]') as HTMLOptionElement,
];
const squaresPhaseSlider = form.elements.namedItem('squaresPhaseDeg') as HTMLInputElement;
const phaseOut = form.elements.namedItem('phaseOut') as HTMLOutputElement;
const artCondSlider = form.elements.namedItem('artCond') as HTMLInputElement;
const condOut = form.elements.namedItem('condOut') as HTMLOutputElement;
const sSlider = form.elements.namedItem('sFrac') as HTMLInputElement;
const uSlider = form.elements.namedItem('uNorm') as HTMLInputElement;
const inspectSlider = form.elements.namedItem('inspectFrac') as HTMLInputElement;
const showMirrorInput = form.elements.namedItem('showMirror') as HTMLInputElement;
const showArchBounceInput = form.elements.namedItem('showArchBounce') as HTMLInputElement;
const sOut = form.elements.namedItem('sOut') as HTMLOutputElement;
const uOut = form.elements.namedItem('uOut') as HTMLOutputElement;
const inspectOut = form.elements.namedItem('inspectOut') as HTMLOutputElement;

const PAD_L = 52;
const PAD_R = 16;
const STRIP_TOP = 16;
const STRIP_H = 38;
const PLOT_TOP = 72;
const PLOT_H = 224;
const PLOT_BOTTOM = PLOT_TOP + PLOT_H;
const TWO_PI = Math.PI * 2;

const cpuOut: LightSample = createLightSample();
const gpuOut: LightSample = createLightSample();
const uniformBuf = new Float32Array(LIGHT_BLOCK_FLOATS);

let activeSpec: RingSpec | null = null;
let hoverFrac: number | null = null;
let repairedMask = 0;

// Build all-5-ring preset buttons & select options cleanly.
const orderedIds = [
  ...RING_PRESET_ORDER.filter((id) => id in presets),
  ...Object.keys(presets).filter((id) => !(RING_PRESET_ORDER as readonly string[]).includes(id)),
];
const presetButtons = new Map<string, HTMLButtonElement>();
for (const id of orderedIds) {
  const opt = document.createElement('option');
  opt.value = id;
  opt.textContent = id;
  presetSelect.appendChild(opt);

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.dataset.preset = id;
  btn.textContent = id;
  btn.setAttribute('aria-pressed', 'false');
  btn.addEventListener('click', () => {
    presetSelect.value = id;
    draw();
  });
  presetBar.appendChild(btn);
  presetButtons.set(id, btn);
}
if (presets.great) presetSelect.value = 'great';

// Build 24 interactive segment repair toggle buttons cleanly without innerHTML.
const segmentButtons: HTMLButtonElement[] = [];
for (let i = 0; i < ARTIFICIAL_SEGMENTS; i++) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'seg-btn';
  btn.dataset.seg = String(i);
  btn.textContent = String(i + 1);
  btn.setAttribute('aria-pressed', 'false');
  btn.addEventListener('click', () => {
    repairedMask = (repairedMask ^ (1 << i)) >>> 0;
    draw();
  });
  segGrid.appendChild(btn);
  segmentButtons.push(btn);
}

interface IrrCardRefs {
  readonly label: string;
  readonly valEl: HTMLDivElement;
}
const irrCards: IrrCardRefs[] = [];
const cardSpecs = [
  { id: 'direct', label: 'Direct Star' },
  { id: 'sky', label: 'Sky Diffuse' },
  { id: 'arch', label: 'Arch Bounce' },
  { id: 'total', label: 'Total Surface' },
  { id: 'penumbra', label: 'Penumbra' },
  { id: 'opp', label: 'Opposite Arch' },
] as const;
for (const entry of cardSpecs) {
  const card = document.createElement('div');
  card.className = 'irr-card';
  card.dataset.card = entry.id;
  const kEl = document.createElement('div');
  kEl.className = 'irr-k';
  kEl.textContent = entry.label;
  const vEl = document.createElement('div');
  vEl.className = 'irr-v';
  vEl.textContent = '--';
  card.appendChild(kEl);
  card.appendChild(vEl);
  irrGrid.appendChild(card);
  irrCards.push({ label: entry.id, valEl: vEl });
}

function setCard(id: string, text: string): void {
  const card = irrCards.find((c) => c.label === id);
  if (card) card.valEl.textContent = text;
}

function formatDuration(s: number): string {
  if (s >= 3600) return `${(s / 3600).toFixed(2)} h (${s.toFixed(0)} s)`;
  if (s >= 60) return `${(s / 60).toFixed(2)} min (${s.toFixed(1)} s)`;
  return `${s.toFixed(2)} s`;
}

function formatClock(frac: number): string {
  const mins = Math.floor(wrapUnit(frac) * 1440);
  const hh = String(Math.floor(mins / 60)).padStart(2, '0');
  const mm = String(mins % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function syncLightSelector(name: string, id: string): boolean {
  const probe = ringSpecFromName(name, { ...(presets[id] ?? {}), light: 'artificial' });
  const supportsArtificial = probe.spec.light.kind === 'artificial';
  const labels = [
    supportsArtificial ? 'artificial (ring seed)' : 'artificial (not on great)',
    supportsArtificial ? 'artificial: axis-line' : 'artificial: axis-line (n/a)',
    supportsArtificial ? 'artificial: track-sun' : 'artificial: track-sun (n/a)',
  ];
  for (let i = 0; i < artificialOptions.length; i++) {
    const opt = artificialOptions[i];
    if (!opt) continue;
    opt.disabled = !supportsArtificial;
    opt.textContent = labels[i] ?? opt.textContent;
  }
  if (!supportsArtificial && lightSelect.value !== 'preset') {
    lightSelect.value = 'preset';
  }
  return supportsArtificial;
}

function updateIrradianceCards(irr: IrradianceBreakdown): void {
  setCard('direct', `${irr.directWm2.toFixed(0)} W/m²`);
  setCard('sky', `${irr.skyDiffuseWm2.toFixed(0)} W/m²`);
  setCard('arch', `${irr.archBounceWm2.toFixed(1)} W/m²`);
  setCard('total', `${irr.totalWm2.toFixed(0)} W/m²`);
  setCard('penumbra', `${(irr.penumbra * 100).toFixed(1)}%`);
  setCard('opp', `${(irr.oppositeSunVisible * 100).toFixed(0)}% lit`);
}

function drawRingDiagram(
  spec: RingSpec,
  sFrac: number,
  t: number,
  activeIrr: IrradianceBreakdown,
  mask: number,
): void {
  const ctx = ringCanvas.getContext('2d');
  if (!ctx) return;

  const w = ringCanvas.width;
  const h = ringCanvas.height;
  ctx.clearRect(0, 0, w, h);

  // Left section: orbital ring cross-section (star/plates/observer/arch bounce)
  const cx = 148;
  const cy = h * 0.5;
  const rRing = 64;

  // Ring perimeter
  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, rRing, 0, TWO_PI);
  ctx.stroke();

  // Sample sunlit green/gold segments round the ring perimeter
  const steps = 48;
  const sampleTmp = createLightSample();
  for (let i = 0; i < steps; i++) {
    const a0 = (i / steps) * TWO_PI - Math.PI * 0.5;
    const a1 = ((i + 1) / steps) * TWO_PI - Math.PI * 0.5;
    const sAt = ((i + 0.5) / steps) * spec.circumferenceM;
    lightAtInto(spec, sAt, 0, t, sampleTmp, mask);
    ctx.strokeStyle =
      sampleTmp.sunVisible > 0.5 ? '#facc15' : sampleTmp.sunVisible > 0.02 ? '#fb923c' : '#1e293b';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(cx, cy, rRing, a0, a1);
    ctx.stroke();
  }

  // Central star or artificial axis spine
  const obsAngle = wrapUnit(sFrac) * TWO_PI - Math.PI * 0.5;
  const oppAngle = wrapUnit(sFrac + 0.5) * TWO_PI - Math.PI * 0.5;
  const ox = cx + rRing * dcos(obsAngle);
  const oy = cy + rRing * dsin(obsAngle);
  const px = cx + rRing * dcos(oppAngle);
  const py = cy + rRing * dsin(oppAngle);

  // Arch-bounce sightline from opposite sunlit side (s + C/2) to observer (s)
  if (activeIrr.archBounceWm2 > 0.05) {
    ctx.save();
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([4, 3]);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(ox, oy);
    ctx.stroke();
    ctx.restore();
  }

  if (spec.light.kind === 'squares') {
    const p = spec.light.plates;
    const pr = rRing * Math.min(0.85, Math.max(0.18, p.plateRadiusM / spec.radiusM));
    const slotBase = wrapUnit((p.count * p.phase) / TWO_PI + t / (p.periodS / p.count));
    const count = Math.max(1, Math.round(p.count));

    // Central star disc
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(cx, cy, 7, 0, TWO_PI);
    ctx.fill();

    // Shadow square ring & plates
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(cx, cy, pr, 0, TWO_PI);
    ctx.stroke();

    const halfArc = Math.max(0.06, Math.min(0.45, p.angularLength * 0.5));
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 4;
    for (let k = 0; k < count; k++) {
      const a = ((k + slotBase) / count) * TWO_PI - Math.PI * 0.5;
      ctx.beginPath();
      ctx.arc(cx, cy, pr, a - halfArc, a + halfArc);
      ctx.stroke();
    }
  } else if (spec.light.kind === 'orbital') {
    const f = dayFractionAt(spec, sFrac * spec.circumferenceM, t);
    const starAngle = f * TWO_PI - Math.PI * 0.5;
    const sx = cx + (rRing + 20) * dcos(starAngle);
    const sy = cy + (rRing + 20) * dsin(starAngle);
    ctx.fillStyle = '#fde047';
    ctx.beginPath();
    ctx.arc(sx, sy, 6, 0, TWO_PI);
    ctx.fill();
  } else {
    ctx.strokeStyle = spec.light.artificial.kind === 'axis-line' ? '#38bdf8' : '#64748b';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(cx, cy, rRing * 0.28, 0, TWO_PI);
    ctx.stroke();
    if (spec.light.artificial.kind === 'track-sun') {
      const f = dayFractionAt(spec, 0, t);
      const a = f * TWO_PI - Math.PI * 0.5;
      ctx.fillStyle = '#fde047';
      ctx.beginPath();
      ctx.arc(cx + rRing * 0.28 * dcos(a), cy + rRing * 0.28 * dsin(a), 5, 0, TWO_PI);
      ctx.fill();
    }
  }

  // Observer & opposite-arch pins
  ctx.fillStyle = '#38bdf8';
  ctx.beginPath();
  ctx.arc(ox, oy, 5, 0, TWO_PI);
  ctx.fill();
  ctx.fillStyle = '#34d399';
  ctx.beginPath();
  ctx.arc(px, py, 4, 0, TWO_PI);
  ctx.fill();

  // Right section: diagram caption & irradiance bar breakdown
  ctx.fillStyle = '#e2e8f0';
  ctx.font = '12px ui-monospace, monospace';
  ctx.textAlign = 'left';
  ctx.fillText(
    `Ring View: ${spec.ringClass} (${spec.light.kind})  radius ${(spec.radiusM / 1000).toFixed(0)} km  width ${(spec.widthM / 1000).toFixed(1)} km`,
    252,
    30,
  );
  ctx.fillStyle = '#94a3b8';
  ctx.fillText(
    `Observer s=${(wrapUnit(sFrac) * 100).toFixed(1)}% (blue)  ←  Opposite arch s=${(wrapUnit(sFrac + 0.5) * 100).toFixed(1)}% (green)`,
    252,
    52,
  );

  const barX = 252;
  const barW = w - barX - 24;
  const barTop = 74;
  const maxRef = Math.max(100, activeIrr.totalWm2);
  const rows: readonly [string, number, string][] = [
    ['Direct Star', activeIrr.directWm2, '#facc15'],
    ['Sky Diffuse', activeIrr.skyDiffuseWm2, '#38bdf8'],
    ['Arch Bounce', activeIrr.archBounceWm2, '#34d399'],
  ];
  for (let i = 0; i < rows.length; i++) {
    const entry = rows[i];
    if (!entry) continue;
    const [label, val, color] = entry;
    const y = barTop + i * 26;
    ctx.fillStyle = '#94a3b8';
    ctx.fillText(`${label.padEnd(12)} ${val.toFixed(1).padStart(7)} W/m²`, barX, y + 12);
    ctx.fillStyle = '#1e293b';
    ctx.fillRect(barX + 210, y + 2, barW - 210, 12);
    const fill = Math.min(1, Math.max(0, val / maxRef));
    ctx.fillStyle = color;
    ctx.fillRect(barX + 210, y + 2, fill * (barW - 210), 12);
  }
}

function draw(): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const presetId = presetSelect.value;
  const ringName = nameInput.value;
  syncLightSelector(ringName, presetId);
  const choice = lightSelect.value as LightChoice;

  for (const [id, btn] of presetButtons) {
    btn.setAttribute('aria-pressed', id === presetId ? 'true' : 'false');
  }

  const state = {
    presetId,
    ringName,
    lightChoice: choice,
    artCondition: Number(artCondSlider.value),
    squaresPhaseDeg: Number(squaresPhaseSlider.value),
    sFrac: Number(sSlider.value),
    uNorm: Number(uSlider.value),
    repairedMask,
  };

  const { spec, supportsArtificial } = buildWorkbenchSpec(state);
  activeSpec = spec;

  const isSquares = spec.light.kind === 'squares';
  const isArtificial = spec.light.kind === 'artificial';
  squaresPanel.hidden = !isSquares;
  artPanel.hidden = !supportsArtificial;
  artFaultControls.hidden = !isArtificial;
  artCondSlider.disabled = !isArtificial;

  phaseOut.value = `${Number(squaresPhaseSlider.value).toFixed(0)}°`;
  condOut.value = `${Math.round(Number(artCondSlider.value) * 100)}%`;

  if (supportsArtificial) {
    btnLampPreset.setAttribute('aria-pressed', !isArtificial ? 'true' : 'false');
    btnLampAxis.setAttribute(
      'aria-pressed',
      spec.light.kind === 'artificial' && spec.light.artificial.kind === 'axis-line'
        ? 'true'
        : 'false',
    );
    btnLampTrack.setAttribute(
      'aria-pressed',
      spec.light.kind === 'artificial' && spec.light.artificial.kind === 'track-sun'
        ? 'true'
        : 'false',
    );
  }
  btnJumpEclipse.textContent = spectacleLabel('eclipse', spec.light.kind);

  const sFrac = state.sFrac;
  const uNorm = state.uNorm;
  const showMirror = showMirrorInput.checked;
  const showBounce = showArchBounceInput.checked;
  const absS = sFrac * spec.circumferenceM;
  const u = uNorm * (spec.widthM * 0.5);
  const { dayS, duskS } = safeTimings(spec);

  sOut.value = `${(sFrac * 100).toFixed(1)}%`;
  uOut.value = uNorm.toFixed(2);

  const w = canvas.width;
  const h = canvas.height;
  const plotW = w - PAD_L - PAD_R;
  ctx.clearRect(0, 0, w, h);

  const samples = plotW;
  const visArr = new Float32Array(samples);
  const skyArr = new Float32Array(samples);
  const elevArr = new Float32Array(samples);
  const mirrorVisArr = new Float32Array(samples);
  const bounceArr = new Float32Array(samples);

  let litCount = 0;
  let maxMirrorDiff = 0;
  let maxElevDeg = -90;
  let minElevDeg = 90;

  for (let i = 0; i < samples; i++) {
    const t = ((i + 0.5) / samples) * dayS;
    lightAtInto(spec, absS, u, t, cpuOut, repairedMask);
    visArr[i] = cpuOut.sunVisible;
    skyArr[i] = cpuOut.skyLight;
    const elevDeg = (Math.asin(Math.max(-1, Math.min(1, cpuOut.sunDirLocal[2]))) * 180) / Math.PI;
    elevArr[i] = elevDeg;
    if (elevDeg > maxElevDeg) maxElevDeg = elevDeg;
    if (elevDeg < minElevDeg) minElevDeg = elevDeg;
    if (cpuOut.sunVisible > 0.5) litCount++;

    lightUniforms(spec, t, uniformBuf, repairedMask);
    sampleLightMirror(uniformBuf, sFrac, uNorm, gpuOut);
    mirrorVisArr[i] = gpuOut.sunVisible;
    const diff = Math.abs(cpuOut.sunVisible - gpuOut.sunVisible);
    if (diff > maxMirrorDiff) maxMirrorDiff = diff;

    if (showBounce) {
      const irr = computeIrradianceBreakdown(spec, cpuOut, sFrac, u, t, repairedMask);
      bounceArr[i] = Math.min(1, (irr.archBounceWm2 / 1361) * 20);
    }
  }

  // Top daylight strip.
  const [sr, sg, sb] = spec.star.colorRGB;
  const [ar, ag, ab] = spec.atmosphere.tintRGB;
  for (let i = 0; i < samples; i++) {
    const vis = visArr[i] ?? 0;
    const sky = skyArr[i] ?? 0;
    const r = Math.min(255, Math.round((0.06 + 0.35 * sky * ar + 0.59 * vis * sr) * 255));
    const g = Math.min(255, Math.round((0.08 + 0.35 * sky * ag + 0.57 * vis * sg) * 255));
    const b = Math.min(255, Math.round((0.14 + 0.45 * sky * ab + 0.41 * vis * sb) * 255));
    ctx.fillStyle = `rgb(${r},${g},${b})`;
    ctx.fillRect(PAD_L + i, STRIP_TOP, 1, STRIP_H);
  }
  ctx.strokeStyle = '#334155';
  ctx.strokeRect(PAD_L, STRIP_TOP, plotW, STRIP_H);

  // Plot grid and axis labels.
  ctx.strokeStyle = '#1e293b';
  ctx.lineWidth = 1;
  ctx.fillStyle = '#64748b';
  ctx.font = '11px ui-monospace, monospace';
  ctx.textAlign = 'right';
  for (const frac of [0, 0.25, 0.5, 0.75, 1]) {
    const y = PLOT_BOTTOM - frac * PLOT_H;
    ctx.beginPath();
    ctx.moveTo(PAD_L, y);
    ctx.lineTo(PAD_L + plotW, y);
    ctx.stroke();
    ctx.fillText(frac.toFixed(2), PAD_L - 6, y + 4);
  }

  ctx.textAlign = 'center';
  for (let k = 0; k <= 8; k++) {
    const frac = k / 8;
    const x = PAD_L + frac * plotW;
    ctx.beginPath();
    ctx.moveTo(x, PLOT_TOP);
    ctx.lineTo(x, PLOT_BOTTOM);
    ctx.stroke();
    const localF = dayFractionAt(spec, absS, frac * dayS);
    ctx.fillText(formatClock(localF), x, PLOT_BOTTOM + 16);
    ctx.fillText(`${(frac * 100).toFixed(0)}%`, x, PLOT_BOTTOM + 30);
  }

  // Elevation curve (-90..+90 mapped to 0..1).
  ctx.strokeStyle = '#f97316';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  for (let i = 0; i < samples; i++) {
    const x = PAD_L + i + 0.5;
    const normElev = ((elevArr[i] ?? 0) + 90) / 180;
    const y = PLOT_BOTTOM - normElev * PLOT_H;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  if (showBounce) {
    ctx.strokeStyle = '#34d399';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    for (let i = 0; i < samples; i++) {
      const x = PAD_L + i + 0.5;
      const y = PLOT_BOTTOM - (bounceArr[i] ?? 0) * PLOT_H;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 2;
  ctx.beginPath();
  for (let i = 0; i < samples; i++) {
    const x = PAD_L + i + 0.5;
    const y = PLOT_BOTTOM - (skyArr[i] ?? 0) * PLOT_H;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  ctx.strokeStyle = '#facc15';
  ctx.lineWidth = 2.2;
  ctx.beginPath();
  for (let i = 0; i < samples; i++) {
    const x = PAD_L + i + 0.5;
    const y = PLOT_BOTTOM - (visArr[i] ?? 0) * PLOT_H;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.stroke();

  if (showMirror) {
    ctx.save();
    ctx.strokeStyle = '#a78bfa';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([5, 4]);
    ctx.beginPath();
    for (let i = 0; i < samples; i++) {
      const x = PAD_L + i + 0.5;
      const y = PLOT_BOTTOM - (mirrorVisArr[i] ?? 0) * PLOT_H;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  }

  // Active time inspector + arch-bounce breakdown + segment buttons sync.
  const activeFrac = hoverFrac ?? Number(inspectSlider.value);
  inspectOut.value = `${(activeFrac * 100).toFixed(1)}%`;
  const activeTime = activeFrac * dayS;
  {
    const x = PAD_L + activeFrac * plotW;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, STRIP_TOP);
    ctx.lineTo(x, PLOT_BOTTOM);
    ctx.stroke();

    lightAtInto(spec, absS, u, activeTime, cpuOut, repairedMask);
    lightUniforms(spec, activeTime, uniformBuf, repairedMask);
    sampleLightMirror(uniformBuf, sFrac, uNorm, gpuOut);
    const localF = dayFractionAt(spec, absS, activeTime);
    const elevDeg = (Math.asin(Math.max(-1, Math.min(1, cpuOut.sunDirLocal[2]))) * 180) / Math.PI;
    const irr = computeIrradianceBreakdown(spec, cpuOut, sFrac, u, activeTime, repairedMask);
    updateIrradianceCards(irr);
    drawRingDiagram(spec, sFrac, activeTime, irr, repairedMask);

    hover.textContent =
      `t = ${formatDuration(activeTime)}   local clock = ${formatClock(localF)} (f = ${localF.toFixed(4)})\n` +
      `CPU:  sunVisible = ${cpuOut.sunVisible.toFixed(4)}  skyLight = ${cpuOut.skyLight.toFixed(4)}  ` +
      `elev = ${elevDeg.toFixed(2)}°  penumbra = ${irr.penumbra.toFixed(3)}  archFactor = ${irr.archFactor.toFixed(4)}\n` +
      `WGSL: sunVisible = ${gpuOut.sunVisible.toFixed(4)}  skyLight = ${gpuOut.skyLight.toFixed(4)}  ` +
      `max|diff| = ${Math.abs(cpuOut.sunVisible - gpuOut.sunVisible).toExponential(2)}  ` +
      `archBounce = ${irr.archBounceWm2.toFixed(1)} W/m²`;

    if (spec.light.kind === 'artificial') {
      const diags = evaluateArtificialRingDiagnostics(spec, activeTime, repairedMask);
      for (let i = 0; i < segmentButtons.length; i++) {
        const btn = segmentButtons[i];
        const diag = diags[i];
        if (!btn || !diag) continue;
        btn.dataset.fault = diag.fault;
        btn.setAttribute('aria-pressed', diag.repaired ? 'true' : 'false');
        btn.title = `Seg ${diag.segmentNumber}: ${diag.label}${diag.repaired ? ' (Repaired)' : ''} · health ${(diag.health * 100).toFixed(0)}%`;
      }
    }
  }

  const dayFrac = litCount / samples;
  const lines = [
    `ring: ${spec.name} (${spec.ringClass})  scheme: ${spec.light.kind}  star: ${spec.star.starClass} (${spec.star.luminositySun.toFixed(2)} L☉)`,
    `dayLengthS: ${formatDuration(dayS)}   duskDurationS: ${formatDuration(duskS)}`,
    `day fraction: ${(dayFrac * 100).toFixed(1)}%   night fraction: ${((1 - dayFrac) * 100).toFixed(1)}%   elevation range: [${minElevDeg.toFixed(1)}°, ${maxElevDeg.toFixed(1)}°]`,
    `CPU vs WGSL mirror max |sunVisible diff| across day: ${maxMirrorDiff.toExponential(2)}`,
  ];
  if (spec.light.kind === 'squares') {
    const p = spec.light.plates;
    const speedKms = spec.circumferenceM / p.periodS / 1000;
    lines.push(
      `plates: ${p.count}  p/r = ${(p.plateRadiusM / spec.radiusM).toFixed(3)}  ` +
        `plate arc = ${((p.angularLength * 180) / Math.PI).toFixed(2)}°  phase = ${((p.phase * 180) / Math.PI).toFixed(1)}°  terminator ground speed = ${speedKms.toFixed(1)} km/s`,
    );
  } else if (spec.light.kind === 'orbital') {
    const o = spec.light.orbit;
    lines.push(
      `orbital tilt: ${((o.tiltRad * 180) / Math.PI).toFixed(2)}°  ` +
        `noon elevation: ${(((Math.PI / 2 - o.tiltRad) * 180) / Math.PI).toFixed(2)}°`,
    );
  } else if (spec.light.kind === 'artificial') {
    const a = spec.light.artificial;
    const segCounts = countArtificialSegments(spec, repairedMask);
    lines.push(
      `artificial: ${a.kind}  condition: ${(a.condition * 100).toFixed(0)}%  ` +
        `nominal: ${segCounts.healthy}/${ARTIFICIAL_SEGMENTS}  brownout/flicker: ${segCounts.dim}  dead: ${segCounts.dead}`,
    );
  }
  stats.textContent = lines.join('\n');
}

btnPhaseReset.addEventListener('click', () => {
  squaresPhaseSlider.value = '0';
  draw();
});

btnLampPreset.addEventListener('click', () => {
  lightSelect.value = 'preset';
  draw();
});

btnLampAxis.addEventListener('click', () => {
  if (!syncLightSelector(nameInput.value, presetSelect.value)) return;
  lightSelect.value = 'axis-line';
  draw();
});

btnLampTrack.addEventListener('click', () => {
  if (!syncLightSelector(nameInput.value, presetSelect.value)) return;
  lightSelect.value = 'track-sun';
  draw();
});

btnRepairAll.addEventListener('click', () => {
  repairedMask = (1 << ARTIFICIAL_SEGMENTS) - 1;
  draw();
});

btnClearRepairs.addEventListener('click', () => {
  repairedMask = 0;
  draw();
});

function jumpTo(target: 'dawn' | 'noon' | 'dusk' | 'eclipse'): void {
  if (!activeSpec) return;
  const frac = jumpFractionForSpectacle(activeSpec, target, Number(sSlider.value), 0);
  inspectSlider.value = frac.toFixed(3);
  hoverFrac = null;
  draw();
}

btnJumpDawn.addEventListener('click', () => jumpTo('dawn'));
btnJumpNoon.addEventListener('click', () => jumpTo('noon'));
btnJumpDusk.addEventListener('click', () => jumpTo('dusk'));
btnJumpEclipse.addEventListener('click', () => jumpTo('eclipse'));

canvas.addEventListener('pointermove', (ev) => {
  const rect = canvas.getBoundingClientRect();
  const x = ((ev.clientX - rect.left) / rect.width) * canvas.width;
  const plotW = canvas.width - PAD_L - PAD_R;
  const frac = (x - PAD_L) / plotW;
  hoverFrac = frac >= 0 && frac <= 1 ? frac : null;
  if (activeSpec) draw();
});

canvas.addEventListener('pointerleave', () => {
  hoverFrac = null;
  if (activeSpec) draw();
});

form.addEventListener('submit', (ev) => {
  ev.preventDefault();
  draw();
});
form.addEventListener('input', draw);
draw();
