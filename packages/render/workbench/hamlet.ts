import { buildSiteParts } from '../src/building/architecture/site.ts';
import type { CameraOrbitState } from './_shared.ts';

const yaw = -0.12;
const c = Math.cos(yaw);
const s = Math.sin(yaw);

// x runs through the door, y along the facade. Survey and place in one frame.
function site(x: number, y: number) {
  return { s: 100 + x * c - y * s, u: x * s + y * c };
}

// Eye rail for the shared host's free camera, not a collision solver.
export function pathHeight(
  fixture: ReturnType<typeof buildHamletFixture>,
  pos: CameraOrbitState,
  terrain: number,
) {
  const x = (pos.s - 100) * c + pos.u * s;
  const y = pos.u * c - (pos.s - 100) * s;
  if (Math.abs(y) > 0.6 || x > 1.5) return terrain;
  const tread = Math.floor((-2.225 - x) / 0.55);
  return Math.max(terrain, tread < 0 ? fixture.floor : (fixture.steps[tread] ?? terrain));
}

export function buildHamletFixture(
  heightAt: (s: number, u: number) => number,
  params = new URLSearchParams(globalThis.location?.search),
) {
  function ground(x: number, y: number) {
    const p = site(x, y);
    return heightAt(p.s, p.u);
  }
  const family = params.get('family');
  const regional = family === 'water-house' || family === 'ridge-relay' || family === 'flood-court';
  const state = params.get('state');
  const condition = state === 'abandoned' || state === 'repaired' ? state : 'intact';
  const layout = buildSiteParts(
    Number(params.get('seed') ?? 42),
    regional ? family : 'water-house',
    regional ? condition : null,
    { ground },
  );
  const { floor, steps } = layout;
  const items = layout.items.map((part) => ({
    ...part,
    ...site(part.s, part.u),
    yawRad: yaw + part.yawRad,
  }));
  const relay = family === 'ridge-relay';
  const doorwayX = regional ? -3.5 : -1.5;
  const cameras: Record<'approach' | 'doorway' | 'roof', CameraOrbitState> = {
    approach: {
      ...site(-21.5, 0),
      h: ground(-21.5, 0) + 1.65,
      yaw,
      pitch: Math.atan2(floor - ground(-21.5, 0) + (relay ? 3.5 : 0), 20),
      fovRad: 0.8,
    },
    doorway: { ...site(doorwayX, 0), h: floor + 1.65, yaw, pitch: -0.12, fovRad: 1.25 },
    roof: {
      ...site(-7, -8),
      h: floor + 8,
      yaw: yaw + Math.atan2(8, 7),
      pitch: -0.52,
      fovRad: 0.93,
    },
  };
  // Reuse the host's free-flight mark (the other two snap to walking height).
  if (regional && params.get('range') === '200') {
    // The intervening ridge can hide the entire low arcade. Clear the
    // steepest sightline from the threshold, not just the camera's foot.
    let h = floor + 30;
    for (let d = 4; d <= 200; d += 2) {
      h = Math.max(h, floor + (200 * (ground(-1.5 - d, 0) - floor)) / d + 12);
    }
    cameras.roof = {
      ...site(-201.5, 0),
      h,
      yaw,
      pitch: Math.atan2(floor + (relay ? 5 : 2) - h, 200),
      fovRad: 0.075,
    };
  }
  return { items, floor, cameras, steps };
}
