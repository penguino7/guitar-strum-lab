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

export type LyricsSource = 'youtube' | 'lrclib' | 'whisper' | 'aligned' | 'custom';

export type TabTechnique = 'pluck' | 'pinch' | 'strum-down' | 'strum-up';
export type RightHandTechnique = 'pluck' | 'pinch' | 'strum-down' | 'strum-up' | 'slap';
export type TabSource = 'guitar' | 'arrangement';

export interface TabNote {
  /** Thời điểm gảy nốt (giây) */
  start: number;
  /** Thời điểm kết thúc nốt (giây) */
  end: number;
  /** Cao độ MIDI chuẩn (vd E2=40, E4=64) */
  midi: number;
  /** Số dây đàn (1 = e cao nhất, 6 = E trầm nhất) */
  string: number;
  /** Ngăn bấm theo dây chuẩn Capo 0 (0 = dây buông) */
  fret: number;
  /** Lực gảy (0..1) */
  velocity: number;
  /** Đỉnh onset gốc từ mạng Basic Pitch (nếu có) */
  onsetStrength?: number | null;
  /** Chỉ số ô nhịp chứa nốt này */
  barIndex: number;
  /** Kỹ thuật tay phải suy luận */
  technique: TabTechnique;
}

export interface SectionGroove {
  section: SectionType;
  label: string;
  barCount: number;
  steps: StrumAction[];
  confidence: number;
}

export interface RightHandEvent {
  start: number;
  end: number;
  barIndex: number;
  technique: RightHandTechnique;
  strings: number[];
  frets: number[];
  velocity: number;
  /** Độ tin cậy tổng hợp (0..1) từ CQT ΔE + Basic Pitch onset + lực đánh */
  confidence?: number;
}

export interface DiscoveredPattern {
  id: string;
  name: string;
  coveragePct: number;
  barIndices: number[];
  exampleBarIndex: number;
  commonSections: string[];
  coreSteps: StrumAction[];
  variationSteps: StrumAction[];
  fullSteps: StrumAction[];
  stepFrequencies: number[];
  variationCount: number;
  avgSimilarity: number;
  /** Tổ hợp dây thật (1..6) tại từng bước của ô đại diện (giữ nguyên dây bass khi móc đôi) */
  stepStrings?: number[][];
  /** 2–3 ô nhịp biến thể thực tế trong cùng nhóm */
  variantBarIndices?: number[];
}

export interface PickingDiscovery {
  patterns: DiscoveredPattern[];
  freeBarIndices: number[];
  freePct: number;
  barPatternMap: Record<string, string>;
  gridSteps: number;
}

export interface LyricWord {
  start: number;
  end: number;
  text: string;
}

export interface LyricLine {
  /** Thời điểm bắt đầu câu hát (giây) */
  start: number;
  /** Thời điểm kết thúc câu hát (giây) */
  end: number;
  /** Nội dung câu hát */
  text: string;
  /** Mốc thời gian từng từ (nếu có từ Whisper AI) để đặt hợp âm rơi đúng từng chữ */
  words?: LyricWord[];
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
  /** Lời bài hát đồng bộ theo thời gian (YouTube / LRCLIB / Custom) */
  lyrics?: LyricLine[];
  lyricsSource?: LyricsSource | null;
  /** Danh sách nốt tab 6 dây bóc từ track guitar.mp3 (Basic Pitch + Viterbi) */
  tabNotes?: TabNote[];
  /** Nguồn bóc tab: 'guitar' (tiếng đàn guitar thật) hoặc 'arrangement' (chuyển soạn từ Piano/nhạc nền) */
  tabSource?: TabSource | null;
  /** Mẫu tay phải thực tế ổn định theo từng đoạn nhạc (Section Groove Folding + HPSS trên guitar.mp3) */
  sectionGrooves?: SectionGroove[];
  /** Chuỗi động tác tay phải theo từng thời điểm (kèm đập chát slap) cho chế độ Rải theo bản thu 6 dây */
  rightHandEvents?: RightHandEvent[];
  /** Kết quả tự khai phá 1–3 kiểu rải/quạt đặc trưng của bài (DTW + SSM + K-Medoids) */
  pickingDiscovery?: PickingDiscovery | null;
  audioUrls?: {
    original?: string;
    vocals?: string;
    accompaniment?: string;
    guitar?: string;
  };
  analyzedAt?: string;
  processingSeconds?: number;
}

export interface SongSummary {
  videoId: string;
  title: string;
  artist?: string;
  bpm: number;
  timeSignature: TimeSignature;
  key: string;
  suggestedCapo: number;
  playKey: string;
  suggestedRhythm: RhythmStyle;
  totalBars: number;
  analyzedAt?: string;
}

export interface AnalysisJobStatus {
  jobId: string;
  status: 'queued' | 'running' | 'done' | 'error';
  progress: number;
  message: string;
  videoId?: string | null;
  error?: string | null;
}

export interface AiCapabilities {
  cudaAvailable: boolean;
  deviceName: string;
  demucsAvailable: boolean;
  whisperAvailable: boolean;
  basicPitchAvailable?: boolean;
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
export type StrumAction = 'D' | 'd' | 'U' | 'X' | 'B' | '4' | '3' | '2' | '1' | 'P' | '-';

export interface RhythmPattern {
  id: string;
  name: string;
  style: RhythmStyle;
  timeSignature: TimeSignature;
  energy: EnergyLevel;
  description: string;
  /** Mảng bước nhịp (16 bước cho 4/4, 12 bước cho 6/8 hoặc 3/4) */
  steps: StrumAction[];
  /** Tổ hợp dây thật (1..6) theo từng bước nếu là mẫu bóc từ bản thu */
  stepStrings?: number[][];
}
