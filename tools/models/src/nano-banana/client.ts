// Server/CLI-only Gemini Nano Banana 3 HTTP client + studio job runner (built-in fetch only).
// Reads GEMINI_API_KEY / GOOGLE_API_KEY and ARCWARD_NANO_BANANA_MODEL strictly from env,
// sends keys exclusively via `x-goog-api-key` header (never URL query strings), and supports
// 100% offline local-plate fallback when unconfigured.
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve, sep } from 'node:path';
import { assertHardSfPrompt, buildStudioPrompt } from './prompts.ts';
import { buildRule5Provenance, sha256Hex, writeRule5ProvenanceFiles } from './provenance.ts';
import { convertImageToReliefStamp, convertReliefPlateToPbr } from './relief.ts';
import {
  DEFAULT_NANO_BANANA_MODEL,
  DEFAULT_NANO_BANANA_TIMEOUT_MS,
  GEMINI_API_BASE_URL,
  type GenerateWithNanoBananaRequest,
  type GenerateWithNanoBananaResult,
  NANO_BANANA_STUDIO_MODES,
  type NanoBananaAspectRatio,
  type NanoBananaClientConfig,
  NanoBananaError,
  type NanoBananaImageSize,
  type NanoBananaStatus,
  type PbrReliefConversionResult,
  type ReliefStampConversionResult,
  type StudioBridgeJobRequest,
  type StudioBridgeJobResult,
} from './types.ts';

interface NanoBananaClientDeps {
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly fetchFn?: typeof fetch;
  readonly allowedOfflineRoot?: string;
  readonly allowedOutRoot?: string;
}

interface GeminiResponsePart {
  readonly text?: string;
  readonly inlineData?: { readonly mimeType?: string; readonly data?: string };
  readonly inline_data?: { readonly mime_type?: string; readonly data?: string };
}

interface GeminiGenerateContentResponse {
  readonly candidates?: readonly {
    readonly finishReason?: string;
    readonly content?: { readonly parts?: readonly GeminiResponsePart[] };
  }[];
  readonly promptFeedback?: { readonly blockReason?: string };
  readonly error?: { readonly message?: string; readonly code?: number };
}

function scrubSecret(message: string, apiKey: string | null): string {
  if (!apiKey) return message;
  return message.split(apiKey).join('[REDACTED]');
}

function resolveUnderRoot(rootDir: string, candidatePath: string, label: string): string {
  const rootAbs = resolve(rootDir);
  const abs = resolve(rootAbs, candidatePath);
  if (abs !== rootAbs && !abs.startsWith(`${rootAbs}${sep}`)) {
    throw new NanoBananaError(
      'PATH_VIOLATION',
      `${label} path '${candidatePath}' escapes allowed root`,
    );
  }
  return abs;
}

/** Resolves dev-only server/CLI Nano Banana 3 configuration strictly from environment variables. */
export function resolveNanoBananaConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): NanoBananaClientConfig {
  const geminiKey = env.GEMINI_API_KEY?.trim() ?? '';
  const googleKey = env.GOOGLE_API_KEY?.trim() ?? '';
  const apiKey = geminiKey || googleKey || null;
  const keySource = geminiKey ? 'GEMINI_API_KEY' : googleKey ? 'GOOGLE_API_KEY' : 'none';
  const modelRaw = env.ARCWARD_NANO_BANANA_MODEL?.trim() ?? '';
  const timeoutRaw = Number(env.ARCWARD_NANO_BANANA_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(timeoutRaw) && timeoutRaw >= 1_000
      ? Math.min(180_000, Math.floor(timeoutRaw))
      : DEFAULT_NANO_BANANA_TIMEOUT_MS;
  return {
    apiKey,
    keySource,
    model: modelRaw || DEFAULT_NANO_BANANA_MODEL,
    baseUrl: GEMINI_API_BASE_URL,
    timeoutMs,
  };
}

/** Safe status summary exposing zero secrets (`configured: false, offlineFallback: true` when unset). */
export function getNanoBananaStatus(
  env: Readonly<Record<string, string | undefined>> = process.env,
): NanoBananaStatus {
  const cfg = resolveNanoBananaConfig(env);
  return {
    configured: cfg.apiKey !== null,
    offlineFallback: true,
    model: cfg.model,
    modes: NANO_BANANA_STUDIO_MODES,
    keySource: cfg.keySource,
  };
}

function resolvePromptFields(req: GenerateWithNanoBananaRequest): {
  readonly prompt: string;
  readonly aspectRatio: NanoBananaAspectRatio;
  readonly imageSize: NanoBananaImageSize;
} {
  if (req.prompt?.trim()) {
    const prompt = req.prompt.trim();
    assertHardSfPrompt(prompt);
    return {
      prompt,
      aspectRatio: req.aspectRatio ?? (req.mode === 'blueprint' ? '16:9' : '1:1'),
      imageSize: req.imageSize ?? '1K',
    };
  }
  const built = buildStudioPrompt({
    mode: req.mode,
    subject: req.subject ?? '',
    details: req.details,
    view: req.view,
    aspectRatio: req.aspectRatio,
    imageSize: req.imageSize,
  });
  return {
    prompt: built.prompt,
    aspectRatio: built.aspectRatio,
    imageSize: built.imageSize,
  };
}

/**
 * Generates an image plate via Gemini Nano Banana 3 (`generateContent`) OR processes a local
 * offline plate upload/file cleanly when offline or unconfigured.
 */
export async function generateWithNanoBanana(
  req: GenerateWithNanoBananaRequest,
  deps: NanoBananaClientDeps = {},
): Promise<GenerateWithNanoBananaResult> {
  const cfg = resolveNanoBananaConfig(deps.env);
  let resolvedPrompt: ReturnType<typeof resolvePromptFields>;
  try {
    resolvedPrompt = resolvePromptFields(req);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      configured: cfg.apiKey !== null,
      offlineFallback: true,
      offline: false,
      model: cfg.model,
      mode: req.mode,
      prompt: req.prompt ?? req.subject ?? '',
      aspectRatio: req.aspectRatio ?? '1:1',
      imageSize: req.imageSize ?? '1K',
      error: message,
      errorCode: err instanceof NanoBananaError ? err.code : 'INVALID_INPUT',
    };
  }

  // Offline plate path or inline upload works 100% deterministically with zero API key.
  let offlineBytes = req.offlinePlateBytes;
  if (!offlineBytes && req.offlinePlatePath) {
    try {
      const root = deps.allowedOfflineRoot ?? process.cwd();
      const abs = resolveUnderRoot(root, req.offlinePlatePath, 'offlinePlatePath');
      if (!existsSync(abs) || !statSync(abs).isFile()) {
        throw new NanoBananaError('INVALID_INPUT', 'offlinePlatePath does not exist');
      }
      offlineBytes = new Uint8Array(readFileSync(abs));
    } catch (err) {
      return {
        ok: false,
        configured: cfg.apiKey !== null,
        offlineFallback: true,
        offline: true,
        model: 'offline-plate',
        mode: req.mode,
        prompt: resolvedPrompt.prompt,
        aspectRatio: resolvedPrompt.aspectRatio,
        imageSize: resolvedPrompt.imageSize,
        error: err instanceof Error ? err.message : String(err),
        errorCode: err instanceof NanoBananaError ? err.code : 'PATH_VIOLATION',
      };
    }
  }

  if (offlineBytes) {
    if (offlineBytes.byteLength === 0) {
      return {
        ok: false,
        configured: cfg.apiKey !== null,
        offlineFallback: true,
        offline: true,
        model: 'offline-plate',
        mode: req.mode,
        prompt: resolvedPrompt.prompt,
        aspectRatio: resolvedPrompt.aspectRatio,
        imageSize: resolvedPrompt.imageSize,
        error: 'offlinePlateBytes must not be empty',
        errorCode: 'EMPTY_IMAGE',
      };
    }
    return {
      ok: true,
      configured: cfg.apiKey !== null,
      offlineFallback: true,
      offline: true,
      model: 'offline-plate',
      mode: req.mode,
      prompt: resolvedPrompt.prompt,
      aspectRatio: resolvedPrompt.aspectRatio,
      imageSize: resolvedPrompt.imageSize,
      mimeType: req.offlinePlateMimeType ?? 'image/png',
      imageBytes: offlineBytes,
      imageSha256: sha256Hex(offlineBytes),
    };
  }

  if (!cfg.apiKey) {
    return {
      ok: false,
      configured: false,
      offlineFallback: true,
      offline: false,
      model: cfg.model,
      mode: req.mode,
      prompt: resolvedPrompt.prompt,
      aspectRatio: resolvedPrompt.aspectRatio,
      imageSize: resolvedPrompt.imageSize,
      error:
        'GEMINI_API_KEY or GOOGLE_API_KEY is not configured; provide offlinePlateBytes/offlinePlatePath or set a local key.',
      errorCode: 'UNCONFIGURED',
    };
  }

  const fetchImpl = deps.fetchFn ?? globalThis.fetch;
  const endpoint = `${cfg.baseUrl}/${encodeURIComponent(cfg.model)}:generateContent`;
  const parts: Array<
    | { readonly text: string }
    | { readonly inlineData: { readonly mimeType: string; readonly data: string } }
  > = [{ text: resolvedPrompt.prompt }];
  if (req.referenceImageBytes && req.referenceImageBytes.byteLength > 0) {
    parts.push({
      inlineData: {
        mimeType: req.referenceImageMimeType ?? 'image/png',
        data: Buffer.from(req.referenceImageBytes).toString('base64'),
      },
    });
  }

  const body = JSON.stringify({
    contents: [{ parts }],
    generationConfig: {
      responseModalities: ['IMAGE'],
      imageConfig: {
        aspectRatio: resolvedPrompt.aspectRatio,
        imageSize: resolvedPrompt.imageSize,
      },
    },
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), cfg.timeoutMs);
  let res: Response;
  try {
    res = await fetchImpl(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': cfg.apiKey,
      },
      body,
      signal: controller.signal,
    });
  } catch (err) {
    clearTimeout(timer);
    const msg = scrubSecret(err instanceof Error ? err.message : String(err), cfg.apiKey);
    return {
      ok: false,
      configured: true,
      offlineFallback: true,
      offline: false,
      model: cfg.model,
      mode: req.mode,
      prompt: resolvedPrompt.prompt,
      aspectRatio: resolvedPrompt.aspectRatio,
      imageSize: resolvedPrompt.imageSize,
      error: `Gemini API request failed: ${msg}`,
      errorCode: 'HTTP_ERROR',
    };
  }
  clearTimeout(timer);

  let parsed: GeminiGenerateContentResponse;
  try {
    parsed = (await res.json()) as GeminiGenerateContentResponse;
  } catch {
    return {
      ok: false,
      configured: true,
      offlineFallback: true,
      offline: false,
      model: cfg.model,
      mode: req.mode,
      prompt: resolvedPrompt.prompt,
      aspectRatio: resolvedPrompt.aspectRatio,
      imageSize: resolvedPrompt.imageSize,
      error: `Gemini API returned non-JSON HTTP ${res.status}`,
      errorCode: 'HTTP_ERROR',
    };
  }

  if (!res.ok) {
    const errText = scrubSecret(
      parsed?.error?.message ?? `Gemini API HTTP ${res.status}`,
      cfg.apiKey,
    );
    return {
      ok: false,
      configured: true,
      offlineFallback: true,
      offline: false,
      model: cfg.model,
      mode: req.mode,
      prompt: resolvedPrompt.prompt,
      aspectRatio: resolvedPrompt.aspectRatio,
      imageSize: resolvedPrompt.imageSize,
      error: errText,
      errorCode: 'HTTP_ERROR',
    };
  }

  if (parsed.promptFeedback?.blockReason) {
    return {
      ok: false,
      configured: true,
      offlineFallback: true,
      offline: false,
      model: cfg.model,
      mode: req.mode,
      prompt: resolvedPrompt.prompt,
      aspectRatio: resolvedPrompt.aspectRatio,
      imageSize: resolvedPrompt.imageSize,
      error: `Gemini blocked prompt: ${parsed.promptFeedback.blockReason}`,
      errorCode: 'BLOCKED',
    };
  }

  const candidateParts = parsed.candidates?.[0]?.content?.parts ?? [];
  const textNotes: string[] = [];
  let imageBytes: Uint8Array | undefined;
  let mimeType = 'image/png';

  for (const part of candidateParts) {
    if (typeof part.text === 'string' && part.text.trim()) {
      textNotes.push(part.text.trim());
    }
    const inline = part.inlineData;
    const inlineSnake = part.inline_data;
    const b64 = inline?.data ?? inlineSnake?.data;
    const mt = inline?.mimeType ?? inlineSnake?.mime_type;
    if (!imageBytes && typeof b64 === 'string' && b64.length > 0) {
      imageBytes = new Uint8Array(Buffer.from(b64, 'base64'));
      if (mt) mimeType = mt;
    }
  }

  if (!imageBytes || imageBytes.byteLength === 0) {
    return {
      ok: false,
      configured: true,
      offlineFallback: true,
      offline: false,
      model: cfg.model,
      mode: req.mode,
      prompt: resolvedPrompt.prompt,
      aspectRatio: resolvedPrompt.aspectRatio,
      imageSize: resolvedPrompt.imageSize,
      textNotes,
      error: 'Gemini response contained no image inlineData part',
      errorCode: 'EMPTY_IMAGE',
    };
  }

  return {
    ok: true,
    configured: true,
    offlineFallback: true,
    offline: false,
    model: cfg.model,
    mode: req.mode,
    prompt: resolvedPrompt.prompt,
    aspectRatio: resolvedPrompt.aspectRatio,
    imageSize: resolvedPrompt.imageSize,
    mimeType,
    imageBytes,
    imageSha256: sha256Hex(imageBytes),
    textNotes: textNotes.length > 0 ? textNotes : undefined,
  };
}

/**
 * End-to-end studio bridge job: builds prompt, generates via Nano Banana 3 (or offline plate),
 * runs mode post-processing (`pbr-relief` -> Design 71 normals/MR/BC5 KTX2, `relief-stamp` ->
 * feathered grayscale displacement mask), constructs Rule 5 provenance, and optionally writes files.
 */
export async function runStudioBridgeJob(
  req: StudioBridgeJobRequest,
  deps: NanoBananaClientDeps = {},
): Promise<StudioBridgeJobResult> {
  const gen = await generateWithNanoBanana(req, deps);
  if (!gen.ok || !gen.imageBytes || !gen.imageSha256) {
    return {
      ok: false,
      configured: gen.configured,
      offlineFallback: true,
      offline: gen.offline,
      mode: gen.mode,
      model: gen.model,
      prompt: gen.prompt,
      aspectRatio: gen.aspectRatio,
      imageSize: gen.imageSize,
      textNotes: gen.textNotes,
      error: gen.error,
      errorCode: gen.errorCode,
    };
  }

  let pbrRelief: PbrReliefConversionResult | undefined;
  let reliefStamp: ReliefStampConversionResult | undefined;
  let resTuple: readonly [number, number] = [1024, 1024];

  try {
    if (req.mode === 'pbr-relief') {
      pbrRelief = convertReliefPlateToPbr(gen.imageBytes, {
        size: req.size,
        normalStrength: req.normalStrength,
        heightInvert: req.heightInvert,
        repairSeam: req.repairSeam,
        allowSeamFailure: req.allowSeamFailure,
        roughnessProfile: req.roughnessProfile,
        sourceMimeType: gen.mimeType,
      });
      resTuple = [pbrRelief.size, pbrRelief.size];
    } else if (req.mode === 'relief-stamp') {
      reliefStamp = convertImageToReliefStamp(gen.imageBytes, {
        size: req.size,
        heightInvert: req.heightInvert,
        featherFraction: req.featherFraction,
        sourceMimeType: gen.mimeType,
      });
      resTuple = [reliefStamp.size, reliefStamp.size];
    }
  } catch (err) {
    return {
      ok: false,
      configured: gen.configured,
      offlineFallback: true,
      offline: gen.offline,
      mode: gen.mode,
      model: gen.model,
      prompt: gen.prompt,
      aspectRatio: gen.aspectRatio,
      imageSize: gen.imageSize,
      mimeType: gen.mimeType,
      rawImageBytes: gen.imageBytes,
      rawImageSha256: gen.imageSha256,
      error: err instanceof Error ? err.message : String(err),
      errorCode: err instanceof NanoBananaError ? err.code : 'DECODE_ERROR',
    };
  }

  const assetId =
    (req.id ?? req.subject ?? `studio-${req.mode}`)
      .toLowerCase()
      .replace(/[^a-z0-9/_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || `studio-${req.mode}`;
  const kind =
    req.mode === 'blueprint' ? 'blueprint' : req.mode === 'pbr-relief' ? 'surface' : 'relief-stamp';
  const provenance = buildRule5Provenance({
    id: assetId,
    kind,
    generatorModel: gen.offline ? 'offline-plate' : gen.model,
    generatedDate: req.generatedDate,
    prompt: gen.prompt,
    sourceSha256: gen.imageSha256,
    resolution: resTuple,
    command:
      req.command ??
      `node --experimental-strip-types tools/models/src/nano-banana/cli.ts generate --mode ${req.mode} --id ${assetId}`,
    mode: req.mode,
    view: req.view,
    normalStrength: req.normalStrength,
    heightInvert: req.heightInvert,
    repairSeam: req.repairSeam,
    roughnessProfile: req.roughnessProfile,
    seamlessMetrics: pbrRelief?.seamless,
  });

  let writtenFiles: string[] | undefined;
  if (req.outDir) {
    const outRoot = deps.allowedOutRoot ?? process.cwd();
    const absOut = resolveUnderRoot(outRoot, req.outDir, 'outDir');
    mkdirSync(absOut, { recursive: true });
    writtenFiles = [...writeRule5ProvenanceFiles(absOut, provenance)];
    const ext =
      gen.mimeType === 'image/jpeg' ? 'jpg' : gen.mimeType === 'image/webp' ? 'webp' : 'png';
    const platePath = join(absOut, `plate.${ext}`);
    writeFileSync(platePath, gen.imageBytes);
    writtenFiles.push(platePath);
    if (pbrRelief) {
      const files: readonly [string, Uint8Array][] = [
        ['height.png', pbrRelief.heightPng],
        ['normal.png', pbrRelief.normalPng],
        ['mr.png', pbrRelief.mrPng],
        ['normal.ktx2', pbrRelief.normalKtx2],
        ['mr.ktx2', pbrRelief.mrKtx2],
      ];
      for (const [name, data] of files) {
        const p = join(absOut, name);
        writeFileSync(p, data);
        writtenFiles.push(p);
      }
    } else if (reliefStamp) {
      const p = join(absOut, 'stamp.png');
      writeFileSync(p, reliefStamp.stampPng);
      writtenFiles.push(p);
    }
  }

  return {
    ok: true,
    configured: gen.configured,
    offlineFallback: true,
    offline: gen.offline,
    mode: gen.mode,
    model: gen.model,
    prompt: gen.prompt,
    aspectRatio: gen.aspectRatio,
    imageSize: gen.imageSize,
    mimeType: gen.mimeType,
    rawImageBytes: gen.imageBytes,
    rawImageSha256: gen.imageSha256,
    textNotes: gen.textNotes,
    pbrRelief,
    reliefStamp,
    provenance,
    writtenFiles,
  };
}
