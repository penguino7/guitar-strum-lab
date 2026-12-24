import { useEffect, useMemo, useRef, useState } from 'react';
import { ArrowRight, Flame, Loader2, Play, Square } from 'lucide-react';
import type { RhythmStyle } from '@/types/song';
import {
  getGuitarVoicing,
  voicingToMidiNotes,
  type ChordSummaryItem,
  type ColoredBar,
} from '@/features/chord-harmony';
import {
  CompactPatternStrip,
  getPatternsForStyle,
  RHYTHM_STYLE_META,
} from '@/features/rhythm-variations';
import {
  guitarAudio,
  GuitarPlaybackScheduler,
  GUITAR_TONE_OPTIONS,
  type GuitarTone,
  type PlayableBar,
  type PlaybackStateSnapshot,
} from '@/features/guitar-player';

interface RightHandDrillStageProps {
  songId: string;
  selectedStyle: RhythmStyle;
  chords: ChordSummaryItem[];
  representativeLoop: ColoredBar[];
  capo: number;
  originalBpm: number;
  beatsPerBar: number;
  guitarTone: GuitarTone;
  volume: number;
  onChangeTone: (tone: GuitarTone) => void;
  onNextStage: () => void;
}

const SPEED_RATIOS = [0.6, 0.75, 0.85, 1];
const ENERGY_BADGE: Record<'low' | 'medium' | 'high', { label: string; cls: string }> = {
  low: { label: 'Nhẹ · Verse', cls: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  medium: { label: 'Vừa · Pre-Chorus', cls: 'bg-amber-50 text-amber-800 border-amber-200' },
  high: { label: 'Mạnh · Chorus', cls: 'bg-rose-50 text-rose-700 border-rose-200' },
};

export function RightHandDrillStage({
  songId,
  selectedStyle,
  chords,
  representativeLoop,
  capo,
  originalBpm,
  beatsPerBar,
  guitarTone,
  volume,
  onChangeTone,
  onNextStage,
}: RightHandDrillStageProps) {
  const stylePatterns = useMemo(() => getPatternsForStyle(selectedStyle), [selectedStyle]);

  const [selectedPatternId, setSelectedPatternId] = useState<string>(stylePatterns[0]?.id ?? '');
  const [leftHandMode, setLeftHandMode] = useState<'single' | 'loop'>('single');
  const [holdChord, setHoldChord] = useState<string>(chords[0]?.symbol ?? 'Am');
  const [bpm, setBpm] = useState<number>(Math.max(45, Math.min(140, Math.round(originalBpm * 0.75))));
  const [metronomeEnabled, setMetronomeEnabled] = useState<boolean>(true);
  const [speedTrainer, setSpeedTrainer] = useState<boolean>(false);
  const [loopCount, setLoopCount] = useState<number>(0);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState<boolean>(false);
  const [activeBarIdx, setActiveBarIdx] = useState<number | undefined>(undefined);
  const [activeStepIdx, setActiveStepIdx] = useState<number | undefined>(undefined);

  const schedulerRef = useRef<GuitarPlaybackScheduler | null>(null);

  useEffect(() => {
    schedulerRef.current?.stop();
    setSelectedPatternId(stylePatterns[0]?.id ?? '');
    setHoldChord(chords[0]?.symbol ?? 'Am');
    setBpm(Math.max(45, Math.min(140, Math.round(originalBpm * 0.75))));
    setLoopCount(0);
  }, [songId, selectedStyle, originalBpm]);

  const activePattern =
    stylePatterns.find((p) => p.id === selectedPatternId) ?? stylePatterns[0];

  const effectiveHoldChord = chords.some((c) => c.symbol === holdChord)
    ? holdChord
    : chords[0]?.symbol ?? 'Am';

  const playableBars: PlayableBar[] = useMemo(() => {
    if (!activePattern) return [];
    if (leftHandMode === 'single') {
      const voicing = getGuitarVoicing(effectiveHoldChord);
      return [
        {
          barIndex: 0,
          pattern: activePattern,
          chords: [
            {
              beat: 1,
              symbol: effectiveHoldChord,
              midiNotes: voicingToMidiNotes(voicing, capo),
              bassString: voicing.bassString,
            },
          ],
        },
      ];
    }

    return representativeLoop.map((bar, idx) => ({
      barIndex: idx,
      pattern: activePattern,
      chords: bar.chords.map((evt) => {
        const voicing = getGuitarVoicing(evt.displayChord);
        return {
          beat: evt.beat,
          symbol: evt.displayChord,
          midiNotes: voicingToMidiNotes(voicing, capo),
          bassString: voicing.bassString,
        };
      }),
    }));
  }, [activePattern, leftHandMode, effectiveHoldChord, representativeLoop, capo]);

  const snapshotRef = useRef<PlaybackStateSnapshot>({
    bpm,
    beatsPerBar,
    bars: playableBars,
    loopRange: null,
    metronomeEnabled,
  });

  snapshotRef.current = {
    bpm,
    beatsPerBar,
    bars: playableBars,
    loopRange: null,
    metronomeEnabled,
  };

  const speedTrainerRef = useRef(speedTrainer);
  speedTrainerRef.current = speedTrainer;
  const maxTargetBpmRef = useRef(Math.min(150, Math.round(originalBpm)));
  maxTargetBpmRef.current = Math.min(150, Math.round(originalBpm));

  useEffect(() => {
    const scheduler = new GuitarPlaybackScheduler(
      guitarAudio,
      () => snapshotRef.current,
      (evt) => {
        setActiveBarIdx(evt.barIndex);
        setActiveStepIdx(evt.stepIndex);
      },
      () => {
        setIsPlaying(false);
        setActiveBarIdx(undefined);
        setActiveStepIdx(undefined);
      },
      () => {
        setLoopCount((prev) => {
          const next = prev + 1;
          if (speedTrainerRef.current && next % 2 === 0) {
            setBpm((curr) => Math.min(maxTargetBpmRef.current, curr + 5));
          }
          return next;
        });
      },
    );
    schedulerRef.current = scheduler;
    return () => {
      scheduler.stop();
    };
  }, []);

  const handleTogglePlay = async () => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    if (isPlaying) {
      scheduler.stop();
      return;
    }
    setIsLoadingAudio(true);
    try {
      guitarAudio.setTone(guitarTone);
      guitarAudio.setVolume(volume / 100);
      await guitarAudio.ensureLoaded(guitarTone);
      setLoopCount(0);
      setIsPlaying(true);
      await scheduler.start(0);
    } finally {
      setIsLoadingAudio(false);
    }
  };

  if (!activePattern) return null;

  return (
    <div className="space-y-5">
      {/* Chọn mẫu tay phải đúng điệu của bài */}
      <section className="space-y-4 rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
              2. Luyện tay phải theo điệu {RHYTHM_STYLE_META[selectedStyle].label} của bài
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Tập nhuần nhuyễn mẫu rải cho phiên khúc (Verse) trước, sau đó sang mẫu quạt cho điệp khúc (Chorus).
            </p>
          </div>
          {isPlaying && (
            <span className="rounded-full bg-teal-soft px-3 py-1 text-xs font-bold text-teal-brand">
              Vòng {loopCount + 1} · {bpm} BPM
            </span>
          )}
        </div>

        {/* Các mẫu rải/quạt của đúng điệu bài hát */}
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
          {stylePatterns.map((pat) => {
            const isChosen = pat.id === activePattern.id;
            const badge = ENERGY_BADGE[pat.energy];
            return (
              <button
                key={pat.id}
                type="button"
                onClick={() => setSelectedPatternId(pat.id)}
                className={`cursor-pointer rounded-xl border p-3.5 text-left transition ${
                  isChosen
                    ? 'border-teal-brand bg-teal-soft/55 shadow-xs'
                    : 'border-border-warm bg-cell/50 hover:border-teal-brand/50 hover:bg-white'
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <span className="text-xs font-extrabold text-ink">{pat.name}</span>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-bold ${badge.cls}`}
                  >
                    {badge.label}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-ink-muted">
                  {pat.description}
                </p>
              </button>
            );
          })}
        </div>

        {/* Chọn chế độ tay trái: Giữ 1 hợp âm cố định hoặc Đánh vòng 4 ô của bài */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border-warm pt-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="font-bold text-ink-muted">Chế độ tập:</span>
            <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white font-semibold">
              <button
                type="button"
                onClick={() => setLeftHandMode('single')}
                className={`cursor-pointer px-3 py-1.5 transition ${
                  leftHandMode === 'single' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                Giữ 1 hợp âm (chỉ tập tay phải)
              </button>
              <button
                type="button"
                onClick={() => setLeftHandMode('loop')}
                className={`cursor-pointer border-l border-border-warm px-3 py-1.5 transition ${
                  leftHandMode === 'loop' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
                }`}
              >
                Vòng 4 ô tiêu biểu của bài
              </button>
            </div>
          </div>

          {leftHandMode === 'single' ? (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <span className="text-ink-muted">Giữ thế:</span>
              {chords.slice(0, 6).map((c) => (
                <button
                  key={c.symbol}
                  type="button"
                  onClick={() => setHoldChord(c.symbol)}
                  className={`cursor-pointer rounded-lg border px-2.5 py-1 font-bold transition ${
                    c.symbol === effectiveHoldChord
                      ? 'border-teal-brand bg-teal-brand text-white'
                      : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                  }`}
                >
                  {c.symbol}
                </button>
              ))}
            </div>
          ) : (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {representativeLoop.map((bar, idx) => (
                <span
                  key={bar.barIndex}
                  className={`rounded-lg border px-2.5 py-1 font-extrabold transition ${
                    activeBarIdx === idx
                      ? 'border-teal-brand bg-teal-brand text-white'
                      : 'border-border-warm bg-cell text-ink'
                  }`}
                >
                  {bar.chords.map((c) => c.displayChord).join(' · ')}
                </span>
              ))}
            </div>
          )}
        </div>
      </section>

      {/* Thanh bước nhịp 1 ô chạy sáng trực quan */}
      <CompactPatternStrip
        pattern={activePattern}
        beatsPerBar={beatsPerBar}
        activeStepIndex={activeStepIdx}
      />

      {/* Thanh điều khiển tốc độ & phát */}
      <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border-warm bg-card p-4 text-xs shadow-xs">
        <button
          type="button"
          disabled={isLoadingAudio}
          onClick={() => void handleTogglePlay()}
          className={`cursor-pointer inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white transition disabled:opacity-60 ${
            isPlaying ? 'bg-rose-600 hover:bg-rose-700' : 'bg-nav-dark hover:bg-teal-brand'
          }`}
        >
          {isLoadingAudio ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : isPlaying ? (
            <Square className="h-4 w-4 fill-current" />
          ) : (
            <Play className="h-4 w-4 fill-current" />
          )}
          {isPlaying ? 'Dừng luyện tay phải' : 'Bắt đầu lặp mẫu này'}
        </button>

        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1.5 rounded-lg border border-border-warm bg-cell/70 px-2.5 py-1.5">
            <span className="font-bold text-ink-muted">BPM</span>
            <input
              type="range"
              min={40}
              max={150}
              value={bpm}
              onChange={(e) => setBpm(Number(e.target.value))}
              className="w-24 accent-teal-brand"
            />
            <span className="min-w-[30px] text-right font-extrabold text-ink">{bpm}</span>
          </div>

          <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white font-semibold">
            {SPEED_RATIOS.map((ratio, idx) => {
              const target = Math.max(40, Math.min(150, Math.round(originalBpm * ratio)));
              const isMatch = Math.abs(bpm - target) <= 1;
              return (
                <button
                  key={ratio}
                  type="button"
                  onClick={() => setBpm(target)}
                  className={`cursor-pointer px-2.5 py-1.5 transition ${
                    idx > 0 ? 'border-l border-border-warm' : ''
                  } ${isMatch ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                >
                  {Math.round(ratio * 100)}%
                </button>
              );
            })}
          </div>

          <button
            type="button"
            onClick={() => setSpeedTrainer((s) => !s)}
            className={`cursor-pointer inline-flex items-center gap-1 rounded-lg border px-2.5 py-1.5 font-semibold transition ${
              speedTrainer
                ? 'border-amber-400 bg-amber-50 text-amber-800'
                : 'border-border-warm bg-white text-ink-muted hover:bg-cell'
            }`}
          >
            <Flame className="h-3.5 w-3.5" />
            Tăng tốc dần
          </button>

          <button
            type="button"
            onClick={() => setMetronomeEnabled((m) => !m)}
            className={`cursor-pointer rounded-lg border px-2.5 py-1.5 font-semibold transition ${
              metronomeEnabled
                ? 'border-teal-brand bg-teal-soft text-teal-brand'
                : 'border-border-warm bg-white text-ink-muted hover:bg-cell'
            }`}
          >
            {metronomeEnabled ? '✓ Kèm nhịp' : 'Kèm nhịp'}
          </button>

          <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white font-semibold">
            {GUITAR_TONE_OPTIONS.map((opt, idx) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => onChangeTone(opt.id)}
                className={`cursor-pointer px-2.5 py-1.5 transition ${
                  idx > 0 ? 'border-l border-border-warm' : ''
                } ${guitarTone === opt.id ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </section>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => {
            schedulerRef.current?.stop();
            onNextStage();
          }}
          className="cursor-pointer inline-flex items-center gap-2 rounded-xl bg-teal-brand px-5 py-2.5 text-sm font-bold text-white shadow-xs transition hover:bg-teal-brand/90"
        >
          Quen tay phải rồi → Sang Bước 3: Luyện ghép cả bài
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
