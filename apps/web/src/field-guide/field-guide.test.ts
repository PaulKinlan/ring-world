// Deterministic unit tests for `?flags=field-guide` (contextual phenomena, O'Neill g(h) &
// Option B strips, auto-discovery persistence, cross-tab sync, and Alt+Shift+3 hotkey guards).
import type { RingPos, RingSpec } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import flag, { FIELD_GUIDE_FLAG } from '../flags/field-guide.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { timeForT } from '../world.ts';
import { attachFieldGuide, FIELD_GUIDE_CSS } from './boot.ts';
import {
  evaluateFieldGuideContext,
  FIELD_GUIDE_ENTRIES,
  FIELD_GUIDE_EVENT,
  FIELD_GUIDE_MILESTONES,
  FIELD_GUIDE_STORAGE_KEY,
  FIELD_GUIDE_WEATHER_EVENT,
  loadDiscoveredMilestones,
  type StorageLike,
  shouldToggleFieldGuide,
} from './entries.ts';

function makeMemoryStorage(): StorageLike & { readonly map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

describe('field-guide (?flags=field-guide)', () => {
  it('stays opt-in off bare `/` defaults and registers cleanly in flag discovery', () => {
    expect(FIELD_GUIDE_FLAG).toBe('field-guide');
    expect(flag.name).toBe('field-guide');
    expect(flag.configure).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(FIELD_GUIDE_FLAG);
    expect(allFlags().some((f) => f.name === FIELD_GUIDE_FLAG)).toBe(true);
    expect(FIELD_GUIDE_ENTRIES.length).toBe(8);
    expect(FIELD_GUIDE_MILESTONES.length).toBe(7);
  });

  it("evaluates contextual Ringworld, O'Neill Option B g(h)/strips, dusk archlight, and storm triggers", () => {
    const open = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const coast = evaluateFieldGuideContext({
      spec: open,
      pos: { ts0: 0, s: 10, u: 0, h: 8 },
      groundH: 2,
      daylight: 0.9,
      stormSeverity: 'calm',
    });
    expect(coast.activeEntryIds).toContain('coastal-shelf');
    expect(coast.activeEntryIds).toContain('ringworld-horizon');
    expect(coast.triggeredMilestones).toContain('coastline');

    const banded = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const cyl = evaluateFieldGuideContext({
      spec: banded,
      pos: { ts0: 0, s: 4_500, u: 0, h: banded.radiusM * 0.7 },
      groundH: 0,
      daylight: 0.15,
      stormSeverity: 'warning',
    });
    expect(cyl.isCylinder).toBe(true);
    expect(cyl.effectiveGravityG).toBeCloseTo(0.3, 2);
    expect(cyl.stripLabel).toBe('Window Strip 1/3');
    expect(cyl.activeEntryIds).toContain('oneill-gravity');
    expect(cyl.activeEntryIds).toContain('oneill-mirrors');
    expect(cyl.activeEntryIds).toContain('archlight-eclipse');
    expect(cyl.activeEntryIds).toContain('living-storm');
    expect(cyl.triggeredMilestones).toEqual(
      expect.arrayContaining([
        'highland-overlook',
        'high-cruise',
        'oneill-visit',
        'axial-low-g',
        'dusk-archlight',
        'living-storm',
      ]),
    );
  });

  it('auto-discovers milestones across habitats, persists to storage, supports reset & ring swaps', () => {
    const storage = makeMemoryStorage();
    let currentSpec: RingSpec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    let pos: RingPos = { ts0: 0, s: 10, u: 0, h: 6 };
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      get spec() {
        return currentSpec;
      },
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as [number, number] }),
      onRingChange: (fn: (next: AppRingUpdate) => void) => {
        ringListeners.add(fn);
        return () => ringListeners.delete(fn);
      },
    } as unknown as App;

    const ctrl = attachFieldGuide(app, {
      doc: null,
      win: null,
      storage,
      sampleMs: 0,
      readGroundH: () => 0,
      readDaylight: () => 0.85,
      mountHud: false,
    });

    expect(ctrl.getDiscovered()).toEqual(['coastline']);
    expect(loadDiscoveredMilestones(storage)).toEqual(['coastline']);

    // Swap to O'Neill Cylinder at 70% radius -> unlocks oneill-visit, axial-low-g, highland-overlook, high-cruise
    currentSpec = ringSpecFromName('island-three', cylinderPresets.islandThree).spec;
    pos = { ts0: 0, s: 100, u: 0, h: currentSpec.radiusM * 0.7 };
    for (const fn of ringListeners) fn({ spec: currentSpec } as unknown as AppRingUpdate);
    expect(ctrl.getDiscovered()).toContain('oneill-visit');
    expect(ctrl.getDiscovered()).toContain('axial-low-g');
    expect(storage.getItem(FIELD_GUIDE_STORAGE_KEY)).toContain('axial-low-g');

    // Reset clears checklist & storage
    ctrl.resetDiscoveries();
    expect(ctrl.getDiscovered()).toEqual([]);
    expect(loadDiscoveredMilestones(storage)).toEqual([]);

    ctrl.stop();
  });

  it('guards collision-free Alt+Shift+3 against bare Digit3, Shift+3, modifiers, IME, inputs, modals & Clean View', () => {
    expect(shouldToggleFieldGuide({ code: 'Digit3' })).toBe(false);
    expect(shouldToggleFieldGuide({ code: 'Digit3', shiftKey: true })).toBe(false);
    expect(shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true })).toBe(true);
    expect(
      shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true, ctrlKey: true }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true, isComposing: true }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true, repeat: true }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({
        code: 'Digit3',
        altKey: true,
        shiftKey: true,
        composedPath: () => [{ tagName: 'INPUT' }],
      }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide(
        { code: 'Digit3', altKey: true, shiftKey: true },
        { querySelector: (sel: string) => (sel === '.aw-ui.aw-clean' ? ({} as Element) : null) },
      ),
    ).toBe(false);
  });

  it('triggers living-storm from window WeatherHudSnapshot payloads and dusk-archlight from default tAt daylight', () => {
    const storage = makeMemoryStorage();
    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const pos: RingPos = { ts0: 0, s: 120, u: 0, h: 12 };
    let currentTimeS = timeForT(spec, pos, 0.5); // local noon -> daylight ~ 1

    const winListeners = new Map<string, Set<EventListener>>();
    const mockWin = {
      addEventListener: (type: string, fn: EventListener) => {
        let set = winListeners.get(type);
        if (!set) {
          set = new Set();
          winListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        winListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: Event) => {
        for (const fn of winListeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
    } as unknown as Window;

    const app = {
      spec,
      readLiveView: () => ({ tick: 1, pos, look: [0, 0] as [number, number] }),
      readCurrentView: () => ({
        pos,
        look: [0, 0] as [number, number],
        timeS: currentTimeS,
      }),
    } as unknown as App;

    // Deliberately omit `readDaylight` to verify production default `tAt()` wiring.
    const ctrl = attachFieldGuide(app, {
      doc: null,
      win: mockWin,
      storage,
      sampleMs: 0,
      readGroundH: () => 2,
      mountHud: false,
    });

    expect(ctrl.getDiscovered()).not.toContain('dusk-archlight');
    expect(ctrl.getDiscovered()).not.toContain('living-storm');

    // Advance local time to midnight -> default daylight drops to ~0 and triggers dusk-archlight.
    currentTimeS = timeForT(spec, pos, 0);
    const midnightCtx = ctrl.sampleNow();
    expect(midnightCtx.activeEntryIds).toContain('archlight-eclipse');
    expect(ctrl.getDiscovered()).toContain('dusk-archlight');

    // Dispatch a real WeatherHudSnapshot (no `.severity` string) on `window`.
    mockWin.dispatchEvent(
      new CustomEvent(FIELD_GUIDE_WEATHER_EVENT, {
        detail: {
          ringKey: 'amber-hollow',
          precipKind: 'rain',
          precipRate: 0.72,
          windSpeedMps: 18.5,
          stormCellDistM: 3_200,
        },
      }),
    );
    expect(ctrl.getContext().activeEntryIds).toContain('living-storm');
    expect(ctrl.getDiscovered()).toContain('living-storm');

    // stop() detaches the window weather listener cleanly.
    ctrl.stop();
    expect(winListeners.get(FIELD_GUIDE_WEATHER_EVENT)?.size ?? 0).toBe(0);
  });

  it('guards keyCode 229 IME, ARIA editable roles, contentEditable, activeElement, aria-modal, html.aw-clean, and throwing DOM accessors', () => {
    expect(
      shouldToggleFieldGuide({ code: 'Digit3', altKey: true, shiftKey: true, keyCode: 229 }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({
        code: 'Digit3',
        altKey: true,
        shiftKey: true,
        target: { getAttribute: (n: string) => (n === 'role' ? 'textbox' : null) },
      }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({
        code: 'Digit3',
        altKey: true,
        shiftKey: true,
        target: { role: 'combobox' },
      }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({
        code: 'Digit3',
        altKey: true,
        shiftKey: true,
        target: { contentEditable: 'plaintext-only' },
      }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide({
        code: 'Digit3',
        altKey: true,
        shiftKey: true,
        target: { nodeType: 3, parentElement: { isContentEditable: true } },
      }),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide(
        { code: 'Digit3', altKey: true, shiftKey: true },
        { activeElement: { tagName: 'TEXTAREA' } },
      ),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide(
        { code: 'Digit3', altKey: true, shiftKey: true },
        {
          querySelector: (sel: string) =>
            sel === '[aria-modal="true"]:not([hidden])' ? ({} as Element) : null,
        },
      ),
    ).toBe(false);
    expect(
      shouldToggleFieldGuide(
        { code: 'Digit3', altKey: true, shiftKey: true },
        { documentElement: { classList: { contains: (c: string) => c === 'aw-clean' } } },
      ),
    ).toBe(false);

    // Throwing DOM accessors degrade safely without throwing.
    const throwingDoc = {
      get activeElement(): unknown {
        throw new Error('blocked activeElement');
      },
      get documentElement(): never {
        throw new Error('blocked documentElement');
      },
      querySelector(): unknown {
        throw new Error('blocked querySelector');
      },
    };
    expect(
      shouldToggleFieldGuide(
        {
          code: 'Digit3',
          altKey: true,
          shiftKey: true,
          composedPath: () => {
            throw new Error('blocked composedPath');
          },
        },
        throwingDoc,
      ),
    ).toBe(true);
  });

  it('wires ARIA dialog attributes, shared Escape guards, native dialog close sync, Clean View focus guard, and safe DOM fallbacks', () => {
    class FakeEl {
      readonly tagName: string;
      id = '';
      className = '';
      type = '';
      textContent = '';
      open = false;
      focusCount = 0;
      removed = false;
      readonly attrs = new Map<string, string>();
      readonly children: FakeEl[] = [];
      readonly listeners = new Map<string, Set<EventListener>>();

      constructor(tag: string) {
        this.tagName = tag.toUpperCase();
      }
      get firstChild(): FakeEl | null {
        return this.children[0] ?? null;
      }
      setAttribute(name: string, value: string): void {
        this.attrs.set(name, value);
        if (name === 'open') this.open = true;
      }
      getAttribute(name: string): string | null {
        return this.attrs.get(name) ?? null;
      }
      removeAttribute(name: string): void {
        this.attrs.delete(name);
        if (name === 'open') this.open = false;
      }
      appendChild(child: FakeEl): FakeEl {
        this.children.push(child);
        return child;
      }
      removeChild(child: FakeEl): FakeEl {
        const idx = this.children.indexOf(child);
        if (idx >= 0) this.children.splice(idx, 1);
        return child;
      }
      addEventListener(type: string, fn: EventListener): void {
        let set = this.listeners.get(type);
        if (!set) {
          set = new Set();
          this.listeners.set(type, set);
        }
        set.add(fn);
      }
      removeEventListener(type: string, fn: EventListener): void {
        this.listeners.get(type)?.delete(fn);
      }
      dispatch(type: string, ev: Record<string, unknown> = {}): void {
        for (const fn of this.listeners.get(type) ?? []) {
          fn({ type, target: this, ...ev } as unknown as Event);
        }
      }
      showModal(): void {
        this.open = true;
        this.attrs.set('open', '');
      }
      close(): void {
        if (!this.open) return;
        this.open = false;
        this.attrs.delete('open');
        this.dispatch('close');
      }
      focus(): void {
        this.focusCount += 1;
      }
      remove(): void {
        this.removed = true;
      }
    }

    const body = new FakeEl('body');
    const head = new FakeEl('head');
    let cleanHtml = false;
    let cleanUi = false;
    let extraDialogOpen = false;
    let extraAriaModal = false;
    let activeEl: unknown = null;
    const otherModal = new FakeEl('dialog');
    const docEvents: Array<{ open: boolean }> = [];
    const docListeners = new Map<string, Set<EventListener>>();

    const fakeDoc = {
      head,
      body,
      get activeElement() {
        return activeEl;
      },
      documentElement: {
        classList: { contains: (c: string) => c === 'aw-clean' && cleanHtml },
      },
      createElement: (tag: string) => new FakeEl(tag),
      getElementById: (id: string) => head.children.find((c) => c.id === id) ?? null,
      querySelectorAll: (sel: string) => {
        const out: FakeEl[] = [];
        const ownDialog = body.children.find((c) => c.tagName === 'DIALOG') ?? null;
        if (sel === 'dialog[open]') {
          if (ownDialog?.open) out.push(ownDialog);
          if (extraDialogOpen) out.push(otherModal);
        } else if (sel === '[aria-modal="true"]:not([hidden])') {
          if (ownDialog?.getAttribute('aria-modal') === 'true') out.push(ownDialog);
          if (extraAriaModal) out.push(otherModal);
        }
        return out;
      },
      querySelector: (sel: string) => {
        if (sel === '.aw-ui.aw-clean') return cleanUi ? {} : null;
        return fakeDoc.querySelectorAll(sel)[0] ?? null;
      },
      addEventListener: (type: string, fn: EventListener) => {
        let set = docListeners.get(type);
        if (!set) {
          set = new Set();
          docListeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent: (ev: Event) => {
        if (ev.type === FIELD_GUIDE_EVENT) {
          docEvents.push({ open: Boolean((ev as CustomEvent<{ open: boolean }>).detail?.open) });
        }
        return true;
      },
    } as unknown as Document;

    const winKeyListeners = new Set<EventListener>();
    const fakeWin = {
      addEventListener: (type: string, fn: EventListener) => {
        if (type === 'keydown') winKeyListeners.add(fn);
      },
      removeEventListener: (type: string, fn: EventListener) => {
        if (type === 'keydown') winKeyListeners.delete(fn);
      },
    } as unknown as Window;

    const fireKey = (ev: Record<string, unknown>) => {
      let prevented = false;
      let stoppedProp = false;
      const payload = {
        ...ev,
        preventDefault: () => {
          prevented = true;
        },
        stopPropagation: () => {
          stoppedProp = true;
        },
      };
      for (const fn of winKeyListeners) fn(payload as unknown as Event);
      return { prevented, stoppedProp };
    };

    const spec = ringSpecFromName('amber-hollow', { ringClass: 'tuned' }).spec;
    const app = {
      spec,
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 10, u: 0, h: 12 },
        look: [0, 0] as [number, number],
      }),
    } as unknown as App;

    const ctrl = attachFieldGuide(app, {
      doc: fakeDoc,
      win: fakeWin,
      storage: makeMemoryStorage(),
      sampleMs: 0,
      readGroundH: () => 2,
      readDaylight: () => 0.8,
    });

    const host = body.children.find((c) => c.className === 'aw-fg-host');
    const pill = host?.children[0];
    const dialog = body.children.find((c) => c.tagName === 'DIALOG');
    expect(host?.getAttribute('data-panel')).toBe('field-guide');
    expect(pill?.getAttribute('aria-haspopup')).toBe('dialog');
    expect(pill?.getAttribute('aria-expanded')).toBe('false');
    expect(pill?.getAttribute('aria-controls')).toBe('aw-field-guide-dialog');
    expect(dialog?.id).toBe('aw-field-guide-dialog');
    expect(dialog?.getAttribute('aria-labelledby')).toBe('aw-field-guide-title');
    expect(dialog?.getAttribute('aria-describedby')).toBe('aw-field-guide-sub');
    expect(dialog?.getAttribute('aria-modal')).toBeNull();

    // Open via Alt+Shift+3 -> sets aria-modal="true" and aria-expanded="true".
    fireKey({ code: 'Digit3', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);
    expect(dialog?.open).toBe(true);
    expect(dialog?.getAttribute('aria-modal')).toBe('true');
    expect(pill?.getAttribute('aria-expanded')).toBe('true');

    // Escape must be ignored under defaultPrevented, repeat, modifiers, IME (isComposing & keyCode 229),
    // editable targets, another modal dialog, and Clean View.
    fireKey({ key: 'Escape', code: 'Escape', defaultPrevented: true });
    fireKey({ key: 'Escape', code: 'Escape', repeat: true });
    fireKey({ key: 'Escape', code: 'Escape', shiftKey: true });
    fireKey({ key: 'Escape', code: 'Escape', altKey: true });
    fireKey({ key: 'Escape', code: 'Escape', ctrlKey: true });
    fireKey({ key: 'Escape', code: 'Escape', metaKey: true });
    fireKey({ key: 'Escape', code: 'Escape', isComposing: true });
    fireKey({ key: 'Escape', code: 'Escape', keyCode: 229 });
    fireKey({
      key: 'Escape',
      code: 'Escape',
      composedPath: () => [{ tagName: 'INPUT', type: 'text' }],
    });
    fireKey({ key: 'Escape', code: 'Escape', target: { role: 'textbox' } });
    activeEl = { tagName: 'TEXTAREA' };
    fireKey({ key: 'Escape', code: 'Escape' });
    activeEl = null;
    extraDialogOpen = true;
    fireKey({ key: 'Escape', code: 'Escape' });
    extraDialogOpen = false;
    extraAriaModal = true;
    fireKey({ key: 'Escape', code: 'Escape' });
    extraAriaModal = false;
    cleanHtml = true;
    fireKey({ key: 'Escape', code: 'Escape' });
    cleanHtml = false;
    cleanUi = true;
    fireKey({ key: 'Escape', code: 'Escape' });
    cleanUi = false;
    expect(ctrl.open).toBe(true);

    // Clean unmodified Escape closes Field Guide, prevents default & stops propagation, clears aria-modal, and focuses pill.
    const escRes = fireKey({ key: 'Escape', code: 'Escape' });
    expect(escRes.prevented).toBe(true);
    expect(escRes.stoppedProp).toBe(true);
    expect(ctrl.open).toBe(false);
    expect(dialog?.open).toBe(false);
    expect(dialog?.getAttribute('aria-modal')).toBeNull();
    expect(pill?.getAttribute('aria-expanded')).toBe('false');
    expect(pill?.focusCount).toBe(1);

    // Native/external `dialog.close()` syncs open state & restores focus outside Clean View.
    ctrl.setOpen(true);
    expect(ctrl.open).toBe(true);
    dialog?.close();
    expect(ctrl.open).toBe(false);
    expect(dialog?.getAttribute('aria-modal')).toBeNull();
    expect(pill?.getAttribute('aria-expanded')).toBe('false');
    expect(pill?.focusCount).toBe(2);

    // Under Clean View, neither `setOpen(false)` nor external `dialog.close()` focuses the hidden pill.
    ctrl.setOpen(true);
    cleanHtml = true;
    dialog?.close();
    expect(ctrl.open).toBe(false);
    expect(pill?.focusCount).toBe(2);

    ctrl.setOpen(true);
    cleanHtml = false;
    cleanUi = true;
    ctrl.setOpen(false);
    expect(ctrl.open).toBe(false);
    expect(pill?.focusCount).toBe(2);
    cleanUi = false;

    // Alt+Shift+3 can toggle closed while Field Guide's own dialog is open (and yields to another open modal).
    ctrl.setOpen(true);
    extraDialogOpen = true;
    fireKey({ code: 'Digit3', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);
    extraDialogOpen = false;
    fireKey({ code: 'Digit3', altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(false);

    expect(docEvents.length).toBeGreaterThan(2);
    ctrl.stop();
    expect(winKeyListeners.size).toBe(0);
    expect(dialog?.listeners.get('close')?.size ?? 0).toBe(0);
    expect(dialog?.removed).toBe(true);
    expect(host?.removed).toBe(true);

    // Throwing DOM accessors + throwing readLiveView never crash attach/sample/stop.
    const brokenDoc = {
      get head(): never {
        throw new Error('blocked head');
      },
      get body(): never {
        throw new Error('blocked body');
      },
      get documentElement(): never {
        throw new Error('blocked documentElement');
      },
      createElement: () => new FakeEl('div'),
    } as unknown as Document;
    const brokenApp = {
      spec,
      readLiveView: () => {
        throw new Error('blocked readLiveView');
      },
    } as unknown as App;
    const brokenCtrl = attachFieldGuide(brokenApp, {
      doc: brokenDoc,
      win: null,
      storage: null,
      sampleMs: 0,
    });
    expect(() => brokenCtrl.sampleNow()).not.toThrow();
    expect(() => brokenCtrl.stop()).not.toThrow();
  });

  it('docks HUD pill cleanly off COMPASS and enforces #5106 CSS and forced-colors hygiene', () => {
    expect(FIELD_GUIDE_CSS).not.toContain('left: 388px');
    expect(FIELD_GUIDE_CSS).not.toContain('top: 60px');
    expect(FIELD_GUIDE_CSS).toContain('bottom: 14px;');
    expect(FIELD_GUIDE_CSS).toContain('left: 50%;');
    expect(FIELD_GUIDE_CSS).toContain('transform: translateX(-50%);');
    expect(FIELD_GUIDE_CSS).not.toMatch(/!\s*important/i);
    expect(FIELD_GUIDE_CSS).not.toContain('.aw-ui[hidden]');
    expect(FIELD_GUIDE_CSS).toContain('html.aw-clean .aw-fg-host');
    expect(FIELD_GUIDE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-fg-host');

    const fcStart = FIELD_GUIDE_CSS.indexOf('@media (forced-colors: active)');
    expect(fcStart).toBeGreaterThan(-1);
    const fcEnd = FIELD_GUIDE_CSS.indexOf('html.aw-clean .aw-fg-host', fcStart);
    const fcBlock = FIELD_GUIDE_CSS.slice(fcStart, fcEnd > fcStart ? fcEnd : undefined);
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).not.toMatch(/#[0-9a-f]{3,8}\b/i);
    expect(fcBlock).not.toMatch(/\brgba?\s*\(/i);
  });
});
