// Interactive workbench for BuildingPass (?flags=building, #1366, #1480).
import { type Quality, TILE_BASE_M } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import {
  buildBuildingBatchFromItems,
  generateProceduralSettlementBatch,
} from '../src/building/batch.ts';
import createBuildingPass, { type BuildingPass } from '../src/building/pass.ts';
import { BUILDING_FLAG } from '../src/building/types.ts';
import { skyPresetById } from '../src/sky/presets.ts';
import { syntheticHeightAt } from '../src/terrain/synthetic.ts';
import { startWorkbenchHost } from './_shared.ts';

import { buildHamletFixture, pathHeight } from './hamlet.ts';

const cameraSel = document.getElementById('sel-camera') as HTMLSelectElement;
const presetSel = document.getElementById('sel-preset') as HTMLSelectElement;
const timeSel = document.getElementById('sel-time') as HTMLSelectElement;
const distSel = document.getElementById('sel-dist') as HTMLSelectElement;
const qualityBtn = document.getElementById('btn-quality') as HTMLButtonElement;
const motionBtn = document.getElementById('btn-motion') as HTMLButtonElement;
const orbitBtn = document.getElementById('btn-orbit') as HTMLButtonElement;

const ring = skyPresetById('tuned').spec;
const rk = computeRingKey(ring);
const buildingPass = createBuildingPass() as BuildingPass;

const params = new URLSearchParams(location.search);
for (const [select, key] of [
  [presetSel, 'preset'],
  [cameraSel, 'camera'],
  [timeSel, 't'],
] as const) {
  const value = params.get(key);
  const option = Array.from(select.options).find((o) =>
    key === 't' ? Number(o.value) === Number(value) : o.value === value,
  );
  if (option) select.value = option.value;
}
const terrain = (s: number, u: number) => syntheticHeightAt(ring, 0, s, u, 1);
const centerH = terrain(100, 0);
const fixture = buildHamletFixture(terrain);
const cameraMark = () => fixture.cameras[cameraSel.value as keyof typeof fixture.cameras];
let partCount = 0;
let quality: Quality = params.get('quality') === 'high' ? 'high' : 'low';
let reducedMotion = false;
let autoOrbit =
  params.get('play') === '1' ||
  (!params.has('play') && !params.has('camera') && presetSel.value !== 'hamlet');

function rebuildSettlement(): void {
  if (presetSel.value === 'hamlet') {
    const { items } = fixture;
    partCount = items.length;
    buildingPass.setBuildingBatch({
      ...buildBuildingBatchFromItems(rk, items),
      scaleX: Float32Array.from(items, (i) => i.size[0]),
      scaleY: Float32Array.from(items, (i) => i.size[1]),
      scaleZ: Float32Array.from(items, (i) => i.size[2]),
    });
    return;
  }
  partCount = Number(presetSel.value);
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
  initialCamera: cameraMark(),
  initialTimeFrac: 0.73,
  flags: [BUILDING_FLAG],
  extraPasses: [{ id: 'building', module: { default: () => buildingPass, flag: BUILDING_FLAG } }],
  onTick: ({ elapsedS, camera }) => {
    if (!autoOrbit) {
      if (presetSel.value === 'hamlet' && cameraSel.value !== 'roof') {
        camera.h = pathHeight(fixture, camera, terrain(camera.s, camera.u)) + 1.65;
      }
      return;
    }
    const angle = elapsedS * 0.12;
    const r = 24;
    camera.s = 100 - Math.cos(angle) * r;
    camera.u = -Math.sin(angle) * r;
    camera.h = syntheticHeightAt(ring, 0, camera.s, camera.u, 1) + 8;
    camera.yaw = Math.atan2(-camera.u, 100 - camera.s);
    camera.pitch = Math.atan2(centerH + 2 - camera.h, r);
  },
  formatExtraStats: () =>
    `visible=${buildingPass.stats.lastVisibleCount}/${partCount} · draws=${buildingPass.stats.lastDrawCalls} · coalesced=${String(buildingPass.stats.lastCoalesced)}`,
});

rebuildSettlement();
qualityBtn.textContent = `Quality: ${quality}`;
orbitBtn.textContent = `Orbit: ${autoOrbit ? 'on' : 'off'}`;

presetSel.addEventListener('change', rebuildSettlement);
cameraSel.addEventListener('change', () => {
  autoOrbit = false;
  orbitBtn.textContent = 'Orbit: off';
  Object.assign(host.camera, cameraMark());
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
  host.handle.setPlaying(autoOrbit);
  orbitBtn.textContent = `Orbit: ${autoOrbit ? 'on' : 'off'}`;
});
