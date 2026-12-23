import { hashIdentityForDay } from '../day-atlas/identity.ts';
import type { Env } from '../env.ts';
import { telemetryDb, worldDb } from '../lib/d1.ts';
import { reportNetworkHash } from '../lib/report-network.ts';

// UTC buckets. Integer millionths of USD; reservations count as spend until
// reconciled. A disconnect, timeout or missing receipt cannot free a slot.
const jobCap = 20;
const capMicros = 500_000;
const networkJobs = 100;
const networkMicros = 2_500_000;
const serviceJobs = 1000;
const serviceMicros = 25_000_000;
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
  player: string;
  jobs: number;
  micros: number;
}

// Alert on reserved usage, including in-flight jobs. A settlement can take the
// total below a threshold again; keep one admin event per threshold and day.
async function notify(env: Env, day: string, row: Daily, maximum: number, warmCost: number) {
  const level = (jobs: number, micros: number) => {
    if (jobs >= serviceJobs || micros + warmCost > serviceMicros) return 100;
    if (jobs * 2 >= serviceJobs || micros * 2 >= serviceMicros) return 50;
    return 0;
  };
  const percent = level(row.jobs, row.micros);
  if (percent <= level(row.jobs - 1, row.micros - maximum)) return;
  await telemetryDb(env)
    .prepare(`INSERT OR IGNORE INTO events(id,received_at,session,thread,name,t,data_json)
      VALUES(?,?,'build-brain','worker','sidekick.build.budget',0,?)`)
    .bind(
      `build-budget:${day}:${percent}`,
      Date.now(),
      JSON.stringify({ day, percent, jobs: row.jobs, reservedMicros: row.micros }),
    )
    .run();
}

export async function reserve(
  env: Env,
  request: Request,
  owner: string,
  maximum: number,
  warmCost: number,
) {
  const db = worldDb(env);
  const day = new Date().toISOString().slice(0, 10);
  const player = await hashIdentityForDay(`build:${day}`, owner);
  const prefix = await reportNetworkHash(request, env, 'build', day, 'daily');
  if (!prefix) throw new Error('Missing build network');
  const network = `network:${prefix}`;
  // One statement checks the same snapshot for all three keys. The SELECT
  // yields three rows or none, including on the first request of a new day.
  const { results } = await db
    .prepare(`INSERT INTO sidekick_build_daily(day,player,jobs,micros)
      WITH limits(key,maxJobs,maxCost) AS (VALUES (?,?,?), (?,?,?), ('service',?,?))
      SELECT ?,key,1,? FROM limits WHERE NOT EXISTS (
        SELECT 1 FROM limits l LEFT JOIN sidekick_build_daily d ON d.day=? AND d.player=l.key
        WHERE coalesce(d.jobs,0)>=l.maxJobs OR coalesce(d.micros,0)+?>l.maxCost
      ) ON CONFLICT(day,player) DO UPDATE SET jobs=jobs+1, micros=micros+excluded.micros
      RETURNING player,jobs,micros`)
    .bind(
      player,
      jobCap,
      capMicros,
      network,
      networkJobs,
      networkMicros,
      serviceJobs,
      serviceMicros,
      day,
      maximum,
      day,
      maximum,
    )
    .all<Daily>();
  if (!results.length) return null;
  const service = results.find((row) => row.player === 'service');
  if (!service || results.length !== 3) throw new Error('Incomplete daily reservation');
  await notify(env, day, service, maximum, warmCost).catch(() =>
    console.error('Build budget event failed'),
  );
  return async (tokens: Tokens, skipped: number) => {
    const costMicros = price(tokens);
    const settled = await db
      .prepare(`UPDATE sidekick_build_daily SET micros=micros+?
      WHERE day=? AND player IN (?,?,'service') RETURNING player,jobs,micros`)
      .bind(costMicros - maximum, day, player, network)
      .all<Daily>();
    const daily = settled.results.find((row) => row.player === player);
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
