export { RhythmPatternPanel } from './components/RhythmPatternPanel';
export { RHYTHM_PATTERNS, RHYTHM_STYLE_META, ACTION_META } from './engine/patterns';
export {
  getCompatibleStyles,
  getPatternsForStyle,
  getPatternById,
  resolvePatternForBar,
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
