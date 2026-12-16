// Unit tests for mobile worldgen worker capping in `configureTier` / `mobileGenWorkerCap` (#6404).
import { describe, expect, it } from 'vitest';
import type { AppOptions } from '../../app.ts';
import { configureTier, mobileGenWorkerCap, type TierEnv } from './configure.ts';

function mockEnv(over: Partial<TierEnv> = {}): TierEnv {
  return {
    coarsePointer: true,
    forced: false,
    fixedScale: false,
    hasWebGPU: true,
    search: '',
    href: 'https://arcward.app/r/amber-hollow',
    userAgent: 'Mozilla/5.0 Mobile',
    doc: {} as Document,
    dpr: () => 3,
    now: () => 0,
    later: () => {},
    ...over,
  };
}

function mockBoot(over: Partial<AppOptions> = {}): AppOptions {
  return {
    canvas: {} as HTMLCanvasElement,
    message: {} as HTMLElement,
    workers: () => ({ addEventListener() {}, removeEventListener() {} }) as unknown as Worker,
    ...over,
  };
}

describe('mobileGenWorkerCap & configureTier genWorkers (#6404)', () => {
  it('caps phones, low-RAM tablets, and iOS/Safari (no deviceMemory) to 1 worldgen worker', () => {
    // 6-core iPhone (no deviceMemory exposed on Safari)
    expect(mobileGenWorkerCap(mockEnv({ cores: 6, screenMinPx: 390 }))).toBe(1);
    // 8-core flagship Android phone (8 GiB RAM, phone screen width < 768 px)
    expect(mobileGenWorkerCap(mockEnv({ cores: 8, deviceMemoryGb: 8, screenMinPx: 412 }))).toBe(1);
    // 8-core low-RAM Android tablet (4 GiB RAM)
    expect(mobileGenWorkerCap(mockEnv({ cores: 8, deviceMemoryGb: 4, screenMinPx: 800 }))).toBe(1);
    // Unknown optional fields (e.g. minimal mock env)
    expect(mobileGenWorkerCap(mockEnv())).toBe(1);
  });

  it('allows up to 2 worldgen workers on high-RAM (>= 6 GiB, >= 6 cores, >= 768 px) tablets', () => {
    expect(mobileGenWorkerCap(mockEnv({ cores: 8, deviceMemoryGb: 8, screenMinPx: 820 }))).toBe(2);
    expect(mobileGenWorkerCap(mockEnv({ cores: 6, deviceMemoryGb: 6, screenMinPx: 768 }))).toBe(2);
    // Still capped to 1 when cores < 6
    expect(mobileGenWorkerCap(mockEnv({ cores: 4, deviceMemoryGb: 8, screenMinPx: 820 }))).toBe(1);
  });

  it('respects fine-pointer desktops, explicit caller genWorkers, boot.quality=high, and ?q=high|ultra', () => {
    expect(
      mobileGenWorkerCap(mockEnv({ coarsePointer: false, forced: true, cores: 16 })),
    ).toBeUndefined();
    expect(mobileGenWorkerCap(mockEnv({ search: '?q=high', cores: 8 }))).toBeUndefined();
    expect(mobileGenWorkerCap(mockEnv({ search: '?q=ultra', cores: 8 }))).toBeUndefined();
    expect(mobileGenWorkerCap(mockEnv({ search: '?q=low', cores: 8 }))).toBe(1);
    expect(mobileGenWorkerCap(mockEnv({ search: '?q=medium', cores: 8 }))).toBe(1);
    expect(mobileGenWorkerCap(mockEnv({ cores: 8 }), 'high')).toBeUndefined();
  });

  it('applies cap via ??= in configureTier without overwriting caller overrides', () => {
    const phone = mockBoot();
    configureTier(phone, mockEnv({ cores: 8, deviceMemoryGb: 8, screenMinPx: 390 }));
    expect(phone.quality).toBe('low');
    expect(phone.genWorkers).toBe(1);

    const tablet = mockBoot();
    configureTier(tablet, mockEnv({ cores: 8, deviceMemoryGb: 8, screenMinPx: 820 }));
    expect(tablet.quality).toBe('low');
    expect(tablet.genWorkers).toBe(2);

    const explicit = mockBoot({ genWorkers: 3 });
    configureTier(explicit, mockEnv({ cores: 8, screenMinPx: 390 }));
    expect(explicit.genWorkers).toBe(3);

    const urlHigh = mockBoot();
    configureTier(urlHigh, mockEnv({ search: '?q=high', cores: 8, screenMinPx: 390 }));
    expect(urlHigh.quality).toBeUndefined();
    expect(urlHigh.genWorkers).toBeUndefined();

    const desktopForced = mockBoot();
    configureTier(desktopForced, mockEnv({ coarsePointer: false, forced: true, cores: 16 }));
    expect(desktopForced.quality).toBeUndefined();
    expect(desktopForced.genWorkers).toBeUndefined();
  });

  it('sets state.unsupported synchronously and skips DOM overlay mount when disposed mid-import (#6876)', async () => {
    let laterFn: (() => void) | undefined;
    let createCount = 0;
    const doc = {
      getElementById: () => null,
      createElement: () => {
        createCount++;
        return {};
      },
    } as unknown as Document;
    const state = configureTier(
      mockBoot(),
      mockEnv({
        hasWebGPU: false,
        doc,
        later: (fn) => {
          laterFn = fn;
        },
      }),
    );
    expect(state).toBeDefined();
    laterFn?.();
    expect(state?.unsupported).toBe('no-webgpu');
    // Dispose before the lazy `import('./unsupported.ts')` settles.
    state?.dispose();
    await new Promise((r) => setTimeout(r, 0));
    expect(createCount).toBe(0);
  });
});
