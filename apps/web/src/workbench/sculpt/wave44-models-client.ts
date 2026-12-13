// Browser client for dev-only Wave 44-A/B sculpt model bridge (`/_/sculpt/models/*`, #5875).

export interface Wave44PresetMeta {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly defaultCreaseDeg: number;
  readonly reliefUrl?: string;
}

interface Wave44BuildParams {
  readonly presetId: string;
  readonly sdfBlend: number;
  readonly subdivideLevel: 0 | 1 | 2;
  readonly taubinIterations: number;
  readonly creaseDeg: number;
}

interface Wave44BuildClientResult {
  readonly ok: boolean;
  readonly presetId: string;
  readonly glbBytes?: Uint8Array;
  readonly vertexCount?: number;
  readonly triangleCounts?: readonly [number, number, number];
  readonly reliefUrl?: string;
  readonly buildMs?: number;
  readonly error?: string;
}

const PRESETS_URL = '/_/sculpt/models/presets';
const BUILD_URL = '/_/sculpt/models/build';

function decodeBase64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Fetches allowlisted Wave 44-A/B SDF & subdivision presets; degrades cleanly offline. */
export async function fetchWave44Presets(
  fetchImpl: typeof fetch = fetch,
): Promise<readonly Wave44PresetMeta[]> {
  try {
    const res = await fetchImpl(PRESETS_URL, { method: 'GET' });
    if (!res.ok) return [];
    const data = (await res.json()) as { presets?: Wave44PresetMeta[] };
    return Array.isArray(data.presets) ? data.presets : [];
  } catch {
    return [];
  }
}

/** Requests a live Wave 44-A/B WASM rebuild returning `MODEL_VERTEX_LAYOUT` `.glb` bytes. */
export async function buildWave44PresetModel(
  params: Wave44BuildParams,
  fetchImpl: typeof fetch = fetch,
): Promise<Wave44BuildClientResult> {
  try {
    const res = await fetchImpl(BUILD_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const json = (await res.json()) as {
      ok?: boolean;
      presetId?: string;
      glbBase64?: string;
      vertexCount?: number;
      triangleCounts?: readonly [number, number, number];
      reliefUrl?: string;
      buildMs?: number;
      error?: string;
    };
    if (!res.ok || !json.ok || !json.glbBase64) {
      return {
        ok: false,
        presetId: params.presetId,
        error: json.error ?? `HTTP ${res.status}`,
      };
    }
    return {
      ok: true,
      presetId: json.presetId ?? params.presetId,
      glbBytes: decodeBase64ToBytes(json.glbBase64),
      vertexCount: json.vertexCount,
      triangleCounts: json.triangleCounts,
      reliefUrl: json.reliefUrl,
      buildMs: json.buildMs,
    };
  } catch (err) {
    return {
      ok: false,
      presetId: params.presetId,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
