import type { RhythmPattern, RhythmStyle, StrumAction, TimeSignature } from '@/types/song';

export const RHYTHM_STYLE_META: Record<
  RhythmStyle,
  { label: string; timeSignature: TimeSignature; shortDesc: string }
> = {
  ballad: {
    label: 'Ballad',
    timeSignature: '4/4',
    shortDesc: '4/4 chậm–vừa, rải nhẹ hoặc quạt chả — hợp nhạc trẻ, trữ tình',
  },
  blue: {
    label: 'Blue',
    timeSignature: '4/4',
    shortDesc: 'Nhấn phách 2–4 rõ nét, sâu lắng hoặc có chát nhịp nhàng',
  },
  'bossa-nova': {
    label: 'Bossa Nova',
    timeSignature: '4/4',
    shortDesc: 'Đảo phách chill, rất hợp khi kết hợp hợp âm màu maj7 / 9th',
  },
  disco: {
    label: 'Disco',
    timeSignature: '4/4',
    shortDesc: 'Tiết tấu sôi động, đều nhịp, đánh dứt khoát có chát phách 2 & 4',
  },
  bolero: {
    label: 'Bolero',
    timeSignature: '4/4',
    shortDesc: 'Âm hình bùm–chát đặc trưng, hợp nhạc trữ tình & nhạc xưa',
  },
  'slow-rock': {
    label: 'Slow Rock 6/8',
    timeSignature: '6/8',
    shortDesc: 'Nhịp 6/8 nhấn phách 1 và phách 4, rải 6 dây mượt mà',
  },
  valse: {
    label: 'Valse',
    timeSignature: '6/8',
    shortDesc: 'Nhịp 3 bồng bềnh (Bùm – Chát – Chát), nhẹ nhàng cổ điển',
  },
};

export interface ActionDisplayMeta {
  symbol: string;
  label: string;
  kind: 'strum-down' | 'strum-up' | 'chuck' | 'bass' | 'pluck' | 'rest';
}

export const ACTION_META: Record<StrumAction, ActionDisplayMeta> = {
  D: { symbol: '↓', label: 'Quạt xuống', kind: 'strum-down' },
  d: { symbol: '↓', label: 'Quạt xuống nhẹ', kind: 'strum-down' },
  U: { symbol: '↑', label: 'Quạt lên', kind: 'strum-up' },
  X: { symbol: '×', label: 'Chát / đập dây', kind: 'chuck' },
  B: { symbol: 'B', label: 'Gảy dây bass', kind: 'bass' },
  '3': { symbol: '3', label: 'Móc dây 3', kind: 'pluck' },
  '2': { symbol: '2', label: 'Móc dây 2', kind: 'pluck' },
  '1': { symbol: '1', label: 'Móc dây 1', kind: 'pluck' },
  P: { symbol: 'Chập', label: 'Móc chập 3 dây dưới', kind: 'pluck' },
  '-': { symbol: '', label: 'Ngân / nghỉ', kind: 'rest' },
};

/**
 * Thư viện mẫu nhịp chuẩn:
 * - Nhịp 4/4: 16 bước (4 bước / phách, mỗi bước = 1 nốt móc kép 1/16)
 * - Nhịp 6/8 & 3/4: 12 bước (2 bước / phách trong 6/8)
 */
export const RHYTHM_PATTERNS: RhythmPattern[] = [
  // ==================== BALLAD (4/4) ====================
  {
    id: 'ballad-low',
    name: 'Rải nhẹ (Verse)',
    style: 'ballad',
    timeSignature: '4/4',
    energy: 'low',
    description: 'Rải đều B – 3 – 2 – 3 – 1 – 3 – 2 – 3, giữ nền êm ái cho phiên khúc.',
    steps: ['B', '-', '3', '-', '2', '-', '3', '-', '1', '-', '3', '-', '2', '-', '3', '-'],
  },
  {
    id: 'ballad-medium',
    name: 'Rải móc chập (Pre-Chorus)',
    style: 'ballad',
    timeSignature: '4/4',
    energy: 'medium',
    description: 'Kết hợp móc chập dây dưới và rải nhanh tạo đà lên điệp khúc.',
    steps: ['B', '-', '3', '-', 'P', '-', '3', '-', 'B', '-', '3', '2', '1', '-', '3', '-'],
  },
  {
    id: 'ballad-high',
    name: 'Quạt Ballad chuẩn (Chorus)',
    style: 'ballad',
    timeSignature: '4/4',
    energy: 'high',
    description: 'Mẫu quạt kinh điển ↓  ↓ ↑  ↑ ↓ ↑ có độ nhấn nhá mạnh–nhẹ tự nhiên.',
    steps: ['D', '-', '-', '-', 'd', '-', 'U', '-', '-', '-', 'U', '-', 'D', '-', 'U', '-'],
  },
  {
    id: 'ballad-chuck',
    name: 'Quạt Ballad có chát',
    style: 'ballad',
    timeSignature: '4/4',
    energy: 'high',
    description: 'Thay phách 2 & 4 bằng cú chát (×) để giữ nhịp chắc và hiện đại hơn.',
    steps: ['D', '-', '-', '-', 'X', '-', 'U', '-', '-', '-', 'U', '-', 'X', '-', 'U', '-'],
  },

  // ==================== BLUE (4/4) ====================
  {
    id: 'blue-low',
    name: 'Rải Blue chậm',
    style: 'blue',
    timeSignature: '4/4',
    energy: 'low',
    description: 'Rải bass – 3 – 2 – 1 – chập, phù hợp đoạn mở đầu tự sự.',
    steps: ['B', '-', '3', '-', '2', '-', '1', '-', 'P', '-', '3', '-', '2', '-', '3', '-'],
  },
  {
    id: 'blue-medium',
    name: 'Blue móc chập có chát',
    style: 'blue',
    timeSignature: '4/4',
    energy: 'medium',
    description: 'Đập chát rõ ở phách 2 & 4, tạo độ nảy nhẹ nhàng.',
    steps: ['B', '-', '3', '2', 'X', '-', '3', '-', 'B', '-', '3', '2', 'X', '-', '3', '2'],
  },
  {
    id: 'blue-high',
    name: 'Quạt Blue nhấn phách 2–4',
    style: 'blue',
    timeSignature: '4/4',
    energy: 'high',
    description: 'Quạt dày tiếng với điểm nhấn chát dứt khoát ở phách 2 và 4.',
    steps: ['D', '-', 'd', 'U', 'X', '-', 'U', '-', 'd', '-', 'U', '-', 'X', '-', 'U', '-'],
  },

  // ==================== BOSSA NOVA (4/4) ====================
  {
    id: 'bossa-low',
    name: 'Bossa Nova cơ bản',
    style: 'bossa-nova',
    timeSignature: '4/4',
    energy: 'low',
    description: 'Móc chập đảo phách nhẹ nhàng — cực hợp với hợp âm màu maj7 / 9th.',
    steps: ['B', '-', '-', 'P', '-', '-', 'P', '-', 'B', '-', 'P', '-', '-', 'P', '-', '-'],
  },
  {
    id: 'bossa-medium',
    name: 'Bossa Nova luyến nhịp',
    style: 'bossa-nova',
    timeSignature: '4/4',
    energy: 'medium',
    description: 'Thêm nốt bass đảo phách ở nửa sau ô nhịp nghe rất chill.',
    steps: ['B', '-', 'P', '-', '-', 'P', '-', 'B', '-', '-', 'P', '-', 'P', '-', '3', '-'],
  },
  {
    id: 'bossa-high',
    name: 'Bossa quạt nhẹ có chát',
    style: 'bossa-nova',
    timeSignature: '4/4',
    energy: 'high',
    description: 'Quạt lướt nhẹ kết hợp chát ngắt tiếng kiểu Acoustic Coffee.',
    steps: ['D', '-', '-', 'U', '-', '-', 'X', '-', 'd', '-', 'U', '-', '-', 'X', '-', 'U'],
  },

  // ==================== DISCO (4/4) ====================
  {
    id: 'disco-low',
    name: 'Disco bass–chập nhẹ',
    style: 'disco',
    timeSignature: '4/4',
    energy: 'low',
    description: 'Giữ nhịp đều B – chập – chát – chập cho phiên khúc nhẹ.',
    steps: ['B', '-', 'P', '-', 'X', '-', 'P', '-', 'B', '-', 'P', '-', 'X', '-', 'P', '-'],
  },
  {
    id: 'disco-medium',
    name: 'Disco quạt cơ bản',
    style: 'disco',
    timeSignature: '4/4',
    energy: 'medium',
    description: 'Quạt đều ↓ ↑ × ↑ lặp lại chắc nhịp.',
    steps: ['D', '-', 'U', '-', 'X', '-', 'U', '-', 'D', '-', 'U', '-', 'X', '-', 'U', '-'],
  },
  {
    id: 'disco-high',
    name: 'Disco quạt sôi động',
    style: 'disco',
    timeSignature: '4/4',
    energy: 'high',
    description: 'Thêm quạt lướt móc kép để tăng độ rộn ràng cho điệp khúc.',
    steps: ['D', '-', 'd', 'U', 'X', '-', 'd', 'U', 'D', '-', 'd', 'U', 'X', '-', 'd', 'U'],
  },

  // ==================== BOLERO (4/4) ====================
  {
    id: 'bolero-low',
    name: 'Bolero rải chuẩn',
    style: 'bolero',
    timeSignature: '4/4',
    energy: 'low',
    description: 'Bùm – 3 2 1 chập – Bùm – chập – Bùm – chập đúng chất Bolero.',
    steps: ['B', '-', '-', '3', '2', '1', 'P', '-', 'B', '-', 'P', '-', 'B', '-', 'P', '-'],
  },
  {
    id: 'bolero-medium',
    name: 'Bolero chập có chát',
    style: 'bolero',
    timeSignature: '4/4',
    energy: 'medium',
    description: 'Thêm cú chát nhẹ ở giữa ô nhịp để bài nghe chắc hơn.',
    steps: ['B', '-', '-', 'P', '-', 'P', 'X', '-', 'B', '-', 'P', '-', 'B', '-', 'P', '-'],
  },
  {
    id: 'bolero-high',
    name: 'Bolero quạt nhẹ',
    style: 'bolero',
    timeSignature: '4/4',
    energy: 'high',
    description: 'Quạt tay phải mềm mại cho đoạn cao trào điệp khúc.',
    steps: ['D', '-', '-', 'd', 'U', 'd', 'X', '-', 'D', '-', 'U', '-', 'D', '-', 'U', '-'],
  },

  // ==================== SLOW ROCK (6/8 — 12 bước) ====================
  {
    id: 'slowrock-low',
    name: 'Slow Rock rải 6/8 cơ bản',
    style: 'slow-rock',
    timeSignature: '6/8',
    energy: 'low',
    description: 'Rải kinh điển B – 3 – 2 – 1 – 2 – 3, mượt mà và dễ tập nhất.',
    steps: ['B', '-', '3', '-', '2', '-', '1', '-', '2', '-', '3', '-'],
  },
  {
    id: 'slowrock-medium',
    name: 'Slow Rock nhấn chập phách 4',
    style: 'slow-rock',
    timeSignature: '6/8',
    energy: 'medium',
    description: 'Chập 3 dây ở phách 4 để nhấn rõ nhịp 6/8 (1-2-3 / 4-5-6).',
    steps: ['B', '-', '3', '2', '1', '-', 'P', '-', '2', '-', '3', '-'],
  },
  {
    id: 'slowrock-high',
    name: 'Slow Rock quạt 6/8',
    style: 'slow-rock',
    timeSignature: '6/8',
    energy: 'high',
    description: 'Quạt mạnh ở phách 1 và 4, lướt nhẹ các phách nối cho điệp khúc.',
    steps: ['D', '-', 'd', '-', 'U', '-', 'D', '-', 'd', '-', 'U', '-'],
  },

  // ==================== VALSE (6/8 hoặc 3/4 — 12 bước) ====================
  {
    id: 'valse-low',
    name: 'Valse Bùm – Chát – Chát',
    style: 'valse',
    timeSignature: '6/8',
    energy: 'low',
    description: 'Nhịp 3 cổ điển: Bass ở phách 1, móc chập nhẹ ở phách 2 và 3.',
    steps: ['B', '-', '-', '-', 'P', '-', '-', '-', 'P', '-', '-', '-'],
  },
  {
    id: 'valse-medium',
    name: 'Valse rải bồng bềnh',
    style: 'valse',
    timeSignature: '6/8',
    energy: 'medium',
    description: 'Rải đều 6 nốt lên xuống tạo cảm giác du dương.',
    steps: ['B', '-', '3', '-', '2', '-', '1', '-', '2', '-', '3', '-'],
  },
  {
    id: 'valse-high',
    name: 'Valse quạt nhẹ',
    style: 'valse',
    timeSignature: '6/8',
    energy: 'high',
    description: 'Quạt xuống phách 1, lướt nhẹ xuống–lên cho cao trào.',
    steps: ['D', '-', '-', '-', 'd', '-', 'U', '-', 'd', '-', 'U', '-'],
  },
];
