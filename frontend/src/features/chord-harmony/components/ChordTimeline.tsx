import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Activity,
  AlignLeft,
  Anchor,
  ArrowDownToLine,
  ChevronLeft,
  ChevronRight,
  Guitar,
  LayoutGrid,
  Loader2,
  Music2,
  Repeat,
  Search,
} from 'lucide-react';
import type { LyricLine, LyricsSource, RightHandEvent, TabNote, TabSource } from '@/types/song';
import type { GuitarTone } from '@/features/guitar-player';
import type { ColoredBar } from '../engine/harmonyEngine';
import { getGuitarVoicing } from '../engine/voicings';
import { ChordDiagram } from './ChordDiagram';
import { GuitarTabView } from './GuitarTabView';
import { RightHandHighway } from './RightHandHighway';

export interface LoopRange {
  startBar: number;
  endBar: number; // inclusive
}

type TimelineViewMode = 'grid' | 'lyrics' | 'tab' | 'follow';

interface TimedChord {
  time: number;
  end: number;
  displayChord: string;
  baseChord: string;
  colorNote?: string;
  barIndex: number;
}

interface LyricChordChunk {
  chord?: TimedChord;
  text: string;
}

interface ChordTimelineProps {
  bars: ColoredBar[];
  beatsPerBar: number;
  selectedChord: string;
  activeBarIndex?: number;
  activeTimeSec?: number;
  loopRange: LoopRange | null;
  barsPerSegment: number;
  lyrics?: LyricLine[];
  lyricsSource?: LyricsSource | null;
  tabNotes?: TabNote[];
  tabSource?: TabSource | null;
  rightHandEvents?: RightHandEvent[];
  practiceAudioUrl?: string;
  practiceAudioLabel?: string;
  capo?: number;
  guitarTone?: GuitarTone;
  volume?: number;
  isAiEnhancing?: boolean;
  canManageLyrics?: boolean;
  isFetchingLyrics?: boolean;
  lyricsError?: string | null;
  onSelectChord: (symbol: string, colorNote?: string) => void;
  onSeekBar?: (barIndex: number) => void;
  onSeekTime?: (sec: number) => void;
  onRequestAiEnhance?: () => void;
  onChangeLoopRange: (range: LoopRange | null) => void;
  onChangeBarsPerSegment: (size: number) => void;
  onFetchLyrics?: (options?: { query?: string; source?: 'auto' | 'youtube' | 'lrclib' }) => void;
  onSaveCustomLrc?: (rawLrc: string) => void;
  onShiftLyrics?: (offsetSeconds: number, fromIndex?: number) => void;
}

const SOURCE_LABELS: Record<LyricsSource, string> = {
  youtube: 'YouTube',
  lrclib: 'LRCLIB',
  whisper: 'Whisper AI',
  aligned: 'AI Căn lời chuẩn',
  custom: 'Tự nhập',
};

function formatTime(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

/**
 * Chia đều các từ của 1 câu hát dài qua nhiều ô nhịp theo đúng tỷ lệ thời gian giao nhau
 * để không bị cảnh 1 ô dồn chữ còn 2–3 ô tiếp theo trống "♪ dạo nhạc".
 */
function distributeWordsAcrossBars(
  text: string,
  overlaps: Array<{ barIndex: number; overlap: number }>,
): Array<{ barIndex: number; snippet: string }> {
  if (overlaps.length === 0) return [];
  if (overlaps.length === 1) {
    return [{ barIndex: overlaps[0].barIndex, snippet: text }];
  }

  const words = text.trim().split(/\s+/).filter(Boolean);
  if (words.length < overlaps.length) {
    const best = overlaps.reduce((a, b) => (b.overlap > a.overlap ? b : a));
    return [{ barIndex: best.barIndex, snippet: text }];
  }

  const totalOverlap = overlaps.reduce((sum, item) => sum + item.overlap, 0);
  const out: Array<{ barIndex: number; snippet: string }> = [];
  let cursor = 0;

  overlaps.forEach((item, idx) => {
    const remainingSlots = overlaps.length - idx - 1;
    const remainingWords = words.length - cursor;
    let take: number;

    if (idx === overlaps.length - 1) {
      take = remainingWords;
    } else {
      const ideal = Math.round((item.overlap / Math.max(totalOverlap, 1e-4)) * words.length);
      take = Math.max(1, Math.min(remainingWords - remainingSlots, ideal));
    }

    const part = words.slice(cursor, cursor + take).join(' ');
    cursor += take;

    const prefix = idx > 0 ? '…' : '';
    const suffix = idx < overlaps.length - 1 ? '…' : '';
    out.push({ barIndex: item.barIndex, snippet: `${prefix}${part}${suffix}` });
  });

  return out;
}

export function ChordTimeline({
  bars,
  beatsPerBar,
  selectedChord,
  activeBarIndex,
  activeTimeSec,
  loopRange,
  barsPerSegment,
  lyrics = [],
  lyricsSource = null,
  tabNotes = [],
  tabSource = null,
  rightHandEvents = [],
  practiceAudioUrl,
  practiceAudioLabel,
  capo = 0,
  guitarTone = 'acoustic_guitar_steel',
  volume = 85,
  isAiEnhancing = false,
  canManageLyrics = false,
  isFetchingLyrics = false,
  lyricsError = null,
  onSelectChord,
  onSeekBar,
  onSeekTime,
  onRequestAiEnhance,
  onChangeLoopRange,
  onChangeBarsPerSegment,
  onFetchLyrics,
  onSaveCustomLrc,
  onShiftLyrics,
}: ChordTimelineProps) {
  const [viewMode, setViewMode] = useState<TimelineViewMode>('grid');
  const [autoScroll, setAutoScroll] = useState<boolean>(true);
  const [showLyricsTool, setShowLyricsTool] = useState(false);
  const [customQuery, setCustomQuery] = useState('');
  const [rawLrcInput, setRawLrcInput] = useState('');
  const [hoveredChord, setHoveredChord] = useState<{
    symbol: string;
    x: number;
    y: number;
    placeBelow: boolean;
  } | null>(null);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const userScrollPauseUntilRef = useRef<number>(0);

  const handleChordMouseEnter = (symbol: string, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const clampedX = Math.max(82, Math.min(window.innerWidth - 82, rect.left + rect.width / 2));
    const placeBelow = rect.top < 185;
    setHoveredChord({
      symbol,
      x: clampedX,
      y: placeBelow ? rect.bottom + 8 : rect.top - 8,
      placeBelow,
    });
  };

  const handleChordMouseLeave = () => {
    setHoveredChord(null);
  };

  const totalBars = bars.length;
  const hasLyrics = lyrics.length > 0;

  // Chuỗi hợp âm theo mốc thời gian thực (giây) để đặt chính xác trên từng chữ hát
  const timedChords = useMemo<TimedChord[]>(() => {
    const flat: TimedChord[] = [];
    for (const bar of bars) {
      const barDur = Math.max(0.1, bar.end - bar.start);
      const sorted = [...bar.chords].sort((a, b) => a.beat - b.beat);
      sorted.forEach((evt, idx) => {
        const startRatio = Math.max(0, (evt.beat - 1) / Math.max(1, beatsPerBar));
        const nextEvt = sorted[idx + 1];
        const endRatio = nextEvt
          ? Math.min(1, (nextEvt.beat - 1) / Math.max(1, beatsPerBar))
          : 1;
        flat.push({
          time: bar.start + startRatio * barDur,
          end: bar.start + endRatio * barDur,
          displayChord: evt.displayChord,
          baseChord: evt.baseChord,
          colorNote: evt.colorNote,
          barIndex: bar.barIndex,
        });
      });
    }
    return flat;
  }, [bars, beatsPerBar]);

  // Chế độ 1 (Lưới ô nhịp): ưu tiên gắn trực tiếp từng từ theo word-level timestamp của Whisper;
  // nếu chưa có word timestamps thì chia tỷ lệ theo độ giao thời gian của ô nhịp.
  const lyricsByBar = useMemo(() => {
    const map = new Map<number, string[]>();
    if (bars.length === 0 || lyrics.length === 0) return map;

    const findBarForTime = (t: number): ColoredBar | undefined => {
      const exact = bars.find((b) => t >= b.start && t < b.end);
      if (exact) return exact;
      if (t < bars[0].start && bars[0].start - t <= 0.8) return bars[0];
      const last = bars[bars.length - 1];
      if (t >= last.end && t - last.end <= 1.2) return last;
      return undefined;
    };

    for (const line of lyrics) {
      if (line.words && line.words.length > 0) {
        // Gom các từ thực tế rơi vào từng ô nhịp theo mốc giữa (start+end)/2 của từng chữ
        const groups: Array<{ barIndex: number; tokens: string[] }> = [];
        for (const w of line.words) {
          const mid = (w.start + w.end) / 2;
          const b = findBarForTime(mid);
          if (!b) continue;
          const prev = groups[groups.length - 1];
          if (prev && prev.barIndex === b.barIndex) {
            prev.tokens.push(w.text);
          } else {
            groups.push({ barIndex: b.barIndex, tokens: [w.text] });
          }
        }
        groups.forEach((g, idx) => {
          const prefix = idx > 0 ? '…' : '';
          const suffix = idx < groups.length - 1 ? '…' : '';
          const list = map.get(g.barIndex) ?? [];
          list.push(`${prefix}${g.tokens.join(' ')}${suffix}`);
          map.set(g.barIndex, list);
        });
        continue;
      }

      const lineEnd = Math.max(line.end, line.start + 0.5);
      const lineDur = Math.max(0.5, lineEnd - line.start);

      const candidates: Array<{ barIndex: number; overlap: number }> = [];
      let bestBar: ColoredBar | undefined;
      let bestOverlap = 0;

      for (const b of bars) {
        const overlap = Math.min(lineEnd, b.end) - Math.max(line.start, b.start);
        if (overlap > bestOverlap) {
          bestOverlap = overlap;
          bestBar = b;
        }
        if (overlap >= 0.45 && overlap >= lineDur * 0.14) {
          candidates.push({ barIndex: b.barIndex, overlap });
        }
      }

      if (candidates.length === 0) {
        if (bestBar) {
          candidates.push({ barIndex: bestBar.barIndex, overlap: bestOverlap });
        } else if (lineEnd <= bars[0].start + 0.5) {
          candidates.push({ barIndex: bars[0].barIndex, overlap: lineDur });
        } else if (line.start <= bars[bars.length - 1].end + 1.0) {
          candidates.push({ barIndex: bars[bars.length - 1].barIndex, overlap: lineDur });
        }
      }

      const distributed = distributeWordsAcrossBars(line.text, candidates);
      for (const item of distributed) {
        const list = map.get(item.barIndex) ?? [];
        list.push(item.snippet);
        map.set(item.barIndex, list);
      }
    }
    return map;
  }, [bars, lyrics]);

  // Chế độ 2 (Lời & Hợp âm kiểu Hợp Âm Chuẩn): đặt hợp âm rơi đúng vào chữ đang hát tại mốc đổi hợp âm
  const lyricSheetRows = useMemo(() => {
    if (bars.length === 0 || lyrics.length === 0) return [];

    return lyrics.map((line, lineIdx) => {
      const lineEnd = Math.max(line.end, line.start + 0.5);
      const lineDur = Math.max(0.5, lineEnd - line.start);
      const timedWords = line.words && line.words.length > 0 ? line.words : null;
      const words = timedWords
        ? timedWords.map((w) => w.text)
        : line.text.trim().split(/\s+/).filter(Boolean);

      // Hợp âm đang vang lên ngay lúc bắt đầu chữ đầu tiên
      const firstWordMid = timedWords
        ? (timedWords[0].start + timedWords[0].end) / 2
        : Math.min(lineEnd - 0.05, line.start + Math.min(0.25, lineDur * 0.15));
      const initialChord =
        timedChords.find((c) => firstWordMid >= c.time && firstWordMid < c.end) ??
        timedChords.find((c) => c.end >= line.start) ??
        timedChords[timedChords.length - 1];

      const anchorChords: Array<{ wordIdx: number; chord: TimedChord }> = [];
      if (initialChord) {
        anchorChords.push({ wordIdx: 0, chord: initialChord });
      }

      let lastSymbol = initialChord?.displayChord;
      for (const tc of timedChords) {
        // Cho phép bắt cả hợp âm rơi đúng vào chữ ngân cuối câu (tới sát lineEnd - 0.04s)
        if (tc.time <= firstWordMid + 0.12 || tc.time >= lineEnd - 0.04) continue;
        if (tc.displayChord === lastSymbol) continue;

        let wordIdx = 0;
        if (timedWords && timedWords.length > 1) {
          // Tìm đúng chữ mà mốc đổi hợp âm tc.time rơi vào (hoặc chữ gần nhất ngay sau tc.time)
          const foundIdx = timedWords.findIndex((w) => w.end >= tc.time - 0.12);
          wordIdx =
            foundIdx >= 0
              ? Math.max(1, Math.min(timedWords.length - 1, foundIdx))
              : timedWords.length - 1;
        } else if (words.length > 1) {
          const rel = Math.max(0, Math.min(0.99, (tc.time - line.start) / lineDur));
          wordIdx = Math.max(1, Math.min(words.length - 1, Math.round(rel * (words.length - 1))));
        }

        const existing = anchorChords.find((a) => a.wordIdx === wordIdx);
        if (!existing) {
          anchorChords.push({ wordIdx, chord: tc });
          lastSymbol = tc.displayChord;
        }
      }

      anchorChords.sort((a, b) => a.wordIdx - b.wordIdx);

      // Cắt câu thành các cụm (mỗi cụm mang 1 hợp âm nổi ngay phía trên chữ đầu cụm)
      const chunks: LyricChordChunk[] = [];
      if (words.length === 0) {
        chunks.push({ chord: initialChord, text: line.text });
      } else {
        anchorChords.forEach((anchor, i) => {
          const nextWordIdx = i + 1 < anchorChords.length ? anchorChords[i + 1].wordIdx : words.length;
          const slice = words.slice(anchor.wordIdx, nextWordIdx).join(' ');
          if (slice) {
            chunks.push({ chord: anchor.chord, text: slice });
          }
        });
      }

      const barIndices = new Set<number>();
      for (const a of anchorChords) {
        barIndices.add(a.chord.barIndex);
      }
      const firstBarIndex = initialChord?.barIndex ?? 0;
      const firstBar = bars[firstBarIndex];

      return {
        key: `${lineIdx}-${line.start}`,
        lineIdx,
        line,
        chunks,
        firstBarIndex,
        section: firstBar?.section,
        barIndices,
      };
    });
  }, [bars, lyrics, timedChords]);

  const handleSegmentSelect = (value: string) => {
    if (value === 'all') {
      onChangeLoopRange(null);
      return;
    }
    const startBar = Number(value);
    onChangeLoopRange({
      startBar,
      endBar: Math.min(totalBars - 1, startBar + barsPerSegment - 1),
    });
  };

  const handlePrevSegment = () => {
    if (!loopRange) {
      onChangeLoopRange({ startBar: 0, endBar: Math.min(totalBars - 1, barsPerSegment - 1) });
      return;
    }
    const nextStart = Math.max(0, loopRange.startBar - barsPerSegment);
    onChangeLoopRange({
      startBar: nextStart,
      endBar: Math.min(totalBars - 1, nextStart + barsPerSegment - 1),
    });
  };

  const handleNextSegment = () => {
    if (!loopRange) {
      onChangeLoopRange({ startBar: 0, endBar: Math.min(totalBars - 1, barsPerSegment - 1) });
      return;
    }
    const nextStart = loopRange.startBar + barsPerSegment;
    if (nextStart >= totalBars) return;
    onChangeLoopRange({
      startBar: nextStart,
      endBar: Math.min(totalBars - 1, nextStart + barsPerSegment - 1),
    });
  };

  const segments: Array<{ start: number; end: number }> = [];
  for (let i = 0; i < totalBars; i += barsPerSegment) {
    segments.push({ start: i, end: Math.min(totalBars - 1, i + barsPerSegment - 1) });
  }

  // Nguồn sự thật duy nhất cho dòng lời đang sáng (dùng chung cho highlight + làm mờ câu cũ + auto-scroll)
  const activeLyricIdx = useMemo(() => {
    if (viewMode !== 'lyrics' || lyricSheetRows.length === 0) return -1;
    return lyricSheetRows.findIndex((row) =>
      activeTimeSec !== undefined
        ? activeTimeSec >= row.line.start - 0.12 && activeTimeSec < row.line.end
        : activeBarIndex !== undefined && row.barIndices.has(activeBarIndex),
    );
  }, [viewMode, lyricSheetRows, activeTimeSec, activeBarIndex]);

  const activeLyricKey = activeLyricIdx >= 0 ? lyricSheetRows[activeLyricIdx].key : undefined;
  const activeScrollTarget = viewMode === 'lyrics' ? activeLyricKey : activeBarIndex;

  // Tự cuộn mượt kiểu máy nhắc chữ (Spotify Lyrics): luôn đưa câu/ô đang hát lên vùng 20% đầu khung,
  // kể cả các câu cuối bài nhờ có khoảng đệm cuộn (pb-[45vh]) ở đáy danh sách
  useEffect(() => {
    if (!autoScroll || activeScrollTarget === undefined) return;
    if (Date.now() < userScrollPauseUntilRef.current) return;

    const container = scrollContainerRef.current;
    if (!container) return;

    const activeEl = container.querySelector<HTMLElement>('[data-timeline-active="true"]');
    if (!activeEl) return;

    const isInnerScrollable = container.scrollHeight > container.clientHeight + 8;
    if (isInnerScrollable) {
      const cRect = container.getBoundingClientRect();
      const eRect = activeEl.getBoundingClientRect();
      const relTop = eRect.top - cRect.top;
      const visibleHeight = Math.max(
        180,
        Math.min(cRect.height, window.innerHeight - Math.max(0, cRect.top) - 20),
      );
      const sweetSpotTop = visibleHeight * 0.18;

      // Ở chế độ Lời & Hợp âm: trượt mượt giữ câu đang hát luôn nằm gọn ở vùng đọc (18% trên)
      // Ở chế độ Lưới ô nhịp: trượt khi hàng đang phát vượt quá 45% khung hoặc khuất trên
      const shouldScroll =
        viewMode === 'lyrics'
          ? Math.abs(relTop - sweetSpotTop) > 24
          : eRect.bottom - cRect.top > visibleHeight * 0.48 || relTop < 12;

      if (shouldScroll) {
        const targetTop = Math.max(0, container.scrollTop + relTop - sweetSpotTop);
        container.scrollTo({ top: targetTop, behavior: 'smooth' });
      }
    } else {
      activeEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [autoScroll, activeScrollTarget, viewMode]);

  return (
    <section className="space-y-4">
      {/* Thanh Tập từng đoạn (Loop) */}
      <div className="flex flex-wrap items-center gap-2.5 rounded-2xl border border-teal-brand/20 bg-teal-soft/75 px-4 py-3 text-xs">
        <span className="inline-flex items-center gap-1.5 font-bold text-teal-brand">
          <Repeat className="h-3.5 w-3.5" />
          Tập từng đoạn
        </span>

        <select
          value={loopRange ? String(loopRange.startBar) : 'all'}
          onChange={(e) => handleSegmentSelect(e.target.value)}
          className="rounded-lg border border-border-warm bg-white px-2.5 py-1.5 font-medium text-ink focus:border-teal-brand focus:outline-none"
        >
          <option value="all">Cả bài (không lặp)</option>
          {segments.map((seg) => (
            <option key={seg.start} value={String(seg.start)}>
              Ô {seg.start + 1} – {seg.end + 1}
            </option>
          ))}
        </select>

        <select
          value={barsPerSegment}
          onChange={(e) => {
            const nextSize = Number(e.target.value);
            onChangeBarsPerSegment(nextSize);
            if (loopRange) {
              onChangeLoopRange({
                startBar: loopRange.startBar,
                endBar: Math.min(totalBars - 1, loopRange.startBar + nextSize - 1),
              });
            }
          }}
          className="rounded-lg border border-border-warm bg-white px-2.5 py-1.5 font-medium text-ink focus:border-teal-brand focus:outline-none"
        >
          <option value={2}>2 ô / đoạn</option>
          <option value={4}>4 ô / đoạn</option>
          <option value={8}>8 ô / đoạn</option>
        </select>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={handlePrevSegment}
            className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-border-warm bg-white px-2.5 py-1.5 font-semibold text-ink hover:border-teal-brand/60"
          >
            <ChevronLeft className="h-3.5 w-3.5" />
            Đoạn trước
          </button>
          <button
            type="button"
            onClick={handleNextSegment}
            className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-border-warm bg-white px-2.5 py-1.5 font-semibold text-ink hover:border-teal-brand/60"
          >
            Đoạn sau
            <ChevronRight className="h-3.5 w-3.5" />
          </button>
        </div>

        <span className="text-teal-brand/90">
          {loopRange
            ? `Đang chọn lặp ô ${loopRange.startBar + 1} → ${loopRange.endBar + 1}`
            : 'Bấm vào hợp âm để xem thế bấm tay 6 dây'}
        </span>
      </div>

      {/* Lưới Hợp âm theo phách + Lời bài hát */}
      <div className="rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
        <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
              Hợp âm theo phách
            </h2>

            {/* Chuyển kiểu xem Lưới ô nhịp / Lời & Hợp âm / Tab 6 dây */}
            <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => setViewMode('grid')}
                className={`cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 transition ${
                  viewMode === 'grid' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                <LayoutGrid className="h-3 w-3" />
                Lưới ô nhịp
              </button>
              <button
                type="button"
                onClick={() => setViewMode('lyrics')}
                className={`cursor-pointer inline-flex items-center gap-1 border-l border-border-warm px-2.5 py-1 transition ${
                  viewMode === 'lyrics' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                <AlignLeft className="h-3 w-3" />
                Lời &amp; Hợp âm
              </button>
              <button
                type="button"
                onClick={() => setViewMode('tab')}
                className={`cursor-pointer inline-flex items-center gap-1 border-l border-border-warm px-2.5 py-1 transition ${
                  viewMode === 'tab' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                <Guitar className="h-3 w-3" />
                Tab 6 dây
                {tabNotes.length > 0 && (
                  <span
                    className={`rounded-full px-1.5 text-[10px] font-bold ${
                      viewMode === 'tab'
                        ? 'bg-white/20 text-white'
                        : 'bg-teal-soft text-teal-brand'
                    }`}
                  >
                    {tabNotes.length}
                  </span>
                )}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('follow')}
                className={`cursor-pointer inline-flex items-center gap-1 border-l border-border-warm px-2.5 py-1 transition ${
                  viewMode === 'follow' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                <Activity className="h-3 w-3" />
                Rải theo bản thu
              </button>
            </div>

            <button
              type="button"
              onClick={() => setAutoScroll((v) => !v)}
              title="Tự động cuộn mượt khi ô nhịp / câu hát tiến gần cuối khung nhìn"
              className={`cursor-pointer inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                autoScroll
                  ? 'border-teal-brand/40 bg-teal-soft text-teal-brand'
                  : 'border-border-warm bg-white text-ink-muted hover:bg-cell'
              }`}
            >
              <ArrowDownToLine className="h-3 w-3" />
              {autoScroll ? 'Tự cuộn: Bật' : 'Tự cuộn: Tắt'}
            </button>

            {hasLyrics && lyricsSource && (
              <span className="rounded-full bg-teal-soft px-2.5 py-0.5 text-[11px] font-semibold text-teal-brand">
                Lời: {SOURCE_LABELS[lyricsSource]} ({lyrics.length} câu)
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2 text-[11px]">
            {/* Dịch nhanh thời gian lời (+/- 0.5s) cho bản cover */}
            {canManageLyrics && hasLyrics && onShiftLyrics && (
              <div className="inline-flex items-center overflow-hidden rounded-lg border border-border-warm bg-white font-semibold text-ink">
                <button
                  type="button"
                  disabled={isFetchingLyrics}
                  onClick={() => onShiftLyrics(-0.5, 0)}
                  title="Đẩy toàn bộ lời sớm hơn 0.5 giây"
                  className="cursor-pointer px-2 py-1 hover:bg-cell disabled:opacity-50"
                >
                  -0.5s
                </button>
                <span className="border-x border-border-warm px-2 py-1 text-[10px] font-medium text-ink-muted">
                  Khớp lời
                </span>
                <button
                  type="button"
                  disabled={isFetchingLyrics}
                  onClick={() => onShiftLyrics(0.5, 0)}
                  title="Đẩy toàn bộ lời trễ hơn 0.5 giây"
                  className="cursor-pointer px-2 py-1 hover:bg-cell disabled:opacity-50"
                >
                  +0.5s
                </button>
              </div>
            )}

            {canManageLyrics && onFetchLyrics && !hasLyrics && (
              <button
                type="button"
                disabled={isFetchingLyrics}
                onClick={() => onFetchLyrics({ source: 'auto' })}
                className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-teal-brand px-3 py-1.5 font-semibold text-white transition hover:bg-teal-brand/90 disabled:opacity-60"
              >
                {isFetchingLyrics ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Music2 className="h-3.5 w-3.5" />
                )}
                Tải lời bài hát
              </button>
            )}

            {canManageLyrics && (
              <button
                type="button"
                onClick={() => setShowLyricsTool((v) => !v)}
                className={`cursor-pointer inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-semibold transition ${
                  showLyricsTool
                    ? 'border-teal-brand bg-teal-soft text-teal-brand'
                    : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                }`}
              >
                <Search className="h-3 w-3" />
                {hasLyrics ? 'Tìm / sửa lời' : 'Tìm thủ công'}
              </button>
            )}
          </div>
        </div>

        {/* Khung tìm kiếm / dán lời .lrc tùy chọn */}
        {canManageLyrics && showLyricsTool && (
          <div className="mb-4 space-y-3 rounded-xl border border-teal-brand/25 bg-cell/70 p-4 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="text"
                value={customQuery}
                onChange={(e) => setCustomQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && customQuery.trim()) {
                    onFetchLyrics?.({ query: customQuery.trim(), source: 'lrclib' });
                  }
                }}
                placeholder="Gõ tên bài gọn hơn để tìm LRCLIB (vd: Chân Tình)..."
                className="min-w-[220px] flex-1 rounded-lg border border-border-warm bg-white px-3 py-1.5 text-xs text-ink focus:border-teal-brand focus:outline-none"
              />
              <button
                type="button"
                disabled={isFetchingLyrics}
                onClick={() =>
                  onFetchLyrics?.({
                    query: customQuery.trim() || undefined,
                    source: 'lrclib',
                  })
                }
                className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-nav-dark px-3 py-1.5 font-semibold text-white transition hover:bg-teal-brand disabled:opacity-60"
              >
                {isFetchingLyrics && <Loader2 className="h-3 w-3 animate-spin" />}
                Tìm LRCLIB
              </button>
              <button
                type="button"
                disabled={isFetchingLyrics}
                onClick={() => onFetchLyrics?.({ source: 'youtube' })}
                className="cursor-pointer rounded-lg border border-border-warm bg-white px-3 py-1.5 font-semibold text-ink hover:border-teal-brand/60 disabled:opacity-60"
              >
                Lấy phụ đề YouTube
              </button>
            </div>

            {onSaveCustomLrc && (
              <div className="space-y-1.5 border-t border-border-warm/80 pt-3">
                <label className="block text-[11px] font-semibold text-ink-muted">
                  Hoặc dán <strong>lời bài hát thuần</strong> (không cần mốc giờ — tự chuẩn hóa chữ
                  theo mốc Whisper) hay định dạng <code className="font-mono">.lrc</code>:
                </label>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <textarea
                    rows={3}
                    value={rawLrcInput}
                    onChange={(e) => setRawLrcInput(e.target.value)}
                    placeholder="Dán lời bài hát chuẩn (mỗi câu 1 dòng) hoặc lời .lrc [00:12.50]..."
                    className="flex-1 rounded-lg border border-border-warm bg-white px-3 py-2 font-mono text-[11px] text-ink focus:border-teal-brand focus:outline-none"
                  />
                  <button
                    type="button"
                    disabled={isFetchingLyrics || !rawLrcInput.trim()}
                    onClick={() => {
                      onSaveCustomLrc(rawLrcInput);
                      setRawLrcInput('');
                      setShowLyricsTool(false);
                    }}
                    className="cursor-pointer self-end rounded-lg bg-teal-brand px-3.5 py-2 font-semibold text-white transition hover:bg-teal-brand/90 disabled:opacity-50"
                  >
                    Chuẩn hóa / Lưu lời
                  </button>
                </div>
              </div>
            )}
          </div>
        )}

        {lyricsError && (
          <div className="mb-4 rounded-xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-700">
            {lyricsError}
          </div>
        )}

        {/* Khung cuộn độc lập bên cột phải (hoạt động ổn định ở mọi kích thước / tỷ lệ phóng màn hình) */}
        <div
          ref={scrollContainerRef}
          onScroll={() => setHoveredChord(null)}
          onWheel={() => {
            userScrollPauseUntilRef.current = Date.now() + 4000;
          }}
          onTouchStart={() => {
            userScrollPauseUntilRef.current = Date.now() + 4000;
          }}
          className="max-h-[calc(100vh-300px)] min-h-[380px] overflow-y-auto pr-1.5"
        >
        {/* Chế độ 4: Rải theo bản thu (6 dây chạy ngang 60fps kiểu Follow Along) */}
        {viewMode === 'follow' ? (
          <RightHandHighway
            bars={bars}
            rightHandEvents={rightHandEvents}
            tabNotes={tabNotes}
            tabSource={tabSource}
            capo={capo}
            activeTimeSec={activeTimeSec}
            loopRange={loopRange}
            guitarTone={guitarTone}
            volume={volume}
            practiceAudioUrl={practiceAudioUrl}
            practiceAudioLabel={practiceAudioLabel}
            canRunAi={canManageLyrics}
            isAiEnhancing={isAiEnhancing}
            onRequestAiEnhance={onRequestAiEnhance}
            onSeekTime={onSeekTime}
          />
        ) : /* Chế độ 3: Tab 6 dây chi tiết (Intro / Đệm tỉa / Solo) */
        viewMode === 'tab' ? (
          <GuitarTabView
            bars={bars}
            tabNotes={tabNotes}
            tabSource={tabSource}
            lyrics={lyrics}
            capo={capo}
            activeBarIndex={activeBarIndex}
            activeTimeSec={activeTimeSec}
            loopRange={loopRange}
            guitarTone={guitarTone}
            volume={volume}
            canRunAi={canManageLyrics}
            isAiEnhancing={isAiEnhancing}
            onRequestAiEnhance={onRequestAiEnhance}
            onSeekBar={onSeekBar}
            onSeekTime={onSeekTime}
            onSelectChord={onSelectChord}
          />
        ) : /* Chế độ 1: Lưới ô nhịp kèm lời bài hát đã chia tỷ lệ theo từng ô */
        viewMode === 'grid' ? (
          <div className="grid grid-cols-1 gap-2.5 pb-[42vh] sm:grid-cols-2 xl:grid-cols-3">
            {bars.map((bar) => {
              const beatSlots = Array.from({ length: beatsPerBar }, (_, i) => i + 1);
              const barLyrics = lyricsByBar.get(bar.barIndex) ?? [];
              const isInLoop =
                loopRange !== null &&
                bar.barIndex >= loopRange.startBar &&
                bar.barIndex <= loopRange.endBar;
              const isPlaying = activeBarIndex === bar.barIndex;
              const isPast =
                activeBarIndex !== undefined && bar.barIndex < activeBarIndex && !isInLoop;

              return (
                <div
                  key={bar.barIndex}
                  data-timeline-active={isPlaying ? 'true' : undefined}
                  className={`flex flex-col justify-between overflow-hidden rounded-xl border border-l-[3px] transition ${
                    isPlaying
                      ? 'border-teal-brand border-l-teal-brand bg-teal-soft shadow-sm ring-2 ring-teal-brand/30'
                      : isInLoop
                        ? 'border-teal-brand/50 border-l-teal-brand bg-teal-soft/45'
                        : isPast
                          ? 'border-border-warm/70 border-l-teal-brand/40 bg-cell opacity-45 hover:opacity-95'
                          : 'border-border-warm border-l-teal-brand bg-cell'
                  }`}
                >
                  <div
                    className="grid divide-x divide-border-warm/70"
                    style={{ gridTemplateColumns: `repeat(${beatsPerBar}, minmax(0, 1fr))` }}
                  >
                    {beatSlots.map((beatNum) => {
                      const chordEvent = bar.chords.find((c) => c.beat === beatNum);
                      if (!chordEvent) {
                        return <div key={beatNum} className="min-h-[46px]" />;
                      }
                      const isUpgraded = chordEvent.displayChord !== chordEvent.baseChord;
                      const isChosen = chordEvent.displayChord === selectedChord;

                      return (
                        <button
                          key={beatNum}
                          type="button"
                          onMouseEnter={(e) =>
                            handleChordMouseEnter(chordEvent.displayChord, e.currentTarget)
                          }
                          onMouseLeave={handleChordMouseLeave}
                          onClick={() => {
                            onSelectChord(chordEvent.displayChord, chordEvent.colorNote);
                            onSeekBar?.(bar.barIndex);
                          }}
                          className={`cursor-pointer flex min-h-[46px] flex-col items-start justify-start px-2 py-1.5 text-left transition ${
                            isChosen ? 'bg-teal-brand/10' : 'hover:bg-white/60'
                          }`}
                        >
                          <span
                            className={`text-sm font-extrabold leading-tight ${
                              isUpgraded ? 'text-teal-brand' : 'text-ink'
                            }`}
                          >
                            {chordEvent.displayChord}
                          </span>
                          {isUpgraded && (
                            <span className="mt-0.5 text-[9px] font-medium text-ink-muted line-through">
                              {chordEvent.baseChord}
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {/* Lời bài hát khớp ô nhịp này */}
                  {hasLyrics && (
                    <div
                      onClick={() => onSeekBar?.(bar.barIndex)}
                      className={`border-t border-border-warm/50 px-2.5 py-1.5 text-[11px] leading-snug ${
                        onSeekBar ? 'cursor-pointer' : ''
                      } ${
                        barLyrics.length > 0
                          ? isPlaying
                            ? 'bg-white/65 font-semibold text-ink'
                            : 'bg-white/35 text-ink/90'
                          : 'text-ink-muted/45 italic'
                      }`}
                    >
                      {barLyrics.length > 0 ? (
                        <p className="line-clamp-2" title={barLyrics.join(' / ')}>
                          {barLyrics.join(' · ')}
                        </p>
                      ) : (
                        <span className="text-[10px]">♪ dạo nhạc</span>
                      )}
                    </div>
                  )}

                  {/* Chân ô: số ô nhịp & nhãn đoạn */}
                  <div className="flex items-center justify-between px-2.5 py-1 text-[10px] font-medium text-ink-muted">
                    <span>
                      {bar.barIndex + 1}
                      {bar.section && (
                        <span className="ml-1 uppercase opacity-75">· {bar.section}</span>
                      )}
                    </span>
                    <span className="opacity-65">{formatTime(bar.start)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        ) : /* Chế độ 2: Lời & Hợp âm kiểu Hợp Âm Chuẩn (hợp âm đặt nổi đúng trên từng cụm chữ) */
        hasLyrics ? (
          <div className="space-y-2 pb-[45vh]">
            {canManageLyrics && activeTimeSec !== undefined && onShiftLyrics && (
              <p className="mb-2 text-[11px] text-ink-muted">
                Mẹo cho bản cover: nếu sau đoạn tỉa/dạo thấy lời bị lệch, bấm nút{' '}
                <strong className="text-teal-brand">Neo từ đây</strong> ở câu ca sĩ vừa bắt đầu hát
                để khớp lại phần sau bài hát.
              </p>
            )}
            {lyricSheetRows.map((row, rowIdx) => {
              const isRowActive = row.key === activeLyricKey;
              const isRowPast = activeLyricIdx >= 0 && rowIdx < activeLyricIdx;
              return (
                <div
                  key={row.key}
                  data-timeline-active={isRowActive ? 'true' : undefined}
                  onClick={() => onSeekBar?.(row.firstBarIndex)}
                  className={`group rounded-xl border px-4 py-3 transition ${
                    onSeekBar ? 'cursor-pointer' : ''
                  } ${
                    isRowActive
                      ? 'border-teal-brand bg-teal-soft/75 shadow-xs ring-1 ring-teal-brand/30'
                      : isRowPast
                        ? 'border-border-warm/60 bg-cell/35 opacity-40 hover:opacity-90'
                        : 'border-border-warm/80 bg-cell/50 hover:bg-cell'
                  }`}
                >
                  <div className="flex items-start justify-between gap-3">
                    {/* Các cụm chữ kèm hợp âm nằm ngay phía trên đầu cụm */}
                    <div className="flex flex-wrap items-end gap-x-2.5 gap-y-2">
                      {row.chunks.map((chunk, cIdx) => {
                        const c = chunk.chord;
                        const isUpgraded = c ? c.displayChord !== c.baseChord : false;
                        const isChosen = c ? c.displayChord === selectedChord : false;

                        return (
                          <div key={`${row.key}-${cIdx}`} className="inline-flex flex-col items-start">
                            {c && (
                              <button
                                type="button"
                                onMouseEnter={(e) =>
                                  handleChordMouseEnter(c.displayChord, e.currentTarget)
                                }
                                onMouseLeave={handleChordMouseLeave}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  onSelectChord(c.displayChord, c.colorNote);
                                  onSeekBar?.(c.barIndex);
                                }}
                                className={`cursor-pointer mb-1 rounded-md border px-1.5 py-0.5 text-[11px] font-extrabold leading-none transition ${
                                  isChosen
                                    ? 'border-teal-brand bg-teal-brand text-white'
                                    : isUpgraded
                                      ? 'border-teal-brand/40 bg-white text-teal-brand hover:border-teal-brand'
                                      : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                                }`}
                              >
                                {c.displayChord}
                              </button>
                            )}
                            <span
                              className={`text-sm leading-snug ${
                                isRowActive ? 'font-bold text-ink' : 'font-medium text-ink/90'
                              }`}
                            >
                              {chunk.text}
                            </span>
                          </div>
                        );
                      })}
                    </div>

                    {/* Mốc thời gian + nút Neo khớp từ câu này (khi đang phát bản gốc) */}
                    <div className="flex shrink-0 flex-col items-end gap-1.5">
                      <span className="text-[10px] font-medium text-ink-muted">
                        {formatTime(row.line.start)} · Ô {row.firstBarIndex + 1}
                      </span>

                      {canManageLyrics && activeTimeSec !== undefined && onShiftLyrics && (
                        <button
                          type="button"
                          disabled={isFetchingLyrics}
                          title={`Khớp câu này (${formatTime(row.line.start)}) và các câu sau vào giây đang phát (${formatTime(activeTimeSec)})`}
                          onClick={(e) => {
                            e.stopPropagation();
                            const delta = Number((activeTimeSec - row.line.start).toFixed(2));
                            if (Math.abs(delta) < 0.1) return;
                            if (Math.abs(delta) > 12) {
                              const sign = delta > 0 ? '+' : '';
                              const ok = window.confirm(
                                `Đang phát ở ${formatTime(activeTimeSec)} nhưng câu này ở ${formatTime(row.line.start)} (lệch ${sign}${delta.toFixed(1)}s).\n\nBạn có chắc muốn dịch câu này và toàn bộ các câu sau đi ${sign}${delta.toFixed(1)}s không?`,
                              );
                              if (!ok) return;
                            }
                            onShiftLyrics(delta, row.lineIdx);
                          }}
                          className="cursor-pointer inline-flex items-center gap-1 rounded-md border border-teal-brand/35 bg-white px-2 py-0.5 text-[10px] font-semibold text-teal-brand opacity-80 transition hover:bg-teal-brand hover:text-white group-hover:opacity-100 disabled:opacity-50"
                        >
                          <Anchor className="h-2.5 w-2.5" />
                          Neo từ đây
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border-warm bg-cell/40 px-6 py-10 text-center">
            <Music2 className="h-7 w-7 text-teal-brand/70" />
            <p className="mt-2 text-sm font-semibold text-ink">
              Bài hát này chưa có lời đồng bộ
            </p>
            <p className="mt-1 max-w-md text-xs text-ink-muted">
              Bạn có thể tải tự động từ phụ đề YouTube / kho lời LRCLIB hoặc dán trực tiếp lời định
              dạng .lrc.
            </p>
            {canManageLyrics && onFetchLyrics && (
              <button
                type="button"
                disabled={isFetchingLyrics}
                onClick={() => onFetchLyrics({ source: 'auto' })}
                className="cursor-pointer mt-4 inline-flex items-center gap-1.5 rounded-xl bg-teal-brand px-4 py-2 text-xs font-semibold text-white transition hover:bg-teal-brand/90 disabled:opacity-60"
              >
                {isFetchingLyrics ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <Music2 className="h-3.5 w-3.5" />
                )}
                Tải lời bài hát tự động
              </button>
            )}
          </div>
        )}
        </div>
      </div>

      {/* Tooltip nổi gọn gàng hiển thị thế bấm tay 6 dây khi di chuột vào hợp âm */}
      {hoveredChord && (
        <div
          className="pointer-events-none fixed z-50"
          style={{
            left: hoveredChord.x,
            top: hoveredChord.y,
            transform: hoveredChord.placeBelow ? 'translate(-50%, 0)' : 'translate(-50%, -100%)',
          }}
        >
          <ChordDiagram voicing={getGuitarVoicing(hoveredChord.symbol)} compact />
        </div>
      )}
    </section>
  );
}
