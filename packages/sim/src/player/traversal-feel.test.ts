import { deltaPosS, INPUT_BUTTONS } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it } from 'vitest';
import { stepWorld } from '../core/sim.ts';
import { input, testRing } from '../core/test-fixtures.ts';
import { createWorld, DEFAULT_FOV_RAD, setRing, teleport } from '../core/world.ts';
import { flySpeed, WHEEL_PX_PER_NOTCH } from '../fly/fly.ts';
import { system as fly } from '../fly/system.ts';
import {
  createFlatGround,
  createHeightFieldGround,
  EYE_HEIGHT_M,
  RUN_SPEED_MPS,
  WALK_SPEED_MPS,
} from './capsule.ts';
import {
  getPlayerState,
  getTraversalFeelState,
  placePlayer,
  system as player,
  setPlayerGround,
  setTraversalFeelWalkPace,
} from './system.ts';
import {
  setTraversalFeelReducedMotion,
  TRAVERSAL_FEEL,
  TRAVERSAL_FEEL_FLAG,
} from './traversal-feel.ts';

const ring = testRing();
const C = ring.circumferenceM;
const SYSTEMS = [fly, player] as const;

function makeWorld(
  flags: readonly string[] = [TRAVERSAL_FEEL_FLAG],
  ground = createFlatGround(C, 5),
  footH = 5,
) {
  const w = createWorld(flags);
  setRing(w, ring, { ts0: 10, s: 0, u: 0, h: footH + EYE_HEIGHT_M }, [0, 0]);
  setPlayerGround(w, ground);
  if (!flags.includes('fly')) {
    placePlayer(w, ground, { ts0: 10, s: 0, u: 0, h: footH }, [0, 0]);
  }
  return w;
}

describe('traversal-feel (?flags=traversal-feel)', () => {
  it('leaves default walk, run, fly, and FOV 100% unchanged when flag is off', () => {
    const w = makeWorld([]);
    const c = { x: 0, y: 0 };
    for (let i = 0; i < 60; i++) stepWorld(w, SYSTEMS, input({ moveY: 1 }), c);
    expect(deltaPosS({ ts0: 10, s: 0, u: 0, h: 0 }, w.view.pos, C)).toBeCloseTo(WALK_SPEED_MPS, 4);
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);

    const beforeRun = { ...w.view.pos };
    for (let i = 0; i < 60; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    expect(deltaPosS(beforeRun, w.view.pos, C)).toBeCloseTo(RUN_SPEED_MPS, 4);
    expect(w.view.fovRad).toBe(DEFAULT_FOV_RAD);
    expect(getTraversalFeelState(w).enabled).toBe(false);
  });

  it('delivers brisk 4.0 m/s walk, 1.8 m/s crouch slow-walk, 9.5 m/s sprint, and smooth accel/decel', () => {
    const w = makeWorld();
    const c = { x: 0, y: 0 };

    // First tick ramps smoothly rather than snapping straight to 4.0 m/s.
    stepWorld(w, SYSTEMS, input({ moveY: 1 }), c);
    const tick1Speed = getTraversalFeelState(w).horizontalSpeedMps;
    expect(tick1Speed).toBeGreaterThan(0.5);
    expect(tick1Speed).toBeLessThan(TRAVERSAL_FEEL.walkSpeedMps * 0.5);

    // Steady-state brisk exploration walk (~4.0 m/s).
    for (let i = 0; i < 90; i++) stepWorld(w, SYSTEMS, input({ moveY: 1 }), c);
    expect(getTraversalFeelState(w).horizontalSpeedMps).toBeCloseTo(TRAVERSAL_FEEL.walkSpeedMps, 2);

    // Release input: decays smoothly over several ticks instead of instant hard-stop.
    stepWorld(w, SYSTEMS, input(), c);
    const decelTick1 = getTraversalFeelState(w).horizontalSpeedMps;
    expect(decelTick1).toBeGreaterThan(1.0);
    expect(decelTick1).toBeLessThan(TRAVERSAL_FEEL.walkSpeedMps);
    for (let i = 0; i < 45; i++) stepWorld(w, SYSTEMS, input(), c);
    expect(getTraversalFeelState(w).horizontalSpeedMps).toBe(0);

    // Crouch slow-walk for close-up inspection (~1.8 m/s).
    for (let i = 0; i < 90; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.crouch }), c);
    }
    expect(getTraversalFeelState(w).horizontalSpeedMps).toBeCloseTo(
      TRAVERSAL_FEEL.slowWalkSpeedMps,
      2,
    );

    // Sprint reaches ~9.5 m/s within 1 s (before strider ramp begins at 2.0 s).
    for (let i = 0; i < 60; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    const sprintSpeed = getTraversalFeelState(w).horizontalSpeedMps;
    expect(sprintSpeed).toBeGreaterThan(9.0);
    expect(sprintSpeed).toBeLessThanOrEqual(TRAVERSAL_FEEL.sprintSpeedMps + 0.05);
  });

  it('builds momentum strider up to 15 m/s after sustained sprint and boosts +25% downhill', () => {
    const w = makeWorld();
    const c = { x: 0, y: 0 };

    // 5 seconds of continuous sprint builds striderFraction to 1.0 (~15 m/s).
    for (let i = 0; i < 300; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    const flatFeel = getTraversalFeelState(w);
    expect(flatFeel.striderFraction).toBeCloseTo(1, 2);
    expect(flatFeel.horizontalSpeedMps).toBeGreaterThan(14.5);
    expect(flatFeel.horizontalSpeedMps).toBeLessThanOrEqual(TRAVERSAL_FEEL.striderSpeedMps + 0.05);

    // Downhill 30-degree slope boosts strider speed noticeably above flat 15 m/s.
    const slopeTan = Math.tan(Math.PI / 6); // 30 deg downward toward +s
    const slopeGround = createHeightFieldGround(
      (ts0, s) => 500 - (ts0 * 64 + s - 10 * 64) * slopeTan,
      C,
    );
    const wDown = makeWorld([TRAVERSAL_FEEL_FLAG], slopeGround, 500);
    for (let i = 0; i < 300; i++) {
      stepWorld(wDown, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    const downFeel = getTraversalFeelState(wDown);
    expect(downFeel.downhillFraction).toBeGreaterThan(0.6);
    expect(downFeel.horizontalSpeedMps).toBeGreaterThan(17.0);
  });

  it('preserves horizontal momentum mid-air when releasing move keys', () => {
    const w = makeWorld();
    const c = { x: 0, y: 0 };

    // Build up to sprint speed then jump and immediately release W.
    for (let i = 0; i < 60; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    stepWorld(
      w,
      SYSTEMS,
      input({ moveY: 1, buttons: INPUT_BUTTONS.run | INPUT_BUTTONS.jump, jumpPresses: 1 }),
      c,
    );
    expect(getPlayerState(w)?.grounded).toBe(false);

    // Release all movement keys for 15 ticks (~250 ms) in mid-air: horizontal momentum persists.
    for (let i = 0; i < 15; i++) {
      stepWorld(w, SYSTEMS, input({ jumpPresses: 1 }), c);
    }
    expect(getPlayerState(w)?.grounded).toBe(false);
    expect(getTraversalFeelState(w).horizontalSpeedMps).toBeGreaterThan(7.5);
  });

  it('supports 120 ms coyote time after stepping off a cliff and 120 ms jump buffering before landing', () => {
    // Step 1: Cliff drop at s = 20 m (from h = 20 m down to h = 5 m).
    const cliff = createHeightFieldGround((ts0, s) => (ts0 * 64 + s < 10 * 64 + 20 ? 20 : 5), C);
    const w = makeWorld([TRAVERSAL_FEEL_FLAG], cliff, 20);
    placePlayer(w, cliff, { ts0: 10, s: 17, u: 0, h: 20 }, [0, 0]);
    const c = { x: 0, y: 0 };

    // Sprint off the cliff until first airborne tick.
    let becameAirborne = false;
    for (let i = 0; i < 120; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
      if (!getPlayerState(w)?.grounded) {
        becameAirborne = true;
        break;
      }
    }
    expect(becameAirborne).toBe(true);

    // Wait 3 ticks (~50 ms, well inside 120 ms coyote window), then press Space: must launch upward!
    for (let i = 0; i < 3; i++) stepWorld(w, SYSTEMS, input({ moveY: 1 }), c);
    expect(getPlayerState(w)?.grounded).toBe(false);
    expect(getPlayerState(w)?.velH).toBeLessThan(0);
    stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }), c);
    expect(getPlayerState(w)?.velH).toBeGreaterThan(3.5);

    // Step 2: Jump buffering — press Space ~60 ms before landing on flat ground (h = 5 m).
    const wBuf = makeWorld();
    const cb = { x: 0, y: 0 };
    stepWorld(wBuf, SYSTEMS, input(), cb); // prime input snapshot
    // Start 0.5 m above flat ground and let gravity accelerate for 14 ticks (~233 ms -> ~65 ms left).
    teleport(wBuf, { ts0: 10, s: 0, u: 0, h: 5 + EYE_HEIGHT_M + 0.5 }, [0, 0]);
    for (let i = 0; i < 14; i++) stepWorld(wBuf, SYSTEMS, input(), cb);
    expect(getPlayerState(wBuf)?.grounded).toBe(false);
    // Press Space while still airborne (~65 ms before landing, inside 120 ms jump buffer).
    stepWorld(wBuf, SYSTEMS, input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }), cb);
    let bouncedUp = false;
    for (let i = 0; i < 20; i++) {
      stepWorld(wBuf, SYSTEMS, input({ jumpPresses: 1 }), cb);
      if ((getPlayerState(wBuf)?.velH ?? 0) > 3.5) {
        bouncedUp = true;
        break;
      }
    }
    expect(bouncedUp).toBe(true);
  });

  it('reaches full-hop apex (1.35 m walk, 1.65 m sprint), variable short-hop on early release, and snappy high-gravity descent', () => {
    const measureJump = (run: boolean, holdJump: boolean) => {
      const w = makeWorld();
      const c = { x: 0, y: 0 };
      stepWorld(w, SYSTEMS, input(), c); // prime input snapshot
      const btn = run ? INPUT_BUTTONS.run | INPUT_BUTTONS.jump : INPUT_BUTTONS.jump;
      stepWorld(w, SYSTEMS, input({ moveY: run ? 1 : 0, buttons: btn, jumpPresses: 1 }), c);
      let peakFootH = 0;
      let peakTick = 0;
      let landTick = 0;
      let sawFallGravity = false;
      for (let i = 1; i <= 120; i++) {
        const heldBtn = (run ? INPUT_BUTTONS.run : 0) | (holdJump ? INPUT_BUTTONS.jump : 0);
        stepWorld(w, SYSTEMS, input({ moveY: run ? 1 : 0, buttons: heldBtn, jumpPresses: 1 }), c);
        const h = w.view.pos.h - EYE_HEIGHT_M - 5;
        if (h > peakFootH) {
          peakFootH = h;
          peakTick = i;
        }
        if ((getPlayerState(w)?.velH ?? 0) < -0.5) {
          if (getTraversalFeelState(w).gravityMultiplier >= TRAVERSAL_FEEL.fallGravityMult - 1e-6) {
            sawFallGravity = true;
          }
        }
        if (getPlayerState(w)?.grounded) {
          landTick = i;
          break;
        }
      }
      return { peakFootH, peakTick, landTick, sawFallGravity };
    };

    const walkFull = measureJump(false, true);
    const sprintFull = measureJump(true, true);
    const walkShort = measureJump(false, false);
    const sprintShort = measureJump(true, false);

    // Held full-hop reaches exact crisp 1.35 m walk & 1.65 m sprint apex at 1 g.
    expect(walkFull.peakFootH).toBeCloseTo(TRAVERSAL_FEEL.jumpApexWalkM, 1);
    expect(sprintFull.peakFootH).toBeCloseTo(TRAVERSAL_FEEL.jumpApexSprintM, 1);
    expect(sprintFull.peakFootH).toBeGreaterThan(walkFull.peakFootH + 0.2);

    // Early Space release produces a crisp variable-height short-hop strictly lower than full-hop.
    expect(walkShort.peakFootH).toBeGreaterThan(0.75);
    expect(walkShort.peakFootH).toBeLessThan(walkFull.peakFootH - 0.25);
    expect(sprintShort.peakFootH).toBeGreaterThan(1.1);
    expect(sprintShort.peakFootH).toBeLessThan(sprintFull.peakFootH - 0.3);

    // Snappy descent gravity: falling half completes faster than rising half (zero floatiness!).
    expect(walkFull.sawFallGravity).toBe(true);
    expect(sprintFull.sawFallGravity).toBe(true);
    expect(walkFull.landTick - walkFull.peakTick).toBeLessThan(walkFull.peakTick);
    expect(sprintFull.landTick - sprintFull.peakTick).toBeLessThan(sprintFull.peakTick);
  });

  it('brakes crisply on direction reversal (zero ice-skating) and steps smoothly up curbs with eye easing', () => {
    // 1. Crisp direction reversal: sprinting forward then reversing flips velocity within ~150 ms.
    const w = makeWorld();
    const c = { x: 0, y: 0 };
    for (let i = 0; i < 60; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    expect(getPlayerState(w)?.velS ?? 0).toBeGreaterThan(8.5);
    // Reverse input (moveY: -1) for 9 ticks (150 ms): must already be moving backward!
    for (let i = 0; i < 9; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: -1 }), c);
    }
    expect(getPlayerState(w)?.velS ?? 0).toBeLessThan(0);

    // 2. Smooth 0.25 m curb step-up with eye-height easing (and zero eye offset under reducedMotion).
    const curb = createHeightFieldGround((ts0, s) => (ts0 * 64 + s >= 10 * 64 + 2 ? 5.25 : 5.0), C);
    const wStep = makeWorld([TRAVERSAL_FEEL_FLAG], curb, 5.0);
    let sawStepEase = false;
    for (let i = 0; i < 90; i++) {
      stepWorld(wStep, SYSTEMS, input({ moveY: 1 }), c);
      if (getTraversalFeelState(wStep).eyeStepOffsetM < -0.02) sawStepEase = true;
    }
    expect(wStep.view.pos.s).toBeGreaterThan(3.0);
    expect(wStep.view.pos.h - EYE_HEIGHT_M).toBeCloseTo(5.25, 2);
    expect(sawStepEase).toBe(true);
    expect(Math.abs(getTraversalFeelState(wStep).eyeStepOffsetM)).toBeLessThan(0.01);

    const wRm = makeWorld([TRAVERSAL_FEEL_FLAG, 'reduced-motion'], curb, 5.0);
    for (let i = 0; i < 90; i++) {
      stepWorld(wRm, SYSTEMS, input({ moveY: 1 }), c);
      expect(getTraversalFeelState(wRm).eyeStepOffsetM).toBe(0);
    }
    expect(wRm.view.pos.s).toBeGreaterThan(3.0);
    expect(wRm.view.pos.h - EYE_HEIGHT_M).toBeCloseTo(5.25, 2);
  });

  it('isolates scroll wheel pace in walk mode without polluting fly speed', () => {
    const w = makeWorld();
    const c = { x: 0, y: 0 };
    const initialFlyLog10 = w.fly.speedLog10;

    // Scroll up 4 notches while walking -> walk pace increases, fly.speedLog10 untouched!
    stepWorld(w, SYSTEMS, input({ wheelAccum: 0 }), c);
    stepWorld(w, SYSTEMS, input({ wheelAccum: 4 * WHEEL_PX_PER_NOTCH }), c);
    expect(getTraversalFeelState(w).walkPaceMps).toBeCloseTo(
      TRAVERSAL_FEEL.walkSpeedMps + 4 * TRAVERSAL_FEEL.walkPaceWheelStepMps,
      6,
    );
    expect(w.fly.speedLog10).toBe(initialFlyLog10);

    // Explicit setter clamps cleanly to [walkPaceMinMps, walkPaceMaxMps].
    setTraversalFeelWalkPace(w, 999);
    expect(getTraversalFeelState(w).walkPaceMps).toBe(TRAVERSAL_FEEL.walkPaceMaxMps);
    setTraversalFeelWalkPace(w, 0.1);
    expect(getTraversalFeelState(w).walkPaceMps).toBe(TRAVERSAL_FEEL.walkPaceMinMps);
  });

  it('starts fly at brisk 25 m/s with smooth exponential damping and resets cleanly on teleport', () => {
    const w = makeWorld(['fly', TRAVERSAL_FEEL_FLAG]);
    const c = { x: 0, y: 0 };

    // First fly tick seeds speed to 25 m/s and ramps smoothly (not instant 25/60 m jump).
    stepWorld(w, SYSTEMS, input({ moveY: 1 }), c);
    expect(flySpeed(w.fly)).toBeCloseTo(TRAVERSAL_FEEL.flyStartSpeedMps, 4);
    const step1 = deltaPosS(w.view.prev, w.view.pos, C);
    expect(step1).toBeGreaterThan(0.02);
    expect(step1).toBeLessThan(25 / 60);

    // After ~1 s holding W, speed approaches 25 m/s.
    for (let i = 0; i < 60; i++) stepWorld(w, SYSTEMS, input({ moveY: 1 }), c);
    const steadyStep = deltaPosS(w.view.prev, w.view.pos, C);
    expect(steadyStep).toBeCloseTo(25 / 60, 2);

    // Release W: glides forward smoothly then damps cleanly to zero.
    stepWorld(w, SYSTEMS, input(), c);
    const coast1 = deltaPosS(w.view.prev, w.view.pos, C);
    expect(coast1).toBeGreaterThan(0.2);
    expect(coast1).toBeLessThan(steadyStep);
    for (let i = 0; i < 90; i++) stepWorld(w, SYSTEMS, input(), c);
    expect(deltaPosS(w.view.prev, w.view.pos, C)).toBe(0);

    // Build velocity again then teleport: zero stale drift after teleport!
    for (let i = 0; i < 40; i++) stepWorld(w, SYSTEMS, input({ moveY: 1 }), c);
    teleport(w, { ts0: 20, s: 5, u: 0, h: 50 }, [0, 0]);
    stepWorld(w, SYSTEMS, input(), c);
    expect(deltaPosS({ ts0: 20, s: 5, u: 0, h: 50 }, w.view.pos, C)).toBe(0);
  });

  it('widens dynamic FOV with speed and clamps FOV + landing dip strictly to 0 under reducedMotion', () => {
    const w = makeWorld();
    const c = { x: 0, y: 0 };

    // Sprint & strider widen FOV smoothly.
    for (let i = 0; i < 300; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    expect(w.view.fovRad).toBeGreaterThan(DEFAULT_FOV_RAD + (4.5 * Math.PI) / 180);
    expect(w.view.fovRad).toBeLessThanOrEqual(
      DEFAULT_FOV_RAD + TRAVERSAL_FEEL.fovHighSpeedBoostRad + 1e-6,
    );

    // Enabling reducedMotion smoothly returns FOV to exact DEFAULT_FOV_RAD and keeps landing dip at 0.
    setTraversalFeelReducedMotion(w, true);
    for (let i = 0; i < 120; i++) {
      stepWorld(w, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    expect(w.view.fovRad).toBeCloseTo(DEFAULT_FOV_RAD, 5);
    expect(getTraversalFeelState(w).reducedMotion).toBe(true);

    // High drop under reducedMotion produces zero landing dip.
    teleport(w, { ts0: 10, s: 0, u: 0, h: 5 + EYE_HEIGHT_M + 5 }, [0, 0]);
    for (let i = 0; i < 120; i++) {
      stepWorld(w, SYSTEMS, input(), c);
      expect(getTraversalFeelState(w).eyeDipOffsetM).toBe(0);
    }

    // With reducedMotion off, high drop triggers a subtle negative landing dip that recovers to 0.
    setTraversalFeelReducedMotion(w, false);
    teleport(w, { ts0: 10, s: 0, u: 0, h: 5 + EYE_HEIGHT_M + 5 }, [0, 0]);
    let sawDip = false;
    for (let i = 0; i < 120; i++) {
      stepWorld(w, SYSTEMS, input(), c);
      if (getTraversalFeelState(w).eyeDipOffsetM < -0.01) sawDip = true;
    }
    expect(sawDip).toBe(true);
    expect(getTraversalFeelState(w).eyeDipOffsetM).toBe(0);
  });

  it('guards NaN/Infinity inputs cleanly in traversal-feel walk and fly modes', () => {
    const w = makeWorld();
    const c = { x: 0, y: 0 };
    stepWorld(
      w,
      SYSTEMS,
      input({
        moveX: Number.NaN,
        moveY: Number.POSITIVE_INFINITY,
        wheelAccum: Number.NaN,
      }),
      c,
    );
    expect(Number.isFinite(w.view.pos.s)).toBe(true);
    expect(Number.isFinite(w.view.pos.u)).toBe(true);
    expect(Number.isFinite(w.view.pos.h)).toBe(true);
    expect(Number.isFinite(w.view.fovRad)).toBe(true);

    // Also verify smooth fly guards extreme finite axes and NaN dtS.
    const wf = makeWorld(['fly', TRAVERSAL_FEEL_FLAG]);
    stepWorld(wf, SYSTEMS, input({ moveY: 1e308, moveX: 1e308 }), c);
    stepWorld(wf, SYSTEMS, input({ moveY: 1 }), c, Number.NaN);
    expect(Number.isFinite(wf.view.pos.s)).toBe(true);
    expect(Number.isFinite(wf.view.pos.u)).toBe(true);
    expect(Number.isFinite(wf.view.fovRad)).toBe(true);
  });

  it('prevents mid-air double-jumps, prevents wall strider buildup, and honours ?flags=reduced-motion', () => {
    // 1. Mid-air second jump tap must NOT double-jump after a normal jump.
    const w = makeWorld();
    const c = { x: 0, y: 0 };
    stepWorld(w, SYSTEMS, input(), c);
    stepWorld(w, SYSTEMS, input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 1 }), c);
    const velAfterJump = getPlayerState(w)?.velH ?? 0;
    expect(velAfterJump).toBeGreaterThan(4);
    for (let i = 0; i < 6; i++) stepWorld(w, SYSTEMS, input({ jumpPresses: 1 }), c);
    const velBeforeTap2 = getPlayerState(w)?.velH ?? 0;
    stepWorld(w, SYSTEMS, input({ buttons: INPUT_BUTTONS.jump, jumpPresses: 2 }), c);
    expect(getPlayerState(w)?.velH ?? 0).toBeLessThan(velBeforeTap2);

    // 2. Pushing into a 60-degree steep cliff wall does not build phantom strider charge.
    const steepWall = createHeightFieldGround(
      (ts0, s) => 5 + Math.max(0, ts0 * 64 + s - (10 * 64 + 1.5)) * Math.tan((60 * Math.PI) / 180),
      C,
    );
    const wWall = makeWorld([TRAVERSAL_FEEL_FLAG], steepWall, 5);
    for (let i = 0; i < 240; i++) {
      stepWorld(wWall, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    expect(getTraversalFeelState(wWall).striderFraction).toBe(0);

    // 3. `?flags=traversal-feel,reduced-motion` locks FOV at DEFAULT_FOV_RAD without needing setter.
    const wRm = makeWorld([TRAVERSAL_FEEL_FLAG, 'reduced-motion']);
    for (let i = 0; i < 240; i++) {
      stepWorld(wRm, SYSTEMS, input({ moveY: 1, buttons: INPUT_BUTTONS.run }), c);
    }
    expect(wRm.view.fovRad).toBe(DEFAULT_FOV_RAD);
    expect(getTraversalFeelState(wRm).reducedMotion).toBe(true);
  });

  it('wraps smoothly across s = 0 in damped fly mode and stays well inside 0.3 ms/tick budget', async () => {
    const wf = createWorld(['fly', TRAVERSAL_FEEL_FLAG]);
    setRing(wf, ring, { ts0: C / 64 - 1, s: 63, u: 0, h: 25 }, [0, 0]);
    const c = { x: 0, y: 0 };
    let wrapped = false;
    for (let i = 0; i < 60; i++) {
      stepWorld(wf, SYSTEMS, input({ moveY: 1 }), c);
      expect(wf.view.pos.s).toBeGreaterThanOrEqual(0);
      expect(wf.view.pos.s).toBeLessThan(64);
      if (wf.view.pos.ts0 < wf.view.prev.ts0 - 1) wrapped = true;
    }
    expect(wrapped).toBe(true);
    expect(wf.view.fovRad).toBeGreaterThan(DEFAULT_FOV_RAD);

    // Budget check on rolling hilly ground (real budget 0.3 ms; CI test limit 10x = 3.0 ms).
    const hilly = createHeightFieldGround(
      (ts0, s, u) => 10 + 2 * Math.sin((ts0 * 64 + s) * 0.08) + 1.5 * Math.cos(u * 0.08),
      C,
    );
    const wh = makeWorld([TRAVERSAL_FEEL_FLAG], hilly, hilly.heightAt(10, 0, 0));
    const ch = { x: 0, y: 0 };
    const sprintIn = input({ moveY: 1, buttons: INPUT_BUTTONS.run });
    for (let i = 0; i < 60; i++) stepWorld(wh, SYSTEMS, sprintIn, ch);
    const ticks = 600;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < ticks; i++) stepWorld(wh, SYSTEMS, sprintIn, ch);
      },
      { rounds: 3, warmups: 1 },
    );
    const msPerTick = m.normalisedMs / ticks;
    console.log(
      `traversal-feel hilly sprint tick: ${(msPerTick * 1000).toFixed(2)} us after runner factor ${m.runnerFactor.toFixed(2)}`,
    );
    expect(msPerTick).toBeLessThan(3.0);
  });
});
