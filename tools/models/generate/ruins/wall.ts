// The wall: one module long (x from -2 to 2 m), so walls butt end to end on the 4 m grid.
import { MeshBuilder } from './mesh.ts';
import { makeRng, mixSeed } from './rng.ts';
import { breakProfile, buildRun, rubble } from './run.ts';
import { RUIN_MODULE_M, type RuinStyle } from './style.ts';

/** Ground the footing is sunk below, so a piece sits on uneven terrain without a gap. */
export const RUIN_SINK_M = 0.5;

export function thicknessFn(st: RuinStyle, base: number, height: number) {
  return (y: number): number => base * (1 - st.taper * Math.min(1, Math.max(0, y) / height));
}

export function buildWall(st: RuinStyle): MeshBuilder {
  const rng = makeRng(mixSeed(st.seed, 0x3a11));
  const mb = new MeshBuilder();
  const half = RUIN_MODULE_M / 2;
  const H = st.wallHeight;
  const T = st.wallThickness;
  const thickAt = thicknessFn(st, T, H);
  // Footing: wider than the wall, flush at the ends.
  buildRun(
    mb,
    {
      ...st,
      courseH: st.footH + RUIN_SINK_M,
      liftH: st.footH + RUIN_SINK_M,
      panelCols: 0,
      plaqueChance: 0,
    },
    rng,
    {
      x0: -half,
      x1: half,
      y0: -RUIN_SINK_M,
      y1: st.footH,
      thickAt: () => T + 2 * st.footProj,
      breakAt: () => Infinity,
      coping: false,
      inlayY: [],
    },
  );
  const breakAt = breakProfile(rng.fork(1), H, st.footH, st.damage);
  buildRun(mb, st, rng, {
    x0: -half,
    x1: half,
    y0: st.footH,
    y1: H,
    thickAt,
    breakAt,
    coping: true,
    inlayY: st.inlayAt.map((f) => st.footH + f * (H - st.footH)),
  });
  const fallen = Math.round(st.damage * 9);
  const unit = st.construction === 'cast' ? [1.0, 0.5, T] : [st.blockLen, st.courseH, T];
  rubble(mb, st, rng.fork(2), fallen, half, T / 2 + st.footProj, unit as [number, number, number]);
  return mb;
}
