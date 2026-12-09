import type { MainToRender, ObsContext, ObsRecord, RenderToMain } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { mountShaderDebugOverlay } from '../integration/shader-debug-overlay.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

function fakeAppHarness() {
  const sent: MainToRender[] = [];
  const listeners = new Set<(m: RenderToMain) => void>();
  const sinks = new Set<Sink>();
  let exitCalls = 0;

  const app = {
    hub: {
      telemetry: false,
      ctx: {} as ObsContext,
      setContext: () => {},
      addSink: (s: Sink) => sinks.add(s),
      removeSink: (s: Sink) => sinks.delete(s),
      addPort: () => {},
      flush: () => {},
      stop: () => {},
    },
    render: {
      send: (m: MainToRender) => sent.push(m),
      on: (type: string, fn: (m: RenderToMain) => void) => {
        if (type !== 'shaderDebugProbe') return () => {};
        listeners.add(fn);
        return () => listeners.delete(fn);
      },
    },
    exitPointerLock: () => {
      exitCalls++;
    },
  } as unknown as App;

  const emitProbe = (msg: Extract<RenderToMain, { type: 'shaderDebugProbe' }>) => {
    for (const fn of listeners) fn(msg);
  };
  const emitObs = (records: readonly ObsRecord[]) => {
    for (const s of sinks) s.write(records, {} as ObsContext);
  };

  return { app, sent, sinks, emitProbe, emitObs, getExitCalls: () => exitCalls };
}

describe('shader-debug UI overlay', () => {
  it('switches modes without reloading, dispatches pixel probes, renders GPU budgets, and cleans up', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    const canvas = document.createElement('canvas');
    canvas.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 1000, height: 500, right: 1000, bottom: 500 }) as DOMRect;
    parent.append(canvas);
    cleanups.push(() => parent.remove());

    const harness = fakeAppHarness();
    const unmount = mountShaderDebugOverlay({ app: harness.app, canvas, parent });
    cleanups.push(unmount);

    const depthBtn = parent.querySelector<HTMLButtonElement>('[data-shader-debug-mode="depth"]');
    expect(depthBtn).not.toBeNull();
    depthBtn?.click();
    expect(harness.sent.at(-1)).toEqual({ v: 1, type: 'setShaderDebug', mode: 'depth' });
    expect(depthBtn?.getAttribute('aria-pressed')).toBe('true');

    // Keyboard shortcuts 1-4 switch modes live.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '4' }));
    expect(harness.sent.at(-1)).toEqual({ v: 1, type: 'setShaderDebug', mode: 'distance' });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '1' }));
    expect(harness.sent.at(-1)).toEqual({
      v: 1,
      type: 'setShaderDebug',
      mode: 'split',
      splitX: 0.5,
    });

    // Split slider updates splitX cleanly.
    const slider = parent.querySelector<HTMLInputElement>('input[type="range"]');
    expect(slider).not.toBeNull();
    if (slider) {
      slider.value = '25';
      slider.dispatchEvent(new Event('input'));
    }
    expect(harness.sent.at(-1)).toEqual({
      v: 1,
      type: 'setShaderDebug',
      mode: 'split',
      splitX: 0.25,
    });

    // Probe toggle exits pointer lock, requests center probe, and clicks dispatch canvas-relative coords.
    const probeBtn = parent.querySelector<HTMLButtonElement>('[data-shader-debug-probe-toggle]');
    probeBtn?.click();
    expect(harness.getExitCalls()).toBe(1);
    expect(harness.sent.at(-1)).toEqual({
      v: 1,
      type: 'probeShaderDebug',
      normX: 0.5,
      normY: 0.5,
    });

    const layer = parent.querySelector<HTMLElement>('[data-shader-debug-probe-layer]');
    expect(layer?.hidden).toBe(false);
    expect(layer ? getComputedStyle(layer).pointerEvents : null).toBe('auto');
    layer?.dispatchEvent(
      new PointerEvent('pointerdown', { clientX: 250, clientY: 125, bubbles: true }),
    );
    expect(harness.sent.at(-1)).toEqual({
      v: 1,
      type: 'probeShaderDebug',
      normX: 0.25,
      normY: 0.25,
    });

    harness.emitProbe({
      v: 1,
      type: 'shaderDebugProbe',
      normX: 0.25,
      normY: 0.25,
      depth: 0.005,
      distanceM: 10,
      worldPos: [8, 0, -6],
      normal: [0, 0, 1],
    });
    const readoutText = parent.querySelector('[data-shader-debug-readout]')?.textContent ?? '';
    expect(readoutText).toContain('0.005000');
    expect(readoutText).toContain('10.0 m');
    expect(readoutText).toContain('(0.000, 0.000, 1.000)');

    // GPU pass histograms update side-by-side budget strip.
    harness.emitObs([
      {
        k: 'hist',
        t: 1,
        th: 'render',
        n: 'gpu.sky',
        count: 10,
        p50: 0.3,
        p95: 0.52,
        p99: 0.58,
        max: 0.6,
      },
      {
        k: 'hist',
        t: 1,
        th: 'render',
        n: 'gpu.terrain',
        count: 10,
        p50: 1.2,
        p95: 1.85,
        p99: 1.95,
        max: 2.0,
      },
    ]);
    const budgetsText = parent.querySelector('[data-shader-debug-budgets]')?.textContent ?? '';
    expect(budgetsText).toContain('sky: 0.52ms');
    expect(budgetsText).toContain('terrain: 1.85ms');

    // Clean unmount removes panel and hub sink.
    unmount();
    expect(harness.sinks.size).toBe(0);
    expect(parent.querySelector('[data-shader-debug]')).toBeNull();
  });

  it('honors dialog[open] on Escape/hotkeys, defaultPrevented, and non-text range vs text inputs (#954)', () => {
    const parent = document.createElement('div');
    document.body.append(parent);
    cleanups.push(() => parent.remove());

    const harness = fakeAppHarness();
    const unmount = mountShaderDebugOverlay({ app: harness.app, parent });
    cleanups.push(unmount);

    const probeBtn = parent.querySelector<HTMLButtonElement>('[data-shader-debug-probe-toggle]');
    const layer = parent.querySelector<HTMLElement>('[data-shader-debug-probe-layer]');
    const slider = parent.querySelector<HTMLInputElement>('input[type="range"]');
    expect(probeBtn && layer && slider).toBeTruthy();

    // Arm Probe mode.
    probeBtn?.click();
    expect(layer?.hidden).toBe(false);

    // Open modal dialog prevents Escape from canceling probing and blocks 1-4 hotkeys.
    const dlg = document.createElement('dialog');
    dlg.setAttribute('open', '');
    document.body.append(dlg);
    cleanups.push(() => dlg.remove());

    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
    expect(layer?.hidden).toBe(false);
    const sentBeforeDlg = harness.sent.length;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2', cancelable: true }));
    expect(harness.sent.length).toBe(sentBeforeDlg);
    dlg.remove();

    // defaultPrevented hotkeys are ignored cleanly.
    const prevented = new KeyboardEvent('keydown', { key: '2', cancelable: true });
    prevented.preventDefault();
    window.dispatchEvent(prevented);
    expect(harness.sent.length).toBe(sentBeforeDlg);

    // Non-text range slider still permits mode hotkeys, whereas text inputs suppress them.
    slider?.dispatchEvent(new KeyboardEvent('keydown', { key: '2', bubbles: true }));
    expect(harness.sent.at(-1)).toEqual({ v: 1, type: 'setShaderDebug', mode: 'depth' });

    const textInput = document.createElement('input');
    textInput.type = 'text';
    parent.append(textInput);
    const sentBeforeText = harness.sent.length;
    textInput.dispatchEvent(new KeyboardEvent('keydown', { key: '3', bubbles: true }));
    expect(harness.sent.length).toBe(sentBeforeText);
  });
});
