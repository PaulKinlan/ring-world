import { describe, expect, it } from 'vitest';
import {
  alignEvenClipDimensions,
  type ClipCaptureCanvasLike,
  type ClipCaptureRuntimeGlobals,
  type ClipEncodedVideoChunkLike,
  createFlightClipCapture,
  encodeEbmlVintSize,
  muxWebmVideoTrack,
  probeClipCaptureSupport,
} from './index.ts';

function containsAscii(haystack: Uint8Array, needle: string): boolean {
  const bytes = new TextEncoder().encode(needle);
  outer: for (let i = 0; i <= haystack.byteLength - bytes.byteLength; i++) {
    for (let j = 0; j < bytes.byteLength; j++) {
      if (haystack[i + j] !== bytes[j]) continue outer;
    }
    return true;
  }
  return false;
}

function makeMockCanvas(width = 1280, height = 720): ClipCaptureCanvasLike {
  return { width, height };
}

describe('clip-capture (WebCodecs VideoEncoder + WebM muxer + fallback, #4800)', () => {
  it('enforces 0 B cold-boot footprint by never statically or eagerly importing clip-capture or output-device on bare /', () => {
    const coldBootFiles = {
      ...import.meta.glob<string>(['../main.ts', '../app.ts'], {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
      ...import.meta.glob<string>(['../skeleton/*.ts', '!../skeleton/*.test.ts'], {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
      ...import.meta.glob<string>(['../flags/*.ts', '!../flags/*.test.ts'], {
        eager: true,
        query: '?raw',
        import: 'default',
      }),
    };

    expect(Object.keys(coldBootFiles).length).toBeGreaterThan(20);
    for (const [path, src] of Object.entries(coldBootFiles)) {
      expect(src, `${path} must stay decoupled from clip-capture`).not.toContain('clip-capture');
      expect(src, `${path} must stay decoupled from audio/output-device`).not.toContain(
        'output-device',
      );
    }
  });

  it('aligns odd Retina canvas dimensions cleanly and probes VP9 / H.264 / VP8 / MediaRecorder / unsupported', async () => {
    expect(alignEvenClipDimensions(2429, 1518)).toEqual({ width: 2428, height: 1518 });
    expect(alignEvenClipDimensions(1, 3)).toEqual({ width: 2, height: 2 });

    expect(await probeClipCaptureSupport({ globals: {} })).toEqual({
      backend: 'unsupported',
      webcodecsSupported: false,
      mediaRecorderSupported: false,
      selectedCodec: null,
      supportedCodecs: [],
      mediaRecorderMimeType: null,
    });

    const probed: string[] = [];
    class MockEncoder {
      static async isConfigSupported(cfg: { codec: string }) {
        probed.push(cfg.codec);
        return { supported: cfg.codec === 'vp8' || cfg.codec.startsWith('avc1') };
      }
      configure() {}
      encode() {}
      async flush() {}
      close() {}
    }
    class MockFrame {
      close() {}
    }
    const report = await probeClipCaptureSupport({
      width: 2429,
      height: 1518,
      fps: 60,
      globals: {
        VideoEncoder: MockEncoder as never,
        VideoFrame: MockFrame as never,
      },
    });
    expect(probed).toEqual(['vp09.00.10.08', 'avc1.42001E', 'vp8']);
    expect(report.backend).toBe('webcodecs');
    // Prefers WebM-native VP8 over H.264 Matroska when both are supported.
    expect(report.selectedCodec?.id).toBe('vp8');
    expect(report.supportedCodecs.map((c) => c.id)).toEqual(['h264', 'vp8']);

    // Falls back to MediaRecorder when all WebCodecs candidates report unsupported.
    class UnsupportedEncoder extends MockEncoder {
      static override async isConfigSupported() {
        return { supported: false };
      }
    }
    class MockRecorder {
      static isTypeSupported(mime: string) {
        return mime === 'video/webm;codecs=vp8';
      }
      ondataavailable = null;
      onstop = null;
      onerror = null;
      start() {}
      stop() {}
    }
    const fallback = await probeClipCaptureSupport({
      globals: {
        VideoEncoder: UnsupportedEncoder as never,
        VideoFrame: MockFrame as never,
        MediaRecorder: MockRecorder as never,
      },
    });
    expect(fallback.backend).toBe('mediarecorder');
    expect(fallback.mediaRecorderMimeType).toBe('video/webm;codecs=vp8');
  });

  it('muxes valid WebM EBML header, Tracks, Clusters & SimpleBlocks across multi-second and non-zero offsets', () => {
    expect(Array.from(encodeEbmlVintSize(5))).toEqual([0x85]);
    expect(Array.from(encodeEbmlVintSize(200))).toEqual([0x40, 0xc8]);

    const bytes = muxWebmVideoTrack(
      [
        { data: new Uint8Array([0xaa, 0xbb, 0xcc]), timestampUs: 5_000_000, isKeyFrame: true },
        { data: new Uint8Array([0xdd, 0xee]), timestampUs: 5_016_667, isKeyFrame: false },
        { data: new Uint8Array([0x11, 0x22]), timestampUs: 17_500_000, isKeyFrame: true },
      ],
      {
        width: 1280,
        height: 720,
        codecId: 'V_VP9',
        container: 'webm',
        durationMs: 12_516,
      },
    );

    // Starts with EBML Header ID 0x1A45DFA3 and contains WebM doctype + V_VP9 + frame payloads.
    expect(Array.from(bytes.slice(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    expect(containsAscii(bytes, 'webm')).toBe(true);
    expect(containsAscii(bytes, 'V_VP9')).toBe(true);
    expect(containsAscii(bytes, 'arcward-clip-capture')).toBe(true);
    // Two Clusters (0x1F43B675) emitted because 17.5s - 5.0s > 10s max cluster span.
    let clusterCount = 0;
    for (let i = 0; i <= bytes.byteLength - 4; i++) {
      if (
        bytes[i] === 0x1f &&
        bytes[i + 1] === 0x43 &&
        bytes[i + 2] === 0xb6 &&
        bytes[i + 3] === 0x75
      ) {
        clusterCount++;
      }
    }
    expect(clusterCount).toBe(2);
  });

  it('captures 60 fps WebCodecs frames into a WebM Blob and guarantees frame.close() + encoder.close()', async () => {
    let closedFrames = 0;
    let createdFrames = 0;
    let encoderClosed = 0;
    let encoderConfigured: Record<string, unknown> | null = null;
    let queueSize = 0;

    class MockVideoFrame {
      close() {
        closedFrames++;
      }
    }
    class MockVideoEncoder {
      static async isConfigSupported(cfg: { codec: string }) {
        return { supported: cfg.codec === 'vp09.00.10.08' };
      }
      state = 'configured';
      readonly #output: (chunk: ClipEncodedVideoChunkLike) => void;
      constructor(init: { output: (chunk: ClipEncodedVideoChunkLike) => void }) {
        this.#output = init.output;
      }
      get encodeQueueSize() {
        return queueSize;
      }
      configure(cfg: Record<string, unknown>) {
        encoderConfigured = cfg;
      }
      encode(_frame: MockVideoFrame, opts?: { keyFrame?: boolean }) {
        const payload = new Uint8Array([0x01, 0x02, 0x03, 0x04]);
        this.#output({
          type: opts?.keyFrame ? 'key' : 'delta',
          timestamp: createdFrames * 16_667,
          byteLength: payload.byteLength,
          copyTo(dst) {
            (dst as Uint8Array).set(payload);
          },
        });
      }
      async flush() {}
      close() {
        this.state = 'closed';
        encoderClosed++;
      }
    }

    const TrackingFrame = class extends MockVideoFrame {
      constructor() {
        super();
        createdFrames++;
      }
    };

    const globals: ClipCaptureRuntimeGlobals = {
      VideoEncoder: MockVideoEncoder as never,
      VideoFrame: TrackingFrame as never,
    };

    const session = await createFlightClipCapture({
      canvas: makeMockCanvas(2429, 1518),
      fps: 60,
      maxDurationMs: 100,
      maxEncodeQueueSize: 2,
      globals,
    });
    expect(session.backend).toBe('webcodecs');
    expect(session.width).toBe(2428);
    expect(session.height).toBe(1518);
    expect(encoderConfigured).toMatchObject({ width: 2428, height: 1518, framerate: 60 });

    expect(session.captureFrame(0)).toBe(true);
    // Backpressure drops frame before allocating VideoFrame.
    queueSize = 2;
    expect(session.captureFrame(16_667)).toBe(false);
    queueSize = 0;
    expect(session.captureFrame(16_667)).toBe(true);
    // Exceeding maxDurationMs stops capturing cleanly without failing the already-encoded clip.
    expect(session.captureFrame(120_000)).toBe(false);

    const res = await session.finish();
    expect(res.ok).toBe(true);
    if (res.ok) {
      expect(res.backend).toBe('webcodecs');
      expect(res.codec).toBe('vp09.00.10.08');
      expect(res.mimeType).toBe('video/webm;codecs=vp9');
      expect(res.framesCaptured).toBe(2);
      expect(res.framesDropped).toBe(1);
      expect(res.blob.size).toBeGreaterThan(40);
      const outBytes = new Uint8Array(await res.blob.arrayBuffer());
      expect(Array.from(outBytes.slice(0, 4))).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
    }
    expect(createdFrames).toBe(2);
    expect(closedFrames).toBe(2);
    expect(encoderClosed).toBe(1);
  });

  it('closes VideoFrame and VideoEncoder even if encode() throws, respects maxBytes, and supports abort()', async () => {
    let closedFrames = 0;
    let closedEncoders = 0;

    class ThrowingEncoder {
      static async isConfigSupported() {
        return { supported: true };
      }
      state = 'configured';
      readonly #output: (chunk: ClipEncodedVideoChunkLike) => void;
      constructor(init: { output: (chunk: ClipEncodedVideoChunkLike) => void }) {
        this.#output = init.output;
      }
      configure() {}
      encode() {
        this.#output({
          type: 'key',
          timestamp: 0,
          byteLength: 512,
          copyTo() {},
        });
        throw new Error('encode boom');
      }
      async flush() {}
      close() {
        this.state = 'closed';
        closedEncoders++;
      }
    }
    class MockFrame {
      close() {
        closedFrames++;
      }
    }

    const failSession = await createFlightClipCapture({
      canvas: makeMockCanvas(),
      maxBytes: 256,
      globals: { VideoEncoder: ThrowingEncoder as never, VideoFrame: MockFrame as never },
    });
    expect(failSession.captureFrame(0)).toBe(false);
    expect(closedFrames).toBe(1);
    expect(closedEncoders).toBe(1);
    const failRes = await failSession.finish();
    expect(failRes.ok).toBe(false);
    if (!failRes.ok) {
      expect(['size-exceeded', 'error']).toContain(failRes.reason);
    }

    // Abort mid-stream cleanly releases encoder and returns reason:'aborted'.
    closedFrames = 0;
    closedEncoders = 0;
    class GoodEncoder {
      static async isConfigSupported() {
        return { supported: true };
      }
      state = 'configured';
      configure() {}
      encode() {}
      async flush() {}
      close() {
        this.state = 'closed';
        closedEncoders++;
      }
    }
    const abortSession = await createFlightClipCapture({
      canvas: makeMockCanvas(),
      globals: { VideoEncoder: GoodEncoder as never, VideoFrame: MockFrame as never },
    });
    expect(abortSession.captureFrame(0)).toBe(true);
    abortSession.abort();
    abortSession.abort();
    const aborted = await abortSession.finish();
    expect(aborted).toMatchObject({ ok: false, backend: 'webcodecs', reason: 'aborted' });
    expect(closedFrames).toBe(1);
    expect(closedEncoders).toBe(1);
  });

  it('uses MediaRecorder fallback cleanly and stops stream tracks on finish and unsupported runtimes', async () => {
    let tracksStopped = 0;
    class FallbackRecorder {
      static isTypeSupported(m: string) {
        return m === 'video/webm;codecs=vp8';
      }
      state = 'inactive';
      ondataavailable: ((ev: { data: Blob }) => void) | null = null;
      onstop: (() => void) | null = null;
      onerror = null;
      start() {
        this.state = 'recording';
        this.ondataavailable?.({
          data: new Blob([new Uint8Array([1, 2, 3, 4])], { type: 'video/webm' }),
        });
      }
      stop() {
        this.state = 'inactive';
        this.onstop?.();
      }
    }

    const session = await createFlightClipCapture({
      canvas: {
        width: 800,
        height: 600,
        captureStream: () => ({
          getTracks: () => [{ stop: () => tracksStopped++ }],
        }),
      },
      globals: { MediaRecorder: FallbackRecorder as never },
    });
    expect(session.backend).toBe('mediarecorder');
    expect(session.captureFrame()).toBe(true);
    const out = await session.finish();
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.backend).toBe('mediarecorder');
      expect(out.blob.size).toBe(4);
    }
    expect(tracksStopped).toBe(1);

    const unsupported = await createFlightClipCapture({
      canvas: makeMockCanvas(),
      globals: {},
    });
    expect(unsupported.backend).toBe('unsupported');
    expect(unsupported.captureFrame()).toBe(false);
    expect(await unsupported.finish()).toMatchObject({
      ok: false,
      backend: 'unsupported',
      reason: 'unsupported',
    });
  });
});
