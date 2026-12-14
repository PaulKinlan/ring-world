// CLI & stdin-JSON runner for Gemini Nano Banana 3 studio bridge (`status`, `generate`, `convert-relief`, `convert-stamp`, `--json-stdin`).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { getNanoBananaStatus, runStudioBridgeJob } from './client.ts';
import { buildRule5Provenance, sha256Hex, writeRule5ProvenanceFiles } from './provenance.ts';
import { convertImageToReliefStamp, convertReliefPlateToPbr } from './relief.ts';
import {
  type BlueprintViewAngle,
  type NanoBananaAspectRatio,
  NanoBananaError,
  type NanoBananaImageSize,
  type NanoBananaStudioMode,
  type StudioBridgeJobRequest,
} from './types.ts';

interface StdinBridgePayload {
  readonly mode: NanoBananaStudioMode;
  readonly subject?: string;
  readonly prompt?: string;
  readonly details?: string;
  readonly view?: BlueprintViewAngle;
  readonly aspectRatio?: NanoBananaAspectRatio;
  readonly imageSize?: NanoBananaImageSize;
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

function toBase64(bytes: Uint8Array | undefined): string | undefined {
  return bytes ? Buffer.from(bytes).toString('base64') : undefined;
}

function decodeBase64Field(raw: string | undefined): Uint8Array | undefined {
  if (!raw?.trim()) return undefined;
  const trimmed = raw.trim();
  const dataUrlIdx = trimmed.indexOf('base64,');
  const b64 = dataUrlIdx >= 0 ? trimmed.slice(dataUrlIdx + 7) : trimmed;
  return new Uint8Array(Buffer.from(b64, 'base64'));
}

/** Executes a serializable JSON bridge payload (used by `cli.ts --json-stdin` and Vite middleware). */
export async function executeStudioBridgeJsonPayload(
  payload: StdinBridgePayload,
  repoRoot: string,
): Promise<Record<string, unknown>> {
  const req: StudioBridgeJobRequest = {
    mode: payload.mode,
    subject: payload.subject,
    prompt: payload.prompt,
    details: payload.details,
    view: payload.view,
    aspectRatio: payload.aspectRatio,
    imageSize: payload.imageSize,
    id: payload.id,
    size: payload.size,
    normalStrength: payload.normalStrength,
    heightInvert: payload.heightInvert,
    repairSeam: payload.repairSeam,
    allowSeamFailure: payload.allowSeamFailure,
    featherFraction: payload.featherFraction,
    offlinePlateBytes: decodeBase64Field(payload.offlinePlateBase64),
    offlinePlateMimeType: payload.offlinePlateMimeType,
    offlinePlatePath: payload.offlinePlatePath,
    referenceImageBytes: decodeBase64Field(payload.referenceImageBase64),
    referenceImageMimeType: payload.referenceImageMimeType,
  };

  const res = await runStudioBridgeJob(req, {
    allowedOfflineRoot: join(repoRoot, 'assets'),
    allowedOutRoot: repoRoot,
  });

  return {
    ok: res.ok,
    configured: res.configured,
    offlineFallback: res.offlineFallback,
    offline: res.offline,
    mode: res.mode,
    model: res.model,
    prompt: res.prompt,
    aspectRatio: res.aspectRatio,
    imageSize: res.imageSize,
    mimeType: res.mimeType,
    rawImageSha256: res.rawImageSha256,
    rawImageBase64: toBase64(res.rawImageBytes),
    textNotes: res.textNotes,
    pbrRelief: res.pbrRelief
      ? {
          size: res.pbrRelief.size,
          fallbackSize: res.pbrRelief.fallbackSize,
          seamless: res.pbrRelief.seamless,
          rawTilt: res.pbrRelief.rawTilt,
          postTilt: res.pbrRelief.postTilt,
          repaired: res.pbrRelief.repaired,
          normalPsnrDb: res.pbrRelief.normalPsnrDb,
          mrPsnrDb: res.pbrRelief.mrPsnrDb,
          meanNx: res.pbrRelief.meanNx,
          meanNy: res.pbrRelief.meanNy,
          heightPngBase64: toBase64(res.pbrRelief.heightPng),
          normalPngBase64: toBase64(res.pbrRelief.normalPng),
          mrPngBase64: toBase64(res.pbrRelief.mrPng),
          normalKtx2Base64: toBase64(res.pbrRelief.normalKtx2),
          mrKtx2Base64: toBase64(res.pbrRelief.mrKtx2),
        }
      : undefined,
    reliefStamp: res.reliefStamp
      ? {
          size: res.reliefStamp.size,
          min: res.reliefStamp.min,
          max: res.reliefStamp.max,
          mean: res.reliefStamp.mean,
          stampPngBase64: toBase64(res.reliefStamp.stampPng),
        }
      : undefined,
    provenance: res.provenance
      ? {
          promptJson: res.provenance.promptJson,
          sourceMdText: res.provenance.sourceMdText,
        }
      : undefined,
    error: res.error,
    errorCode: res.errorCode,
  };
}

function flagValue(argv: readonly string[], flag: string): string | undefined {
  const idx = argv.indexOf(flag);
  if (idx < 0) return undefined;
  return argv[idx + 1];
}

export async function runNanoBananaCli(
  argv: readonly string[],
  repoRoot = process.cwd(),
): Promise<{ readonly code: number; readonly stdout: string; readonly stderr: string }> {
  const cmd = argv[0] ?? 'help';

  if (argv.includes('--json-stdin')) {
    const rawStdin = readFileSync(0, 'utf8');
    let parsed: StdinBridgePayload;
    try {
      parsed = JSON.parse(rawStdin) as StdinBridgePayload;
    } catch {
      return {
        code: 1,
        stdout: '',
        stderr: JSON.stringify({
          ok: false,
          errorCode: 'INVALID_INPUT',
          error: 'invalid stdin JSON',
        }),
      };
    }
    const result = await executeStudioBridgeJsonPayload(parsed, repoRoot);
    return {
      code: result.ok ? 0 : 1,
      stdout: `${JSON.stringify(result)}\n`,
      stderr: '',
    };
  }

  if (cmd === 'status') {
    const status = getNanoBananaStatus();
    return { code: 0, stdout: `${JSON.stringify(status, null, 2)}\n`, stderr: '' };
  }

  if (cmd === 'generate') {
    const mode = (flagValue(argv, '--mode') ?? 'pbr-relief') as NanoBananaStudioMode;
    const subject = flagValue(argv, '--subject') ?? '';
    const prompt = flagValue(argv, '--prompt');
    const details = flagValue(argv, '--details');
    const view = flagValue(argv, '--view') as BlueprintViewAngle | undefined;
    const aspectRatio = flagValue(argv, '--aspect') as NanoBananaAspectRatio | undefined;
    const imageSize = flagValue(argv, '--image-size') as NanoBananaImageSize | undefined;
    const id = flagValue(argv, '--id');
    const outDir = flagValue(argv, '--out-dir');
    const offlinePlatePath = flagValue(argv, '--offline-plate');
    const sizeRaw = flagValue(argv, '--size');
    const strRaw = flagValue(argv, '--normal-strength');

    const res = await runStudioBridgeJob(
      {
        mode,
        subject,
        prompt,
        details,
        view,
        aspectRatio,
        imageSize,
        id,
        outDir,
        offlinePlatePath,
        size: sizeRaw ? Number(sizeRaw) : undefined,
        normalStrength: strRaw ? Number(strRaw) : undefined,
        heightInvert: argv.includes('--height-invert'),
        repairSeam: argv.includes('--repair-seam'),
        allowSeamFailure: argv.includes('--allow-seam-failure'),
      },
      {
        allowedOfflineRoot: repoRoot,
        allowedOutRoot: repoRoot,
      },
    );

    const summary = {
      ok: res.ok,
      configured: res.configured,
      offlineFallback: res.offlineFallback,
      offline: res.offline,
      mode: res.mode,
      model: res.model,
      rawImageSha256: res.rawImageSha256,
      seamless: res.pbrRelief?.seamless,
      writtenFiles: res.writtenFiles,
      error: res.error,
      errorCode: res.errorCode,
    };
    return {
      code: res.ok ? 0 : 1,
      stdout: `${JSON.stringify(summary, null, 2)}\n`,
      stderr: res.ok ? '' : `${res.error ?? 'failed'}\n`,
    };
  }

  if (cmd === 'convert-relief') {
    const inputPath = argv[1];
    if (!inputPath) {
      throw new NanoBananaError('INVALID_INPUT', 'convert-relief requires <plate.png>');
    }
    const bytes = new Uint8Array(readFileSync(resolve(repoRoot, inputPath)));
    const sizeRaw = flagValue(argv, '--size');
    const strRaw = flagValue(argv, '--normal-strength');
    const id = flagValue(argv, '--id') ?? 'custom-relief';
    const outDir = resolve(repoRoot, flagValue(argv, '--out-dir') ?? 'tmp-relief-out');
    const relief = convertReliefPlateToPbr(bytes, {
      size: sizeRaw ? Number(sizeRaw) : undefined,
      normalStrength: strRaw ? Number(strRaw) : undefined,
      heightInvert: argv.includes('--height-invert'),
      repairSeam: argv.includes('--repair-seam'),
      allowSeamFailure: argv.includes('--allow-seam-failure'),
    });
    const prov = buildRule5Provenance({
      id,
      kind: 'surface',
      generatorModel: 'offline-plate',
      prompt: `Offline relief conversion for ${id}`,
      sourceSha256: sha256Hex(bytes),
      resolution: [relief.size, relief.size],
      command: `node --experimental-strip-types tools/models/src/nano-banana/cli.ts convert-relief --id ${id}`,
      mode: 'pbr-relief',
      repairSeam: argv.includes('--repair-seam'),
      heightInvert: argv.includes('--height-invert'),
      seamlessMetrics: relief.seamless,
    });
    mkdirSync(outDir, { recursive: true });
    writeRule5ProvenanceFiles(outDir, prov);
    writeFileSync(join(outDir, 'height.png'), relief.heightPng);
    writeFileSync(join(outDir, 'normal.png'), relief.normalPng);
    writeFileSync(join(outDir, 'mr.png'), relief.mrPng);
    writeFileSync(join(outDir, 'normal.ktx2'), relief.normalKtx2);
    writeFileSync(join(outDir, 'mr.ktx2'), relief.mrKtx2);
    return {
      code: 0,
      stdout: `${JSON.stringify({ ok: true, id, size: relief.size, seamless: relief.seamless }, null, 2)}\n`,
      stderr: '',
    };
  }

  if (cmd === 'convert-stamp') {
    const inputPath = argv[1];
    if (!inputPath) {
      throw new NanoBananaError('INVALID_INPUT', 'convert-stamp requires <plate.png>');
    }
    const bytes = new Uint8Array(readFileSync(resolve(repoRoot, inputPath)));
    const sizeRaw = flagValue(argv, '--size');
    const outPath = resolve(repoRoot, flagValue(argv, '--out') ?? 'stamp.png');
    const stamp = convertImageToReliefStamp(bytes, {
      size: sizeRaw ? Number(sizeRaw) : undefined,
      heightInvert: argv.includes('--height-invert'),
    });
    writeFileSync(outPath, stamp.stampPng);
    return {
      code: 0,
      stdout: `${JSON.stringify({ ok: true, size: stamp.size, min: stamp.min, max: stamp.max, mean: stamp.mean }, null, 2)}\n`,
      stderr: '',
    };
  }

  return {
    code: 0,
    stdout:
      'Usage: node --experimental-strip-types tools/models/src/nano-banana/cli.ts <status|generate|convert-relief|convert-stamp|--json-stdin>\n',
    stderr: '',
  };
}

function writeStreamFlushed(stream: NodeJS.WriteStream, text: string): Promise<void> {
  if (!text) return Promise.resolve();
  return new Promise((resolveWrite, rejectWrite) => {
    stream.write(text, (err) => {
      if (err) rejectWrite(err);
      else resolveWrite();
    });
  });
}

if (import.meta.main) {
  runNanoBananaCli(process.argv.slice(2), resolve(import.meta.dirname, '../../../..'))
    .then(async (res) => {
      await Promise.all([
        writeStreamFlushed(process.stdout, res.stdout),
        writeStreamFlushed(process.stderr, res.stderr),
      ]);
      process.exitCode = res.code;
    })
    .catch(async (err) => {
      await writeStreamFlushed(
        process.stderr,
        `${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exitCode = 1;
    });
}
