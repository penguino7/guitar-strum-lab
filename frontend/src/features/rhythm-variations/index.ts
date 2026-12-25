export { RhythmPatternPanel } from './components/RhythmPatternPanel';
export { CompactPatternStrip, type GrooveDisplayMode } from './components/CompactPatternStrip';
export {
  DiscoveredPatternsPanel,
  discoveredPatternToRhythmPattern,
} from './components/DiscoveredPatternsPanel';
export { RHYTHM_PATTERNS, RHYTHM_STYLE_META, ACTION_META } from './engine/patterns';
export {
  getCompatibleStyles,
  getPatternsForStyle,
  getPatternById,
  resolvePatternForBar,
  resolvePatternForSongBar,
  sectionGrooveToPattern,
  SECTION_DISPLAY_LABELS,
  type VariationMode,
} from './engine/variationEngine';
export {
  applyGrooveModifiers,
  cycleStepAction,
  generateRandomVariation,
  DEFAULT_GROOVE_MODIFIERS,
  STEP_EDIT_PALETTE,
  type GrooveModifiers,
} from './engine/variationGenerator';
