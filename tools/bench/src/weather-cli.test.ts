import { expect, it, vi } from 'vitest';
import { main } from './cli.ts';

// Exercise discovery, the real CLI and GPU runner without depending on a hardware adapter.
const fixture = vi.hoisted(() => ({
  rain: 1,
  skip: 0,
  flashes: [] as { scene: string; viewport: { width: number; height: number } | undefined }[],
  measured: [] as { scene: string; viewport: { width: number; height: number } | undefined }[],
  scene: '',
  viewport: undefined as { width: number; height: number } | undefined,
}));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
}));
vi.mock('playwright', () => {
  const close = async () => {};
  const adapter = { vendor: 'apple', architecture: 'metal-3', description: 'test' };
  const makePage = (viewport: { width: number; height: number } | undefined) => ({
    close,
    on() {},
    goto: close,
    waitForFunction: close,
    addInitScript(_: unknown, scene: { id: string }) {
      fixture.scene = scene.id;
      fixture.viewport = viewport;
    },
    async evaluate() {
      const scene = fixture.scene;
      if (!scene) return { adapter, timestamps: true };
      fixture.measured.push({ scene, viewport });
      const ms = scene.includes('skip') ? fixture.skip : scene.includes('rain') ? fixture.rain : 1;
      return {
        scene,
        adapter,
        firstFrameMs: 1,
        errors: [],
        isSoftwareAdapter: false,
        passes: { 'gpu.weather': { count: 10, p95: ms, max: ms } },
      };
    },
    async screenshot() {
      return new Uint8Array();
    },
  });
  return {
    chromium: {
      launch: async () => ({
        close,
        version: () => 'test',
        newContext: async (opts?: { viewport?: { width: number; height: number } }) => ({
          close,
          newPage: async () => makePage(opts?.viewport),
        }),
      }),
    },
  };
});
vi.mock('../visual/png.ts', () => ({ decodePng: () => ({}) }));
vi.mock('./flash.ts', () => ({
  analyzeRgbaFlashFrames() {
    fixture.flashes.push({ scene: fixture.scene, viewport: fixture.viewport });
    return { passed: !fixture.scene.includes('hifi') };
  },
}));

it.each([
  [0, 0, /zero GPU work/],
  [1, 1, /fast-skip emitted GPU work/],
  [1, 0, /flash check failed/],
] as const)(
  'rejects invalid weather measurements (rain %s, skip %s) and measures laptop at 1080p and hero at 1440p',
  async (rain, skip, error) => {
    Object.assign(fixture, {
      rain,
      skip,
      flashes: [],
      measured: [],
      scene: '',
      viewport: undefined,
    });
    await expect(
      main(['--gpu-check', 'render-weather', '--url', 'http://localhost', '--json']),
    ).rejects.toThrow(error);
    expect(fixture.measured.slice(0, 3)).toEqual([
      { scene: 'weather-rain-storm-laptop', viewport: { width: 1920, height: 1080 } },
      { scene: 'weather-snow-squall-hero', viewport: { width: 2560, height: 1440 } },
      { scene: 'weather-clear-skip-hero', viewport: { width: 2560, height: 1440 } },
    ]);
    if (rain && !skip)
      expect(fixture.flashes).toEqual([
        { scene: 'weather-rain-storm-laptop', viewport: { width: 1280, height: 720 } },
        { scene: 'weather-hifi-storm-flash-hero', viewport: { width: 1280, height: 720 } },
      ]);
  },
);
