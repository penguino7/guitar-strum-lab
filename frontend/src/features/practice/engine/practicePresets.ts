import type { Bar, ChordEvent, ColorLevel, RhythmStyle, TimeSignature } from '@/types/song';

export interface PracticePreset {
  id: string;
  name: string;
  description: string;
  progressionText: string;
  key: string;
  style: RhythmStyle;
  timeSignature: TimeSignature;
  beatsPerBar: number;
  bpm: number;
  recommendedColor: ColorLevel;
}

export const PRACTICE_PRESETS: PracticePreset[] = [
  {
    id: 'pop-ballad-g',
    name: 'Pop Ballad 4 hợp âm (G)',
    description: 'Vòng kinh điển cực dễ tập quạt chả, rải dây và bass dẫn D/F#',
    progressionText: 'G, D, Em, C',
    key: 'G',
    style: 'ballad',
    timeSignature: '4/4',
    beatsPerBar: 4,
    bpm: 68,
    recommendedColor: 'slash-bass',
  },
  {
    id: 'canon-c',
    name: 'Vòng Canon (C)',
    description: '8 ô nhịp mượt mà — thử với mức Bass dẫn để nghe C → G/B → Am7',
    progressionText: 'C, G, Am, Em, F, C, Dm, G',
    key: 'C',
    style: 'ballad',
    timeSignature: '4/4',
    beatsPerBar: 4,
    bpm: 70,
    recommendedColor: 'slash-bass',
  },
  {
    id: 'sad-am',
    name: 'Trữ tình buồn (Am)',
    description: 'Hợp tập rải móc chập & biến thể Blue / Ballad chậm',
    progressionText: 'Am, F, C, G',
    key: 'Am',
    style: 'ballad',
    timeSignature: '4/4',
    beatsPerBar: 4,
    bpm: 66,
    recommendedColor: 'acoustic',
  },
  {
    id: 'vpop-split',
    name: 'Nhạc Việt chia ô (G)',
    description: 'Tập chuyển 2 hợp âm trong 1 ô (Bm E · Am D) ở phách 1 & phách 3',
    progressionText: 'G, C, Bm E, Am D',
    key: 'G',
    style: 'ballad',
    timeSignature: '4/4',
    beatsPerBar: 4,
    bpm: 64,
    recommendedColor: 'acoustic',
  },
  {
    id: 'slow-rock-68',
    name: 'Slow Rock 6/8 cổ điển',
    description: 'Luyện tay phải rải 6 dây & quạt chát nhịp 6/8',
    progressionText: 'C, G, Am, F',
    key: 'C',
    style: 'slow-rock',
    timeSignature: '6/8',
    beatsPerBar: 6,
    bpm: 72,
    recommendedColor: 'acoustic',
  },
  {
    id: 'bossa-chill',
    name: 'Bossa Nova Chill (C)',
    description: 'Tập đảo phách Bossa kết hợp hợp âm màu Chill / Jazz (maj9, m9)',
    progressionText: 'C, Am, Dm, G',
    key: 'C',
    style: 'bossa-nova',
    timeSignature: '4/4',
    beatsPerBar: 4,
    bpm: 84,
    recommendedColor: 'chill-jazz',
  },
  {
    id: 'funk-groove-em',
    name: 'Funky Groove (Em – A – C – D)',
    description: 'Quạt liên tục 16 bước "chika-chika" cực cuốn — thử đổi các biến thể Funky!',
    progressionText: 'Em, A, C, D',
    key: 'G',
    style: 'funk',
    timeSignature: '4/4',
    beatsPerBar: 4,
    bpm: 94,
    recommendedColor: 'acoustic',
  },
  {
    id: 'funk-get-lucky',
    name: 'Pop-Funk "Get Lucky" (Bm)',
    description: 'Vòng 4 hợp âm Funky kinh điển (Bm – D – F#m – E) cực đã tay phải',
    progressionText: 'Bm, D, F#m, E',
    key: 'D',
    style: 'funk',
    timeSignature: '4/4',
    beatsPerBar: 4,
    bpm: 102,
    recommendedColor: 'acoustic',
  },
];

const VALID_CHORD_REGEX = /^[A-G][#b]?(?:maj9|maj7|m9|m7|m|add9|sus4|sus2|dim|aug|13|9|7|6)?(?:\/[A-G][#b]?)?$/;

/**
 * Phân tích chuỗi vòng hợp âm người dùng tự nhập (vd: "G, C, Bm E, Am D" hoặc "G | D | Em | C")
 * thành mảng Bar[] chuẩn để đưa vào Harmony Engine và Playback Scheduler.
 */
export function parseProgressionText(
  text: string,
  beatsPerBar: number,
  bpm: number,
): Bar[] {
  const rawBars = text
    .split(/[,|\n]+/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const secPerBeat = 60 / Math.max(30, bpm);
  const barDuration = secPerBeat * beatsPerBar;
  const bars: Bar[] = [];

  rawBars.forEach((rawBar, barIndex) => {
    const tokens = rawBar
      .split(/\s+/)
      .map((t) => t.trim())
      .filter((t) => VALID_CHORD_REGEX.test(t));

    if (tokens.length === 0) return;

    const chords: ChordEvent[] = [];
    if (tokens.length === 1) {
      chords.push({ beat: 1, chord: tokens[0] });
    } else if (tokens.length === 2) {
      const midBeat = beatsPerBar === 6 ? 4 : Math.max(2, Math.floor(beatsPerBar / 2) + 1);
      chords.push({ beat: 1, chord: tokens[0] });
      chords.push({ beat: midBeat, chord: tokens[1] });
    } else {
      tokens.slice(0, beatsPerBar).forEach((chord, idx) => {
        chords.push({ beat: idx + 1, chord });
      });
    }

    bars.push({
      barIndex: bars.length,
      start: Number((barIndex * barDuration).toFixed(3)),
      end: Number(((barIndex + 1) * barDuration).toFixed(3)),
      energy: 'medium',
      chords,
    });
  });

  if (bars.length === 0) {
    return [
      {
        barIndex: 0,
        start: 0,
        end: barDuration,
        energy: 'medium',
        chords: [{ beat: 1, chord: 'G' }],
      },
    ];
  }

  return bars;
}

export interface PracticeLaunchPayload {
  title: string;
  progressionText: string;
  key: string;
  style: RhythmStyle;
  timeSignature: TimeSignature;
  beatsPerBar: number;
  bpm: number;
  colorLevel: ColorLevel;
}
