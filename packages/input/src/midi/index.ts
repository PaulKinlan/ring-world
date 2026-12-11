// MIDI keyboards as an input source (task input-midi, design 47).
export {
  type ConnectMidiOptions,
  connectMidi,
  type MidiAccessLike,
  type MidiConnection,
  type MidiInputInfo,
  type MidiInputLike,
  type MidiMessageLike,
  midiSupported,
} from './connect.ts';
export {
  createMidiParser,
  type MidiNote,
  type MidiParser,
  midiNoteHz,
  midiNoteName,
  parseMidi,
} from './parser.ts';
