// Deterministic unit tests for 3rd-person chase-cam vehicle banking/pitching, free-look,
// chase reticle CSS hygiene, and ModelPass craft attitude MessagePort forwarding (#7184).
import type { CraftTelemetry, RenderPass } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  attachModelsRenderBridge,
  createModelsSender,
  type ModelsPassTaker,
} from '../models/render-bridge.ts';
import {
  createChaseFlightState,
  resetChaseFlightState,
  stepChaseFlightPose,
} from './chase-flight.ts';
import { CHASE_RETICLE_CSS } from './chase-reticle.ts';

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
