// `players=1` on the admin API: leave out agents' automated and software-GPU sessions (#5921).
type Param = string | number;

export const PLAYERS_PARAM_DOC =
  "1: leave out automated sessions (navigator.webdriver) and sessions on a software GPU (SwiftShader, llvmpipe, fallback adapter), i.e. agents' test runs; perf/counts/frames then read D1 (not perf groupBy, perf/center or capabilities)";

export function parsePlayers(v: string | null, Bad: new (m: string) => Error): boolean {
  if (v === null || v === '' || v === '0' || v === 'false') return false;
  if (v === '1' || v === 'true') return true;
  throw new Bad('players: 1 or 0');
}

/** How far before `since` a session's marker events are looked for. */
const PLAYERS_LOOKBACK_MS = 24 * 60 * 60 * 1000;
const jsonAt = (path: string) =>
  `CASE WHEN json_valid(data_json) THEN json_extract(data_json, '${path}') END`;
/**
 * Sessions that are not real players: driven by automation (`obs.start` `automated`,
 * from `navigator.webdriver`) or drawn on a software GPU (SwiftShader, llvmpipe, a
 * fallback adapter), as agents' headless test runs are. One `?` bound to the lower
 * time bound. The software-GPU rule also covers sessions from before `automated` existed.
 */
const AUTOMATED_SESSIONS_SQL =
  'SELECT session FROM events WHERE received_at >= ? AND (' +
  `(name = 'obs.start' AND ${jsonAt('$.automated')} = 1)` +
  ` OR (name IN ('gpu', 'perf.device') AND ${jsonAt('$.isSoftware')} = 1)` +
  ` OR (name = 'perf.device' AND lower(${jsonAt('$.arch')}) IN ('swiftshader', 'llvmpipe'))` +
  ` OR (name = 'render.adapter' AND ${jsonAt('$.isFallbackAdapter')} = 1))`;

/** `[clause, param]` dropping automated sessions, or nothing without `players=1`. */
export function playersClause(q: { players?: boolean }, since: number): [string, Param][] {
  if (!q.players) return [];
  return [
    [
      `(session IS NULL OR session NOT IN (${AUTOMATED_SESSIONS_SQL}))`,
      Math.max(0, since - PLAYERS_LOOKBACK_MS),
    ],
  ];
}

/** ` AND …` for hand-written queries, with its params. */
export function playersAnd(
  q: { players?: boolean },
  since: number,
): { sql: string; params: Param[] } {
  const c = playersClause(q, since);
  return c.length
    ? { sql: ` AND ${c[0]?.[0]}`, params: [c[0]?.[1] as Param] }
    : { sql: '', params: [] };
}
