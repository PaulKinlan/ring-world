// Pure-Node accessibility, pointer-lock release, focus restoration, CSS, and ref-counted style
// tests for `packages/ui/src/panels/ring-picker/panel.ts` (#1908).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import { RING_PICKER_CSS } from './css.ts';
import panel, { RING_PICKER_STYLE_ID } from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(ev: FakeEvent) => void>>();
  readonly tagName: string;
  parent: FakeNode | null = null;
  disabled = false;
  checked = false;
  value = '';
  textContent = '';

  constructor(doc: FakeDocument, tagName: string) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
  }

  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.setAttribute('id', v);
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.setAttribute('class', v);
  }
  get isConnected(): boolean {
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur === this.ownerDocument.rootNode) return true;
      cur = cur.parent;
    }
    return false;
  }
  get options(): FakeNode[] {
    return this.children.filter((c) => c.tagName === 'OPTION');
  }
  get classList() {
    return {
      contains: (cls: string) =>
        (this.attrs.get('class') ?? '').split(/\s+/).filter(Boolean).includes(cls),
    };
  }

  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  hasAttribute(k: string): boolean {
    return this.attrs.has(k);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') {
        this.textContent += n;
      } else {
        if (n.parent) {
          const idx = n.parent.children.indexOf(n);
          if (idx >= 0) n.parent.children.splice(idx, 1);
        }
        n.parent = this;
        this.children.push(n);
      }
    }
  }
  replaceChildren(...nodes: (FakeNode | string)[]): void {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    if (nodes.length === 0) return;
    this.append(...nodes);
  }
  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
  contains(target: FakeNode | null): boolean {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }
  closest(): null {
    return null;
  }
  addEventListener(type: string, fn: (ev: FakeEvent) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: FakeEvent) => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  dispatchEvent(ev: FakeEvent): boolean {
    let cur: FakeNode | null = this;
    while (cur && !ev.propagationStopped) {
      for (const fn of cur.listeners.get(ev.type) ?? []) fn(ev);
      if (!ev.bubbles) break;
      cur = cur.parent;
    }
    return !ev.defaultPrevented;
  }
  click(): void {
    this.dispatchEvent(new FakeEvent('click', { bubbles: true }));
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
    this.dispatchEvent(new FakeEvent('focus', { bubbles: false }));
  }
  findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const visit = (n: FakeNode) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }
  querySelectorAll(selector: string): FakeNode[] {
    if (selector.startsWith('[')) {
      const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
      if (m) return this.findAll((n) => n.getAttribute(m[1] ?? '') === m[2]);
    }
    return this.findAll((n) => n.tagName.toLowerCase() === selector.toLowerCase());
  }
  querySelector(selector: string): FakeNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeEvent {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly bubbles: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
  defaultPrevented = false;
  propagationStopped = false;
  constructor(
    type: string,
    init?: {
      key?: string;
      code?: string;
      bubbles?: boolean;
      isComposing?: boolean;
      keyCode?: number;
    },
  ) {
    this.type = type;
    this.key = init?.key ?? '';
    this.code = init?.code ?? '';
    this.bubbles = Boolean(init?.bubbles);
    this.isComposing = Boolean(init?.isComposing);
    this.keyCode = init?.keyCode ?? 0;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

class FakeDocument {
  readonly rootNode: FakeNode;
  readonly documentElement: FakeNode;
  readonly head: FakeNode;
  readonly body: FakeNode;
  activeElement: FakeNode | null = null;
  pointerLockElement: unknown = null;
  exitPointerLockCalls = 0;
  readonly defaultView = { location: { search: '' } };

  constructor() {
    this.rootNode = new FakeNode(this, 'html');
    this.documentElement = this.rootNode;
    this.head = new FakeNode(this, 'head');
    this.body = new FakeNode(this, 'body');
    this.rootNode.append(this.head, this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  createElementNS(_ns: string, tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  getElementById(id: string): FakeNode | null {
    return this.rootNode.findAll((n) => n.id === id)[0] ?? null;
  }
  exitPointerLock(): void {
    this.exitPointerLockCalls++;
    this.pointerLockElement = null;
  }
}

function makeTestState(): UiState {
  return {
    ring: {
      name: 'brightwater',
      ringClass: 'great',
      radiusM: 95_300_000,
      widthM: 1_600_000,
      dayLengthS: 30 * 3600,
      gravityG: 0.99,
    },
    address: { ring: 'brightwater', overrides: { ringClass: 'great' }, look: [90, 5], flags: [] },
    dayFraction: 0.25,
    timeScale: 1,
    mode: 'walk',
    survey: null,
  };
}

describe('ring-picker/panel (#1908)', () => {
  it('offers a Cylinder row only when the host supplies habitats, and switches through the host', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const state = makeTestState();
    const base: UiApi = {
      presets: [{ id: 'great', name: 'Great' }],
      initial: state,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    };
    const mount = (api: UiApi) => {
      const el = doc.createElement('section');
      doc.body.append(el);
      const inst = panel.mount({
        api,
        state,
        el: el as unknown as HTMLElement,
        set() {},
        toast() {},
      } as unknown as PanelContext);
      return { el, inst };
    };

    const without = mount(base);
    expect(without.el.querySelector('[data-role="cylinder-row"]')).toBeNull();
    without.inst.destroy?.();

    const picked: string[] = [];
    let current = 'closed-cylinder';
    const withCylinders = mount({
      ...base,
      habitats: {
        choices: [
          { id: 'open', name: 'Open ring' },
          { id: 'closed-cylinder', name: 'Closed Cylinder' },
          { id: 'topopolis', name: 'Topopolis' },
        ],
        current: () => current,
        select(id) {
          picked.push(id);
          current = id;
        },
      },
    });
    const row = withCylinders.el.querySelector('[data-role="cylinder-row"]');
    expect(row?.hidden).toBe(false);
    const cylinderSelect = row?.querySelector('select');
    expect(cylinderSelect?.options.map((o) => o.getAttribute('value'))).toEqual([
      'open',
      'closed-cylinder',
      'topopolis',
    ]);
    expect(cylinderSelect?.value).toBe('closed-cylinder');

    if (cylinderSelect) {
      cylinderSelect.value = 'topopolis';
      cylinderSelect.dispatchEvent(new FakeEvent('change'));
    }
    expect(picked).toEqual(['topopolis']);
    withCylinders.inst.destroy?.();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, prefers-reduced-motion, and forced-colors CSS coverage', () => {
    expect(RING_PICKER_CSS).not.toContain('!important');
    expect(RING_PICKER_CSS).toContain(':focus-visible');
    expect(RING_PICKER_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(RING_PICKER_CSS).toContain('html.aw-clean .aw-panel.aw-p-ring-picker');
    expect(RING_PICKER_CSS).toContain('body.aw-clean .aw-panel.aw-p-ring-picker');
    expect(RING_PICKER_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-ring-picker');
    expect(RING_PICKER_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-ring-picker');
    expect(RING_PICKER_CSS).toContain('.aw-clean .aw-panel.aw-p-ring-picker');
    expect(RING_PICKER_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = RING_PICKER_CSS.slice(
      RING_PICKER_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Field');
    expect(fcBlock).toContain('FieldText');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('color: GrayText;');
    expect(RING_PICKER_CSS).toContain('@supports (reading-flow: flex-visual)');
    expect(RING_PICKER_CSS).toContain('@supports (text-box: trim-both cap alphabetic)');
    expect(RING_PICKER_CSS).toContain('@supports (color: contrast-color(red))');
    expect(RING_PICKER_CSS.indexOf('@media (forced-colors: active)')).toBeGreaterThan(
      RING_PICKER_CSS.indexOf('contrast-color(#ffc872)'),
    );
  });

  it('releases pointer lock/input, restores Tour focus on Exit/Escape, and ref-counts styles across mounts', async () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const state = makeTestState();
    const api: UiApi = {
      presets: [
        { id: 'great', name: 'Great' },
        { id: 'small', name: 'Small' },
      ],
      initial: state,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      exitPointerLock,
      releaseGameInput,
    };

    const elA = doc.createElement('section');
    const elB = doc.createElement('section');
    doc.body.append(elA, elB);

    const instA = panel.mount({
      api,
      state,
      el: elA as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);
    const instB = panel.mount({
      api,
      state,
      el: elB as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);

    // Style injected once in head via ref-counting, zero inline <style> duplicates inside panel roots.
    expect(doc.head.findAll((n) => n.id === RING_PICKER_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);
    expect(elB.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    // Expanding/focusing main select via hotkey path releases held game keys without double-calling exitPointerLock.
    const selectEl = elA.querySelector('select');
    selectEl?.dispatchEvent(new FakeEvent('focus'));
    expect(exitPointerLock).toHaveBeenCalledTimes(0);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Expanding Tour releases pointer lock + held input and labels region accessibly.
    const tourBtn = elA.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Tour')[0];
    const tourBox = elA.querySelector('[data-tour="bar"]');
    expect(tourBtn).toBeDefined();
    expect(tourBox?.getAttribute('role')).toBe('region');
    expect(tourBox?.hidden).toBe(true);

    tourBtn?.focus();
    tourBtn?.click();
    expect(tourBox?.hidden).toBe(false);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(2);
    await vi.waitFor(() =>
      expect(elA.querySelector('[aria-label="Exit guided tour"]')).toBeTruthy(),
    );

    // Clicking Exit inside Tour closes tourBox and restores focus to Tour toggle (not body).
    const exitBtn = elA.querySelector('[aria-label="Exit guided tour"]');
    exitBtn?.focus();
    exitBtn?.click();
    expect(tourBox?.hidden).toBe(true);
    expect(doc.activeElement).toBe(tourBtn);

    // Re-opening Tour then pressing Escape inside a tour control closes Tour and restores focus,
    // while IME composition (isComposing / keyCode 229) keeps Tour open.
    tourBtn?.click();
    expect(tourBox?.hidden).toBe(false);
    const nextBtn = elA.querySelector('[aria-label="Next preset"]');
    nextBtn?.focus();
    nextBtn?.dispatchEvent(
      new FakeEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }),
    );
    expect(tourBox?.hidden).toBe(false);
    nextBtn?.dispatchEvent(
      new FakeEvent('keydown', { key: 'Escape', bubbles: true, keyCode: 229 }),
    );
    expect(tourBox?.hidden).toBe(false);
    const esc = new FakeEvent('keydown', { key: 'Escape', bubbles: true });
    nextBtn?.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(esc.propagationStopped).toBe(true);
    expect(tourBox?.hidden).toBe(true);
    expect(doc.activeElement).toBe(tourBtn);

    // Opening Pocket Orrery releases pointer lock + held input too.
    const orreryBtn = elA.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Orrery')[0];
    const orreryBox = elA.querySelector('[data-orrery="panel"]');
    expect(orreryBox?.getAttribute('role')).toBe('region');
    orreryBtn?.click();
    expect(orreryBox?.hidden).toBe(false);
    expect(exitPointerLock).toHaveBeenCalledTimes(3);
    expect(releaseGameInput).toHaveBeenCalledTimes(4);
    // The click starts a lazy import; wait for the module itself before polling for what it draws.
    await import('./orrery-ui.ts');
    await vi.waitFor(() => expect(elA.querySelector('[data-orrery="ray"]')).toBeTruthy());

    // Ref-counted style stays alive until the final instance destroys idempotently.
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(RING_PICKER_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(RING_PICKER_STYLE_ID)).toBeNull();

    // Fallback document.exitPointerLock runs when api.exitPointerLock is omitted.
    const elC = doc.createElement('section');
    doc.body.append(elC);
    doc.pointerLockElement = elC;
    const instC = panel.mount({
      api: { ...api, exitPointerLock: undefined },
      state,
      el: elC as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);
    const cOrrery = elC.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Orrery')[0];
    cOrrery?.click();
    expect(doc.exitPointerLockCalls).toBe(1);
    instC.destroy?.();
  });

  it('preserves /w/ shared-world mode, gen, and O’Neill overrides on Tour & Class navigation and guards malformed presets', async () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const navigated: string[] = [];
    const state: UiState = {
      ...makeTestState(),
      ring: { ...makeTestState().ring, name: 'solstice-bay', ringClass: 'orbital' },
      address: {
        ring: 'solstice-bay',
        shared: true,
        gen: 'oneill-banded-v1',
        overrides: {
          ringClass: 'orbital',
          ends: 'caps',
          bands: 6,
        },
        look: [90, 5],
        flags: ['live-presence', 'shared-edits'],
      },
    };
    const api: UiApi = {
      presets: [
        null as unknown as UiApi['presets'][number],
        { id: 'great', name: 'Great' },
        { id: 'orbital', name: 'Orbital' },
      ],
      initial: state,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      navigate(path) {
        navigated.push(path);
      },
    };

    const el = doc.createElement('section');
    doc.body.append(el);
    const inst = panel.mount({
      api,
      state,
      el: el as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);

    // Tour view switch preserves /w/ shared mode, gen, and O'Neill overrides.
    const tourBtn = el.findAll((n) => n.tagName === 'BUTTON' && n.textContent === 'Tour')[0];
    tourBtn?.click();
    await vi.waitFor(() => expect(el.querySelector('[data-tour-view="arch"]')).toBeTruthy());
    const archBtn = el.querySelector('[data-tour-view="arch"]');
    archBtn?.click();
    expect(navigated.at(-1)).toContain('/w/solstice-bay?');
    expect(navigated.at(-1)).toContain('gen=oneill-banded-v1');
    expect(navigated.at(-1)).toContain('ends=caps');
    expect(navigated.at(-1)).toContain('bands=6');
    expect(navigated.at(-1)).toContain('tour=1');

    // Tour preset step keeps /w/ shared mode and gen while switching ringClass.
    const nextBtn = el.querySelector('[aria-label="Next preset"]');
    nextBtn?.click();
    expect(navigated.at(-1)).toContain('/w/solstice-bay?');
    expect(navigated.at(-1)).toContain('gen=oneill-banded-v1');
    expect(navigated.at(-1)).toContain('class=great');
    expect(navigated.at(-1)).toContain('tour=1');

    // Class dropdown fallback preserves /w/ shared mode and gen instead of kicking back to /r/.
    const selectEl = el.querySelector('select');
    if (selectEl) {
      selectEl.value = 'great';
      selectEl.dispatchEvent(new FakeEvent('change'));
    }
    expect(navigated.at(-1)).toBe(
      '/w/solstice-bay?gen=oneill-banded-v1&class=great&flags=live-presence,shared-edits',
    );

    inst.destroy?.();
  });

  it('exposes IP-clean Closed Habitat and 3-Land / 3-Window preset controls with live cancelable event and URL fallback (#2219)', () => {
    const doc = new FakeDocument();
    const docListeners = new Map<string, Set<(ev: unknown) => void>>();
    const dispatched: Array<{ type: string; detail: unknown; preventDefault: () => void }> = [];
    const docWithEvents = Object.assign(doc, {
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        docListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: { type: string; detail?: unknown; preventDefault: () => void }) {
        dispatched.push({
          type: ev.type,
          detail: ev.detail,
          preventDefault: () => ev.preventDefault(),
        });
        for (const fn of docListeners.get(ev.type) ?? []) fn(ev);
        return true;
      },
    });
    vi.stubGlobal('document', docWithEvents as unknown as Document);

    const el = doc.createElement('section');
    doc.body.append(el);
    const navigated: string[] = [];
    const state = makeTestState();
    const api: UiApi = {
      presets: [
        { id: 'great', name: 'Great' },
        { id: 'small', name: 'Small' },
      ],
      initial: state,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      navigate: (path: string) => navigated.push(path),
    };
    const inst = panel.mount({
      api,
      state,
      el: el as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);

    const habitatToggle = el.querySelector('[data-role="habitat-toggle"]');
    const habitatRow = el.querySelector('[data-role="habitat-row"]');
    expect(habitatToggle?.getAttribute('aria-expanded')).toBe('false');
    expect(habitatRow?.hidden).toBe(true);
    habitatToggle?.click();
    expect(habitatToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(habitatRow?.hidden).toBe(false);

    const openBtn = el.querySelector('[data-habitat="open"]');
    const closedBtn = el.querySelector('[data-habitat="closed-habitat"]');
    const bandedBtn = el.querySelector('[data-habitat="banded-habitat"]');
    expect(openBtn?.textContent).toBe('Open Ring');
    expect(closedBtn?.textContent).toBe('Closed Habitat');
    expect(bandedBtn?.textContent).toBe('3-Land / 3-Window');
    expect(openBtn?.getAttribute('aria-pressed')).toBe('true');

    // Un-intercepted fallback navigates with ends=caps & bands=6 / bands=1.
    bandedBtn?.click();
    expect(bandedBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(navigated.length).toBe(1);
    expect(navigated[0]).toContain('ends=caps');
    expect(navigated[0]).toContain('bands=6');

    // Intercepted by core live switcher (`preventDefault`) skips page navigation.
    docWithEvents.addEventListener('arcward:select-habitat', (ev) => {
      (ev as { preventDefault: () => void }).preventDefault();
    });
    closedBtn?.click();
    expect(closedBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(navigated.length).toBe(1);
    expect(dispatched.some((d) => d.type === 'arcward:select-habitat')).toBe(true);

    // `arcward:habitat-changed` syncs pressed buttons, and destroy() cleans listener.
    for (const fn of docListeners.get('arcward:habitat-changed') ?? []) {
      fn({ type: 'arcward:habitat-changed', detail: { presetId: 'open', ends: 'rim', bands: 1 } });
    }
    expect(openBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(closedBtn?.getAttribute('aria-pressed')).toBe('false');

    inst.destroy?.();
    expect(docListeners.get('arcward:habitat-changed')?.size ?? 0).toBe(0);

    // Un-intercepted /w/ shared-world habitat URL fallback preserves shared mode and gen.
    const sharedDoc = new FakeDocument();
    vi.stubGlobal('document', sharedDoc as unknown as Document);
    const sharedEl = sharedDoc.createElement('section');
    sharedDoc.body.append(sharedEl);
    const sharedNav: string[] = [];
    const sharedState: UiState = {
      ...makeTestState(),
      ring: { ...makeTestState().ring, name: 'solstice-bay' },
      address: {
        ring: 'solstice-bay',
        shared: true,
        gen: 'oneill-banded-v1',
        overrides: {},
        flags: ['live-presence'],
      },
    };
    const sharedInst = panel.mount({
      api: {
        presets: [{ id: 'great', name: 'Great' }],
        initial: sharedState,
        dev: false,
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
        navigate: (path: string) => sharedNav.push(path),
      },
      state: sharedState,
      el: sharedEl as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);
    sharedEl.querySelector('[data-habitat="closed-habitat"]')?.click();
    expect(sharedNav.at(-1)).toContain('/w/solstice-bay?');
    expect(sharedNav.at(-1)).toContain('gen=oneill-banded-v1');
    expect(sharedNav.at(-1)).toContain('ends=caps');
    expect(sharedNav.at(-1)).toContain('bands=1');
    sharedInst.destroy?.();
  });
});
