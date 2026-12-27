// `pnpm logs` arguments.
import {
  ACTIVITY_HABITAT_TYPES,
  type ActivityAuthorFilter,
  type ActivityHabitatType,
  isValidActivityRingKey,
  MAX_ACTIVITY_LIMIT,
} from './activity.ts';

export const COMMANDS = [
  'errors',
  'reports',
  'events',
  'slow',
  'frames',
  'phone-report',
  'worlds',
  'activity',
] as const;
export type Command = (typeof COMMANDS)[number];

/** One 60 Hz frame (`FRAME_BUDGET_MS.total` in `@arcward/core` budgets.ts). */
export const DEFAULT_BUDGET_MS = 16.6;
export const DEFAULT_LIMIT = 50;
export const DEFAULT_INTERVAL_MS = 1000;

export interface LogsArgs {
  /** What to print. With `follow` and no command, every table is followed. */
  command?: Command;
  follow: boolean;
  /** Only rows received at or after this time (epoch ms). */
  since?: number;
  json: boolean;
  limit: number;
  /** A D1 SQLite file to read instead of searching for one. */
  db?: string;
  session?: string;
  automation?: 'human' | 'agent' | 'all';
  /** `events` only: an event name, or a prefix ending in `*`. */
  name?: string;
  /** `phone-report` only: the run id to show instead of the newest report. */
  run?: string;
  /** `reports` only: a report type such as `crash`. */
  type?: string;
  /** `activity` only: optional ring key filter. */
  ring?: string;
  /** `activity` only: author filter (`all` | `agent` | `human`). */
  author?: ActivityAuthorFilter;
  /** `activity` only: optional world generator ID filter (e.g. `oneill-banded-v1`). */
  generator?: string;
  /** `activity` only: optional habitat type filter (`open` | `oneill-option-a` | `oneill-option-b`). */
  habitat?: ActivityHabitatType;
  /** `activity` only: render a GitHub-Flavored Markdown observatory digest with tables. */
  markdown: boolean;
  /** `activity` only: append canonical `/w/<ringKey>` URLs & `mcp-explorer` CLI join commands. */
  joinCmd: boolean;
  /** Default threshold for slow frames and histogram windows (ms). */
  budget: number;
  lowBudget?: number;
  highBudget?: number;
  /** `--follow` only: how often to read the database (ms). */
  interval: number;
  help: boolean;
  /** `errors` only: print the raw minified stack instead of `resolved_stack`. */
  rawStack: boolean;
  /** `--remote` only: read production through the admin API instead of a local database. */
  remote: boolean;
  /** `--remote` only: read the preview database instead of production. */
  preview: boolean;
  /** `--remote` only: the site to ask (default $ARCWARD_ADMIN_URL, else arcward.app). */
  url: string;
}

export const DEFAULT_REMOTE_URL = 'https://arcward.app';

export class ArgError extends Error {}

export const USAGE = `usage: pnpm logs <command> [options]
       pnpm logs --follow [command] [options]

Reads the local telemetry database the dev collector writes (.wrangler/state/), or
with --remote the production (or preview) data through the admin API.

commands
  errors           errors, grouped by fingerprint, newest first
  reports          browser reports (crash, deprecation, intervention, policy)
  events           obs events (loaf, navigation, ...)
  slow             frames and long animation frames over budget, with their spans
  frames           frame and timing histograms, by platform, hardware threads, quality, thread and name
  phone-report [run-id]
                   the newest (or the named) report from /bench/phone/, as a table
                   to paste into a pull request
  worlds           shared-world multiplayer & AI-agent health summary (/admin/api/world/summary)
  activity         live Human vs AI Agent shared-world activity feed (/admin/api/activity)

options
  --since t        only rows since t: 30s, 10m, 2h, 1d, or an ISO time
  --json           print one JSON array on one line (use \`pnpm -s logs\` to drop
                   pnpm's banner lines)
  --limit n        at most n rows (default ${DEFAULT_LIMIT})
  --session id     only this session (one browser visit)
  --automation who errors/events/slow: human | agent | all (production: human; otherwise all)
  --name n         events: this name, or a prefix ending in * (frame.*)
  --type t         reports: this type (crash, deprecation, ...)
  --ring key       activity: only this shared-world ring key (e.g. island-three-banded)
  --author who     activity: filter by actor type: all | agent | human (default all)
  --generator id   activity: filter by world generator ID (e.g. oneill-banded-v1)
  --habitat type   activity: filter by habitat: open | oneill-option-a | oneill-option-b
  --markdown       activity: print a Markdown observatory digest with M3–M6 tables
  --join-cmd       activity: include /w/ URLs & tools/mcp-explorer CLI join commands
  --budget ms      slow/frames: default budget (default ${DEFAULT_BUDGET_MS})
                   frames: repeat with low:ms or high:ms to override by quality
  --raw-stack      errors: print the raw stack instead of resolved_stack
  --db file        read this D1 .sqlite file (default: $ARCWARD_LOGS_DB, else the
                   newest one under apps/*/.wrangler or .wrangler)
  --follow         keep reading; append every new row to .logs/YYYY-MM-DD.jsonl
                   and print errors, reports and events as they arrive
  --interval ms    --follow: read this often (default ${DEFAULT_INTERVAL_MS})
  --remote         read production through https://arcward.app/admin/api. Needs a
                   Cloudflare Access service token in ARCWARD_ACCESS_CLIENT_ID and
                   ARCWARD_ACCESS_CLIENT_SECRET (docs/ops/admin.md)
  --preview        --remote: read the preview database instead
  --url u          --remote: ask this site (default $ARCWARD_ADMIN_URL, else
                   ${DEFAULT_REMOTE_URL})
  -h, --help       this text`;

const UNITS: Record<string, number> = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 };
const VALID_GENERATOR_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/i;
/** Node.js `setTimeout` caps signed 32-bit delays at 2^31 - 1 ms (~24.8 days); larger values wrap to 1 ms. */
export const MAX_INTERVAL_MS = 2_147_483_647;

/** `10m` -> ten minutes before `now`; an ISO time -> that time. Epoch ms. */
export function parseSince(text: string, now: number): number {
  if (typeof text !== 'string') {
    throw new ArgError(`--since: expected 30s, 10m, 2h, 1d or an ISO time, got "${String(text)}"`);
  }
  const trimmed = text.trim();
  const m = /^(\d+(?:\.\d+)?)(s|m|h|d)$/.exec(trimmed);
  if (m) {
    const unitKey = m[2] as string;
    const unitMs = Object.hasOwn(UNITS, unitKey) ? (UNITS[unitKey] ?? 0) : 0;
    const out = Number.isFinite(now) ? now - Number(m[1]) * unitMs : Number.NaN;
    if (Number.isFinite(out)) return out;
    throw new ArgError(`--since: duration out of range, got "${text}"`);
  }
  if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) {
    const t = Date.parse(trimmed);
    if (Number.isFinite(t)) return t;
  }
  throw new ArgError(`--since: expected 30s, 10m, 2h, 1d or an ISO time, got "${text}"`);
}

function hasControlChars(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

function validateRemoteUrl(flag: string, raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed || hasControlChars(trimmed)) {
    throw new ArgError(`${flag}: expected an http(s) URL without control characters`);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ArgError(`${flag}: expected an http(s) URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ArgError(`${flag}: expected an http(s) URL, got protocol "${parsed.protocol}"`);
  }
  if (parsed.username !== '' || parsed.password !== '') {
    throw new ArgError(`${flag}: credentials in URL are not allowed (${parsed.origin})`);
  }
  if (parsed.search || parsed.hash) {
    throw new ArgError(`${flag}: admin API URL must not include a query string or fragment`);
  }
  const cleanPath = parsed.pathname.replace(/\/+$/, '');
  return `${parsed.origin}${cleanPath}`;
}

function positiveNumber(flag: string, text: string | undefined): number {
  const trimmed = text?.trim();
  const n = Number(trimmed);
  if (trimmed === undefined || trimmed === '' || !Number.isFinite(n) || n <= 0) {
    throw new ArgError(`${flag}: expected a positive number, got "${text ?? ''}"`);
  }
  return n;
}

function positiveInt(flag: string, text: string | undefined): number {
  const trimmed = text?.trim();
  const n = Number(trimmed);
  if (trimmed === undefined || trimmed === '' || !Number.isSafeInteger(n) || n < 1) {
    throw new ArgError(`${flag}: expected a positive integer, got "${text ?? ''}"`);
  }
  return n;
}

export function parseArgs(
  argv: readonly string[],
  env: Record<string, string | undefined> = {},
  now = Date.now(),
): LogsArgs {
  const safeEnv = env && typeof env === 'object' && !Array.isArray(env) ? env : {};
  const envAdminUrl = Object.hasOwn(safeEnv, 'ARCWARD_ADMIN_URL')
    ? safeEnv.ARCWARD_ADMIN_URL
    : undefined;
  const rawAdminUrl = typeof envAdminUrl === 'string' ? envAdminUrl.trim() : '';
  const args: LogsArgs = {
    follow: false,
    json: false,
    markdown: false,
    joinCmd: false,
    limit: DEFAULT_LIMIT,
    budget: DEFAULT_BUDGET_MS,
    interval: DEFAULT_INTERVAL_MS,
    help: false,
    rawStack: false,
    remote: false,
    preview: false,
    url: (rawAdminUrl || DEFAULT_REMOTE_URL).replace(/\/+$/, ''),
  };
  const envLogsDb = Object.hasOwn(safeEnv, 'ARCWARD_LOGS_DB') ? safeEnv.ARCWARD_LOGS_DB : undefined;
  if (typeof envLogsDb === 'string' && envLogsDb.trim() !== '') {
    if (hasControlChars(envLogsDb)) {
      throw new ArgError('ARCWARD_LOGS_DB: must not contain control characters');
    }
    args.db = envLogsDb;
  }
  const rest = Array.isArray(argv) ? [...argv] : [];
  // pnpm passes a literal `--` through when people type `pnpm logs -- errors`.
  const value = (flag: string): string => {
    const v = rest.shift();
    if (v === undefined || v.startsWith('--') || v.trim() === '') {
      throw new ArgError(`${flag} needs a value`);
    }
    if (hasControlChars(v)) {
      throw new ArgError(`${flag}: value must not contain control characters`);
    }
    return v;
  };
  while (rest.length > 0) {
    let a = rest.shift() as string;
    if (a.startsWith('--automation=')) {
      rest.unshift(a.slice('--automation='.length));
      a = '--automation';
    }
    switch (a) {
      case '--':
        break;
      case '-h':
      case '--help':
        args.help = true;
        break;
      case '--json':
        args.json = true;
        break;
      case '--follow':
      case '-f':
        args.follow = true;
        break;
      case '--since':
        args.since = parseSince(value(a), now);
        break;
      case '--limit':
        args.limit = positiveInt(a, value(a));
        break;
      case '--budget': {
        const text = value(a);
        const tier = /^(low|high|laptop):(.+)$/.exec(text);
        if (!tier) args.budget = positiveNumber(a, text);
        else if (tier[1] === 'low') args.lowBudget = positiveNumber(a, tier[2]);
        else args.highBudget = positiveNumber(a, tier[2]);
        break;
      }
      case '--interval': {
        const ms = positiveNumber(a, value(a));
        if (ms > MAX_INTERVAL_MS) {
          throw new ArgError(`${a}: must be at most ${MAX_INTERVAL_MS} ms, got "${ms}"`);
        }
        args.interval = ms;
        break;
      }
      case '--db':
        args.db = value(a);
        break;
      case '--automation': {
        const cohort = value(a);
        if (cohort !== 'human' && cohort !== 'agent' && cohort !== 'all')
          throw new ArgError('--automation: human, agent or all');
        args.automation = cohort;
        break;
      }
      case '--session':
        args.session = value(a);
        break;
      case '--name':
        args.name = value(a);
        break;
      case '--type':
        args.type = value(a);
        break;
      case '--ring': {
        const ringVal = value(a).trim();
        if (!isValidActivityRingKey(ringVal)) {
          throw new ArgError(`--ring: invalid ring key "${ringVal}"`);
        }
        args.ring = ringVal;
        break;
      }
      case '--author': {
        const authorVal = value(a).trim().toLowerCase();
        if (authorVal !== 'all' && authorVal !== 'agent' && authorVal !== 'human') {
          throw new ArgError(`--author: expected all, agent, or human, got "${authorVal}"`);
        }
        args.author = authorVal;
        break;
      }
      case '--generator': {
        const genVal = value(a).trim();
        if (!VALID_GENERATOR_ID_RE.test(genVal)) {
          throw new ArgError(`--generator: invalid generator id "${genVal}"`);
        }
        args.generator = genVal;
        break;
      }
      case '--habitat': {
        const habVal = value(a).trim().toLowerCase();
        if (!(ACTIVITY_HABITAT_TYPES as readonly string[]).includes(habVal)) {
          throw new ArgError(
            `--habitat: expected ${ACTIVITY_HABITAT_TYPES.join(', ')}, got "${habVal}"`,
          );
        }
        args.habitat = habVal as ActivityHabitatType;
        break;
      }
      case '--markdown':
        args.markdown = true;
        break;
      case '--join-cmd':
        args.joinCmd = true;
        break;
      case '--raw-stack':
        args.rawStack = true;
        break;
      case '--remote':
        args.remote = true;
        break;
      case '--preview':
        args.preview = true;
        break;
      case '--url':
        args.url = validateRemoteUrl(a, value(a));
        break;
      default:
        if (a.startsWith('-')) throw new ArgError(`unknown option ${a}\n\n${USAGE}`);
        if (args.command === 'phone-report' && args.run === undefined) {
          if (hasControlChars(a)) {
            throw new ArgError('phone-report run id must not contain control characters');
          }
          args.run = a;
          break;
        }
        if (args.command) throw new ArgError(`one command at a time, got ${args.command} and ${a}`);
        if (!(COMMANDS as readonly string[]).includes(a)) {
          throw new ArgError(`unknown command "${a}"\n\n${USAGE}`);
        }
        args.command = a as Command;
    }
  }
  if (!args.help && !args.command && !args.follow) throw new ArgError(USAGE);
  if (
    args.automation &&
    (args.follow || !['errors', 'events', 'slow'].includes(args.command ?? ''))
  )
    throw new ArgError('--automation needs errors, events or slow without --follow');
  if (args.remote && args.follow) throw new ArgError('--follow works only on the local database');
  if (args.follow && args.command === 'worlds') {
    throw new ArgError('worlds does not support --follow');
  }
  if (args.follow && args.command === 'activity') {
    throw new ArgError('activity does not support --follow');
  }
  if (args.command === 'activity' && args.limit > MAX_ACTIVITY_LIMIT) {
    throw new ArgError(
      `--limit: activity supports at most ${MAX_ACTIVITY_LIMIT}, got ${args.limit}`,
    );
  }
  if (args.markdown && args.json) {
    throw new ArgError('--markdown and --json do not go together');
  }
  if (args.markdown && args.command && args.command !== 'activity') {
    throw new ArgError('--markdown is only supported by the activity command');
  }
  if (args.joinCmd && args.command && args.command !== 'activity') {
    throw new ArgError('--join-cmd is only supported by the activity command');
  }
  if (args.remote && args.db) {
    if (Array.isArray(argv) && argv.includes('--db'))
      throw new ArgError('--db and --remote do not go together');
    args.db = undefined;
  }
  if (args.preview && !args.remote) throw new ArgError('--preview needs --remote');
  if (args.remote) args.url = validateRemoteUrl('--url', args.url);
  if (
    args.command !== 'frames' &&
    (args.lowBudget !== undefined || args.highBudget !== undefined)
  ) {
    throw new ArgError('--budget: tier overrides require frames');
  }
  return args;
}
