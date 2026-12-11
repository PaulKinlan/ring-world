// @arcward/address: World URLs: parse, format, normalise ring names, encode sectors as pronounceable words.
// Public entry point. Other packages may import only from here.
export {
  formatAddress,
  isSharedAddress,
  parseAddress,
  toggleSharedAddress,
  toSharedAddress,
  toUntouchedAddress,
} from './address.ts';
export {
  type DailyRing,
  dateOfDay,
  dayNumber,
  dayOf,
  msUntilNextDay,
  ringOfTheDay,
} from './daily/daily.ts';
export {
  DAILY_DECK_SIZE,
  DAILY_NAME_CYCLE_DAYS,
  DAILY_POOL,
  type DailyPoolEntry,
} from './daily/pool.ts';
export { featureName } from './feature-names.ts';
export { normaliseRingName, randomRingName } from './names.ts';
export {
  decodeSector,
  encodeSector,
  SECTOR_I_LIMIT,
  SECTOR_J_LIMIT,
  SECTOR_J_MIN,
} from './sector.ts';
