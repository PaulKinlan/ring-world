import { extractServerError, safeReadJson, toUint8Array } from './parsers.ts';
import {
  ECHO_STONE_MAX_AUDIO_BYTES,
  type EchoStoneAudioContentType,
  type FetchEchoAudioResult,
  type RemoteClientHost,
  type UploadEchoAudioResult,
} from './types.ts';
import { isPlainObject, isValidEchoAudioKey, own, validateClientEchoAudio } from './validators.ts';

export async function executeUploadEchoAudio(
  host: RemoteClientHost,
  rawBytes: Uint8Array | ArrayBuffer,
  contentType: EchoStoneAudioContentType,
): Promise<UploadEchoAudioResult> {
  const bytes = toUint8Array(rawBytes);
  if (!bytes) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_input',
      error: 'audio payload must be Uint8Array or ArrayBuffer',
    };
  }
  const checked = validateClientEchoAudio(bytes, contentType);
  if (!checked.ok) {
    return checked;
  }
  if (!host.getSharedMode()) {
    return {
      ok: false,
      status: 0,
      code: 'disabled_untouched_world',
      error: 'remote echo-stones audio upload is disabled on untouched worlds',
    };
  }
  if (!host.canNetwork()) {
    return {
      ok: false,
      status: 0,
      code: 'offline_or_inactive',
      error: 'network sync unavailable',
    };
  }

  const bodyCopy = new Uint8Array(bytes.byteLength);
  bodyCopy.set(bytes);
  const url = `${host.baseEchoUrl()}/audio`;
  const outcome = await host.trackedFetch(url, {
    method: 'PUT',
    headers: { 'Content-Type': checked.contentType },
    body: bodyCopy,
  });
  if ('error' in outcome) {
    return {
      ok: false,
      status: 0,
      code: outcome.aborted ? 'aborted' : 'network_error',
      error: outcome.error,
    };
  }

  const { res } = outcome;
  const raw = await safeReadJson(res);
  if (!res.ok) {
    const err = extractServerError(raw, res.status);
    return { ok: false, status: res.status, code: err.code, error: err.error };
  }
  if (!isPlainObject(raw)) {
    return {
      ok: false,
      status: res.status,
      code: 'invalid_response',
      error: 'malformed audio upload response',
    };
  }
  const audioKey = own(raw, 'audioKey');
  const byteLength = own(raw, 'byteLength');
  const ct = own(raw, 'contentType');
  const storage = own(raw, 'storage');
  const duplicate = own(raw, 'duplicate') === true;
  if (
    !isValidEchoAudioKey(audioKey) ||
    typeof byteLength !== 'number' ||
    !Number.isSafeInteger(byteLength) ||
    byteLength < 4 ||
    byteLength > ECHO_STONE_MAX_AUDIO_BYTES ||
    (ct !== 'audio/ogg' && ct !== 'audio/webm') ||
    (storage !== 'r2' && storage !== 'd1')
  ) {
    return {
      ok: false,
      status: res.status,
      code: 'invalid_response',
      error: 'malformed audio upload metadata',
    };
  }
  return {
    ok: true,
    status: res.status,
    audioKey,
    byteLength,
    contentType: ct,
    storage,
    duplicate,
  };
}

export async function executeFetchEchoAudio(
  host: RemoteClientHost,
  audioKey: string,
): Promise<FetchEchoAudioResult> {
  // Strict client-side `/^[0-9a-f]{64}$/` guard before any network call.
  if (!isValidEchoAudioKey(audioKey)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_input',
      error: 'audioKey must be a 64-character lowercase hex SHA-256 digest',
    };
  }
  if (!host.getSharedMode()) {
    return {
      ok: false,
      status: 0,
      code: 'disabled_untouched_world',
      error: 'remote echo-stones audio fetch is disabled on untouched worlds',
    };
  }
  if (!host.canNetwork()) {
    return {
      ok: false,
      status: 0,
      code: 'offline_or_inactive',
      error: 'network sync unavailable',
    };
  }

  const url = `${host.baseEchoUrl()}/audio/${audioKey}`;
  const outcome = await host.trackedFetch(url, { method: 'GET' });
  if ('error' in outcome) {
    return {
      ok: false,
      status: 0,
      code: outcome.aborted ? 'aborted' : 'network_error',
      error: outcome.error,
    };
  }

  const { res } = outcome;
  if (!res.ok) {
    const body = await safeReadJson(res);
    const err = extractServerError(body, res.status);
    return { ok: false, status: res.status, code: err.code, error: err.error };
  }

  const rawCt = (res.headers?.get?.('Content-Type') ?? '').split(';')[0]?.trim().toLowerCase();
  const contentType: EchoStoneAudioContentType =
    rawCt === 'audio/webm' ? 'audio/webm' : 'audio/ogg';

  let bytes: Uint8Array;
  try {
    const buf = await res.arrayBuffer();
    bytes = new Uint8Array(buf);
  } catch {
    return {
      ok: false,
      status: res.status,
      code: 'invalid_response',
      error: 'failed to read audio clip bytes',
    };
  }
  if (bytes.byteLength < 4 || bytes.byteLength > ECHO_STONE_MAX_AUDIO_BYTES) {
    return {
      ok: false,
      status: res.status,
      code: 'payload_too_large',
      error: 'downloaded audio clip outside valid size bounds',
    };
  }

  return {
    ok: true,
    status: res.status,
    audioKey,
    contentType,
    byteLength: bytes.byteLength,
    bytes,
  };
}
