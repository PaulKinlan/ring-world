// Deterministic unit tests for 3rd-person chase-cam vehicle banking/pitching, free-look,
// chase reticle CSS hygiene, and ModelPass craft attitude MessagePort forwarding (#7184).
import type { CraftTelemetry, ModelManifest, RenderPass } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMountedCraftChaseDriver } from './chase-driver.ts';
import {
  CHASE_CAMERA_ROLL_COUPLING,
  createChaseFlightState,
  FIRST_PERSON_EYE_PLACEMENT,
  resetChaseFlightState,
  stepChaseFlightPose,
} from './chase-flight.ts';
import { CHASE_RETICLE_CSS } from './chase-reticle.ts';
import {
  attachCraftCameraViewToggle,
  getCraftCameraViewMode,
  resetCraftCameraViewMode,
  setCraftCameraViewMode,
  shouldToggleCraftCameraView,
} from './craft-camera-view.ts';
import {
  attachModelsRenderBridge,
  createModelsSender,
  type ModelsPassTaker,
  type ModelsSender,
} from './render-bridge.ts';

function makeTelemetry(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'flycycle',
    mounted: true,
    speedMps: 42,
    velS: 42,
    velU: 0,
    velH: 0,
    altAglM: 12,
    energy: 0.9,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
  };
}

describe('chase-flight 3D banking, pitching, free-look, reticle & render bridge (#7184)', () => {
  it('banks Flycycle and Ship steeply into turns, lags craft heading behind aim, and swings laterally in chase view', () => {
    for (const tier of ['flycycle', 'ship'] as const) {
      const state = createChaseFlightState();
      const baseTel = makeTelemetry({ tier, speedMps: 50, velS: 50, velU: 0, rollRad: 0 });
      // Initialise heading at 0 rad.
      stepChaseFlightPose(state, tier, 0, 0, baseTel, 1 / 60, false);

      // Swing camera aim +1.0 rad to the right while sim velocity is still turning gradually.
      let peakRoll = 0;
      let peakLag = 0;
      let peakSwing = 0;
      for (let i = 0; i < 30; i++) {
        const velAngle = (i / 30) * 0.45;
        const tel = makeTelemetry({
          tier,
          speedMps: 50,
          velS: Math.cos(velAngle) * 50,
          velU: Math.sin(velAngle) * 50,
          rollRad: 0.18,
        });
        const frame = stepChaseFlightPose(state, tier, 1.0, 0, tel, 1 / 60, false);
        if (frame.craftRollRad > peakRoll) peakRoll = frame.craftRollRad;
        if (frame.aimLeadYawRad > peakLag) peakLag = frame.aimLeadYawRad;
        if (Math.abs(state.lateralSwingM) > peakSwing) peakSwing = Math.abs(state.lateralSwingM);
      }

      expect(peakRoll).toBeGreaterThan(tier === 'ship' ? 0.55 : 0.35);
      expect(peakLag).toBeGreaterThan(0.25);
      expect(peakSwing).toBeGreaterThan(0.3);

      // Reduced motion keeps visual bank within comfort bounds.
      resetChaseFlightState(state, 0);
      stepChaseFlightPose(state, tier, 0, 0, makeTelemetry({ tier, reducedMotion: true }), 1 / 60);
      let peakReducedRoll = 0;
      for (let i = 0; i < 40; i++) {
        const frame = stepChaseFlightPose(
          state,
          tier,
          1.2,
          0,
          makeTelemetry({ tier, rollRad: 0.07, reducedMotion: true }),
          1 / 60,
        );
        if (frame.craftRollRad > peakReducedRoll) peakReducedRoll = frame.craftRollRad;
      }
      expect(peakReducedRoll).toBeLessThanOrEqual(tier === 'ship' ? 0.361 : 0.281);
    }
  });

  it('pitches craft into climbs/dives and holds vehicle heading during Alt / right-drag free-look', () => {
    const state = createChaseFlightState();
    const climbing = makeTelemetry({ tier: 'ship', speedMps: 80, velS: 70, velU: 0, velH: 38 });
    stepChaseFlightPose(state, 'ship', 0, 0.35, climbing, 1 / 60, false);

    let last = stepChaseFlightPose(state, 'ship', 0, 0.35, climbing, 1 / 60, false);
    for (let i = 0; i < 45; i++) {
      last = stepChaseFlightPose(state, 'ship', 0, 0.35, climbing, 1 / 60, false);
    }
    expect(last.craftPitchRad).toBeGreaterThan(0.3);
    // True 3D camera-basis framing lifts the craft along positive pitch rather than leaving it flat.
    expect(last.localOffsetM[2]).toBeGreaterThan(0.5);

    // Engage free-look and orbit camera 120° to the right -> craft heading stays locked on flight vector (~0 rad).
    for (let i = 0; i < 30; i++) {
      last = stepChaseFlightPose(state, 'ship', 2.1, -0.1, climbing, 1 / 60, true);
    }
    expect(Math.abs(last.craftYawRad)).toBeLessThan(0.15);
    expect(last.aimLeadYawRad).toBe(0);
  });

  it('forwards setCraftAttitude through models render-bridge and clears on ring reset', async () => {
    const scope = new EventTarget();
    const channel = new MessageChannel();
    const attitudes: Array<{ idx: number; pitch: number; roll: number; yo: number }> = [];
    const fakePass: RenderPass & ModelsPassTaker = {
      name: 'models',
      order: 230,
      async init() {},
      setRing() {},
      encode() {},
      destroy() {},
      setInstances() {},
      setCraftAttitude(idx, pitch, roll, yo = 0) {
        attitudes.push({ idx, pitch, roll, yo });
      },
    };
    const hooks = attachModelsRenderBridge(scope as unknown as Worker);
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec;
    scope.dispatchEvent(
      new MessageEvent('message', {
        data: { __arcwardModelsPort: true, port: channel.port2 },
      }),
    );
    hooks.onPasses?.([fakePass], spec);

    const sender = createModelsSender(channel.port1);
    try {
      sender.sendCraftAttitude?.(ringKey(spec), 3, 0.25, -0.62, -Math.PI / 2);
      await vi.waitFor(() => {
        expect(attitudes.at(-1)).toEqual({
          idx: 3,
          pitch: 0.25,
          roll: -0.62,
          yo: -Math.PI / 2,
        });
      });
      sender.clear();
      await vi.waitFor(() => {
        expect(attitudes.at(-1)?.idx).toBe(-1);
      });
    } finally {
      sender.close();
      channel.port2.close();
    }
  });

  it('enforces HUD z-ladder, Clean View, reduced-motion, and forced-colors hygiene on chase reticle CSS', () => {
    expect(CHASE_RETICLE_CSS).not.toContain('!important');
    expect(CHASE_RETICLE_CSS).toContain('var(--aw-z-hud-pill, 15)');
    expect(CHASE_RETICLE_CSS).toContain('box-sizing: border-box;');
    expect(CHASE_RETICLE_CSS).toContain('html.aw-clean .aw-craft-reticle');
    expect(CHASE_RETICLE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-craft-reticle');
    expect(CHASE_RETICLE_CSS).toContain('prefers-reduced-motion: reduce');
    expect(CHASE_RETICLE_CSS).toContain('forced-colors: active');
  });
});

describe('chase-cam roll coupling, 1st-person eye placement, and V view toggle (#6897)', () => {
  afterEach(() => {
    resetCraftCameraViewMode();
  });

  it('couples 18% of craft roll into chase cameraRollRad and zeroes it under reducedMotion or free-look', () => {
    expect(CHASE_CAMERA_ROLL_COUPLING).toBeGreaterThanOrEqual(0.15);
    expect(CHASE_CAMERA_ROLL_COUPLING).toBeLessThanOrEqual(0.2);

    const state = createChaseFlightState();
    const tel = makeTelemetry({ tier: 'ship', speedMps: 60, velS: 60, rollRad: 0.2 });
    stepChaseFlightPose(state, 'ship', 0, 0, tel, 1 / 60, false, 'chase');
    let last = stepChaseFlightPose(state, 'ship', 0.9, 0, tel, 1 / 60, false, 'chase');
    for (let i = 0; i < 30; i++) {
      last = stepChaseFlightPose(state, 'ship', 0.9, 0, tel, 1 / 60, false, 'chase');
    }
    expect(last.craftRollRad).toBeGreaterThan(0.5);
    expect(last.cameraRollRad).toBeCloseTo(last.craftRollRad * CHASE_CAMERA_ROLL_COUPLING, 4);
    expect(last.cameraRollRad).toBeLessThanOrEqual(0.2);
    expect(last.hideExteriorMesh).toBe(false);

    // Free-look levels horizon cleanly.
    const freeFrame = stepChaseFlightPose(state, 'ship', 1.4, 0, tel, 1 / 60, true, 'chase');
    expect(freeFrame.cameraRollRad).toBe(0);

    // Reduced motion keeps camera roll strictly zero.
    const reducedFrame = stepChaseFlightPose(
      state,
      'ship',
      0.9,
      0,
      makeTelemetry({ tier: 'ship', rollRad: 0.07, reducedMotion: true }),
      1 / 60,
      false,
      'chase',
    );
    expect(reducedFrame.cameraRollRad).toBe(0);
  });

  it('places Flycycle at pilot eye and hides enclosed Ship shell in first-person mode', () => {
    const flyState = createChaseFlightState();
    const flyFp = stepChaseFlightPose(
      flyState,
      'flycycle',
      0,
      0,
      makeTelemetry({ tier: 'flycycle' }),
      1 / 60,
      false,
      'first-person',
    );
    expect(flyFp.viewMode).toBe('first-person');
    expect(flyFp.hideExteriorMesh).toBe(false);
    expect(flyFp.localOffsetM[0]).toBeCloseTo(FIRST_PERSON_EYE_PLACEMENT.flycycle.forwardM, 4);
    expect(flyFp.localOffsetM[2]).toBeCloseTo(FIRST_PERSON_EYE_PLACEMENT.flycycle.upM, 4);
    expect(flyFp.aimLeadYawRad).toBe(0);

    const shipState = createChaseFlightState();
    const shipFp = stepChaseFlightPose(
      shipState,
      'ship',
      0,
      0,
      makeTelemetry({ tier: 'ship' }),
      1 / 60,
      false,
      'first-person',
    );
    expect(shipFp.viewMode).toBe('first-person');
    expect(shipFp.hideExteriorMesh).toBe(true);
    expect(shipFp.localOffsetM[2]).toBeCloseTo(FIRST_PERSON_EYE_PLACEMENT.ship.upM, 4);
  });

  it('guards V hotkey against editable inputs/modifiers/modals and toggles once across coexisting bindings', () => {
    const target = new EventTarget();
    let mounted = false;
    const offA = attachCraftCameraViewToggle(() => mounted, { doc: null, target });
    const offB = attachCraftCameraViewToggle(() => mounted, { doc: null, target });

    const fireV = (init: Record<string, unknown> = {}) => {
      let prevented = false;
      const ev = Object.assign(new Event('keydown'), {
        code: 'KeyV',
        key: 'v',
        repeat: false,
        isComposing: false,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        preventDefault() {
          prevented = true;
        },
        ...init,
      });
      target.dispatchEvent(ev);
      return prevented;
    };

    try {
      // Dismounted: V is ignored and never prevented (foot hotkeys stay intact).
      expect(fireV()).toBe(false);
      expect(getCraftCameraViewMode(null)).toBe('chase');

      // Mounted: V toggles once even with two bindings registered on the same target.
      mounted = true;
      expect(fireV()).toBe(true);
      expect(getCraftCameraViewMode(null)).toBe('first-person');

      // Typing in an input or holding Shift/Ctrl does not toggle.
      expect(shouldToggleCraftCameraView({ code: 'KeyV', key: 'v', shiftKey: true }, null)).toBe(
        false,
      );
      expect(
        shouldToggleCraftCameraView(
          {
            code: 'KeyV',
            key: 'v',
            target: { tagName: 'INPUT', type: 'text' } as unknown as EventTarget,
          },
          null,
        ),
      ).toBe(false);
      expect(getCraftCameraViewMode(null)).toBe('first-person');

      // Pressing V again returns cleanly to chase view.
      expect(fireV()).toBe(true);
      expect(getCraftCameraViewMode(null)).toBe('chase');
    } finally {
      offA();
      offB();
    }
  });

  it('chase driver hides ship exterior mesh in 1st-person, updates on vehicle switch, and resets view on dismount', () => {
    const manifest: ModelManifest = {
      version: 1,
      models: [
        {
          id: 'craft/flycycle',
          kind: 'craft',
          file: 'craft/flycycle/flycycle.00000000.glb',
          bytes: 100,
          vertexCount: 10,
          lods: [{ firstIndex: 0, indexCount: 3, maxDistanceM: 60 }],
          boundsM: { min: [-1, 0, -1], max: [1, 1, 1], radius: 1.5 },
          materials: ['primary'],
        },
        {
          id: 'craft/personal-ship',
          kind: 'craft',
          file: 'craft/personal-ship/personal-ship.00000000.glb',
          bytes: 100,
          vertexCount: 10,
          lods: [{ firstIndex: 0, indexCount: 3, maxDistanceM: 60 }],
          boundsM: { min: [-4, 0, -3], max: [4, 2.7, 3], radius: 4.8 },
          materials: ['hull'],
        },
      ],
    };
    const attitudes: number[] = [];
    const sender: ModelsSender = {
      setManifest() {},
      sendInstances() {},
      sendCraftAttitude(_rk, idx) {
        attitudes.push(idx);
      },
      clear() {},
      close() {},
    };
    const onFrame = vi.fn();
    const driver = createMountedCraftChaseDriver(onFrame);
    const out = new Float32Array(32);
    const rk = ringKey(ringSpecFromName('amber-hollow', { ringClass: 'small' }).spec);

    try {
      // Mounted Ship in Chase View -> appends 1 instance and sets craft attitude index 1.
      const chaseCount = driver.appendAndSync({
        out,
        count: 0,
        ringKey: rk,
        tier: 'ship',
        mounted: true,
        visible: true,
        camYawRad: 0,
        camPitchRad: 0,
        telemetry: makeTelemetry({ tier: 'ship' }),
        manifest,
        sender,
      });
      expect(chaseCount).toBe(1);
      expect(attitudes.at(-1)).toBe(1);

      // Toggle to 1st-person -> onFrame triggered, Ship exterior shell hidden, attitude cleared (-1).
      setCraftCameraViewMode('first-person');
      expect(onFrame).toHaveBeenCalledTimes(1);
      const fpShipCount = driver.appendAndSync({
        out,
        count: 0,
        ringKey: rk,
        tier: 'ship',
        mounted: true,
        visible: true,
        camYawRad: 0,
        camPitchRad: 0,
        telemetry: makeTelemetry({ tier: 'ship' }),
        manifest,
        sender,
      });
      expect(fpShipCount).toBe(0);
      expect(attitudes.at(-1)).toBe(-1);

      // Switch directly to Flycycle while in 1st-person -> open Flycycle nose/brow renders at pilot eye.
      const fpFlyCount = driver.appendAndSync({
        out,
        count: 0,
        ringKey: rk,
        tier: 'flycycle',
        mounted: true,
        visible: true,
        camYawRad: 0,
        camPitchRad: 0,
        telemetry: makeTelemetry({ tier: 'flycycle' }),
        manifest,
        sender,
      });
      expect(fpFlyCount).toBe(1);
      expect(attitudes.at(-1)).toBe(0);

      // Dismount -> restores chase view cleanly and clears attitude.
      const dismountCount = driver.appendAndSync({
        out,
        count: 0,
        ringKey: rk,
        tier: 'none',
        mounted: false,
        visible: true,
        camYawRad: 0,
        camPitchRad: 0,
        telemetry: makeTelemetry({ tier: 'none', mounted: false }),
        manifest,
        sender,
      });
      expect(dismountCount).toBe(0);
      expect(getCraftCameraViewMode()).toBe('chase');
      expect(attitudes.at(-1)).toBe(-1);
    } finally {
      driver.stop();
    }
  });
});
