// Numbers of the .arcward file format (task app-world-file-format, #4913; design 48).

/** Version of the container this build writes. Readers refuse a larger number. */
export const WORLD_FILE_FORMAT_VERSION = 1;
/** File name extension, with the dot. */
export const WORLD_FILE_EXTENSION = '.arcward';
/** Media type used for downloads and the file picker. */
export const WORLD_FILE_MIME = 'application/x-arcward-world';

/** First eight bytes of every world file: "ARCW", then CR LF, Ctrl-Z, LF (as PNG does). */
export const WORLD_FILE_MAGIC = new Uint8Array([0x41, 0x52, 0x43, 0x57, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Magic, then the format version (u16 LE), then the compression (u16 LE, 1 = gzip). */
export const WORLD_FILE_PREFIX_BYTES = 12;
export const WORLD_FILE_COMPRESSION_GZIP = 1;

/** Largest file accepted, as stored (compressed). */
export const MAX_WORLD_FILE_BYTES = 128 * 1024 * 1024;
/** Largest content accepted once unpacked. Stops a small file that unpacks to a huge one. */
export const MAX_WORLD_UNPACKED_BYTES = 256 * 1024 * 1024;
/** Largest single section (one store) once unpacked. */
export const MAX_SECTION_BYTES = 64 * 1024 * 1024;
/** Largest single frame (one record, or the header). */
export const MAX_FRAME_BYTES = 32 * 1024 * 1024;
/** Largest JSON part of a frame (header, section start, a record's name). */
export const MAX_META_BYTES = 64 * 1024;
/** Most sections in one file. */
export const MAX_SECTIONS = 256;
/** Longest text field in the header (build, date, a ring key). */
export const MAX_HEADER_TEXT_CHARS = 256;
/** Most ring keys listed in the header of a "these rings only" file. */
export const MAX_HEADER_RINGS = 64;
/** Deepest nesting accepted in a stored value. */
export const MAX_VALUE_DEPTH = 64;

export const FRAME_HEADER = 1;
export const FRAME_SECTION = 2;
export const FRAME_RECORD = 3;
export const FRAME_END = 4;
