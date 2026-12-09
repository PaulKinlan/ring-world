import { obs } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import biomeScannerFlag, { BIOME_SCANNER_FLAG } from '../flags/biome-scanner.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { timeForT } from '../world.ts';
import { attachBiomeScanner, BIOME_SCANNER_EVENT } from './boot.ts';
import {
  BIOME_SCANNER_TOGGLE_KEY,
  classifyMoistureZone,
  classifySlopeSteepness,
  classifySolarExposure,
  classifyTerrainZone,
  formatFieldScanNote,
  loadScannedSectors,
  MAX_SCANNED_SECTORS,
  recordScannedSector,
  type ScannedSectorEntry,
  saveScannedSectors,
  scanBiomeField,
  shouldIgnoreBiomeScannerHotkey,
} from './scanner.ts';
import { createBiomeScannerUi } from './ui.ts';

class StubDoc extends EventTarget {
  activeElement: Element | null = null;
  openDialog = false;
  ariaModal = false;
  cleanRoot = false;

  readonly documentElement = {
    classList: {
      contains: (c: string) => c === 'aw-clean' && this.cleanRoot,
    },
  };

  querySelector(sel: string): Element | null {
    if (sel === 'dialog[open]' && this.openDialog) return {} as Element;
    if (sel === '[aria-modal="true"]:not([hidden])' && this.ariaModal) return {} as Element;
    return null;
  }
}

function fakeKey(overrides: Partial<KeyboardEvent> = {}): KeyboardEvent {
  let prevented = false;
  return {
    code: BIOME_SCANNER_TOGGLE_KEY,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    altKey: false,
    repeat: false,
    isComposing: false,
    get defaultPrevented() {
      return prevented || Boolean(overrides.defaultPrevented);
    },
    preventDefault() {
      prevented = true;
    },
    target: { tagName: 'BODY', isContentEditable: false } as unknown as EventTarget,
    ...overrides,
  } as unknown as KeyboardEvent;
}

describe('biome-scanner field survey, sector log, #5106 guards & controller', () => {
  it('classifies terrain zones, slope, moisture, solar exposure, and evaluates deterministic scans', () => {
    expect(classifySlopeSteepness(0.02)).toBe('Level');
    expect(classifySlopeSteepness(0.5)).toBe('Steep');
    expect(classifyMoistureZone(0.1)).toBe('Arid');
    expect(classifyMoistureZone(0.65)).toBe('Humid');
    expect(classifySolarExposure(0.95, 0.5)).toBe('Sunlit');
    expect(classifySolarExposure(0.4, 0.5)).toBe('Penumbra');
    expect(classifySolarExposure(0.0, 0.5)).toBe('Arch Eclipse');
    expect(classifySolarExposure(0.0, 0.05)).toBe('Night');

    expect(
      classifyTerrainZone({
        uRatio: 0.85,
        groundM: 500,
        waterLevelM: 0,
        isWaterMaterial: false,
        isSandMaterial: false,
        solarExposure: 'Sunlit',
      }),
    ).toBe('Rimwall Margin');
    expect(
      classifyTerrainZone({
        uRatio: 0.1,
        groundM: 50,
        waterLevelM: 0,
        isWaterMaterial: false,
        isSandMaterial: false,
        solarExposure: 'Arch Eclipse',
      }),
    ).toBe('Arch-Shadow Band');

    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const baseAddr = { ring: spec.name, overrides: {}, flags: [BIOME_SCANNER_FLAG] };
    const pos = { ts0: 2, s: 15, u: 0, h: 100 };
    const tS = timeForT(spec, pos, 0.5);

    const a = scanBiomeField(spec, baseAddr, pos, [0, 0], tS);
    const b = scanBiomeField(spec, baseAddr, pos, [0, 0], tS);
    expect(a).toEqual(b);
    expect(Number.isFinite(a.groundM)).toBe(true);
    expect(Number.isFinite(a.slope)).toBe(true);
    expect(Number.isFinite(a.rainMm)).toBe(true);
    expect(Number.isFinite(a.tempC)).toBe(true);
    expect(a.sector.length).toBeGreaterThan(0);

    // Non-finite inputs fail closed cleanly without NaN propagation.
    const bad = scanBiomeField(
      spec,
      baseAddr,
      { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NaN, h: Number.NaN },
      [Number.NaN, Number.NaN],
      Number.NaN,
    );
    expect(Number.isFinite(bad.groundM)).toBe(true);
    expect(Number.isFinite(bad.slope)).toBe(true);

    // Rimwall edge classifies cleanly as Rimwall Margin.
    const rim = scanBiomeField(
      spec,
      baseAddr,
      { ts0: 2, s: 15, u: spec.widthM * 0.45, h: 1200 },
      [0, 0],
      tS,
    );
    expect(rim.zone).toBe('Rimwall Margin');
    expect(formatFieldScanNote(rim, 'https://arcward.app')).toContain('Sector ');
  });

  it('deduplicates unique scanned sectors up to cap 64 and isolates storage errors', () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const baseAddr = { ring: spec.name, overrides: {}, flags: [BIOME_SCANNER_FLAG] };
    const scan = scanBiomeField(spec, baseAddr, { ts0: 0, s: 0, u: 0, h: 50 }, [0, 0], 0);

    let log: readonly ScannedSectorEntry[] = [];
    for (let i = 0; i < MAX_SCANNED_SECTORS + 8; i++) {
      log = recordScannedSector(log, { ...scan, sector: `S-${i}` });
    }
    expect(log).toHaveLength(MAX_SCANNED_SECTORS);
    expect(log[0]?.sector).toBe(`S-${MAX_SCANNED_SECTORS + 7}`);

    // Re-scanning an existing sector moves it to the top without duplicating count.
    log = recordScannedSector(log, { ...scan, sector: log[10]?.sector ?? 'S-10' });
    expect(log).toHaveLength(MAX_SCANNED_SECTORS);

    const backing = new Map<string, string>();
    const storage = {
      getItem: (k: string) => backing.get(k) ?? null,
      setItem: (k: string, v: string) => {
        backing.set(k, v);
      },
    };
    expect(saveScannedSectors(spec.name, log, storage)).toBe(true);
    expect(loadScannedSectors(spec.name, storage)).toHaveLength(MAX_SCANNED_SECTORS);

    expect(
      saveScannedSectors(spec.name, log, {
        getItem: () => null,
        setItem: () => {
          throw new Error('quota exceeded');
        },
      }),
    ).toBe(false);
    expect(
      loadScannedSectors(spec.name, {
        getItem: () => '[{broken json',
        setItem: () => {},
      }),
    ).toEqual([]);
  });

  it('guards Shift+J against isComposing, Shadow DOM targets, aria-modal, and .aw-clean (#5106)', () => {
    const doc = new StubDoc();
    const asDoc = doc as unknown as Document;

    expect(shouldIgnoreBiomeScannerHotkey(null, null)).toBe(true);
    expect(shouldIgnoreBiomeScannerHotkey(fakeKey(), asDoc)).toBe(false);
    expect(shouldIgnoreBiomeScannerHotkey(fakeKey({ isComposing: true }), asDoc)).toBe(true);
    expect(
      shouldIgnoreBiomeScannerHotkey(
        fakeKey({
          composedPath: () => [
            { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget,
          ],
        }),
        asDoc,
      ),
    ).toBe(true);

    doc.ariaModal = true;
    expect(shouldIgnoreBiomeScannerHotkey(fakeKey(), asDoc)).toBe(true);
    doc.ariaModal = false;

    doc.cleanRoot = true;
    expect(shouldIgnoreBiomeScannerHotkey(fakeKey(), asDoc)).toBe(true);
  });

  it('toggles and logs unique sectors via Shift+J, handles ring swaps & stop(), and registers flag', async () => {
    const { spec } = ringSpecFromName('amber-reach', { ringClass: 'small' });
    const alt = ringSpecFromName('kulnon-berosrus', { ringClass: 'great' }).spec;
    const pos = { ts0: 1, s: 20, u: 0, h: 60 };
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      spec,
      address: { ring: spec.name, overrides: {}, flags: [BIOME_SCANNER_FLAG] },
      flags: [BIOME_SCANNER_FLAG],
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'walk' as const }),
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const doc = new StubDoc();
    const win = Object.assign(new EventTarget(), {
      location: { origin: 'https://arcward.app' },
    });
    const events: unknown[] = [];
    doc.addEventListener(BIOME_SCANNER_EVENT, (ev) => {
      events.push((ev as CustomEvent).detail);
    });

    const obsSpy = vi.spyOn(obs, 'event').mockImplementation(() => {
      throw new Error('obs failure');
    });

    const store = new Map<string, string>();
    try {
      const ctrl = attachBiomeScanner(app, {
        doc: doc as unknown as Document,
        win: win as unknown as Window,
        mountUi: false,
        storage: {
          getItem: (k) => store.get(k) ?? null,
          setItem: (k, v) => {
            store.set(k, v);
          },
        },
        copyText: async () => {
          throw new Error('clipboard denied');
        },
      });

      expect(ctrl.snapshot.open).toBe(false);
      expect(ctrl.snapshot.scan).not.toBeNull();

      win.dispatchEvent(
        Object.assign(new Event('keydown'), {
          code: BIOME_SCANNER_TOGGLE_KEY,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          altKey: false,
          repeat: false,
          isComposing: false,
        }),
      );
      expect(ctrl.snapshot.open).toBe(true);
      expect(ctrl.snapshot.log).toHaveLength(1);

      const note = await ctrl.copyFieldNote();
      expect(note).toContain('https://arcward.app/r/');

      for (const cb of ringListeners) {
        cb({
          spec: alt,
          address: { ring: alt.name, overrides: {}, flags: [BIOME_SCANNER_FLAG] },
          spawn: pos,
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
          fromClass: 'small',
          toClass: 'great',
          keepView: false,
        });
      }
      expect(ctrl.snapshot.scan).not.toBeNull();
      expect(events.length).toBeGreaterThan(1);

      ctrl.stop();
      ctrl.stop();
      expect(ringListeners.size).toBe(0);
    } finally {
      obsSpy.mockRestore();
    }

    expect(SKELETON_DEFAULT_FLAGS).not.toContain(BIOME_SCANNER_FLAG);
    expect(allFlags().some((f) => f.name === BIOME_SCANNER_FLAG)).toBe(true);
    expect(biomeScannerFlag.configure).toBeUndefined();
  });

  it('isolates keydown propagation on mounted UI container except Escape and Shift+J', () => {
    const createNode = () => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Array<(ev: unknown) => void>>();
      const node = {
        hidden: false,
        textContent: '',
        setAttribute(k: string, v: string) {
          attrs.set(k, v);
        },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        append() {},
        appendChild() {},
        replaceChildren() {},
        remove() {},
        addEventListener(t: string, fn: (ev: unknown) => void) {
          const arr = listeners.get(t) ?? [];
          arr.push(fn);
          listeners.set(t, arr);
        },
        removeEventListener(t: string, fn: (ev: unknown) => void) {
          listeners.set(
            t,
            (listeners.get(t) ?? []).filter((f) => f !== fn),
          );
        },
        dispatchKey(ev: unknown) {
          for (const fn of listeners.get('keydown') ?? []) fn(ev);
        },
      };
      return node;
    };
    const rootRef: { current?: ReturnType<typeof createNode> } = {};
    const body = {
      appendChild(node: ReturnType<typeof createNode>) {
        rootRef.current = node;
      },
    };
    const stubDoc = {
      head: { appendChild() {} },
      body,
      createElement: () => createNode(),
    } as unknown as Document;

    const ui = createBiomeScannerUi(stubDoc, {
      onToggleOpen() {},
      onScanHere() {},
      onCopyNote() {},
    });
    const root = rootRef.current;
    expect(root).toBeDefined();

    let spaceStopped = false;
    root?.dispatchKey({
      code: 'Space',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        spaceStopped = true;
      },
    });
    expect(spaceStopped).toBe(true);

    let shiftJStopped = false;
    root?.dispatchKey({
      code: BIOME_SCANNER_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        shiftJStopped = true;
      },
    });
    expect(shiftJStopped).toBe(false);

    let escapeStopped = false;
    root?.dispatchKey({
      code: 'Escape',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        escapeStopped = true;
      },
    });
    expect(escapeStopped).toBe(false);

    ui.dispose();
  });
});
