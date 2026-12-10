// Real Chromium browser test for Craft controller <-> Autopilot handoff, bubbling
// arcward:craft-flight-envelope delivery, and defaulted O'Neill Option B 3L+3W warnings (#5416).
import { PROTOCOL_VERSION, type RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import {
  CRAFT_AUTOPILOT_HANDOFF_EVENT,
  CRAFT_FLIGHT_ENVELOPE_EVENT,
  type CraftAutopilotHandoffDetail,
  type CraftFlightEnvelopeDetail,
  createCraftController,
  FLIGHT_AUTOPILOT_STATE_EVENT,
} from './controller.ts';

describe('apps/web/src/craft browser handoff & bubbling flight envelope (#5416)', () => {
  it('streams bubbling craft-flight-envelope to window, warns over defaulted Option B glass bay, and hands off cleanly with Autopilot', () => {
    const base = ringSpecFromName('island-three', { ringClass: 'bishop' }).spec;
    const oneillDefaulted: RingSpec = {
      ...base,
      ends: 'caps',
      bands: undefined,
      circumferenceM: 20_480,
      radiusM: 3_259,
      widthM: 32_000,
      gravityG: 1.0,
      generator: 'oneill-banded-v1',
    };

    const simSent: unknown[] = [];
    const simHandlers = new Map<string, Set<(m: never) => void>>();
    const glassAbsS = oneillDefaulted.circumferenceM * (0.72 / 3);
    const app = {
      spec: oneillDefaulted,
      sim: {
        send: (msg: unknown) => simSent.push(msg),
        on: (type: string, cb: (m: never) => void) => {
          let set = simHandlers.get(type);
          if (!set) {
            set = new Set();
            simHandlers.set(type, set);
          }
          set.add(cb);
          return () => set.delete(cb);
        },
      },
      render: { send: () => {} },
      readCurrentView: () => ({
        mode: 'fly' as const,
        pos: { ts0: Math.floor(glassAbsS / 64), s: glassAbsS % 64, u: 0, h: 40 },
        look: [0, 0] as const,
        timeS: 0,
      }),
    } as unknown as App;

    const seenEnvelopes: CraftFlightEnvelopeDetail[] = [];
    const seenHandoffs: CraftAutopilotHandoffDetail[] = [];
    const onEnv = (ev: Event) => {
      seenEnvelopes.push({ ...(ev as CustomEvent<CraftFlightEnvelopeDetail>).detail });
    };
    const onHandoff = (ev: Event) => {
      seenHandoffs.push((ev as CustomEvent<CraftAutopilotHandoffDetail>).detail);
    };
    window.addEventListener(CRAFT_FLIGHT_ENVELOPE_EVENT, onEnv);
    window.addEventListener(CRAFT_AUTOPILOT_HANDOFF_EVENT, onHandoff);

    const ctrl = createCraftController(app);
    try {
      // 1. Mounting Ship exits fly mode and emits bubbling yield-autopilot event.
      ctrl.setCraftTier('ship');
      expect(seenHandoffs).toEqual([{ action: 'yield-autopilot', tier: 'ship' }]);
      expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
      expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'ship' });

      // 2. Live craft telemetry bubbles CRAFT_FLIGHT_ENVELOPE_EVENT to window with Option B glass-bay warning.
      for (const cb of simHandlers.get('craft') ?? []) {
        cb({
          v: PROTOCOL_VERSION,
          type: 'craft',
          tier: 'ship',
          mounted: true,
          speedMps: 120,
          velS: 120,
          velU: 0,
          velH: 0,
          altAglM: 40,
          energy: 0.9,
          boostActive: false,
          overWater: false,
          grounded: false,
          airDensity: 1,
          effectiveG: 1,
          rollRad: 0,
          reducedMotion: false,
        } as never);
      }
      expect(seenEnvelopes.length).toBe(1);
      expect(seenEnvelopes[0]?.overOptionBWindow).toBe(true);
      expect(seenEnvelopes[0]?.landingSafe).toBe(false);
      expect(seenEnvelopes[0]?.landingWarning).toContain('glass bay');

      // 3. Engaging Autopilot dismounts mounted craft exactly once via bubbling doc -> win dedup.
      simSent.length = 0;
      document.dispatchEvent(
        new CustomEvent(FLIGHT_AUTOPILOT_STATE_EVENT, {
          detail: { active: true },
          bubbles: true,
        }),
      );
      expect(simSent).toEqual([{ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'none' }]);

      // 4. Re-mount, then stop() detaches listeners cleanly.
      ctrl.setCraftTier('flycycle');
      simSent.length = 0;
      ctrl.stop();
      document.dispatchEvent(
        new CustomEvent(FLIGHT_AUTOPILOT_STATE_EVENT, {
          detail: { active: true },
          bubbles: true,
        }),
      );
      expect(simSent).toEqual([]);
    } finally {
      ctrl.stop();
      window.removeEventListener(CRAFT_FLIGHT_ENVELOPE_EVENT, onEnv);
      window.removeEventListener(CRAFT_AUTOPILOT_HANDOFF_EVENT, onHandoff);
    }
  });
});
