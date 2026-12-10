import type { ObsRecord } from '@arcward/core';
import type { Sink } from '@arcward/obs';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import { attachPerfProfiler } from './boot.ts';
import {
  recordAppRenderAdapterFlags,
  recordAppRenderReady,
  recordAppRenderSize,
} from './device.ts';
import type { PerfProfilerSnapshot } from './model.ts';

describe('perf-profiler v2 browser HUD & JSON export', () => {
  afterEach(() => {
    document.body.innerHTML = '';
    document.getElementById('aw-perf-profiler-style')?.remove();
  });

  it('renders live GPU frame timing, dynres floor & diagnosis in real Chromium DOM and copies full v2 JSON', async () => {
    const { spec } = ringSpecFromName('vurme-disdor', {});
    const sinks = new Set<Sink>();
    let copiedJson = '';
    const app = {
      address: { ring: 'vurme-disdor', overrides: {}, flags: ['perf-profiler', 'render-hifi'] },
      flags: ['perf-profiler', 'render-hifi'],
      spec,
      quality: 'high' as const,
      backingSize: { width: 2880, height: 1800, dpr: 2, quality: 'high' as const },
      hub: {
        addSink: (s: Sink) => sinks.add(s),
        removeSink: (s: Sink) => sinks.delete(s),
      },
      readLiveView: () => ({
        tick: 12,
        pos: { ts0: 0, s: 10, u: 0, h: 150 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 150 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'fly' as const,
      }),
    } as unknown as App;

    recordAppRenderReady(
      app,
      { vendor: 'apple', architecture: 'metal-3', description: 'Apple M4' },
      ['shader-f16', 'timestamp-query'],
    );
    recordAppRenderAdapterFlags(app, {
      isFallbackAdapter: false,
      hasShaderF16: true,
      hasTimestampQuery: true,
    });
    recordAppRenderSize(app, { iw: 1920, ih: 1200, cap: true });

    const ctrl = attachPerfProfiler(app, {
      copyText: async (text) => {
        copiedJson = text;
      },
    });
    try {
      // Simulate VSync drops + stale tonemap replaced by post + whole-frame GPU timing + dynres floor.
      for (let i = 0; i < 20; i++) ctrl.ring.pushFrame(16.67, 1000 + i * 16.67);
      for (let i = 0; i < 10; i++) ctrl.ring.pushFrame(33.34, 1400 + i * 33.34);

      const batch: ObsRecord[] = [
        {
          k: 'hist',
          th: 'render',
          t: 1000,
          n: 'gpu.tonemap',
          p50: 0.4,
          p95: 0.6,
          p99: 0.7,
          max: 0.8,
          count: 2,
        },
        {
          k: 'hist',
          th: 'render',
          t: 6000,
          n: 'gpu.terrain',
          p50: 6.0,
          p95: 9.2,
          p99: 10,
          max: 11,
          count: 15,
        },
        {
          k: 'hist',
          th: 'render',
          t: 6000,
          n: 'gpu.resolve',
          p50: 4.0,
          p95: 6.5,
          p99: 7,
          max: 8,
          count: 15,
        },
        {
          k: 'hist',
          th: 'render',
          t: 6000,
          n: 'gpu.frame',
          p50: 15.2,
          p95: 22.4,
          p99: 24,
          max: 25,
          count: 15,
        },
        {
          k: 'hist',
          th: 'render',
          t: 6000,
          n: 'render.gpu_span',
          p50: 19.5,
          p95: 29.0,
          p99: 31,
          max: 32,
          count: 15,
        },
        {
          k: 'event',
          th: 'render',
          t: 6000,
          n: 'render.tier-heavy',
          d: {
            tier: 'hero',
            scale: 0.65,
            gpuMs: 19.5,
            statMs: 19.5,
            budgetMs: 12,
            usesGpuTime: true,
            streak: 3,
          },
        },
      ];
      for (const s of sinks) s.write(batch, {} as Parameters<Sink['write']>[1]);

      // Open drawer with Alt+Shift+O.
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          code: 'KeyO',
          altKey: true,
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );

      const card = document.querySelector<HTMLElement>('.aw-pp-card');
      expect(card).not.toBeNull();
      expect(card?.hidden).toBe(false);
      expect(card?.textContent).toContain('gpu 15.20ms');
      expect(card?.textContent).toContain('65% floor');
      expect(card?.textContent).toContain('gpu');

      // Copy JSON via button.
      const copyBtn = [...document.querySelectorAll<HTMLButtonElement>('.aw-pp-btn')].find(
        (b) => b.textContent === 'Copy JSON',
      );
      expect(copyBtn).toBeDefined();
      copyBtn?.click();
      await Promise.resolve();
      await Promise.resolve();

      const parsed = JSON.parse(copiedJson) as PerfProfilerSnapshot;
      expect(parsed.fpsMean).toBeLessThan(parsed.fpsMedian);
      expect(parsed.fpsEst).toBe(parsed.fpsMean);
      expect(parsed.gpuFrameP50Ms).toBe(15.2);
      expect(parsed.gpuWallP50Ms).toBe(19.5);
      expect(parsed.passes.map((p) => p.pass)).toEqual(['terrain', 'resolve']);
      expect(parsed.inactivePasses?.map((p) => p.pass)).toEqual(['tonemap']);
      expect(parsed.environment.dynresAtFloor).toBe(true);
      expect(parsed.environment.hasShaderF16).toBe(true);
      expect(parsed.environment.hasTimestampQuery).toBe(true);
      expect(parsed.scene.ringClass).toBe(spec.ringClass);
      expect(parsed.scene.cameraMode).toBe('fly');
      expect(parsed.recentHitches.length).toBe(10);
      expect(parsed.diagnosis.bottleneck).toBe('gpu');
      expect(parsed.diagnosis.signals).toContain('gpu-over-16.7ms');
      expect(parsed.diagnosis.signals).toContain('dynres-at-floor');
      expect(parsed.diagnosis.signals).toContain('gpu-stall-gap');

      // Escape closes cleanly.
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Escape',
          code: 'Escape',
          bubbles: true,
          cancelable: true,
        }),
      );
      expect(card?.hidden).toBe(true);
    } finally {
      ctrl.stop();
    }
    expect(document.querySelector('.aw-pp-root')).toBeNull();
    expect(document.getElementById('aw-perf-profiler-style')).toBeNull();
  });
});
