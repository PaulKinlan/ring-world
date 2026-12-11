import { describe, expect, it } from 'vitest';
import {
  type CapabilityCountBucketInput,
  type CapabilityEventRowInput,
  MAX_CAPABILITY_EVENT_ROWS,
  summarizeChromeCapabilities,
} from './chrome-caps.ts';

describe('summarizeChromeCapabilities', () => {
  it('returns clean zeroed defaults when no telemetry is present', () => {
    const res = summarizeChromeCapabilities({
      eventRows: [],
      eventTotals: [],
      countBuckets: [],
      includeRecent: true,
    });

    expect(res.sampledEventRows).toBe(0);
    expect(res.totalEventRows).toBe(0);
    expect(res.truncated).toBe(false);
    expect(res.recentEvents).toEqual([]);
    expect(res.summary.storagePersist).toEqual({
      attempts: 0,
      granted: 0,
      denied: 0,
      alreadyGranted: 0,
      unsupported: 0,
      error: 0,
      eventsTotal: 0,
      grantRatePct: null,
      effectivePersistedPct: null,
      byOutcome: [],
      byTrigger: [],
      byReason: [],
    });
    expect(res.summary.cpuPerformance).toMatchObject({
      samples: 0,
      supportedCount: 0,
      unsupportedCount: 0,
      supportRatePct: null,
      hardwareConcurrency: { samples: 0, min: null, max: null, avg: null, distribution: [] },
    });
    expect(res.summary.cpuPerformance.byTier.map((t) => t.label)).toEqual([
      'unknown',
      'low',
      'medium',
      'high',
      'ultra',
    ]);
    expect(res.summary.computePressure).toMatchObject({
      sessions: 0,
      startEvents: 0,
      changeEvents: 0,
      transitionsMetric: 0,
      stateSamples: 0,
      avgLevel: null,
      maxLevel: null,
      transitions: [],
      bySource: [],
    });
    expect(res.summary.webgpuCompat).toMatchObject({
      probes: 0,
      compatOnlyCount: 0,
      coreSupportedCount: 0,
      noneFoundCount: 0,
      renderFatalTotal: 0,
      renderFatalEligible: 0,
      rescuableSharePct: null,
      byCategory: [],
      byVendor: [],
      adapters: [],
    });
  });

  it('aggregates all four Chrome capabilities without double-counting event + metric pairs', () => {
    const t = 1_700_000_000_000;
    const eventRows: CapabilityEventRowInput[] = [
      // 1) storage.persist()
      {
        received_at: t + 1,
        session: 's1',
        build: 'b1',
        name: 'storage.persist',
        data_json: JSON.stringify({
          outcome: 'granted',
          granted: true,
          trigger: 'auto',
          reason: 'world-saved',
        }),
      },
      {
        received_at: t + 2,
        session: 's2',
        build: 'b1',
        name: 'storage.persist',
        data_json: JSON.stringify({
          outcome: 'denied',
          granted: false,
          trigger: 'manual',
          reason: 'player-prompt',
        }),
      },
      {
        received_at: t + 3,
        session: 's3',
        build: 'b1',
        name: 'storage.persist',
        data_json: JSON.stringify({
          outcome: 'already-granted',
          granted: true,
          trigger: 'auto',
          reason: 'boot',
        }),
      },
      {
        received_at: t + 4,
        session: 's4',
        build: 'b1',
        name: 'storage.persist',
        data_json: JSON.stringify({
          outcome: 'unsupported',
          granted: false,
          trigger: 'auto',
          reason: 'no-storage-manager',
        }),
      },
      // 2) navigator.cpuPerformance
      {
        received_at: t + 5,
        session: 's1',
        build: 'b1',
        name: 'client.cpu_performance',
        data_json: JSON.stringify({
          tier: 3,
          label: 'high',
          supported: true,
          hardwareConcurrency: 8,
        }),
      },
      {
        received_at: t + 6,
        session: 's2',
        build: 'b1',
        name: 'client.cpu_performance',
        data_json: JSON.stringify({
          tier: 1,
          label: 'low',
          supported: true,
          hardwareConcurrency: 4,
        }),
      },
      {
        received_at: t + 7,
        session: 's3',
        build: 'b1',
        name: 'client.cpu_performance',
        data_json: JSON.stringify({
          tier: 0,
          label: 'unknown',
          supported: false,
          hardwareConcurrency: null,
        }),
      },
      // 3) Compute Pressure
      {
        received_at: t + 8,
        session: 's1',
        build: 'b1',
        name: 'web.pressure.start',
        data_json: JSON.stringify({ state: 'nominal', level: 0, source: 'cpu' }),
      },
      {
        received_at: t + 9,
        session: 's1',
        build: 'b1',
        name: 'web.pressure.change',
        data_json: JSON.stringify({
          from: 'nominal',
          to: 'serious',
          level: 2,
          source: 'cpu',
        }),
      },
      // 4) WebGPU Compat vs render.fatal
      {
        received_at: t + 10,
        session: 's2',
        build: 'b1',
        name: 'render.fatal',
        data_json: JSON.stringify({ reason: 'No WebGPU adapter', category: 'no-adapter' }),
      },
      {
        received_at: t + 11,
        session: 's3',
        build: 'b1',
        name: 'render.fatal',
        data_json: JSON.stringify({
          reason: 'adapter.requestDevice rejected',
          category: 'device-create',
        }),
      },
      {
        received_at: t + 12,
        session: 's4',
        build: 'b1',
        name: 'render.fatal',
        data_json: JSON.stringify({ reason: 'Device lost later', category: 'device-lost' }),
      },
      {
        received_at: t + 13,
        session: 's2',
        build: 'b1',
        name: 'web.gpu.compat',
        data_json: JSON.stringify({
          reason: 'No WebGPU adapter',
          category: 'no-adapter',
          found: true,
          compatOnly: true,
          core: false,
          vendor: 'intel',
          architecture: 'gen-12',
          device: 'iris-xe',
          description: 'Intel Iris Xe GLES compat',
        }),
      },
      {
        received_at: t + 14,
        session: 's3',
        build: 'b1',
        name: 'web.gpu.compat',
        data_json: JSON.stringify({
          reason: 'requestDevice failed',
          category: 'device-create',
          found: false,
          compatOnly: false,
          core: false,
        }),
      },
    ];

    const countBuckets: CapabilityCountBucketInput[] = [
      { name: 'storage.persist.attempt', bucket_value: 1, samples: 2, total: 2 },
      { name: 'storage.persist.granted', bucket_value: 1, samples: 1, total: 1 },
      { name: 'storage.persist.denied', bucket_value: 1, samples: 1, total: 1 },
      { name: 'storage.persist.already_granted', bucket_value: 1, samples: 1, total: 1 },
      { name: 'storage.persist.unsupported', bucket_value: 1, samples: 1, total: 1 },
      // 7 nominal (0), 2 fair (1), 1 serious (2) => 10 samples, avg = 0.4
      { name: 'web.pressure.state', bucket_value: 0, samples: 7, total: 0 },
      { name: 'web.pressure.state', bucket_value: 1, samples: 2, total: 2 },
      { name: 'web.pressure.state', bucket_value: 2, samples: 1, total: 2 },
      { name: 'web.pressure.transitions', bucket_value: 1, samples: 1, total: 1 },
      { name: 'web.gpu.compat_only', bucket_value: 1, samples: 1, total: 1 },
    ];

    const res = summarizeChromeCapabilities({
      eventRows,
      eventTotals: [],
      countBuckets,
      includeRecent: true,
      recentLimit: 5,
    });

    expect(res.recentEvents).toHaveLength(5);
    expect(res.summary.storagePersist).toMatchObject({
      attempts: 2,
      granted: 1,
      denied: 1,
      alreadyGranted: 1,
      unsupported: 1,
      error: 0,
      eventsTotal: 4,
      grantRatePct: 50,
      effectivePersistedPct: 50,
    });
    expect(res.summary.storagePersist.byTrigger).toEqual([
      {
        trigger: 'auto',
        attempts: 1,
        granted: 1,
        denied: 0,
        alreadyGranted: 1,
        unsupported: 1,
        error: 0,
        grantRatePct: 100,
      },
      {
        trigger: 'manual',
        attempts: 1,
        granted: 0,
        denied: 1,
        alreadyGranted: 0,
        unsupported: 0,
        error: 0,
        grantRatePct: 0,
      },
    ]);

    expect(res.summary.cpuPerformance).toMatchObject({
      samples: 3,
      supportedCount: 2,
      unsupportedCount: 1,
      supportRatePct: 66.7,
      hardwareConcurrency: {
        samples: 2,
        min: 4,
        max: 8,
        avg: 6,
        distribution: [
          { cores: 4, count: 1 },
          { cores: 8, count: 1 },
        ],
      },
    });
    expect(res.summary.cpuPerformance.byTier.find((r) => r.tier === 3)).toEqual({
      tier: 3,
      label: 'high',
      count: 1,
      sharePct: 33.3,
    });

    expect(res.summary.computePressure).toMatchObject({
      sessions: 1,
      startEvents: 1,
      changeEvents: 1,
      transitionsMetric: 1,
      stateSamples: 10,
      avgLevel: 0.4,
      maxLevel: 2,
      transitions: [{ from: 'nominal', to: 'serious', count: 1 }],
      bySource: [{ source: 'cpu', count: 2 }],
    });
    expect(res.summary.computePressure.byState).toEqual([
      { state: 'nominal', level: 0, gaugeSamples: 7, eventReadings: 1, sharePct: 70 },
      { state: 'fair', level: 1, gaugeSamples: 2, eventReadings: 0, sharePct: 20 },
      { state: 'serious', level: 2, gaugeSamples: 1, eventReadings: 1, sharePct: 10 },
      { state: 'critical', level: 3, gaugeSamples: 0, eventReadings: 0, sharePct: 0 },
    ]);

    expect(res.summary.webgpuCompat).toMatchObject({
      probes: 2,
      compatOnlyCount: 1,
      coreSupportedCount: 0,
      noneFoundCount: 1,
      renderFatalTotal: 3,
      renderFatalEligible: 2,
      rescuableSharePct: 50,
    });
    expect(res.summary.webgpuCompat.adapters).toEqual([
      {
        vendor: 'intel',
        architecture: 'gen-12',
        device: 'iris-xe',
        description: 'Intel Iris Xe GLES compat',
        probes: 1,
        compatOnly: 1,
        coreSupported: 0,
      },
    ]);
  });

  it('guards against malformed JSON, prototype-pollution keys, and reports truncation cleanly', () => {
    const res = summarizeChromeCapabilities({
      eventRows: [
        {
          received_at: 100,
          session: 's1',
          build: 'b1',
          name: 'storage.persist',
          data_json: '{bad json',
        },
        {
          received_at: 200,
          session: 's1',
          build: 'b1',
          name: 'storage.persist',
          data_json: '{"outcome":"__proto__","trigger":"constructor","reason":"prototype\n\u0007"}',
        },
      ],
      eventTotals: [{ name: 'storage.persist', n: MAX_CAPABILITY_EVENT_ROWS + 42 }],
      includeRecent: true,
    });

    expect(res.truncated).toBe(true);
    expect(res.totalEventRows).toBe(MAX_CAPABILITY_EVENT_ROWS + 42);
    expect(res.summary.storagePersist.byOutcome.map((o) => o.outcome)).toEqual(['unknown']);
    expect(res.summary.storagePersist.byTrigger.map((t) => t.trigger)).toEqual(['unknown']);
    expect(res.summary.storagePersist.byReason.map((r) => r.reason)).toEqual(['unknown']);
    expect(Object.prototype).not.toHaveProperty('evil');
  });
});
