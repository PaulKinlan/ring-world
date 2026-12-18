// CLI argument parsing and fail-closed production write-safety policy (#5904, Gap G7).
import type {
  HealthProbeInfo,
  RequestedWriteMode,
  TwoPlayerCliOptions,
  WritePolicyDecision,
} from './types.ts';

export const TWO_PLAYER_USAGE = `Usage:
  pnpm --filter @arcward/tool-bench two-player <url> [options]

Opens two isolated headless Chromium players on a /w/<ring> URL and emits a JSON report on stdout.
Read-only against production (arcward.app); writes (place cairn, dig, read back on player 2)
run automatically on localhost/127.0.0.1 or when --write is passed on a non-production preview.

Options:
  --url <url>               Shared world /w/... URL (same as positional <url>)
  --write                   Enable write + cross-player read-back check (refused on production)
  --read-only               Force strictly read-only smoke run even on local dev
  --flags <csv>             Append feature flags (e.g. shared-world-sync,shared-edits)
  --keep-writes             Keep temporary smoke cairn in local/preview D1 after verification
  --timeout-ms <ms>         Per-stage timeout for boot, join, visibility and pose warmup (default 30000)
  --pose-wait-ms <ms>       Bidirectional pose window once both players send (default 8000)
  --poll-timeout-ms <ms>    Wait window for cross-player write read-back (default 20000)
  --headed                  Launch headed Chromium (default headless)
  --headless                Launch headless Chromium
  --channel <name>          Browser channel (e.g. chromium, chrome)
  --chrome-arg <flag>       Extra Chromium flag (repeatable; use --chrome-arg=--headless for overlaps)
  --out <path>              Also write JSON report to a file
  -h, --help                Show help
`;

function clampInt(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === undefined) return fallback;
  const n = Number(raw.trim());
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) return null;
  return n;
}

export function mergeQueryFlags(parsed: URL, extraCsv: string | undefined): void {
  if (!extraCsv) return;
  const additions = extraCsv
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  if (additions.length === 0) return;
  const existingRaw = parsed.searchParams.get('flags') ?? '';
  const merged = new Set(
    existingRaw
      .split(',')
      .map((s) => s.trim())
      .filter((s) => s.length > 0),
  );
  for (const f of additions) merged.add(f);
  parsed.searchParams.set('flags', [...merged].join(','));
}

function failArgs(error: string): TwoPlayerCliOptions {
  return {
    ok: false,
    help: false,
    error,
    url: '',
    requestedWriteMode: 'auto',
    timeoutMs: 30_000,
    poseWaitMs: 8_000,
    pollTimeoutMs: 20_000,
    headless: true,
    chromeArgs: [],
    keepWrites: false,
  };
}

/** Parses and validates CLI arguments for the two-player smoke check. */
export function parseTwoPlayerArgs(argv: readonly string[]): TwoPlayerCliOptions {
  let rawUrl = '';
  let wantWrite = false;
  let wantReadOnly = false;
  let flagsCsv: string | undefined;
  let timeoutRaw: string | undefined;
  let poseWaitRaw: string | undefined;
  let pollWaitRaw: string | undefined;
  let headless = true;
  let channel: string | undefined;
  const chromeArgs: string[] = [];
  let keepWrites = false;
  let outPath: string | undefined;
  let help = false;

  const valueOpts = new Map<string, (v: string) => void>([
    [
      '--url',
      (v) => {
        rawUrl = v;
      },
    ],
    [
      '--flags',
      (v) => {
        flagsCsv = v;
      },
    ],
    [
      '--timeout-ms',
      (v) => {
        timeoutRaw = v;
      },
    ],
    [
      '--pose-wait-ms',
      (v) => {
        poseWaitRaw = v;
      },
    ],
    [
      '--poll-timeout-ms',
      (v) => {
        pollWaitRaw = v;
      },
    ],
    [
      '--channel',
      (v) => {
        channel = v;
      },
    ],
    [
      '--chrome-arg',
      (v) => {
        chromeArgs.push(v);
      },
    ],
    [
      '--out',
      (v) => {
        outPath = v;
      },
    ],
  ]);

  const showHelp = () => {
    help = true;
  };
  const enableWrites = () => {
    wantWrite = true;
  };
  const switches = new Map<string, () => void>([
    ['-h', showHelp],
    ['--help', showHelp],
    ['--write', enableWrites],
    ['--allow-writes', enableWrites],
    [
      '--read-only',
      () => {
        wantReadOnly = true;
      },
    ],
    [
      '--keep-writes',
      () => {
        keepWrites = true;
      },
    ],
    [
      '--headed',
      () => {
        headless = false;
      },
    ],
    [
      '--headless',
      () => {
        headless = true;
      },
    ],
  ]);

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i] ?? '';
    const applySwitch = switches.get(arg);
    if (applySwitch) {
      applySwitch();
      continue;
    }
    const eqIdx = arg.indexOf('=');
    const key = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    const setter = valueOpts.get(key);
    if (setter) {
      if (eqIdx >= 0) {
        setter(arg.slice(eqIdx + 1));
      } else {
        const next = argv[i + 1];
        const nextKey = next?.split('=', 1)[0] ?? '';
        const isChromeFlag =
          key === '--chrome-arg' &&
          /^--?[a-zA-Z]/.test(nextKey) &&
          !switches.has(nextKey) &&
          !valueOpts.has(nextKey);
        if (next === undefined || (next.startsWith('-') && !isChromeFlag)) {
          return failArgs(`Missing value for ${key}`);
        }
        setter(next);
        i += 1;
      }
      continue;
    }
    if (arg.startsWith('-')) return failArgs(`Unknown option: ${arg}`);
    if (!rawUrl) rawUrl = arg;
    else return failArgs(`Unexpected extra positional argument: ${arg}`);
  }

  if (help) {
    return {
      ok: true,
      help: true,
      url: rawUrl,
      requestedWriteMode: 'auto',
      timeoutMs: 30_000,
      poseWaitMs: 8_000,
      pollTimeoutMs: 20_000,
      headless,
      channel,
      chromeArgs,
      keepWrites,
      outPath,
    };
  }

  if (wantWrite && wantReadOnly) return failArgs('Cannot combine --write and --read-only');
  if (!rawUrl.trim()) return failArgs('A shared world /w/<ring> URL is required');

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return failArgs(`Invalid URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return failArgs(`Unsupported protocol "${parsed.protocol}" (expected http: or https:)`);
  }
  if (!/^\/w\/[^/]+/.test(parsed.pathname)) {
    return failArgs(
      `Expected a /w/<ring> shared world URL (bare /w/ redirects to /r/), got pathname "${parsed.pathname}"`,
    );
  }
  mergeQueryFlags(parsed, flagsCsv);
  // Both players must supply the canonical proof for the repairs read probe.
  mergeQueryFlags(parsed, 'ring-repairs');

  const timeoutMs = clampInt(timeoutRaw, 30_000, 3_000, 180_000);
  if (timeoutMs === null) return failArgs('Invalid --timeout-ms (must be integer 3000..180000)');
  const poseWaitMs = clampInt(poseWaitRaw, 8_000, 1_000, 60_000);
  if (poseWaitMs === null) return failArgs('Invalid --pose-wait-ms (must be integer 1000..60000)');
  const pollTimeoutMs = clampInt(pollWaitRaw, 20_000, 1_000, 120_000);
  if (pollTimeoutMs === null) {
    return failArgs('Invalid --poll-timeout-ms (must be integer 1000..120000)');
  }

  return {
    ok: true,
    help: false,
    url: parsed.toString(),
    requestedWriteMode: wantWrite ? 'write' : wantReadOnly ? 'read-only' : 'auto',
    timeoutMs,
    poseWaitMs,
    pollTimeoutMs,
    headless,
    channel,
    chromeArgs,
    keepWrites,
    outPath,
  };
}

/** True when hostname refers to a production Arcward domain or apex worker URL. */
export function isProductionHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    host === 'arcward.app' ||
    host.endsWith('.arcward.app') ||
    host === 'arcward.kinlan-test.workers.dev'
  );
}

/** True when hostname points to a loopback local dev server (`pnpm dev`). */
export function isLocalHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase();
  return (
    host === 'localhost' ||
    host === '127.0.0.1' ||
    host === '::1' ||
    host === '[::1]' ||
    host.endsWith('.localhost')
  );
}

/** Enforces strict read-only safety against production and resolves read-only vs write mode. */
export function evaluateWritePolicy(input: {
  readonly url: string;
  readonly health: HealthProbeInfo | null;
  readonly requestedWriteMode: RequestedWriteMode;
}): WritePolicyDecision {
  const parsed = new URL(input.url);
  const hostProd = isProductionHost(parsed.hostname);
  const envProd = input.health?.env?.trim().toLowerCase() === 'prod';
  const isProd = hostProd || envProd;
  const isLocal = isLocalHost(parsed.hostname) || input.health?.env?.trim().toLowerCase() === 'dev';

  if (isProd) {
    if (input.requestedWriteMode === 'write') {
      return {
        ok: false,
        isProduction: true,
        isLocal: false,
        mode: 'read-only',
        reason: 'production target forbids writes',
        error: `Refusing --write against production target (${parsed.origin}); remove --write to run read-only.`,
      };
    }
    return {
      ok: true,
      isProduction: true,
      isLocal: false,
      mode: 'read-only',
      reason: 'production target forces strictly read-only mode',
    };
  }
  if (input.requestedWriteMode === 'read-only') {
    return {
      ok: true,
      isProduction: false,
      isLocal,
      mode: 'read-only',
      reason: '--read-only requested',
    };
  }
  if (input.requestedWriteMode === 'write') {
    return {
      ok: true,
      isProduction: false,
      isLocal,
      mode: 'write',
      reason: 'explicit --write enabled on non-production target',
    };
  }
  if (isLocal) {
    return {
      ok: true,
      isProduction: false,
      isLocal: true,
      mode: 'write',
      reason: 'local dev environment enables write verification',
    };
  }
  return {
    ok: true,
    isProduction: false,
    isLocal: false,
    mode: 'read-only',
    reason: 'remote preview defaults to read-only (pass --write to exercise preview D1 writes)',
  };
}
