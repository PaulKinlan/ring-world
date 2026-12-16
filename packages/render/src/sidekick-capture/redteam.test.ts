import { PROTOCOL_VERSION } from '@arcward/core';
import {
  assertCapturedPixelsMatchBaseline,
  assertPositiveImageDifference,
  REDTEAM_HIDDEN_CATEGORIES,
} from '@arcward/testkit';
import { describe, expect, it, vi } from 'vitest';
import {
  type CaptureForSidekickMessage,
  createSidekickCaptureHandler,
  SIDEKICK_HIDDEN_CATEGORIES,
  type SidekickAuthoredCategory,
  type SidekickCaptureHost,
} from './index.ts';

import { createGuardedCapture } from './visibility.ts';

function fakeWebpBuffer(payloadBytes = 16): ArrayBuffer {
  const buf = new ArrayBuffer(12 + payloadBytes);
  const u8 = new Uint8Array(buf);
  u8.set([0x52, 0x49, 0x46, 0x46], 0); // RIFF
  u8.set([0x57, 0x45, 0x42, 0x50], 8); // WEBP
  return buf;
}

function makeFramePixels(foreignVisible: boolean): Uint8Array<ArrayBuffer> {
  const width = 16;
  const height = 16;
  const rgba = new Uint8Array(new ArrayBuffer(width * height * 4));
  for (let i = 0; i < width * height; i += 1) {
    const base = i * 4;
    if (foreignVisible && i >= 128) {
      // Simulate another player's authored builds/markings/cairns/avatars in bottom half.
      rgba[base] = 240;
      rgba[base + 1] = 20;
      rgba[base + 2] = 20;
      rgba[base + 3] = 255;
    } else {
      rgba[base] = 20;
      rgba[base + 1] = 175;
      rgba[base + 2] = 45;
      rgba[base + 3] = 255;
    }
  }
  return rgba;
}

function makeCaptureRequest(
  overrides: Partial<CaptureForSidekickMessage> = {},
): CaptureForSidekickMessage {
  return {
    v: PROTOCOL_VERSION,
    type: 'captureForSidekick',
    id: 101,
    maxDim: 512,
    hideAuthoredBy: 'others',
    ...overrides,
  };
}

describe('render sidekick-capture red-team isolation (#4883)', () => {
  it.each([
    'echo-stones',
    'signal-fires',
    'expedition-traces',
    'terrain',
    'trees',
    'future-shared-pass',
  ])('refuses a shot before drawing unfiltered foreign content from %s', async (name) => {
    const draw = vi.fn(() => makeFramePixels(true));
    const guarded = createGuardedCapture({
      async captureOneShot(_opts, guard) {
        const restore = guard?.([
          { name, order: 1, init: async () => {}, setRing() {}, encode() {}, destroy() {} },
        ]);
        try {
          return { width: 16, height: 16, rgba: draw() };
        } finally {
          restore?.();
        }
      },
    });
    const handler = createSidekickCaptureHandler({
      ...guarded,
      flags: new Set(['sidekick']),
      quality: 'high',
      encodeWebp: async () => fakeWebpBuffer(),
    });
    await expect(handler.handle(makeCaptureRequest())).rejects.toThrow(name);
    expect(draw).not.toHaveBeenCalled();
  });

  it('verifies positive scene difference before hiding and excludes all foreign pixels on /w/', async () => {
    const cleanBaseline = makeFramePixels(false);
    const unfilteredScene = makeFramePixels(true);
    assertPositiveImageDifference(cleanBaseline, unfilteredScene, 'unfiltered /w/ scene');
    expect(SIDEKICK_HIDDEN_CATEGORIES).toEqual(REDTEAM_HIDDEN_CATEGORIES);

    let othersHidden = false;
    const capturedFrames: Uint8Array[] = [];
    const restoreSpy = vi.fn(() => {
      othersHidden = false;
    });

    const host: SidekickCaptureHost = {
      flags: new Set(['sidekick']),
      quality: 'high',
      preset: 'high',
      visibilityGuard: {
        coveredCategories: REDTEAM_HIDDEN_CATEGORIES,
        hideOthers() {
          othersHidden = true;
          return restoreSpy;
        },
      },
      captureOneShot: vi.fn(async () => ({
        width: 16,
        height: 16,
        rgba: makeFramePixels(!othersHidden),
      })),
      encodeWebp: vi.fn(async (rgba) => {
        capturedFrames.push(new Uint8Array(rgba));
        return fakeWebpBuffer(32);
      }),
    };

    const handler = createSidekickCaptureHandler(host);
    const result = await handler.handle(makeCaptureRequest());
    expect(result.reply.type).toBe('sidekickCapture');
    const capturedBytes = capturedFrames[0];
    expect(capturedBytes).toBeDefined();
    if (!capturedBytes) throw new Error('expected encoded capture bytes');
    assertCapturedPixelsMatchBaseline(cleanBaseline, capturedBytes);
    expect(othersHidden).toBe(false);
    expect(restoreSpy).toHaveBeenCalledTimes(1);
  });

  it('fails closed when ?flags=sidekick is off, any foreign category is omitted, or non-WebP is returned', async () => {
    const baseHost: SidekickCaptureHost = {
      flags: new Set(['sidekick']),
      quality: 'high',
      captureOneShot: async () => ({
        width: 16,
        height: 16,
        rgba: makeFramePixels(false),
      }),
      encodeWebp: async () => fakeWebpBuffer(),
    };

    await expect(
      createSidekickCaptureHandler({ ...baseHost, flags: new Set() }).handle(makeCaptureRequest()),
    ).rejects.toThrow(/sidekick flag is disabled/);

    await expect(
      createSidekickCaptureHandler(baseHost).handle(makeCaptureRequest()),
    ).rejects.toThrow(/visibility guard required/);

    for (const omitted of REDTEAM_HIDDEN_CATEGORIES) {
      const partial = REDTEAM_HIDDEN_CATEGORIES.filter(
        (cat): cat is SidekickAuthoredCategory => cat !== omitted,
      );
      await expect(
        createSidekickCaptureHandler({
          ...baseHost,
          visibilityGuard: {
            coveredCategories: partial,
            hideOthers: () => () => {},
          },
        }).handle(makeCaptureRequest()),
      ).rejects.toThrow(new RegExp(`missing category "${omitted}"`));
    }

    await expect(
      createSidekickCaptureHandler(baseHost).handle(
        makeCaptureRequest({ hideAuthoredBy: 'attacker' as never }),
      ),
    ).rejects.toThrow(/invalid hideAuthoredBy/);

    await expect(
      createSidekickCaptureHandler({
        ...baseHost,
        visibilityGuard: {
          coveredCategories: REDTEAM_HIDDEN_CATEGORIES,
          hideOthers: () => () => {},
        },
        encodeWebp: async () => new TextEncoder().encode('<script>alert(1)</script>').buffer,
      }).handle(makeCaptureRequest()),
    ).rejects.toThrow(/valid WebP/);
  });
});
