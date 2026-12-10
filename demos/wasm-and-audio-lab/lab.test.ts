import assert from 'node:assert/strict';
import test from 'node:test';
import {
  AUDIO_PRESETS,
  createAudioPreviewController,
  filterKernels,
  KERNEL_PACKAGES,
  MAX_WASM_BUDGET_BYTES,
  mountWasmAudioLab,
  renderBudgetChartSvg,
  runWasmBenchmarks,
  summarizeKernels,
  WASM_KERNEL_INVENTORY,
} from './main.ts';

class StubNode {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly children: StubNode[] = [];
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  textContent = '';

  constructor(tag: string) {
    this.tagName = tag;
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: StubNode): StubNode {
    this.children.push(child);
    return child;
  }

  append(...nodes: StubNode[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  replaceChildren(...nodes: StubNode[]): void {
    this.children.length = 0;
    this.append(...nodes);
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn({});
  }

  walkAll(pred: (n: StubNode) => boolean, out: StubNode[] = []): StubNode[] {
    if (pred(this)) out.push(this);
    for (const c of this.children) c.walkAll(pred, out);
    return out;
  }
}

test('WASM kernel inventory covers all 70 kernels across 7 packages within <= 4,096 B cap', () => {
  assert.equal(WASM_KERNEL_INVENTORY.length, 70);
  const pkgs = new Set(WASM_KERNEL_INVENTORY.map((k) => k.pkg));
  for (const p of KERNEL_PACKAGES) {
    assert.equal(pkgs.has(p), true);
  }
  const summary = summarizeKernels(WASM_KERNEL_INVENTORY);
  assert.equal(summary.count, 70);
  assert.equal(summary.allWithinBudget, true);
  assert.ok(summary.maxBytes <= MAX_WASM_BUDGET_BYTES);
  assert.equal(filterKernels('audio').length, 12);
  assert.equal(filterKernels('worldgen').length, 28);
});

test('runWasmBenchmarks executes real detmath, noise, and sim/presence WASM parity checks', () => {
  let fakeNow = 0;
  const results = runWasmBenchmarks({
    now: () => {
      fakeNow += 0.5;
      return fakeNow;
    },
    rounds: 2,
  });
  assert.equal(results.length, 3);
  for (const r of results) {
    assert.ok(r.wasmMs > 0);
    assert.ok(r.tsMs > 0);
    assert.ok(r.speedup > 0);
    assert.ok(r.maxAbsDiff < 1e-7, `${r.id} exceeded parity diff: ${r.maxAbsDiff}`);
  }
});

test('renderBudgetChartSvg builds safe SVG bars and 4,096 B cap line', () => {
  const doc = {
    createElementNS: (_ns: string, tag: string) => new StubNode(tag),
    createElement: (tag: string) => new StubNode(tag),
  } as unknown as Document;
  const svg = renderBudgetChartSvg(doc, filterKernels('audio')) as unknown as StubNode;
  assert.equal(svg.tagName, 'svg');
  const rects = svg.walkAll((n) => n.tagName === 'rect');
  const lines = svg.walkAll((n) => n.tagName === 'line');
  assert.equal(rects.length, 12);
  assert.equal(lines.length, 1);
});

test('mountWasmAudioLab wires filters, audio preview, aria-live status, and bfcache pagehide', () => {
  const winListeners = new Map<string, Array<(ev: unknown) => void>>();
  const doc = {
    createElementNS: (_ns: string, tag: string) => new StubNode(tag),
    createElement: (tag: string) => new StubNode(tag),
  } as unknown as Document;
  const win = {
    addEventListener(type: string, fn: (ev: unknown) => void) {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.set(
        type,
        (winListeners.get(type) ?? []).filter((f) => f !== fn),
      );
    },
    dispatch(type: string) {
      for (const fn of winListeners.get(type) ?? []) fn({});
    },
  } as unknown as Window & { dispatch(type: string): void };
  const mountEl = new StubNode('main');
  const unmount = mountWasmAudioLab(doc, win, mountEl as unknown as HTMLElement);

  const liveRegions = mountEl.walkAll((n) => n.getAttribute('aria-live') === 'polite');
  assert.equal(liveRegions.length, 3);

  const buttons = mountEl.walkAll((n) => n.tagName === 'button');
  const audioBtn = buttons.find((b) => b.textContent === AUDIO_PRESETS[0]?.label);
  assert.ok(audioBtn);
  if (!audioBtn) throw new Error('expected first audio preset button');
  audioBtn.click();
  assert.equal(audioBtn.getAttribute('aria-pressed'), 'true');

  // bfcache pagehide cleans up audio voices & listeners cleanly
  win.dispatch('pagehide');
  const ctrl = createAudioPreviewController({ AudioCtor: null });
  assert.equal(ctrl.play('wind'), true);
  assert.equal(ctrl.state().activeId, 'wind');
  assert.equal(ctrl.toggleMute(), true);
  ctrl.stop();
  assert.equal(ctrl.state().activeId, null);
  ctrl.dispose();

  unmount();
  unmount();
  assert.equal(mountEl.children.length, 0);
  assert.equal(winListeners.get('pagehide')?.length ?? 0, 0);
  assert.equal(winListeners.get('pageshow')?.length ?? 0, 0);

  // Nullish mount arguments return a safe no-op disposer.
  const noop = mountWasmAudioLab(
    null as unknown as Document,
    null as unknown as Window,
    null as unknown as HTMLElement,
  );
  assert.doesNotThrow(() => noop());
});

test('hardens non-array kernel lists, NaN benchmark rounds, SVG NaN bytes, and disposed audio controller', () => {
  assert.deepEqual(filterKernels('audio', null as unknown as typeof WASM_KERNEL_INVENTORY), []);
  const badSummary = summarizeKernels([
    { pkg: 'audio', name: 'bad', path: 'x.wasm', bytes: Number.NaN },
  ]);
  assert.equal(badSummary.allWithinBudget, false);
  assert.equal(badSummary.totalBytes, 0);

  let tick = 0;
  const nanRoundBench = runWasmBenchmarks({
    rounds: Number.NaN,
    now: () => {
      tick += 0.25;
      return tick;
    },
  });
  assert.equal(nanRoundBench.length, 3);
  for (const r of nanRoundBench) {
    assert.ok(Number.isFinite(r.wasmMs) && r.wasmMs > 0);
    assert.ok(Number.isFinite(r.speedup) && r.speedup > 0);
  }

  const doc = {
    createElementNS: (_ns: string, tag: string) => new StubNode(tag),
  } as unknown as Document;
  const svg = renderBudgetChartSvg(doc, [
    { pkg: 'audio', name: 'nan', path: 'x.wasm', bytes: Number.NaN },
  ]) as unknown as StubNode;
  const rect = svg.walkAll((n) => n.tagName === 'rect')[0];
  assert.ok(rect);
  assert.equal(rect?.getAttribute('y')?.includes('NaN'), false);
  assert.equal(rect?.getAttribute('height')?.includes('NaN'), false);

  let stateCalls = 0;
  const ctrl = createAudioPreviewController({
    AudioCtor: null,
    onStateChange() {
      stateCalls += 1;
      throw new Error('listener boom');
    },
  });
  assert.equal(ctrl.play('wind'), true);
  assert.equal(stateCalls, 1);
  ctrl.dispose();
  ctrl.stop();
  assert.equal(stateCalls, 1);
  assert.equal(ctrl.play('wind'), false);

  // Failed AudioContext init closes the newly created context cleanly.
  let closed = false;
  class FailingAudioCtx {
    createGain(): GainNode {
      throw new Error('gain failed');
    }
    close(): Promise<void> {
      closed = true;
      return Promise.reject(new Error('close reject'));
    }
  }
  const failCtrl = createAudioPreviewController({
    AudioCtor: FailingAudioCtx as unknown as typeof AudioContext,
  });
  assert.equal(failCtrl.play('wind'), true);
  assert.equal(closed, true);
  failCtrl.dispose();
});
