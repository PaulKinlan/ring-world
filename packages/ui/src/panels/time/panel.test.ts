// Pure-Node accessibility, CSS, ref-counted style, and teardown tests for
// `packages/ui/src/panels/time/panel.ts` (#1955).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { MAX_TIME_SPECTACLES, TIME_CSS, TIME_STYLE_ID } from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  readonly tagName: string;
  parent: FakeNode | null = null;
  textContent = '';
  value = '';

  constructor(doc: FakeDocument, tagName: string) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
  }
  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.attrs.set('id', v);
  }
  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') this.textContent += n;
      else {
        n.parent = this;
        this.children.push(n);
      }
    }
  }
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  dispatch(type: string, ev: unknown = {}): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
  capturedPointers = new Set<number>();
  releasedPointers: number[] = [];
  setPointerCapture(id: number): void {
    this.capturedPointers.add(id);
  }
  hasPointerCapture(id: number): boolean {
    return this.capturedPointers.has(id);
  }
  releasePointerCapture(id: number): void {
    this.capturedPointers.delete(id);
    this.releasedPointers.push(id);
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
}

class FakeDocument {
  readonly rootNode: FakeNode;
  readonly documentElement: FakeNode;
  readonly head: FakeNode;
  readonly body: FakeNode;
  readonly defaultView = {
    addEventListener() {},
    removeEventListener() {},
  };
  constructor() {
    this.rootNode = new FakeNode(this, 'html');
    this.documentElement = this.rootNode;
    this.head = new FakeNode(this, 'head');
    this.body = new FakeNode(this, 'body');
    this.rootNode.append(this.head, this.body);
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  getElementById(id: string): FakeNode | null {
    return this.rootNode.findAll((n) => n.id === id)[0] ?? null;
  }
}

const BASE_STATE: UiState = {
  ring: {
    name: 'amber-reach',
    ringClass: 'great',
    radiusM: 95_300_000,
    widthM: 1_600_000,
    dayLengthS: 30 * 3600,
    gravityG: 0.99,
  },
  address: { ring: 'amber-reach', overrides: {}, look: [0, 0], flags: [] },
  dayFraction: 0.25,
  timeScale: 1,
  mode: 'walk',
  survey: null,
};

describe('time/panel (#1955)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(TIME_CSS).not.toContain('!important');
    expect(TIME_CSS).toContain(':focus-visible');
    expect(TIME_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(TIME_CSS).toContain('html.aw-clean .aw-panel.aw-p-time');
    expect(TIME_CSS).toContain('body.aw-clean .aw-panel.aw-p-time');
    expect(TIME_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-time');
    expect(TIME_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-time');
    expect(TIME_CSS).toContain('.aw-clean .aw-panel.aw-p-time');
    expect(TIME_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = TIME_CSS.slice(TIME_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('color: GrayText;');
  });

  it('ref-counts styles and tears down idempotently across multiple mounts', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const api: UiApi = {
      presets: [],
      initial: BASE_STATE,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    };
    const elA = doc.createElement('section');
    const elB = doc.createElement('section');
    doc.body.append(elA, elB);

    const instA = panel.mount({
      api,
      state: BASE_STATE,
      el: elA as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);
    const instB = panel.mount({
      api,
      state: BASE_STATE,
      el: elB as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);

    expect(doc.head.findAll((n) => n.id === TIME_STYLE_ID)).toHaveLength(1);
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(TIME_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(TIME_STYLE_ID)).toBeNull();
  });

  it('filters sparse/malformed spectacles, caps button count, clamps out-of-range speed input, and releases pointer capture on destroy', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const timeScales: number[] = [];
    const dayFractions: number[] = [];
    const state: UiState = {
      ...BASE_STATE,
      ring: {
        ...BASE_STATE.ring,
        spectacles: [
          null as unknown as NonNullable<UiState['ring']['spectacles']>[number],
          { kind: 'dawn', label: 123 as unknown as string, dayFraction: 0.3 },
          { kind: 'dawn', label: 'Dawn', dayFraction: -1e-18 },
          { kind: 'dusk', label: 'Dusk', dayFraction: 0.72, leadS: 15 },
        ],
      },
    };
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      setTimeScale(x) {
        timeScales.push(x);
      },
      setTimeOfDay(f) {
        dayFractions.push(f);
      },
      setMode() {},
    };

    const el = doc.createElement('section');
    doc.body.append(el);
    const inst = panel.mount({
      api,
      state,
      el: el as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);

    inst.render?.(new Set());

    // Sparse/malformed leading entries must not misalign slot indices or throw on non-string labels.
    const specBtns = el.findAll((n) => n.tagName === 'BUTTON' && Boolean(n.dataset.spectacle));
    expect(specBtns.map((b) => b.textContent)).toEqual(['Dawn', 'Dusk']);
    specBtns[0]?.dispatch('click');
    specBtns[1]?.dispatch('click');
    expect(dayFractions).toEqual([0, 0.72]);
    expect(Object.is(dayFractions[0], -0)).toBe(false);

    // Oversized spectacles arrays are capped cleanly at MAX_TIME_SPECTACLES.
    state.ring = {
      ...state.ring,
      spectacles: Array.from({ length: MAX_TIME_SPECTACLES + 10 }, (_, idx) => ({
        kind: (['dawn', 'dusk', 'eclipse'] as const)[idx % 3] ?? 'dawn',
        label: `S${idx}`,
        dayFraction: idx / 30,
      })),
    };
    inst.render?.(new Set(['ring']));
    const visibleSpecBtns = el.findAll(
      (n) => n.tagName === 'BUTTON' && Boolean(n.dataset.spectacle) && !n.hidden,
    );
    expect(visibleSpecBtns).toHaveLength(MAX_TIME_SPECTACLES);

    // All-invalid or non-array spectacles hide the spectacle group cleanly.
    state.ring = {
      ...state.ring,
      spectacles: [null as unknown as NonNullable<UiState['ring']['spectacles']>[number]],
    };
    inst.render?.(new Set(['ring']));
    const group = el.findAll((n) => n.attrs.get('class') === 'aw-time-spectacles')[0];
    expect(group?.hidden).toBe(true);

    // Out-of-range speed slider values clamp to [0, 5] (1x..100,000x) instead of overflowing Infinity -> 0 (pause).
    const ranges = el.findAll((n) => n.tagName === 'INPUT');
    const speedInput = ranges[0];
    if (speedInput) {
      speedInput.value = '999';
      speedInput.dispatch('input');
      speedInput.value = '-5';
      speedInput.dispatch('input');
    }
    expect(timeScales).toEqual([100_000, 1]);

    // Destroying mid-drag releases active pointer capture cleanly.
    speedInput?.dispatch('pointerdown', { pointerId: 7 });
    expect(speedInput?.hasPointerCapture(7)).toBe(true);
    inst.destroy?.();
    expect(speedInput?.releasedPointers).toEqual([7]);
    expect(speedInput?.hasPointerCapture(7)).toBe(false);
  });

  it('rejects array/prototype-inherited/non-finite spectacles, strips C0/DEL/C1 control chars, and isolates throwing host hooks', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const inheritedSpectacle = Object.create({
      kind: 'dawn',
      label: 'Inherited',
      dayFraction: 0.2,
    }) as NonNullable<UiState['ring']['spectacles']>[number];
    const arraySpectacle = Object.assign([], {
      kind: 'dusk',
      label: 'ArrayItem',
      dayFraction: 0.7,
    }) as unknown as NonNullable<UiState['ring']['spectacles']>[number];
    const state: UiState = {
      ...BASE_STATE,
      ring: {
        ...BASE_STATE.ring,
        spectacles: [
          inheritedSpectacle,
          arraySpectacle,
          { kind: 'eclipse', label: 'NaN', dayFraction: Number.NaN },
          {
            kind: 'dawn\u0007\u0085' as NonNullable<UiState['ring']['spectacles']>[number]['kind'],
            label: `  \u0000Rim\u001b\u007f\u009bDawn  `,
            dayFraction: 0.35,
          },
        ],
      },
    };

    const setCalls: unknown[] = [];
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      setTimeScale() {
        throw new Error('host scale boom');
      },
      setTimeOfDay() {
        throw new Error('host tod boom');
      },
      setMode() {},
    };

    const el = doc.createElement('section');
    doc.body.append(el);
    const inst = panel.mount({
      api,
      state,
      el: el as unknown as HTMLElement,
      set(patch: unknown) {
        setCalls.push(patch);
      },
      toast() {},
      invalidate() {
        throw new Error('host invalidate boom');
      },
    } as unknown as PanelContext);

    inst.render?.(new Set());
    const specBtns = el.findAll(
      (n) => n.tagName === 'BUTTON' && Boolean(n.dataset.spectacle) && !n.hidden,
    );
    expect(specBtns).toHaveLength(1);
    expect(specBtns[0]?.dataset.spectacle).toBe('dawn');
    expect(specBtns[0]?.textContent).toBe('Rim Dawn');

    // Throwing host callbacks must not abort state updates or break slider drag teardown.
    expect(() => specBtns[0]?.dispatch('click')).not.toThrow();
    expect(setCalls).toContainEqual({ dayFraction: 0.35 });

    const pauseBtn = el.findAll((n) => n.attrs.get('data-action') === 'pause')[0];
    expect(() => pauseBtn?.dispatch('click')).not.toThrow();
    expect(setCalls).toContainEqual({ timeScale: 0 });

    const speedInput = el.findAll((n) => n.tagName === 'INPUT')[0];
    speedInput?.dispatch('pointerdown', { pointerId: 9 });
    expect(() => speedInput?.dispatch('pointerup', { pointerId: 9 })).not.toThrow();

    inst.destroy?.();
  });
});
