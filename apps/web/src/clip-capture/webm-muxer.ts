// Minimal dependency-free EBML / WebM & Matroska single-video-track container muxer for
// WebCodecs `EncodedVideoChunk` payloads (Refs #4800 Slice 3).

export interface MuxedVideoFrame {
  readonly data: Uint8Array;
  readonly timestampUs: number;
  readonly isKeyFrame: boolean;
}

export interface WebmMuxOptions {
  readonly width: number;
  readonly height: number;
  readonly codecId: 'V_VP9' | 'V_VP8' | 'V_MPEG4/ISO/AVC';
  readonly container?: 'webm' | 'matroska';
  readonly durationMs?: number;
  readonly codecPrivate?: Uint8Array;
}

const MAX_CLUSTER_SPAN_MS = 10_000; // Strictly < 32,767 so i16 relative SimpleBlock timestamps never overflow.

const textEncoder = new TextEncoder();

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (let i = 0; i < parts.length; i++) {
    total += parts[i]?.byteLength ?? 0;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part || part.byteLength === 0) continue;
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out;
}

/** Encodes a positive EBML unsigned variable-size integer (VINT) data size in 1..8 bytes. */
export function encodeEbmlVintSize(size: number): Uint8Array {
  const s = Number.isFinite(size) ? Math.max(0, Math.floor(size)) : 0;
  let width = 1;
  while (width < 8 && s >= 2 ** (7 * width) - 1) {
    width++;
  }
  const out = new Uint8Array(width);
  let v = s;
  for (let i = width - 1; i >= 0; i--) {
    out[i] = v & 0xff;
    v = Math.floor(v / 256);
  }
  out[0] = (out[0] ?? 0) | (1 << (8 - width));
  return out;
}

function ebmlIdBytes(idHex: number): Uint8Array {
  if (idHex <= 0xff) return new Uint8Array([idHex]);
  if (idHex <= 0xffff) return new Uint8Array([(idHex >> 8) & 0xff, idHex & 0xff]);
  if (idHex <= 0xffffff) {
    return new Uint8Array([(idHex >> 16) & 0xff, (idHex >> 8) & 0xff, idHex & 0xff]);
  }
  return new Uint8Array([
    (idHex >>> 24) & 0xff,
    (idHex >>> 16) & 0xff,
    (idHex >>> 8) & 0xff,
    idHex & 0xff,
  ]);
}

function ebmlElement(id: number, payload: Uint8Array): Uint8Array {
  return concatBytes([ebmlIdBytes(id), encodeEbmlVintSize(payload.byteLength), payload]);
}

function ebmlUint(id: number, value: number): Uint8Array {
  const safe = Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0;
  if (safe === 0) return ebmlElement(id, new Uint8Array([0]));
  const bytes: number[] = [];
  let v = safe;
  while (v > 0) {
    bytes.unshift(v & 0xff);
    v = Math.floor(v / 256);
  }
  return ebmlElement(id, new Uint8Array(bytes));
}

function ebmlString(id: number, text: string): Uint8Array {
  return ebmlElement(id, textEncoder.encode(text));
}

function ebmlFloat64(id: number, value: number): Uint8Array {
  const buf = new ArrayBuffer(8);
  new DataView(buf).setFloat64(0, Number.isFinite(value) ? value : 0, false);
  return ebmlElement(id, new Uint8Array(buf));
}

function simpleBlockPayload(frame: MuxedVideoFrame, relMsRaw: number): Uint8Array {
  const relMs = Math.max(-32_768, Math.min(32_767, Math.round(relMsRaw)));
  const header = new Uint8Array(4);
  header[0] = 0x81; // Track 1 as 1-byte VINT (0x80 | 1)
  header[1] = (relMs >> 8) & 0xff;
  header[2] = relMs & 0xff;
  header[3] = frame.isKeyFrame ? 0x80 : 0x00;
  return concatBytes([header, frame.data]);
}

/**
 * Muxes sequential encoded video frames into a valid single-track WebM / Matroska byte buffer.
 * Clusters roll automatically on keyframes or every 10 s so SimpleBlock `int16` offsets stay valid.
 */
export function muxWebmVideoTrack(
  frames: readonly MuxedVideoFrame[],
  opts: WebmMuxOptions,
): Uint8Array {
  const container = opts.container ?? 'webm';
  const width = Math.max(2, Math.floor(opts.width));
  const height = Math.max(2, Math.floor(opts.height));
  const sorted = [...frames].sort((a, b) => a.timestampUs - b.timestampUs);
  const firstMs =
    sorted.length > 0 && Number.isFinite(sorted[0]?.timestampUs)
      ? Math.max(0, Math.round((sorted[0]?.timestampUs ?? 0) / 1000))
      : 0;
  const lastMs =
    sorted.length > 0 && Number.isFinite(sorted[sorted.length - 1]?.timestampUs)
      ? Math.max(firstMs, Math.round((sorted[sorted.length - 1]?.timestampUs ?? 0) / 1000))
      : firstMs;
  const totalDurationMs =
    typeof opts.durationMs === 'number' && Number.isFinite(opts.durationMs)
      ? Math.max(0, opts.durationMs)
      : Math.max(0, lastMs - firstMs + 16);

  // 1. EBML Header (0x1A45DFA3)
  const ebmlHeader = ebmlElement(
    0x1a45dfa3,
    concatBytes([
      ebmlUint(0x4286, 1), // EBMLVersion
      ebmlUint(0x42f7, 1), // EBMLReadVersion
      ebmlUint(0x42f2, 4), // EBMLMaxIDLength
      ebmlUint(0x42f3, 8), // EBMLMaxSizeLength
      ebmlString(0x4282, container), // DocType ("webm" or "matroska")
      ebmlUint(0x4287, container === 'webm' ? 4 : 2), // DocTypeVersion
      ebmlUint(0x4285, 2), // DocTypeReadVersion
    ]),
  );

  // 2. Segment Info (0x1549A966)
  const segmentInfo = ebmlElement(
    0x1549a966,
    concatBytes([
      ebmlUint(0x2ad7b1, 1_000_000), // TimestampScale = 1 ms
      ebmlString(0x4d80, 'arcward-clip-capture'),
      ebmlString(0x5741, 'arcward-clip-capture'),
      ebmlFloat64(0x4489, totalDurationMs),
    ]),
  );

  // 3. Tracks (0x1654AE6B)
  const videoElem = ebmlElement(0xe0, concatBytes([ebmlUint(0xb0, width), ebmlUint(0xba, height)]));
  const trackParts: Uint8Array[] = [
    ebmlUint(0xd7, 1), // TrackNumber = 1
    ebmlUint(0x73c5, 1), // TrackUID = 1
    ebmlUint(0x83, 1), // TrackType = video (1)
    ebmlString(0x86, opts.codecId),
    videoElem,
  ];
  if (opts.codecPrivate && opts.codecPrivate.byteLength > 0) {
    trackParts.push(ebmlElement(0x63a2, opts.codecPrivate));
  }
  const tracks = ebmlElement(0x1654ae6b, ebmlElement(0xae, concatBytes(trackParts)));

  // 4. Clusters (0x1F43B675)
  const clusters: Uint8Array[] = [];
  let currentClusterBlocks: Uint8Array[] = [];
  let clusterStartMs = 0;

  const flushCluster = () => {
    if (currentClusterBlocks.length === 0) return;
    clusters.push(
      ebmlElement(
        0x1f43b675,
        concatBytes([ebmlUint(0xe7, clusterStartMs), ...currentClusterBlocks]),
      ),
    );
    currentClusterBlocks = [];
  };

  for (let i = 0; i < sorted.length; i++) {
    const frame = sorted[i];
    if (!frame) continue;
    const tsMs = Math.max(0, Math.round(frame.timestampUs / 1000) - firstMs);
    const shouldSplit =
      currentClusterBlocks.length === 0 ||
      tsMs - clusterStartMs > MAX_CLUSTER_SPAN_MS ||
      (frame.isKeyFrame && currentClusterBlocks.length >= 30);
    if (shouldSplit) {
      flushCluster();
      clusterStartMs = tsMs;
    }
    currentClusterBlocks.push(ebmlElement(0xa3, simpleBlockPayload(frame, tsMs - clusterStartMs)));
  }
  flushCluster();

  const segment = ebmlElement(0x18538067, concatBytes([segmentInfo, tracks, ...clusters]));
  return concatBytes([ebmlHeader, segment]);
}
