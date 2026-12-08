// A 20 s capture of wading into a real generated river and being carried (task `sim-water`,
// definition of done). Runs the real sim systems against `groundFor` and `createWater` on the
// small ring "amber-reach", and writes a top-down picture of the track and a JSON trace:
//   WATER_CAPTURE_DIR=/some/dir pnpm vitest run src/water/capture.test.ts
// Without the variable it is skipped (it builds province networks, slow in Node).
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { crc32, deflateSync } from 'node:zlib';
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { heightAt } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { stepWorld, TICK_HZ } from '../core/sim.ts';
import { discoverSystems } from '../core/systems.ts';
import { input } from '../core/test-fixtures.ts';
import { createWorld, setRing } from '../core/world.ts';
import { EYE_HEIGHT_M } from '../player/capsule.ts';
import { defaultWaterForRing, getWaterState, SIM_WATER_FLAG, sharedRingContext } from './state.ts';

const DIR = process.env.WATER_CAPTURE_DIR;

function png(width: number, height: number, rgba: Uint8Array): Buffer {
  const raw = Buffer.alloc((width * 4 + 1) * height);
  for (let y = 0; y < height; y++) {
    Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(
      raw,
      y * (width * 4 + 1) + 1,
    );
  }
  const chunk = (type: string, data: Buffer) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td) >>> 0);
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

const at = (absS: number, C: number): [number, number] => {
  const s = floorMod(absS, C);
  const ts0 = Math.floor(s / TILE_BASE_M);
  return [ts0, s - ts0 * TILE_BASE_M];
};

describe.skipIf(!DIR)('water capture (real ring)', () => {
  it('wades into a river, swims and is carried for 20 s', () => {
    const { spec } = ringSpecFromName('amber-reach', presets.small);
    const ctx = sharedRingContext(spec);
    const water = defaultWaterForRing(spec);
    if (!water) throw new Error('no water');
    const C = spec.circumferenceM;

    // Find the deepest flowing river point in an 80 km square near a third of the way round,
    // then look closer around it.
    const s0 = (C / 3) | 0;
    const u0 = ctx.halfWidthM * 0.15;
    let best = { s: 0, u: 0, depth: 0, flow: 0 };
    for (let ds = -40_000; ds <= 40_000; ds += 100) {
      for (let du = -40_000; du <= 40_000; du += 100) {
        const [ts0, s] = at(s0 + ds, C);
        const w = water.waterAt(ts0, s, u0 + du);
        const flow = Math.hypot(w.flowS, w.flowU);
        if (w.kind === 'river' && flow > 0.3 && w.depthM > best.depth) {
          best = { s: s0 + ds, u: u0 + du, depth: w.depthM, flow };
        }
      }
    }
    const coarse = { ...best };
    for (let ds = -300; ds <= 300; ds += 5) {
      for (let du = -300; du <= 300; du += 5) {
        const [ts0, s] = at(coarse.s + ds, C);
        const w = water.waterAt(ts0, s, coarse.u + du);
        const flow = Math.hypot(w.flowS, w.flowU);
        if (w.kind === 'river' && flow > 0.3 && w.depthM > best.depth) {
          best = { s: coarse.s + ds, u: coarse.u + du, depth: w.depthM, flow };
        }
      }
    }
    expect(best.depth).toBeGreaterThan(0);

    // Walk out from the river across the current to the water's edge: the start is 1 m inside
    // it. (Starting on the bank does not work yet: the bank lip is too steep to step down, #374.)
    const [ts0b, sb] = at(best.s, C);
    const wb = water.waterAt(ts0b, sb, best.u);
    const nS = -wb.flowU / best.flow;
    const nU = wb.flowS / best.flow;
    let d = 0;
    for (; d < 400; d += 0.5) {
      const [t, s] = at(best.s + nS * d, C);
      if (water.waterAt(t, s, best.u + nU * d).kind === 'none') break;
    }
    const startAbsS = best.s + nS * (d - 1);
    const startU = best.u + nU * (d - 1);
    const [ts0, s] = at(startAbsS, C);
    const groundH = heightAt(ctx, ts0, s, startU);

    const w = createWorld([SIM_WATER_FLAG]);
    setRing(w, spec, { ts0, s, u: startU, h: groundH + EYE_HEIGHT_M }, [Math.atan2(-nU, -nS), 0]);
    const systems = discoverSystems();
    const consumed = { x: 0, y: 0 };
    const trace: {
      t: number;
      ds: number;
      du: number;
      h: number;
      mode: string;
      kind: string;
      depthM: number;
      flowS: number;
      flowU: number;
    }[] = [];
    const origin: RingPos = { ts0, s, u: startU, h: 0 };
    const tickMs: number[] = [];
    for (let i = 0; i < 20 * TICK_HZ; i++) {
      // Wade toward the middle for 8 s, then let go and drift.
      const t0 = performance.now();
      stepWorld(w, systems, input(i < 8 * TICK_HZ ? { moveY: 1 } : {}), consumed);
      tickMs.push(performance.now() - t0);
      const p = w.view.pos;
      const st = getWaterState(w);
      let dsAbs = (p.ts0 - origin.ts0) * TILE_BASE_M + (p.s - origin.s);
      if (dsAbs > C / 2) dsAbs -= C;
      if (dsAbs < -C / 2) dsAbs += C;
      trace.push({
        t: (i + 1) / TICK_HZ,
        ds: dsAbs,
        du: p.u - origin.u,
        h: p.h - EYE_HEIGHT_M,
        mode: st.mode,
        kind: st.kind,
        depthM: st.depthM,
        flowS: st.flowS,
        flowU: st.flowU,
      });
    }
    const modes = new Set(trace.map((r) => r.mode));
    console.log(JSON.stringify({ best, d, every2s: trace.filter((_, i) => i % 120 === 119) }));

    // Top-down picture: 160 m square around the track, 3 px per metre.
    const side = 480;
    const mpp = 160 / side;
    const last = trace[trace.length - 1] as (typeof trace)[number];
    const cS = last.ds / 2;
    const cU = last.du / 2;
    const rgba = new Uint8Array(side * side * 4);
    for (let y = 0; y < side; y++) {
      for (let x = 0; x < side; x++) {
        const ds = cS + (x - side / 2) * mpp;
        const du = cU + (side / 2 - y) * mpp;
        const [t, sx] = at(startAbsS + ds, C);
        const wa = water.waterAt(t, sx, startU + du);
        const gh = heightAt(ctx, t, sx, startU + du);
        const shade = Math.max(0, Math.min(1, (gh - groundH + 6) / 12));
        let r = 70 + 120 * shade;
        let g = 100 + 90 * shade;
        let b = 60 + 60 * shade;
        if (wa.kind !== 'none') {
          const k = Math.min(1, wa.depthM / 4);
          r = 60 - 40 * k;
          g = 140 - 60 * k;
          b = 210 - 40 * k;
        }
        const o = (y * side + x) * 4;
        rgba[o] = r;
        rgba[o + 1] = g;
        rgba[o + 2] = b;
        rgba[o + 3] = 255;
      }
    }
    const colour: Record<string, [number, number, number]> = {
      dry: [255, 255, 255],
      walk: [255, 255, 255],
      wade: [255, 210, 40],
      swim: [230, 40, 40],
    };
    for (const r of trace) {
      const x = Math.round((r.ds - cS) / mpp + side / 2);
      const y = Math.round(side / 2 - (r.du - cU) / mpp);
      const c = colour[r.mode] ?? [255, 0, 255];
      for (let oy = -1; oy <= 1; oy++) {
        for (let ox = -1; ox <= 1; ox++) {
          const px = x + ox;
          const py = y + oy;
          if (px < 0 || py < 0 || px >= side || py >= side) continue;
          const o = (py * side + px) * 4;
          rgba[o] = c[0];
          rgba[o + 1] = c[1];
          rgba[o + 2] = c[2];
        }
      }
    }
    mkdirSync(DIR as string, { recursive: true });
    writeFileSync(join(DIR as string, 'sim-water-capture.png'), png(side, side, rgba));
    writeFileSync(
      join(DIR as string, 'sim-water-capture.json'),
      JSON.stringify(
        { ring: 'amber-reach', preset: 'small', river: best, start: { ts0, s, u: startU }, trace },
        null,
        1,
      ),
    );
    expect(modes.has('swim')).toBe(true);
    // Tick time with and without the flag, walking on the same dry ground (best of 3 runs).
    const dryTick = (flags: string[]) => {
      let bestMs = Number.POSITIVE_INFINITY;
      for (let run = 0; run < 3; run++) {
        const [t, sx] = at(startAbsS + nS * 40, C);
        const ww = createWorld(flags);
        setRing(
          ww,
          spec,
          {
            ts0: t,
            s: sx,
            u: startU + nU * 40,
            h: heightAt(ctx, t, sx, startU + nU * 40) + EYE_HEIGHT_M,
          },
          [Math.atan2(nU, nS), 0],
        );
        const cc = { x: 0, y: 0 };
        for (let i = 0; i < 30; i++) stepWorld(ww, systems, input({ moveY: 1 }), cc);
        const t0 = performance.now();
        for (let i = 0; i < 600; i++) stepWorld(ww, systems, input({ moveY: 1 }), cc);
        bestMs = Math.min(bestMs, (performance.now() - t0) / 600);
      }
      return bestMs;
    };
    const off = dryTick([]);
    const on = dryTick([SIM_WATER_FLAG]);
    console.log(`dry walk tick: flag off ${off.toFixed(4)} ms, flag on ${on.toFixed(4)} ms`);
    const sorted = [...tickMs].sort((a, b) => a - b);
    console.log(
      `river depth ${best.depth.toFixed(2)} m flow ${best.flow.toFixed(2)} m/s; modes ${[...modes].join(',')}; ` +
        `tick median ${sorted[sorted.length >> 1]?.toFixed(4)} ms p99 ${sorted[Math.floor(sorted.length * 0.99)]?.toFixed(4)} ms`,
    );
  }, 300_000);
});
