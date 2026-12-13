// Dev-only Vite middleware plugin exposing `/_/sculpt/models/presets` and `/_/sculpt/models/build`
// for `/wb/sculpt/` (#5875). Strictly disabled on production `vite build` (`apply: 'serve'`, 0 B in `dist/`)
// so Layer 7 `@arcward/web` reaches Wave 44-A Layer 8 `tools/models/src/sculpt/` only in dev Node subprocesses.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

export const SCULPT_MODELS_PRESETS_PATH = '/_/sculpt/models/presets';
export const SCULPT_MODELS_BUILD_PATH = '/_/sculpt/models/build';
export const SCULPT_MODELS_RELIEF_PATH = '/_/sculpt/models/relief';
const MAX_SCULPT_MODELS_BODY_BYTES = 64 * 1024;
const EXPLORER_RELIEF_URL = '/_/sculpt/models/relief?presetId=wave44%2Fexplorer-suit';

const ALLOWLIST_RELIEF_FILES = new Map<string, readonly string[]>([
  ['wave44/explorer-suit', ['assets', 'models', 'explorer', 'explorer-suit.normal.png']],
  ['explorer/explorer-suit', ['assets', 'models', 'explorer', 'explorer-suit.normal.png']],
]);

interface Wave44StudioPresetInfo {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly defaultCreaseDeg: number;
  readonly reliefUrl?: string;
}

export const WAVE44_DEV_PRESETS: readonly Wave44StudioPresetInfo[] = [
  {
    id: 'wave44/explorer-suit',
    label: 'Wave 44-B: Explorer Suit Rig (WASM + QEM 3-LOD)',
    description:
      '18-part articulated Wave 44-A/B Explorer Suit built via Surface-Nets, Catmull-Clark, Loop, Taubin & QEM',
    defaultCreaseDeg: 38,
    reliefUrl: EXPLORER_RELIEF_URL,
  },
  {
    id: 'wave44/sdf-beacon-pod',
    label: 'Wave 44-A: Volumetric SDF Beacon Pod (v128 Surface-Nets)',
    description:
      'Smooth CSG + twisted fins via f32x4 SDF bytecode & dual Surface-Nets + Taubin smoothing',
    defaultCreaseDeg: 68,
  },
  {
    id: 'wave44/catmull-helm',
    label: 'Wave 44-A: Survey Helm Cage (Catmull-Clark Semi-Sharp)',
    description: 'Pixar semi-sharp Catmull-Clark quad cage with creased visor aperture',
    defaultCreaseDeg: 36,
  },
  {
    id: 'wave44/loop-carapace',
    label: 'Wave 44-A: Exo Carapace (Loop Triangle Subdivision)',
    description: 'Loop subdivided armored tri shell with creased spine ridge',
    defaultCreaseDeg: 40,
  },
];

const ALLOWLIST_IDS = new Set<string>(WAVE44_DEV_PRESETS.map((p) => p.id));

interface SculptModelsBuildPayload {
  readonly presetId: string;
  readonly sdfBlend?: number;
  readonly subdivideLevel?: number;
  readonly taubinIterations?: number;
  readonly creaseDeg?: number;
}

interface SculptModelsBuildResponse {
  readonly ok: boolean;
  readonly presetId: string;
  readonly glbBase64?: string;
  readonly vertexCount?: number;
  readonly triangleCounts?: readonly [number, number, number];
  readonly reliefUrl?: string;
  readonly buildMs?: number;
  readonly errorCode?: string;
  readonly error?: string;
}

type SculptModelsRunner = (
  payload: SculptModelsBuildPayload,
  repoRoot: string,
) => Promise<SculptModelsBuildResponse>;

interface SculptModelsMiddlewareOptions {
  readonly runner?: SculptModelsRunner;
  readonly timeoutMs?: number;
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.end(JSON.stringify(body));
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<string> {
  return new Promise((resolveBody, rejectBody) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      total += buf.byteLength;
      if (total > maxBytes) {
        settled = true;
        rejectBody(Object.assign(new Error('request body too large'), { statusCode: 413 }));
        req.destroy();
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolveBody(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', (err) => {
      if (settled) return;
      settled = true;
      rejectBody(err);
    });
  });
}

/** Spawns `tools/models/src/sculpt/studio-cli.ts --json-stdin` cleanly (`shell: false`). */
function runSculptModelsCliBridge(
  payload: SculptModelsBuildPayload,
  repoRoot: string,
  timeoutMs = 30_000,
): Promise<SculptModelsBuildResponse> {
  const cliPath = resolve(repoRoot, 'tools', 'models', 'src', 'sculpt', 'studio-cli.ts');
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', cliPath, '--json-stdin'], {
      cwd: repoRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let settled = false;
    const finish = (res: SculptModelsBuildResponse) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveRun(res);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      finish({
        ok: false,
        presetId: payload.presetId,
        errorCode: 'TIMEOUT',
        error: 'Wave 44 sculpt build subprocess timed out',
      });
    }, timeoutMs);
    child.stdout.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));
    child.on('error', (err) => {
      finish({
        ok: false,
        presetId: payload.presetId,
        errorCode: 'SPAWN_ERROR',
        error: err.message,
      });
    });
    child.on('close', () => {
      const stdout = Buffer.concat(outChunks).toString('utf8').trim();
      const stderr = Buffer.concat(errChunks).toString('utf8').trim();
      if (stdout) {
        try {
          finish(JSON.parse(stdout) as SculptModelsBuildResponse);
          return;
        } catch {
          // fall through
        }
      }
      finish({
        ok: false,
        presetId: payload.presetId,
        errorCode: 'BUILD_ERROR',
        error: stderr || 'Wave 44 sculpt CLI produced invalid output',
      });
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

/** Handles one `/_/sculpt/models/*` request in Vite dev serve mode. */
export async function handleSculptModelsRequest(
  req: IncomingMessage,
  res: ServerResponse,
  repoRoot: string,
  opts: SculptModelsMiddlewareOptions = {},
): Promise<boolean> {
  const url = req.url ?? '';
  const q = url.search(/[?#]/);
  const path = q >= 0 ? url.slice(0, q) : url;
  if (
    path !== SCULPT_MODELS_PRESETS_PATH &&
    path !== SCULPT_MODELS_BUILD_PATH &&
    path !== SCULPT_MODELS_RELIEF_PATH
  ) {
    return false;
  }

  const method = (req.method ?? 'GET').toUpperCase();
  if (path === SCULPT_MODELS_RELIEF_PATH) {
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { ok: false, error: 'method not allowed' });
      return true;
    }
    const search = q >= 0 ? url.slice(q) : '';
    const presetId = new URLSearchParams(search).get('presetId') ?? '';
    const relSegments = ALLOWLIST_RELIEF_FILES.get(presetId);
    if (!relSegments) {
      sendJson(res, 404, { ok: false, error: 'relief texture not found' });
      return true;
    }
    const filePath = resolve(repoRoot, ...relSegments);
    if (!existsSync(filePath)) {
      sendJson(res, 404, { ok: false, error: 'relief asset missing on disk' });
      return true;
    }
    const png = readFileSync(filePath);
    res.statusCode = 200;
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Content-Length', png.byteLength);
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    res.end(method === 'HEAD' ? undefined : png);
    return true;
  }

  if (path === SCULPT_MODELS_PRESETS_PATH) {
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { ok: false, error: 'method not allowed' });
      return true;
    }
    if (method === 'HEAD') {
      res.statusCode = 200;
      res.end();
      return true;
    }
    sendJson(res, 200, { ok: true, presets: WAVE44_DEV_PRESETS });
    return true;
  }

  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { ok: false, error: 'method not allowed' });
    return true;
  }

  let rawBody: string;
  try {
    rawBody = await readJsonBody(req, MAX_SCULPT_MODELS_BODY_BYTES);
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode === 413 ? 413 : 400;
    sendJson(res, code, {
      ok: false,
      presetId: '',
      errorCode: 'INVALID_INPUT',
      error: err instanceof Error ? err.message : 'invalid body',
    });
    return true;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody);
  } catch {
    sendJson(res, 400, {
      ok: false,
      presetId: '',
      errorCode: 'INVALID_INPUT',
      error: 'invalid JSON',
    });
    return true;
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    sendJson(res, 400, {
      ok: false,
      presetId: '',
      errorCode: 'INVALID_INPUT',
      error: 'object required',
    });
    return true;
  }
  const obj = parsed as Record<string, unknown>;
  if (typeof obj.presetId !== 'string' || !ALLOWLIST_IDS.has(obj.presetId)) {
    sendJson(res, 400, {
      ok: false,
      presetId: String(obj.presetId ?? ''),
      errorCode: 'INVALID_PRESET',
      error: 'presetId not in allowlist',
    });
    return true;
  }

  const runner =
    opts.runner ?? ((p, r) => runSculptModelsCliBridge(p, r, opts.timeoutMs ?? 30_000));
  const result = await runner(obj as unknown as SculptModelsBuildPayload, repoRoot);
  sendJson(res, result.ok ? 200 : 400, result);
  return true;
}

/** Dev-only Vite plugin providing `/_/sculpt/models/presets` and `/_/sculpt/models/build` (`apply: 'serve'`). */
export function sculptModelsMiddleware(
  repoRoot: string,
  opts: SculptModelsMiddlewareOptions = {},
): Plugin {
  const rootAbs = resolve(repoRoot);
  return {
    name: 'arcward-sculpt-models',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        void handleSculptModelsRequest(req, res, rootAbs, opts)
          .then((handled) => {
            if (!handled) next();
          })
          .catch((err) => {
            if (!res.headersSent) {
              sendJson(res, 500, {
                ok: false,
                presetId: '',
                errorCode: 'HTTP_ERROR',
                error: err instanceof Error ? err.message : String(err),
              });
            } else {
              next(err);
            }
          });
      });
    },
  };
}
