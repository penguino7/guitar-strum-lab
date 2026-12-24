/**
 * Data Contract dùng chung giữa Frontend và Backend MIR.
 * Mọi feature (chord-harmony, rhythm-variations, guitar-player, song-analysis)
 * đều giao tiếp thông qua các type định nghĩa tại đây.
 */

export type TimeSignature = '4/4' | '3/4' | '6/8';

export type EnergyLevel = 'low' | 'medium' | 'high';

export type SectionType = 'intro' | 'verse' | 'pre-chorus' | 'chorus' | 'bridge' | 'outro';

export type RhythmStyle =
  | 'ballad'
  | 'funk'
  | 'slow-rock'
  | 'blue'
  | 'disco'
  | 'bolero'
  | 'bossa-nova'
  | 'valse';

export type ColorLevel = 'basic' | 'acoustic' | 'slash-bass' | 'chill-jazz';

export interface ChordEvent {
  /** Vị trí phách trong ô nhịp (1-indexed, ví dụ 1 hoặc 3 trong nhịp 4/4) */
  beat: number;
  /** Tên hợp âm cơ bản từ MIR (ví dụ: "G", "Em", "C", "D") */
  chord: string;
}

export interface Bar {
  barIndex: number;
  /** Thời điểm bắt đầu ô nhịp (giây) */
  start: number;
  /** Thời điểm kết thúc ô nhịp (giây) */
  end: number;
  /** Mức năng lượng của ô nhịp (dùng để tự đổi biến thể rải/quạt) */
  energy: EnergyLevel;
  section?: SectionType;
  chords: ChordEvent[];
}

export interface RhythmPrediction {
  style: RhythmStyle;
  confidence: number; // 0..1
  reason?: string;
}

export interface SongAnalysis {
  videoId: string;
  title: string;
  artist?: string;
  bpm: number;
  timeSignature: TimeSignature;
  beatsPerBar: number;
  /** Tông gốc của bài hát (ví dụ: "Ab") */
  key: string;
  /** Ngăn capo đề xuất để bấm thế tay dễ */
  suggestedCapo: number;
  /** Thế bấm tương ứng sau khi kẹp capo (ví dụ: "G") */
  playKey: string;
  suggestedRhythm: RhythmStyle;
  rhythmPredictions?: RhythmPrediction[];
  /** Mốc thời gian từng phách thực tế của audio (giây) */
  beats: number[];
  bars: Bar[];
  audioUrls?: {
    original?: string;
    vocals?: string;
    accompaniment?: string;
  };
}

/**
 * Thế bấm 6 dây guitar theo thứ tự từ dây 6 (E trầm) -> dây 1 (E cao).
 * -1 = không đánh (x), 0 = dây buông, >0 = số ngăn bấm.
 */
export interface GuitarVoicing {
  symbol: string;
  frets: [number, number, number, number, number, number];
  /** Dây bass chủ đạo (6, 5 hoặc 4) */
  bassString: 6 | 5 | 4;
  fingers?: [number, number, number, number, number, number];
  baseFret?: number;
}

/**
 * Hành động tại 1 bước trong lưới nhịp (16-step cho 4/4, 12-step cho 6/8 hoặc 3/4).
 * - 'D': quạt xuống mạnh    | 'd': quạt xuống nhẹ
 * - 'U': quạt lên           | 'X': chát / đập dây tắt tiếng (chuck/mute)
 * - 'B': gảy dây bass       | '1'|'2'|'3': gảy dây tương ứng
 * - 'P': chập 3 dây dưới    | '-': ngân / nghỉ
 */
export type StrumAction = 'D' | 'd' | 'U' | 'X' | 'B' | '3' | '2' | '1' | 'P' | '-';

export interface RhythmPattern {
  id: string;
  name: string;
  style: RhythmStyle;
  timeSignature: TimeSignature;
  energy: EnergyLevel;
  description: string;
  /** Mảng bước nhịp (16 bước cho 4/4, 12 bước cho 6/8 hoặc 3/4) */
  steps: StrumAction[];
}
