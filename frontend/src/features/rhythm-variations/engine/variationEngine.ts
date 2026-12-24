import type { EnergyLevel, RhythmPattern, RhythmStyle, TimeSignature } from '@/types/song';
import { RHYTHM_PATTERNS, RHYTHM_STYLE_META } from './patterns';

export type VariationMode = 'auto' | 'fixed';

/**
 * Lấy danh sách các điệu phù hợp với số chỉ nhịp của bài hát.
 */
export function getCompatibleStyles(timeSignature: TimeSignature): RhythmStyle[] {
  const allStyles = Object.keys(RHYTHM_STYLE_META) as RhythmStyle[];
  if (timeSignature === '4/4') {
    return allStyles.filter((s) => RHYTHM_STYLE_META[s].timeSignature === '4/4');
  }
  return allStyles.filter((s) => RHYTHM_STYLE_META[s].timeSignature !== '4/4');
}

/**
 * Lấy toàn bộ biến thể của 1 điệu đàn.
 */
export function getPatternsForStyle(style: RhythmStyle): RhythmPattern[] {
  const matched = RHYTHM_PATTERNS.filter((p) => p.style === style);
  return matched.length > 0 ? matched : RHYTHM_PATTERNS.filter((p) => p.style === 'ballad');
}

/**
 * Tìm pattern theo ID.
 */
export function getPatternById(id: string): RhythmPattern | undefined {
  return RHYTHM_PATTERNS.find((p) => p.id === id);
}

/**
 * Quyết định mẫu đánh thực tế cho 1 ô nhịp dựa trên chế độ:
 * - 'auto': tự chọn biến thể khớp năng lượng của ô nhịp (low -> rải nhẹ, medium -> rải dày, high -> quạt chả)
 * - 'fixed': giữ cố định 1 biến thể mà người dùng đang chọn để tập
 */
export function resolvePatternForBar(
  style: RhythmStyle,
  barEnergy: EnergyLevel,
  mode: VariationMode,
  fixedPatternId?: string,
): RhythmPattern {
  const stylePatterns = getPatternsForStyle(style);

  if (mode === 'fixed' && fixedPatternId) {
    const fixed = stylePatterns.find((p) => p.id === fixedPatternId);
    if (fixed) return fixed;
  }

  const energyMatch = stylePatterns.find((p) => p.energy === barEnergy);
  return energyMatch ?? stylePatterns[0];
}
