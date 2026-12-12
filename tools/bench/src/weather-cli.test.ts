import { expect, it, vi } from 'vitest';
import { main } from './cli.ts';

// Exercise discovery, the real CLI and GPU runner without depending on a hardware adapter.
const fixture = vi.hoisted(() => ({ rain: 1, skip: 0, flashes: [] as string[], scene: '' }));
vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof import('node:fs/promises')>()),
  mkdir: vi.fn(),
  writeFile: vi.fn(),
}));
vi.mock('playwright', () => {
  const close = async () => {};
  const adapter = { vendor: 'apple', architecture: 'metal-3', description: 'test' };
  const page = {
    close,
    on() {},
    goto: close,
    waitForFunction: close,
    addInitScript(_: unknown, scene: { id: string }) {
      fixture.scene = scene.id;
    },
    async evaluate() {
      const scene = fixture.scene;
      if (!scene) return { adapter, timestamps: true };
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
  };
  return {
    chromium: {
      launch: async () => ({
        close,
        version: () => 'test',
        newContext: async () => ({ close, newPage: async () => page }),
      }),
    },
  };
});
vi.mock('../visual/png.ts', () => ({ decodePng: () => ({}) }));
vi.mock('./flash.ts', () => ({
  analyzeRgbaFlashFrames() {
    fixture.flashes.push(fixture.scene);
    return { passed: !fixture.scene.includes('hifi') };
  },
}));

it.each([
  [0, 0, /zero GPU work/],
  [1, 1, /fast-skip emitted GPU work/],
  [1, 0, /flash check failed/],
] as const)(
  'rejects invalid weather measurements (rain %s, skip %s)',
  async (rain, skip, error) => {
    Object.assign(fixture, { rain, skip, flashes: [], scene: '' });
    await expect(
      main(['--gpu-check', 'render-weather', '--url', 'http://localhost', '--json']),
    ).rejects.toThrow(error);
    if (rain && !skip)
      expect(fixture.flashes).toEqual([
        'weather-rain-storm-laptop',
        'weather-hifi-storm-flash-hero',
      ]);
  },
);
