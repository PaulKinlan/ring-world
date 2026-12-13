// Dev-only Vite middleware plugin exposing `/_/sculpt/nano-banana` & `/_/sculpt/nano-banana/status`
// for `/wb/sculpt/` (#5859). Strictly disabled on production `vite build` (`apply: 'serve'`,
// 0 B in `dist/`). Register BEFORE `collectorProxy` in `apps/web/vite.config.ts` (`#5860`) so
// `/_/sculpt/nano-banana*` routes resolve locally instead of proxying to the collector Worker.
import { spawn } from 'node:child_process';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { resolve } from 'node:path';
import type { Plugin } from 'vite';

export const SCULPT_NANO_BANANA_STATUS_PATH = '/_/sculpt/nano-banana/status';
export const SCULPT_NANO_BANANA_GENERATE_PATH = '/_/sculpt/nano-banana';
const DEFAULT_NANO_BANANA_MODEL = 'gemini-3.1-flash-image-preview';
export const MAX_NANO_BANANA_BODY_BYTES = 8 * 1024 * 1024;

type SculptNanoBananaMode = 'blueprint' | 'pbr-relief' | 'relief-stamp';

const VALID_MODES = new Set<string>(['blueprint', 'pbr-relief', 'relief-stamp']);

interface SculptNanoBananaStatus {
  readonly configured: boolean;
  readonly offlineFallback: true;
  readonly model: string;
  readonly modes: readonly SculptNanoBananaMode[];
  readonly keySource: 'GEMINI_API_KEY' | 'GOOGLE_API_KEY' | 'none';
}

interface SculptNanoBananaBridgeRequest {
  readonly mode: SculptNanoBananaMode;
  readonly subject?: string;
  readonly prompt?: string;
  readonly details?: string;
  readonly view?: string;
  readonly aspectRatio?: string;
  readonly imageSize?: string;
  readonly id?: string;
  readonly size?: number;
  readonly normalStrength?: number;
  readonly heightInvert?: boolean;
  readonly repairSeam?: boolean;
  readonly allowSeamFailure?: boolean;
  readonly featherFraction?: number;
  readonly offlinePlateBase64?: string;
  readonly offlinePlateMimeType?: string;
  readonly offlinePlatePath?: string;
  readonly referenceImageBase64?: string;
  readonly referenceImageMimeType?: string;
}

interface SculptNanoBananaBridgeResponse {
  readonly ok: boolean;
  readonly configured: boolean;
  readonly offlineFallback: true;
  readonly errorCode?: string;
  readonly error?: string;
  readonly [key: string]: unknown;
}

type SculptBridgeRunner = (
  payload: SculptNanoBananaBridgeRequest,
  repoRoot: string,
  env: Readonly<Record<string, string | undefined>>,
) => Promise<SculptNanoBananaBridgeResponse>;

interface SculptNanoBananaMiddlewareOptions {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly runner?: SculptBridgeRunner;
  readonly timeoutMs?: number;
}

/** Resolves dev-only Nano Banana 3 configuration status without ever returning API key bytes. */
export function getSculptNanoBananaStatus(
  env: Readonly<Record<string, string | undefined>> = process.env,
): SculptNanoBananaStatus {
  const geminiKey = env.GEMINI_API_KEY?.trim() ?? '';
  const googleKey = env.GOOGLE_API_KEY?.trim() ?? '';
  const keySource = geminiKey ? 'GEMINI_API_KEY' : googleKey ? 'GOOGLE_API_KEY' : 'none';
  const model = env.ARCWARD_NANO_BANANA_MODEL?.trim() || DEFAULT_NANO_BANANA_MODEL;
  return {
    configured: keySource !== 'none',
    offlineFallback: true,
    model,
    modes: ['blueprint', 'pbr-relief', 'relief-stamp'],
    keySource,
  };
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  res.end(text);
}

function readRequestBody(req: IncomingMessage, maxBytes: number): Promise<string> {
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

/**
 * Default runner spawning `tools/models/src/nano-banana/cli.ts --json-stdin` with JSON delivered
 * over stdin so no API keys, prompts, or base64 uploads ever appear in process argv.
 */
export async function runNanoBananaCliBridge(
  payload: SculptNanoBananaBridgeRequest,
  repoRoot: string,
  env: Readonly<Record<string, string | undefined>>,
  timeoutMs = 75_000,
): Promise<SculptNanoBananaBridgeResponse> {
  const cliPath = resolve(repoRoot, 'tools', 'models', 'src', 'nano-banana', 'cli.ts');
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', cliPath, '--json-stdin'], {
      cwd: repoRoot,
      env: env as NodeJS.ProcessEnv,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let finished = false;
    const finish = (res: SculptNanoBananaBridgeResponse) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolveRun(res);
    };
    const timer = setTimeout(() => {
      child.kill('SIGKILL');
      const status = getSculptNanoBananaStatus(env);
      finish({
        ok: false,
        configured: status.configured,
        offlineFallback: true,
        errorCode: 'HTTP_ERROR',
        error: 'Nano Banana 3 bridge subprocess timed out',
      });
    }, timeoutMs);

    child.stdout.on('data', (c: Buffer) => outChunks.push(c));
    child.stderr.on('data', (c: Buffer) => errChunks.push(c));
    child.on('error', (err) => {
      const status = getSculptNanoBananaStatus(env);
      finish({
        ok: false,
        configured: status.configured,
        offlineFallback: true,
        errorCode: 'HTTP_ERROR',
        error: err.message,
      });
    });
    child.on('close', () => {
      const stdout = Buffer.concat(outChunks).toString('utf8').trim();
      const stderr = Buffer.concat(errChunks).toString('utf8').trim();
      const status = getSculptNanoBananaStatus(env);
      if (stdout) {
        try {
          finish(JSON.parse(stdout) as SculptNanoBananaBridgeResponse);
          return;
        } catch {
          // fall through to structured error
        }
      }
      finish({
        ok: false,
        configured: status.configured,
        offlineFallback: true,
        errorCode: 'HTTP_ERROR',
        error: stderr || 'Nano Banana 3 bridge returned invalid output',
      });
    });
    child.stdin.end(JSON.stringify(payload));
  });
}

/** Handles one `/_/sculpt/nano-banana*` HTTP request in local Vite dev mode. */
export async function handleSculptNanoBananaRequest(
  req: IncomingMessage,
  res: ServerResponse,
  repoRoot: string,
  opts: SculptNanoBananaMiddlewareOptions = {},
): Promise<boolean> {
  const url = req.url ?? '';
  const pathEnd = url.search(/[?#]/);
  const rawPath = pathEnd >= 0 ? url.slice(0, pathEnd) : url;

  if (rawPath !== SCULPT_NANO_BANANA_STATUS_PATH && rawPath !== SCULPT_NANO_BANANA_GENERATE_PATH) {
    return false;
  }

  const env = opts.env ?? process.env;
  const method = (req.method ?? 'GET').toUpperCase();

  if (rawPath === SCULPT_NANO_BANANA_STATUS_PATH) {
    if (method !== 'GET' && method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      sendJson(res, 405, { ok: false, error: 'method not allowed' });
      return true;
    }
    const status = getSculptNanoBananaStatus(env);
    if (method === 'HEAD') {
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.end();
      return true;
    }
    sendJson(res, 200, status);
    return true;
  }

  if (method !== 'POST') {
    res.setHeader('Allow', 'POST');
    sendJson(res, 405, { ok: false, error: 'method not allowed' });
    return true;
  }

  let rawBody: string;
  try {
    rawBody = await readRequestBody(req, MAX_NANO_BANANA_BODY_BYTES);
  } catch (err) {
    const code = (err as { statusCode?: number }).statusCode === 413 ? 413 : 400;
    sendJson(res, code, {
      ok: false,
      errorCode: 'INVALID_INPUT',
      error: err instanceof Error ? err.message : 'failed to read body',
    });
    return true;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    sendJson(res, 400, { ok: false, errorCode: 'INVALID_INPUT', error: 'invalid JSON body' });
    return true;
  }

  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
    sendJson(res, 400, { ok: false, errorCode: 'INVALID_INPUT', error: 'body must be an object' });
    return true;
  }

  const body = payload as Record<string, unknown>;
  if (typeof body.mode !== 'string' || !VALID_MODES.has(body.mode)) {
    sendJson(res, 400, {
      ok: false,
      errorCode: 'INVALID_INPUT',
      error: "mode must be 'blueprint', 'pbr-relief', or 'relief-stamp'",
    });
    return true;
  }

  const typedReq = body as unknown as SculptNanoBananaBridgeRequest;
  const status = getSculptNanoBananaStatus(env);
  const hasOfflinePlate = Boolean(
    (typeof typedReq.offlinePlateBase64 === 'string' && typedReq.offlinePlateBase64.trim()) ||
      (typeof typedReq.offlinePlatePath === 'string' && typedReq.offlinePlatePath.trim()),
  );

  // Fast graceful fallback when API key is missing and no offline upload was supplied.
  if (!status.configured && !hasOfflinePlate) {
    sendJson(res, 503, {
      ok: false,
      configured: false,
      offlineFallback: true,
      model: status.model,
      mode: typedReq.mode,
      errorCode: 'UNCONFIGURED',
      error:
        'GEMINI_API_KEY or GOOGLE_API_KEY is not configured; upload an offline plate or set a key in local .env.',
    });
    return true;
  }

  const runner =
    opts.runner ?? ((p, r, e) => runNanoBananaCliBridge(p, r, e, opts.timeoutMs ?? 75_000));
  const result = await runner(typedReq, repoRoot, env);
  const httpStatus = result.ok
    ? 200
    : result.errorCode === 'UNCONFIGURED'
      ? 503
      : result.errorCode === 'INVALID_INPUT' ||
          result.errorCode === 'IP_HYGIENE' ||
          result.errorCode === 'PATH_VIOLATION'
        ? 400
        : 502;
  sendJson(res, httpStatus, result);
  return true;
}

/**
 * Dev-only Vite plugin providing `GET /_/sculpt/nano-banana/status` and `POST /_/sculpt/nano-banana`.
 * Sets `apply: 'serve'` so zero bytes or handlers ever run in production `vite build` (`dist/`).
 */
export function sculptNanoBananaMiddleware(
  repoRoot: string,
  opts: SculptNanoBananaMiddlewareOptions = {},
): Plugin {
  const rootAbs = resolve(repoRoot);
  return {
    name: 'arcward-sculpt-nano-banana',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        void handleSculptNanoBananaRequest(req, res, rootAbs, opts)
          .then((handled) => {
            if (!handled) next();
          })
          .catch((err) => {
            if (!res.headersSent) {
              sendJson(res, 500, {
                ok: false,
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
