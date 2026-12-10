// Unit & integration tests for `?flags=starship-hangar` Arcward Starship Hangar & Orbital Flight Deck (#3112).
import { parseAddress } from '@arcward/address';
import {
  absS,
  type CraftTier,
  type MainToSim,
  PROTOCOL_VERSION,
  type RingSpec,
} from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { FLIGHT_OVERDRIVE_EVENT, type FlightOverdriveHudDetail } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  clearCraftTelemetry,
  publishCraftTelemetry,
  registerCraftBridge,
} from '../craft/bridge.ts';
import starshipHangarFlag, { STARSHIP_HANGAR_FLAG } from '../flags/starship-hangar.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachStarshipHangar, STARSHIP_HANGAR_CSS } from './boot.ts';
import {
  buildHangarBookmarks,
  classifyMachRegime,
  computeHangarTelemetry,
  filterHangarBookmarks,
  formatMachLabel,
  formatOverdriveLabel,
  HANGAR_CRAFT_OPTIONS,
  hasForeignModalDialog,
  isHangarCleanViewActive,
  MAX_HANGAR_LABEL_CHARS,
  MAX_HANGAR_OPTION_B_PAIRS,
  resolveHangarOptionBBandPairs,
  sanitizeHangarLabel,
  shouldToggleStarshipHangarHotkey,
} from './model.ts';
import { STARSHIP_HANGAR_HOTKEY_CODE } from './types.ts';

function makeOpenSpec(): RingSpec {
  return ringSpecFromName('solaris-arch', { ringClass: 'bishop' }).spec;
}

function makeBandedCylinderSpec(): RingSpec {
  return ringSpecFromName('solaris-cyl', {
    ...cylinderPresets.islandThree,
    bands: 6,
  }).spec;
}

function makeFakeApp(spec: RingSpec) {
  const sentSim: MainToSim[] = [];
  const ringListeners = new Set<(next: { spec: RingSpec; address: App['address'] }) => void>();
  const app = {
    spec,
    flags: [STARSHIP_HANGAR_FLAG],
    address: {
      ring: spec.name,
      shared: false,
      overrides: {},
      flags: [STARSHIP_HANGAR_FLAG],
    },
    sim: {
      send: vi.fn((msg: MainToSim) => {
        sentSim.push(msg);
      }),
    },
    render: { send: vi.fn() },
    readLiveView: vi.fn(() => ({
      tick: 1,
      pos: { ts0: 0, s: 400, u: 0, h: 420 },
      look: [0, 0] as const,
    })),
    readCurrentView: vi.fn(() => ({
      pos: { ts0: 0, s: 400, u: 0, h: 420 },
      look: [0, 0] as [number, number],
      timeS: 100,
      mode: 'fly' as const,
    })),
    onRingChange: vi.fn((fn: (next: { spec: RingSpec; address: App['address'] }) => void) => {
      ringListeners.add(fn);
      return () => {
        ringListeners.delete(fn);
      };
    }),
    exitPointerLock: vi.fn(),
  } as unknown as App;

  return { app, sentSim, ringListeners };
}

describe('starship-hangar (?flags=starship-hangar, #3112)', () => {
  it('auto-discovers behind ?flags=starship-hangar and stays strictly off on bare /', () => {
    const flags = allFlags();
    const entry = flags.find((f) => f.name === STARSHIP_HANGAR_FLAG);
    expect(entry).toBeDefined();
    expect(entry).toBe(starshipHangarFlag);
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(STARSHIP_HANGAR_FLAG);
  });

  it('computes Mach-cone & boost-overdrive telemetry across subsonic, supersonic, hypersonic, thermal vent & vacuum', () => {
    expect(HANGAR_CRAFT_OPTIONS.map((o) => o.tier)).toEqual(['none', 'suit', 'flycycle', 'ship']);
    expect(HANGAR_CRAFT_OPTIONS.map((o) => o.label)).toEqual([
      'Foot',
      'Wing-Suit',
      'Flycycle',
      'Starship',
    ]);

    const openSpec = makeOpenSpec();
    const subsonic = computeHangarTelemetry({
      selectedTier: 'flycycle',
      craft: {
        tier: 'flycycle',
        mounted: true,
        speedMps: 180,
        velS: 180,
        velU: 0,
        velH: 0,
        altAglM: 120,
        energy: 0.82,
        boostActive: false,
        overWater: false,
        grounded: false,
        airDensity: 1,
        effectiveG: 1.05,
        rollRad: 0,
        reducedMotion: false,
      },
      spec: openSpec,
    });
    expect(subsonic.machRegime).toBe('subsonic');
    expect(subsonic.machConeActive).toBe(false);
    expect(subsonic.overdriveTier).toBe(0);
    expect(formatMachLabel(subsonic.machNumber, subsonic.machRegime)).toContain('Sub');

    const supersonicOverdrive: FlightOverdriveHudDetail = {
      active: true,
      visible: true,
      tier: 'ship',
      speedMps: 680,
      machRatio: 2.0,
      overdriveTier: 3,
      heat: 0.72,
      energy: 0.45,
      overheated: false,
      ventProgress: 0,
      boostEffective: true,
      shockPulse: 0.85,
      activeManeuver: 'none',
      gLoad: 3.4,
      evadeActive: false,
      canyonSkimming: false,
      comboMultiplier: 2,
      comboScore: 1200,
      bestScore: 1200,
      comboTimerFrac: 0.6,
      lastComboEvent: null,
      reducedMotion: false,
    };
    const cone = computeHangarTelemetry({
      selectedTier: 'ship',
      overdrive: supersonicOverdrive,
      spec: openSpec,
    });
    expect(cone.source).toBe('live-overdrive');
    expect(cone.machRegime).toBe('mach-cone');
    expect(cone.machConeActive).toBe(true);
    expect(cone.overdriveTier).toBe(3);
    expect(formatOverdriveLabel(cone)).toBe('Overdrive T3');

    const vented = computeHangarTelemetry({
      selectedTier: 'ship',
      overdrive: { ...supersonicOverdrive, overheated: true, boostEffective: false },
      spec: openSpec,
    });
    expect(formatOverdriveLabel(vented)).toBe('Thermal Vent');

    // Airless vacuum never activates an acoustic Mach cone.
    const vacuumSpec: RingSpec = {
      ...openSpec,
      atmosphere: { ...openSpec.atmosphere, density: 0 },
    };
    const vac = computeHangarTelemetry({
      selectedTier: 'ship',
      overdrive: { ...supersonicOverdrive, speedMps: 4500, machRatio: 12 },
      spec: vacuumSpec,
    });
    expect(vac.machRegime).toBe('vacuum');
    expect(vac.machConeActive).toBe(false);
    expect(vac.machNumber).toBe(0);
    expect(formatMachLabel(vac.machNumber, vac.machRegime)).toBe('Vacuum');
    expect(classifyMachRegime(6.2, 1.0)).toBe('hypersonic');
  });

  it('builds deterministic orbital-gate, shade-square, and rim-spire bookmarks with canonical /r/ & /w/ URLs and safe cylinder strips', () => {
    const openSpec = makeOpenSpec();
    const bms = buildHangarBookmarks(openSpec, {
      ring: openSpec.name,
      shared: false,
      overrides: {},
      flags: [],
    });
    expect(bms.length).toBe(6);
    expect(filterHangarBookmarks(bms, 'orbital-gate', '').length).toBe(2);
    expect(filterHangarBookmarks(bms, 'shade-square', '').length).toBe(2);
    expect(filterHangarBookmarks(bms, 'rim-spire', '').length).toBe(2);
    expect(filterHangarBookmarks(bms, 'all', 'zenith').length).toBe(1);

    for (const bm of bms) {
      expect(bm.untouchedUrl.startsWith('/r/')).toBe(true);
      expect(bm.sharedUrl.startsWith('/w/')).toBe(true);
      expect(bm.untouchedUrl).toContain(STARSHIP_HANGAR_FLAG);
      expect(bm.sharedUrl).toContain(STARSHIP_HANGAR_FLAG);
      const parsedR = parseAddress(bm.untouchedUrl);
      const parsedW = parseAddress(bm.sharedUrl);
      expect('error' in parsedR).toBe(false);
      expect('error' in parsedW).toBe(false);
      if (!('error' in parsedR) && !('error' in parsedW)) {
        expect(parsedR.shared).not.toBe(true);
        expect(parsedW.shared).toBe(true);
        expect(parsedR.ring).toBe(openSpec.name);
        expect(parsedW.ring).toBe(openSpec.name);
      }
    }

    // Banded habitat cylinder (6 bands = 3 land / 3 window pairs): every bookmark sits on an even land strip.
    const cylSpec = makeBandedCylinderSpec();
    const cylBms = buildHangarBookmarks(cylSpec, {
      ring: cylSpec.name,
      shared: false,
      overrides: {},
      flags: [],
    });
    const stripLen = cylSpec.circumferenceM / 6;
    for (const bm of cylBms) {
      const sM = absS(bm.pos);
      const stripIdx = Math.floor(sM / stripLen) % 6;
      expect(stripIdx % 2).toBe(0);
      expect(bm.altitudeM).toBeLessThanOrEqual(cylSpec.radiusM * 0.72 + 1);
    }
  });

  it('guards Alt+Shift+; against bare Semicolon, modifiers, repeats, IME 229, editable/Shadow DOM targets, Clean View & foreign modals', () => {
    const baseDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      querySelector: () => null,
      querySelectorAll: () => [],
    } as unknown as Document;

    const valid = {
      code: STARSHIP_HANGAR_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      keyCode: 186,
      defaultPrevented: false,
      target: null,
    };
    expect(shouldToggleStarshipHangarHotkey(valid, baseDoc)).toBe(true);
    // Bare Semicolon must NEVER open the hangar deck.
    expect(
      shouldToggleStarshipHangarHotkey({ ...valid, altKey: false, shiftKey: false }, baseDoc),
    ).toBe(false);
    // Alt+Shift+H (owned by spin-horizon) must NEVER open the hangar deck.
    expect(shouldToggleStarshipHangarHotkey({ ...valid, code: 'KeyH' }, baseDoc)).toBe(false);
    expect(shouldToggleStarshipHangarHotkey({ ...valid, ctrlKey: true }, baseDoc)).toBe(false);
    expect(shouldToggleStarshipHangarHotkey({ ...valid, repeat: true }, baseDoc)).toBe(false);
    expect(shouldToggleStarshipHangarHotkey({ ...valid, isComposing: true }, baseDoc)).toBe(false);
    expect(shouldToggleStarshipHangarHotkey({ ...valid, keyCode: 229 }, baseDoc)).toBe(false);

    // Shadow DOM editable input blocks hotkey.
    expect(
      shouldToggleStarshipHangarHotkey(
        {
          ...valid,
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'search' }],
        } as unknown as KeyboardEvent,
        baseDoc,
      ),
    ).toBe(false);

    // Clean View blocks hotkey.
    const cleanDoc = {
      ...baseDoc,
      documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(shouldToggleStarshipHangarHotkey(valid, cleanDoc)).toBe(false);

    // Foreign modal dialog blocks, while own dialog allows toggling closed.
    const ownDlg = { tagName: 'DIALOG' } as unknown as Element;
    const otherDlg = { tagName: 'DIALOG' } as unknown as Element;
    const foreignModalDoc = {
      ...baseDoc,
      querySelectorAll: () => [otherDlg],
      querySelector: (sel: string) => (sel === 'dialog[open]' ? otherDlg : null),
    } as unknown as Document;
    expect(shouldToggleStarshipHangarHotkey(valid, foreignModalDoc, ownDlg)).toBe(false);

    const ownModalDoc = {
      ...baseDoc,
      querySelectorAll: () => [ownDlg],
      querySelector: (sel: string) => (sel === 'dialog[open]' ? ownDlg : null),
    } as unknown as Document;
    expect(shouldToggleStarshipHangarHotkey(valid, ownModalDoc, ownDlg)).toBe(true);
  });

  it('enforces #5106 CSS hygiene, left-rail non-overlap dock, :has() yield, Clean View hiding, and forced-colors specificity parity', () => {
    expect(STARSHIP_HANGAR_CSS).not.toContain('!important');
    expect(STARSHIP_HANGAR_CSS).not.toContain('.aw-ui[hidden]');
    expect(STARSHIP_HANGAR_CSS).toContain('left: 14px;');
    expect(STARSHIP_HANGAR_CSS).toContain('top: 204px;');
    expect(STARSHIP_HANGAR_CSS).toContain(
      'body:has(.aw-sky-patrol-hud:not([hidden])) .aw-hangar-host',
    );
    expect(STARSHIP_HANGAR_CSS).toContain(
      'body:has(.aw-p-ring-picker:not([hidden]) > .aw-body:not([hidden])) .aw-hangar-host',
    );
    expect(STARSHIP_HANGAR_CSS).toContain(
      'body:has(.aw-p-controls-hint:not([hidden])) .aw-hangar-host',
    );
    expect(STARSHIP_HANGAR_CSS).toContain(
      'body:has(.aw-p-ring-picker:not([hidden]) [data-tour="bar"]:not([hidden])) .aw-hangar-host',
    );
    expect(STARSHIP_HANGAR_CSS).toContain(
      'body:has(.aw-p-ring-picker:not([hidden]) [data-orrery="panel"]:not([hidden])) .aw-hangar-host',
    );
    expect(STARSHIP_HANGAR_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-hangar-host');

    const fcIdx = STARSHIP_HANGAR_CSS.indexOf('@media (forced-colors: active)');
    expect(fcIdx).toBeGreaterThan(-1);
    const fcBlock = STARSHIP_HANGAR_CSS.slice(fcIdx);
    for (const token of [
      'forced-color-adjust: auto',
      'Canvas',
      'CanvasText',
      'Field',
      'FieldText',
      '::placeholder',
      'GrayText',
      'ButtonFace',
      'ButtonText',
      'Highlight',
      'HighlightText',
      '.aw-hangar-btn:hover',
      '.aw-hangar-btn-primary:hover',
      'button.aw-hangar-craft-btn:hover',
      'button.aw-hangar-craft-btn[aria-pressed="true"]:hover',
      'button.aw-hangar-filter-btn[aria-pressed="true"]:hover',
      '.aw-hangar-btn:disabled',
      '.aw-hangar-btn[disabled]',
      ':focus-visible',
    ]) {
      expect(fcBlock).toContain(token);
    }
  });

  it('wires craft tier selection, live telemetry updates, bookmark jumps, URL copy, and idempotent stop() headlessly', async () => {
    const spec = makeOpenSpec();
    const { app, sentSim } = makeFakeApp(spec);
    const bridgeTiers: CraftTier[] = [];
    const unreg = registerCraftBridge(app, {
      setCraftTier: (t) => bridgeTiers.push(t),
      setCraftReducedMotion: vi.fn(),
    });
    const copied: string[] = [];

    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const fakeWin = {
      addEventListener: vi.fn((type: string, fn: (ev: Event) => void) => {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      }),
      removeEventListener: vi.fn((type: string, fn: (ev: Event) => void) => {
        winListeners.get(type)?.delete(fn);
      }),
      dispatchEvent: vi.fn(),
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
    } as unknown as Window;

    const ctrl = attachStarshipHangar(app, {
      doc: undefined,
      win: fakeWin,
      copyText: (text) => {
        copied.push(text);
      },
    });
    expect(ctrl.collapsed).toBe(true);

    ctrl.selectCraftTier('flycycle');
    expect(ctrl.selectedTier).toBe('flycycle');
    expect(bridgeTiers).toEqual(['flycycle']);
    expect(sentSim).toContainEqual({
      v: PROTOCOL_VERSION,
      type: 'setCraftTier',
      tier: 'flycycle',
    });

    publishCraftTelemetry(app, {
      tier: 'ship',
      mounted: true,
      speedMps: 480,
      velS: 480,
      velU: 0,
      velH: 0,
      altAglM: 1200,
      energy: 0.74,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1.6,
      rollRad: 0,
      reducedMotion: false,
    });
    expect(ctrl.selectedTier).toBe('ship');
    expect(ctrl.telemetry.machConeActive).toBe(true);

    // Live overdrive event stream updates thermal/overdrive telemetry.
    const odListeners = winListeners.get(FLIGHT_OVERDRIVE_EVENT);
    expect(odListeners?.size).toBe(1);
    for (const fn of odListeners ?? []) {
      fn({
        detail: {
          active: true,
          visible: true,
          tier: 'ship',
          speedMps: 820,
          machRatio: 2.41,
          overdriveTier: 3,
          heat: 0.65,
          energy: 0.52,
          overheated: false,
          ventProgress: 0,
          boostEffective: true,
          shockPulse: 0.9,
          activeManeuver: 'none',
          gLoad: 2.9,
          evadeActive: false,
          canyonSkimming: false,
          comboMultiplier: 3,
          comboScore: 2400,
          bestScore: 2400,
          comboTimerFrac: 0.8,
          lastComboEvent: null,
          reducedMotion: false,
        },
      } as unknown as Event);
    }
    expect(ctrl.telemetry.overdriveTier).toBe(3);
    expect(ctrl.telemetry.machNumber).toBeCloseTo(2.41, 2);

    const jumped = ctrl.jumpToBookmark('orbital-gate-zenith');
    expect(jumped).toBe(true);
    expect(sentSim.some((m) => m.type === 'teleport')).toBe(true);

    const urlW = await ctrl.copyBookmarkUrl('orbital-gate-zenith', 'shared');
    expect(urlW?.startsWith('/w/')).toBe(true);
    expect(copied[0]).toBe(urlW);

    ctrl.stop();
    ctrl.stop();
    clearCraftTelemetry(app);
    unreg();
  });

  it('v2: normalizes defaulted Option B & 12-pair cap, sanitizes labels, checks querySelectorAll foreign ARIA modals & body.aw-clean, guards prototype overdrive events, isolates faults & orders mobile/caption CSS', async () => {
    // 1) Option B pair normalization (defaulted oneill-banded-v1, odd bands, 12-pair cap, Option A)
    const banded = makeBandedCylinderSpec();
    const defaultedBanded: RingSpec = {
      ...banded,
      bands: undefined,
      generator: ' ONEILL-BANDED-V1 ',
    };
    const optionA: RingSpec = { ...banded, bands: 1, generator: 'oneill-habitat-v1' };
    expect(resolveHangarOptionBBandPairs(banded)).toBe(3);
    expect(resolveHangarOptionBBandPairs(defaultedBanded)).toBe(3);
    expect(resolveHangarOptionBBandPairs({ ...banded, bands: 3 })).toBe(3);
    expect(resolveHangarOptionBBandPairs({ ...banded, bands: 1e9 })).toBe(
      MAX_HANGAR_OPTION_B_PAIRS,
    );
    expect(resolveHangarOptionBBandPairs(optionA)).toBe(0);

    // Defaulted Option B bookmarks land strictly on even (land) strips
    const defaultedBms = buildHangarBookmarks(defaultedBanded);
    const stripLen = defaultedBanded.circumferenceM / 6;
    for (const bm of defaultedBms) {
      const s = absS(bm.pos);
      const stripIdx = Math.floor(s / stripLen) % 6;
      expect(stripIdx % 2).toBe(0);
    }

    // 2) Label control-char stripping & length cap
    const hasCtrl = (s: string) => {
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        if ((c >= 0 && c <= 0x1f) || (c >= 0x7f && c <= 0x9f)) return true;
      }
      return false;
    };
    const dirtyName = `solaris\u0000\u001b[31m\n-${'a'.repeat(180)}`;
    const cleaned = sanitizeHangarLabel(dirtyName);
    expect(hasCtrl(cleaned)).toBe(false);
    expect(cleaned.length).toBeLessThanOrEqual(MAX_HANGAR_LABEL_CHARS);

    // 3) hasForeignModalDialog checks ALL [aria-modal="true"] even when ownDialog appears first;
    //    isHangarCleanViewActive checks body.aw-clean.
    const ownDlg = {} as Element;
    const otherAriaModal = {} as Element;
    const modalDoc = {
      activeElement: null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
      querySelectorAll: (sel: string) =>
        sel.includes('aria-modal') ? [ownDlg, otherAriaModal] : [],
      querySelector: (sel: string) => (sel.includes('aria-modal') ? ownDlg : null),
    };
    expect(hasForeignModalDialog(modalDoc as unknown as Document, ownDlg)).toBe(true);
    expect(isHangarCleanViewActive(modalDoc as unknown as Document)).toBe(true);
    expect(
      shouldToggleStarshipHangarHotkey(
        { code: STARSHIP_HANGAR_HOTKEY_CODE, altKey: true, shiftKey: true },
        modalDoc as unknown as Document,
        ownDlg,
      ),
    ).toBe(false);

    // 4) Prototype-inherited overdrive event ignored; throwing readCurrentView & onRingChange unsub isolated
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const fakeWin = {
      addEventListener: (type: string, fn: (ev: Event) => void) => {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: Event) => void) => {
        winListeners.get(type)?.delete(fn);
      },
      dispatchEvent: vi.fn(),
      setInterval: vi.fn(() => 1),
      clearInterval: vi.fn(),
    } as unknown as Window;

    const faultApp = {
      spec: defaultedBanded,
      flags: [STARSHIP_HANGAR_FLAG],
      readCurrentView: () => {
        throw new Error('camera fault');
      },
      onRingChange: () => () => {
        throw new Error('unsub fault');
      },
    } as unknown as App;

    const ctrl = attachStarshipHangar(faultApp, {
      doc: undefined,
      win: fakeWin,
      copyText: async () => {
        await Promise.resolve();
      },
    });
    expect(ctrl.telemetry.altAglM).toBe(0);

    // Prototype-inherited overdrive detail must NOT update telemetry
    const protoDetail = Object.create({
      active: true,
      tier: 'flycycle',
      speedMps: 999,
      machRatio: 3.1,
      overdriveTier: 3,
    });
    for (const fn of winListeners.get(FLIGHT_OVERDRIVE_EVENT) ?? []) {
      fn({ detail: protoDetail } as unknown as Event);
    }
    expect(ctrl.telemetry.source).not.toBe('live-overdrive');
    expect(ctrl.telemetry.overdriveTier).toBe(0);

    // Post-stop copyBookmarkUrl returns null cleanly without throwing
    const pendingCopy = ctrl.copyBookmarkUrl('orbital-gate-zenith', 'untouched');
    expect(() => ctrl.stop()).not.toThrow();
    expect(await pendingCopy).toBeNull();

    // 5) CSS cascade order, dvh, mobile 36px touch targets, caption/toast yield & Clean View
    const searchIdx = STARSHIP_HANGAR_CSS.indexOf(
      'dialog.aw-hangar-dialog input.aw-hangar-search {',
    );
    const mobileIdx = STARSHIP_HANGAR_CSS.indexOf('@media (max-width: 600px)');
    const captionIdx = STARSHIP_HANGAR_CSS.indexOf(
      ':where(body:has(.aw-p-audio-captions:not([hidden])), body:has(.aw-toast.aw-show)) dialog.aw-hangar-dialog',
    );
    const forcedIdx = STARSHIP_HANGAR_CSS.indexOf('@media (forced-colors: active)');
    expect(searchIdx).toBeGreaterThan(-1);
    expect(mobileIdx).toBeGreaterThan(searchIdx);
    expect(captionIdx).toBeGreaterThan(mobileIdx);
    expect(forcedIdx).toBeGreaterThan(captionIdx);
    expect(STARSHIP_HANGAR_CSS).toContain('max-height: calc(100dvh - 36px);');
    expect(STARSHIP_HANGAR_CSS).toContain('min-height: 36px;');
    expect(STARSHIP_HANGAR_CSS).toContain('body.aw-clean .aw-hangar-host');
    expect(STARSHIP_HANGAR_CSS).toContain('body.aw-clean dialog.aw-hangar-dialog');
    expect(STARSHIP_HANGAR_CSS).toContain('overflow-wrap: anywhere;');
    expect(STARSHIP_HANGAR_CSS).not.toContain('!important');
  });
});
