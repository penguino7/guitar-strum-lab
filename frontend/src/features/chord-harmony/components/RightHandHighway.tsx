import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Guitar,
  Headphones,
  Loader2,
  Play,
  Repeat,
  Sparkles,
  Square,
  Volume2,
} from 'lucide-react';
import type { RightHandEvent, TabNote, TabSource } from '@/types/song';
import { guitarAudio, type GuitarTone } from '@/features/guitar-player';
import type { ColoredBar } from '../engine/harmonyEngine';
import type { LoopRange } from './ChordTimeline';

interface RightHandHighwayProps {
  bars: ColoredBar[];
  rightHandEvents?: RightHandEvent[];
  tabNotes?: TabNote[];
  tabSource?: TabSource | null;
  capo: number;
  activeTimeSec?: number;
  loopRange: LoopRange | null;
  guitarTone: GuitarTone;
  volume: number;
  /** URL file guitar.mp3 hoặc bản gốc để nghe trực tiếp trong chế độ Rải theo bản thu */
  practiceAudioUrl?: string;
  practiceAudioLabel?: string;
  canRunAi?: boolean;
  isAiEnhancing?: boolean;
  onRequestAiEnhance?: () => void;
  onSeekTime?: (sec: number) => void;
}

const STRING_META = [
  { num: 1, name: 'e', stroke: 1, isBass: false },
  { num: 2, name: 'B', stroke: 1.15, isBass: false },
  { num: 3, name: 'G', stroke: 1.35, isBass: false },
  { num: 4, name: 'D', stroke: 1.6, isBass: true },
  { num: 5, name: 'A', stroke: 1.85, isBass: true },
  { num: 6, name: 'E', stroke: 2.1, isBass: true },
] as const;

const OPEN_MIDI: Record<number, number> = {
  1: 64,
  2: 59,
  3: 55,
  4: 50,
  5: 45,
  6: 40,
};

const HIT_LINE_PCT = 14;
const TOP_PAD = 32;
const STRING_GAP = 27;
const HIGHWAY_HEIGHT = TOP_PAD + STRING_GAP * 5 + 24; // 191px

function deriveEventsFromTabNotes(tabNotes: TabNote[]): RightHandEvent[] {
  if (tabNotes.length === 0) return [];
  const sorted = [...tabNotes].sort((a, b) => a.start - b.start || b.string - a.string);
  const groups: TabNote[][] = [];
  for (const n of sorted) {
    const last = groups[groups.length - 1];
    if (last && n.start - last[0].start <= 0.055) {
      last.push(n);
    } else {
      groups.push([n]);
    }
  }

  return groups.map((grp) => {
    const byStr = new Map<number, TabNote>();
    for (const n of grp) {
      const prev = byStr.get(n.string);
      if (!prev || n.velocity > prev.velocity) byStr.set(n.string, n);
    }
    const picked = Array.from(byStr.values()).sort((a, b) => b.string - a.string);
    const starts = picked.map((x) => x.start);
    const dt = Math.max(...starts) - Math.min(...starts);
    let tech: RightHandEvent['technique'] = 'pluck';
    if (picked.length >= 3 && dt >= 0.018) {
      const byTime = [...picked].sort((a, b) => a.start - b.start);
      const isAsc = byTime[0].midi < byTime[byTime.length - 1].midi;
      const isDesc = byTime[0].midi > byTime[byTime.length - 1].midi;
      if (isAsc) tech = 'strum-down';
      else if (isDesc) tech = 'strum-up';
      else tech = 'pinch';
    } else if (picked.length >= 2) {
      tech = 'pinch';
    }
    const avgVel = picked.reduce((s, x) => s + x.velocity, 0) / picked.length;
    return {
      start: Math.min(...starts),
      end: Math.max(...picked.map((x) => x.end)),
      barIndex: picked[0].barIndex,
      technique: tech,
      strings: picked.map((x) => x.string),
      frets: picked.map((x) => x.fret),
      velocity: avgVel,
      confidence: Math.min(0.95, Math.max(0.3, avgVel)),
    };
  });
}

function formatCallout(ev: RightHandEvent | undefined, capo: number, showFret: boolean): {
  title: string;
  tone: 'neutral' | 'teal' | 'amber' | 'rose';
} {
  if (!ev) {
    return { title: 'Đang ngân / chờ nốt tiếp theo...', tone: 'neutral' };
  }
  if (ev.technique === 'slap') {
    return { title: 'ĐẬP CHÁT (X)', tone: 'rose' };
  }
  if (ev.technique === 'strum-down') {
    return { title: 'QUẠT XUỐNG ↓', tone: 'teal' };
  }
  if (ev.technique === 'strum-up') {
    return { title: 'QUẠT LÊN ↑', tone: 'amber' };
  }
  if (ev.technique === 'pinch') {
    const list = ev.strings.join(' + ');
    return { title: `MÓC ĐÔI DÂY ${list}`, tone: 'amber' };
  }
  const s = ev.strings[0];
  const meta = STRING_META[s - 1];
  const rawFret = ev.frets[0];
  const adjFret =
    rawFret !== undefined ? (capo > 0 && rawFret >= capo ? rawFret - capo : rawFret) : undefined;
  const fretText = showFret && adjFret !== undefined ? ` · NGĂN ${adjFret}` : '';
  return {
    title: `GẢY DÂY ${s}${meta ? ` (${meta.name})` : ''}${fretText}`,
    tone: meta?.isBass ? 'amber' : 'teal',
  };
}

function formatSec(sec: number): string {
  const safe = Math.max(0, Math.floor(sec));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

type DetailLevel = 'easy' | 'balanced' | 'detailed';

const DETAIL_MIN_CONFIDENCE: Record<DetailLevel, number> = {
  easy: 0.62,
  balanced: 0.42,
  detailed: 0.0,
};

export function RightHandHighway({
  bars,
  rightHandEvents,
  tabNotes = [],
  tabSource = null,
  capo,
  activeTimeSec,
  loopRange,
  guitarTone,
  volume,
  practiceAudioUrl,
  practiceAudioLabel = 'Tiếng Guitar bản thu',
  canRunAi = false,
  isAiEnhancing = false,
  onRequestAiEnhance,
  onSeekTime,
}: RightHandHighwayProps) {
  const [lookaheadSec, setLookaheadSec] = useState<number>(3.0);
  const [labelMode, setLabelMode] = useState<'string' | 'fret'>('string');
  const [detailLevel, setDetailLevel] = useState<DetailLevel>('balanced');
  const [localSpeed, setLocalSpeed] = useState<number>(0.75);
  const [localSource, setLocalSource] = useState<'audio' | 'synth'>(
    practiceAudioUrl ? 'audio' : 'synth',
  );
  const [isLocalPlaying, setIsLocalPlaying] = useState<boolean>(false);
  const [localTimeSec, setLocalTimeSec] = useState<number | undefined>(undefined);

  const localAudioRef = useRef<HTMLAudioElement | null>(null);
  const rafRef = useRef<number | null>(null);
  const synthTimerRef = useRef<number | null>(null);
  const synthStoppedRef = useRef<boolean>(true);

  const allEvents = useMemo(() => {
    if (rightHandEvents && rightHandEvents.length > 0) return rightHandEvents;
    return deriveEventsFromTabNotes(tabNotes);
  }, [rightHandEvents, tabNotes]);

  const events = useMemo(() => {
    const minConf = DETAIL_MIN_CONFIDENCE[detailLevel];
    if (minConf <= 0) return allEvents;
    const filtered = allEvents.filter((e) => (e.confidence ?? 0.75) >= minConf);
    return filtered.length > 0 ? filtered : allEvents;
  }, [allEvents, detailLevel]);

  const stopLocalPlayback = () => {
    synthStoppedRef.current = true;
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (synthTimerRef.current !== null) {
      window.clearInterval(synthTimerRef.current);
      synthTimerRef.current = null;
    }
    if (localAudioRef.current && !localAudioRef.current.paused) {
      localAudioRef.current.pause();
    }
    guitarAudio.stopAll();
    setIsLocalPlaying(false);
  };

  // Nếu trình phát chính phía trên bắt đầu chạy, tự dừng trình phát nội bộ
  useEffect(() => {
    if (activeTimeSec !== undefined && isLocalPlaying) {
      stopLocalPlayback();
    }
  }, [activeTimeSec, isLocalPlaying]);

  useEffect(() => {
    return () => {
      stopLocalPlayback();
    };
  }, []);

  // Khoảng thời gian mặc định để xem & lặp
  const targetRange = useMemo(() => {
    if (bars.length === 0) return { start: 0, end: 10 };
    if (loopRange) {
      const sBar = bars[loopRange.startBar] ?? bars[0];
      const eBar = bars[loopRange.endBar] ?? bars[bars.length - 1];
      return { start: sBar.start, end: eBar.end };
    }
    return { start: bars[0].start, end: bars[bars.length - 1].end };
  }, [bars, loopRange]);

  const handleToggleLocalPlay = async () => {
    if (isLocalPlaying) {
      stopLocalPlayback();
      return;
    }
    if (events.length === 0) return;

    // 1. Chế độ phát file audio Guitar gốc trực tiếp (có chỉnh tốc độ 50% / 75% / 100% + Loop đoạn)
    if (localSource === 'audio' && practiceAudioUrl && localAudioRef.current) {
      const el = localAudioRef.current;
      el.playbackRate = localSpeed;
      const startAt =
        localTimeSec !== undefined &&
        localTimeSec >= targetRange.start &&
        localTimeSec < targetRange.end - 0.15
          ? localTimeSec
          : targetRange.start;
      el.currentTime = startAt;
      try {
        await el.play();
      } catch {
        return;
      }
      setIsLocalPlaying(true);

      const tickAudio = () => {
        if (!localAudioRef.current || localAudioRef.current.paused) {
          setIsLocalPlaying(false);
          return;
        }
        const now = localAudioRef.current.currentTime;
        if (loopRange && (now < targetRange.start - 0.05 || now >= targetRange.end)) {
          localAudioRef.current.currentTime = targetRange.start;
        } else if (!loopRange && now >= targetRange.end) {
          stopLocalPlayback();
          return;
        }
        setLocalTimeSec(localAudioRef.current.currentTime);
        rafRef.current = window.requestAnimationFrame(tickAudio);
      };
      rafRef.current = window.requestAnimationFrame(tickAudio);
      return;
    }

    // 2. Chế độ phát đàn mẫu 35-sample (nghe cực rõ từng dây gảy ở 50% / 75% / 100%)
    const rangeStart = targetRange.start;
    const rangeEnd = loopRange
      ? targetRange.end
      : Math.min(targetRange.end, rangeStart + 18); // nếu chưa chọn Loop, nghe thử 18s đầu
    const segEvents = events.filter((e) => e.start >= rangeStart - 0.02 && e.start < rangeEnd);
    if (segEvents.length === 0) return;

    guitarAudio.setTone(guitarTone);
    guitarAudio.setVolume(volume / 100);
    await guitarAudio.ensureLoaded(guitarTone);

    const ctx = guitarAudio.getContext();
    const rate = localSpeed;
    const segDurReal = Math.max(0.5, (rangeEnd - rangeStart) / rate);
    const shouldLoop = Boolean(loopRange);

    synthStoppedRef.current = false;
    setIsLocalPlaying(true);

    let cycleStartCtx = ctx.currentTime + 0.06;
    let nextIdx = 0;

    const schedule = () => {
      if (synthStoppedRef.current) return;
      const now = ctx.currentTime;
      const horizon = now + 0.18;

      while (nextIdx < segEvents.length) {
        const ev = segEvents[nextIdx];
        const when = cycleStartCtx + Math.max(0, ev.start - rangeStart) / rate;
        if (when > horizon) break;

        if (ev.technique === 'slap') {
          guitarAudio.playAction('X', [null, null, null, null, null, null], 6, when, 0.25);
        } else {
          const strumGap =
            ev.technique === 'strum-down' || ev.technique === 'strum-up' ? 0.014 : 0.004;
          const orderedStrings =
            ev.technique === 'strum-up'
              ? [...ev.strings].reverse()
              : ev.strings;
          const orderedFrets =
            ev.technique === 'strum-up'
              ? [...ev.frets].reverse()
              : ev.frets;

          orderedStrings.forEach((s, i) => {
            const fret = orderedFrets[i] ?? 0;
            const midi = (OPEN_MIDI[s] ?? 55) + fret;
            guitarAudio.playTabNote(s, midi, when + i * strumGap, Math.max(0.55, ev.velocity), 1.2 / rate);
          });
        }
        nextIdx++;
      }

      if (nextIdx >= segEvents.length && now >= cycleStartCtx + segDurReal - 0.05) {
        if (shouldLoop) {
          cycleStartCtx += segDurReal;
          nextIdx = 0;
        } else if (now >= cycleStartCtx + segDurReal + 0.12) {
          stopLocalPlayback();
        }
      }
    };

    const tickVisual = () => {
      if (synthStoppedRef.current) return;
      const elapsed = Math.max(0, ctx.currentTime - cycleStartCtx);
      const songSec = rangeStart + elapsed * rate;
      if (songSec <= rangeEnd) {
        setLocalTimeSec(songSec);
      } else if (!shouldLoop) {
        stopLocalPlayback();
        return;
      }
      rafRef.current = window.requestAnimationFrame(tickVisual);
    };

    schedule();
    synthTimerRef.current = window.setInterval(schedule, 45);
    rafRef.current = window.requestAnimationFrame(tickVisual);
  };

  // Trạng thái trống khi chưa bóc tab AI
  if (events.length === 0) {
    return (
      <div className="rounded-xl border border-dashed border-teal-brand/35 bg-teal-soft/35 p-6 text-center">
        <div className="mx-auto flex h-11 w-11 items-center justify-center rounded-2xl bg-teal-soft text-teal-brand">
          <Guitar className="h-5 w-5" />
        </div>
        <h3 className="mt-3 text-sm font-bold text-ink">
          Chưa có dữ liệu Rải theo bản thu cho bài này
        </h3>
        <p className="mx-auto mt-1.5 max-w-md text-xs leading-relaxed text-ink-muted">
          Bấm nút bên dưới để AI tách riêng tiếng Guitar (`htdemucs_6s`) và bóc từng động tác gảy dây,
          móc đôi, quạt &amp; đập chát chạy trực tiếp trên 6 dây đàn.
        </p>
        {canRunAi && onRequestAiEnhance && (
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
            {isAiEnhancing ? 'Đang chạy AI GPU...' : 'Phân tích Guitar & Rải theo bản thu (GPU)'}
          </button>
        )}
      </div>
    );
  }

  const effectiveTime = activeTimeSec ?? localTimeSec ?? targetRange.start;
  const isRunning = activeTimeSec !== undefined || isLocalPlaying;

  // Tìm hợp âm hiện tại & kế tiếp
  const currentBar =
    bars.find((b) => effectiveTime >= b.start && effectiveTime < b.end) ?? bars[0];
  const currentChord = useMemo(() => {
    if (!currentBar || currentBar.chords.length === 0) return '—';
    const dur = Math.max(0.05, currentBar.end - currentBar.start);
    const rel = Math.max(0, Math.min(0.999, (effectiveTime - currentBar.start) / dur));
    const maxBeat = Math.max(...currentBar.chords.map((c) => c.beat), 4);
    const beatNow = Math.floor(rel * maxBeat) + 1;
    let chosen = currentBar.chords[0].displayChord;
    for (const c of currentBar.chords) {
      if (c.beat <= beatNow) chosen = c.displayChord;
    }
    return chosen;
  }, [currentBar, effectiveTime]);

  const nextChord = useMemo(() => {
    if (!currentBar) return null;
    for (let i = currentBar.barIndex + 1; i < Math.min(bars.length, currentBar.barIndex + 5); i++) {
      const sym = bars[i]?.chords[0]?.displayChord;
      if (sym && sym !== currentChord) return sym;
    }
    return null;
  }, [bars, currentBar, currentChord]);

  // Các sự kiện đang nằm trong khung nhìn [effectiveTime - 0.35s .. effectiveTime + lookaheadSec]
  const visibleEvents = useMemo(() => {
    const tMin = effectiveTime - 0.35;
    const tMax = effectiveTime + lookaheadSec;
    return events.filter((e) => e.start >= tMin && e.start <= tMax);
  }, [events, effectiveTime, lookaheadSec]);

  const visibleBars = useMemo(() => {
    const tMin = effectiveTime - 0.35;
    const tMax = effectiveTime + lookaheadSec;
    return bars.filter((b) => b.start >= tMin && b.start <= tMax);
  }, [bars, effectiveTime, lookaheadSec]);

  // Sự kiện đang đi qua vạch đánh (±90ms)
  const hittingEvent = useMemo(
    () => visibleEvents.find((e) => Math.abs(e.start - effectiveTime) <= 0.095),
    [visibleEvents, effectiveTime],
  );
  const upcomingEvent = useMemo(
    () => visibleEvents.find((e) => e.start > effectiveTime + 0.095),
    [visibleEvents, effectiveTime],
  );

  const activeStringsSet = useMemo(
    () => new Set<number>(hittingEvent ? hittingEvent.strings : []),
    [hittingEvent],
  );

  const callout = formatCallout(hittingEvent ?? upcomingEvent, capo, labelMode === 'fret');
  const isImmediateHit = Boolean(hittingEvent);

  const timeToXPct = (t: number) =>
    HIT_LINE_PCT + ((t - effectiveTime) / lookaheadSec) * (100 - HIT_LINE_PCT);

  const handleClickBead = async (ev: RightHandEvent) => {
    guitarAudio.setTone(guitarTone);
    guitarAudio.setVolume(volume / 100);
    await guitarAudio.ensureLoaded(guitarTone);
    if (ev.technique === 'slap') {
      guitarAudio.playAction('X', [null, null, null, null, null, null], 6, guitarAudio.getContext().currentTime + 0.01, 0.25);
    } else {
      ev.strings.forEach((s, i) => {
        const fret = ev.frets[i] ?? 0;
        guitarAudio.playTabNote(s, (OPEN_MIDI[s] ?? 55) + fret, undefined, 0.8, 1.2);
      });
    }
    if (onSeekTime) onSeekTime(ev.start);
  };

  return (
    <div className="space-y-3">
      {/* Audio nội bộ ẩn (dùng khi bấm phát trực tiếp trong khung Rải theo bản thu) */}
      {practiceAudioUrl && (
        <audio ref={localAudioRef} src={practiceAudioUrl} preload="metadata" className="hidden" />
      )}

      {/* Banner nguồn tab (minh bạch Guitar thật vs Piano chuyển soạn) */}
      {tabSource === 'arrangement' && (
        <div className="rounded-xl border border-amber-300/80 bg-amber-50/90 px-3 py-2 text-[11px] font-medium text-amber-900">
          <strong>Lưu ý:</strong> Bài gốc không có tiếng Guitar rõ — đường chạy 6 dây này được chuyển
          soạn từ giai điệu Piano / nhạc nền để bạn tham khảo.
        </div>
      )}

      {/* HUD phía trên: Hợp âm hiện tại | Động tác tay phải lúc này | Tùy chỉnh hiển thị */}
      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-12">
        <div className="flex items-center justify-between rounded-xl border border-border-warm bg-cell/70 px-3.5 py-2.5 sm:col-span-4">
          <div>
            <div className="text-[10px] font-bold uppercase tracking-wider text-ink-muted">
              Hợp âm đang bấm
            </div>
            <div className="mt-0.5 flex items-baseline gap-2">
              <span className="text-xl font-black text-ink">{currentChord}</span>
              {nextChord && (
                <span className="text-xs font-semibold text-ink-muted">→ {nextChord}</span>
              )}
            </div>
          </div>
          {currentBar && (
            <span className="rounded-lg bg-white px-2 py-1 text-[10px] font-bold text-ink-muted border border-border-warm">
              Ô {currentBar.barIndex + 1} · {formatSec(effectiveTime)}
            </span>
          )}
        </div>

        <div
          className={`flex flex-col justify-center rounded-xl border px-4 py-2.5 transition sm:col-span-5 ${
            isImmediateHit && callout.tone === 'rose'
              ? 'border-rose-400 bg-rose-50 text-rose-800'
              : isImmediateHit && callout.tone === 'amber'
                ? 'border-amber-400 bg-amber-50 text-amber-900'
                : isImmediateHit && callout.tone === 'teal'
                  ? 'border-teal-brand bg-teal-soft text-teal-900'
                  : 'border-border-warm bg-white text-ink'
          }`}
        >
          <div className="text-[10px] font-bold uppercase tracking-wider opacity-70">
            {isImmediateHit ? 'Đánh ngay lúc này' : 'Sắp tới'}
          </div>
          <div className="mt-0.5 truncate text-sm font-black tracking-wide">{callout.title}</div>
        </div>

        <div className="flex flex-col justify-between gap-1.5 rounded-xl border border-border-warm bg-cell/50 px-3 py-2 text-[11px] sm:col-span-3">
          <div className="flex items-center justify-between gap-1">
            <span className="font-semibold text-ink-muted">Nhãn:</span>
            <div className="inline-flex overflow-hidden rounded-md border border-border-warm bg-white font-semibold">
              <button
                type="button"
                onClick={() => setLabelMode('string')}
                className={`cursor-pointer px-2 py-0.5 text-[10px] ${
                  labelMode === 'string' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                Dây 1–6
              </button>
              <button
                type="button"
                onClick={() => setLabelMode('fret')}
                className={`cursor-pointer border-l border-border-warm px-2 py-0.5 text-[10px] ${
                  labelMode === 'fret' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                Ngăn bấm
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-1">
            <span className="font-semibold text-ink-muted">Nhìn trước:</span>
            <div className="inline-flex overflow-hidden rounded-md border border-border-warm bg-white font-semibold">
              {[2.2, 3.0, 4.0].map((sec, idx) => (
                <button
                  key={sec}
                  type="button"
                  onClick={() => setLookaheadSec(sec)}
                  className={`cursor-pointer px-1.5 py-0.5 text-[10px] ${
                    idx > 0 ? 'border-l border-border-warm' : ''
                  } ${lookaheadSec === sec ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                >
                  {sec}s
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>

      {/* ĐƯỜNG BĂNG 6 DÂY CHẠY NGANG 60FPS (FOLLOW ALONG) */}
      <div className="overflow-hidden rounded-2xl border border-border-warm bg-[#fcfaf4] shadow-inner">
        <div className="relative flex select-none" style={{ height: HIGHWAY_HEIGHT }}>
          {/* Cột tên 6 dây cố định bên trái */}
          <div className="relative z-20 w-13 shrink-0 border-r border-border-warm bg-card/95">
            {STRING_META.map((s, idx) => {
              const isLit = activeStringsSet.has(s.num);
              return (
                <div
                  key={s.num}
                  style={{ top: TOP_PAD + idx * STRING_GAP }}
                  className="absolute right-1.5 left-1.5 flex -translate-y-1/2 items-center justify-between rounded px-1 py-0.5 transition"
                >
                  <span
                    className={`flex h-4.5 w-4.5 items-center justify-center rounded text-[10px] font-black transition ${
                      isLit
                        ? s.isBass
                          ? 'bg-amber-600 text-white scale-110'
                          : 'bg-teal-brand text-white scale-110'
                        : 'bg-cell text-ink-muted'
                    }`}
                  >
                    {s.num}
                  </span>
                  <span
                    className={`font-mono text-[11px] font-extrabold ${
                      isLit ? 'text-ink' : 'text-ink-muted'
                    }`}
                  >
                    {s.name}
                  </span>
                </div>
              );
            })}
          </div>

          {/* Khu vực chạy nốt từ phải -> vạch đánh bên trái */}
          <div className="relative flex-1 overflow-hidden">
            {/* Vùng đã đi qua (bên trái vạch đánh) mờ nhẹ */}
            <div
              style={{ width: `${HIT_LINE_PCT}%` }}
              className="pointer-events-none absolute top-0 bottom-0 left-0 bg-cell/45"
            />

            {/* Vạch đánh chính (Hit Line) */}
            <div
              style={{ left: `${HIT_LINE_PCT}%` }}
              className={`pointer-events-none absolute top-0 bottom-0 z-20 w-[3px] -translate-x-1/2 transition-colors ${
                isImmediateHit
                  ? 'bg-teal-brand shadow-[0_0_14px_rgba(15,118,110,0.75)]'
                  : 'bg-teal-brand/70'
              }`}
            >
              <span className="absolute top-1 left-1/2 -translate-x-1/2 text-[9px] leading-none text-teal-brand">
                ▼
              </span>
            </div>

            {/* 6 dây đàn nằm ngang */}
            {STRING_META.map((s, idx) => {
              const isLit = activeStringsSet.has(s.num);
              return (
                <div
                  key={s.num}
                  style={{
                    top: TOP_PAD + idx * STRING_GAP,
                    height: isLit ? s.stroke + 1.5 : s.stroke,
                  }}
                  className={`pointer-events-none absolute right-0 left-0 -translate-y-1/2 transition-colors ${
                    isLit
                      ? s.isBass
                        ? 'bg-amber-500 shadow-[0_0_8px_rgba(245,158,11,0.55)]'
                        : 'bg-teal-brand shadow-[0_0_8px_rgba(15,118,110,0.55)]'
                      : 'bg-[#c5b9a6]'
                  }`}
                />
              );
            })}

            {/* Vạch chia ô nhịp + tên hợp âm trượt dọc theo đường băng */}
            {visibleBars.map((bar) => {
              const x = timeToXPct(bar.start);
              if (x < -5 || x > 105) return null;
              return (
                <div
                  key={bar.barIndex}
                  style={{ left: `${x}%` }}
                  className="pointer-events-none absolute top-0 bottom-0 border-l border-dashed border-border-warm/90"
                >
                  <span className="ml-1 inline-flex items-center gap-1 rounded bg-white/85 px-1.5 py-0.5 text-[9px] font-bold text-ink-muted shadow-2xs">
                    <span>Ô {bar.barIndex + 1}</span>
                    {bar.chords[0] && (
                      <strong className="text-teal-brand">{bar.chords[0].displayChord}</strong>
                    )}
                  </span>
                </div>
              );
            })}

            {/* Các hạt động tác tay phải trượt mượt từ phải sang trái */}
            {visibleEvents.map((ev, idx) => {
              const x = timeToXPct(ev.start);
              if (x < -4 || x > 104) return null;
              const isHit = Math.abs(ev.start - effectiveTime) <= 0.095;
              const isPassed = ev.start < effectiveTime - 0.095;

              const minStr = Math.min(...(ev.strings.length ? ev.strings : [1]));
              const maxStr = Math.max(...(ev.strings.length ? ev.strings : [6]));
              const topY = TOP_PAD + (minStr - 1) * STRING_GAP;
              const botY = TOP_PAD + (maxStr - 1) * STRING_GAP;

              // 1. Đập chát (slap -> chữ X đỏ)
              if (ev.technique === 'slap') {
                return (
                  <button
                    key={`slap-${ev.start}-${idx}`}
                    type="button"
                    onClick={() => void handleClickBead(ev)}
                    style={{
                      left: `${x}%`,
                      top: TOP_PAD - 6,
                      height: STRING_GAP * 5 + 12,
                    }}
                    title="Đập chát (X) · Bấm để nghe"
                    className={`cursor-pointer absolute z-20 flex w-5 -translate-x-1/2 items-center justify-center rounded-md border transition-transform ${
                      isHit
                        ? 'scale-110 border-rose-600 bg-rose-600/20'
                        : isPassed
                          ? 'opacity-30 border-rose-300 bg-rose-100/40'
                          : 'border-rose-400/70 bg-rose-50/85 hover:bg-rose-100'
                    }`}
                  >
                    <span className="flex h-5.5 w-5.5 items-center justify-center rounded-full bg-rose-600 text-[11px] font-black text-white shadow-xs">
                      ✕
                    </span>
                  </button>
                );
              }

              // 2. Quạt xuống / lên (strum-down / strum-up -> cột mũi tên ↓ / ↑)
              if (ev.technique === 'strum-down' || ev.technique === 'strum-up') {
                const isDown = ev.technique === 'strum-down';
                return (
                  <button
                    key={`strum-${ev.start}-${idx}`}
                    type="button"
                    onClick={() => void handleClickBead(ev)}
                    style={{
                      left: `${x}%`,
                      top: Math.max(TOP_PAD - 8, topY - 10),
                      height: Math.max(36, botY - topY + 20),
                    }}
                    title={`${isDown ? 'Quạt xuống ↓' : 'Quạt lên ↑'} · Bấm để nghe`}
                    className={`cursor-pointer absolute z-20 flex w-6 -translate-x-1/2 flex-col items-center justify-center rounded-full border transition-transform ${
                      isHit
                        ? isDown
                          ? 'scale-110 border-teal-brand bg-teal-brand text-white shadow-md'
                          : 'scale-110 border-amber-600 bg-amber-600 text-white shadow-md'
                        : isPassed
                          ? 'opacity-30 border-border-warm bg-cell text-ink-muted'
                          : isDown
                            ? 'border-teal-brand/60 bg-teal-soft/95 text-teal-brand hover:bg-teal-brand hover:text-white'
                            : 'border-amber-400 bg-amber-50/95 text-amber-700 hover:bg-amber-600 hover:text-white'
                    }`}
                  >
                    <span className="text-sm font-black leading-none">{isDown ? '↓' : '↑'}</span>
                  </button>
                );
              }

              // 3. Tỉa đơn (pluck) & Móc đôi (pinch) -> các hạt tròn đặt chuẩn trên từng dây
              return (
                <div
                  key={`ev-${ev.start}-${idx}`}
                  style={{ left: `${x}%` }}
                  className={`absolute top-0 bottom-0 z-20 -translate-x-1/2 ${
                    isPassed ? 'opacity-30' : ''
                  }`}
                >
                  {/* Thanh nối dọc khi móc đồng thời 2-3 dây */}
                  {ev.strings.length >= 2 && (
                    <div
                      style={{ top: topY, height: Math.max(4, botY - topY) }}
                      className={`pointer-events-none absolute left-1/2 w-[3px] -translate-x-1/2 rounded-full ${
                        isHit ? 'bg-amber-500' : 'bg-amber-400/75'
                      }`}
                    />
                  )}

                  {ev.strings.map((s, sIdx) => {
                    const yPos = TOP_PAD + (s - 1) * STRING_GAP;
                    const isBass = s >= 4;
                    const rawFret = ev.frets[sIdx] ?? 0;
                    const dispFret = capo > 0 && rawFret >= capo ? rawFret - capo : rawFret;
                    const beadText = labelMode === 'fret' ? String(dispFret) : String(s);

                    const beadCls = isHit
                      ? 'scale-120 border-white bg-teal-brand text-white shadow-md ring-3 ring-teal-brand/35'
                      : ev.technique === 'pinch'
                        ? 'border-amber-500 bg-amber-500 text-white hover:scale-110'
                        : isBass
                          ? 'border-nav-dark bg-nav-dark text-white hover:scale-110'
                          : 'border-teal-brand bg-teal-brand text-white hover:scale-110';

                    return (
                      <button
                        key={`${s}-${sIdx}`}
                        type="button"
                        onClick={() => void handleClickBead(ev)}
                        style={{ top: yPos }}
                        title={`Dây ${s} (${STRING_META[s - 1]?.name}) · Ngăn ${dispFret} · Bấm để nghe`}
                        className={`cursor-pointer absolute left-1/2 flex h-6 w-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 font-mono text-[11px] font-black leading-none shadow-xs transition-transform ${beadCls}`}
                      >
                        {beadText}
                      </button>
                    );
                  })}
                </div>
              );
            })}
          </div>
        </div>
      </div>

      {/* Thanh phát trực tiếp + chỉnh tốc độ 50% / 75% / 100% + chú thích */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 rounded-xl border border-border-warm bg-cell/70 px-3.5 py-2.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleToggleLocalPlay()}
            className={`cursor-pointer inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 font-bold text-white transition ${
              isLocalPlaying
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-nav-dark hover:bg-teal-brand'
            }`}
          >
            {isLocalPlaying ? (
              <>
                <Square className="h-3.5 w-3.5 fill-current" />
                Dừng
              </>
            ) : (
              <>
                <Play className="h-3.5 w-3.5 fill-current" />
                {loopRange
                  ? `Chạy lặp Ô ${loopRange.startBar + 1}–${loopRange.endBar + 1}`
                  : 'Chạy Rải theo bản thu'}
              </>
            )}
          </button>

          {/* Chọn nguồn tiếng: Guitar gốc (guitar.mp3) hoặc Đàn mẫu 35-sample */}
          {practiceAudioUrl && (
            <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white text-[11px] font-semibold">
              <button
                type="button"
                onClick={() => {
                  if (isLocalPlaying) stopLocalPlayback();
                  setLocalSource('audio');
                }}
                className={`cursor-pointer inline-flex items-center gap-1 px-2.5 py-1 transition ${
                  localSource === 'audio' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                <Headphones className="h-3 w-3" />
                {practiceAudioLabel}
              </button>
              <button
                type="button"
                onClick={() => {
                  if (isLocalPlaying) stopLocalPlayback();
                  setLocalSource('synth');
                }}
                className={`cursor-pointer inline-flex items-center gap-1 border-l border-border-warm px-2.5 py-1 transition ${
                  localSource === 'synth' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                <Volume2 className="h-3 w-3" />
                Đàn mẫu rõ nốt
              </button>
            </div>
          )}

          {/* Tốc độ 50% / 75% / 85% / 100% */}
          <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white text-[11px] font-semibold">
            {[0.5, 0.75, 0.85, 1].map((rate, i) => (
              <button
                key={rate}
                type="button"
                onClick={() => {
                  setLocalSpeed(rate);
                  if (localAudioRef.current) {
                    localAudioRef.current.playbackRate = rate;
                  } else if (isLocalPlaying) {
                    stopLocalPlayback();
                  }
                }}
                className={`cursor-pointer px-2 py-1 transition ${
                  i > 0 ? 'border-l border-border-warm' : ''
                } ${localSpeed === rate ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
              >
                {Math.round(rate * 100)}%
              </button>
            ))}
          </div>

          {/* 3 mức lọc độ tin cậy: Dễ tập | Cân bằng | Chi tiết */}
          <div
            className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white text-[11px] font-semibold"
            title="Lọc theo độ tin cậy CQT + Onset mà không làm mất dữ liệu gốc"
          >
            {(
              [
                { id: 'easy', label: 'Dễ tập' },
                { id: 'balanced', label: 'Cân bằng' },
                { id: 'detailed', label: 'Chi tiết' },
              ] as const
            ).map((opt, idx) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setDetailLevel(opt.id)}
                className={`cursor-pointer px-2 py-1 transition ${
                  idx > 0 ? 'border-l border-border-warm' : ''
                } ${detailLevel === opt.id ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5 text-[11px] text-ink-muted">
          {loopRange && (
            <span className="inline-flex items-center gap-1 font-bold text-teal-brand">
              <Repeat className="h-3 w-3" />
              Lặp Ô {loopRange.startBar + 1}–{loopRange.endBar + 1}
            </span>
          )}
          {!isRunning && (
            <span>
              Mẹo: bạn có thể bấm nút <strong>Chạy</strong> ngay đây hoặc phát thanh{' '}
              <strong>Nguồn nghe</strong> phía trên để đồng bộ.
            </span>
          )}
        </div>
      </div>

      {/* Chú thích màu siêu gọn */}
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-1 text-[11px] text-ink-muted">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-3 rounded-full bg-nav-dark" />
          Gảy dây Bass (4–6)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-3 rounded-full bg-teal-brand" />
          Gảy dây Treble (1–3)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block h-3 w-3 rounded-full bg-amber-500" />
          Móc đôi (2–3 dây)
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="font-black text-teal-brand">↓</span> /{' '}
          <span className="font-black text-amber-600">↑</span> Quạt
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-flex h-3.5 w-3.5 items-center justify-center rounded-full bg-rose-600 text-[9px] font-black text-white">
            ✕
          </span>
          Đập chát
        </span>
      </div>
    </div>
  );
}
