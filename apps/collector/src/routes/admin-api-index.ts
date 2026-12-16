import { PLAYERS_PARAM_DOC } from './admin-players.ts';

export const API_PREFIX = '/admin/api';
export const DEFAULT_LIMIT = 100;
export const MAX_LIMIT = 1000;

const COMMON = {
  db: 'prod (default) or preview: which database to read (preview only in production)',
  since: 'only rows at or after: 30s, 15m, 24h, 7d, epoch ms, ISO time, or all',
  before: 'paging cursor: pass next.before from a page to get the next one (or epoch ms)',
  limit: `at most this many rows (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT})`,
  session: 'only this session id (one browser visit)',
  players: PLAYERS_PARAM_DOC,
};

export const API_INDEX = {
  about:
    'Arcward telemetry, read-only. Times are epoch ms. Lists are newest first and page with next.before. See docs/ops/admin.md.',
  auth: 'Cloudflare Access: a browser signed in as Paul, or headers CF-Access-Client-Id and CF-Access-Client-Secret of an Access service token.',
  common: COMMON,
  endpoints: {
    [`${API_PREFIX}/summary`]: {
      about:
        'totals, report types, Chrome capabilities summary, top errors and builds (default since 24h)',
      params: ['db', 'since', 'build', 'session', 'players'],
    },
    [`${API_PREFIX}/capabilities`]: {
      about:
        'Chrome Capabilities telemetry: storage.persist() grant rates, navigator.cpuPerformance tiers, Compute Pressure states, and WebGPU compatibility-mode probes (default since 24h)',
      params: ['db', 'since', 'build', 'session', 'limit'],
    },
    [`${API_PREFIX}/errors`]: {
      about: 'errors grouped by fingerprint, by last_seen',
      params: [
        '...common',
        'automation (human | agent | all)',
        'thread',
        'build',
        'q (text in message or stack)',
      ],
    },
    [`${API_PREFIX}/reports`]: {
      about:
        'browser reports: crash (incl. window.crashReport tags), deprecation, intervention, coop, coep...',
      params: ['...common', 'type', 'build', 'tag (key or key:value)', 'q (text in body)'],
    },
    [`${API_PREFIX}/events`]: {
      about: 'obs events (loaf, navigation, ...)',
      params: [
        '...common',
        'automation (human | agent | all)',
        'name (or prefix*)',
        'thread',
        'build',
      ],
    },
    [`${API_PREFIX}/spans`]: {
      about: 'sampled spans',
      params: ['...common', 'name', 'thread', 'build', 'min_dur (ms)'],
    },
    [`${API_PREFIX}/perf`]: {
      about: 'histogram windows (or grouped command center when groupBy=build|gpu|device).',
      params: ['...common', 'name', 'thread', 'build', 'groupBy (build | gpu | device)'],
    },
    [`${API_PREFIX}/player-reports`]: {
      about:
        'player reports of builds, echo stones and names, grouped by target with a live preview, plus recent moderator actions (POST .../player-reports/action { action: dismiss | remove | rollback-author, kind, ringKey, targetId }; page /admin/player-reports; docs/ops/moderation.md)',
      params: ['status (open | resolved | all)', 'limit'],
    },
    [`${API_PREFIX}/perf/center`]: {
      about: 'commit-correlated Cold-Boot Waterfall, FPS, GPU passes, downshifts, and /_/perf-run.',
      params: ['db', 'since', 'build', 'gpu', 'deviceClass', 'groupBy', 'limit'],
    },
    [`${API_PREFIX}/counts`]: {
      about: 'counters (AE on db=prod when configured, else D1).',
      params: ['...common', 'name', 'thread', 'build'],
    },
    [`${API_PREFIX}/frames`]: {
      about: 'histograms per thread and name (AE on db=prod when configured).',
      params: ['db', 'since', 'session', 'build', 'budget (ms)', 'limit', 'players'],
    },
    [`${API_PREFIX}/slow`]: {
      about: 'frames and LoAFs over budget with spans (pnpm logs slow)',
      params: [
        'db',
        'since',
        'session',
        'budget (ms)',
        'limit',
        'players',
        'automation (human | agent | all)',
      ],
    },
    [`${API_PREFIX}/sessions`]: {
      about: 'one row per session with record counts (default since 24h)',
      params: ['db', 'since', 'before', 'limit', 'players'],
    },
    [`${API_PREFIX}/sessions/<id>`]: {
      about: 'everything one session sent, oldest first; next.offset paginates',
      params: ['db', 'limit (per table, max 2000)', 'offset'],
    },
    [`${API_PREFIX}/activity`]: {
      about: 'live Human vs AI Agent shared-world activity',
      params: ['db', 'ring', 'author (all | agent | human)', 'limit (1..100)'],
    },
  },
};
