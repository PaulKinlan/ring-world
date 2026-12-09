// `pnpm trace` arguments, and turning a world address, URL or bench scene into a URL.
import { resolve } from 'node:path';
import { isPreset, type PresetName } from './presets.ts';

export interface TraceArgs {
  url: string;
  /** Short name for the output file. */
  slug: string;
  preset: PresetName;
  seconds: number;
  headless: boolean;
  /** A Chrome binary path or a Playwright channel (`chrome`, `chrome-beta`, `chrome-canary`). */
  chrome?: string;
  out: string;
  format: 'json' | 'proto';
  categories?: string;
  open: boolean;
  /** Extra Chrome command-line switches. */
  chromeArgs: string[];
}

export const DEFAULT_BASE = 'http://localhost:5173';
/** `.logs/` is git-ignored and is where local telemetry already goes (08). */
export const DEFAULT_OUT = resolve(import.meta.dirname, '../../../.logs/traces');

export const USAGE = `usage: pnpm trace <address | url | --scene name> [options]

  <address>        a world address path, e.g. /r/amber-hollow/tavu-mirel/4821.3,-112.8
                   (a bare ring name works too: amber-hollow)
  <url>            any http(s) or file URL
  --scene name     a bench scene: <base>/?bench=name
  --base url       dev server (default ${DEFAULT_BASE}, or $ARCWARD_BASE)
  --preset p       light | cpu | gpu | memory | startup | all (default all)
  --seconds n      record this long after the page loads (default 10)
  --headless       no window; uses SwiftShader for WebGPU (default: headed, real GPU)
  --chrome x       Chrome binary path, or channel chrome | chrome-beta | chrome-canary
                   (default: $ARCWARD_CHROMIUM, else Playwright's Chromium)
  --out dir        where to write (default .logs/traces/ in the repo, not committed)
  --format f       json (opens in DevTools and Perfetto; default) | proto (Perfetto only)
  --categories c   add or remove categories: a,b,-c
  --chrome-arg s   extra Chrome switch, repeatable
  --open           print how to open the file in Perfetto and DevTools`;

export class ArgError extends Error {}

/** The URL to open for a target, given the dev server base. */
export function targetUrl(target: string, base: string): string {
  if (/^(https?|file):/.test(target)) return target;
  const b = base.replace(/\/+$/, '');
  if (target.startsWith('/')) return b + target;
  if (/^[rw]\//.test(target)) return `${b}/${target}`;
  return `${b}/r/${target}`;
}

/** A file-name-safe slug for a URL. */
export function slugFor(url: string): string {
  let path: string;
  try {
    const u = new URL(url);
    path =
      u.pathname + (u.searchParams.get('bench') ? `-bench-${u.searchParams.get('bench')}` : '');
  } catch {
    path = url;
  }
  const s = path
    .replace(/^\/+/, '')
    .replace(/[^a-zA-Z0-9.-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '');
  return (s || 'root').slice(0, 60);
}

export function parseArgs(
  argv: readonly string[],
  env: Record<string, string | undefined>,
): TraceArgs {
  let target: string | undefined;
  let scene: string | undefined;
  let base = env.ARCWARD_BASE ?? DEFAULT_BASE;
  let preset: PresetName = 'all';
  let seconds = 10;
  let headless = false;
  let chrome = env.ARCWARD_CHROMIUM;
  let out = DEFAULT_OUT;
  let format: 'json' | 'proto' = 'json';
  let categories: string | undefined;
  let open = false;
  const chromeArgs: string[] = [];

  const value = (i: number, flag: string, dashes = false): string => {
    const v = argv[i + 1];
    if (v === undefined || (!dashes && (v.startsWith('--') || v.trim().length === 0))) {
      throw new ArgError(`${flag} needs a value`);
    }
    return v;
  };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? '';
    switch (a) {
      case '--':
        break;
      case '--scene':
        scene = value(i++, a);
        break;
      case '--base':
        base = value(i++, a);
        break;
      case '--preset': {
        const p = value(i++, a);
        if (!isPreset(p)) throw new ArgError(`unknown preset ${p}`);
        preset = p;
        break;
      }
      case '--seconds': {
        seconds = Number(value(i++, a));
        if (!Number.isFinite(seconds) || seconds <= 0)
          throw new ArgError('--seconds must be a finite positive number');
        break;
      }
      case '--headless':
        headless = true;
        break;
      case '--chrome':
        chrome = value(i++, a);
        break;
      case '--out':
        // Relative to where pnpm was run, not to this package.
        out = resolve(env.INIT_CWD ?? process.cwd(), value(i++, a));
        break;
      case '--format': {
        const f = value(i++, a);
        if (f !== 'json' && f !== 'proto') throw new ArgError('--format is json or proto');
        format = f;
        break;
      }
      case '--categories':
        categories = value(i++, a);
        break;
      case '--chrome-arg':
        chromeArgs.push(value(i++, a, true));
        break;
      case '--open':
        open = true;
        break;
      case '-h':
      case '--help':
        throw new ArgError(USAGE);
      default:
        if (a.startsWith('-')) throw new ArgError(`unknown option ${a}`);
        if (a.trim().length === 0) throw new ArgError('target address or URL must not be empty');
        if (target !== undefined) throw new ArgError('give one address, URL or --scene');
        target = a;
    }
  }
  if (scene !== undefined && target !== undefined)
    throw new ArgError('give an address or --scene, not both');
  if (scene === undefined && target === undefined) throw new ArgError(USAGE);
  if (scene === undefined && !/^(https?|file):/.test(target ?? '')) {
    try {
      const parsedBase = new URL(base);
      if (parsedBase.protocol !== 'http:' && parsedBase.protocol !== 'https:') {
        throw new ArgError(`--base must be an http or https URL, got ${base}`);
      }
    } catch (e) {
      if (e instanceof ArgError) throw e;
      throw new ArgError(`invalid --base URL: ${base}`);
    }
  }
  const url =
    scene !== undefined
      ? `${base.replace(/\/+$/, '')}/?bench=${encodeURIComponent(scene)}`
      : targetUrl(target ?? '', base);
  const args: TraceArgs = {
    url,
    slug: slugFor(url),
    preset,
    seconds,
    headless,
    out,
    format,
    open,
    chromeArgs,
  };
  if (chrome) args.chrome = chrome;
  if (categories) args.categories = categories;
  return args;
}
