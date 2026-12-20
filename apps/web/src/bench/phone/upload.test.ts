import { describe, expect, it } from 'vitest';
import type { PhoneReport } from './summary.ts';
import {
  PERF_RUN_ENDPOINT,
  type PhoneUploadResult,
  type StandardizedPerfRunPayload,
  serializePhonePerfRun,
  submitPhonePerfRun,
} from './upload.ts';

function samplePhoneReport(overrides: Partial<PhoneReport> = {}): PhoneReport {
  return {
    v: 1,
    run: 'k7m4pq',
    scene: 'phone-walk',
    address: '/r/amber-hollow?class=small&t=0.5',
    quality: 'low',
    durationS: 30,
    frames: 1620,
    p50: 16.7,
    p95: 22.4,
    worst: 34.1,
    over20: 0.082,
    fps: 59.9,
    avgFps: 54.0,
    measuredS: 30.0,
    firstFrameMs: 412.5,
    canvas: { width: 780, height: 1688, cssWidth: 390, cssHeight: 844, dpr: 2, rawDpr: 3 },
    adapter: {
      vendor: 'apple',
      architecture: 'apple-gpu',
      description: 'Apple GPU',
    },
    features: ['texture-compression-astc'],
    timestamps: false,
    fullscreen: 'granted',
    wakeLock: 'granted',
    orientationLock: 'unsupported',
    errors: [],
    ...overrides,
  };
}

describe('/bench/phone/ standardized upload (#5449)', () => {
  it('serializes PhoneReport into collector /_/perf-run payload schema cleanly', () => {
    const payload: StandardizedPerfRunPayload = serializePhonePerfRun(
      samplePhoneReport(),
      'sha-1234',
    );
    expect(payload).toMatchObject({
      v: 1,
      run: 'k7m4pq',
      source: 'phone',
      deviceClass: 'phone',
      build: 'sha-1234',
      sceneId: 'phone-walk',
      quality: 'low',
      fpsP50: 59.9,
      frameP50Ms: 16.7,
      frameP95Ms: 22.4,
      frameP99Ms: 22.4,
      worstMs: 34.1,
      over20Ratio: 0.082,
      coldBootMs: 412.5,
      gpuVendor: 'apple',
      gpuArch: 'apple-gpu',
    });
  });

  it('keeps recognized families but never forwards arbitrary adapter strings', () => {
    for (const [vendor, architecture, gpuVendor, gpuArch] of [
      [' Qualcomm ', 'ADRENO-7XX ', 'qualcomm', 'adreno-7xx'],
      ['arm', 'mali-device-42', 'arm', 'unknown'],
      ['apple-private', 'apple-gpu-private', 'unknown', 'unknown'],
      ['', ' ', 'unknown', 'unknown'],
    ] as const) {
      const report = samplePhoneReport({ adapter: { vendor, architecture, description: '' } });
      expect(serializePhonePerfRun(report)).toMatchObject({ gpuVendor, gpuArch });
    }
  });

  it('skips network POST completely when telemetryAllowed is false', async () => {
    let called = 0;
    const res: PhoneUploadResult = await submitPhonePerfRun(samplePhoneReport(), {
      telemetryAllowed: false,
      fetcher: (async () => {
        called += 1;
        return new Response('ok', { status: 201 });
      }) as typeof fetch,
    });
    expect(called).toBe(0);
    expect(res).toEqual({ ok: false, skippedReason: 'telemetry-off' });
  });

  it('posts JSON to /_/perf-run when allowed and treats 404 or network failure gracefully', async () => {
    let seenUrl = '';
    let seenMethod = '';
    let seenBody = '';
    const report = samplePhoneReport({
      adapter: {
        vendor: 'private-vendor',
        architecture: 'private-architecture',
        description: 'private-description',
        device: 'private-device',
      },
    });
    const okRes = await submitPhonePerfRun(report, {
      telemetryAllowed: true,
      build: 'abc9999',
      fetcher: (async (url: string | URL | Request, init?: RequestInit) => {
        seenUrl = String(url);
        seenMethod = init?.method ?? 'GET';
        seenBody = String(init?.body ?? '');
        return new Response(JSON.stringify({ ok: true }), { status: 201 });
      }) as typeof fetch,
    });
    expect(seenUrl).toBe(PERF_RUN_ENDPOINT);
    expect(seenMethod).toBe('POST');
    const body = JSON.parse(seenBody);
    expect(body).toMatchObject({ build: 'abc9999', gpuVendor: 'unknown', gpuArch: 'unknown' });
    expect(body).not.toHaveProperty('adapter');
    expect(seenBody).not.toContain('private-');
    expect(okRes).toEqual({ ok: true, status: 201 });

    const notFoundRes = await submitPhonePerfRun(samplePhoneReport(), {
      telemetryAllowed: true,
      fetcher: (async () => new Response('not found', { status: 404 })) as typeof fetch,
    });
    expect(notFoundRes).toEqual({
      ok: false,
      status: 404,
      skippedReason: 'endpoint-unavailable',
    });

    const netErrRes = await submitPhonePerfRun(samplePhoneReport(), {
      telemetryAllowed: true,
      fetcher: (async () => {
        throw new TypeError('offline');
      }) as typeof fetch,
    });
    expect(netErrRes).toEqual({ ok: false, skippedReason: 'network-error' });
  });
});
