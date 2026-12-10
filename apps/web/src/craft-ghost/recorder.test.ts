import { fromAbsS, TILE_BASE_M, type WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachCraftGhost, CRAFT_GHOST_CSS, shouldIgnoreGhostKeyEvent } from './boot.ts';
import {
  computeSplitLeadM,
  exportGhostJson,
  GhostRecorder,
  importGhostJson,
  loadPbGhost,
  MAX_GHOST_RING_KEY_CHARS,
  MAX_GHOST_SAMPLES,
  safeCraftGhostDeltaS,
  sampleGhostAt,
  savePbGhost,
  synthesizeChampionGhost,
  toGhostRenderInput,
  wrapCraftGhostAbsS,
} from './recorder.ts';
import {
  attachCraftGhostRenderBridge,
  CRAFT_GHOST_MAX_TRAIL_ITEMS,
  createCraftGhostSender,
  isCraftGhostPortMessage,
  sanitizeGhostRenderInput,
} from './render-bridge.ts';

describe('craft-ghost recorder, champion synthesis & render-bridge', () => {
  it('records 10 Hz quantized samples cleanly across s = 0 seam and interpolates shortest arc', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;
    const rec = new GhostRecorder('amber', C);

    expect(
      rec.record(1000, fromAbsS(C - 10, C, 0, 30), {
        yaw: 0.1,
        pitch: 0,
        roll: 0,
        speed: 80,
        boostActive: false,
      }),
    ).toBe(true);
    // Sub-100ms duplicate dropped without force.
    expect(
      rec.record(1040, fromAbsS(C - 5, C, 0, 30), {
        yaw: 0.1,
        pitch: 0,
        roll: 0,
        speed: 80,
        boostActive: false,
      }),
    ).toBe(false);
    // Seam-crossing next 100ms frame recorded.
    expect(
      rec.record(1100, fromAbsS(10, C, 2, 34), {
        yaw: 0.2,
        pitch: 0.05,
        roll: -0.1,
        speed: 110,
        boostActive: true,
      }),
    ).toBe(true);

    const finished = rec.finish();
    expect(finished.durationMs).toBe(100);
    expect(finished.samples.length).toBe(2);

    const mid = sampleGhostAt(finished, 50, C);
    expect(mid).not.toBeNull();
    if (!mid) throw new Error('expected sampled pose');
    // Halfway across seam from C - 10 -> 10 wraps right around s = 0 (~0 or C).
    const absPosS = (((mid.pos.ts0 * TILE_BASE_M + mid.pos.s) % C) + C) % C;
    expect(absPosS < 2 || Math.abs(absPosS - C) < 2).toBe(true);
    expect(mid.sample.boostActive).toBe(true);

    // Export / import JSON round-trip and invalid rejection.
    const json = exportGhostJson(finished);
    expect(importGhostJson(json)).toEqual(finished);
    expect(importGhostJson('{bad json')).toBeNull();
    expect(importGhostJson(JSON.stringify({ version: 2 }))).toBeNull();

    // Champion synthesis determinism & split distance sign.
    const champA = synthesizeChampionGhost(spec, 'amber', fromAbsS(0, C, 0, 20), () => 12);
    const champB = synthesizeChampionGhost(spec, 'amber', fromAbsS(0, C, 0, 20), () => 12);
    expect(champA).toEqual(champB);
    expect(champA.samples.length).toBeGreaterThan(100);

    const sampledChamp = sampleGhostAt(champA, 5000, C);
    expect(sampledChamp).not.toBeNull();
    if (sampledChamp) {
      const renderInput = toGhostRenderInput(sampledChamp, 'champion');
      expect(renderInput.mode).toBe('champion');
      expect(
        computeSplitLeadM(fromAbsS(sampledChamp.sample.sM + 15, C, 0, 30), sampledChamp.pos, C),
      ).toBeCloseTo(15, 2);
    }
  });

  it('caps MAX_GHOST_SAMPLES safely, isolates localStorage (including throwing getter), normalizes -0/+pi, and awaits MessagePort delivery', async () => {
    const rec = new GhostRecorder('test', 100_000);
    rec.record(
      0,
      { ts0: 0, s: 0, u: -0, h: -0 },
      { yaw: -Math.PI, pitch: -0, roll: -0, speed: -0, boostActive: false },
    );
    const first = rec.finish().samples[0];
    expect(first).toBeTruthy();
    if (first) {
      expect(Object.is(first.uM, 0)).toBe(true);
      expect(Object.is(first.hM, 0)).toBe(true);
      expect(Object.is(first.pitch, 0)).toBe(true);
      expect(Object.is(first.roll, 0)).toBe(true);
      expect(Object.is(first.speed, 0)).toBe(true);
      expect(first.yaw).toBeCloseTo(Math.PI, 4);
    }

    for (let i = 1; i < MAX_GHOST_SAMPLES + 50; i++) {
      rec.record(
        i * 100,
        { ts0: 0, s: i, u: 0, h: 20 },
        {
          yaw: 0,
          pitch: 0,
          roll: 0,
          speed: 50,
          boostActive: false,
        },
      );
    }
    expect(rec.count).toBeLessThanOrEqual(MAX_GHOST_SAMPLES);

    const badStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('QuotaExceededError');
      },
    };
    expect(loadPbGhost('amber', badStorage)).toBeNull();
    expect(savePbGhost(rec.finish(), badStorage)).toBe(false);

    // Sandboxed iframe throwing globalThis.localStorage getter must not throw uncaught.
    const prevStorageDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    try {
      expect(loadPbGhost('amber')).toBeNull();
      expect(savePbGhost(rec.finish())).toBe(false);
    } finally {
      if (prevStorageDesc) {
        Object.defineProperty(globalThis, 'localStorage', prevStorageDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }

    const mem = new Map<string, string>();
    const okStorage = {
      getItem: (k: string) => mem.get(k) ?? null,
      setItem: (k: string, v: string) => {
        mem.set(k, v);
      },
    };
    const { spec } = ringSpecFromName('amber-hollow', {});
    const champ = synthesizeChampionGhost(spec, 'amber', { ts0: 0, s: 0, u: 0, h: 20 });
    expect(savePbGhost(champ, okStorage)).toBe(true);
    expect(loadPbGhost('amber', okStorage)?.samples.length).toBe(champ.samples.length);

    expect(sanitizeGhostRenderInput(null)).toBeNull();
    expect(sanitizeGhostRenderInput({ pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } })).toBeNull();
    const capped = sanitizeGhostRenderInput({
      pos: { ts0: 0, s: 10, u: 0, h: 20 },
      trail: Array.from({ length: 50 }, (_, i) => ({ pos: { ts0: 0, s: i, u: 0, h: 20 } })),
    });
    expect(capped?.trail?.length).toBe(CRAFT_GHOST_MAX_TRAIL_ITEMS);

    // Bridge async MessageChannel delivery + setReducedMotion verification.
    const ch = new MessageChannel();
    try {
      const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
      const scope = {
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          let s = listeners.get(type);
          if (!s) {
            s = new Set();
            listeners.set(type, s);
          }
          s.add(fn);
        },
      };
      const setGhostPose = vi.fn();
      const setReducedMotion = vi.fn();
      const hooks = attachCraftGhostRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
      );
      hooks.onPasses?.(
        [
          {
            name: 'craft-ghost',
            order: 334,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setGhostPose,
            setReducedMotion,
          } as never,
        ],
        spec,
      );
      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { __arcwardCraftGhostPort: true, port: ch.port2 } } as MessageEvent);
      }
      setGhostPose.mockClear();
      setReducedMotion.mockClear();

      const sender = createCraftGhostSender(ch.port1);
      sender.setReducedMotion(true);
      const { ringKey } = await import('@arcward/ringspec');
      sender.send(
        ringKey(spec),
        { pos: { ts0: 0, s: 12, u: 0, h: 25 }, mode: 'champion' },
        { active: true, reducedMotion: true },
      );

      await vi.waitFor(
        () => {
          expect(setReducedMotion).toHaveBeenCalledWith(true);
          expect(setGhostPose).toHaveBeenCalledTimes(1);
        },
        { interval: 5 },
      );
      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('guards extreme ts0 overflow, prototype-polluted payloads, null passes, CSS parity, and headless boot', () => {
    const circM = 1_048_576;
    const hugeA = { ts0: 1e305, s: 1e308, u: 0, h: 20 };
    const hugeB = { ts0: -1e305, s: -1e308, u: 0, h: 20 };
    const wrapped = wrapCraftGhostAbsS(hugeA, circM);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(circM);
    expect(Object.is(wrapped, -0)).toBe(false);

    const delta = safeCraftGhostDeltaS(hugeA, hugeB, circM);
    expect(Number.isFinite(delta)).toBe(true);
    expect(Math.abs(delta)).toBeLessThanOrEqual(circM * 0.5);

    const lead = computeSplitLeadM(hugeA, hugeB, circM);
    expect(Number.isFinite(lead)).toBe(true);

    // Oversized ringKey & nullish savePbGhost fail closed cleanly.
    const tooLongKey = 'k'.repeat(MAX_GHOST_RING_KEY_CHARS + 8);
    expect(
      importGhostJson(
        JSON.stringify({
          version: 1,
          ringKey: tooLongKey,
          durationMs: 100,
          samples: [
            {
              tMs: 0,
              sM: 0,
              uM: 0,
              hM: 0,
              yaw: 0,
              pitch: 0,
              roll: 0,
              speed: 0,
              boostActive: false,
            },
          ],
        }),
      ),
    ).toBeNull();
    expect(savePbGhost(null as never)).toBe(false);
    expect(loadPbGhost(tooLongKey)).toBeNull();

    // Prototype-inherited port message & null passes in render-bridge.
    const protoMsg = Object.create({
      __arcwardCraftGhostPort: true,
      port: { addEventListener() {} },
    });
    expect(isCraftGhostPortMessage(protoMsg)).toBe(false);
    expect(isCraftGhostPortMessage([] as never)).toBe(false);
    const protoGhost = Object.create({ pos: { ts0: 0, s: 1, u: 0, h: 5 } });
    expect(sanitizeGhostRenderInput(protoGhost)).toBeNull();
    const hooks = attachCraftGhostRenderBridge(
      { addEventListener: () => {} } as unknown as Pick<WorkerScope, 'addEventListener'>,
      {
        onPasses() {
          throw new Error('base onPasses boom');
        },
      },
    );
    expect(() => hooks.onPasses?.([null as never, undefined as never], {} as never)).not.toThrow();

    // CSS parity: 5 Clean View selectors, 100dvw clamp, mobile 36px before forced-colors, zero !important.
    expect(CRAFT_GHOST_CSS).not.toContain('!important');
    expect(CRAFT_GHOST_CSS).toContain('html.aw-clean .aw-cg-pill');
    expect(CRAFT_GHOST_CSS).toContain('body.aw-clean .aw-cg-pill');
    expect(CRAFT_GHOST_CSS).toContain('.aw-clean .aw-cg-pill');
    expect(CRAFT_GHOST_CSS).toContain('.aw-ui.aw-clean .aw-cg-pill');
    expect(CRAFT_GHOST_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-cg-pill');
    expect(CRAFT_GHOST_CSS).toContain('max-width: calc(100dvw - 16px)');
    expect(CRAFT_GHOST_CSS.indexOf('@media (max-width: 680px)')).toBeGreaterThan(-1);
    expect(CRAFT_GHOST_CSS.indexOf('@media (max-width: 680px)')).toBeLessThan(
      CRAFT_GHOST_CSS.indexOf('@media (forced-colors: active)'),
    );

    // Hotkey walks full composedPath() & ignores body.aw-clean; headless !doc fallback never throws.
    expect(
      shouldIgnoreGhostKeyEvent(
        {
          isComposing: false,
          keyCode: 82,
          target: null,
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'text' }],
        } as unknown as KeyboardEvent,
        {} as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreGhostKeyEvent(
        { isComposing: false, keyCode: 82, target: null } as unknown as KeyboardEvent,
        {
          body: { classList: { contains: (c: string) => c === 'aw-clean' } },
        } as unknown as Document,
      ),
    ).toBe(true);
    const dormant = attachCraftGhost({} as unknown as App, [] as never);
    expect(dormant.mode).toBe('off');
    expect(() => dormant.cycleMode()).not.toThrow();
    expect(() => dormant.stop()).not.toThrow();
  });
});
