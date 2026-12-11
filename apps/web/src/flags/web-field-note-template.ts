// ?flags=field-notes (idea W9 "Field notes from a photo", design 49, task
// web-field-note-template #4916): while photo mode is open, a short note written from the
// survey facts sits under its controls; saving a photo saves the note with it. Off by default.
// Nothing is loaded until the flag is on.
import { obs } from '@arcward/obs';
import type { FeatureFlag } from '../skeleton/flags.ts';

export const FIELD_NOTES_FLAG = 'field-notes';

const flag: FeatureFlag = {
  name: FIELD_NOTES_FLAG,
  task: 'web-field-note-template',
  turnsOn:
    'Photo mode (Shift+P) gains a field note: two or three true sentences about what the photo shows, saved with the photo, copyable, and on a postcard if you want it',
  apply(app) {
    let stopped = false;
    let detach: (() => void) | undefined;

    void import('../field-notes/template/boot.ts')
      .then(({ attachFieldNotes }) => {
        if (stopped) return;
        detach = attachFieldNotes(app).stop;
      })
      .catch((err: unknown) => {
        if (!stopped) obs.error(err, { kind: 'flags.field-notes.boot' });
      });

    return () => {
      stopped = true;
      detach?.();
      detach = undefined;
    };
  },
};

export default flag;
