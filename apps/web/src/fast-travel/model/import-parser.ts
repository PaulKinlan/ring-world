import { parseAddress } from '@arcward/address';
import { absS, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { clamp } from '@arcward/detmath';
import { stripBase } from '../../base-path.ts';
import { placeFromAddress } from '../../world.ts';
import { clampUInsideRing, posFromAbsS, wrapFastTravelAbsS } from './geometry.ts';
import { guardOneillWarpTarget } from './oneill-arrivals.ts';
import {
  CYLINDER_ARRIVAL_MAX_ALT_FRAC,
  type FastTravelMode,
  FLY_WATER_CLEARANCE_M,
  type HeightSampler,
  type ParseFastTravelImportResult,
  WALK_EYE_CLEARANCE_M,
} from './types.ts';

const DEG_TO_RAD = Math.PI / 180;

function parseDistanceToken(raw: string): number {
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed) return Number.NaN;
  const kmMatch = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*km$/);
  if (kmMatch?.[1]) return Number(kmMatch[1]) * 1_000;
  const mMatch = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+))\s*m?$/);
  if (mMatch?.[1]) return Number(mMatch[1]);
  return Number.NaN;
}

/**
 * Parses a pasted deep link (`?s=...&u=...&alt=...`, full URL, or canonical `/r/<ring>/<sector>/<x>,<y>`)
 * or coordinate string (`s=12000, u=-400, alt=300` or `12000, -400, 300`), applying O'Neill Option B
 * window-strip guard (`bands: 6` & `bands: 3` -> `3L+3W`) and closed-cylinder `<= 0.85 * R` altitude clamp.
 */
export function parseFastTravelImport(
  rawInput: string,
  spec: RingSpec,
  sampleHeightM: HeightSampler,
): ParseFastTravelImportResult {
  const input = typeof rawInput === 'string' ? rawInput.trim() : '';
  if (!input) {
    return { ok: false, error: 'Paste coordinates (e.g. s=12000, u=450, alt=300) or a deep link.' };
  }

  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  let sAbsM = Number.NaN;
  let uM = 0;
  let explicitAltM: number | null = null;
  let lookYawRad = 0;
  let lookPitchRad = -0.06;
  let requestedMode: FastTravelMode | null = null;
  let source: 'query' | 'address' | 'coords' = 'coords';
  let label = 'Imported Coordinates';

  // 1. Try URL / query-string form first (`https://.../?s=...&u=...` or `?s=...&u=...` or `/r/...`)
  let pathnamePart = '';
  let searchPart = '';
  if (/^https?:\/\//i.test(input)) {
    try {
      const parsedUrl = new URL(input);
      pathnamePart = parsedUrl.pathname;
      searchPart = parsedUrl.search;
    } catch {
      return { ok: false, error: 'Could not parse pasted URL. Check syntax and try again.' };
    }
  } else if (stripBase(input).startsWith('/r/') || stripBase(input).startsWith('/w/')) {
    const qIdx = input.indexOf('?');
    pathnamePart = stripBase(qIdx >= 0 ? input.slice(0, qIdx) : input);
    searchPart = qIdx >= 0 ? input.slice(qIdx) : '';
  } else if (input.startsWith('?') || (input.includes('=') && input.includes('&'))) {
    searchPart = input.startsWith('?') ? input : `?${input}`;
  }

  // 1a. Canonical Arcward `/r/<ring>/<sector>/<x>,<y>` or `/w/...` share link
  pathnamePart = stripBase(pathnamePart);
  if (pathnamePart.startsWith('/r/') || pathnamePart.startsWith('/w/')) {
    try {
      const addr = parseAddress(`${pathnamePart}${searchPart}`);
      if (
        addr &&
        !('error' in addr) &&
        (addr.sector !== undefined || addr.x !== undefined || addr.y !== undefined)
      ) {
        const placed = placeFromAddress(spec, addr);
        if (placed) {
          sAbsM = absS(placed.pos);
          uM = placed.pos.u;
          explicitAltM =
            typeof placed.altM === 'number' && Number.isFinite(placed.altM) ? placed.altM : null;
          lookYawRad = placed.look[0];
          lookPitchRad = placed.look[1];
          source = 'address';
          label = addr.sector ? `Link ${addr.sector}` : 'Imported Link';
        }
      }
    } catch {
      // Fall through to query-param parser if pathname wasn't a valid sector address.
    }
  }

  // 1b. Query-string parameters (`?s=...&u=...&alt=...`, `?ts0=...&s=...&u=...&h=...`)
  if (!Number.isFinite(sAbsM) && searchPart) {
    const params = new URLSearchParams(
      searchPart.startsWith('?') ? searchPart.slice(1) : searchPart,
    );
    const sRaw = params.get('s');
    const ts0Raw = params.get('ts0');
    const uRaw = params.get('u');
    const altRaw = params.get('alt') ?? params.get('h');
    const yawRaw = params.get('yaw');
    const pitchRaw = params.get('pitch');
    const modeRaw = params.get('mode')?.toLowerCase();

    if (sRaw !== null || ts0Raw !== null) {
      const sVal = sRaw !== null ? parseDistanceToken(sRaw) : 0;
      const ts0Val = ts0Raw !== null ? Number(ts0Raw) : 0;
      if (!Number.isFinite(sVal) || !Number.isFinite(ts0Val)) {
        return { ok: false, error: 'Invalid s or ts0 coordinate in pasted link.' };
      }
      sAbsM = ts0Raw !== null ? wrapFastTravelAbsS({ ts0: ts0Val, s: sVal }, C) : sVal;
      if (uRaw !== null) {
        const parsedU = parseDistanceToken(uRaw);
        if (!Number.isFinite(parsedU)) {
          return { ok: false, error: 'Invalid u coordinate in pasted link.' };
        }
        uM = parsedU;
      }
      if (altRaw !== null) {
        const parsedAlt = parseDistanceToken(altRaw);
        if (!Number.isFinite(parsedAlt) || parsedAlt < 0) {
          return { ok: false, error: 'Invalid alt/h altitude in pasted link.' };
        }
        explicitAltM = parsedAlt;
      }
      if (yawRaw !== null && Number.isFinite(Number(yawRaw))) {
        lookYawRad = Number(yawRaw) * DEG_TO_RAD;
      }
      if (pitchRaw !== null && Number.isFinite(Number(pitchRaw))) {
        lookPitchRad = clamp(Number(pitchRaw) * DEG_TO_RAD, -1.45, 1.45);
      }
      if (modeRaw === 'walk' || modeRaw === 'fly') {
        requestedMode = modeRaw;
      }
      source = 'query';
      label = 'Imported Link';
    }
  }

  // 2. Named coordinate text (`s=12000, u=-400, alt=300` or `s: 12km u: 450m`)
  if (!Number.isFinite(sAbsM)) {
    const namedMatches = [
      ...input.matchAll(
        /\b(ts0|s|u|alt|h|yaw|pitch)\s*[:=]\s*([+-]?(?:\d+\.?\d*|\.\d+)\s*(?:km|m)?)/gi,
      ),
    ];
    if (namedMatches.length > 0) {
      const kv = new Map<string, string>();
      for (const m of namedMatches) {
        if (m[1] && m[2]) kv.set(m[1].toLowerCase(), m[2]);
      }
      const sToken = kv.get('s');
      const ts0Token = kv.get('ts0');
      if (sToken !== undefined || ts0Token !== undefined) {
        const sVal = sToken !== undefined ? parseDistanceToken(sToken) : 0;
        const ts0Val = ts0Token !== undefined ? Number(ts0Token) : 0;
        if (Number.isFinite(sVal) && Number.isFinite(ts0Val)) {
          sAbsM = ts0Token !== undefined ? wrapFastTravelAbsS({ ts0: ts0Val, s: sVal }, C) : sVal;
          const uToken = kv.get('u');
          if (uToken !== undefined) {
            const parsedU = parseDistanceToken(uToken);
            if (!Number.isFinite(parsedU)) {
              return { ok: false, error: 'Invalid u value in pasted coordinates.' };
            }
            uM = parsedU;
          }
          const altToken = kv.get('alt') ?? kv.get('h');
          if (altToken !== undefined) {
            const parsedAlt = parseDistanceToken(altToken);
            if (!Number.isFinite(parsedAlt) || parsedAlt < 0) {
              return { ok: false, error: 'Invalid alt/h value in pasted coordinates.' };
            }
            explicitAltM = parsedAlt;
          }
          const yawToken = kv.get('yaw');
          if (yawToken !== undefined && Number.isFinite(Number(yawToken))) {
            lookYawRad = Number(yawToken) * DEG_TO_RAD;
          }
          const pitchToken = kv.get('pitch');
          if (pitchToken !== undefined && Number.isFinite(Number(pitchToken))) {
            lookPitchRad = clamp(Number(pitchToken) * DEG_TO_RAD, -1.45, 1.45);
          }
          source = 'coords';
          label = 'Imported Coords';
        }
      }
    }
  }

  // 3. Positional numeric coordinates (`12000, -400` or `12000, -400, 300`)
  if (!Number.isFinite(sAbsM)) {
    const parts = input.split(/[,\s]+/).filter(Boolean);
    if (parts.length >= 2 && parts.length <= 3) {
      const p0 = parseDistanceToken(parts[0] as string);
      const p1 = parseDistanceToken(parts[1] as string);
      const p2 = parts[2] !== undefined ? parseDistanceToken(parts[2]) : null;
      if (
        Number.isFinite(p0) &&
        Number.isFinite(p1) &&
        (p2 === null || (Number.isFinite(p2) && p2 >= 0))
      ) {
        sAbsM = p0;
        uM = p1;
        explicitAltM = p2;
        source = 'coords';
        label = 'Imported Coords';
      }
    }
  }

  if (!Number.isFinite(sAbsM)) {
    return {
      ok: false,
      error:
        'Unrecognized format. Try "?s=12000&u=450&alt=300", "s=12000, u=-400", or a /r/ share link.',
    };
  }

  const safeU = clampUInsideRing(spec, uM);
  const rawPos = posFromAbsS(sAbsM, safeU, explicitAltM ?? 0, C);
  const guarded = guardOneillWarpTarget(
    { pos: rawPos, look: [lookYawRad, lookPitchRad], mode: requestedMode ?? 'walk' },
    spec,
    sampleHeightM,
  );
  const groundH = guarded.groundH;
  const overWater = groundH <= 0.25;

  let finalMode: FastTravelMode = requestedMode ?? (overWater ? 'fly' : 'walk');
  let targetH: number;
  if (explicitAltM !== null) {
    if (source === 'address') {
      // Address `?alt=` is AGL above terrain; keep at least ground clearance.
      targetH = Math.max(groundH + WALK_EYE_CLEARANCE_M, Math.max(0, groundH) + explicitAltM);
    } else {
      targetH = Math.max(groundH + WALK_EYE_CLEARANCE_M, explicitAltM);
    }
    if (explicitAltM > 12 || targetH > groundH + 12 || overWater) {
      finalMode = 'fly';
    }
  } else {
    targetH = overWater ? FLY_WATER_CLEARANCE_M : groundH + WALK_EYE_CLEARANCE_M;
  }

  let clampedCeiling = false;
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderM = Math.max(36, Math.floor(spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC));
    if (targetH > maxCylinderM) {
      targetH = maxCylinderM;
      clampedCeiling = true;
    }
  }

  return {
    ok: true,
    result: {
      pose: {
        pos: { ...guarded.pose.pos, h: targetH },
        look: guarded.pose.look,
        mode: finalMode,
      },
      label,
      source,
      nudgedFromWindow: guarded.nudgedFromWindow,
      stripNumber: guarded.stripNumber,
      totalLandStrips: guarded.totalLandStrips,
      clampedCeiling,
      groundH,
    },
  };
}
