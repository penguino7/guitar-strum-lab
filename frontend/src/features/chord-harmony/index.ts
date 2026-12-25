export { ChordDiagram } from './components/ChordDiagram';
export { ColorLevelPicker } from './components/ColorLevelPicker';
export { ChordSummaryPanel } from './components/ChordSummaryPanel';
export { ChordTimeline, type LoopRange } from './components/ChordTimeline';
export { GuitarTabView } from './components/GuitarTabView';
export { RightHandHighway } from './components/RightHandHighway';

export {
  buildColoredBars,
  summarizeChords,
  COLOR_LEVEL_OPTIONS,
  type ColoredBar,
  type ColoredChordEvent,
  type ChordSummaryItem,
} from './engine/harmonyEngine';
export { getGuitarVoicing, voicingToMidiNotes, STANDARD_TUNING_MIDI } from './engine/voicings';
export { getPlayKey, getScaleDegree, transposeChord } from './engine/musicTheory';
