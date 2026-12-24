import type { SectionType } from '@/types/song';
import type { ColoredBar } from '@/features/chord-harmony';

export interface ChordTransitionDrill {
  id: string;
  from: string;
  to: string;
  count: number;
  firstBarIndex: number;
}

export interface SongSectionSegment {
  id: string;
  label: string;
  section?: SectionType;
  startBar: number;
  endBar: number; // inclusive
}

const SECTION_LABELS: Record<SectionType, string> = {
  intro: 'Intro',
  verse: 'Verse',
  'pre-chorus': 'Pre-Chorus',
  chorus: 'Chorus',
  bridge: 'Bridge',
  outro: 'Outro',
};

/**
 * Trích xuất Top các cặp chuyển hợp âm xuất hiện nhiều nhất trong bài hát hiện tại
 * (dùng cho Bước 1: Luyện chuyển thế tay trái đúng những cặp cần thiết nhất của bài).
 */
export function extractChordTransitions(
  coloredBars: ColoredBar[],
  limit = 6,
): ChordTransitionDrill[] {
  const counts = new Map<string, ChordTransitionDrill>();
  let prevChord: string | null = null;

  for (const bar of coloredBars) {
    const sorted = [...bar.chords].sort((a, b) => a.beat - b.beat);
    for (const evt of sorted) {
      const curr = evt.displayChord;
      if (prevChord && prevChord !== curr) {
        const key = `${prevChord}__${curr}`;
        const existing = counts.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          counts.set(key, {
            id: key,
            from: prevChord,
            to: curr,
            count: 1,
            firstBarIndex: bar.barIndex,
          });
        }
      }
      prevChord = curr;
    }
  }

  return Array.from(counts.values())
    .sort((a, b) => b.count - a.count)
    .slice(0, limit);
}

/**
 * Gom các ô nhịp liền kề cùng nhãn đoạn nhạc (Intro / Verse / Pre-Chorus / Chorus / Outro)
 * thành các đoạn tập ngắn gọn cho Bước 3 (Luyện ghép từng đoạn).
 */
export function extractSongSections(coloredBars: ColoredBar[]): SongSectionSegment[] {
  if (coloredBars.length === 0) return [];

  const rawGroups: Array<{ section: SectionType; startBar: number; endBar: number }> = [];
  for (const bar of coloredBars) {
    const sec: SectionType = bar.section ?? 'verse';
    const last = rawGroups[rawGroups.length - 1];
    if (last && last.section === sec) {
      last.endBar = bar.barIndex;
    } else {
      rawGroups.push({ section: sec, startBar: bar.barIndex, endBar: bar.barIndex });
    }
  }

  // Đánh số thứ tự từng loại đoạn (Verse 1, Verse 2, Chorus 1...) và gộp đoạn quá dài > 16 ô
  const typeCounters: Partial<Record<SectionType, number>> = {};
  const segments: SongSectionSegment[] = [];

  for (const g of rawGroups) {
    const count = (typeCounters[g.section] ?? 0) + 1;
    typeCounters[g.section] = count;
    const baseName = SECTION_LABELS[g.section];
    const showIndex = g.section !== 'intro' && g.section !== 'outro';
    const label = showIndex ? `${baseName} ${count}` : baseName;

    segments.push({
      id: `${g.section}-${g.startBar}-${g.endBar}`,
      label,
      section: g.section,
      startBar: g.startBar,
      endBar: g.endBar,
    });
  }

  // Nếu có quá nhiều đoạn lẻ (> 12), gom gọn theo cụm 8 ô để thanh chọn không bị rối
  if (segments.length > 12) {
    const compact: SongSectionSegment[] = [];
    for (let i = 0; i < coloredBars.length; i += 8) {
      const end = Math.min(coloredBars.length - 1, i + 7);
      const midSec = coloredBars[Math.min(end, i + 2)]?.section;
      compact.push({
        id: `chunk-${i}-${end}`,
        label: midSec ? `${SECTION_LABELS[midSec]} (Ô ${i + 1}–${end + 1})` : `Ô ${i + 1}–${end + 1}`,
        section: midSec,
        startBar: i,
        endBar: end,
      });
    }
    return compact;
  }

  return segments;
}

/**
 * Chọn ra vòng 4 ô nhịp tiêu biểu nhất của bài (ưu tiên đoạn Chorus hoặc Verse có nhiều chuyển hợp âm)
 * để luyện tay phải trên vòng hợp âm thực của chính bài hát.
 */
export function extractRepresentativeLoop(coloredBars: ColoredBar[]): ColoredBar[] {
  if (coloredBars.length <= 4) return coloredBars;

  const preferred = coloredBars.filter((b) => b.section === 'chorus');
  if (preferred.length >= 4) {
    return preferred.slice(0, 4);
  }

  const verse = coloredBars.filter((b) => b.section === 'verse');
  if (verse.length >= 4) {
    return verse.slice(0, 4);
  }

  return coloredBars.slice(0, 4);
}

/**
 * Tìm hợp âm kế tiếp sắp phải chuyển sang sau hợp âm hiện tại (dùng cho thẻ "Sắp tới" ở Bước 3).
 */
export function findNextDistinctChord(
  coloredBars: ColoredBar[],
  activeBarIndex: number | undefined,
  currentSymbol: string | undefined,
): string | null {
  if (activeBarIndex === undefined || coloredBars.length === 0) return null;

  for (let i = activeBarIndex; i < Math.min(coloredBars.length, activeBarIndex + 6); i++) {
    const bar = coloredBars[i];
    for (const evt of bar.chords) {
      if (i === activeBarIndex && evt.displayChord === currentSymbol) continue;
      if (evt.displayChord !== currentSymbol) {
        return evt.displayChord;
      }
    }
  }
  return null;
}
