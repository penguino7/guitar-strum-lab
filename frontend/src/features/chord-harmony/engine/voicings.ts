import type { GuitarVoicing } from '@/types/song';
import { isMinorQuality, noteToSemitone, parseChord } from './musicTheory';

/**
 * Chuẩn lên dây Standard Guitar Tuning (E2 A2 D3 G3 B3 E4) theo số nốt MIDI.
 */
export const STANDARD_TUNING_MIDI: [number, number, number, number, number, number] = [
  40, 45, 50, 55, 59, 64,
];

/**
 * Thư viện thế bấm 6 dây tuyển chọn cho Acoustic Guitar:
 * ưu tiên dây buông, chuyển ngón mượt (voice leading) và âm thanh dày đẹp.
 */
const VOICING_LIBRARY: Record<string, Omit<GuitarVoicing, 'symbol'>> = {
  // --- Major ---
  C: { frets: [-1, 3, 2, 0, 1, 0], bassString: 5, fingers: [0, 3, 2, 0, 1, 0] },
  D: { frets: [-1, -1, 0, 2, 3, 2], bassString: 4, fingers: [0, 0, 0, 1, 3, 2] },
  E: { frets: [0, 2, 2, 1, 0, 0], bassString: 6, fingers: [0, 2, 3, 1, 0, 0] },
  F: { frets: [1, 3, 3, 2, 1, 1], bassString: 6, fingers: [1, 3, 4, 2, 1, 1] },
  G: { frets: [3, 2, 0, 0, 3, 3], bassString: 6, fingers: [2, 1, 0, 0, 3, 4] },
  A: { frets: [-1, 0, 2, 2, 2, 0], bassString: 5, fingers: [0, 0, 1, 2, 3, 0] },
  B: { frets: [-1, 2, 4, 4, 4, 2], bassString: 5, fingers: [0, 1, 2, 3, 4, 1], baseFret: 2 },
  Bb: { frets: [-1, 1, 3, 3, 3, 1], bassString: 5, fingers: [0, 1, 2, 3, 4, 1] },
  Eb: { frets: [-1, -1, 1, 3, 4, 3], bassString: 4, fingers: [0, 0, 1, 2, 4, 3] },
  Ab: { frets: [4, 6, 6, 5, 4, 4], bassString: 6, fingers: [1, 3, 4, 2, 1, 1], baseFret: 4 },
  Db: { frets: [-1, 4, 6, 6, 6, 4], bassString: 5, fingers: [0, 1, 2, 3, 4, 1], baseFret: 4 },

  // --- Minor ---
  Am: { frets: [-1, 0, 2, 2, 1, 0], bassString: 5, fingers: [0, 0, 2, 3, 1, 0] },
  Em: { frets: [0, 2, 2, 0, 0, 0], bassString: 6, fingers: [0, 2, 3, 0, 0, 0] },
  Dm: { frets: [-1, -1, 0, 2, 3, 1], bassString: 4, fingers: [0, 0, 0, 2, 3, 1] },
  Bm: { frets: [-1, 2, 4, 4, 3, 2], bassString: 5, fingers: [0, 1, 3, 4, 2, 1], baseFret: 2 },
  Cm: { frets: [-1, 3, 5, 5, 4, 3], bassString: 5, fingers: [0, 1, 3, 4, 2, 1], baseFret: 3 },
  'F#m': { frets: [2, 4, 4, 2, 2, 2], bassString: 6, fingers: [1, 3, 4, 1, 1, 1], baseFret: 2 },
  'C#m': { frets: [-1, 4, 6, 6, 5, 4], bassString: 5, fingers: [0, 1, 3, 4, 2, 1], baseFret: 4 },
  Gm: { frets: [3, 5, 5, 3, 3, 3], bassString: 6, fingers: [1, 3, 4, 1, 1, 1], baseFret: 3 },
  Fm: { frets: [1, 3, 3, 1, 1, 1], bassString: 6, fingers: [1, 3, 4, 1, 1, 1] },

  // --- Acoustic Color: add9 / maj7 / m7 / sus2 / sus4 ---
  Cadd9: { frets: [-1, 3, 2, 0, 3, 3], bassString: 5, fingers: [0, 2, 1, 0, 3, 4] },
  Gadd9: { frets: [3, 2, 0, 2, 0, 3], bassString: 6, fingers: [2, 1, 0, 3, 0, 4] },
  Dadd9: { frets: [-1, -1, 0, 2, 3, 0], bassString: 4, fingers: [0, 0, 0, 1, 3, 0] },
  Aadd9: { frets: [-1, 0, 2, 4, 2, 0], bassString: 5, fingers: [0, 0, 1, 4, 2, 0] },
  Eadd9: { frets: [0, 2, 4, 1, 0, 0], bassString: 6, fingers: [0, 2, 4, 1, 0, 0] },

  Cmaj7: { frets: [-1, 3, 2, 0, 0, 0], bassString: 5, fingers: [0, 3, 2, 0, 0, 0] },
  Fmaj7: { frets: [-1, -1, 3, 2, 1, 0], bassString: 4, fingers: [0, 0, 3, 2, 1, 0] },
  Gmaj7: { frets: [3, 2, 0, 0, 0, 2], bassString: 6, fingers: [3, 2, 0, 0, 0, 1] },
  Dmaj7: { frets: [-1, -1, 0, 2, 2, 2], bassString: 4, fingers: [0, 0, 0, 1, 1, 1] },
  Amaj7: { frets: [-1, 0, 2, 1, 2, 0], bassString: 5, fingers: [0, 0, 2, 1, 3, 0] },
  Emaj7: { frets: [0, 2, 1, 1, 0, 0], bassString: 6, fingers: [0, 3, 1, 2, 0, 0] },

  Am7: { frets: [-1, 0, 2, 0, 1, 0], bassString: 5, fingers: [0, 0, 2, 0, 1, 0] },
  Em7: { frets: [0, 2, 2, 0, 3, 3], bassString: 6, fingers: [0, 1, 2, 0, 3, 4] },
  Dm7: { frets: [-1, -1, 0, 2, 1, 1], bassString: 4, fingers: [0, 0, 0, 2, 1, 1] },
  Bm7: { frets: [-1, 2, 0, 2, 3, 2], bassString: 5, fingers: [0, 1, 0, 2, 4, 3] },
  Cm7: { frets: [-1, 3, 5, 3, 4, 3], bassString: 5, fingers: [0, 1, 3, 1, 2, 1], baseFret: 3 },
  'F#m7': { frets: [2, 4, 2, 2, 2, 2], bassString: 6, fingers: [1, 3, 1, 1, 1, 1], baseFret: 2 },
  'C#m7': { frets: [-1, 4, 6, 4, 5, 4], bassString: 5, fingers: [0, 1, 3, 1, 2, 1], baseFret: 4 },
  Gm7: { frets: [3, 5, 3, 3, 3, 3], bassString: 6, fingers: [1, 3, 1, 1, 1, 1], baseFret: 3 },

  Asus2: { frets: [-1, 0, 2, 2, 0, 0], bassString: 5, fingers: [0, 0, 2, 3, 0, 0] },
  Dsus2: { frets: [-1, -1, 0, 2, 3, 0], bassString: 4, fingers: [0, 0, 0, 1, 3, 0] },
  Dsus4: { frets: [-1, -1, 0, 2, 3, 3], bassString: 4, fingers: [0, 0, 0, 1, 2, 3] },
  Gsus4: { frets: [3, 3, 0, 0, 1, 3], bassString: 6, fingers: [2, 3, 0, 0, 1, 4] },
  Asus4: { frets: [-1, 0, 2, 2, 3, 0], bassString: 5, fingers: [0, 0, 1, 2, 3, 0] },
  Esus4: { frets: [0, 2, 2, 2, 0, 0], bassString: 6, fingers: [0, 2, 3, 4, 0, 0] },

  // --- Dominant 7th ---
  G7: { frets: [3, 2, 0, 0, 0, 1], bassString: 6, fingers: [3, 2, 0, 0, 0, 1] },
  D7: { frets: [-1, -1, 0, 2, 1, 2], bassString: 4, fingers: [0, 0, 0, 2, 1, 3] },
  E7: { frets: [0, 2, 0, 1, 0, 0], bassString: 6, fingers: [0, 2, 0, 1, 0, 0] },
  A7: { frets: [-1, 0, 2, 0, 2, 0], bassString: 5, fingers: [0, 0, 2, 0, 3, 0] },
  C7: { frets: [-1, 3, 2, 3, 1, 0], bassString: 5, fingers: [0, 3, 2, 4, 1, 0] },
  B7: { frets: [-1, 2, 1, 2, 0, 2], bassString: 5, fingers: [0, 2, 1, 3, 0, 4] },

  // --- Slash Chords / Walking Bass ---
  'D/F#': { frets: [2, 0, 0, 2, 3, 2], bassString: 6, fingers: [1, 0, 0, 2, 4, 3] },
  'G/B': { frets: [-1, 2, 0, 0, 3, 3], bassString: 5, fingers: [0, 1, 0, 0, 3, 4] },
  'Am/G': { frets: [3, 0, 2, 2, 1, 0], bassString: 6, fingers: [3, 0, 2, 4, 1, 0] },
  'C/G': { frets: [3, 3, 2, 0, 1, 0], bassString: 6, fingers: [3, 4, 2, 0, 1, 0] },
  'C/E': { frets: [0, 3, 2, 0, 1, 0], bassString: 6, fingers: [0, 3, 2, 0, 1, 0] },
  'Em/D': { frets: [-1, -1, 0, 0, 0, 0], bassString: 4, fingers: [0, 0, 0, 0, 0, 0] },
  'A/C#': { frets: [-1, 4, 2, 2, 2, 0], bassString: 5, fingers: [0, 4, 1, 1, 1, 0] },
  'E/G#': { frets: [4, 2, 2, 1, 0, 0], bassString: 6, fingers: [4, 2, 3, 1, 0, 0] },
  'G/F': { frets: [1, 2, 0, 0, 3, 3], bassString: 6, fingers: [1, 2, 0, 0, 3, 4] },
  'F/A': { frets: [-1, 0, 3, 2, 1, 1], bassString: 5, fingers: [0, 0, 3, 2, 1, 1] },
  'Bm/A': { frets: [-1, 0, 4, 4, 3, 2], bassString: 5, fingers: [0, 0, 3, 4, 2, 1] },

  // --- Chill / Jazz (9th & 13th) ---
  Cmaj9: { frets: [-1, 3, 2, 4, 3, 0], bassString: 5, fingers: [0, 2, 1, 4, 3, 0] },
  Gmaj9: { frets: [3, 0, 0, 2, 0, 2], bassString: 6, fingers: [2, 0, 0, 1, 0, 3] },
  Fmaj9: { frets: [-1, -1, 3, 0, 1, 0], bassString: 4, fingers: [0, 0, 3, 0, 1, 0] },
  Dmaj9: { frets: [-1, -1, 0, 2, 2, 0], bassString: 4, fingers: [0, 0, 0, 1, 2, 0] },
  Am9: { frets: [-1, 0, 2, 4, 1, 0], bassString: 5, fingers: [0, 0, 2, 4, 1, 0] },
  Em9: { frets: [0, 2, 2, 0, 3, 2], bassString: 6, fingers: [0, 1, 2, 0, 4, 3] },
  Dm9: { frets: [-1, -1, 0, 2, 1, 0], bassString: 4, fingers: [0, 0, 0, 2, 1, 0] },
  Bm9: { frets: [-1, 2, 0, 2, 2, 2], bassString: 5, fingers: [0, 1, 0, 2, 3, 4] },
  G13: { frets: [3, -1, 3, 4, 5, -1], bassString: 6, fingers: [1, 0, 2, 3, 4, 0], baseFret: 3 },
  D9: { frets: [-1, 5, 4, 5, 5, 5], bassString: 5, fingers: [0, 2, 1, 3, 3, 3], baseFret: 4 },
};

/**
 * Fallback sinh thế bấm Barre chuẩn E-shape hoặc A-shape cho bất kỳ hợp âm nào chưa có trong thư viện.
 */
function buildBarreFallback(symbol: string): GuitarVoicing {
  const parsed = parseChord(symbol);
  const rootSemi = noteToSemitone(parsed.root);
  const minor = isMinorQuality(parsed.quality);
  const isSeventh = parsed.quality.includes('7') || parsed.quality.includes('9');
  const isMaj7 = parsed.quality.includes('maj');

  // Chọn E-shape (dây 6, gốc E=4) nếu ngăn 1..5, ngược lại dùng A-shape (dây 5, gốc A=9)
  const eFret = ((rootSemi - 4) % 12 + 12) % 12;
  const aFret = ((rootSemi - 9) % 12 + 12) % 12;

  if (eFret >= 1 && eFret <= 7) {
    const f = eFret;
    let frets: [number, number, number, number, number, number];
    if (minor) {
      frets = isSeventh ? [f, f + 2, f, f, f, f] : [f, f + 2, f + 2, f, f, f];
    } else if (isMaj7) {
      frets = [f, -1, f + 1, f + 1, f, -1];
    } else if (isSeventh) {
      frets = [f, f + 2, f, f + 1, f, f];
    } else {
      frets = [f, f + 2, f + 2, f + 1, f, f];
    }
    return { symbol, frets, bassString: 6, baseFret: f };
  }

  const f = aFret === 0 ? 12 : aFret;
  let frets: [number, number, number, number, number, number];
  if (minor) {
    frets = isSeventh ? [-1, f, f + 2, f, f + 1, f] : [-1, f, f + 2, f + 2, f + 1, f];
  } else if (isMaj7) {
    frets = [-1, f, f + 2, f + 1, f + 2, f];
  } else if (isSeventh) {
    frets = [-1, f, f + 2, f, f + 2, f];
  } else {
    frets = [-1, f, f + 2, f + 2, f + 2, f];
  }
  return { symbol, frets, bassString: 5, baseFret: f };
}

/**
 * Tra cứu thế bấm 6 dây guitar (ưu tiên thế tay Acoustic mở, có fallback barre an toàn).
 */
export function getGuitarVoicing(symbol: string): GuitarVoicing {
  const exact = VOICING_LIBRARY[symbol];
  if (exact) {
    return { symbol, ...exact };
  }

  // Thử bỏ phần chất phụ không có trong thư viện về bản gần nhất
  const parsed = parseChord(symbol);
  const simpleFallbackKey = `${parsed.root}${isMinorQuality(parsed.quality) ? 'm' : ''}`;
  if (parsed.bass === undefined && VOICING_LIBRARY[simpleFallbackKey]) {
    return { symbol, ...VOICING_LIBRARY[simpleFallbackKey] };
  }

  return buildBarreFallback(symbol);
}

/**
 * Quy đổi thế bấm 6 dây + ngăn capo ra mảng nốt MIDI (null nếu dây bị tắt).
 */
export function voicingToMidiNotes(
  voicing: GuitarVoicing,
  capo = 0,
): Array<number | null> {
  return voicing.frets.map((fret, idx) =>
    fret < 0 ? null : STANDARD_TUNING_MIDI[idx] + fret + capo,
  );
}
