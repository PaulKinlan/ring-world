// Light workbench: one-day strip chart at a chosen s for every preset in @arcward/ringspec.

import { LIGHT_BLOCK_FLOATS, type RingOverrides, type RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import {
  ARTIFICIAL_SEGMENTS,
  artificialSegmentMasks,
  createLightSample,
  dayFractionAt,
  dayLengthS,
  duskDurationS,
  lightAtInto,
  lightUniforms,
  sampleLightMirror,
} from '../src/index.ts';

const form = document.getElementById('controls') as HTMLFormElement;
const canvas = document.getElementById('strip') as HTMLCanvasElement;
const stats = document.getElementById('stats') as HTMLDivElement;
const hover = document.getElementById('hover') as HTMLDivElement;
const artCondRow = document.getElementById('art-cond-row') as HTMLLabelElement;

const presetSelect = form.elements.namedItem('preset') as HTMLSelectElement;
const nameInput = form.elements.namedItem('name') as HTMLInputElement;
const lightSelect = form.elements.namedItem('light') as HTMLSelectElement;
const artificialOptions = [
  lightSelect.querySelector('option[value="artificial"]') as HTMLOptionElement,
  lightSelect.querySelector('option[value="axis-line"]') as HTMLOptionElement,
  lightSelect.querySelector('option[value="track-sun"]') as HTMLOptionElement,
];
const artCondSlider = form.elements.namedItem('artCond') as HTMLInputElement;
const condOut = form.elements.namedItem('condOut') as HTMLOutputElement;
const sSlider = form.elements.namedItem('sFrac') as HTMLInputElement;
const uSlider = form.elements.namedItem('uNorm') as HTMLInputElement;
const inspectSlider = form.elements.namedItem('inspectFrac') as HTMLInputElement;
const showMirrorInput = form.elements.namedItem('showMirror') as HTMLInputElement;
const sOut = form.elements.namedItem('sOut') as HTMLOutputElement;
const uOut = form.elements.namedItem('uOut') as HTMLOutputElement;
const inspectOut = form.elements.namedItem('inspectOut') as HTMLOutputElement;

for (const id of Object.keys(presets)) {
  const opt = document.createElement('option');
  opt.value = id;
  opt.textContent = id;
  presetSelect.appendChild(opt);
}
if (presets.great) presetSelect.value = 'great';

const PAD_L = 52;
const PAD_R = 16;
const STRIP_TOP = 16;
const STRIP_H = 38;
const PLOT_TOP = 72;
const PLOT_H = 224;
const PLOT_BOTTOM = PLOT_TOP + PLOT_H;

const cpuOut = createLightSample();
const gpuOut = createLightSample();
const uniformBuf = new Float32Array(LIGHT_BLOCK_FLOATS);

let activeSpec: RingSpec | null = null;
let hoverFrac: number | null = null;

function formatDuration(s: number): string {
  if (s >= 3600) return `${(s / 3600).toFixed(2)} h (${s.toFixed(0)} s)`;
  if (s >= 60) return `${(s / 60).toFixed(2)} min (${s.toFixed(1)} s)`;
  return `${s.toFixed(2)} s`;
}

function formatClock(frac: number): string {
  const mins = Math.floor((((frac % 1) + 1) % 1) * 1440);
  const hh = String(Math.floor(mins / 60)).padStart(2, '0');
  const mm = String(mins % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

function popcount24(mask: number): number {
  let n = mask & 0xff_ffff;
  let c = 0;
  while (n !== 0) {
    c += n & 1;
    n >>>= 1;
  }
  return c;
}

function syncLightSelector(name: string, id: string): void {
  const probe = ringSpecFromName(name, { ...(presets[id] ?? {}), light: 'artificial' });
  const supportsArtificial = probe.spec.light.kind === 'artificial';
  const labels = [
    supportsArtificial ? 'artificial (ring seed)' : 'artificial (not supported by preset)',
    supportsArtificial ? 'artificial: axis-line' : 'artificial: axis-line (not supported)',
    supportsArtificial ? 'artificial: track-sun' : 'artificial: track-sun (not supported)',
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
}

function buildSpec(): RingSpec {
  const id = presetSelect.value;
  const name = nameInput.value.trim() || 'amber-hollow';
  syncLightSelector(name, id);
  const base: RingOverrides = { ...(presets[id] ?? {}) };
  const choice = lightSelect.value;
  if (choice !== 'preset') {
    base.light = 'artificial';
  }
  let spec = ringSpecFromName(name, base).spec;
  if (spec.light.kind === 'artificial') {
    const cond = Number(artCondSlider.value);
    const kind =
      choice === 'axis-line' || choice === 'track-sun' ? choice : spec.light.artificial.kind;
    spec = {
      ...spec,
      light: {
        kind: 'artificial',
        artificial: { ...spec.light.artificial, kind, condition: cond },
      },
    };
  }
  const isArtificial = spec.light.kind === 'artificial';
  artCondRow.hidden = !isArtificial;
  artCondSlider.disabled = !isArtificial;
  condOut.value = `${Math.round(Number(artCondSlider.value) * 100)}%`;
  return spec;
}

function draw(): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const spec = buildSpec();
  activeSpec = spec;
  const sFrac = Number(sSlider.value);
  const uNorm = Number(uSlider.value);
  const showMirror = showMirrorInput.checked;
  const absS = sFrac * spec.circumferenceM;
  const u = uNorm * (spec.widthM * 0.5);
  const dayS = dayLengthS(spec);
  const duskS = duskDurationS(spec);

  sOut.value = `${(sFrac * 100).toFixed(1)}%`;
  uOut.value = uNorm.toFixed(2);

  const w = canvas.width;
  const h = canvas.height;
  const plotW = w - PAD_L - PAD_R;

  ctx.clearRect(0, 0, w, h);

  // Sample across one full day [0, dayS].
  const samples = plotW;
  const visArr = new Float32Array(samples);
  const skyArr = new Float32Array(samples);
  const elevArr = new Float32Array(samples);
  const mirrorVisArr = new Float32Array(samples);

  let litCount = 0;
  let maxMirrorDiff = 0;
  let maxElevDeg = -90;
  let minElevDeg = 90;

  for (let i = 0; i < samples; i++) {
    const t = ((i + 0.5) / samples) * dayS;
    lightAtInto(spec, absS, u, t, cpuOut);
    visArr[i] = cpuOut.sunVisible;
    skyArr[i] = cpuOut.skyLight;
    const elevDeg = (Math.asin(Math.max(-1, Math.min(1, cpuOut.sunDirLocal[2]))) * 180) / Math.PI;
    elevArr[i] = elevDeg;
    if (elevDeg > maxElevDeg) maxElevDeg = elevDeg;
    if (elevDeg < minElevDeg) minElevDeg = elevDeg;
    if (cpuOut.sunVisible > 0.5) litCount++;

    lightUniforms(spec, t, uniformBuf);
    sampleLightMirror(uniformBuf, sFrac, uNorm, gpuOut);
    mirrorVisArr[i] = gpuOut.sunVisible;
    const diff = Math.abs(cpuOut.sunVisible - gpuOut.sunVisible);
    if (diff > maxMirrorDiff) maxMirrorDiff = diff;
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

  // skyLight curve.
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

  // sunVisible curve.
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

  // Optional WGSL mirror overlay.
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

  // Active time inspector (pointer hover when over chart, otherwise keyboard-operable slider).
  const activeFrac = hoverFrac ?? Number(inspectSlider.value);
  inspectOut.value = `${(activeFrac * 100).toFixed(1)}%`;
  {
    const x = PAD_L + activeFrac * plotW;
    ctx.strokeStyle = '#e2e8f0';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x, STRIP_TOP);
    ctx.lineTo(x, PLOT_BOTTOM);
    ctx.stroke();

    const t = activeFrac * dayS;
    lightAtInto(spec, absS, u, t, cpuOut);
    lightUniforms(spec, t, uniformBuf);
    sampleLightMirror(uniformBuf, sFrac, uNorm, gpuOut);
    const localF = dayFractionAt(spec, absS, t);
    const elevDeg = (Math.asin(Math.max(-1, Math.min(1, cpuOut.sunDirLocal[2]))) * 180) / Math.PI;
    hover.textContent =
      `t = ${formatDuration(t)}   local clock = ${formatClock(localF)} (f = ${localF.toFixed(4)})\n` +
      `CPU:  sunVisible = ${cpuOut.sunVisible.toFixed(4)}  skyLight = ${cpuOut.skyLight.toFixed(4)}  ` +
      `elev = ${elevDeg.toFixed(2)}°  dir = [${cpuOut.sunDirLocal.map((v) => v.toFixed(3)).join(', ')}]\n` +
      `WGSL: sunVisible = ${gpuOut.sunVisible.toFixed(4)}  skyLight = ${gpuOut.skyLight.toFixed(4)}  ` +
      `max|diff| = ${Math.abs(cpuOut.sunVisible - gpuOut.sunVisible).toExponential(2)}`;
  }

  const dayFrac = litCount / samples;
  const lines = [
    `ring: ${spec.name} (${spec.ringClass})  scheme: ${spec.light.kind}  star: ${spec.star.starClass}`,
    `dayLengthS: ${formatDuration(dayS)}   duskDurationS: ${formatDuration(duskS)}`,
    `day fraction: ${(dayFrac * 100).toFixed(1)}%   night fraction: ${((1 - dayFrac) * 100).toFixed(1)}%   elevation range: [${minElevDeg.toFixed(1)}°, ${maxElevDeg.toFixed(1)}°]`,
    `CPU vs WGSL mirror max |sunVisible diff| across day: ${maxMirrorDiff.toExponential(2)}`,
  ];
  if (spec.light.kind === 'squares') {
    const p = spec.light.plates;
    const speedKms = spec.circumferenceM / p.periodS / 1000;
    lines.push(
      `plates: ${p.count}  p/r = ${(p.plateRadiusM / spec.radiusM).toFixed(3)}  ` +
        `plate arc = ${((p.angularLength * 180) / Math.PI).toFixed(2)}°  terminator ground speed = ${speedKms.toFixed(1)} km/s`,
    );
  } else if (spec.light.kind === 'orbital') {
    const o = spec.light.orbit;
    lines.push(
      `orbital tilt: ${((o.tiltRad * 180) / Math.PI).toFixed(2)}°  ` +
        `noon elevation: ${(((Math.PI / 2 - o.tiltRad) * 180) / Math.PI).toFixed(2)}°`,
    );
  } else if (spec.light.kind === 'artificial') {
    const a = spec.light.artificial;
    const { deadMask, dimMask } = artificialSegmentMasks(spec.seed, a.condition);
    lines.push(
      `artificial: ${a.kind}  condition: ${(a.condition * 100).toFixed(0)}%  ` +
        `dead segments: ${popcount24(deadMask)}/${ARTIFICIAL_SEGMENTS}  brownout: ${popcount24(dimMask)}/${ARTIFICIAL_SEGMENTS}`,
    );
  }
  stats.textContent = lines.join('\n');
}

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
