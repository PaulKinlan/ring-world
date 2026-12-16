import { createWorld, observeSurroundings, sampleLocalGrid } from '@arcward/sim';
import { createWater } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { sampleLocalGridFast } from './local-grid.ts';
import { renderTopoCard } from './topo-card.ts';
import { resolveRingRuntime } from './world-session.ts';

function makeWorld(
  ringKey: string,
  pos: { ts0: number; s: number; u: number; h: number },
  yaw = 0,
) {
  const runtime = resolveRingRuntime(ringKey);
  if (!runtime) {
    throw new Error(`Missing runtime for ${ringKey}`);
  }
  const world = createWorld(['no-sim-water']);
  world.ring = runtime.spec;
  world.view.pos = { ...pos };
  world.view.yaw = yaw;
  return { world, runtime };
}

describe('sampleLocalGridFast parity & topo-card SVG optimization', () => {
  it('matches sampleLocalGrid bit-for-bit across ocean, coastline, rim edges, seam wrap, yaws, and sizes', () => {
    const cases: ReadonlyArray<{
      ringKey: string;
      pos: { ts0: number; s: number; u: number; h: number };
      yaw: number;
      size: number;
      stepM: number;
    }> = [
      // Open-ring ocean (bench hotspot)
      {
        ringKey: 'amber-hollow',
        pos: { ts0: 12, s: 48, u: 120, h: 85 },
        yaw: 0,
        size: 17,
        stepM: 32,
      },
      // Coastline + steep slope + sand/grass/rock/water mix across tile wrap & rotated yaw
      {
        ringKey: 'amber-hollow',
        pos: { ts0: 76, s: 36, u: -1200, h: 9 },
        yaw: 0.73,
        size: 21,
        stepM: 12,
      },
      // Ring seam wraparound (`ts0 = 0` & near max tile)
      {
        ringKey: 'amber-hollow',
        pos: { ts0: 0, s: 0.25, u: 0, h: 20 },
        yaw: 2.41,
        size: 17,
        stepM: 4,
      },
      // Near-rim out-of-bounds `'B'` clamping
      {
        ringKey: 'amber-hollow',
        pos: { ts0: 5, s: 32, u: 1_960, h: 1200 },
        yaw: 0.4,
        size: 17,
        stepM: 75,
      },
      // O'Neill cylinder with Option B skylight windows (`B`) and foundation (`F`)
      {
        ringKey: 'island-three-banded',
        pos: { ts0: 45, s: 0, u: 0, h: 10 },
        yaw: 1.15,
        size: 17,
        stepM: 32,
      },
      // Second preset with lagoons/islands
      {
        ringKey: 'archipelago-cays',
        pos: { ts0: 100, s: 17.5, u: -200, h: 50 },
        yaw: 1.57,
        size: 25,
        stepM: 16,
      },
      // Inland grassland (`18 < h < snowline`, slope-dependent grass/rock)
      {
        ringKey: 'amber-hollow',
        pos: { ts0: 119, s: 32, u: 2_250, h: 33.8 },
        yaw: 0.42,
        size: 17,
        stepM: 32,
      },
      // Inland river valley (`groundAndWaterAt` river/lake depth > 0 + bank slopes)
      {
        ringKey: 'amber-hollow',
        pos: { ts0: 176_103, s: 32, u: 1_250, h: 20.6 },
        yaw: 1.92,
        size: 17,
        stepM: 75,
      },
      // High-altitude ridge spanning >= 700 m rock band and snowline transitions
      {
        ringKey: 'amber-hollow',
        pos: { ts0: 398_344, s: 32, u: 1_250, h: 739.3 },
        yaw: 2.85,
        size: 17,
        stepM: 75,
      },
    ];

    for (const c of cases) {
      const { world, runtime } = makeWorld(c.ringKey, c.pos, c.yaw);
      const ref = sampleLocalGrid(world, {
        size: c.size,
        stepM: c.stepM,
        ctx: runtime.ctx,
        ground: runtime.ground,
        water: null,
      });
      const fast = sampleLocalGridFast(world, {
        size: c.size,
        stepM: c.stepM,
        ctx: runtime.ctx,
        ground: runtime.ground,
        water: null,
      });
      expect(fast).toEqual(ref);
    }
  });

  it('falls back cleanly to custom Ground heightAt overrides on ring-v1 while preserving parity', () => {
    const { world, runtime } = makeWorld('amber-hollow', { ts0: 119, s: 32, u: 2_250, h: 40 });
    const shiftedGround = {
      ...runtime.ground,
      heightAt(ts0: number, s: number, u: number) {
        return runtime.ground.heightAt(ts0, s, u) + 5;
      },
    };
    const ref = sampleLocalGrid(world, {
      size: 7,
      stepM: 32,
      ctx: runtime.ctx,
      ground: shiftedGround,
      water: null,
    });
    const fast = sampleLocalGridFast(world, {
      size: 7,
      stepM: 32,
      ctx: runtime.ctx,
      ground: shiftedGround,
      water: null,
    });
    expect(fast).toEqual(ref);
  });

  it('delegates cleanly to sampleLocalGrid for degenerate worlds or explicit non-null Water', () => {
    const { world, runtime } = makeWorld('amber-hollow', { ts0: 12, s: 48, u: 120, h: 85 });
    const water = createWater(runtime.ctx);
    const refWithWater = sampleLocalGrid(world, {
      size: 7,
      stepM: 32,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water,
    });
    const fastWithWater = sampleLocalGridFast(world, {
      size: 7,
      stepM: 32,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water,
    });
    expect(fastWithWater).toEqual(refWithWater);

    const broken = createWorld([]);
    expect(sampleLocalGridFast(broken, { size: 7 })).toEqual(sampleLocalGrid(broken, { size: 7 }));
  });

  it('renders identical compact topdown SVG with or without explicit pose and preserves horizon view', () => {
    const { world, runtime } = makeWorld('amber-hollow', { ts0: 76, s: 36, u: -1200, h: 9 }, 0.73);
    const obs = observeSurroundings(world, {
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
      radiusM: 600,
      maxItems: 24,
    });

    const withPose = renderTopoCard(world, {
      view: 'topdown',
      radiusM: 600,
      widthPx: 240,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
      pose: obs.pose,
    });
    const withoutPose = renderTopoCard(world, {
      view: 'topdown',
      radiusM: 600,
      widthPx: 240,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
    });
    expect(withoutPose.svg).toBe(withPose.svg);
    expect(withoutPose.svg).toContain('<svg ');
    expect(withoutPose.svg).toContain('TOPDOWN');
    expect(withoutPose.svg).toContain('</svg>');
    // Grouped fill `<path fill="#..."` replaces per-cell `<rect>` churn, keeping card compact.
    expect(withoutPose.svg).toContain('<path fill="#');
    expect(withoutPose.svg.length).toBeLessThan(16_000);

    const horizon = renderTopoCard(world, {
      view: 'horizon',
      radiusM: 1200,
      widthPx: 240,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
      radar: obs.radar,
      pose: obs.pose,
    });
    expect(horizon.svg).toContain('HORIZON');
    expect(horizon.svg).toContain('<polygon ');
    expect(horizon.svg).toContain('</svg>');

    // Inland river & high-rock topdown cards preserve river water & rock/snow palette cleanly.
    const riverWorld = makeWorld('amber-hollow', { ts0: 176_103, s: 32, u: 1_250, h: 20.6 }, 0.4);
    const riverCard = renderTopoCard(riverWorld.world, {
      view: 'topdown',
      radiusM: 600,
      widthPx: 240,
      ctx: riverWorld.runtime.ctx,
      ground: riverWorld.runtime.ground,
      water: null,
    });
    expect(riverCard.svg).toContain('TOPDOWN');
    expect(riverCard.svg).toContain('<path fill="#');
    expect(riverCard.svg.length).toBeLessThan(16_000);
  });

  it('preserves stepM >= 64 parity, TopDownLayout width caching, and rotated-yaw horizon determinism', () => {
    const { world, runtime } = makeWorld(
      'amber-hollow',
      { ts0: 176_103, s: 32, u: 1_250, h: 20.6 },
      0.4,
    );
    const refCoarse = sampleLocalGrid(world, {
      size: 9,
      stepM: 96,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
    });
    const fastCoarse = sampleLocalGridFast(world, {
      size: 9,
      stepM: 96,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
    });
    expect(fastCoarse).toEqual(refCoarse);

    const w180a = renderTopoCard(world, {
      view: 'topdown',
      radiusM: 600,
      widthPx: 180,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
    });
    const w240 = renderTopoCard(world, {
      view: 'topdown',
      radiusM: 600,
      widthPx: 240,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
    });
    const w180b = renderTopoCard(world, {
      view: 'topdown',
      radiusM: 600,
      widthPx: 180,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
    });
    expect(w180b.svg).toBe(w180a.svg);
    expect(w240.svg).not.toBe(w180a.svg);

    const obs = observeSurroundings(world, {
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
      radiusM: 600,
      maxItems: 24,
    });
    const hEast = renderTopoCard(world, {
      view: 'horizon',
      radiusM: 1200,
      widthPx: 200,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
      pose: { ...obs.pose, yawRad: 0.4, yawDeg: (0.4 * 180) / Math.PI },
    });
    const hWest = renderTopoCard(world, {
      view: 'horizon',
      radiusM: 1200,
      widthPx: 200,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
      pose: { ...obs.pose, yawRad: 2.1, yawDeg: (2.1 * 180) / Math.PI },
    });
    const hEastRepeat = renderTopoCard(world, {
      view: 'horizon',
      radiusM: 1200,
      widthPx: 200,
      ctx: runtime.ctx,
      ground: runtime.ground,
      water: null,
      pose: { ...obs.pose, yawRad: 0.4, yawDeg: (0.4 * 180) / Math.PI },
    });
    expect(hEastRepeat.svg).toBe(hEast.svg);
    expect(hWest.svg).not.toBe(hEast.svg);
    expect(hWest.svg).toContain('<polygon ');
  });
});
