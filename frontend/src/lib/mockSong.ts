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
  lyricsSource: 'custom',
  lyrics: [
    { start: 0.0, end: 3.69, text: 'Nếu một ngày em không còn ở bên anh nữa' },
    { start: 3.7, end: 7.38, text: 'Liệu anh có thấy lòng mình trống vắng đôi khi' },
    { start: 7.4, end: 11.07, text: 'Những kỷ niệm xưa theo cơn mưa chiều ùa về' },
    { start: 11.1, end: 14.76, text: 'Để lại nơi đây bao câu hứa chưa kịp trao' },
    { start: 14.8, end: 18.46, text: 'Em vẫn hay hỏi mình thương nhau được bao lâu' },
    { start: 18.5, end: 22.15, text: 'Mà sao ánh mắt anh cứ lặng im chẳng nói' },
    { start: 22.2, end: 25.84, text: 'Cứ thế đi qua những ngày nắng tắt thật mau' },
    { start: 25.9, end: 29.53, text: 'Chẳng ai giữ lấy bàn tay đang dần buông lơi' },
    { start: 29.6, end: 33.23, text: 'Giá như lúc ấy anh biết lắng nghe nhiều hơn' },
    { start: 33.3, end: 36.92, text: 'Thì đâu phải khóc khi đêm về quá cô đơn' },
    { start: 37.0, end: 40.61, text: 'Trái tim em mỏi mệt rồi anh có biết không' },
    { start: 40.7, end: 44.3, text: 'Yêu một người vô tâm thật quá đỗi chạnh lòng' },
    { start: 44.4, end: 48.0, text: 'Anh chưa thương em đến vậy đâu, phải không anh?' },
    { start: 48.1, end: 51.69, text: 'Nên mới để em một mình giữa trời gió lạnh' },
    { start: 51.7, end: 55.38, text: 'Thương em sao anh cứ để nước mắt em rơi' },
    { start: 55.4, end: 59.07, text: 'Để từng đêm dài em ôm nỗi buồn chơi vơi' },
    { start: 59.1, end: 62.76, text: 'Thôi thì đành buông tay nhau từ đây nhé anh' },
    { start: 62.8, end: 66.46, text: 'Trả lại cho anh bầu trời tự do trong xanh' },
    { start: 66.5, end: 70.15, text: 'Em sẽ học cách mỉm cười đi qua tháng năm' },
    { start: 70.2, end: 73.84, text: 'Chẳng còn mong chờ điều gì từ anh nữa đâu...' },
  ],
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
