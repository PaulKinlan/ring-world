// Dependency-free ownership & handoff signals between `player` (110), `craft` (120),
// and `thermals` (125). Kept separate from runtime modules to avoid circular imports.
import type { World } from '../core/types.ts';
import { CRAFT_FLAG } from './types.ts';

const craftControllingWorlds = new WeakSet<World>();
const gliderControllingWorlds = new WeakSet<World>();
const gliderControllingSpeeds = new WeakMap<World, number>();

/** Live velocity snapshot passed from a Suit boost-hop (`order: 120`) to MV2 Glider (`order: 125`). */
export interface SuitGlideHandoff {
  velS: number;
  velU: number;
  velH: number;
  aglM: number;
}

const suitGlideHandoffs = new WeakMap<World, SuitGlideHandoff>();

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

/** Records whether active MV2 gliding (`thermals`, order 125) owns `world.view.pos`. */
export function setGliderControllingView(world: World, active: boolean, speedMps = 0): void {
  if (!world || typeof world !== 'object') return;
  if (active) {
    gliderControllingWorlds.add(world);
    gliderControllingSpeeds.set(world, Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0);
  } else {
    gliderControllingWorlds.delete(world);
    gliderControllingSpeeds.delete(world);
  }
}

/** True when active MV2 gliding owns `world.view.pos` (so `player` does not clobber capsule/FOV). */
export function isGliderControllingView(world: World): boolean {
  if (!world || typeof world !== 'object') return false;
  return gliderControllingWorlds.has(world);
}

/** Latest MV2 glider speed (m/s) recorded by `thermals`, avoiding static coupling into `craft`. */
export function getGliderControllingSpeedMps(world: World): number {
  if (!world || typeof world !== 'object') return 0;
  return gliderControllingSpeeds.get(world) ?? 0;
}

/** Queues a same-tick Suit boost-hop -> Glider handoff under `?flags=traversal-feel`. */
export function setSuitGlideHandoff(
  world: World,
  velS: number,
  velU: number,
  velH: number,
  aglM: number,
): void {
  if (!world || typeof world !== 'object') return;
  let slot = suitGlideHandoffs.get(world);
  if (!slot) {
    slot = { velS: 0, velU: 0, velH: 0, aglM: 0 };
    suitGlideHandoffs.set(world, slot);
  }
  slot.velS = Number.isFinite(velS) ? velS : 0;
  slot.velU = Number.isFinite(velU) ? velU : 0;
  slot.velH = Number.isFinite(velH) ? velH : 0;
  slot.aglM = Number.isFinite(aglM) ? Math.max(0, aglM) : 0;
}

/** Consumes a pending same-tick Suit -> Glider handoff into `out`. Returns `true` if one existed. */
export function consumeSuitGlideHandoff(world: World, out: SuitGlideHandoff): boolean {
  if (!world || typeof world !== 'object') return false;
  const slot = suitGlideHandoffs.get(world);
  if (!slot) return false;
  out.velS = slot.velS;
  out.velU = slot.velU;
  out.velH = slot.velH;
  out.aglM = slot.aglM;
  suitGlideHandoffs.delete(world);
  return true;
}

/** Discards any unconsumed Suit -> Glider handoff on reset/disable/mode switch. */
export function clearSuitGlideHandoff(world: World): void {
  if (!world || typeof world !== 'object') return;
  suitGlideHandoffs.delete(world);
}
