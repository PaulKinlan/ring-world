import { describe, expect, it, vi } from 'vitest';
import { buildRing } from '../world.ts';
import soundscapeBootSource from './soundscape-boot.ts?raw';
import { createAudioProbeWorkerHost } from './world-probe.worker.ts';
import { createAudioWorldProbeClient } from './world-probe-client.ts';
import {
  AUDIO_PROBE_PACKED_FLOATS,
  createMutableAcousticProbe,
  packAcousticProbeResult,
  unpackAcousticProbeResult,
} from './world-probe-protocol.ts';

describe('off-main-thread audio-soundscape world probe worker (Rank #4)', () => {
  it('keeps soundscape-boot.ts completely free of @arcward/worldgen imports', () => {
    expect(soundscapeBootSource).not.toContain('@arcward/worldgen');
  });

  it('packs and unpacks 14-Float64 probe results losslessly with zero-length guards', () => {
    const packed = packAcousticProbeResult(
      {
        groundH: 142.5,
        submerged: 0.1,
        waterProximity: 0.65,
        waterFlow: 0.8,
        waterPan: -0.4,
        waterfallProximity: 0.3,
        waterfallPan: 0.7,
        shelter: 0.25,
        cliffEcho: 0.5,
        foliageRustle: 0.45,
        biomeChorus: 0.6,
        wetness: 0.72,
        surfaceMaterial: 'foundation',
      },
      0.88,
    );
    expect(packed.length).toBe(AUDIO_PROBE_PACKED_FLOATS);
    const out = createMutableAcousticProbe();
    const hall = unpackAcousticProbeResult(packed.buffer as ArrayBuffer, out);
    expect(hall).toBeCloseTo(0.88, 6);
    expect(out.groundH).toBeCloseTo(142.5, 6);
    expect(out.waterPan).toBeCloseTo(-0.4, 6);
    expect(out.surfaceMaterial).toBe('foundation');

    expect(unpackAcousticProbeResult(new ArrayBuffer(8), out)).toBe(0);
  });

  it('runs worldgen queries inside worker host, enforces single-flight & deadband, and terminates cleanly', async () => {
    const worldgen = await import('@arcward/worldgen');
    const host = createAudioProbeWorkerHost(worldgen);
    const { spec } = buildRing('amber-hollow', { ringClass: 'tuned' });

    const listeners = new Set<(ev: MessageEvent) => void>();
    const posted: unknown[] = [];
    const terminate = vi.fn();
    let deferReplies = false;
    const queuedReplies: MessageEvent[] = [];

    const fakeWorker = {
      addEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
        if (type === 'message') listeners.add(fn);
      },
      removeEventListener: (type: string, fn: (ev: MessageEvent) => void) => {
        if (type === 'message') listeners.delete(fn);
      },
      postMessage: (msg: unknown) => {
        // Ignore detmath seed control messages.
        if (
          msg &&
          typeof msg === 'object' &&
          'type' in msg &&
          (msg as { type: string }).type === 'detmath-seed'
        ) {
          return;
        }
        posted.push(msg);
        const res = host.onMessage(msg as Parameters<typeof host.onMessage>[0]);
        if (!res) return;
        const ev = { data: res } as MessageEvent;
        if (deferReplies) {
          queuedReplies.push(ev);
        } else {
          for (const fn of listeners) fn(ev);
        }
      },
      terminate,
    } as unknown as Worker;

    const client = createAudioWorldProbeClient({ createWorker: () => fakeWorker });
    expect(client.offThread).toBe(true);

    // First probe sends ring + probe and populates latest snapshot synchronously via fake worker.
    client.requestProbe(spec, { ts0: 0, s: 10, u: 0, h: 12 }, 0, 1, 30_000);
    const latest1 = client.getLatest();
    expect(latest1.probe).toBeDefined();
    expect(Number.isFinite(latest1.probe?.groundH ?? Number.NaN)).toBe(true);
    const countAfterFirst = posted.filter((m) => (m as { type?: string }).type === 'probe').length;
    expect(countAfterFirst).toBe(1);

    // Stationary deadband (< 0.5 m & < 0.05 rad) skips redundant worker messages.
    client.requestProbe(spec, { ts0: 0, s: 10.1, u: 0.1, h: 12 }, 0.01, 1, 30_000);
    expect(posted.filter((m) => (m as { type?: string }).type === 'probe')).toHaveLength(1);

    // Single-flight backpressure: while a probe is in flight, additional polls do not queue up.
    deferReplies = true;
    client.requestProbe(spec, { ts0: 0, s: 25, u: 0, h: 12 }, 0.4, 1, 30_000);
    client.requestProbe(spec, { ts0: 0, s: 40, u: 0, h: 12 }, 0.8, 1, 30_000);
    expect(posted.filter((m) => (m as { type?: string }).type === 'probe')).toHaveLength(2);

    // Ring change drops stale in-flight result cleanly.
    const { spec: spec2 } = buildRing('cobalt-arch', { ringClass: 'tuned' });
    client.setRing(spec2);
    for (const staleEv of queuedReplies.splice(0)) {
      for (const fn of listeners) fn(staleEv);
    }
    expect(client.getLatest().probe).toBeUndefined();

    client.dispose();
    expect(terminate).toHaveBeenCalledTimes(1);
  });

  it('constructs only one RingContext per ring switch across acoustic and Builders Hall queries (#6076)', async () => {
    const worldgen = await import('@arcward/worldgen');
    let ringContextCalls = 0;
    const spiedWorldgen = {
      ...worldgen,
      ringContext: (spec: Parameters<typeof worldgen.ringContext>[0]) => {
        ringContextCalls++;
        return worldgen.ringContext(spec);
      },
    };
    const host = createAudioProbeWorkerHost(spiedWorldgen);
    const { spec: specA } = buildRing('amber-hollow', { ringClass: 'tuned' });
    const { spec: specB } = buildRing('cobalt-arch', { ringClass: 'tuned' });

    host.onMessage({ type: 'ring', ringGen: 1, spec: specA });
    expect(ringContextCalls).toBe(1);
    host.onMessage({ type: 'ring', ringGen: 2, spec: specB });
    expect(ringContextCalls).toBe(2);
    host.onMessage({ type: 'ring', ringGen: 3, spec: specA });
    expect(ringContextCalls).toBe(3);
  });
});
