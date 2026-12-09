import { describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import { defaultCraftTelemetry } from './panels/craft/format.ts';
import { mountFake } from './test-mount.ts';
import { fakeState } from './testing.ts';

describe('HUD layout non-overlap invariants (#936)', () => {
  it('keeps expanded Performance HUD from overlapping Craft instruments and Privacy pill at 1280x720', async () => {
    await page.viewport(1280, 720);
    const { root, panel, ui } = mountFake({
      initial: fakeState({
        craft: {
          ...defaultCraftTelemetry('flycycle', false),
          mounted: true,
          speedMps: 35,
          velS: 35,
          altAglM: 1.8,
          energy: 0.9,
          airDensity: 1.18,
          effectiveG: 0.74,
        },
      }),
      setCraftTier: () => {},
      setCraftReducedMotion: () => {},
      telemetry: true,
    });

    // Open Perf HUD and populate many GPU passes + render phases so content exceeds 720px height.
    ui.toggleHud(true);
    const now = performance.now();
    ui.sink.write(
      [
        'gpu.sky',
        'gpu.atmosphere',
        'gpu.terrain',
        'gpu.water',
        'gpu.waterfalls',
        'gpu.trees',
        'gpu.groundcover',
        'gpu.clouds',
        'gpu.craft',
        'gpu.reflections',
        'gpu.tonemap',
        'render.encode',
        'render.read',
        'render.submit',
        'render.uniforms',
      ].map((name) => ({
        k: 'hist' as const,
        n: name,
        th: 'render' as const,
        t: now,
        count: 60,
        p50: 0.8,
        p95: 1.2,
        p99: 1.5,
        max: 2.0,
      })),
    );
    ui.flush();

    const perfEl = panel('perf-hud');
    const craftEl = panel('craft');
    const bottomRight = root.querySelector<HTMLElement>('.aw-bottom-right');
    expect(perfEl.hidden).toBe(false);
    expect(craftEl.hidden).toBe(false);
    expect(bottomRight).toBeTruthy();

    const perfRect = perfEl.getBoundingClientRect();
    const brRect = bottomRight?.getBoundingClientRect();
    expect(brRect).toBeTruthy();
    expect(getComputedStyle(perfEl).overflowY).toBe('auto');
    expect(perfRect.bottom).toBeLessThanOrEqual((brRect?.top ?? 0) + 1);
  });

  it('positions pointer-lock hint below the Compass without overlap', async () => {
    await page.viewport(1280, 720);
    const { root, panel, ui } = mountFake();
    ui.flush();

    const compass = panel('compass');
    const lockHint = root.querySelector<HTMLElement>('.aw-lock-hint');
    expect(compass.hidden).toBe(false);
    expect(lockHint).toBeTruthy();
    if (lockHint) {
      lockHint.hidden = false;
      lockHint.classList.add('aw-show');
    }

    const cRect = compass.getBoundingClientRect();
    const hRect = lockHint?.getBoundingClientRect();
    expect(hRect).toBeTruthy();
    expect(hRect?.top ?? 0).toBeGreaterThanOrEqual(cRect.bottom - 1);
  });

  it('shifts bottom-center toast above audio-captions panel when captions are visible', async () => {
    await page.viewport(1280, 720);
    const { root, panel, ui } = mountFake();
    ui.flush();

    const captions = panel('audio-captions');
    const toast = root.querySelector<HTMLElement>('.aw-toast');
    expect(toast).toBeTruthy();

    captions.hidden = false;
    const toggle = document.createElement('button');
    toggle.className = 'aw-cap-toggle';
    toggle.textContent = 'Captions: On';
    captions.append(toggle);

    if (toast) {
      toast.textContent = 'Craft: Flycycle';
      toast.classList.add('aw-show');
    }

    const capRect = captions.getBoundingClientRect();
    const toastRect = toast?.getBoundingClientRect();
    expect(toastRect).toBeTruthy();
    expect(toastRect?.bottom ?? 9999).toBeLessThanOrEqual(capRect.top + 1);
  });
});
