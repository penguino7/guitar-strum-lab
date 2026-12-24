import type { Bar, ChordEvent, SongAnalysis } from '@/types/song';

interface BarSpec {
  section: Bar['section'];
  energy: Bar['energy'];
  chords: ChordEvent[];
}

function createMockBars(
  specs: BarSpec[],
  bpm: number,
  beatsPerBar: number,
): { bars: Bar[]; beats: number[] } {
  const secPerBeat = 60 / bpm;
  const barDuration = secPerBeat * beatsPerBar;
  const bars: Bar[] = [];
  const beats: number[] = [];

  specs.forEach((spec, barIndex) => {
    const start = Number((barIndex * barDuration).toFixed(3));
    const end = Number(((barIndex + 1) * barDuration).toFixed(3));

    for (let b = 0; b < beatsPerBar; b++) {
      beats.push(Number((start + b * secPerBeat).toFixed(3)));
    }

    bars.push({
      barIndex,
      start,
      end,
      energy: spec.energy,
      section: spec.section,
      chords: spec.chords,
    });
  });

  return { bars, beats };
}

/**
 * Demo 1 lưu ở Tông gốc Ab (khi kẹp Capo 1 sẽ tự dịch thành thế G: G, B, C, Cm, Am, Bm, E, D)
 * Mô phỏng sát vòng hợp âm bài "Anh Chưa Thương Em Đến Vậy Đâu".
 */
const balladMock = createMockBars(
  [
    // Verse (năng lượng thấp - phù hợp rải nhẹ)
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Ab' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'C' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Db' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Dbm' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Ab' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'C' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Db' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Dbm' }] },
    // Pre-Chorus (năng lượng vừa - rải dày / bass dẫn)
    { section: 'pre-chorus', energy: 'medium', chords: [{ beat: 1, chord: 'Bbm' }] },
    { section: 'pre-chorus', energy: 'medium', chords: [{ beat: 1, chord: 'Ab' }] },
    { section: 'pre-chorus', energy: 'medium', chords: [{ beat: 1, chord: 'Db' }] },
    {
      section: 'pre-chorus',
      energy: 'medium',
      chords: [
        { beat: 1, chord: 'Cm' },
        { beat: 3, chord: 'F' },
      ],
    },
    // Chorus (năng lượng cao - quạt chả)
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Ab' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Eb' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Fm' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Cm' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Db' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Ab' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Bbm' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Eb' }] },
  ],
  65,
  4,
);

export const MOCK_BALLAD_SONG: SongAnalysis = {
  videoId: 'CMOMeBjSRaI',
  title: 'Anh Chưa Thương Em Đến Vậy Đâu (Demo)',
  artist: 'Lady Mây · The Masked Singer Vietnam',
  bpm: 65,
  timeSignature: '4/4',
  beatsPerBar: 4,
  key: 'Ab',
  suggestedCapo: 1,
  playKey: 'G',
  suggestedRhythm: 'ballad',
  rhythmPredictions: [
    {
      style: 'ballad',
      confidence: 0.71,
      reason: '4/4 chậm–vừa (~65 BPM): rải nhẹ ở Verse, quạt chả ở Chorus — hợp nhạc trẻ, trữ tình.',
    },
    {
      style: 'blue',
      confidence: 0.14,
      reason: 'Nhịp chia nhỏ linh hoạt, có thể nhấn phách 2–4 tạo cảm giác sâu lắng.',
    },
    {
      style: 'bossa-nova',
      confidence: 0.1,
      reason: 'Phù hợp nếu phối bản Acoustic Chill cùng hợp âm màu maj7/9th.',
    },
  ],
  beats: balladMock.beats,
  bars: balladMock.bars,
};

const slowRockMock = createMockBars(
  [
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'C' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'G' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Am' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Em' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'F' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'C' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'Dm' }] },
    { section: 'verse', energy: 'low', chords: [{ beat: 1, chord: 'G' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'C' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'G' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'Am' }] },
    { section: 'chorus', energy: 'high', chords: [{ beat: 1, chord: 'F' }] },
  ],
  72,
  6,
);

export const MOCK_SLOW_ROCK_SONG: SongAnalysis = {
  videoId: 'demo-slow-rock-6-8',
  title: 'Vòng Hòa Âm Canon · Slow Rock 6/8 (Demo)',
  artist: 'Guitar Strum Lab Preset',
  bpm: 72,
  timeSignature: '6/8',
  beatsPerBar: 6,
  key: 'C',
  suggestedCapo: 0,
  playKey: 'C',
  suggestedRhythm: 'slow-rock',
  rhythmPredictions: [
    {
      style: 'slow-rock',
      confidence: 0.86,
      reason: 'Nhịp 6/8 đặc trưng với lực nhấn ở phách 1 và phách 4, rất hợp rải 6 dây.',
    },
    {
      style: 'valse',
      confidence: 0.1,
      reason: 'Có thể chuyển sang biến thể nhịp 3 bồng bềnh nhẹ nhàng.',
    },
  ],
  beats: slowRockMock.beats,
  bars: slowRockMock.bars,
};

export const MOCK_SONGS: SongAnalysis[] = [MOCK_BALLAD_SONG, MOCK_SLOW_ROCK_SONG];
