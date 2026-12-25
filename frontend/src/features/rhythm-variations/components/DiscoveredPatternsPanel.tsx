import { useEffect, useRef, useState } from 'react';
import { Headphones, Play, Sparkles, Square } from 'lucide-react';
import type {
  DiscoveredPattern,
  PickingDiscovery,
  RhythmPattern,
  RhythmStyle,
  StrumAction,
  TabSource,
  TimeSignature,
} from '@/types/song';
import {
  getGuitarVoicing,
  voicingToMidiNotes,
  type ColoredBar,
} from '@/features/chord-harmony';
import { guitarAudio, type GuitarTone } from '@/features/guitar-player';
import { ACTION_META } from '../engine/patterns';

interface DiscoveredPatternsPanelProps {
  discovery: PickingDiscovery;
  bars: ColoredBar[];
  tabSource?: TabSource | null;
  bpm: number;
  beatsPerBar: number;
  timeSignature: TimeSignature;
  selectedStyle: RhythmStyle;
  capo: number;
  guitarTone: GuitarTone;
  volume: number;
  activeBarIndex?: number;
  guitarAudioUrl?: string;
  onSeekBar?: (barIndex: number) => void;
  onPracticePattern?: (pattern: RhythmPattern) => void;
}

const PATTERN_COLORS: Record<
  string,
  { dot: string; bar: string; badge: string; tile: string; ring: string }
> = {
  A: {
    dot: 'bg-emerald-500',
    bar: 'bg-emerald-500',
    badge: 'border-emerald-300 bg-emerald-50 text-emerald-800',
    tile: 'bg-emerald-500/85 hover:bg-emerald-600 text-white',
    ring: 'ring-emerald-400',
  },
  B: {
    dot: 'bg-sky-500',
    bar: 'bg-sky-500',
    badge: 'border-sky-300 bg-sky-50 text-sky-800',
    tile: 'bg-sky-500/85 hover:bg-sky-600 text-white',
    ring: 'ring-sky-400',
  },
  C: {
    dot: 'bg-amber-500',
    bar: 'bg-amber-500',
    badge: 'border-amber-300 bg-amber-50 text-amber-800',
    tile: 'bg-amber-500/85 hover:bg-amber-600 text-white',
    ring: 'ring-amber-400',
  },
};

export function discoveredPatternToRhythmPattern(
  p: DiscoveredPattern,
  useFull: boolean,
  style: RhythmStyle,
  timeSignature: TimeSignature,
): RhythmPattern {
  const steps = (useFull ? p.fullSteps : p.coreSteps) as StrumAction[];
  return {
    id: `discovered-${p.id}-${useFull ? 'full' : 'core'}`,
    name: `Mẫu ${p.id} · ${p.name}`,
    style,
    timeSignature,
    energy: p.id === 'A' ? 'low' : p.id === 'B' ? 'medium' : 'high',
    description: `Ô đại diện: Ô ${p.exampleBarIndex + 1} · chiếm ${p.coveragePct}% bài (${p.barIndices.length} ô${
      p.commonSections.length > 0 ? ` · hay gặp ở ${p.commonSections.join(', ')}` : ''
    }).`,
    steps,
    stepStrings: p.stepStrings,
  };
}

export function DiscoveredPatternsPanel({
  discovery,
  bars,
  tabSource = null,
  bpm,
  beatsPerBar,
  timeSignature,
  selectedStyle,
  capo,
  guitarTone,
  volume,
  activeBarIndex,
  guitarAudioUrl,
  onSeekBar,
  onPracticePattern,
}: DiscoveredPatternsPanelProps) {
  const [coreOnlyById, setCoreOnlyById] = useState<Record<string, boolean>>({});
  const [playingPatternId, setPlayingPatternId] = useState<string | null>(null);
  const [playingOrigKey, setPlayingOrigKey] = useState<string | null>(null);

  const synthTimersRef = useRef<number[]>([]);
  const origAudioRef = useRef<HTMLAudioElement | null>(null);
  const origStopTimerRef = useRef<number | null>(null);

  const stopAllPreviews = () => {
    synthTimersRef.current.forEach((id) => window.clearTimeout(id));
    synthTimersRef.current = [];
    if (origStopTimerRef.current !== null) {
      window.clearTimeout(origStopTimerRef.current);
      origStopTimerRef.current = null;
    }
    if (origAudioRef.current && !origAudioRef.current.paused) {
      origAudioRef.current.pause();
    }
    guitarAudio.stopAll();
    setPlayingPatternId(null);
    setPlayingOrigKey(null);
  };

  useEffect(() => {
    return () => stopAllPreviews();
  }, []);

  if (!discovery.patterns || discovery.patterns.length === 0) {
    return null;
  }

  const handlePreviewSynth = async (p: DiscoveredPattern) => {
    if (playingPatternId === p.id) {
      stopAllPreviews();
      return;
    }
    stopAllPreviews();

    const coreOnly = Boolean(coreOnlyById[p.id]);
    const steps = (coreOnly ? p.coreSteps : p.fullSteps) as StrumAction[];
    const exampleBar = bars.find((b) => b.barIndex === p.exampleBarIndex) ?? bars[0];

    guitarAudio.setTone(guitarTone);
    guitarAudio.setVolume(volume / 100);
    await guitarAudio.ensureLoaded(guitarTone);

    const ctx = guitarAudio.getContext();
    const totalSteps = steps.length;
    const stepsPerBeat = Math.max(1, totalSteps / beatsPerBar);
    const barDur =
      exampleBar && exampleBar.end - exampleBar.start > 0.35
        ? exampleBar.end - exampleBar.start
        : (60 / Math.max(40, bpm)) * beatsPerBar;
    const startCtx = ctx.currentTime + 0.05;

    setPlayingPatternId(p.id);
    // Nếu ô kế tiếp cùng thuộc mẫu này -> phát 2 ô mượt mà theo đúng hợp âm từng ô (đồng bộ với Nghe ô gốc)
    const nextBar = bars.find((b) => b.barIndex === p.exampleBarIndex + 1);
    const sameNext = nextBar && discovery.barPatternMap[String(nextBar.barIndex)] === p.id;
    const playBars = sameNext && exampleBar ? [exampleBar, nextBar] : exampleBar ? [exampleBar] : [];
    let cursorCtx = startCtx;
    let totalDurSec = 0;

    for (const barObj of playBars) {
      const thisDur =
        barObj.end - barObj.start > 0.35
          ? barObj.end - barObj.start
          : (60 / Math.max(40, bpm)) * beatsPerBar;
      const thisStepDur = thisDur / totalSteps;
      const thisBeatSec = thisDur / Math.max(1, beatsPerBar);
      steps.forEach((action, idx) => {
        if (action === '-') return;
        const beat1Based = Math.floor(idx / stepsPerBeat) + 1;
        let activeChord = barObj.chords[0]?.displayChord ?? 'Am';
        for (const c of barObj.chords) {
          if (c.beat <= beat1Based) activeChord = c.displayChord;
        }
        const voicing = getGuitarVoicing(activeChord);
        const midiNotes = voicingToMidiNotes(voicing, capo);
        const when = cursorCtx + idx * thisStepDur;
        guitarAudio.playAction(
          action,
          midiNotes,
          voicing.bassString,
          when,
          Math.max(1.1, thisBeatSec * 2.1),
          {
            stepIndex: idx,
            totalSteps,
            beatsPerBar,
            strings: p.stepStrings?.[idx],
          },
        );
      });
      cursorCtx += thisDur;
      totalDurSec += thisDur;
    }

    const totalMs = Math.round(Math.max(barDur, totalDurSec) * 1000 + 280);
    const endTimer = window.setTimeout(() => {
      setPlayingPatternId(null);
    }, totalMs);
    synthTimersRef.current.push(endTimer);
  };

  const handlePreviewOriginalBar = async (key: string, barIndex: number, patternId?: string) => {
    if (playingOrigKey === key) {
      stopAllPreviews();
      return;
    }
    stopAllPreviews();
    if (!guitarAudioUrl || !origAudioRef.current) return;

    const exBar = bars.find((b) => b.barIndex === barIndex);
    if (!exBar) return;

    const nextBar = bars.find((b) => b.barIndex === barIndex + 1);
    const sameNext =
      Boolean(patternId && nextBar) &&
      discovery.barPatternMap[String(nextBar!.barIndex)] === patternId;
    const endTime = sameNext && nextBar ? nextBar.end : exBar.end;

    const el = origAudioRef.current;
    el.currentTime = Math.max(0, exBar.start);
    try {
      await el.play();
      setPlayingOrigKey(key);
      const playSec = Math.max(0.6, endTime - exBar.start);
      origStopTimerRef.current = window.setTimeout(() => {
        if (origAudioRef.current) origAudioRef.current.pause();
        setPlayingOrigKey(null);
      }, Math.round(playSec * 1000));
    } catch {
      setPlayingOrigKey(null);
    }
  };

  const stepsPerBeat = Math.max(1, Math.round(discovery.gridSteps / beatsPerBar));

  return (
    <section className="rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
      {guitarAudioUrl && (
        <audio ref={origAudioRef} src={guitarAudioUrl} preload="metadata" className="hidden" />
      )}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="inline-flex items-center gap-1.5 text-sm font-extrabold tracking-wide uppercase text-ink">
            <Sparkles className="h-4 w-4 text-teal-brand" />
            Cách đệm gợi ý theo bản thu
          </h2>
          <p className="mt-0.5 text-xs text-ink-muted">
            Tự động khớp cao trào &amp; nhịp từng đoạn — gợi ý{' '}
            <strong className="text-ink">{discovery.patterns.length} kiểu đệm chuẩn</strong>
            {discovery.gridSteps === 12 ? ' (nhịp chùm ba 12/8)' : ' (nhịp 4/4)'} để đánh mượt ngay.
          </p>
        </div>

        {tabSource === 'arrangement' && (
          <span className="rounded-full border border-amber-300 bg-amber-50 px-2.5 py-0.5 text-[10px] font-bold text-amber-800">
            Suy ra từ bản chuyển soạn Piano / nhạc nền
          </span>
        )}
      </div>

      {/* Danh sách Mẫu A / B / C */}
      <div className="mt-4 space-y-3">
        {discovery.patterns.map((p) => {
          const colors = PATTERN_COLORS[p.id] ?? PATTERN_COLORS.A;
          const coreOnly = Boolean(coreOnlyById[p.id]);
          const shownSteps = (coreOnly ? p.coreSteps : p.fullSteps) as StrumAction[];
          const isSynthActive = playingPatternId === p.id;
          const origKey = `medoid-${p.id}`;
          const isOrigActive = playingOrigKey === origKey;
          const variants = p.variantBarIndices ?? [];

          return (
            <div
              key={p.id}
              className="rounded-xl border border-border-warm bg-cell/50 p-3.5 transition hover:border-teal-brand/40"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className={`h-2.5 w-2.5 shrink-0 rounded-full ${colors.dot}`} />
                  <span className="text-sm font-extrabold text-ink">
                    Mẫu {p.id} · {p.name}
                  </span>
                </div>
                <span className={`rounded-full border px-2 py-0.5 text-[11px] font-bold ${colors.badge}`}>
                  {p.coveragePct}% bài ({p.barIndices.length} ô)
                </span>
              </div>

              {/* Thanh tỷ lệ phủ */}
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-border-warm/60">
                <div
                  className={`h-full rounded-full ${colors.bar}`}
                  style={{ width: `${Math.max(4, p.coveragePct)}%` }}
                />
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-ink-muted">
                {p.commonSections.length > 0 && (
                  <span>
                    Thường gặp ở <strong className="text-ink">{p.commonSections.join(', ')}</strong>
                  </span>
                )}
                <span>Ô đại diện: Ô {p.exampleBarIndex + 1}</span>
                {p.variationCount > 0 && <span>+{p.variationCount} điểm biến tấu</span>}
              </div>

              {/* Thanh bước nhịp trực quan (Core đậm + Variation viền đứt khi bật Xem biến thể) */}
              <div className="mt-2.5 overflow-x-auto rounded-lg border border-border-warm/80 bg-white p-1.5">
                <div
                  className="grid min-w-[320px] divide-x divide-border-warm/70"
                  style={{ gridTemplateColumns: `repeat(${beatsPerBar}, minmax(0, 1fr))` }}
                >
                  {Array.from({ length: beatsPerBar }, (_, beatIdx) => {
                    const slice = shownSteps.slice(
                      beatIdx * stepsPerBeat,
                      (beatIdx + 1) * stepsPerBeat,
                    );
                    return (
                      <div key={beatIdx} className="px-1">
                        <div
                          className="grid items-center gap-0.5"
                          style={{ gridTemplateColumns: `repeat(${stepsPerBeat}, minmax(0, 1fr))` }}
                        >
                          {slice.map((act, sIdx) => {
                            const globalIdx = beatIdx * stepsPerBeat + sIdx;
                            const isVariationStep =
                              !coreOnly &&
                              p.coreSteps[globalIdx] === '-' &&
                              p.variationSteps[globalIdx] !== '-';
                            const meta = ACTION_META[act] ?? ACTION_META['-'];
                            const realStrings = p.stepStrings?.[globalIdx];
                            const stringHint =
                              realStrings && realStrings.length > 0
                                ? ` · dây ${realStrings.join('+')}`
                                : '';

                            if (act === '-') {
                              return (
                                <div key={globalIdx} className="flex h-6 items-center justify-center">
                                  <span className="text-[10px] text-ink-muted/45">·</span>
                                </div>
                              );
                            }

                            const compactSym = act === 'P' ? 'P' : meta.symbol;
                            const pillCls = isVariationStep
                              ? 'border border-dashed border-amber-500 bg-amber-50 text-amber-800'
                              : act === 'X'
                                ? 'bg-rose-600 text-white'
                                : act === 'B'
                                  ? 'bg-nav-dark text-white'
                                  : act === 'D' || act === 'd' || act === 'U'
                                    ? 'bg-teal-brand text-white'
                                    : 'bg-amber-600 text-white';

                            return (
                              <div
                                key={globalIdx}
                                title={`${meta.label}${stringHint} (${Math.round((p.stepFrequencies[globalIdx] ?? 0) * 100)}% ô${
                                  isVariationStep ? ' · Biến tấu' : ' · Cốt lõi'
                                })`}
                                className="flex h-6 items-center justify-center"
                              >
                                <span
                                  className={`flex h-5.5 w-5.5 items-center justify-center rounded-full text-[10px] font-extrabold leading-none ${pillCls}`}
                                >
                                  {compactSym}
                                </span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>

              {/* Nút hành động: Nghe mẫu / Nghe ô gốc / Xem biến thể / Tập rải */}
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                <button
                  type="button"
                  onClick={() => void handlePreviewSynth(p)}
                  className={`cursor-pointer inline-flex items-center gap-1 rounded-lg px-2.5 py-1 transition ${
                    isSynthActive
                      ? 'bg-rose-600 text-white'
                      : 'bg-nav-dark text-white hover:bg-teal-brand'
                  }`}
                >
                  {isSynthActive ? (
                    <Square className="h-3 w-3 fill-current" />
                  ) : (
                    <Play className="h-3 w-3 fill-current" />
                  )}
                  {isSynthActive ? 'Dừng' : 'Nghe mẫu'}
                </button>

                {guitarAudioUrl && (
                  <button
                    type="button"
                    onClick={() => void handlePreviewOriginalBar(origKey, p.exampleBarIndex, p.id)}
                    className={`cursor-pointer inline-flex items-center gap-1 rounded-lg border px-2.5 py-1 transition ${
                      isOrigActive
                        ? 'border-rose-400 bg-rose-50 text-rose-700'
                        : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                    }`}
                  >
                    <Headphones className="h-3 w-3 text-teal-brand" />
                    {isOrigActive ? 'Dừng ô gốc' : `Nghe ô gốc (Ô ${p.exampleBarIndex + 1})`}
                  </button>
                )}

                {p.variationCount > 0 && (
                  <button
                    type="button"
                    onClick={() =>
                      setCoreOnlyById((prev) => ({ ...prev, [p.id]: !prev[p.id] }))
                    }
                    className={`cursor-pointer rounded-lg border px-2.5 py-1 transition ${
                      coreOnly
                        ? 'border-amber-400 bg-amber-50 text-amber-800'
                        : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                    }`}
                  >
                    {coreOnly ? 'Xem đủ ô đại diện' : 'Chỉ giữ cốt lõi'}
                  </button>
                )}

                {onPracticePattern && (
                  <button
                    type="button"
                    onClick={() => {
                      stopAllPreviews();
                      onPracticePattern(
                        discoveredPatternToRhythmPattern(p, !coreOnly, selectedStyle, timeSignature),
                      );
                    }}
                    className="cursor-pointer ml-auto rounded-lg border border-teal-brand/40 bg-teal-soft px-2.5 py-1 font-bold text-teal-brand transition hover:bg-teal-brand hover:text-white"
                  >
                    Tập kiểu này →
                  </button>
                )}
              </div>

              {/* 2–3 ô biến thể thực tế trong cùng nhóm để người học bấm nghe đối chiếu */}
              {variants.length > 0 && guitarAudioUrl && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 text-[10px] text-ink-muted">
                  <span>Biến thể thật:</span>
                  {variants.map((vBarIdx, vIdx) => {
                    const vKey = `var-${p.id}-${vBarIdx}`;
                    const isVarPlaying = playingOrigKey === vKey;
                    return (
                      <button
                        key={vBarIdx}
                        type="button"
                        onClick={() => void handlePreviewOriginalBar(vKey, vBarIdx)}
                        className={`cursor-pointer inline-flex items-center gap-1 rounded-md border px-2 py-0.5 font-semibold transition ${
                          isVarPlaying
                            ? 'border-rose-400 bg-rose-50 text-rose-700'
                            : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                        }`}
                      >
                        <Headphones className="h-2.5 w-2.5 text-teal-brand" />
                        {isVarPlaying ? 'Dừng' : `Biến thể ${vIdx + 1} (Ô ${vBarIdx + 1})`}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}

        {discovery.freePct > 0 && (
          <div className="flex items-center justify-between rounded-lg border border-dashed border-border-warm bg-cell/30 px-3 py-1.5 text-[11px] text-ink-muted">
            <span className="inline-flex items-center gap-2">
              <span className="h-2 w-2 rounded-full bg-zinc-400" />
              Đoạn tự do / chuyển hợp âm / dạo
            </span>
            <span className="font-bold">
              {discovery.freePct}% ({discovery.freeBarIndices.length} ô)
            </span>
          </div>
        )}
      </div>

      {/* Bản đồ toàn bài bằng màu sắc (bấm vào từng ô để tua nhạc!) */}
      <div className="mt-4 border-t border-border-warm pt-3.5">
        <div className="mb-2 flex items-center justify-between text-[11px]">
          <span className="font-bold text-ink">Bản đồ đổi cách rải cả bài</span>
          <span className="text-ink-muted">Bấm vào từng ô để nghe tại vị trí đó</span>
        </div>
        <div className="flex flex-wrap gap-1">
          {bars.map((bar) => {
            const label = discovery.barPatternMap[String(bar.barIndex)] ?? 'free';
            const colors = PATTERN_COLORS[label];
            const isPlayingBar = activeBarIndex === bar.barIndex;
            return (
              <button
                key={bar.barIndex}
                type="button"
                onClick={() => onSeekBar?.(bar.barIndex)}
                title={`Ô ${bar.barIndex + 1} (${bar.chords.map((c) => c.displayChord).join(' ')}) · ${
                  label === 'free' ? 'Đoạn tự do' : `Mẫu ${label}`
                }`}
                className={`cursor-pointer flex h-5.5 min-w-5.5 items-center justify-center rounded px-1 text-[10px] font-extrabold transition ${
                  colors ? colors.tile : 'bg-zinc-200 text-zinc-600 hover:bg-zinc-300'
                } ${isPlayingBar ? `scale-115 ring-2 ${colors?.ring ?? 'ring-teal-brand'} shadow-xs` : ''}`}
              >
                {label === 'free' ? '·' : label}
              </button>
            );
          })}
        </div>
      </div>
    </section>
  );
}
