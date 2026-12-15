// ?flags=horizon-cues (Wave 40 Pillar 4B, #5375):
// Lazily wires regional Signature World Experience decks, diegetic atmospheric Horizon Pull
// cues (`HorizonCuesPass`, order 393), serenity gating (`LifeDensityMode`), and passive
// Field Guide discovery logging under `living-ring` (`dropOnLowStart: true`), keeping bare `/`
// tick-0 preload at `0 B` and opting out cleanly during `?benchShot=1` captures.
import type { ExperiencesController } from '../experiences/boot.ts';
import { claimBootPort, closeBootPortQuietly, type FeatureFlag } from '../skeleton/flag-helpers.ts';
import { mountLazyFlag } from '../skeleton/frame-yield.ts';

export const HORIZON_CUES_FLAG = 'horizon-cues';
const HORIZON_CUES_PORT_FLAG = '__arcwardHorizonCuesPort';

const flag: FeatureFlag = {
  name: HORIZON_CUES_FLAG,
  stage: 'core',
  defaults: { group: 'living-ring', order: 13 },
  task: 'world-experiences',
  bootPorts: [{ worker: 'render', token: HORIZON_CUES_PORT_FLAG }],
  hub: {
    label: 'Horizon Cues',
    milestone: 'm3-living-ring',
    description:
      'Subtle distant atmospheric light shafts, twilight blooms & soaring spires guiding regional discovery.',
  },
  turnsOn:
    'Diegetic atmospheric Horizon Pull cues and passive Signature World Experience discoveries into Field Guide',
  apply(app) {
    const renderPort = claimBootPort(app, HORIZON_CUES_PORT_FLAG);
    if (!app.spec) {
      closeBootPortQuietly(renderPort);
      return undefined;
    }

    let stopped = false;
    let controller: ExperiencesController | undefined;

    mountLazyFlag(
      () => import('../experiences/boot.ts'),
      ({ attachExperiences }) => {
        if (stopped) {
          closeBootPortQuietly(renderPort);
          return;
        }
        controller = attachExperiences(app, ...(renderPort ? [{ renderPort }] : []));
      },
      {
        isStopped: () => stopped,
        onError: () => {
          closeBootPortQuietly(renderPort);
        },
      },
    );

    return () => {
      stopped = true;
      if (controller) {
        controller.stop();
        controller = undefined;
      } else {
        closeBootPortQuietly(renderPort);
      }
    };
  },
};

export default flag;
