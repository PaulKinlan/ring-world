// The one error type the world file code throws for a file it will not load.

export type WorldFileErrorCode =
  /** Not a world file at all (wrong first bytes). */
  | 'not-a-world-file'
  /** Written by a newer version of the game. */
  | 'newer-version'
  /** Cut short, corrupted, or not laid out as the format says. */
  | 'damaged'
  /** Over one of the size limits. */
  | 'too-large'
  /** Well formed, but a store refused what is in it. */
  | 'invalid'
  /** Storage failed while writing. What was written before the failure was put back. */
  | 'write-failed'
  /** At least one original save could not be verified after rollback. */
  | 'recovery-failed'
  /** Something in the game's own storage cannot be written to a file. */
  | 'cannot-export';

export class WorldFileError extends Error {
  readonly code: WorldFileErrorCode;
  constructor(code: WorldFileErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'WorldFileError';
    this.code = code;
  }
}
