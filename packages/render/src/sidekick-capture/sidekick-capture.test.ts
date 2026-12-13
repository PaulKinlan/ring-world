// Node unit tests for per-plan sidekick capture sizing, WebP validation, and fail-closed isolation (#4871).
import { PROTOCOL_VERSION } from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import {
  type CaptureForSidekickMessage,
  createSidekickCaptureHandler,
  encodeRgbaToWebp,
  isValidWebpBytes,
  resolveSidekickCaptureMaxDim,
  SIDEKICK_CAPTURE_MAX_DIM,
  SIDEKICK_CAPTURE_MIN_DIM,
  SIDEKICK_HIDDEN_CATEGORIES,
  type SidekickAuthoredCategory,
  type SidekickCaptureHost,
  type SidekickCaptureMetrics,
  type SidekickCaptureReply,
  type SidekickCaptureResult,
  type SidekickVisibilityGuard,
} from './index.ts';

function fakeWebpBuffer(payloadBytes = 16): ArrayBuffer {
  const buf = new ArrayBuffer(12 + payloadBytes);
  const u8 = new Uint8Array(buf);
  u8.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  u8.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  return buf;
}

function makeMsg(overrides: Partial<CaptureForSidekickMessage> = {}): CaptureForSidekickMessage {
  return {
    v: PROTOCOL_VERSION,
    type: 'captureForSidekick',
    id: 1,
    maxDim: 512,
    hideAuthoredBy: 'others',
    ...overrides,
  };
}

describe('sidekick-capture sizing & fail-closed handler (#4871)', () => {
  it('steps maxDim by quality tier and clamps strictly within [256, 512]', () => {
    expect(SIDEKICK_CAPTURE_MIN_DIM).toBe(256);
    expect(SIDEKICK_CAPTURE_MAX_DIM).toBe(512);
    expect(resolveSidekickCaptureMaxDim('low')).toBe(256);
    expect(resolveSidekickCaptureMaxDim('high')).toBe(512);
    expect(resolveSidekickCaptureMaxDim('high', 'low', 512)).toBe(256);
    expect(resolveSidekickCaptureMaxDim('high', 'medium', 512)).toBe(384);
    expect(resolveSidekickCaptureMaxDim('high', 'high', 512)).toBe(512);
    expect(resolveSidekickCaptureMaxDim('high', 'ultra', 1024)).toBe(512);
    expect(resolveSidekickCaptureMaxDim('high', 'high', 64)).toBe(256);
    expect(resolveSidekickCaptureMaxDim('high', 'high', 320)).toBe(320);
    expect(resolveSidekickCaptureMaxDim('low', undefined, Number.NaN)).toBe(256);
  });

  it('validates RIFF/WEBP magic headers and rejects PNG or truncated bytes', () => {
    expect(isValidWebpBytes(fakeWebpBuffer())).toBe(true);
    expect(isValidWebpBytes(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]))).toBe(
      false,
    );
    expect(isValidWebpBytes(new Uint8Array(8))).toBe(false);
  });

  it('hides others before draw, restores state unconditionally, and transfers WebP once', async () => {
    const order: string[] = [];
    const guard: SidekickVisibilityGuard = {
      coveredCategories: [...SIDEKICK_HIDDEN_CATEGORIES],
      hideOthers() {
        order.push('hide');
        return () => {
          order.push('restore');
        };
      },
    };
    const host: SidekickCaptureHost = {
      flags: new Set(['sidekick']),
      quality: 'high',
      preset: 'medium',
      visibilityGuard: guard,
      captureOneShot: vi.fn(async ({ maxDim }) => {
        order.push(`capture:${maxDim}`);
        return { width: 384, height: 216, rgba: new Uint8Array(new ArrayBuffer(384 * 216 * 4)) };
      }),
      encodeWebp: vi.fn(async () => {
        order.push('encode');
        return fakeWebpBuffer(64);
      }),
    };

    const handler = createSidekickCaptureHandler(host);
    const out: SidekickCaptureResult = await handler.handle(makeMsg({ id: 7, maxDim: 512 }));
    const reply: SidekickCaptureReply = out.reply;
    const metrics: SidekickCaptureMetrics = out.metrics;
    expect(order).toEqual(['hide', 'capture:384', 'restore', 'encode']);
    expect(reply.type).toBe('sidekickCapture');
    expect(reply.id).toBe(7);
    expect(out.transfer).toEqual([reply.webp]);
    expect(metrics.width).toBe(384);
    expect(metrics.height).toBe(216);
    expect(metrics.bytes).toBe(76);
    expect(handler.busy).toBe(false);

    // Direct encodeRgbaToWebp rejects invalid dimensions before touching canvas APIs.
    await expect(encodeRgbaToWebp(new Uint8Array(new ArrayBuffer(4)), 0, 1)).rejects.toThrow(
      /must be positive/,
    );
  });

  it('fails closed on missing flag, incomplete guard, non-WebP output, busy capture, and device loss', async () => {
    const baseHost: SidekickCaptureHost = {
      flags: new Set(['sidekick']),
      quality: 'high',
      captureOneShot: async () => ({
        width: 256,
        height: 144,
        rgba: new Uint8Array(new ArrayBuffer(256 * 144 * 4)),
      }),
      encodeWebp: async () => fakeWebpBuffer(),
    };

    // Flag off
    await expect(
      createSidekickCaptureHandler({ ...baseHost, flags: new Set() }).handle(
        makeMsg({ hideAuthoredBy: 'none' }),
      ),
    ).rejects.toThrow(/flag is disabled/);

    // Missing visibility guard for hideAuthoredBy: 'others'
    await expect(createSidekickCaptureHandler(baseHost).handle(makeMsg())).rejects.toThrow(
      /visibility guard required/,
    );

    // Incomplete category coverage (missing 'avatars')
    const partialCats: readonly SidekickAuthoredCategory[] = ['builds', 'markings', 'cairns'];
    await expect(
      createSidekickCaptureHandler({
        ...baseHost,
        visibilityGuard: { coveredCategories: partialCats, hideOthers: () => () => {} },
      }).handle(makeMsg()),
    ).rejects.toThrow(/missing category "avatars"/);

    // Restore runs even when captureOneShot throws (device loss)
    const restore = vi.fn();
    await expect(
      createSidekickCaptureHandler({
        ...baseHost,
        visibilityGuard: {
          coveredCategories: SIDEKICK_HIDDEN_CATEGORIES,
          hideOthers: () => restore,
        },
        captureOneShot: async () => {
          throw new Error('renderer destroyed during frame capture');
        },
      }).handle(makeMsg()),
    ).rejects.toThrow(/destroyed/);
    expect(restore).toHaveBeenCalledTimes(1);

    // Non-WebP bytes rejected fail-closed
    await expect(
      createSidekickCaptureHandler({
        ...baseHost,
        encodeWebp: async () =>
          new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0, 0, 0, 0, 0, 0, 0, 0]).buffer,
      }).handle(makeMsg({ hideAuthoredBy: 'none' })),
    ).rejects.toThrow(/valid WebP/);

    // Concurrent capture rejected while busy
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    const busyHandler = createSidekickCaptureHandler({
      ...baseHost,
      captureOneShot: async () => {
        await gate;
        return { width: 256, height: 144, rgba: new Uint8Array(new ArrayBuffer(256 * 144 * 4)) };
      },
    });
    const p1 = busyHandler.handle(makeMsg({ id: 1, hideAuthoredBy: 'none' }));
    expect(busyHandler.busy).toBe(true);
    await expect(busyHandler.handle(makeMsg({ id: 2, hideAuthoredBy: 'none' }))).rejects.toThrow(
      /already in progress/,
    );
    release();
    await p1;
    expect(busyHandler.busy).toBe(false);
  });
});
