import { ringKey } from '@arcward/ringspec';
import { buildBuildingBatchFromItems } from '../src/building/batch.ts';
import { BuildingPass } from '../src/building/pass.ts';
import { BUILDING_FLAG } from '../src/building/types.ts';
import { surveyRidge } from '../src/hero-landmarks/ridge.ts';
import { ridgePass } from '../src/hero-landmarks/ridge-pass.ts';
import { skyPresetById } from '../src/sky/presets.ts';
import { syntheticHeightAt } from '../src/terrain/synthetic.ts';
import { startWorkbenchHost } from './_shared.ts';
import { buildHamletFixture } from './hamlet.ts';

const url = new URL(location.href);
const ring = skyPresetById('tuned').spec;
const terrain = (s: number, u: number) => syntheticHeightAt(ring, 0, s, u, 1);
const s = 35,
  u = url.searchParams.get('site') === 'slope' ? -20 : 40;
const compact = url.searchParams.get('size') === 'pad';
const site = surveyRidge(ring, s, u, terrain, compact ? 'pad' : 'monument');
if (!site) throw new Error('Ridge survey rejected this site');
// Rotate the entire existing regional intact water house by half a turn to face the ridge.
const house = buildHamletFixture(
  (x, y) => terrain(s + 100 - x, u - y),
  new URLSearchParams('family=water-house&state=intact'),
);
const items = house.items.map((p) => ({
  ...p,
  s: s + 100 - p.s,
  u: u - p.u,
  yawRad: p.yawRad + Math.PI,
}));
const building = new BuildingPass({ drawDistanceM: 800 });
building.setBuildingBatch({
  ...buildBuildingBatchFromItems(ringKey(ring), items),
  scaleX: Float32Array.from(items, (i) => i.size[0]),
  scaleY: Float32Array.from(items, (i) => i.size[1]),
  scaleZ: Float32Array.from(items, (i) => i.size[2]),
});
const tower = ridgePass(ring, site);
function mark(distance: number, h: number, y: number, target: number, fovRad: number) {
  return {
    s: s + distance,
    u,
    h,
    yaw: Math.atan2(y, -distance),
    pitch: Math.atan2(target - h, distance),
    fovRad,
  };
}
// Sight over the terrain crest nearest the channel. A fixed eye height at
// the far end can leave the entire house below the intervening ridge.
// Offset the eye along the facade to expose the length of the race.
const along = Math.sqrt(200 ** 2 - 80 ** 2);
let channelEye = Math.max(terrain(s + along, u + 80) + 9, house.floor + 54);
for (let d = 4; d <= 200; d += 2) {
  const h = terrain(s + (along * d) / 200, u + (80 * d) / 200);
  channelEye = Math.max(channelEye, house.floor + ((h - house.floor) * 200) / d + 14);
}
const marks = {
  ridge: mark(
    1000,
    site.overlook,
    site.u - u,
    site.crown - 32 * site.verticalScale,
    compact ? 0.055 : 0.23,
  ),
  channel: {
    s: s + along,
    u: u + 80,
    h: channelEye,
    yaw: Math.atan2(-77, -along),
    pitch: Math.atan2(house.floor + (compact ? 5 : 2) - channelEye, 200),
    fovRad: compact ? 0.096 : 0.09,
  },
  door: mark(6.5, Math.max(house.floor, terrain(s + 6.5, u)) + 1.65, 0, house.floor + 1.65, 1.08),
};
const host = await startWorkbenchHost({
  id: 'ridge',
  ring,
  initialCamera: marks.ridge,
  initialTimeFrac: 0.36,
  flags: [BUILDING_FLAG],
  extraPasses: [
    { id: 'ridge', module: { default: () => tower } },
    { id: 'building', module: { default: () => building, flag: BUILDING_FLAG } },
  ],
  formatExtraStats: () =>
    `House · ${building.stats.lastVisibleCount}/${items.length} pieces · ${building.stats.lastDrawCalls} draws`,
});
host.handle.setPlaying(false);
const buttons = document.querySelectorAll<HTMLButtonElement>('button[data-mark]');
function jump(key: string) {
  const name = key === 'door' || key === 'channel' ? key : 'ridge';
  Object.assign(host.camera, marks[name]);
  for (const b of buttons) b.setAttribute('aria-pressed', String(b.dataset.mark === name));
  url.searchParams.set('camera', name);
  history.replaceState(null, '', url);
}
for (const b of buttons) b.onclick = () => jump(b.dataset.mark ?? '');
jump(url.searchParams.get('camera') ?? '');
for (const el of document.querySelectorAll('select')) {
  const v = url.searchParams.get(el.id);
  if (v && Array.from(el.options).some((o) => o.value === v)) el.value = v;
  el.onchange = () => {
    url.searchParams.set(el.id, el.value);
    if (el.id === 'site' || el.id === 'size') {
      location.assign(url);
      return;
    }
    if (el.id === 'quality') host.handle.setQuality(el.value === 'high' ? 'high' : 'low');
    if (el.id === 'light') host.handle.setTimeFrac(Number(el.value));
    history.replaceState(null, '', url);
  };
  if (el.id === 'light') host.handle.setTimeFrac(Number(el.value));
}
