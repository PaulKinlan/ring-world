// Interactive workbench for BuildingPass (?flags=building, #1366, #1480).
import { type Quality, TILE_BASE_M } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { generateProceduralSettlementBatch } from '../src/building/batch.ts';
import createBuildingPass, { type BuildingPass } from '../src/building/pass.ts';
import { BUILDING_FLAG } from '../src/building/types.ts';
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
const buildingPass = createBuildingPass() as BuildingPass;

let partCount = Number(presetSel.value) || 160;
let quality: Quality =
  new URLSearchParams(location.search).get('quality') === 'high' ? 'high' : 'low';
let reducedMotion = false;
let autoOrbit = new URLSearchParams(location.search).get('play') !== '0';

const centerH = syntheticHeightAt(ring, 0, 100, 0, 1);

function rebuildSettlement(): void {
  const radiusM = partCount <= 60 ? 35 : 85;
  const batch = generateProceduralSettlementBatch(
    ring,
    rk,
    { ts0: 0, s: 100, u: 0, h: centerH },
    partCount,
    radiusM,
  );
  // Sit every modular structure cleanly on the undulating synthetic heightfield.
  for (let i = 0; i < batch.count; i++) {
    const absS = (batch.ts0?.[i] ?? 0) * TILE_BASE_M + (batch.s[i] ?? 0);
    const u = batch.u[i] ?? 0;
    batch.h[i] = syntheticHeightAt(ring, 0, absS, u, 1) + 0.1;
  }
  buildingPass.setBuildingBatch(batch);
}

const host = await startWorkbenchHost({
  id: 'building',
  ring,
  initialCamera: {
    s: 74,
    u: -14,
    h: centerH + 8,
    yaw: 0.48,
    pitch: -0.15,
    fovRad: 1.0,
  },
  initialTimeFrac: 0.73,
  flags: [BUILDING_FLAG],
  extraPasses: [{ id: 'building', module: { default: () => buildingPass, flag: BUILDING_FLAG } }],
  onTick: ({ elapsedS, camera }) => {
    if (!autoOrbit) return;
    const angle = elapsedS * 0.12;
    const r = 24;
    camera.s = 100 - Math.cos(angle) * r;
    camera.u = -Math.sin(angle) * r;
    camera.h = syntheticHeightAt(ring, 0, camera.s, camera.u, 1) + 8;
    camera.yaw = Math.atan2(-camera.u, 100 - camera.s);
  },
  formatExtraStats: () =>
    `visible=${buildingPass.stats.lastVisibleCount}/${partCount} · draws=${buildingPass.stats.lastDrawCalls} · coalesced=${String(buildingPass.stats.lastCoalesced)}`,
});

rebuildSettlement();
qualityBtn.textContent = `Quality: ${quality}`;
orbitBtn.textContent = `Orbit: ${autoOrbit ? 'on' : 'off'}`;

presetSel.addEventListener('change', () => {
  partCount = Number(presetSel.value) || 160;
  rebuildSettlement();
});
timeSel.addEventListener('change', () => {
  host.handle.setTimeFrac(Number(timeSel.value));
});
distSel.addEventListener('change', () => {
  buildingPass.setDrawDistance(Number(distSel.value) || 480);
});
qualityBtn.addEventListener('click', () => {
  quality = quality === 'low' ? 'high' : 'low';
  qualityBtn.textContent = `Quality: ${quality}`;
  host.handle.setQuality(quality);
});
motionBtn.addEventListener('click', () => {
  reducedMotion = !reducedMotion;
  motionBtn.textContent = `Motion: ${reducedMotion ? 'reduced' : 'animated'}`;
  buildingPass.setReducedMotion(reducedMotion);
});
orbitBtn.addEventListener('click', () => {
  autoOrbit = !autoOrbit;
  orbitBtn.textContent = `Orbit: ${autoOrbit ? 'on' : 'off'}`;
});
