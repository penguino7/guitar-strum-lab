import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Guitar,
  Loader2,
  Play,
  Sparkles,
  Square,
  Volume2,
} from 'lucide-react';
import type { LyricLine, TabNote, TabSource } from '@/types/song';
import { guitarAudio, type GuitarTone } from '@/features/guitar-player';
import type { ColoredBar } from '../engine/harmonyEngine';
import type { LoopRange } from './ChordTimeline';

type TabFilterMode = 'all' | 'instrumental' | 'loop';

interface GuitarTabViewProps {
  bars: ColoredBar[];
  tabNotes: TabNote[];
  tabSource?: TabSource | null;
  lyrics?: LyricLine[];
  capo: number;
  activeBarIndex?: number;
  activeTimeSec?: number;
  loopRange: LoopRange | null;
  guitarTone: GuitarTone;
  volume: number;
  canRunAi?: boolean;
  isAiEnhancing?: boolean;
  onRequestAiEnhance?: () => void;
  onSeekBar?: (barIndex: number) => void;
  onSeekTime?: (sec: number) => void;
  onSelectChord?: (symbol: string, colorNote?: string) => void;
}

const STRING_LABELS = ['e', 'B', 'G', 'D', 'A', 'E'] as const; // dây 1 -> dây 6
const STRING_OPEN_MIDI: Record<number, number> = {
  1: 64,
  2: 59,
  3: 55,
  4: 50,
  5: 45,
  6: 40,
};
const STRING_STROKE_PX = [1, 1, 1.25, 1.5, 1.75, 2] as const;
const STRING_TOP_START = 14;
const STRING_GAP = 18;
const STAFF_HEIGHT = STRING_TOP_START * 2 + STRING_GAP * 5; // 118px

interface DisplayTabNote extends TabNote {
  displayString: number;
  displayFret: number;
  belowCapo: boolean;
  xPct: number;
}

function resolveDisplayPosition(
  note: TabNote,
  capo: number,
  relativeToCapo: boolean,
): { displayString: number; displayFret: number; belowCapo: boolean } {
  if (!relativeToCapo || capo <= 0) {
    return { displayString: note.string, displayFret: note.fret, belowCapo: false };
  }

  const directFret = note.fret - capo;
  if (directFret >= 0 && directFret <= 20) {
    return { displayString: note.string, displayFret: directFret, belowCapo: false };
  }

  // Tìm dây kế cận đánh được cao độ MIDI này sau khi kẹp Capo
  let best: { s: number; f: number } | null = null;
  for (let s = 1; s <= 6; s++) {
    const f = note.midi - (STRING_OPEN_MIDI[s] + capo);
    if (f >= 0 && f <= 20) {
      if (!best || f < best.f) {
        best = { s, f };
      }
    }
  }
  if (best) {
    return { displayString: best.s, displayFret: best.f, belowCapo: false };
  }
  return { displayString: note.string, displayFret: note.fret, belowCapo: true };
}

function formatSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function GuitarTabView({
  bars,
  tabNotes,
  tabSource = null,
  lyrics = [],
  capo,
  activeBarIndex,
  activeTimeSec,
  loopRange,
  guitarTone,
  volume,
  canRunAi = false,
  isAiEnhancing = false,
  onRequestAiEnhance,
  onSeekBar,
  onSeekTime,
  onSelectChord,
}: GuitarTabViewProps) {
  const [filterMode, setFilterMode] = useState<TabFilterMode>('all');
  const [relativeToCapo, setRelativeToCapo] = useState<boolean>(true);
  const [synthSpeed, setSynthSpeed] = useState<number>(0.75);
  const [isSynthPlaying, setIsSynthPlaying] = useState<boolean>(false);
  const [synthTimeSec, setSynthTimeSec] = useState<number | undefined>(undefined);

  // Refs cho bộ phát mẫu Tab 6 dây (chính xác theo Web Audio clock)
  const synthTimerRef = useRef<number | null>(null);
  const synthRafRef = useRef<number | null>(null);
  const synthStoppedRef = useRef<boolean>(true);

  const stopSynth = () => {
    synthStoppedRef.current = true;
    if (synthTimerRef.current !== null) {
      window.clearInterval(synthTimerRef.current);
      synthTimerRef.current = null;
    }
    if (synthRafRef.current !== null) {
      window.cancelAnimationFrame(synthRafRef.current);
      synthRafRef.current = null;
    }
    guitarAudio.stopAll();
    setIsSynthPlaying(false);
    setSynthTimeSec(undefined);
  };

  // Tự dừng synth tab nếu bản thu gốc bắt đầu phát hoặc component unmount
  useEffect(() => {
    if (activeTimeSec !== undefined && isSynthPlaying) {
      stopSynth();
    }
  }, [activeTimeSec, isSynthPlaying]);

  useEffect(() => {
    return () => {
      stopSynth();
    };
  }, []);

  // Nếu user bỏ loopRange khi đang lọc theo loop thì quay về 'all'
  useEffect(() => {
    if (!loopRange && filterMode === 'loop') {
      setFilterMode('all');
    }
  }, [loopRange, filterMode]);

  // Xác định ô nhịp nào có lời hát (để lọc ra các đoạn Intro / Solo / Dạo không lời)
  const sungBarIndices = useMemo(() => {
    const set = new Set<number>();
    if (!lyrics.length) return set;
    for (const bar of bars) {
      for (const line of lyrics) {
        const overlap = Math.min(bar.end, line.end) - Math.max(bar.start, line.start);
        if (overlap > 0.25) {
          set.add(bar.barIndex);
          break;
        }
      }
    }
    return set;
  }, [bars, lyrics]);

  // Gom nốt tab theo từng ô nhịp + quy đổi Capo + chống đè chữ ngang
  const notesByBar = useMemo(() => {
    const map = new Map<number, DisplayTabNote[]>();
    const barByIdx = new Map(bars.map((b) => [b.barIndex, b]));

    for (const note of tabNotes) {
      const bar = barByIdx.get(note.barIndex);
      if (!bar) continue;
      const barDur = Math.max(0.1, bar.end - bar.start);
      const rawPct = ((note.start - bar.start) / barDur) * 100;
      const clampedPct = Math.max(4, Math.min(95, rawPct));
      const pos = resolveDisplayPosition(note, capo, relativeToCapo);

      const list = map.get(note.barIndex) ?? [];
      list.push({
        ...note,
        ...pos,
        xPct: clampedPct,
      });
      map.set(note.barIndex, list);
    }

    // Chống đè số ngăn khi 2 nốt liên tiếp trên cùng 1 dây quá sát nhau
    for (const [, list] of map) {
      list.sort((a, b) => a.start - b.start || a.displayString - b.displayString);
      const lastXByString = new Map<number, number>();
      for (const item of list) {
        const prevX = lastXByString.get(item.displayString);
        if (prevX !== undefined && item.xPct - prevX < 6.2) {
          item.xPct = Math.min(96.5, prevX + 6.2);
        }
        lastXByString.set(item.displayString, item.xPct);
      }
    }

    return map;
  }, [bars, tabNotes, capo, relativeToCapo]);

  const instrumentalCount = useMemo(
    () =>
      bars.filter(
        (b) =>
          (notesByBar.get(b.barIndex)?.length ?? 0) > 0 &&
          (b.section === 'intro' ||
            b.section === 'outro' ||
            b.section === 'bridge' ||
            !sungBarIndices.has(b.barIndex)),
      ).length,
    [bars, notesByBar, sungBarIndices],
  );

  // Danh sách các ô nhịp hiển thị theo bộ lọc
  const visibleBars = useMemo(() => {
    if (filterMode === 'loop' && loopRange) {
      return bars.filter(
        (b) => b.barIndex >= loopRange.startBar && b.barIndex <= loopRange.endBar,
      );
    }
    if (filterMode === 'instrumental') {
      return bars.filter(
        (b) =>
          (notesByBar.get(b.barIndex)?.length ?? 0) > 0 &&
          (b.section === 'intro' ||
            b.section === 'outro' ||
            b.section === 'bridge' ||
            !sungBarIndices.has(b.barIndex)),
      );
    }
    return bars;
  }, [bars, filterMode, loopRange, notesByBar, sungBarIndices]);

  // Chia thành từng dòng khuông nhạc 2 ô nhịp/dòng (kiểu Songsterr)
  const barRows = useMemo(() => {
    const rows: ColoredBar[][] = [];
    for (let i = 0; i < visibleBars.length; i += 2) {
      rows.push(visibleBars.slice(i, i + 2));
    }
    return rows;
  }, [visibleBars]);

  // Chọn đoạn sẽ phát khi bấm "Nghe Tab đoạn này"
  const synthTargetBars = useMemo(() => {
    if (loopRange) {
      return bars.filter(
        (b) => b.barIndex >= loopRange.startBar && b.barIndex <= loopRange.endBar,
      );
    }
    if (visibleBars.length > 0) {
      // Nếu chưa chọn Loop, phát 4 ô đầu của danh sách đang xem (vd Intro) để nghe thử gọn gàng
      const startFrom =
        activeBarIndex !== undefined
          ? Math.max(0, visibleBars.findIndex((b) => b.barIndex === activeBarIndex))
          : 0;
      return visibleBars.slice(startFrom, startFrom + 4);
    }
    return [];
  }, [bars, loopRange, visibleBars, activeBarIndex]);

  const handleToggleSynthPlayback = async () => {
    if (isSynthPlaying) {
      stopSynth();
      return;
    }
    if (synthTargetBars.length === 0) return;

    const rangeStart = synthTargetBars[0].start;
    const rangeEnd = synthTargetBars[synthTargetBars.length - 1].end;
    const targetNotes = tabNotes
      .filter((n) => n.start >= rangeStart - 0.03 && n.start < rangeEnd)
      .sort((a, b) => a.start - b.start);

    if (targetNotes.length === 0) return;

    guitarAudio.setTone(guitarTone);
    guitarAudio.setVolume(volume / 100);
    await guitarAudio.ensureLoaded(guitarTone);

    const ctx = guitarAudio.getContext();
    const rate = synthSpeed;
    const segDurReal = Math.max(0.4, (rangeEnd - rangeStart) / rate);
    const shouldLoop = Boolean(loopRange);

    synthStoppedRef.current = false;
    setIsSynthPlaying(true);

    let cycleStartCtx = ctx.currentTime + 0.06;
    let nextNoteIdx = 0;

    const scheduleAhead = () => {
      if (synthStoppedRef.current) return;
      const now = ctx.currentTime;
      const horizon = now + 0.18;

      while (nextNoteIdx < targetNotes.length) {
        const note = targetNotes[nextNoteIdx];
        const noteCtxTime = cycleStartCtx + Math.max(0, note.start - rangeStart) / rate;
        if (noteCtxTime > horizon) break;

        const dur = Math.max(0.28, (note.end - note.start) / rate);
        guitarAudio.playTabNote(note.string, note.midi, noteCtxTime, note.velocity, dur);
        nextNoteIdx++;
      }

      if (nextNoteIdx >= targetNotes.length && now >= cycleStartCtx + segDurReal - 0.05) {
        if (shouldLoop) {
          cycleStartCtx += segDurReal;
          nextNoteIdx = 0;
        } else if (now >= cycleStartCtx + segDurReal + 0.15) {
          stopSynth();
        }
      }
    };

    const tickVisual = () => {
      if (synthStoppedRef.current) return;
      const elapsedReal = Math.max(0, ctx.currentTime - cycleStartCtx);
      const songSec = rangeStart + elapsedReal * rate;
      if (songSec <= rangeEnd) {
        setSynthTimeSec(songSec);
      } else if (!shouldLoop) {
        stopSynth();
        return;
      }
      synthRafRef.current = window.requestAnimationFrame(tickVisual);
    };

    scheduleAhead();
    synthTimerRef.current = window.setInterval(scheduleAhead, 45);
    synthRafRef.current = window.requestAnimationFrame(tickVisual);
  };

  const handleClickTabNote = async (note: DisplayTabNote) => {
    guitarAudio.setTone(guitarTone);
    guitarAudio.setVolume(volume / 100);
    await guitarAudio.ensureLoaded(guitarTone);
    guitarAudio.playTabNote(note.displayString, note.midi, undefined, Math.max(0.65, note.velocity), 1.3);
    if (onSeekTime && activeTimeSec !== undefined) {
      onSeekTime(note.start);
    }
  };

  // Trạng thái trống khi bài chưa được bóc tab 6 dây
  if (tabNotes.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-teal-brand/35 bg-teal-soft/35 p-6 text-center">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-soft text-teal-brand">
          <Guitar className="h-5 w-5" />
        </div>
        <h3 className="mt-3 text-sm font-bold text-ink">Chưa có Tab 6 dây cho bài hát này</h3>
        <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-ink-muted">
          Bấm nút bên dưới để AI chạy <strong>Demucs 6-stem</strong> tách riêng tiếng Guitar +{' '}
          <strong>Basic Pitch &amp; Viterbi</strong> bóc chi tiết từng nốt tỉa Intro, đệm đàn và Solo lên
          6 dây đàn.
        </p>
        {canRunAi && onRequestAiEnhance ? (
          <button
            type="button"
            disabled={isAiEnhancing}
            onClick={onRequestAiEnhance}
            className="cursor-pointer mt-4 inline-flex items-center gap-1.5 rounded-xl bg-teal-brand px-4 py-2 text-xs font-bold text-white shadow-xs transition hover:bg-teal-brand/90 disabled:opacity-60"
          >
            {isAiEnhancing ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <Sparkles className="h-3.5 w-3.5" />
            )}
            {isAiEnhancing ? 'Đang chạy AI GPU...' : 'Bóc Tab 6 dây bằng AI GPU'}
          </button>
        ) : (
          <p className="mt-3 text-[11px] text-ink-muted">
            Hãy phân tích 1 bài YouTube hoặc file nhạc của bạn để dùng tính năng bóc Tab AI GPU.
          </p>
        )}
      </div>
    );
  }

  const effectiveTimeSec = activeTimeSec ?? synthTimeSec;
  const effectiveActiveBarIndex =
    effectiveTimeSec !== undefined
      ? bars.find((b) => effectiveTimeSec >= b.start && effectiveTimeSec < b.end)?.barIndex ??
        activeBarIndex
      : activeBarIndex;

  return (
    <div className="space-y-3">
      {/* Banner báo rõ nguồn bóc Tab: Guitar thật vs Chuyển soạn từ Piano / Nhạc nền */}
      {tabSource && (
        <div
          className={`flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-[11px] ${
            tabSource === 'guitar'
              ? 'border-teal-brand/30 bg-teal-soft/55 text-teal-900'
              : 'border-amber-300/80 bg-amber-50/90 text-amber-900'
          }`}
        >
          <span className="font-bold">
            {tabSource === 'guitar'
              ? 'Nguồn Tab: Tiếng Guitar thật (tách bởi Demucs 6-stem)'
              : 'Nguồn Tab: Chuyển soạn từ Piano / Nhạc nền (bài gốc không có Guitar rõ)'}
          </span>
          <span className="opacity-85">
            {tabSource === 'guitar'
              ? 'Bám sát cách tỉa & quạt của bản thu'
              : 'AI đã rút gọn về bass + giai điệu chính để bạn tham khảo Intro/Solo'}
          </span>
        </div>
      )}

      {/* Thanh công cụ Tab 6 dây: Lọc Intro/Solo + Capo + Nghe mẫu 35-sample 50%/75%/100% */}
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border-warm bg-cell/75 px-3 py-2 text-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => setFilterMode('all')}
              className={`cursor-pointer px-2.5 py-1 transition ${
                filterMode === 'all' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
              }`}
            >
              Cả bài ({bars.length} ô)
            </button>
            <button
              type="button"
              onClick={() => setFilterMode('instrumental')}
              className={`cursor-pointer border-l border-border-warm px-2.5 py-1 transition ${
                filterMode === 'instrumental'
                  ? 'bg-teal-brand text-white'
                  : 'text-ink hover:bg-cell'
              }`}
            >
              Intro / Solo / Dạo ({instrumentalCount} ô)
            </button>
            {loopRange && (
              <button
                type="button"
                onClick={() => setFilterMode('loop')}
                className={`cursor-pointer border-l border-border-warm px-2.5 py-1 transition ${
                  filterMode === 'loop' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                Đoạn Loop (Ô {loopRange.startBar + 1}–{loopRange.endBar + 1})
              </button>
            )}
          </div>

          {capo > 0 && (
            <button
              type="button"
              onClick={() => setRelativeToCapo((v) => !v)}
              title="Chuyển đổi hiển thị số ngăn tính từ Capo hoặc ngăn gốc"
              className={`cursor-pointer rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition ${
                relativeToCapo
                  ? 'border-teal-brand/40 bg-teal-soft text-teal-brand'
                  : 'border-border-warm bg-white text-ink-muted hover:bg-cell'
              }`}
            >
              {relativeToCapo ? `Số ngăn theo Capo ${capo}` : 'Số ngăn tông gốc (Capo 0)'}
            </button>
          )}
        </div>

        {/* Nghe mẫu Tab bằng 35 sample đàn guitar thật */}
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => void handleToggleSynthPlayback()}
            className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[11px] font-bold transition ${
              isSynthPlaying
                ? 'bg-rose-600 text-white hover:bg-rose-700'
                : 'bg-nav-dark text-white hover:bg-teal-brand'
            }`}
          >
            {isSynthPlaying ? (
              <>
                <Square className="h-3 w-3 fill-current" />
                Dừng nghe Tab
              </>
            ) : (
              <>
                <Play className="h-3 w-3 fill-current" />
                {loopRange
                  ? `Nghe Tab ô ${loopRange.startBar + 1}–${loopRange.endBar + 1}`
                  : 'Nghe thử Tab'}
              </>
            )}
          </button>

          <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white text-[11px] font-semibold">
            {[0.5, 0.75, 1].map((rate, i) => (
              <button
                key={rate}
                type="button"
                onClick={() => {
                  setSynthSpeed(rate);
                  if (isSynthPlaying) stopSynth();
                }}
                className={`cursor-pointer px-2 py-1 transition ${
                  i > 0 ? 'border-l border-border-warm' : ''
                } ${synthSpeed === rate ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
              >
                {Math.round(rate * 100)}%
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Chú thích kỹ thuật gọn */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-1 text-[11px] text-ink-muted">
        <div className="flex flex-wrap items-center gap-3">
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm border border-border-warm bg-white" />
            Tỉa đơn (pluck)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="inline-block h-2.5 w-2.5 rounded-sm bg-amber-100 border border-amber-400" />
            Móc đôi (pinch)
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="font-bold text-teal-brand">↓ / ↑</span>
            Quạt xuống / lên
          </span>
        </div>
        <span className="inline-flex items-center gap-1">
          <Volume2 className="h-3 w-3 text-teal-brand" />
          Bấm vào từng số ngăn để nghe tiếng dây đàn · Bấm tiêu đề ô để tua nhạc
        </span>
      </div>

      {/* Các dòng khuông Tab 6 dây (2 ô nhịp / dòng) */}
      <div className="space-y-3 pb-[40vh]">
        {barRows.map((rowBars) => {
          const rowHasActive = rowBars.some((b) => b.barIndex === effectiveActiveBarIndex);

          return (
            <div
              key={rowBars[0].barIndex}
              data-timeline-active={rowHasActive ? 'true' : undefined}
              className={`rounded-xl border bg-white/90 px-2.5 py-2.5 transition ${
                rowHasActive
                  ? 'border-teal-brand/70 shadow-sm ring-1 ring-teal-brand/20'
                  : 'border-border-warm/90'
              }`}
            >
              <div className="flex items-stretch">
                {/* Cột tên 6 dây e B G D A E cố định bên trái mỗi dòng */}
                <div className="flex w-6 shrink-0 flex-col pt-7">
                  <div className="relative" style={{ height: STAFF_HEIGHT }}>
                    {STRING_LABELS.map((label, idx) => (
                      <span
                        key={label}
                        style={{ top: STRING_TOP_START + idx * STRING_GAP - 7 }}
                        className="absolute left-0.5 text-[10px] font-extrabold leading-none text-ink-muted select-none"
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                </div>

                {/* Lưới 1–2 ô nhịp nằm cạnh nhau */}
                <div className="grid flex-1 grid-cols-1 gap-y-3 sm:grid-cols-2">
                  {rowBars.map((bar, localIdx) => {
                    const barNotes = notesByBar.get(bar.barIndex) ?? [];
                    const isBarActive = bar.barIndex === effectiveActiveBarIndex;
                    const isInLoop =
                      loopRange !== null &&
                      bar.barIndex >= loopRange.startBar &&
                      bar.barIndex <= loopRange.endBar;
                    const isInstrumental =
                      bar.section === 'intro' ||
                      bar.section === 'outro' ||
                      bar.section === 'bridge' ||
                      !sungBarIndices.has(bar.barIndex);

                    const barDur = Math.max(0.1, bar.end - bar.start);
                    const playheadPct =
                      isBarActive && effectiveTimeSec !== undefined
                        ? Math.max(0, Math.min(100, ((effectiveTimeSec - bar.start) / barDur) * 100))
                        : null;

                    // Gom mũi tên quạt (strum-down / strum-up) tránh vẽ lặp cho từng dây
                    const strumMarkers: Array<{ xPct: number; dir: 'down' | 'up' }> = [];
                    for (const n of barNotes) {
                      if (n.technique === 'strum-down' || n.technique === 'strum-up') {
                        const dir = n.technique === 'strum-down' ? 'down' : 'up';
                        const prev = strumMarkers[strumMarkers.length - 1];
                        if (!prev || Math.abs(prev.xPct - n.xPct) > 4.5) {
                          strumMarkers.push({ xPct: n.xPct, dir });
                        }
                      }
                    }

                    const mainChord = bar.chords[0];

                    return (
                      <div
                        key={bar.barIndex}
                        className={`relative px-2 ${
                          localIdx > 0 ? 'sm:border-l sm:border-border-warm' : ''
                        } ${isInLoop ? 'bg-teal-soft/25 rounded-lg' : ''}`}
                      >
                        {/* Header ô nhịp: Số ô + Hợp âm + Section + Thời gian */}
                        <div className="mb-1 flex h-6 items-center justify-between gap-1.5">
                          <div className="flex min-w-0 items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => onSeekBar?.(bar.barIndex)}
                              title="Tua bản nhạc đến đầu ô nhịp này"
                              className={`cursor-pointer rounded px-1.5 py-0.5 text-[10px] font-bold transition ${
                                isBarActive
                                  ? 'bg-teal-brand text-white'
                                  : 'bg-cell text-ink-muted hover:bg-teal-soft hover:text-teal-brand'
                              }`}
                            >
                              Ô {bar.barIndex + 1}
                            </button>

                            {mainChord && (
                              <button
                                type="button"
                                onClick={() =>
                                  onSelectChord?.(mainChord.displayChord, mainChord.colorNote)
                                }
                                className="cursor-pointer text-xs font-extrabold text-ink hover:text-teal-brand"
                              >
                                {bar.chords.map((c) => c.displayChord).join(' · ')}
                              </button>
                            )}

                            {isInstrumental && (
                              <span className="truncate rounded-full bg-amber-100/90 px-1.5 py-0.5 text-[9px] font-bold uppercase tracking-wide text-amber-800">
                                {bar.section === 'intro'
                                  ? 'Intro'
                                  : bar.section === 'outro'
                                    ? 'Outro'
                                    : 'Dạo / Solo'}
                              </span>
                            )}
                          </div>

                          <span className="shrink-0 text-[10px] font-medium text-ink-muted">
                            {formatSec(bar.start)}
                          </span>
                        </div>

                        {/* Khuông 6 dây đàn của ô nhịp */}
                        <div
                          className="relative w-full select-none rounded-md border-x border-border-warm/80 bg-[#fcfaf4]"
                          style={{ height: STAFF_HEIGHT }}
                        >
                          {/* Vạch phách mờ bên trong ô nhịp */}
                          {[25, 50, 75].map((pct) => (
                            <div
                              key={pct}
                              style={{ left: `${pct}%` }}
                              className="pointer-events-none absolute top-2 bottom-2 w-px bg-border-warm/45"
                            />
                          ))}

                          {/* 6 dây đàn ngang (độ dày tăng dần từ dây 1 -> dây 6) */}
                          {STRING_STROKE_PX.map((px, idx) => (
                            <div
                              key={idx}
                              style={{
                                top: STRING_TOP_START + idx * STRING_GAP,
                                height: px,
                              }}
                              className="pointer-events-none absolute right-0 left-0 bg-[#b8ab96]"
                            />
                          ))}

                          {/* Ký hiệu mũi tên quạt ↓ / ↑ phía trên khuông */}
                          {strumMarkers.map((m, idx) => (
                            <span
                              key={idx}
                              style={{ left: `${m.xPct}%` }}
                              className={`pointer-events-none absolute top-0 -translate-x-1/2 text-[10px] font-black leading-none ${
                                m.dir === 'down' ? 'text-teal-brand' : 'text-amber-600'
                              }`}
                            >
                              {m.dir === 'down' ? '↓' : '↑'}
                            </span>
                          ))}

                          {/* Kim chạy thời gian thực 60fps */}
                          {playheadPct !== null && (
                            <div
                              style={{ left: `${playheadPct}%` }}
                              className="pointer-events-none absolute top-1 bottom-1 z-20 w-[2px] -translate-x-1/2 rounded-full bg-teal-brand shadow-[0_0_8px_rgba(15,118,110,0.55)]"
                            />
                          )}

                          {/* Các số ngăn bấm đặt đúng dây & đúng thời điểm */}
                          {barNotes.length === 0 ? (
                            <span className="pointer-events-none absolute inset-0 flex items-center justify-center text-[10px] italic text-ink-muted/65">
                              — nghỉ / ngân —
                            </span>
                          ) : (
                            barNotes.map((note, idx) => {
                              const isNoteActive =
                                effectiveTimeSec !== undefined &&
                                effectiveTimeSec >= note.start - 0.04 &&
                                effectiveTimeSec <= Math.min(note.end + 0.05, note.start + 0.45);
                              const topPx =
                                STRING_TOP_START + (note.displayString - 1) * STRING_GAP;

                              const styleClass = isNoteActive
                                ? 'z-30 scale-115 border-teal-brand bg-teal-brand text-white shadow-sm'
                                : note.belowCapo
                                  ? 'z-10 border-dashed border-border-warm bg-[#f4efe4] text-ink-muted/70'
                                  : note.technique === 'pinch'
                                    ? 'z-10 border-amber-400/80 bg-amber-50 text-amber-900 hover:border-teal-brand hover:bg-teal-soft'
                                    : note.technique === 'strum-down' ||
                                        note.technique === 'strum-up'
                                      ? 'z-10 border-teal-brand/35 bg-[#eef8f8] text-teal-900 hover:border-teal-brand'
                                      : 'z-10 border-border-warm bg-white text-ink hover:border-teal-brand hover:bg-teal-soft';

                              return (
                                <button
                                  key={`${note.start}-${note.midi}-${idx}`}
                                  type="button"
                                  onClick={() => void handleClickTabNote(note)}
                                  style={{ left: `${note.xPct}%`, top: topPx }}
                                  title={`Dây ${note.displayString} (${STRING_LABELS[note.displayString - 1]}) · Ngăn ${note.displayFret}${
                                    note.belowCapo ? ` (nốt trầm hơn Capo ${capo})` : ''
                                  } · ${note.technique} · Bấm để nghe`}
                                  className={`cursor-pointer absolute -translate-x-1/2 -translate-y-1/2 min-w-[18px] rounded px-1 py-[1px] text-center font-mono text-[11px] font-extrabold leading-none border transition-transform ${styleClass}`}
                                >
                                  {note.displayFret}
                                </button>
                              );
                            })
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          );
        })}

        {barRows.length === 0 && (
          <div className="rounded-xl border border-border-warm bg-cell/50 p-6 text-center text-xs text-ink-muted">
            Không có ô nhịp nào khớp bộ lọc hiện tại. Hãy chọn <strong>Cả bài</strong> để xem toàn bộ
            tab 6 dây.
          </div>
        )}
      </div>
    </div>
  );
}
