// Getting a world file out to disk and in from disk: the file pickers where the browser
// has them (File System Access), a plain download and a file input where it does not.
import { WORLD_FILE_EXTENSION, WORLD_FILE_MIME } from '../format/index.ts';

const PICKER_TYPES = [
  { description: 'Arcward world', accept: { [WORLD_FILE_MIME]: [WORLD_FILE_EXTENSION] } },
];

interface SaveHandle {
  readonly name?: string;
  createWritable(): Promise<WritableStream<Uint8Array>>;
}
interface OpenHandle {
  getFile(): Promise<File>;
}
interface PickerWindow {
  showSaveFilePicker?: (options: object) => Promise<SaveHandle>;
  showOpenFilePicker?: (options: object) => Promise<OpenHandle[]>;
}

export interface FileEnv {
  /** Default: `window`. */
  readonly win?: Window;
  /** Default: `document`. */
  readonly doc?: Document;
}

const isCancel = (e: unknown): boolean =>
  e !== null && typeof e === 'object' && (e as { name?: unknown }).name === 'AbortError';

/** `arcward-world-2026-12-11.arcward` */
export function worldFileName(date: Date = new Date()): string {
  const day = Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : 'save';
  return `arcward-world-${day}${WORLD_FILE_EXTENSION}`;
}

export interface SaveTarget {
  /** Name to show the player afterwards. */
  readonly name: string;
  /** Writes the stream to the file. Resolves with the number of bytes written. */
  write(stream: ReadableStream<Uint8Array>): Promise<number>;
}

function counted(stream: ReadableStream<Uint8Array>): {
  stream: ReadableStream<Uint8Array>;
  bytes(): number;
} {
  let bytes = 0;
  const counter = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      controller.enqueue(chunk);
    },
  });
  return { stream: stream.pipeThrough(counter), bytes: () => bytes };
}

/**
 * Asks where to save. Must be called straight from a click. Resolves `null` when the
 * player cancels the picker. Without a picker, the file goes to the downloads folder.
 */
export async function chooseSaveTarget(
  suggestedName: string,
  env: FileEnv = {},
): Promise<SaveTarget | null> {
  const win = (env.win ?? globalThis.window) as (Window & PickerWindow) | undefined;
  const doc = env.doc ?? globalThis.document;
  if (typeof win?.showSaveFilePicker === 'function') {
    let handle: SaveHandle;
    try {
      handle = await win.showSaveFilePicker({ suggestedName, types: PICKER_TYPES });
    } catch (e) {
      if (isCancel(e)) return null;
      throw e;
    }
    return {
      name: handle.name ?? suggestedName,
      async write(stream) {
        const c = counted(stream);
        // pipeTo closes the file on success and aborts it (leaving no partial file) on failure.
        await c.stream.pipeTo(await handle.createWritable());
        return c.bytes();
      },
    };
  }
  return {
    name: suggestedName,
    async write(stream) {
      const blob = await new Response(stream).blob();
      const url = URL.createObjectURL(new Blob([blob], { type: WORLD_FILE_MIME }));
      const link = doc.createElement('a');
      link.href = url;
      link.download = suggestedName;
      link.hidden = true;
      doc.body.append(link);
      link.click();
      link.remove();
      // Give the download time to start before the address stops working.
      setTimeout(() => URL.revokeObjectURL(url), 60_000);
      return blob.size;
    },
  };
}

/**
 * Asks for a world file. Must be called straight from a click. Resolves `null` when the
 * player cancels.
 */
export async function chooseWorldFile(env: FileEnv = {}): Promise<File | null> {
  const win = (env.win ?? globalThis.window) as (Window & PickerWindow) | undefined;
  const doc = env.doc ?? globalThis.document;
  if (typeof win?.showOpenFilePicker === 'function') {
    try {
      const [handle] = await win.showOpenFilePicker({ types: PICKER_TYPES, multiple: false });
      return handle ? await handle.getFile() : null;
    } catch (e) {
      if (isCancel(e)) return null;
      throw e;
    }
  }
  return new Promise<File | null>((resolve) => {
    const input = doc.createElement('input');
    input.type = 'file';
    input.accept = `${WORLD_FILE_EXTENSION},${WORLD_FILE_MIME}`;
    input.hidden = true;
    input.dataset.worldFileInput = '1';
    const done = (file: File | null): void => {
      input.remove();
      resolve(file);
    };
    input.addEventListener('change', () => done(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => done(null), { once: true });
    doc.body.append(input);
    input.click();
  });
}

/** "1.2 MB", "340 KB", "512 bytes". */
export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '';
  if (bytes < 1024) return `${Math.round(bytes)} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
