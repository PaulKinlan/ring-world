import { hashIdentityForDay } from '../day-atlas/identity.ts';

// UTC buckets. Integer millionths of USD; reservations count as spend until
// reconciled. A disconnect, timeout or missing receipt cannot free a slot.
const jobCap = 20;
const capMicros = 500_000;
export interface Tokens {
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
}

// Standard pricing for the pinned chat model: $2 / $0.50 cached / $8 per million.
export function price({ inputTokens, cachedTokens, outputTokens }: Tokens) {
  return Math.ceil(2 * inputTokens - 1.5 * cachedTokens + 8 * outputTokens);
}

interface Daily {
  jobs: number;
  micros: number;
}
export async function reserve(db: D1Database, owner: string, maximum: number) {
  const day = new Date().toISOString().slice(0, 10);
  const player = await hashIdentityForDay(`build:${day}`, owner);
  if (maximum > capMicros) return null;
  // One conditional write, including the first job of a new day. No read/check race.
  const row = await db
    .prepare(`INSERT INTO sidekick_build_daily(day,player,jobs,micros)
    VALUES(?,?,1,?) ON CONFLICT(day,player) DO UPDATE SET
    jobs=jobs+1, micros=micros+excluded.micros
    WHERE jobs < ? AND micros+excluded.micros <= ? RETURNING jobs,micros`)
    .bind(day, player, maximum, jobCap, capMicros)
    .first<Daily>();
  if (!row) return null;
  return async (tokens: Tokens, skipped: number) => {
    const costMicros = price(tokens);
    const daily = await db
      .prepare(`UPDATE sidekick_build_daily SET micros=micros+?
      WHERE day=? AND player=? RETURNING jobs,micros`)
      .bind(costMicros - maximum, day, player)
      .first<Daily>();
    if (!daily) throw new Error('Missing daily reservation');
    return {
      kind: 'usage',
      ...tokens,
      costMicros,
      day,
      jobs: daily.jobs,
      jobCap,
      dailyMicros: daily.micros,
      capMicros,
      skipped,
    };
  };
}
