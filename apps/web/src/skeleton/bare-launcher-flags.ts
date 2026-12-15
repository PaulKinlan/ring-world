// Lightweight constant & type definitions for bare-`/` lazy feature launchers so `wire.ts`
// keeps `bare-launchers.ts` (14.6 kB min) off the initial HTML preload graph (#5374).
import { DEFAULT_FLAGS_BY_GROUP } from './default-flags.ts';

/**
 * Worker-side flags enabled on bare `/` (when HUD is active and not opted out via `no-<flag>` /
 * `-<flag>`) so lazy-launched Dig, Draw, Build, and Craft have live 0-draw idle worker passes
 * ready the instant the user clicks a launcher, while loading zero main-thread feature JS at boot.
 */
export const BARE_ROOT_LAZY_WORKER_FLAGS: readonly string[] =
  DEFAULT_FLAGS_BY_GROUP['bare-root-lazy'];

export const BARE_LAUNCHER_IDS = [
  'flight-autopilot',
  'craft',
  'digging',
  'world-markings',
  'building',
] as const;

export type BareLauncherId = (typeof BARE_LAUNCHER_IDS)[number];

export type BareAutopilotQuickMode =
  | 'panel'
  | 'cruise'
  | 'tour'
  | 'terrain-follow'
  | 'orbital-climb';

export type BareRenderPortToken =
  | '__arcwardDiggingRenderPort'
  | '__arcwardWorldMarkingsPort'
  | '__arcwardBuildingRenderPort'
  | '__arcwardModelsPort';

export type BareSimPortToken = '__arcwardDiggingSimPort';
