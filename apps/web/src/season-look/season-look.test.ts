// Pure-Node tests for `?flags=season-look` and year-scrub season-look integration (#5211, Design 62).
import {
  createSeasonLook,
  NEUTRAL_SEASON_LOOK,
  type RenderPass,
  type RingPos,
  type RingSpec,
  type SeasonLook,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { deriveSeasonCycle } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import { resolveBridgePathForPortMessage } from '../workers/render-bridges-lazy.ts';
import {
  attachRenderBridge as attachYearScrubBridge,
  sanitizeYearKeyframes,
  sanitizeYearSeasonLook,
  type YearScrubPayload,
} from '../year-scrub/render-bridge.ts';
import { sampleYear } from '../year-scrub/sampler.ts';
import { attachSeasonLook, SEASON_LOOK_SAMPLE_INTERVAL_S } from './boot.ts';
import type { SeasonLookTarget } from './channel-mirror.ts';
import { createSeasonLookEaser } from './easing.ts';
import {
  attachRenderBridge,
  createSeasonLookSender,
  SEASON_LOOK_PORT_FLAG,
  type SeasonLookPayload,
  sanitizeSeasonLookPayload,
} from './render-bridge.ts';
import { sampleSeasonLook, sampleSeasonLookInto } from './sampler.ts';

const SMALL = ringSpecFromName('amber-hollow', presets.small).spec;

describe('web-season-look (#5211, Design 62)', () => {
  it('samples deterministic SeasonLook for a fixed ring, place, and time within < 0.05 ms/s CPU budget', async () => {
    const cycle = deriveSeasonCycle(SMALL);
    const pos: RingPos = { ts0: 2, s: 12, u: 0, h: 1200 };
    const lookA = sampleSeasonLook(SMALL, pos, 0);
    const lookB = sampleSeasonLook(SMALL, pos, cycle.periodGameS * 0.5);
    const lookRepeat = sampleSeasonLook(SMALL, pos, 0);

    expect(lookA).toEqual(lookRepeat);
    // Opposite halves of the year must have opposite phase vectors.
    expect(lookA.phaseSin * lookB.phaseSin + lookA.phaseCos * lookB.phaseCos).toBeCloseTo(-1, 3);
    // All lanes stay strictly finite and in contract bounds.
    for (const look of [lookA, lookB]) {
      expect(look.leaf).toBeGreaterThanOrEqual(0);
      expect(look.leaf).toBeLessThanOrEqual(1);
      expect(look.snow).toBeGreaterThanOrEqual(0);
      expect(look.snow).toBeLessThanOrEqual(1);
      expect(look.dry).toBeGreaterThanOrEqual(0);
      expect(look.dry).toBeLessThanOrEqual(1);
      expect(look.bloom).toBeGreaterThanOrEqual(0);
      expect(look.bloom).toBeLessThanOrEqual(1);
      expect(Number.isFinite(look.snowLineShiftM)).toBe(true);
    }

    // Rule-9 budget: sampling once per second must stay well below 0.05 ms/sample (10x ceiling = 0.50 ms).
    const scratch = createSeasonLook();
    const { normalisedMs } = await measureBudget(() => {
      for (let i = 0; i < 200; i++) {
        sampleSeasonLookInto(SMALL, pos, i * 1000, scratch);
      }
    });
    expect(normalisedMs / 200).toBeLessThan(0.5);
  });

  it('eases smoothly between targets, wraps phase the short way, and converges to settled', () => {
    const easer = createSeasonLookEaser(3);
    const lateWinter: SeasonLook = {
      leaf: 0,
      turn: 0,
      snow: 1,
      dry: 0.2,
      bloom: 0,
      phaseSin: Math.sin(-0.15),
      phaseCos: Math.cos(-0.15),
      snowLineShiftM: -600,
    };
    const earlySpring: SeasonLook = {
      leaf: 1,
      turn: 0,
      snow: 0,
      dry: 0,
      bloom: 0.8,
      phaseSin: Math.sin(0.15),
      phaseCos: Math.cos(0.15),
      snowLineShiftM: 0,
    };

    easer.setTarget(lateWinter, true);
    expect(easer.settled).toBe(true);
    expect(easer.current.snow).toBe(1);

    easer.setTarget(earlySpring, false);
    expect(easer.settled).toBe(false);
    expect(easer.step(0.5)).toBe(true);
    expect(easer.current.snow).toBeGreaterThan(0.1);
    expect(easer.current.snow).toBeLessThan(0.9);
    // Short-way wrap across 0 rad keeps phaseCos near +1 (never passes through -1 summer!).
    expect(easer.current.phaseCos).toBeGreaterThan(0.95);

    for (let i = 0; i < 40; i++) easer.step(0.5);
    expect(easer.settled).toBe(true);
    expect(easer.current.snow).toBeCloseTo(0, 4);
    expect(easer.current.bloom).toBeCloseTo(0.8, 4);
    expect(easer.step(0.5)).toBe(false);
  });

  it('samples at most once per second, snaps on teleport/ring change, and sends neutral once on stop()', () => {
    let clockS = 100;
    let curPos: RingPos = { ts0: 1, s: 10, u: 0, h: 100 };
    let curTimeS = 0;
    let curSpec: RingSpec = SMALL;
    const ringListeners: Array<(u: { spec: RingSpec }) => void> = [];
    const sent: Array<{ kind: 'set'; look: SeasonLook } | { kind: 'neutral' }> = [];
    let closed = 0;

    const app = {
      get spec() {
        return curSpec;
      },
      readCurrentView: () => ({ pos: curPos, timeS: curTimeS }),
      readLiveView: () => ({ pos: curPos }),
      onRingChange: (fn: (u: { spec: RingSpec }) => void) => {
        ringListeners.push(fn);
        return () => {
          const i = ringListeners.indexOf(fn);
          if (i >= 0) ringListeners.splice(i, 1);
        };
      },
    };

    const ctrl = attachSeasonLook(app as never, {
      autoRun: false,
      now: () => clockS,
      reducedMotion: () => false,
      renderSender: {
        set: (look) => sent.push({ kind: 'set', look: { ...look } }),
        neutral: () => sent.push({ kind: 'neutral' }),
        close: () => {
          closed++;
        },
      },
    });

    // Immediate first sample snaps and sends once.
    expect(ctrl.sampleCount).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.kind).toBe('set');

    // Within 1 s interval: does NOT resample.
    clockS += SEASON_LOOK_SAMPLE_INTERVAL_S * 0.5;
    curTimeS += 10_000;
    ctrl.tick(0.5);
    expect(ctrl.sampleCount).toBe(1);

    // After 1 s interval: resamples once and eases.
    clockS += SEASON_LOOK_SAMPLE_INTERVAL_S;
    curTimeS = deriveSeasonCycle(SMALL).periodGameS * 0.5;
    ctrl.tick(0.5);
    expect(ctrl.sampleCount).toBe(2);
    expect(sent.length).toBeGreaterThanOrEqual(2);

    // Teleport (> 500 m) triggers immediate resample + snap even within 1 s.
    clockS += 0.1;
    curPos = { ts0: 25, s: 10, u: 0, h: 100 };
    ctrl.tick(0.1);
    expect(ctrl.sampleCount).toBe(3);

    // Ring change triggers immediate resample + snap.
    curSpec = ringSpecFromName('glass-arch', presets.small).spec;
    for (const fn of ringListeners) fn({ spec: curSpec });
    expect(ctrl.sampleCount).toBe(4);

    // Stopping sends neutral once and closes cleanly; second stop is a no-op.
    const beforeStop = sent.length;
    ctrl.stop();
    ctrl.stop();
    expect(sent.slice(beforeStop)).toEqual([{ kind: 'neutral' }]);
    expect(closed).toBe(1);
    expect(ringListeners).toHaveLength(0);
  });

  it('auto-discovers season-look render bridge, sanitizes payloads, and resets to neutral on ring change', () => {
    const { port1, port2 } = new MessageChannel();
    expect(resolveBridgePathForPortMessage({ [SEASON_LOOK_PORT_FLAG]: true, port: port2 })).toBe(
      '../season-look/render-bridge.ts',
    );
    port1.close();
    port2.close();

    // Sanitizer rejects junk and clamps out-of-range fields.
    expect(sanitizeSeasonLookPayload('bad')).toBeNull();
    expect(sanitizeSeasonLookPayload({ type: 'neutral' })).toEqual({ type: 'neutral' });
    const clean = sanitizeSeasonLookPayload({
      type: 'set',
      look: { leaf: 9, snow: -2, dry: Number.NaN, bloom: 0.5, snowLineShiftM: 999_999 },
    });
    expect(clean?.type).toBe('set');
    if (clean?.type === 'set') {
      expect(clean.look.leaf).toBe(1);
      expect(clean.look.snow).toBe(0);
      expect(clean.look.dry).toBe(0);
      expect(clean.look.bloom).toBe(0.5);
      expect(clean.look.snowLineShiftM).toBeLessThanOrEqual(20_000);
    }

    // Bridge buffers a look arriving before onSeasonLook, replays it, and resets on onRing.
    let listener: ((e: MessageEvent) => void) | null = null;
    const scope = {
      addEventListener(_t: string, fn: (e: MessageEvent) => void) {
        listener = fn;
      },
    };
    const hooks = attachRenderBridge(scope as never, {});
    const port = { onmessage: null as ((e: MessageEvent) => void) | null };
    (listener as unknown as (e: MessageEvent) => void)({
      data: { [SEASON_LOOK_PORT_FLAG]: true, port },
    } as MessageEvent);
    const post = (payload: SeasonLookPayload) =>
      port.onmessage?.({ data: payload } as MessageEvent);

    const applied: Array<Readonly<SeasonLook> | null> = [];
    const target: SeasonLookTarget = {
      setSeasonLook(look) {
        applied.push(look ? { ...look } : null);
      },
    };

    const winter: SeasonLook = { ...NEUTRAL_SEASON_LOOK, leaf: 0, snow: 1 };
    post({ type: 'set', look: winter });
    expect(applied).toHaveLength(0);

    hooks.onSeasonLook?.(target);
    expect(applied).toHaveLength(1);
    expect(applied[0]?.snow).toBe(1);

    post({ type: 'neutral' });
    expect(applied[1]).toBeNull();

    post({ type: 'set', look: winter });
    hooks.onRing?.(SMALL);
    expect(applied[applied.length - 1]).toBeNull();

    // Sender sends neutral once on close().
    const posted: unknown[] = [];
    const fakePort = {
      postMessage: (m: unknown) => void posted.push(m),
      close: () => {},
    } as unknown as MessagePort;
    const sender = createSeasonLookSender(fakePort);
    sender.set(winter);
    sender.close();
    sender.close();
    expect(posted).toEqual([{ type: 'set', look: winter }, { type: 'neutral' }]);
  });

  it('carries SeasonLook in year-scrub keyframes and blends/restores it via seasonLookChannel', () => {
    const sampled = sampleYear(SMALL, { ts0: 2, s: 12, u: 0, h: 1200 }, 0);
    expect(sampled.frames).toHaveLength(24);
    for (const f of sampled.frames) {
      expect(f.seasonLook).toBeDefined();
      expect(f.seasonLook).not.toBeNull();
      expect(f.seasonLook?.leaf).toBeGreaterThanOrEqual(0);
      expect(f.seasonLook?.leaf).toBeLessThanOrEqual(1);
    }

    // Sanitizer handles malformed seasonLook safely.
    expect(sanitizeYearSeasonLook(null)).toBeNull();
    const checked = sanitizeYearSeasonLook({ leaf: -4, snow: 3, bloom: Number.NaN });
    expect(checked?.leaf).toBe(0);
    expect(checked?.snow).toBe(1);
    expect(checked?.bloom).toBe(0);
    const sanitizedMap = sanitizeYearKeyframes([
      {
        offsetDeg: 0,
        phaseDeg: 0,
        growthScale: 1,
        wetnessScale: 1,
        weather: null,
        seasonLook: { leaf: 0.4, snow: 0.7 },
      },
    ]);
    expect(sanitizedMap.get(0)?.seasonLook?.leaf).toBeCloseTo(0.4, 5);
    expect(sanitizedMap.get(0)?.seasonLook?.snow).toBeCloseTo(0.7, 5);

    // Bridge holds live seasonLook during year-scrub preview and restores latest live value on leave.
    let listener: ((e: MessageEvent) => void) | null = null;
    const scope = {
      addEventListener(_t: string, fn: (e: MessageEvent) => void) {
        listener = fn;
      },
    };
    const hooks = attachYearScrubBridge(scope as never, {});
    const port = { onmessage: null as ((e: MessageEvent) => void) | null };
    (listener as unknown as (e: MessageEvent) => void)({
      data: { __arcwardYearScrubPort: true, port },
    } as MessageEvent);
    const send = (payload: YearScrubPayload) => port.onmessage?.({ data: payload } as MessageEvent);

    let activeLook: Readonly<SeasonLook> | null = null;
    const seasonTarget: SeasonLookTarget = {
      setSeasonLook(look) {
        activeLook = look ? { ...look } : null;
      },
    };
    hooks.onSeasonLook?.(seasonTarget);
    hooks.onPasses?.([] as unknown as RenderPass[], SMALL);

    const liveLook: SeasonLook = { ...NEUTRAL_SEASON_LOOK, leaf: 0.9, bloom: 0.5 };
    seasonTarget.setSeasonLook(liveLook);
    expect(activeLook).toEqual(liveLook);

    const syntheticFrames = sampled.frames.map((f) => ({
      ...f,
      seasonLook:
        f.offsetDeg === 180
          ? { ...NEUTRAL_SEASON_LOOK, leaf: 0, snow: 1 }
          : { ...NEUTRAL_SEASON_LOOK, leaf: 1, snow: 0 },
    }));
    send({ type: 'keyframes', frames: syntheticFrames });
    send({ type: 'show', offsetDeg: 180, reducedMotion: false });
    expect((activeLook as SeasonLook | null)?.snow).toBeCloseTo(1, 4);

    // Live updates arriving during preview are held back and restored on leave.
    const laterLive: SeasonLook = { ...NEUTRAL_SEASON_LOOK, dry: 0.65 };
    seasonTarget.setSeasonLook(laterLive);
    expect((activeLook as SeasonLook | null)?.snow).toBeCloseTo(1, 4);

    send({ type: 'leave' });
    expect(activeLook).toEqual(laterLive);
  });
});
