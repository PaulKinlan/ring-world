/** Generator version. Part of every ring key. `1-dev` until public release (decision 2026-12-08-generator-version-dev). */
export const GEN_VERSION = '1-dev';

/** A 64-bit seed in [0, 2^64). BigInt is used only to derive seeds, never per sample. */
export type Seed = bigint;

/** Which thread a record or message comes from. Worldgen workers are gen0, gen1, ... */
export type ThreadId = 'main' | 'render' | 'sim' | `gen${number}` | 'audio';

export type Quality = 'low' | 'high';
