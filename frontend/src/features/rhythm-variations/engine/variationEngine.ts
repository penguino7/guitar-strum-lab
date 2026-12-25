import type {
  EnergyLevel,
  PickingDiscovery,
  RhythmPattern,
  RhythmStyle,
  SectionGroove,
  SectionType,
  StrumAction,
  TimeSignature,
} from '@/types/song';
import { RHYTHM_PATTERNS, RHYTHM_STYLE_META } from './patterns';

export type VariationMode = 'auto' | 'fixed';

export const SECTION_DISPLAY_LABELS: Record<SectionType, string> = {
  intro: 'Intro',
  verse: 'Verse',
  'pre-chorus': 'Pre-Chorus',
  chorus: 'Chorus',
  bridge: 'Bridge',
  outro: 'Outro',
};

const VALID_ACTIONS = new Set<string>(['D', 'd', 'U', 'X', 'B', '4', '3', '2', '1', 'P', '-']);

function sanitizeSteps(steps: string[], expectedLen: number): StrumAction[] {
  const out: StrumAction[] = [];
  for (let i = 0; i < expectedLen; i++) {
    const raw = steps[i] ?? '-';
    out.push((VALID_ACTIONS.has(raw) ? raw : '-') as StrumAction);
  }
  return out;
}

/**
 * Chuyển đổi 1 SectionGroove bóc từ sóng guitar.mp3 sang chuẩn RhythmPattern để hiển thị & phát mẫu.
 */
export function sectionGrooveToPattern(
  groove: SectionGroove,
  style: RhythmStyle,
  timeSignature: TimeSignature,
): RhythmPattern {
  // Giữ nguyên độ dài gốc của groove (12 bước cho nhịp chùm ba 12/8 hoặc 6/8; 16 bước cho 4/4 thẳng)
  const expectedLen =
    groove.steps.length === 12 || groove.steps.length === 16
      ? groove.steps.length
      : timeSignature === '4/4'
        ? 16
        : 12;
  const energy: EnergyLevel =
    groove.section === 'chorus'
      ? 'high'
      : groove.section === 'pre-chorus' || groove.section === 'bridge'
        ? 'medium'
        : 'low';

  return {
    id: `song-groove-${groove.section}`,
    name: `${groove.label} · ${SECTION_DISPLAY_LABELS[groove.section]}`,
    style,
    timeSignature,
    energy,
    description: `Bóc từ ${groove.barCount} ô ${SECTION_DISPLAY_LABELS[groove.section]} của guitar.mp3 (độ rõ ${Math.round(groove.confidence * 100)}%).`,
    steps: sanitizeSteps(groove.steps, expectedLen),
  };
}

/**
 * Tìm mẫu tay phải cho 1 ô nhịp, ưu tiên Mẫu A/B/C từ Smart Rhythm Matcher theo đúng ô nhịp,
 * kế tiếp là SectionGroove theo đoạn, và cuối cùng là điệu mặc định.
 */
export function resolvePatternForSongBar(params: {
  style: RhythmStyle;
  barEnergy: EnergyLevel;
  barIndex?: number;
  barSection?: SectionType;
  pickingDiscovery?: PickingDiscovery | null;
  sectionGrooves?: SectionGroove[];
  timeSignature: TimeSignature;
  preferSongGroove?: boolean;
}): RhythmPattern {
  const {
    style,
    barEnergy,
    barIndex,
    barSection,
    pickingDiscovery,
    sectionGrooves,
    timeSignature,
    preferSongGroove = true,
  } = params;

  if (
    preferSongGroove &&
    pickingDiscovery &&
    pickingDiscovery.patterns.length > 0 &&
    barIndex !== undefined
  ) {
    const pid = pickingDiscovery.barPatternMap[String(barIndex)];
    const matched =
      (pid ? pickingDiscovery.patterns.find((p) => p.id === pid) : undefined) ??
      pickingDiscovery.patterns[0];
    if (matched) {
      const expectedLen =
        matched.fullSteps.length === 12 || matched.fullSteps.length === 16
          ? matched.fullSteps.length
          : timeSignature === '4/4'
            ? 16
            : 12;
      return {
        id: `matched-${matched.id}`,
        name: `Mẫu ${matched.id} · ${matched.name}`,
        style,
        timeSignature,
        energy: barEnergy,
        description: `Mẫu đệm gợi ý cho đoạn ${matched.commonSections.join(', ') || 'này'} (${matched.coveragePct}% bài).`,
        steps: sanitizeSteps(matched.fullSteps, expectedLen),
        stepStrings: matched.stepStrings,
      };
    }
  }

  if (preferSongGroove && sectionGrooves && sectionGrooves.length > 0) {
    const exact = barSection
      ? sectionGrooves.find((g) => g.section === barSection)
      : undefined;
    const fallback =
      exact ??
      sectionGrooves.find((g) => g.section === 'verse' || g.section === 'chorus') ??
      sectionGrooves[0];
    if (fallback) {
      return sectionGrooveToPattern(fallback, style, timeSignature);
    }
  }

  return resolvePatternForBar(style, barEnergy, 'auto');
}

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
