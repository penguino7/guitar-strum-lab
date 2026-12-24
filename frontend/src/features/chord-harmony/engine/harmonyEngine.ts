import type { Bar, ColorLevel } from '@/types/song';
import {
  getPlayKey,
  getScaleDegree,
  isMinorQuality,
  noteToSemitone,
  parseChord,
  semitoneToNote,
  shouldPreferFlats,
  transposeChord,
} from './musicTheory';

export interface ColoredChordEvent {
  beat: number;
  /** Hợp âm cơ bản sau khi đã dịch theo Capo */
  baseChord: string;
  /** Hợp âm màu sau khi áp dụng ColorLevel */
  displayChord: string;
  /** Giải thích ngắn gọn lý do biến tấu màu (nếu có thay đổi) */
  colorNote?: string;
}

export interface ColoredBar extends Omit<Bar, 'chords'> {
  chords: ColoredChordEvent[];
}

export interface ChordSummaryItem {
  symbol: string;
  baseSymbol: string;
  numeral: string;
  isDiatonic: boolean;
  count: number;
  percentage: number;
}

export const COLOR_LEVEL_OPTIONS: Array<{
  id: ColorLevel;
  label: string;
  shortDesc: string;
  example: string;
}> = [
  {
    id: 'basic',
    label: 'Cơ bản',
    shortDesc: 'Hợp âm gốc sạch sẽ, phù hợp tập chắc tay trái',
    example: 'G · D · Em · C',
  },
  {
    id: 'acoustic',
    label: 'Acoustic màu',
    shortDesc: 'Thêm add9, maj7, m7, sus4 — vang, sáng và dễ bấm mở',
    example: 'Gadd9 · Dsus4 · Em7 · Cadd9',
  },
  {
    id: 'slash-bass',
    label: 'Bass dẫn',
    shortDesc: 'Đảo bass (Slash chords) tạo đường bass chạy mượt giữa các ô',
    example: 'G · D/F# · Em7 · Cadd9',
  },
  {
    id: 'chill-jazz',
    label: 'Chill / Jazz',
    shortDesc: 'Hợp âm màu 9th/13th & Secondary Dominant tạo lực hút sâu',
    example: 'Gmaj9 · B7 · Em9 · Cmaj9',
  },
];

/**
 * Biến tấu 1 hợp âm cơ bản sang hợp âm màu dựa trên bậc hòa âm và hợp âm kế tiếp.
 */
function enrichChord(
  baseChord: string,
  nextChord: string | null,
  prevChord: string | null,
  playKey: string,
  level: ColorLevel,
): { displayChord: string; colorNote?: string } {
  if (level === 'basic') {
    return { displayChord: baseChord };
  }

  const parsed = parseChord(baseChord);
  const minor = isMinorQuality(parsed.quality);
  const degreeInfo = getScaleDegree(baseChord, playKey);
  const rootSemi = noteToSemitone(parsed.root);
  const preferFlats = shouldPreferFlats(playKey);

  const nextParsed = nextChord ? parseChord(nextChord) : null;
  const nextDegree = nextChord ? getScaleDegree(nextChord, playKey) : null;
  const prevDegree = prevChord ? getScaleDegree(prevChord, playKey) : null;

  // --- Mức 2: Bass dẫn (ưu tiên kiểm tra đường bass mượt trước) ---
  if (level === 'slash-bass' && nextParsed) {
    const prevSemi = prevChord ? noteToSemitone(parseChord(prevChord).root) : null;

    // 1. V -> vi hoặc I -> V -> vi (ví dụ G -> D -> Em => D/F#, C -> G -> Am => G/B)
    if (!minor && degreeInfo.degree === 5 && nextDegree?.degree === 6) {
      const majorThird = semitoneToNote(rootSemi + 4, preferFlats);
      return {
        displayChord: `${parsed.root}/${majorThird}`,
        colorNote: `Đảo bass bậc 3 (${majorThird}) dẫn mượt sang ${nextChord}`,
      };
    }

    // 2. I nằm giữa IV và ii (ví dụ C -> G/B -> Am hoặc F -> C/E -> Dm)
    if (!minor && degreeInfo.degree === 1 && prevDegree?.degree === 4 && nextDegree?.degree === 2) {
      const majorThird = semitoneToNote(rootSemi + 4, preferFlats);
      return {
        displayChord: `${parsed.root}/${majorThird}`,
        colorNote: `Bass dẫn ${majorThird} nối xuống ${nextChord}`,
      };
    }

    // 3. vi -> IV (ví dụ Am -> F: nếu vừa từ Am giữ xuống bass G, hoặc Em -> C dùng Em7)
    if (
      minor &&
      degreeInfo.degree === 6 &&
      nextDegree?.degree === 4 &&
      prevSemi === rootSemi
    ) {
      const flatSeventh = semitoneToNote(rootSemi + 10, preferFlats);
      return {
        displayChord: `${parsed.root}m/${flatSeventh}`,
        colorNote: `Bass đi xuống ${flatSeventh} dẫn về ${nextChord}`,
      };
    }
  }

  // --- Mức 3: Chill / Jazz ---
  if (level === 'chill-jazz') {
    // Secondary dominant: iii -> vi (ví dụ Bm -> Em thành B7 -> Em9)
    if (degreeInfo.degree === 3 && nextDegree?.degree === 6) {
      return {
        displayChord: `${parsed.root}7`,
        colorNote: `Secondary Dominant hút mạnh về ${nextChord}`,
      };
    }
    if (!minor && degreeInfo.degree === 1) {
      return { displayChord: `${parsed.root}maj9`, colorNote: 'Màu maj9 êm dịu trên chủ âm' };
    }
    if (!minor && degreeInfo.degree === 4) {
      return { displayChord: `${parsed.root}maj9`, colorNote: 'Màu maj9 bay bổng bậc IV' };
    }
    if (minor && (degreeInfo.degree === 6 || degreeInfo.degree === 2)) {
      return { displayChord: `${parsed.root}m9`, colorNote: 'Màu thứ 9 sâu lắng kiểu Lo-fi/R&B' };
    }
    if (!minor && degreeInfo.degree === 5) {
      return { displayChord: `${parsed.root}9`, colorNote: 'Át âm 9 tạo sức hút về chủ âm' };
    }
    if (minor) {
      return { displayChord: `${parsed.root}m7`, colorNote: 'Hợp âm thứ 7 mượt mà' };
    }
    if (parsed.quality === '') {
      return { displayChord: `${parsed.root}7`, colorNote: 'Thêm nốt bậc 7 tạo màu sắc' };
    }
    return { displayChord: baseChord };
  }

  // --- Mức 1 (Acoustic màu) & phần còn lại của Mức 2 (Bass dẫn) ---
  if (!minor && degreeInfo.degree === 1) {
    // G -> G (hoặc Cadd9 trên C), ưu tiên add9 cực vang trên guitar
    if (parsed.root === 'C' || parsed.root === 'G' || parsed.root === 'D') {
      return { displayChord: `${parsed.root}add9`, colorNote: 'Thêm bậc 9 mở tiếng acoustic' };
    }
    return { displayChord: `${parsed.root}maj7`, colorNote: 'Màu maj7 nhẹ nhàng' };
  }

  if (!minor && degreeInfo.degree === 4) {
    if (parsed.root === 'F') {
      return { displayChord: 'Fmaj7', colorNote: 'Màu maj7 bay bổng & bỏ thế bấm chặn F' };
    }
    if (parsed.root === 'C') {
      return { displayChord: 'Cadd9', colorNote: 'Cadd9 giữ nguyên 2 ngón dưới cực mượt' };
    }
    return { displayChord: `${parsed.root}maj7`, colorNote: 'Màu maj7 dịu mắt bậc IV' };
  }

  if (minor && (degreeInfo.degree === 6 || degreeInfo.degree === 2 || degreeInfo.degree === 3)) {
    return { displayChord: `${parsed.root}m7`, colorNote: 'Hợp âm thứ 7 giàu màu sắc hơn' };
  }

  if (!minor && degreeInfo.degree === 5) {
    if (nextDegree?.degree === 1) {
      return { displayChord: `${parsed.root}7`, colorNote: 'Át âm 7 hút về chủ âm' };
    }
    if (parsed.root === 'D' || parsed.root === 'G' || parsed.root === 'A') {
      return { displayChord: `${parsed.root}sus4`, colorNote: 'Màu sus4 treo nhẹ tạo cao trào' };
    }
  }

  // Hợp âm vay mượn ngoài tông (ví dụ B trưởng trong giọng G, hoặc Cm thứ bậc iv)
  if (!degreeInfo.isDiatonic && !minor && nextDegree?.degree === 6) {
    return { displayChord: `${parsed.root}7`, colorNote: `Hợp âm dẫn ${parsed.root}7 sang ${nextChord}` };
  }

  return { displayChord: baseChord };
}

/**
 * Chuyển toàn bộ danh sách ô nhịp từ Tông gốc -> Thế bấm theo Capo -> Áp dụng Hợp âm màu.
 */
export function buildColoredBars(
  bars: Bar[],
  concertKey: string,
  capo: number,
  colorLevel: ColorLevel,
): { playKey: string; coloredBars: ColoredBar[] } {
  const playKey = getPlayKey(concertKey, capo);
  const preferFlats = shouldPreferFlats(playKey);

  // Bước 1: dịch toàn bộ hợp âm theo capo (-capo bán cung)
  const transposedBars = bars.map((bar) => ({
    ...bar,
    chords: bar.chords.map((evt) => ({
      beat: evt.beat,
      baseChord: transposeChord(evt.chord, -capo, preferFlats),
    })),
  }));

  // Làm phẳng chuỗi hợp âm để biết ngữ cảnh hợp âm trước & hợp âm sau
  const flatEvents: Array<{ barIdx: number; evtIdx: number; baseChord: string }> = [];
  transposedBars.forEach((bar, barIdx) => {
    bar.chords.forEach((evt, evtIdx) => {
      flatEvents.push({ barIdx, evtIdx, baseChord: evt.baseChord });
    });
  });

  // Bước 2: biến tấu màu theo ngữ cảnh
  const coloredMap = new Map<string, { displayChord: string; colorNote?: string }>();
  flatEvents.forEach((item, idx) => {
    const prevChord = idx > 0 ? flatEvents[idx - 1].baseChord : null;
    const nextChord = idx < flatEvents.length - 1 ? flatEvents[idx + 1].baseChord : null;
    const enriched = enrichChord(item.baseChord, nextChord, prevChord, playKey, colorLevel);
    coloredMap.set(`${item.barIdx}:${item.evtIdx}`, enriched);
  });

  const coloredBars: ColoredBar[] = transposedBars.map((bar, barIdx) => ({
    ...bar,
    chords: bar.chords.map((evt, evtIdx) => {
      const enriched = coloredMap.get(`${barIdx}:${evtIdx}`) ?? { displayChord: evt.baseChord };
      return {
        beat: evt.beat,
        baseChord: evt.baseChord,
        displayChord: enriched.displayChord,
        colorNote: enriched.colorNote,
      };
    }),
  }));

  return { playKey, coloredBars };
}

/**
 * Tổng hợp danh sách chip "HỢP ÂM TRONG BÀI" kèm bậc hòa âm và % xuất hiện.
 */
export function summarizeChords(
  coloredBars: ColoredBar[],
  playKey: string,
): ChordSummaryItem[] {
  const counts = new Map<string, { baseSymbol: string; count: number }>();
  let total = 0;

  for (const bar of coloredBars) {
    for (const evt of bar.chords) {
      total++;
      const existing = counts.get(evt.displayChord);
      if (existing) {
        existing.count++;
      } else {
        counts.set(evt.displayChord, { baseSymbol: evt.baseChord, count: 1 });
      }
    }
  }

  return Array.from(counts.entries())
    .map(([symbol, info]) => {
      const degree = getScaleDegree(info.baseSymbol, playKey);
      return {
        symbol,
        baseSymbol: info.baseSymbol,
        numeral: degree.numeral,
        isDiatonic: degree.isDiatonic,
        count: info.count,
        percentage: total > 0 ? Math.round((info.count / total) * 100) : 0,
      };
    })
    .sort((a, b) => b.count - a.count);
}
