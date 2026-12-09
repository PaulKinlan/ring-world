// Interactive workbench for FaunaPass (?flags=fauna, #1304, #1480).
import { type Quality, TILE_BASE_M } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { generateProceduralFaunaBatch } from '../src/fauna/batch.ts';
import createFaunaPass, { type FaunaPass } from '../src/fauna/pass.ts';
import { FAUNA_FLAG } from '../src/fauna/types.ts';
import { skyPresetById } from '../src/sky/presets.ts';
import { syntheticHeightAt } from '../src/terrain/synthetic.ts';
import { startWorkbenchHost } from './_shared.ts';

const presetSel = document.getElementById('sel-preset') as HTMLSelectElement;
const timeSel = document.getElementById('sel-time') as HTMLSelectElement;
const distSel = document.getElementById('sel-dist') as HTMLSelectElement;
const qualityBtn = document.getElementById('btn-quality') as HTMLButtonElement;
const motionBtn = document.getElementById('btn-motion') as HTMLButtonElement;
const orbitBtn = document.getElementById('btn-orbit') as HTMLButtonElement;

const ring = skyPresetById('tuned').spec;
const rk = computeRingKey(ring);
const faunaPass = createFaunaPass() as FaunaPass;

let herdCount = Number(presetSel.value) || 512;
let quality: Quality =
  new URLSearchParams(location.search).get('quality') === 'high' ? 'high' : 'low';
let reducedMotion = false;
let autoOrbit = new URLSearchParams(location.search).get('play') !== '0';

const groundAnchorH = syntheticHeightAt(ring, 0, 80, 0, 1);

function rebuildBatch(): void {
  const radiusM = herdCount <= 30 ? 22 : 75;
  const batch = generateProceduralFaunaBatch(
    ring,
    rk,
    { ts0: 0, s: 100, u: 0, h: groundAnchorH },
    herdCount,
    radiusM,
  );
  // Ground walkers cleanly onto syntheticHeightAt while letting gliders soar above terrain.
  for (let i = 0; i < batch.count; i++) {
    const absS = (batch.ts0?.[i] ?? 0) * TILE_BASE_M + (batch.s[i] ?? 0);
    const u = batch.u[i] ?? 0;
    const gH = syntheticHeightAt(ring, 0, absS, u, 1);
    const sp = batch.species[batch.speciesId[i] ?? 0];
    const extraH = sp?.bodyPlan === 'glider' ? 5 + (i % 6) * 1.5 : 0;
    batch.h[i] = gH + extraH;
  }
  faunaPass.setFaunaBatch(batch);
}

const host = await startWorkbenchHost({
  id: 'fauna',
  ring,
  initialCamera: {
    s: 82,
    u: -10,
    h: groundAnchorH + 5.5,
    yaw: 0.45,
    pitch: -0.18,
    fovRad: 0.92,
  },
  initialTimeFrac: 0.36,
  flags: [FAUNA_FLAG],
  extraPasses: [{ id: 'fauna', module: { default: () => faunaPass, flag: FAUNA_FLAG } }],
  onTick: ({ elapsedS, camera }) => {
    if (!autoOrbit) return;
    const angle = elapsedS * 0.14;
    const r = 18;
    camera.s = 100 - Math.cos(angle) * r;
    camera.u = -Math.sin(angle) * r;
    camera.h = syntheticHeightAt(ring, 0, camera.s, camera.u, 1) + 5.0;
    camera.yaw = Math.atan2(-camera.u, 100 - camera.s);
  },
  formatExtraStats: () =>
    `visible=${faunaPass.stats.lastVisibleCount}/${herdCount} · draws=${faunaPass.stats.lastDrawCalls} · coalesced=${String(faunaPass.stats.lastCoalesced)}`,
});

rebuildBatch();
qualityBtn.textContent = `Quality: ${quality}`;
orbitBtn.textContent = `Orbit: ${autoOrbit ? 'on' : 'off'}`;

presetSel.addEventListener('change', () => {
  herdCount = Number(presetSel.value) || 512;
  rebuildBatch();
});
timeSel.addEventListener('change', () => {
  host.handle.setTimeFrac(Number(timeSel.value));
});
distSel.addEventListener('change', () => {
  faunaPass.setDrawDistanceM(Number(distSel.value) || 420);
});
qualityBtn.addEventListener('click', () => {
  quality = quality === 'low' ? 'high' : 'low';
  qualityBtn.textContent = `Quality: ${quality}`;
  host.handle.setQuality(quality);
});
motionBtn.addEventListener('click', () => {
  reducedMotion = !reducedMotion;
  motionBtn.textContent = `Motion: ${reducedMotion ? 'reduced' : 'animated'}`;
  faunaPass.setReducedMotion(reducedMotion);
});
orbitBtn.addEventListener('click', () => {
  autoOrbit = !autoOrbit;
  orbitBtn.textContent = `Orbit: ${autoOrbit ? 'on' : 'off'}`;
});
