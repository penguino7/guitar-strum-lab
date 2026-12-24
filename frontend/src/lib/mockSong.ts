import type { Bar, SongAnalysis } from '@/types/song';

function createMockBars(
  progression: Array<{ section: Bar['section']; energy: Bar['energy']; chords: string[] }>,
  bpm: number,
  beatsPerBar: number,
): { bars: Bar[]; beats: number[] } {
  const secPerBeat = 60 / bpm;
  const barDuration = secPerBeat * beatsPerBar;
  const bars: Bar[] = [];
  const beats: number[] = [];

  let barIndex = 0;
  for (const block of progression) {
    for (const chord of block.chords) {
      const start = Number((barIndex * barDuration).toFixed(3));
      const end = Number(((barIndex + 1) * barDuration).toFixed(3));

      for (let b = 0; b < beatsPerBar; b++) {
        beats.push(Number((start + b * secPerBeat).toFixed(3)));
      }

      bars.push({
        barIndex,
        start,
        end,
        energy: block.energy,
        section: block.section,
        chords: [{ beat: 1, chord }],
      });
      barIndex++;
    }
  }

  return { bars, beats };
}

const balladMock = createMockBars(
  [
    { section: 'verse', energy: 'low', chords: ['G', 'D', 'Em', 'Bm', 'C', 'G', 'Am', 'D'] },
    { section: 'pre-chorus', energy: 'medium', chords: ['C', 'D', 'Bm', 'Em', 'Am', 'D'] },
    { section: 'chorus', energy: 'high', chords: ['G', 'D', 'Em', 'Bm', 'C', 'G', 'Am', 'D'] },
  ],
  68,
  4,
);

export const MOCK_BALLAD_SONG: SongAnalysis = {
  videoId: 'CMOMeBjSRaI',
  title: 'Anh Chưa Thương Em Đến Vậy Đâu (Demo)',
  artist: 'Lady Mây',
  bpm: 68,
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
      reason: 'Tempo chậm (68 BPM), nhịp 4/4, mật độ chuyển hợp âm đều theo ô nhịp',
    },
    { style: 'blue', confidence: 0.14 },
  ],
  beats: balladMock.beats,
  bars: balladMock.bars,
};

const slowRockMock = createMockBars(
  [
    { section: 'verse', energy: 'low', chords: ['C', 'G', 'Am', 'Em', 'F', 'C', 'Dm', 'G'] },
    { section: 'chorus', energy: 'high', chords: ['C', 'G', 'Am', 'Em', 'F', 'G', 'C', 'G'] },
  ],
  72,
  6,
);

export const MOCK_SLOW_ROCK_SONG: SongAnalysis = {
  videoId: 'demo-slow-rock-6-8',
  title: 'Vòng Hòa Âm Canon Ballad / Slow Rock 6/8 (Demo)',
  artist: 'Demo Preset',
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
      reason: 'Nhịp 6/8 đặc trưng với nhấn phách 1 và phách 4',
    },
  ],
  beats: slowRockMock.beats,
  bars: slowRockMock.bars,
};

export const MOCK_SONGS: SongAnalysis[] = [MOCK_BALLAD_SONG, MOCK_SLOW_ROCK_SONG];
