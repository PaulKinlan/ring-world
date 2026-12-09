// Deterministic unit & integration tests for `?flags=flight-autopilot` (#331, #2219).
import { absS, type RingSpec } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import flightAutopilotFlag, { FLIGHT_AUTOPILOT_FLAG } from '../flags/flight-autopilot.ts';
import { attachFlightAutopilot, FLIGHT_AUTOPILOT_CSS } from './boot.ts';
import {
  applyAutopilotAltitudePreset,
  applyAutopilotHeadingSnap,
  buildAutopilotTelemetry,
  clampAutopilotAltitudeM,
  createFlightAutopilotSession,
  engageAutopilotPreset,
  FLIGHT_AUTOPILOT_ALTITUDE_PRESETS,
  FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
  FLIGHT_AUTOPILOT_HEADING_SNAPS,
  FLIGHT_AUTOPILOT_HOTKEY_CODE,
  FLIGHT_AUTOPILOT_PRESETS,
  getVisibleAltitudePresets,
  isAutopilotManualOverrideKey,
  isPointerDragOverThreshold,
  resolveAutopilotAltitudePresetM,
  resolveOneillBandPairs,
  resolveOneillStripCorridor,
  shouldToggleFlightAutopilotKey,
  stepAutopilotSession,
  supportsLandStripGuard,
} from './model.ts';

function makeOpenRingSpec(): RingSpec {
  return {
    gen: 'test',
    name: 'amber-hollow',
    seed: 42n,
    ringClass: 'bishop',
    radiusM: 1_000_000,
    widthM: 64_000,
    circumferenceM: 262_144,
    gravityG: 1,
    spinMps: 3_131,
    rotationS: 2_007,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 2_007, phase: 0 } },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 50_000,
    ends: 'rim',
  };
}

function makeOneillBandedSpec(): RingSpec {
  return {
    ...makeOpenRingSpec(),
    name: 'island-three-banded',
    ringClass: 'oneill',
    radiusM: 3_259,
    widthM: 32_000,
    circumferenceM: 20_480,
    ends: 'caps',
    bands: 6,
  };
}

function makeFakeApp(spec: RingSpec) {
  const sent: Array<Record<string, unknown>> = [];
  const ringListeners = new Set<(u: AppRingUpdate) => void>();
  let currentSpec = spec;
  const app = {
    get spec() {
      return currentSpec;
    },
    address: { ring: spec.name, overrides: {}, flags: [FLIGHT_AUTOPILOT_FLAG] },
    flags: [FLIGHT_AUTOPILOT_FLAG],
    sim: {
      send: (msg: Record<string, unknown>) => {
        sent.push(msg);
      },
      on: () => () => {},
    },
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 26, s: 44, u: 0, h: 120 },
      look: [0, 0] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 26, s: 44, u: 0, h: 120 },
      look: [0, 0] as const,
      timeS: 0,
      mode: 'walk' as const,
    }),
    onRingChange: (fn: (u: AppRingUpdate) => void) => {
      ringListeners.add(fn);
      return () => ringListeners.delete(fn);
    },
  } as unknown as App;

  return {
    app,
    sent,
    emitRingChange(nextSpec: RingSpec) {
      currentSpec = nextSpec;
      for (const fn of ringListeners) {
        fn({
          spec: nextSpec,
          address: { ring: nextSpec.name, overrides: {}, flags: [] },
        } as unknown as AppRingUpdate);
      }
    },
  };
}

describe('flight-autopilot model & guards (#331, #2219)', () => {
  it('registers thin cold-boot-safe flag metadata and exposes all 5 expected presets', () => {
    expect(flightAutopilotFlag.name).toBe('flight-autopilot');
    expect(FLIGHT_AUTOPILOT_PRESETS.map((p) => p.id)).toEqual([
      'off',
      'low-skim',
      'scenic',
      'horizon',
      'orbit',
    ]);
  });

  it('guards Alt+Shift+Equal strictly against bare Equal, Shift+Equal, Ctrl/Meta, repeat, and IME', () => {
    expect(
      shouldToggleFlightAutopilotKey({
        code: FLIGHT_AUTOPILOT_HOTKEY_CODE,
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(true);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(false);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: false,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(false);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: true,
        shiftKey: true,
        ctrlKey: true,
        metaKey: false,
      }),
    ).toBe(false);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: true,
      }),
    ).toBe(false);
    expect(
      shouldToggleFlightAutopilotKey({
        code: 'Equal',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        isComposing: true,
      }),
    ).toBe(false);
  });

  it('detects manual WASD/Arrow override keys and pointer-drag threshold accurately', () => {
    for (const code of [
      'KeyW',
      'KeyA',
      'KeyS',
      'KeyD',
      'ArrowUp',
      'ArrowDown',
      'ArrowLeft',
      'ArrowRight',
    ]) {
      expect(
        isAutopilotManualOverrideKey({
          code,
          altKey: false,
          shiftKey: false,
          ctrlKey: false,
          metaKey: false,
        }),
      ).toBe(true);
    }
    expect(
      isAutopilotManualOverrideKey({
        code: 'KeyW',
        altKey: true,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
      }),
    ).toBe(false);
    expect(isPointerDragOverThreshold(3, 4)).toBe(false);
    expect(isPointerDragOverThreshold(6, 6)).toBe(true);
  });

  it('climbs over an approaching cliff in Low Skim (35 m) and stays wrap-safe across s = C', () => {
    const spec = makeOpenRingSpec();
    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'low-skim', spec, {
      pos: { ts0: 4094, s: 44, u: 0, h: 45 },
      look: [0, 0],
    });

    // Steep 180 m mesa rising ahead across the s = 0 / C wrap boundary
    const sampler = (ts0: number, s: number) => {
      const sAbs = ts0 * 64 + s;
      return sAbs < 600 || sAbs > spec.circumferenceM - 24 ? 180 : 10;
    };

    let sawCliffAvoid = false;
    for (let i = 0; i < 60; i++) {
      const pose = stepAutopilotSession(session, spec, 0.05, sampler, false);
      expect(pose).not.toBeNull();
      if (session.guidance.cliffAvoidanceActive) sawCliffAvoid = true;
    }

    expect(sawCliffAvoid).toBe(true);
    expect(session.pos.h).toBeGreaterThan(185);
    const wrappedS = absS(session.pos);
    expect(wrappedS).toBeGreaterThanOrEqual(0);
    expect(wrappedS).toBeLessThan(spec.circumferenceM);
  });

  it('executes smooth Orbit Here loiter and enforces O’Neill Option B land-strip guard', () => {
    const oneill = makeOneillBandedSpec();
    expect(supportsLandStripGuard(makeOpenRingSpec())).toBe(false);
    expect(supportsLandStripGuard(oneill)).toBe(true);

    // 1. Orbit Here turns continuously around captured center
    const orbitSession = createFlightAutopilotSession();
    engageAutopilotPreset(orbitSession, 'orbit', oneill, {
      pos: { ts0: 26, s: 44, u: 0, h: 200 },
      look: [0, 0],
    });
    expect(orbitSession.orbitTarget).not.toBeNull();
    const startYaw = orbitSession.yawRad;
    for (let i = 0; i < 40; i++) {
      stepAutopilotSession(orbitSession, oneill, 0.05, () => 0, false);
    }
    expect(Math.abs(orbitSession.yawRad - startYaw)).toBeGreaterThan(0.15);

    // 2. Option B land-strip guard triggers when cruising into a glass window band (p ~ 0.72)
    const stripSession = createFlightAutopilotSession(undefined, true);
    const windowS = oneill.circumferenceM * (0.72 / 3);
    engageAutopilotPreset(stripSession, 'scenic', oneill, {
      pos: { ts0: Math.floor(windowS / 64), s: windowS % 64, u: 0, h: 240 },
      look: [0, 0],
    });
    stepAutopilotSession(stripSession, oneill, 0.05, () => 0, false);
    const telem = buildAutopilotTelemetry(stripSession, oneill);
    expect(telem.supportsLandStrip).toBe(true);
    expect(telem.activeGuards).toContain('Land Strip');
  });

  it('switches to fly mode on engage and yields immediately on manual keys, pointer drag, Escape, ring change, and stop', () => {
    const openSpec = makeOpenRingSpec();
    const oneillSpec = makeOneillBandedSpec();
    const { app, sent, emitRingChange } = makeFakeApp(openSpec);
    const listeners = new Map<string, Set<(ev: unknown) => void>>();
    const win = {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as Window;

    const fire = (type: string, ev: Record<string, unknown>) => {
      for (const fn of [...(listeners.get(type) ?? [])]) {
        fn({
          preventDefault() {},
          stopPropagation() {},
          ...ev,
        });
      }
    };

    const ctrl = attachFlightAutopilot(app, {
      win,
      doc: undefined,
      autoStartLoop: false,
      sampleHeightM: () => 20,
    });

    // Engage Scenic Cruise -> sends setMode('fly')
    ctrl.setPreset('scenic');
    expect(ctrl.active).toBe(true);
    expect(ctrl.preset).toBe('scenic');
    expect(sent.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);

    // Stepping sends teleport pose
    const pose = ctrl.step(0.05);
    expect(pose).not.toBeNull();
    expect(sent.some((m) => m.type === 'teleport')).toBe(true);

    // Manual WASD immediately yields
    fire('keydown', {
      code: 'KeyW',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    expect(ctrl.active).toBe(false);
    expect(ctrl.preset).toBe('off');

    // Re-engage -> pointer drag >= 8px yields immediately
    ctrl.setPreset('horizon');
    expect(ctrl.active).toBe(true);
    fire('pointerdown', { clientX: 100, clientY: 100, target: null });
    fire('pointermove', { clientX: 103, clientY: 102, target: null });
    expect(ctrl.active).toBe(true);
    fire('pointermove', { clientX: 112, clientY: 102, target: null });
    expect(ctrl.active).toBe(false);

    // Re-engage -> Escape yields immediately when dialog is closed
    ctrl.setPreset('low-skim');
    expect(ctrl.active).toBe(true);
    fire('keydown', {
      code: 'Escape',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
    });
    expect(ctrl.active).toBe(false);

    // Re-engage -> ring change yields immediately and updates Option B capability
    ctrl.setPreset('orbit');
    expect(ctrl.active).toBe(true);
    emitRingChange(oneillSpec);
    expect(ctrl.active).toBe(false);
    expect(ctrl.telemetry().supportsLandStrip).toBe(true);

    // Idempotent stop detaches every listener
    ctrl.stop();
    ctrl.stop();
    for (const set of listeners.values()) {
      expect(set.size).toBe(0);
    }
  });

  it('resolves 1-click Altitude Presets with strict <= 0.85 * R O’Neill cylinder clamping', () => {
    const openSpec = makeOpenRingSpec();
    const islandThree = makeOneillBandedSpec();
    const compactCylinder: RingSpec = {
      ...islandThree,
      name: 'compact-drum',
      radiusM: 1_200,
    };

    expect(FLIGHT_AUTOPILOT_ALTITUDE_PRESETS.map((p) => p.id)).toEqual([
      'low-180',
      'vista-650',
      'high-1600',
      'axis-072r',
    ]);
    // Open rings show 3 presets (hide cylinder-only Axis 0.72 R); closed cylinders show all 4.
    expect(getVisibleAltitudePresets(openSpec).map((p) => p.id)).toEqual([
      'low-180',
      'vista-650',
      'high-1600',
    ]);
    expect(getVisibleAltitudePresets(islandThree).map((p) => p.id)).toEqual([
      'low-180',
      'vista-650',
      'high-1600',
      'axis-072r',
    ]);

    // Standard open-ring presets
    expect(resolveAutopilotAltitudePresetM('low-180', openSpec)).toBe(180);
    expect(resolveAutopilotAltitudePresetM('vista-650', openSpec)).toBe(650);
    expect(resolveAutopilotAltitudePresetM('high-1600', openSpec)).toBe(1600);

    // Island Three (R = 3,259 m -> 0.72 R = 2,346 m, cap 0.85 R = 2,770 m)
    const axisIslandThree = resolveAutopilotAltitudePresetM('axis-072r', islandThree);
    expect(axisIslandThree).toBe(Math.round(islandThree.radiusM * 0.72));
    expect(axisIslandThree).toBeLessThanOrEqual(
      islandThree.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
    );

    // Compact cylinder (R = 1,200 m -> 0.85 R = 1,020 m): High 1,600 m MUST clamp strictly <= 0.85 R
    const highCompact = resolveAutopilotAltitudePresetM('high-1600', compactCylinder);
    expect(highCompact).toBe(1020);
    expect(clampAutopilotAltitudeM(5000, compactCylinder)).toBe(1020);

    // Stepping with Axis 0.72 R climbs cleanly and never exceeds 0.85 * R
    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'scenic', compactCylinder, {
      pos: { ts0: 16, s: 0, u: 0, h: 120 },
      look: [0, 0],
    });
    const applied = applyAutopilotAltitudePreset(session, 'axis-072r', compactCylinder);
    expect(applied).toBe(Math.round(compactCylinder.radiusM * 0.72));
    for (let i = 0; i < 300; i++) {
      stepAutopilotSession(session, compactCylinder, 0.1, () => 0, false);
    }
    expect(session.pos.h).toBeGreaterThan(780);
    expect(session.pos.h).toBeLessThanOrEqual(
      compactCylinder.radiusM * FLIGHT_AUTOPILOT_CYLINDER_ALT_CAP_FRAC,
    );
  });

  it('snaps cruise heading cleanly onto all 4 cardinal directions (0° / 90° / 180° / 270°)', () => {
    const openSpec = makeOpenRingSpec();
    expect(FLIGHT_AUTOPILOT_HEADING_SNAPS.map((s) => s.headingDeg)).toEqual([0, 90, 180, 270]);

    const session = createFlightAutopilotSession();
    engageAutopilotPreset(session, 'scenic', openSpec, {
      pos: { ts0: 20, s: 0, u: 0, h: 260 },
      look: [0.4, 0],
    });

    for (const snap of FLIGHT_AUTOPILOT_HEADING_SNAPS) {
      applyAutopilotHeadingSnap(session, snap.id);
      for (let i = 0; i < 80; i++) {
        stepAutopilotSession(session, openSpec, 0.05, () => 0, false);
      }
      const telem = buildAutopilotTelemetry(session, openSpec);
      expect(telem.headingSnapId).toBe(snap.id);
      const diff = Math.abs(((telem.headingDeg - snap.headingDeg + 540) % 360) - 180);
      expect(diff).toBeLessThanOrEqual(2);
    }
  });

  it('normalizes even (bands: 6) and odd (bands: 3) O’Neill Option B strips identically to 3L+3W', () => {
    const even6 = makeOneillBandedSpec();
    const odd3: RingSpec = { ...even6, bands: 3 };
    const openSpec = makeOpenRingSpec();

    expect(resolveOneillBandPairs(openSpec)).toBe(0);
    expect(resolveOneillBandPairs(even6)).toBe(3);
    expect(resolveOneillBandPairs(odd3)).toBe(3);

    // Strip 1 Land (p = 0.25 of pair 1 -> f = 0.25 / 3)
    const landS = even6.circumferenceM * (0.25 / 3);
    const landPos = { ts0: Math.floor(landS / 64), s: landS % 64, u: 0, h: 180 };
    const landEven = resolveOneillStripCorridor(even6, landPos, true, false);
    const landOdd = resolveOneillStripCorridor(odd3, landPos, true, false);
    expect(landEven).toEqual(landOdd);
    expect(landEven.supported).toBe(true);
    expect(landEven.stripKind).toBe('land');
    expect(landEven.stripIndex).toBe(1);
    expect(landEven.stripLabel).toBe('Land Strip 1/3');
    expect(landEven.layoutLabel).toBe('3L+3W');
    expect(landEven.guardStatus).toBe('armed');

    // Strip 2 Glass Window (p = 0.75 of pair 2 -> f = 1.75 / 3)
    const winS = even6.circumferenceM * (1.75 / 3);
    const winPos = { ts0: Math.floor(winS / 64), s: winS % 64, u: 0, h: 180 };
    const winEven = resolveOneillStripCorridor(even6, winPos, true, true);
    const winOdd = resolveOneillStripCorridor(odd3, winPos, true, true);
    expect(winEven).toEqual(winOdd);
    expect(winEven.stripKind).toBe('window');
    expect(winEven.stripIndex).toBe(2);
    expect(winEven.stripLabel).toBe('Glass Window Strip 2/3');
    expect(winEven.guardStatus).toBe('steering');

    // Guard off -> free window flight
    const freeFlight = resolveOneillStripCorridor(even6, winPos, false, false);
    expect(freeFlight.guardStatus).toBe('off');
    expect(freeFlight.guardLabel).toContain('free window flight');

    // Open ring -> unsupported
    const openCorridor = resolveOneillStripCorridor(openSpec, landPos, true, false);
    expect(openCorridor.supported).toBe(false);
    expect(openCorridor.stripKind).toBe('open');
  });

  it('auto-engages fly cruise when clicking an altitude preset or cardinal heading snap from standby', () => {
    const oneill = makeOneillBandedSpec();
    const { app, sent } = makeFakeApp(oneill);
    const ctrl = attachFlightAutopilot(app, {
      doc: undefined,
      win: undefined,
      autoStartLoop: false,
      sampleHeightM: () => 15,
    });

    expect(ctrl.active).toBe(false);
    const targetM = ctrl.setAltitudePreset('vista-650');
    expect(targetM).toBe(650);
    expect(ctrl.active).toBe(true);
    expect(ctrl.altitudePreset).toBe('vista-650');
    expect(sent.some((m) => m.type === 'setMode' && m.mode === 'fly')).toBe(true);

    ctrl.snapHeading('anti-spin');
    expect(ctrl.headingSnap).toBe('anti-spin');
    expect(ctrl.telemetry().targetAglM).toBe(650);

    ctrl.stop();
  });

  it('hardens Escape guards (editable/IME-229/modals/Clean View), <dialog> close sync, padding backdrop clicks, and forced-colors (#2890, #2966)', () => {
    expect(FLIGHT_AUTOPILOT_CSS).toContain('forced-color-adjust: auto');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('ButtonFace');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('ButtonText');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('ButtonBorder');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-pill[data-active="true"]');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-strip-badge[data-strip-kind]');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-guard-text[data-guard-state="steering"]');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-chip:focus-visible');
    const fcStart = FLIGHT_AUTOPILOT_CSS.indexOf('@media (forced-colors: active)');
    expect(fcStart).toBeGreaterThan(-1);
    const fcBlock = FLIGHT_AUTOPILOT_CSS.slice(fcStart);
    expect(fcBlock).not.toMatch(/#[0-9a-f]{3,8}|rgba?\(/i);
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-kbd');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-btn-desc');
    expect(FLIGHT_AUTOPILOT_CSS).toContain('.aw-fa-status');
    expect(FLIGHT_AUTOPILOT_CSS).toContain(':focus-visible');

    const { app } = makeFakeApp(makeOpenRingSpec());
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const docListeners = new Map<string, Set<(ev: unknown) => void>>();
    let cleanView = false;
    let foreignModal: unknown = null;
    let activeEl: unknown = null;
    let pillFocusCount = 0;

    interface FakeEl {
      className: string;
      tagName: string;
      dataset: Record<string, string>;
      attrs: Record<string, string>;
      children: FakeEl[];
      listeners: Map<string, Set<(ev: unknown) => void>>;
      open?: boolean;
      hidden?: boolean;
      style: Record<string, string>;
      type?: string;
      textContent: string;
      setAttribute(k: string, v: string): void;
      removeAttribute(k: string): void;
      append(...nodes: FakeEl[]): void;
      appendChild(node: FakeEl): FakeEl;
      addEventListener(t: string, fn: (ev: unknown) => void): void;
      removeEventListener(t: string, fn: (ev: unknown) => void): void;
      contains(target: unknown): boolean;
      focus(): void;
      showModal?(): void;
      close?(): void;
      remove(): void;
      getBoundingClientRect?(): {
        left: number;
        right: number;
        top: number;
        bottom: number;
        width: number;
        height: number;
      };
    }

    const els: FakeEl[] = [];
    const makeEl = (tag: string): FakeEl => {
      const el: FakeEl = {
        tagName: tag.toUpperCase(),
        className: '',
        dataset: {},
        attrs: {},
        children: [],
        listeners: new Map(),
        style: {},
        textContent: '',
        setAttribute(k, v) {
          el.attrs[k] = v;
        },
        removeAttribute(k) {
          delete el.attrs[k];
        },
        append(...nodes) {
          el.children.push(...nodes);
        },
        appendChild(node) {
          el.children.push(node);
          return node;
        },
        addEventListener(t, fn) {
          let set = el.listeners.get(t);
          if (!set) {
            set = new Set();
            el.listeners.set(t, set);
          }
          set.add(fn);
        },
        removeEventListener(t, fn) {
          el.listeners.get(t)?.delete(fn);
        },
        contains(target) {
          return target === el || el.children.includes(target as FakeEl);
        },
        focus() {
          if (el.className === 'aw-fa-pill') pillFocusCount++;
        },
        remove() {},
      };
      if (tag === 'dialog') {
        el.open = false;
        el.showModal = () => {
          el.open = true;
        };
        el.close = () => {
          el.open = false;
          for (const fn of [...(el.listeners.get('close') ?? [])]) fn({});
        };
        el.getBoundingClientRect = () => ({
          left: 100,
          right: 500,
          top: 100,
          bottom: 400,
          width: 400,
          height: 300,
        });
      }
      els.push(el);
      return el;
    };

    const doc = {
      head: makeEl('head'),
      body: makeEl('body'),
      documentElement: { classList: { contains: (c: string) => cleanView && c === 'aw-clean' } },
      get activeElement() {
        return activeEl;
      },
      getElementById: () => null,
      createElement: (t: string) => makeEl(t),
      querySelector: (sel: string) => {
        if (sel === 'dialog[open]') {
          const own = els.find((e) => e.tagName === 'DIALOG' && e.open);
          return own ?? foreignModal;
        }
        if (sel === '[aria-modal="true"]:not([hidden])') return foreignModal;
        if (sel === '.aw-ui.aw-clean') return cleanView ? {} : null;
        return null;
      },
      querySelectorAll: (sel: string) => {
        const out: unknown[] = [];
        if (sel === 'dialog[open]') {
          for (const e of els) if (e.tagName === 'DIALOG' && e.open) out.push(e);
        }
        if (foreignModal) out.push(foreignModal);
        return out;
      },
      addEventListener: (t: string, fn: (ev: unknown) => void) => {
        let set = docListeners.get(t);
        if (!set) {
          set = new Set();
          docListeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener: (t: string, fn: (ev: unknown) => void) =>
        docListeners.get(t)?.delete(fn),
    } as unknown as Document;

    const win = {
      addEventListener: (t: string, fn: (ev: unknown) => void) => {
        let set = winListeners.get(t);
        if (!set) {
          set = new Set();
          winListeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener: (t: string, fn: (ev: unknown) => void) =>
        winListeners.get(t)?.delete(fn),
    } as unknown as Window;

    const fireWinKey = (ev: Record<string, unknown>) => {
      const preventDefault = vi.fn();
      const stopPropagation = vi.fn();
      for (const fn of [...(winListeners.get('keydown') ?? [])]) {
        fn({ preventDefault, stopPropagation, ...ev });
      }
      return { preventDefault, stopPropagation };
    };

    const ctrl = attachFlightAutopilot(app, {
      win,
      doc,
      autoStartLoop: false,
      sampleHeightM: () => 20,
    });
    const dialog = els.find((e) => e.tagName === 'DIALOG');
    const pill = els.find((e) => e.className === 'aw-fa-pill');
    expect(dialog).toBeDefined();
    expect(pill).toBeDefined();
    if (!dialog || !pill) return;

    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);

    // 1. IME-229, editable target, foreign aria-modal, and Clean View do NOT close dialog on Escape.
    fireWinKey({ code: 'Escape', key: 'Escape', keyCode: 229 });
    expect(ctrl.open).toBe(true);
    activeEl = { tagName: 'INPUT', type: 'text' };
    fireWinKey({ code: 'Escape', key: 'Escape', target: activeEl });
    expect(ctrl.open).toBe(true);
    activeEl = null;
    foreignModal = { id: 'other-modal' };
    fireWinKey({ code: 'Escape', key: 'Escape' });
    expect(ctrl.open).toBe(true);
    foreignModal = null;

    // 2. Padding click inside bounding rect keeps dialog open; outside closes it.
    for (const fn of [...(dialog.listeners.get('click') ?? [])]) {
      fn({ target: dialog, clientX: 108, clientY: 108 });
    }
    expect(ctrl.open).toBe(true);
    for (const fn of [...(dialog.listeners.get('click') ?? [])]) {
      fn({ target: dialog, clientX: 20, clientY: 20 });
    }
    expect(ctrl.open).toBe(false);
    expect(pill.attrs['aria-expanded']).toBe('false');

    // 3. Native dialog.close() syncs open=false, but Clean View suppresses pill focus().
    ctrl.setOpen(true);
    const focusBeforeClean = pillFocusCount;
    cleanView = true;
    dialog.close?.();
    expect(ctrl.open).toBe(false);
    expect(pill.attrs['aria-expanded']).toBe('false');
    expect(pillFocusCount).toBe(focusBeforeClean);

    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    ctrl.stop();
    expect(ctrl.open).toBe(false);
  });
});
