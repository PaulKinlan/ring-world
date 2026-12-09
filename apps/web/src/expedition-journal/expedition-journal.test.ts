// Deterministic Node tests for `?flags=expedition-journal` (#3540).
import type { RingSpec } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import expeditionJournalFlag, { EXPEDITION_JOURNAL_FLAG } from '../flags/expedition-journal.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachExpeditionJournal, EXPEDITION_JOURNAL_CSS } from './boot.ts';
import {
  computeCylinderGravityG,
  createEmptyExpeditionRecord,
  EXPEDITION_JOURNAL_EVENT,
  EXPEDITION_JOURNAL_STORAGE_KEY,
  EXPEDITION_MILESTONES,
  formatDistanceMetric,
  formatDurationMetric,
  formatExpeditionTravelogue,
  isTwilightDayFraction,
  loadJournalStore,
  MAX_TELEPORT_STEP_M,
  mergeExpeditionRecords,
  ringJournalKey,
  saveJournalStore,
  shouldIgnoreExpeditionJournalHotkey,
  stepExpeditionRecord,
} from './model.ts';

function makeRingSpec(over: Partial<RingSpec> = {}): RingSpec {
  const { spec } = ringSpecFromName('amber-hollow', { ringClass: 'tuned' });
  return { ...spec, ...over };
}

function makeMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(k: string) {
      return map.get(k) ?? null;
    },
    key(i: number) {
      return Array.from(map.keys())[i] ?? null;
    },
    removeItem(k: string) {
      map.delete(k);
    },
    setItem(k: string, v: string) {
      map.set(k, v);
    },
  };
}

describe('expedition-journal (?flags=expedition-journal, #3540)', () => {
  it('stays opt-in off bare `/` defaults and registers cleanly in allFlags()', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(EXPEDITION_JOURNAL_FLAG);
    expect(expeditionJournalFlag.name).toBe(EXPEDITION_JOURNAL_FLAG);
    expect(allFlags().some((f) => f.name === EXPEDITION_JOURNAL_FLAG)).toBe(true);
    expect(EXPEDITION_MILESTONES.length).toBe(8);
    expect(formatDistanceMetric(450)).toBe('450 m');
    expect(formatDistanceMetric(1250)).toBe('1.25 km');
    expect(formatDurationMetric(125)).toBe('2m 5s');
    expect(isTwilightDayFraction(0.24)).toBe(true);
    expect(isTwilightDayFraction(0.5)).toBe(false);
  });

  it('tracks wrap-safe deltaPosS walk/flight distances, guards >500m teleports, computes O’Neill min g(h) & unlocks milestones', () => {
    const cylSpec = makeRingSpec({
      ends: 'caps',
      bands: 6,
      radiusM: 3200,
      circumferenceM: 20480,
      widthM: 32000,
      gravityG: 1.0,
    });
    expect(computeCylinderGravityG(cylSpec, 0)).toBeCloseTo(1.0, 4);
    expect(computeCylinderGravityG(cylSpec, 2400)).toBeCloseTo(0.25, 4);
    expect(computeCylinderGravityG(makeRingSpec({ ends: 'rim' }), 500)).toBeNull();

    let rec = createEmptyExpeditionRecord();
    // Wrap-safe walk step crossing s = 0 / C boundary (20475 -> 15 = +20 m)
    const step1 = stepExpeditionRecord(rec, {
      spec: cylSpec,
      prevPos: { ts0: 0, s: 20475, u: 0, h: 3 },
      pos: { ts0: 0, s: 15, u: 0, h: 3 },
      mode: 'walk',
      dtS: 2,
      timeS: 0,
      nowMs: 1000,
    });
    rec = step1.next;
    expect(rec.walkDistanceM).toBeCloseTo(20, 2);
    expect(rec.peakSpeedMps).toBeCloseTo(10, 2);
    expect(step1.newlyUnlocked).toContain('first-steps');
    expect(step1.newlyUnlocked).toContain('coastal-shore');

    // Teleport > 500 m must NOT inflate walk/flight distance or peak speed
    const teleportStep = stepExpeditionRecord(rec, {
      spec: cylSpec,
      prevPos: { ts0: 0, s: 15, u: 0, h: 3 },
      pos: { ts0: 0, s: 15 + MAX_TELEPORT_STEP_M + 200, u: 0, h: 3 },
      mode: 'walk',
      dtS: 0.25,
      timeS: 0,
      nowMs: 1250,
    });
    rec = teleportStep.next;
    expect(rec.walkDistanceM).toBeCloseTo(20, 2);
    expect(rec.peakSpeedMps).toBeCloseTo(10, 2);

    // High-altitude O'Neill flight into microgravity (< 0.5 g) above 2 km
    const flyStep = stepExpeditionRecord(rec, {
      spec: cylSpec,
      prevPos: { ts0: 0, s: 1000, u: 0, h: 2400 },
      pos: { ts0: 0, s: 1200, u: 0, h: 2400 },
      mode: 'fly',
      dtS: 2,
      timeS: 0,
      nowMs: 3250,
    });
    rec = flyStep.next;
    expect(rec.flightDistanceM).toBeCloseTo(200, 2);
    expect(rec.peakAltitudeM).toBe(2400);
    expect(rec.minGravityG).toBeCloseTo(0.25, 3);
    expect(flyStep.newlyUnlocked).toContain('took-flight');
    expect(flyStep.newlyUnlocked).toContain('high-altitude');
    expect(flyStep.newlyUnlocked).toContain('oneill-microgravity');

    // Shareable Markdown travelogue includes all metrics + deep-link URL
    const md = formatExpeditionTravelogue({
      worldName: 'amber-hollow',
      isCylinder: true,
      record: rec,
      deepLinkUrl: 'https://arcward.app/r/amber-hollow?ends=caps',
    });
    expect(md).toContain('# Arcward Expedition Travelogue — amber-hollow');
    expect(md).toContain("O'Neill Cylinder");
    expect(md).toContain('Min Gravity Experienced:');
    expect(md).toContain('0.25 g');
    expect(md).toContain("O'Neill Microgravity < 0.5 g");
    expect(md).toContain('https://arcward.app/r/amber-hollow?ends=caps');
  });

  it('persists per ring seed in localStorage, merges cross-tab updates, and guards Alt+Shift+1 cleanly', async () => {
    const storage = makeMemoryStorage();
    const spec = makeRingSpec({ ends: 'rim' });
    const key = ringJournalKey(spec);

    saveJournalStore(storage, {
      v: 1,
      rings: {
        [key]: {
          ...createEmptyExpeditionRecord(),
          walkDistanceM: 320,
          milestones: { 'first-steps': 500 },
        },
      },
    });
    const loaded = loadJournalStore(storage);
    expect(loaded.rings[key]?.walkDistanceM).toBe(320);

    const merged = mergeExpeditionRecords(
      {
        ...createEmptyExpeditionRecord(),
        walkDistanceM: 320,
        minGravityG: 0.6,
        milestones: { 'first-steps': 500 },
      },
      {
        ...createEmptyExpeditionRecord(),
        walkDistanceM: 450,
        minGravityG: 0.3,
        milestones: { 'took-flight': 900 },
      },
    );
    expect(merged.walkDistanceM).toBe(450);
    expect(merged.minGravityG).toBe(0.3);
    expect(merged.milestones['first-steps']).toBe(500);
    expect(merged.milestones['took-flight']).toBe(900);

    // Hotkey guard: Alt+Shift+1 passes; bare Digit1 (ring class switch), Shift+1, IME, inputs blocked.
    const fakeDoc = {
      documentElement: { classList: { contains: () => false } },
      activeElement: null,
      querySelector: () => null,
    } as unknown as Document;
    const mkKey = (over: Record<string, unknown> = {}): KeyboardEvent =>
      ({
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 49,
        ctrlKey: false,
        metaKey: false,
        altKey: true,
        shiftKey: true,
        code: 'Digit1',
        target: null,
        ...over,
      }) as unknown as KeyboardEvent;
    expect(shouldIgnoreExpeditionJournalHotkey(mkKey(), fakeDoc)).toBe(false);
    expect(
      shouldIgnoreExpeditionJournalHotkey(mkKey({ altKey: false, shiftKey: false }), fakeDoc),
    ).toBe(true);
    expect(shouldIgnoreExpeditionJournalHotkey(mkKey({ altKey: false }), fakeDoc)).toBe(true);
    expect(shouldIgnoreExpeditionJournalHotkey(mkKey({ keyCode: 229 }), fakeDoc)).toBe(true);

    // Controller integration: persists on stop() & copies Markdown travelogue cleanly.
    let copied = '';
    const app = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 120, u: 0, h: 5 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 120, u: 0, h: 5 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
    } as unknown as App;

    const ctrl = attachExpeditionJournal(app, {
      storage,
      sampleMs: 10000,
      copyText: async (text) => {
        copied = text;
      },
    });
    expect(ctrl.record.walkDistanceM).toBe(320);
    const md = await ctrl.copyTravelogue();
    expect(md).toContain('320 m');
    expect(copied).toBe(md);
    ctrl.resetRecord();
    expect(ctrl.record.walkDistanceM).toBe(0);
    expect(storage.getItem(EXPEDITION_JOURNAL_STORAGE_KEY)).toContain('"walkDistanceM":0');
    ctrl.stop();
    ctrl.stop();
  });

  it('enforces forced-colors CSS, native <dialog> close sync, Clean-View focus guard, and shared panel Escape guards (#2762)', () => {
    // 1. Forced-colors CSS uses only system colors (zero hex/rgba rules inside the block).
    const fcStart = EXPEDITION_JOURNAL_CSS.indexOf('@media (forced-colors: active)');
    expect(fcStart).toBeGreaterThan(-1);
    const fcBlock = EXPEDITION_JOURNAL_CSS.slice(fcStart);
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    expect(fcBlock).not.toContain('rgba(');

    // 2. Minimal DOM harness verifying <dialog> close sync, Clean-View focus guard, and Escape guards.
    type Listener = (ev: unknown) => void;
    let cleanView = false;
    let extraAriaModal = false;
    let higherDialog: Record<string, unknown> | null = null;
    let focusCalls = 0;
    const winListeners = new Map<string, Set<Listener>>();
    const docEvents: Array<{ type: string; detail: unknown }> = [];
    const createdByTag: Record<string, Array<Record<string, unknown>>> = {};

    const makeEl = (tag: string): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const listeners = new Map<string, Set<Listener>>();
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        id: '',
        className: '',
        textContent: '',
        hidden: false,
        isConnected: true,
        open: false,
        dataset: {},
        appendChild: (child: unknown) => child,
        remove: () => {},
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
          if (k === 'open') el.open = true;
        },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => {
          attrs.delete(k);
          if (k === 'open') el.open = false;
        },
        addEventListener: (t: string, fn: Listener) => {
          let set = listeners.get(t);
          if (!set) {
            set = new Set();
            listeners.set(t, set);
          }
          set.add(fn);
        },
        removeEventListener: (t: string, fn: Listener) => {
          listeners.get(t)?.delete(fn);
        },
        dispatch: (t: string, ev: unknown = {}) => {
          for (const fn of [...(listeners.get(t) ?? [])]) fn(ev);
        },
        showModal: () => {
          el.open = true;
        },
        close: () => {
          const wasOpen = Boolean(el.open);
          el.open = false;
          if (wasOpen) {
            for (const fn of [...(listeners.get('close') ?? [])]) fn({ type: 'close' });
          }
        },
        focus: () => {
          if (tag === 'button' && el.className === 'aw-ej-trigger') focusCalls += 1;
        },
      };
      let bucket = createdByTag[tag];
      if (!bucket) {
        bucket = [];
        createdByTag[tag] = bucket;
      }
      bucket.push(el);
      return el;
    };

    const fakeDoc = {
      head: makeEl('head'),
      body: makeEl('body'),
      activeElement: null as Element | null,
      documentElement: {
        classList: { contains: (cls: string) => cls === 'aw-clean' && cleanView },
      },
      createElement: (tag: string) => makeEl(tag),
      getElementById: () => null,
      querySelector: (sel: string) => {
        if (sel === '.aw-ui.aw-clean') return cleanView ? {} : null;
        if (sel === '[aria-modal="true"]:not([hidden])') return extraAriaModal ? {} : null;
        if (sel === 'dialog[open]') {
          if (higherDialog) return higherDialog;
          const own = createdByTag.dialog?.[0];
          return own?.open ? own : null;
        }
        return null;
      },
      querySelectorAll: (sel: string) => {
        if (sel === 'dialog[open]') {
          const own = createdByTag.dialog?.[0];
          const out: unknown[] = [];
          if (own?.open) out.push(own);
          if (higherDialog) out.push(higherDialog);
          return out;
        }
        if (sel === '[aria-modal="true"]:not([hidden])') {
          return extraAriaModal ? [{}] : [];
        }
        return [];
      },
      dispatchEvent: (ev: { type: string; detail?: unknown }) => {
        docEvents.push({ type: ev.type, detail: ev.detail });
        return true;
      },
    } as unknown as Document;

    const fakeWin = {
      location: { origin: 'https://arcward.app', pathname: '/', search: '' },
      addEventListener: (t: string, fn: Listener) => {
        let set = winListeners.get(t);
        if (!set) {
          set = new Set();
          winListeners.set(t, set);
        }
        set.add(fn);
      },
      removeEventListener: (t: string, fn: Listener) => {
        winListeners.get(t)?.delete(fn);
      },
      getComputedStyle: () => ({ display: cleanView ? 'none' : 'block', visibility: 'visible' }),
    } as unknown as Window;

    const dispatchKey = (over: Record<string, unknown> = {}) => {
      let prevented = false;
      const ev = {
        key: 'Escape',
        code: 'Escape',
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 27,
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        target: null,
        preventDefault: () => {
          prevented = true;
        },
        ...over,
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(ev);
      return prevented;
    };

    const spec = makeRingSpec({ ends: 'rim' });
    const app = {
      spec,
      address: { ring: 'amber-hollow', overrides: {}, flags: [EXPEDITION_JOURNAL_FLAG] },
      flags: [EXPEDITION_JOURNAL_FLAG],
      readLiveView: () => ({ tick: 1, pos: { ts0: 0, s: 10, u: 0, h: 2 }, look: [0, 0] as const }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 2 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'walk' as const,
      }),
    } as unknown as App;

    const ctrl = attachExpeditionJournal(app, {
      doc: fakeDoc,
      win: fakeWin,
      storage: makeMemoryStorage(),
      sampleMs: 10000,
    });
    const dialog = createdByTag.dialog?.[0] as {
      open: boolean;
      close: () => void;
    };
    const trigger = createdByTag.button?.[0] as {
      getAttribute: (k: string) => string | null;
    };

    // Open dialog, then close natively via dialog.close() -> syncs open=false, aria-expanded, event, and focuses trigger.
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    expect(dialog.open).toBe(true);
    const eventsBeforeNativeClose = docEvents.filter(
      (e) => e.type === EXPEDITION_JOURNAL_EVENT,
    ).length;
    dialog.close();
    expect(ctrl.open).toBe(false);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(docEvents.filter((e) => e.type === EXPEDITION_JOURNAL_EVENT).length).toBeGreaterThan(
      eventsBeforeNativeClose,
    );
    expect(focusCalls).toBe(1);

    // Clean-View hidden-trigger focus guard: closing while Clean View active must NOT focus hidden trigger.
    ctrl.setOpen(true);
    cleanView = true;
    ctrl.setOpen(false);
    expect(focusCalls).toBe(1);
    cleanView = false;

    // Shared shouldHandlePanelEscape guards: IME, repeat, modifiers, editable target, higher dialog, ARIA modal, Clean View.
    ctrl.setOpen(true);
    expect(dispatchKey({ isComposing: true })).toBe(false);
    expect(dispatchKey({ keyCode: 229 })).toBe(false);
    expect(dispatchKey({ repeat: true })).toBe(false);
    expect(dispatchKey({ ctrlKey: true })).toBe(false);
    expect(dispatchKey({ target: { tagName: 'INPUT', type: 'text' } })).toBe(false);
    higherDialog = { open: true };
    expect(dispatchKey()).toBe(false);
    higherDialog = null;
    extraAriaModal = true;
    expect(dispatchKey()).toBe(false);
    extraAriaModal = false;
    cleanView = true;
    expect(dispatchKey()).toBe(false);
    cleanView = false;
    expect(ctrl.open).toBe(true);

    // Plain Escape closes journal cleanly when only journal's own <dialog open> is active.
    expect(dispatchKey()).toBe(true);
    expect(ctrl.open).toBe(false);
    expect(focusCalls).toBe(2);

    ctrl.stop();
  });
});
