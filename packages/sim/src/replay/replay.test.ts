import {
  CIRC_QUANTUM_M,
  emptyInputState,
  INPUT_BUTTONS,
  type InputState,
  type RingSpec,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { system as clockSystem } from '../clock/system.ts';
import { type LookConsumed, stepWorld, TICK_S } from '../core/sim.ts';
import type { System } from '../core/types.ts';
import { createWorld, setMode, setRing, teleport } from '../core/world.ts';
import { system as flySystem } from '../fly/system.ts';
import { createFlatGround } from '../player/capsule.ts';
import { system as playerSystem, setPlayerGround } from '../player/system.ts';
import {
  CRASH_REPLAY_FLAG,
  CRASH_REPLAY_FORMAT_VERSION,
  CRASH_REPLAY_MAX_DECODE_CHARS,
  CRASH_REPLAY_MAX_ENCODED_BYTES,
  CRASH_REPLAY_TICKS,
  type CrashReplayTick,
  type CrashReplayTrace,
  captureCrashReplayAnchor,
  decodeCrashReplay,
  encodeCrashReplay,
  InputRingBuffer,
  MAX_REPLAY_BUFFER_CAPACITY,
  REPLAY_LOOK_QUANT,
  replayCrashTrace,
} from './index.ts';

function makeFullRingSpec(
  kind: 'squares' | 'orbital' | 'artificial' = 'squares',
  circumferenceM = 16 * CIRC_QUANTUM_M,
): RingSpec {
  const light =
    kind === 'squares'
      ? {
          kind: 'squares' as const,
          plates: {
            count: 20,
            plateRadiusM: circumferenceM / (4 * Math.PI),
            angularLength: 0.15,
            periodS: 86_400,
            phase: 0.25,
          },
        }
      : kind === 'orbital'
        ? {
            kind: 'orbital' as const,
            orbit: { tiltRad: 0.35, dayLengthS: 72_000, phase: 0.1 },
          }
        : {
            kind: 'artificial' as const,
            artificial: {
              kind: 'axis-line' as const,
              dayLengthS: 64_800,
              phase: 0.4,
              condition: 0.85,
            },
          };

  return {
    gen: '1-dev',
    name: `replay-ring-${kind}`,
    seed: 0xfedc_ba98_7654_3210n,
    ringClass: 'tuned',
    radiusM: circumferenceM / (2 * Math.PI),
    widthM: 1_000_000,
    circumferenceM,
    gravityG: 1.0,
    spinMps: 1_200_000,
    rotationS: 3_500,
    star: {
      starClass: 'yellow',
      luminositySun: 1.0,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.00465,
    },
    light,
    oceanFraction: 0.42,
    atmosphere: {
      density: 1.0,
      tintRGB: [0.45, 0.72, 1.0],
      haze: 0.25,
    },
    condition: 'pristine',
    rimWallHeightM: 1_600_000,
  };
}

function testSystems(): readonly System[] {
  return [clockSystem, flySystem, playerSystem];
}

function makeInput(over: Partial<InputState> = {}): InputState {
  return { ...emptyInputState(), ...over };
}

describe('sim-crash-replay (#181)', () => {
  it('exports the spec constants', () => {
    expect(CRASH_REPLAY_FLAG).toBe('crash-replay');
    expect(CRASH_REPLAY_FORMAT_VERSION).toBe(1);
    expect(CRASH_REPLAY_TICKS).toBe(1800);
    expect(CRASH_REPLAY_MAX_ENCODED_BYTES).toBe(3584);
  });

  it('retains quantized inputs without drift across sub-pixel look accumulation and guards non-finite inputs', () => {
    const spec = makeFullRingSpec('squares');
    const world = createWorld();
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 1.7 }, [0, 0]);
    const consumed: LookConsumed = { x: 0, y: 0 };
    const ring = new InputRingBuffer();
    ring.reset(captureCrashReplayAnchor(world, consumed));

    // 160 ticks of 0.03125 px = 5.0 px total; residual carry must preserve the exact sum.
    const inp = makeInput();
    for (let i = 0; i < 160; i++) {
      inp.lookAccumX += 0.03125;
      ring.record(world, inp, 0.03125, -0.0625, 0.125);
    }
    // Non-finite inputs must be sanitized to 0 without poisoning residual accumulators.
    ring.record(
      world,
      makeInput({ moveX: Number.NaN, moveY: Number.POSITIVE_INFINITY, buttons: INPUT_BUTTONS.run }),
      Number.NaN,
      Number.NEGATIVE_INFINITY,
      Number.NaN,
    );
    ring.record(world, makeInput(), 1.0, 0, 0);

    const snap = ring.snapshot();
    expect(snap.ticks.length).toBe(162);
    const totalLookX = snap.ticks.reduce((acc, t) => acc + t.dLookX, 0) / REPLAY_LOOK_QUANT;
    const totalLookY = snap.ticks.reduce((acc, t) => acc + t.dLookY, 0) / REPLAY_LOOK_QUANT;
    expect(totalLookX).toBeCloseTo(6.0, 5);
    expect(totalLookY).toBeCloseTo(-10.0, 5);
    expect(snap.ticks[160]?.moveX).toBe(0);
    expect(snap.ticks[160]?.moveY).toBe(0);
    expect(snap.ticks[160]?.dLookX).toBe(0);
    expect(snap.ticks[160]?.dLookY).toBe(0);
  });

  it('round-trips encodeCrashReplay / decodeCrashReplay losslessly across all light schemes and markers', () => {
    for (const kind of ['squares', 'orbital', 'artificial'] as const) {
      const spec = makeFullRingSpec(kind);
      const ticks: CrashReplayTick[] = [
        // Idle run of 150 ticks (RLE compressed)
        ...Array.from({ length: 150 }, () => ({
          buttons: 0,
          moveX: 0,
          moveY: 0,
          dLookX: 0,
          dLookY: 0,
          dWheel: 0,
          dJumpPresses: 0,
          dFlyTogglePresses: 0,
          dSurveyPresses: 0,
        })),
        // Active tick with all fields set
        {
          buttons: INPUT_BUTTONS.run | INPUT_BUTTONS.jump,
          moveX: -64,
          moveY: 127,
          dLookX: 320,
          dLookY: -192,
          dWheel: 1600,
          dJumpPresses: 2,
          dFlyTogglePresses: 1,
          dSurveyPresses: 3,
          dtS: 0.025,
          mode: 'fly',
          flySpeed: 2.5,
        },
        // Steady walking run of 40 ticks
        ...Array.from({ length: 40 }, () => ({
          buttons: INPUT_BUTTONS.run,
          moveX: 0,
          moveY: 127,
          dLookX: 0,
          dLookY: 0,
          dWheel: 0,
          dJumpPresses: 0,
          dFlyTogglePresses: 0,
          dSurveyPresses: 0,
        })),
      ];
      const trace: CrashReplayTrace = {
        anchor: {
          v: CRASH_REPLAY_FORMAT_VERSION,
          spec,
          spawn: { ts0: 1234, s: 17.5, u: -420.25, h: 12.75 },
          look: [0.42, -0.18],
          timeS: 43_200.5,
          mode: 'walk',
          flySpeed: 1.5,
          tick: 900,
          worldTick: 900,
          consumedX: 128.5,
          consumedY: -34.25,
          timeScale: 2,
          initialButtons: INPUT_BUTTONS.pointerLocked,
        },
        ticks,
      };

      const encoded = encodeCrashReplay(trace);
      expect(encoded.length).toBeLessThanOrEqual(CRASH_REPLAY_MAX_ENCODED_BYTES);
      expect(/^[A-Za-z0-9_-]+$/.test(encoded)).toBe(true);

      const decoded = decodeCrashReplay(encoded);
      expect(decoded.anchor.v).toBe(CRASH_REPLAY_FORMAT_VERSION);
      expect(decoded.anchor.spec).toEqual(spec);
      expect(decoded.anchor.spawn).toEqual(trace.anchor.spawn);
      expect(decoded.anchor.look).toEqual(trace.anchor.look);
      expect(decoded.anchor.timeS).toBe(trace.anchor.timeS);
      expect(decoded.anchor.mode).toBe(trace.anchor.mode);
      expect(decoded.anchor.flySpeed).toBe(trace.anchor.flySpeed);
      expect(decoded.anchor.tick).toBe(trace.anchor.tick);
      expect(decoded.anchor.worldTick).toBe(trace.anchor.worldTick);
      expect(decoded.anchor.consumedX).toBe(trace.anchor.consumedX);
      expect(decoded.anchor.consumedY).toBe(trace.anchor.consumedY);
      expect(decoded.anchor.timeScale).toBe(2);
      expect(decoded.anchor.initialButtons).toBe(INPUT_BUTTONS.pointerLocked);
      expect(decoded.ticks.length).toBe(ticks.length);
      for (let i = 0; i < ticks.length; i++) {
        const got = decoded.ticks[i];
        const want = ticks[i];
        expect(got).toBeDefined();
        expect(want).toBeDefined();
        if (!got || !want) continue;
        expect(got.buttons).toBe(want.buttons);
        expect(got.moveX).toBe(want.moveX);
        expect(got.moveY).toBe(want.moveY);
        expect(got.dLookX).toBe(want.dLookX);
        expect(got.dLookY).toBe(want.dLookY);
        expect(got.dWheel).toBe(want.dWheel);
        expect(got.dJumpPresses).toBe(want.dJumpPresses);
        expect(got.dFlyTogglePresses).toBe(want.dFlyTogglePresses);
        expect(got.dSurveyPresses).toBe(want.dSurveyPresses);
        if (want.dtS !== undefined) expect(got.dtS).toBeCloseTo(want.dtS, 6);
        else expect(got.dtS).toBeUndefined();
        expect(got.mode).toBe(want.mode);
        if (want.flySpeed !== undefined) expect(got.flySpeed).toBeCloseTo(want.flySpeed, 6);
        else expect(got.flySpeed).toBeUndefined();
      }
    }
  });

  it('caps worst-case random 1,800-tick input entropy strictly <= CRASH_REPLAY_MAX_ENCODED_BYTES (3584 B)', () => {
    const spec = makeFullRingSpec('orbital');
    let rng = 0x1234_5678;
    const nextU32 = () => {
      rng = (Math.imul(rng, 1664525) + 1013904223) >>> 0;
      return rng;
    };
    const ticks: CrashReplayTick[] = Array.from({ length: CRASH_REPLAY_TICKS }, () => ({
      buttons: nextU32() & 0x3f,
      moveX: ((nextU32() % 255) | 0) - 127,
      moveY: ((nextU32() % 255) | 0) - 127,
      dLookX: ((nextU32() % 4001) | 0) - 2000,
      dLookY: ((nextU32() % 4001) | 0) - 2000,
      dWheel: ((nextU32() % 2001) | 0) - 1000,
      dJumpPresses: nextU32() % 3,
      dFlyTogglePresses: nextU32() % 2,
      dSurveyPresses: nextU32() % 2,
    }));
    const trace: CrashReplayTrace = {
      anchor: {
        v: CRASH_REPLAY_FORMAT_VERSION,
        spec,
        spawn: { ts0: 10, s: 12, u: 5, h: 1.7 },
        look: [0, 0],
        timeS: 1000,
        mode: 'walk',
        flySpeed: 1,
        tick: 0,
        worldTick: 0,
        consumedX: 0,
        consumedY: 0,
      },
      ticks,
    };

    const encoded = encodeCrashReplay(trace);
    expect(encoded.length).toBeLessThanOrEqual(CRASH_REPLAY_MAX_ENCODED_BYTES);
    const decoded = decodeCrashReplay(encoded);
    expect(decoded.ticks.length).toBeGreaterThan(100);
    expect(decoded.ticks.length).toBeLessThan(CRASH_REPLAY_TICKS);
    // Must preserve the newest suffix right up to the crash tick.
    const offset = ticks.length - decoded.ticks.length;
    expect(decoded.anchor.tick).toBe(offset);
    expect(decoded.anchor.worldTick).toBe(offset);
    expect(decoded.ticks[decoded.ticks.length - 1]).toEqual(ticks[ticks.length - 1]);
  });

  it('rejects malformed, truncated, or unsupported replay payloads cleanly', () => {
    expect(() => decodeCrashReplay('')).toThrow();
    expect(() => decodeCrashReplay('not-a-valid-replay-payload')).toThrow();
    expect(() => decodeCrashReplay('!!!invalid-base64!!!')).toThrow();

    const spec = makeFullRingSpec('squares');
    const valid = encodeCrashReplay({
      anchor: {
        v: CRASH_REPLAY_FORMAT_VERSION,
        spec,
        spawn: { ts0: 0, s: 0, u: 0, h: 1.7 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        flySpeed: 1,
        tick: 0,
        worldTick: 0,
        consumedX: 0,
        consumedY: 0,
      },
      ticks: [],
    });
    expect(() => decodeCrashReplay(valid.slice(0, 12))).toThrow();
  });

  it('replays a full 30-second (1,800-tick) walk + jump + look + fly + ts0-seam trajectory deterministically', () => {
    const spec = makeFullRingSpec('squares');
    const ground = createFlatGround(spec.circumferenceM, 0);
    const world = createWorld();
    // Place player just before the ts0 = 0 ring seam so walking forward crosses s = circumferenceM -> 0.
    const tiles = Math.round(spec.circumferenceM / 64);
    setRing(world, spec, { ts0: tiles - 1, s: 58, u: 0, h: 1.7 }, [0, 0]);
    setPlayerGround(world, ground);
    const systems = testSystems();
    const consumed: LookConsumed = { x: 0, y: 0 };
    const ring = new InputRingBuffer();
    ring.reset(captureCrashReplayAnchor(world, consumed));

    const inp = makeInput();
    for (let t = 0; t < CRASH_REPLAY_TICKS; t++) {
      let dx = 0;
      let dy = 0;
      let dw = 0;
      inp.buttons = INPUT_BUTTONS.pointerLocked;
      inp.moveX = 0;
      inp.moveY = 0;

      if (t < 600) {
        // Walk & sprint straight across the ts0 seam, jumping periodically and gently panning look.
        inp.moveY = 1;
        inp.buttons |= INPUT_BUTTONS.run;
        if (t === 120 || t === 360) {
          inp.jumpPresses = (inp.jumpPresses + 1) >>> 0;
          inp.buttons |= INPUT_BUTTONS.jump;
        }
        if (t >= 200 && t < 240) {
          dx = 3.5;
          dy = -1.25;
        }
      } else if (t === 600) {
        // Toggle into fly mode via discrete press counter.
        inp.flyTogglePresses = (inp.flyTogglePresses + 1) >>> 0;
      } else if (t < 1200) {
        // Fly forward + up while adjusting fly speed via wheel and steering.
        inp.moveY = 1;
        inp.moveX = t % 240 < 120 ? 0.5 : -0.5;
        if (t === 650) dw = 200; // +2 notches faster
        if (t === 900) dw = -100; // -1 notch slower
        if (t >= 700 && t < 760) {
          dx = -2.25;
          dy = 0.75;
        }
      } else if (t === 1200) {
        // Toggle back to walk mode.
        inp.flyTogglePresses = (inp.flyTogglePresses + 1) >>> 0;
      } else {
        // Land and walk on flat ground.
        inp.moveY = 1;
        if (t === 1500) inp.surveyPresses = (inp.surveyPresses + 1) >>> 0;
      }

      inp.lookAccumX += dx;
      inp.lookAccumY += dy;
      inp.wheelAccum += dw;

      stepWorld(world, systems, inp, consumed, TICK_S);
      ring.record(world, inp, dx, dy, dw, TICK_S);
    }

    const trace = ring.snapshot();
    expect(trace.ticks.length).toBe(CRASH_REPLAY_TICKS);

    const encoded = encodeCrashReplay(trace);
    expect(encoded.length).toBeLessThanOrEqual(CRASH_REPLAY_MAX_ENCODED_BYTES);
    const decoded = decodeCrashReplay(encoded);
    expect(decoded.ticks.length).toBe(CRASH_REPLAY_TICKS);

    const replayed = replayCrashTrace(decoded, testSystems, {
      onWorldInit: (w) => setPlayerGround(w, ground),
    });

    expect(replayed.ticksReplayed).toBe(CRASH_REPLAY_TICKS);
    expect(replayed.world.view.mode).toBe(world.view.mode);
    expect(replayed.world.fly.speedLog10).toBeCloseTo(world.fly.speedLog10, 12);
    expect(replayed.world.clock.timeS).toBeCloseTo(world.clock.timeS, 9);
    expect(replayed.finalPos.ts0).toBe(world.view.pos.ts0);
    expect(replayed.finalPos.s).toBeCloseTo(world.view.pos.s, 4);
    expect(replayed.finalPos.u).toBeCloseTo(world.view.pos.u, 4);
    expect(replayed.finalPos.h).toBeCloseTo(world.view.pos.h, 4);
    expect(replayed.finalLook[0]).toBeCloseTo(world.view.yaw, 9);
    expect(replayed.finalLook[1]).toBeCloseTo(world.view.pitch, 9);
  });

  it('maintains exact epoch anchors across > 1,800-tick wrap-around and resets cleanly on teleport/setRing/setMode', () => {
    const spec = makeFullRingSpec('orbital');
    const world = createWorld(['fly']);
    setRing(world, spec, { ts0: 5, s: 10, u: 0, h: 120 }, [0.1, 0]);
    const systems = [clockSystem, flySystem];
    const consumed: LookConsumed = { x: 0, y: 0 };
    const ring = new InputRingBuffer();
    ring.reset(captureCrashReplayAnchor(world, consumed));

    // Run 2,250 ticks (> CRASH_REPLAY_TICKS = 1,800) so the circular buffer wraps.
    const inp = makeInput();
    for (let t = 0; t < 2250; t++) {
      inp.moveY = 1;
      inp.moveX = t % 180 < 90 ? 0.5 : -0.5;
      const dx = t % 30 === 0 ? 4.0 : 0;
      const dy = t % 45 === 0 ? -1.5 : 0;
      inp.lookAccumX += dx;
      inp.lookAccumY += dy;
      stepWorld(world, systems, inp, consumed, TICK_S);
      ring.record(world, inp, dx, dy, 0, TICK_S);
    }

    const wrapped = ring.snapshot();
    expect(wrapped.anchor.tick).toBeGreaterThanOrEqual(2250 - CRASH_REPLAY_TICKS);
    expect(wrapped.ticks.length).toBe(2250 - wrapped.anchor.tick);
    expect(wrapped.ticks.length).toBeGreaterThanOrEqual(1500);
    expect(wrapped.ticks.length).toBeLessThanOrEqual(CRASH_REPLAY_TICKS);

    const encoded = encodeCrashReplay(wrapped);
    expect(encoded.length).toBeLessThanOrEqual(CRASH_REPLAY_MAX_ENCODED_BYTES);
    const replayed = replayCrashTrace(decodeCrashReplay(encoded), () => [clockSystem, flySystem], {
      flags: ['fly'],
    });
    expect(replayed.finalPos.ts0).toBe(world.view.pos.ts0);
    expect(replayed.finalPos.s).toBeCloseTo(world.view.pos.s, 4);
    expect(replayed.finalPos.u).toBeCloseTo(world.view.pos.u, 4);
    expect(replayed.finalPos.h).toBeCloseTo(world.view.pos.h, 4);
    expect(replayed.finalLook[0]).toBeCloseTo(world.view.yaw, 9);
    expect(replayed.finalLook[1]).toBeCloseTo(world.view.pitch, 9);

    // Discontinuity reset (teleport + setMode + setRing) starts a fresh clean window.
    teleport(world, { ts0: 99, s: 3, u: -50, h: 400 }, [-0.5, 0.2]);
    setMode(world, 'walk');
    ring.reset(captureCrashReplayAnchor(world, consumed));
    expect(ring.length).toBe(0);
    expect(ring.snapshot().anchor.spawn.ts0).toBe(99);
    expect(ring.snapshot().anchor.mode).toBe('walk');
  });

  it('meets CPU overhead budget (< 0.02 ms/tick real budget; 10x CI wall-clock guard)', async () => {
    // Real budget: < 0.02 ms/tick (20 us/tick, <= 1% of the 2 ms sim.tick budget).
    // AGENTS.md Rule 9: CI wall-clock tests fail only at 10x budget (0.20 ms/tick) and print measured value.
    const spec = makeFullRingSpec('squares');
    const world = createWorld();
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 1.7 }, [0, 0]);
    const consumed: LookConsumed = { x: 0, y: 0 };
    const ring = new InputRingBuffer();
    ring.reset(captureCrashReplayAnchor(world, consumed));
    const inp = makeInput({ moveX: 0.5, moveY: 1, buttons: INPUT_BUTTONS.run });

    // Warmup
    for (let i = 0; i < 2000; i++) {
      ring.record(world, inp, 1.25, -0.5, 0);
    }

    const N = 6_000;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          world.tick++;
          ring.record(world, inp, 1.25, -0.5, 0);
        }
      },
      { rounds: 3, warmups: 0 },
    );
    const msPerTick = m.normalisedMs / N;
    const usPerTick = msPerTick * 1000;
    console.log(
      `[sim-crash-replay] InputRingBuffer.record: ${usPerTick.toFixed(3)} us/tick (${m.normalisedMs.toFixed(2)} ms / ${N} ticks after runner factor ${m.runnerFactor.toFixed(2)}; real budget < 20 us/tick)`,
    );
    expect(msPerTick).toBeLessThan(0.2); // 10x real budget (0.02 ms/tick)
  });

  it('guards residual overflow, Float32 dtS/flySpeed overflow, crafted NaN codec payloads, and NaN replay traces (#1016)', () => {
    const spec = makeFullRingSpec('squares');
    const world = createWorld(['fly']);
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    const consumed: LookConsumed = { x: 0, y: 0 };
    const ring = new InputRingBuffer();
    ring.reset(captureCrashReplayAnchor(world, consumed));

    // Extreme finite look/wheel spikes and Float32-overflowing dtS/flySpeed must not poison residual or emit Infinity.
    ring.record(world, makeInput(), 1e308, -1e308, 1e308, { dtS: 1e308, flySpeed: 1e308 });
    ring.record(world, makeInput(), 1.0, -2.0, 0.5);
    const snap = ring.snapshot();
    expect(snap.ticks).toHaveLength(2);
    expect(snap.ticks[0]?.dLookX).toBe(32767);
    expect(snap.ticks[0]?.dLookY).toBe(-32768);
    expect(snap.ticks[0]?.dWheel).toBe(32767);
    expect(snap.ticks[0]?.dtS).toBeUndefined();
    expect(snap.ticks[0]?.flySpeed).toBeUndefined();
    // Subsequent normal tick must NOT be poisoned by residual debt from the 1e308 spike.
    expect(snap.ticks[1]?.dLookX).toBe(16);
    expect(snap.ticks[1]?.dLookY).toBe(-32);
    expect(snap.ticks[1]?.dWheel).toBe(8);

    // Crafted NaN/non-positive values in encoded anchor/spec must be rejected by decodeCrashReplay.
    const nanSpec = { ...spec, circumferenceM: Number.NaN };
    const nanEncoded = encodeCrashReplay({
      anchor: {
        v: CRASH_REPLAY_FORMAT_VERSION,
        spec: nanSpec,
        spawn: { ts0: 0, s: 0, u: 0, h: 1 },
        look: [0, 0],
        timeS: 0,
        mode: 'walk',
        flySpeed: 1,
        tick: 0,
        worldTick: 0,
        consumedX: 0,
        consumedY: 0,
      },
      ticks: [],
    });
    expect(() => decodeCrashReplay(nanEncoded)).toThrow(/non-finite|non-positive/);

    // Out-of-range moveX/moveY in direct encodeCrashReplay round-trips cleanly clamped to Int8 without desync.
    const clampedEncoded = encodeCrashReplay({
      anchor: snap.anchor,
      ticks: [
        {
          buttons: 0,
          moveX: 200,
          moveY: -200,
          dLookX: 0,
          dLookY: 0,
          dWheel: 0,
          dJumpPresses: 0,
          dFlyTogglePresses: 0,
          dSurveyPresses: 0,
        },
        {
          buttons: 0,
          moveX: 200,
          moveY: -200,
          dLookX: 0,
          dLookY: 0,
          dWheel: 0,
          dJumpPresses: 0,
          dFlyTogglePresses: 0,
          dSurveyPresses: 0,
        },
      ],
    });
    const clampedDecoded = decodeCrashReplay(clampedEncoded);
    expect(clampedDecoded.ticks[0]?.moveX).toBe(127);
    expect(clampedDecoded.ticks[0]?.moveY).toBe(-128);
    expect(clampedDecoded.ticks[1]?.moveX).toBe(127);
    expect(clampedDecoded.ticks[1]?.moveY).toBe(-128);

    // Direct replayCrashTrace with NaN tick deltas & NaN worldTick must not poison world state.
    const res = replayCrashTrace(
      {
        anchor: { ...snap.anchor, worldTick: Number.NaN },
        ticks: [
          {
            buttons: 0,
            moveX: Number.NaN,
            moveY: Number.NaN,
            dLookX: Number.NaN,
            dLookY: Number.NaN,
            dWheel: Number.NaN,
            dJumpPresses: 0,
            dFlyTogglePresses: 0,
            dSurveyPresses: 0,
          },
          {
            buttons: 0,
            moveX: 0,
            moveY: 0,
            dLookX: 160,
            dLookY: 0,
            dWheel: 0,
            dJumpPresses: 0,
            dFlyTogglePresses: 0,
            dSurveyPresses: 0,
          },
        ],
      },
      () => [clockSystem, flySystem],
      { flags: ['fly'] },
    );
    expect(res.world.tick).toBe(2);
    expect(Number.isFinite(res.finalLook[0])).toBe(true);
    expect(Math.abs(res.finalLook[0])).toBeGreaterThan(0);
  });

  it('retains full small-capacity epoch windows on wrap and clamps negative/overflow press, move, and anchor values (#1667)', () => {
    const spec = makeFullRingSpec('squares');
    const world = createWorld(['fly']);
    setRing(world, spec, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0]);
    const consumed: LookConsumed = { x: 0, y: 0 };

    // 1. Small capacity = 11 (epochInterval = 1) wrapping past capacity must retain all 11 ticks.
    const smallBuf = new InputRingBuffer(11);
    smallBuf.reset(captureCrashReplayAnchor(world, consumed));
    const inp = makeInput();
    for (let i = 0; i < 15; i++) {
      stepWorld(world, testSystems(), inp, consumed, TICK_S);
      smallBuf.record(world, inp, 0, 0, 0);
    }
    const wrappedSnap = smallBuf.snapshot();
    expect(wrappedSnap.ticks).toHaveLength(11);
    expect(wrappedSnap.anchor.tick).toBe(4);

    // 2. Codec clamps negative/overflowing press deltas and saturates extreme i32 look deltas cleanly.
    const edgeEncoded = encodeCrashReplay({
      anchor: wrappedSnap.anchor,
      ticks: [
        {
          buttons: 0,
          moveX: 0,
          moveY: 0,
          dLookX: 1e12,
          dLookY: -1e12,
          dWheel: Number.NaN,
          dJumpPresses: -1,
          dFlyTogglePresses: 300,
          dSurveyPresses: 256,
        },
      ],
    });
    const edgeDecoded = decodeCrashReplay(edgeEncoded);
    expect(edgeDecoded.ticks[0]?.dJumpPresses).toBe(0);
    expect(edgeDecoded.ticks[0]?.dFlyTogglePresses).toBe(255);
    expect(edgeDecoded.ticks[0]?.dSurveyPresses).toBe(255);
    expect(edgeDecoded.ticks[0]?.dLookX).toBe(2147483647);
    expect(edgeDecoded.ticks[0]?.dLookY).toBe(-2147483648);
    expect(edgeDecoded.ticks[0]?.dWheel).toBe(0);

    // 3. Direct replayCrashTrace clamps negative press deltas to 0 (no 0xffffffff wrap),
    // clamps moveX/moveY to [-1, 1], and sanitizes non-finite anchor spawn/look.
    const replayRes = replayCrashTrace(
      {
        anchor: {
          ...wrappedSnap.anchor,
          spawn: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: 0, h: 10 },
          look: [Number.NaN, Number.NEGATIVE_INFINITY],
          mode: 'walk',
        },
        ticks: [
          {
            buttons: Number.NaN,
            moveX: 500,
            moveY: -500,
            dLookX: 0,
            dLookY: 0,
            dWheel: 0,
            dJumpPresses: -1,
            dFlyTogglePresses: -1,
            dSurveyPresses: -5,
          },
        ],
      },
      () => [clockSystem, flySystem],
      { flags: ['fly'] },
    );
    expect(replayRes.world.input.cur.jumpPresses).toBe(0);
    expect(replayRes.world.input.cur.flyTogglePresses).toBe(0);
    expect(replayRes.world.input.cur.surveyPresses).toBe(0);
    expect(replayRes.world.input.cur.moveX).toBe(1);
    expect(replayRes.world.input.cur.moveY).toBe(-1);
    expect(replayRes.world.view.mode).toBe('walk');
    expect(Number.isFinite(replayRes.finalPos.s)).toBe(true);
    expect(Number.isFinite(replayRes.finalLook[0])).toBe(true);
    expect(Number.isFinite(replayRes.finalLook[1])).toBe(true);
  });

  it('guards nullish dtOrMarkers/options/ticks and sanitizes non-finite anchor fields in codec', () => {
    const spec = makeFullRingSpec();
    const world = createWorld(['fly']);
    setRing(world, spec, { ts0: 0, s: 10, u: 0, h: 5 }, [0, 0]);
    const consumed: LookConsumed = { x: 0, y: 0 };
    const anchor = captureCrashReplayAnchor(world, consumed, 0);

    // 1. InputRingBuffer.record tolerates dtOrMarkers = null and nullish world/input safely.
    const buf = new InputRingBuffer(16);
    buf.reset(anchor);
    const input = emptyInputState();
    expect(() => buf.record(world, input, 0, 0, 0, null as unknown as number)).not.toThrow();
    expect(() => buf.record(null as unknown as typeof world, input, 0, 0, 0)).not.toThrow();
    expect(buf.length).toBe(1);
    expect(() => buf.reset(null as unknown as typeof anchor)).toThrow(TypeError);
    expect(() => captureCrashReplayAnchor(world, null as unknown as LookConsumed, 0)).not.toThrow();

    // 2. encodeCrashReplay sanitizes non-finite anchor fields & nullish tick holes so decode succeeds.
    const encoded = encodeCrashReplay({
      anchor: {
        ...anchor,
        spawn: { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: 0, h: 5 },
        look: [Number.NaN, Number.NEGATIVE_INFINITY],
        timeS: Number.NaN,
        timeScale: Number.NaN,
        flySpeed: Number.NaN,
        consumedX: Number.NaN,
        consumedY: Number.NaN,
      },
      ticks: [
        null as unknown as CrashReplayTick,
        {
          buttons: 1,
          moveX: 0,
          moveY: 0,
          dLookX: 0,
          dLookY: 0,
          dWheel: 0,
          dJumpPresses: 0,
          dFlyTogglePresses: 0,
          dSurveyPresses: 0,
        },
      ],
    });
    const decoded = decodeCrashReplay(encoded);
    expect(decoded.anchor.spawn.ts0).toBe(0);
    expect(decoded.anchor.timeScale).toBe(1);
    expect(decoded.ticks).toHaveLength(2);
    expect(() => encodeCrashReplay(null as unknown as CrashReplayTrace)).toThrow(TypeError);

    // 2b. NaN optional RingSpec lighting/atmosphere sub-fields sanitize safely on encode+decode.
    const nanSpec = {
      ...anchor.spec,
      gravityG: Number.NaN,
      star: { ...anchor.spec.star, luminositySun: Number.NaN },
      atmosphere: { ...anchor.spec.atmosphere, density: Number.NaN },
    };
    const nanEncoded = encodeCrashReplay({
      anchor: { ...anchor, spec: nanSpec },
      ticks: [],
    });
    const nanDecoded = decodeCrashReplay(nanEncoded);
    expect(Number.isFinite(nanDecoded.anchor.spec.gravityG)).toBe(true);
    expect(Number.isFinite(nanDecoded.anchor.spec.star.luminositySun)).toBe(true);
    expect(Number.isFinite(nanDecoded.anchor.spec.atmosphere.density)).toBe(true);

    // 3. replayCrashTrace handles null options & nullish tick entries cleanly.
    const res = replayCrashTrace(
      {
        anchor,
        ticks: [null as unknown as CrashReplayTick, decoded.ticks[1] as CrashReplayTick],
      },
      () => [clockSystem, flySystem],
      null as unknown as Parameters<typeof replayCrashTrace>[2],
    );
    expect(res.ticksReplayed).toBe(1);
    expect(() => replayCrashTrace(null as unknown as CrashReplayTrace, () => [])).toThrow(
      TypeError,
    );
  });

  it('enforces decode/buffer/replay DoS caps, positive ring dimensions, partial-world anchor capture & array rejection', () => {
    const spec = makeFullRingSpec();
    const world = createWorld(['fly']);
    setRing(world, spec, { ts0: 0, s: 10, u: 0, h: 5 }, [0, 0]);
    const consumed: LookConsumed = { x: 0, y: 0 };
    const anchor = captureCrashReplayAnchor(world, consumed, 0);

    // 1. Pre-allocation DoS cap on decodeCrashReplay rejects oversized strings cleanly before Uint8Array alloc.
    expect(() => decodeCrashReplay('A'.repeat(CRASH_REPLAY_MAX_DECODE_CHARS + 4))).toThrow(
      RangeError,
    );

    // 2. OOM cap on InputRingBuffer capacity rejects > MAX_REPLAY_BUFFER_CAPACITY.
    expect(() => new InputRingBuffer(MAX_REPLAY_BUFFER_CAPACITY + 1)).toThrow(RangeError);

    // 3. encodeCrashReplay & replayCrashTrace reject arrays, and replayCrashTrace rejects non-positive ring dimensions.
    expect(() => encodeCrashReplay([] as unknown as CrashReplayTrace)).toThrow(TypeError);
    expect(() =>
      encodeCrashReplay({
        anchor: [] as unknown as typeof anchor,
        ticks: [],
      }),
    ).toThrow(TypeError);
    expect(() =>
      replayCrashTrace(
        {
          anchor: { ...anchor, spec: { ...spec, widthM: -10 } },
          ticks: [],
        },
        () => [],
      ),
    ).toThrow(RangeError);

    // 4. replayCrashTrace rejects oversized tick arrays and tolerates non-array systems / huge dtS cleanly.
    const fakeHugeTicks = new Array<CrashReplayTick>(MAX_REPLAY_BUFFER_CAPACITY + 1);
    expect(() => replayCrashTrace({ anchor, ticks: fakeHugeTicks }, () => [])).toThrow(RangeError);

    const safeReplay = replayCrashTrace(
      {
        anchor,
        ticks: [
          {
            buttons: 0,
            moveX: 0,
            moveY: 60,
            dLookX: 0,
            dLookY: 0,
            dWheel: 0,
            dJumpPresses: 0,
            dFlyTogglePresses: 0,
            dSurveyPresses: 0,
            dtS: 1e300,
          },
        ],
      },
      () => null as unknown as System[],
      { onWorldInit: 'not-a-fn' as unknown as (w: typeof world) => void },
    );
    expect(safeReplay.ticksReplayed).toBe(1);
    expect(Number.isFinite(safeReplay.finalPos.s)).toBe(true);

    // 5. Partial world without view/clock/fly/input sub-objects does not crash captureCrashReplayAnchor or record().
    const partialWorld = { ring: spec } as unknown as typeof world;
    const partialAnchor = captureCrashReplayAnchor(partialWorld, consumed, 0);
    expect(partialAnchor.spawn).toEqual({ ts0: 0, s: 0, u: 0, h: 0 });
    expect(partialAnchor.timeScale).toBe(1);
    const partialBuf = new InputRingBuffer(8);
    partialBuf.reset(partialAnchor);
    expect(() => partialBuf.record(partialWorld, emptyInputState(), 0, 0, 0)).not.toThrow();
    expect(() => partialBuf.reset([] as unknown as typeof anchor)).toThrow(TypeError);
  });
});
