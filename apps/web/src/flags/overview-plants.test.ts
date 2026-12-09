import { OVERVIEW_PLANTS_FLAG as WORLDGEN_OVERVIEW_PLANTS_FLAG } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { AppOptions } from '../app.ts';
import { isOverviewPlantsControlMessage } from '../overview-plants/tinter.ts';
import { allFlags } from '../skeleton/flags.ts';
import overviewPlantsFlag, { OVERVIEW_PLANTS_FLAG } from './overview-plants.ts';

describe('flags/overview-plants', () => {
  it('registers in allFlags with canonical name matching @arcward/worldgen', () => {
    expect(OVERVIEW_PLANTS_FLAG).toBe(WORLDGEN_OVERVIEW_PLANTS_FLAG);
    const flags = allFlags({ './overview-plants.ts': overviewPlantsFlag });
    expect(flags).toHaveLength(1);
    expect(flags[0]?.name).toBe('overview-plants');
    expect(flags[0]?.task).toBe('worldgen-overview-plants');
  });

  it('signals only the render worker in configure() and disables cleanly on apply() teardown', () => {
    const renderPost = vi.fn();
    const simPost = vi.fn();
    const worldgenPost = vi.fn();
    const boot: AppOptions = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      workers: (kind) =>
        ({
          postMessage: kind === 'render' ? renderPost : kind === 'sim' ? simPost : worldgenPost,
        }) as unknown as Worker,
    };

    const stopConfigure = overviewPlantsFlag.configure?.(boot);
    expect(typeof stopConfigure).toBe('function');

    boot.workers?.('sim', 0);
    boot.workers?.('worldgen', 0);
    expect(simPost).not.toHaveBeenCalled();
    expect(worldgenPost).not.toHaveBeenCalled();

    boot.workers?.('render', 0);
    expect(renderPost).toHaveBeenCalledTimes(1);
    expect(isOverviewPlantsControlMessage(renderPost.mock.calls[0]?.[0])).toBe(true);
    expect(renderPost.mock.calls[0]?.[0]).toEqual({
      __arcwardOverviewPlants: true,
      enabled: true,
    });

    const stopApply = overviewPlantsFlag.apply?.({} as never);
    expect(typeof stopApply).toBe('function');

    // Stopping configure after apply has claimed the entry must not disable the active flag.
    stopConfigure?.();
    expect(renderPost).toHaveBeenCalledTimes(1);

    // Stopping apply sends enabled: false cleanly.
    stopApply?.();
    expect(renderPost).toHaveBeenCalledTimes(2);
    expect(renderPost.mock.calls[1]?.[0]).toEqual({
      __arcwardOverviewPlants: true,
      enabled: false,
    });
  });

  it('disables render worker cleanly when configure() is aborted before apply()', () => {
    const renderPost = vi.fn();
    const boot: AppOptions = {
      canvas: {} as HTMLCanvasElement,
      message: {} as HTMLElement,
      workers: () => ({ postMessage: renderPost }) as unknown as Worker,
    };
    const stopConfigure = overviewPlantsFlag.configure?.(boot);
    boot.workers?.('render', 0);
    expect(renderPost).toHaveBeenCalledWith({ __arcwardOverviewPlants: true, enabled: true });

    stopConfigure?.();
    expect(renderPost).toHaveBeenCalledWith({ __arcwardOverviewPlants: true, enabled: false });
  });
});
