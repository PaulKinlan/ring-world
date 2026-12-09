// Dependency-free ownership signal between `craft` (`order: 120`) and `player` (`order: 110`).
// Kept separate from `craft/state.ts` and `player/system.ts` to avoid circular imports.
import type { World } from '../core/types.ts';
import { CRAFT_FLAG } from './types.ts';

const craftControllingWorlds = new WeakSet<World>();

/** Records whether active craft physics (`flycycle`, `ship`, or airborne `suit` dash) owns `view.pos`. */
export function setCraftControllingView(world: World, active: boolean): void {
  if (!world || typeof world !== 'object') return;
  if (active) craftControllingWorlds.add(world);
  else craftControllingWorlds.delete(world);
}

/** True when `?flags=craft` is active and craft physics owns `world.view.pos` this tick. */
export function isCraftControllingView(world: World): boolean {
  if (!world || typeof world !== 'object') return false;
  return Boolean(world.flags?.has(CRAFT_FLAG)) && craftControllingWorlds.has(world);
}
