// Survey system: on the rising edge of the survey input (E / pad X), casts against the
// terrain or the arch overhead and queues a `survey` message for main (20, PR 8).
//
// Auto-discovered by `packages/sim/src/core/systems.ts` (`import.meta.glob('../*/system.ts')`).
import { INPUT_BUTTONS } from '@arcward/core';
import { atlasEnabled, attachSurveyFeature } from '../atlas/state.ts';
import { discretePressCount } from '../core/input.ts';
import type { System } from '../core/types.ts';
import { getActiveDigVolume } from '../digging/state.ts';
import { isFullRingSpec } from '../player/system.ts';
import { activeWater, sharedRingContext, waterEnabled } from '../water/state.ts';
import {
  findRepairableRelayNear,
  getArtificialRepairedMask,
  repairArtificialSegment,
} from './artificial-state.ts';
import { surveyViewWithHit } from './survey.ts';

/** Survey pointer system (order 200, runs after movement systems so it surveys the new view). */
export const system: System = {
  name: 'survey',
  order: 200,
  tick(world) {
    if (!world.ring || world.path || !isFullRingSpec(world.ring)) return;
    // Cap at one raycast per tick since `world.view` is fixed for the entire tick.
    if (discretePressCount(world.input, INPUT_BUTTONS.survey, 'surveyPresses') === 0) return;
    const ctx = sharedRingContext(world.ring);
    const water = waterEnabled(world) ? activeWater(world) : null;
    const volume = getActiveDigVolume(world)?.store ?? null;
    const repairedMask = getArtificialRepairedMask(world);
    const { result, hitPos, hitDistM } = surveyViewWithHit(ctx, world.view, water, volume, {
      timeS: world.clock.timeS,
      repairedMask,
    });
    if (
      result.kind === 'ground' &&
      hitPos &&
      world.ring.light?.kind === 'artificial' &&
      world.ring.light.artificial
    ) {
      const relaySeg = findRepairableRelayNear(world.ring, hitPos, repairedMask);
      if (relaySeg !== null) {
        const { mask, changed } = repairArtificialSegment(world, relaySeg);
        if (changed) {
          world.outbox.push({ v: 1, type: 'artificialRepairs', repairedMask: mask });
        }
      }
    }
    const discovery =
      atlasEnabled(world) && hitPos !== undefined && hitDistM !== undefined
        ? attachSurveyFeature(world, world.ring, result, hitPos, hitDistM, world.view)
        : null;
    world.outbox.push({ v: 1, type: 'survey', ...result });
    if (discovery) {
      world.outbox.push(discovery);
    }
  },
};
