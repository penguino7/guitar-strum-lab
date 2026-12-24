import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeftRight,
  ArrowRight,
  Check,
  Flame,
  Loader2,
  Play,
  Square,
} from 'lucide-react';
import type { RhythmPattern, TimeSignature } from '@/types/song';
import {
  ChordDiagram,
  getGuitarVoicing,
  voicingToMidiNotes,
  type ChordSummaryItem,
} from '@/features/chord-harmony';
import {
  guitarAudio,
  GuitarPlaybackScheduler,
  GUITAR_TONE_OPTIONS,
  type GuitarTone,
  type PlayableBar,
  type PlaybackStateSnapshot,
} from '@/features/guitar-player';
import type { ChordTransitionDrill } from '../engine/songPracticeExtractor';

interface LeftHandDrillStageProps {
  songId: string;
  chords: ChordSummaryItem[];
  transitions: ChordTransitionDrill[];
  capo: number;
  originalBpm: number;
  timeSignature: TimeSignature;
  beatsPerBar: number;
  guitarTone: GuitarTone;
  volume: number;
  onChangeTone: (tone: GuitarTone) => void;
  onNextStage: () => void;
}

const SPEED_RATIOS = [0.6, 0.75, 0.9, 1];

export function LeftHandDrillStage({
  songId,
  chords,
  transitions,
  capo,
  originalBpm,
  timeSignature,
  beatsPerBar,
  guitarTone,
  volume,
  onChangeTone,
  onNextStage,
}: LeftHandDrillStageProps) {
  const [masteredChords, setMasteredChords] = useState<string[]>([]);
  const [inspectChord, setInspectChord] = useState<string>(chords[0]?.symbol ?? 'C');

  // State luyện chuyển cặp hợp âm
  const [selectedPairId, setSelectedPairId] = useState<string>(transitions[0]?.id ?? '');
  const [barsPerChord, setBarsPerChord] = useState<1 | 2>(1);
  const [bpm, setBpm] = useState<number>(Math.max(45, Math.min(130, Math.round(originalBpm * 0.75))));
  const [metronomeEnabled, setMetronomeEnabled] = useState<boolean>(true);
  const [speedTrainer, setSpeedTrainer] = useState<boolean>(false);
  const [loopCount, setLoopCount] = useState<number>(0);

  const [isPlaying, setIsPlaying] = useState<boolean>(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState<boolean>(false);
  const [activeSide, setActiveSide] = useState<0 | 1 | null>(null);
  const [activeBeat, setActiveBeat] = useState<number>(0);

  const schedulerRef = useRef<GuitarPlaybackScheduler | null>(null);

  // Reset khi đổi bài hát
  useEffect(() => {
    schedulerRef.current?.stop();
    setMasteredChords([]);
    setInspectChord(chords[0]?.symbol ?? 'C');
    setSelectedPairId(transitions[0]?.id ?? '');
    setBpm(Math.max(45, Math.min(130, Math.round(originalBpm * 0.75))));
    setLoopCount(0);
    setActiveSide(null);
  }, [songId, originalBpm]);

  const effectiveInspect = chords.some((c) => c.symbol === inspectChord)
    ? inspectChord
    : chords[0]?.symbol ?? 'C';

  const activePair = useMemo(() => {
    const found = transitions.find((t) => t.id === selectedPairId);
    if (found) return found;
    if (transitions[0]) return transitions[0];
    if (chords.length >= 2) {
      return {
        id: `${chords[0].symbol}__${chords[1].symbol}`,
        from: chords[0].symbol,
        to: chords[1].symbol,
        count: 1,
        firstBarIndex: 0,
      };
    }
    return null;
  }, [transitions, selectedPairId, chords]);

  // Mẫu đánh gọn 1 cú quạt xuống phách 1 (để tập trung 100% vào đổi tay trái sạch, không lẫn tạp âm)
  const cleanDrillPattern: RhythmPattern = useMemo(() => {
    const stepCount = beatsPerBar === 4 ? 16 : 12;
    const steps = Array.from({ length: stepCount }, (_, i) => (i === 0 ? 'D' : '-')) as RhythmPattern['steps'];
    return {
      id: 'left-hand-clean-strum',
      name: 'Quạt phách 1 (tập chuyển tay trái)',
      style: 'ballad',
      timeSignature,
      energy: 'low',
      description: 'Quạt 1 lần đúng phách 1 để kiểm tra độ sạch của 6 dây khi chuyển thế tay trái.',
      steps,
    };
  }, [beatsPerBar, timeSignature]);

  const playableBars: PlayableBar[] = useMemo(() => {
    if (!activePair) return [];
    const seq = [activePair.from, activePair.to];
    const out: PlayableBar[] = [];
    let barIdx = 0;
    for (const sym of seq) {
      const voicing = getGuitarVoicing(sym);
      const midi = voicingToMidiNotes(voicing, capo);
      for (let r = 0; r < barsPerChord; r++) {
        out.push({
          barIndex: barIdx++,
          pattern: cleanDrillPattern,
          chords: [
            {
              beat: 1,
              symbol: sym,
              midiNotes: midi,
              bassString: voicing.bassString,
            },
          ],
        });
      }
    }
    return out;
  }, [activePair, barsPerChord, capo, cleanDrillPattern]);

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
  const barsPerChordRef = useRef(barsPerChord);
  barsPerChordRef.current = barsPerChord;
  const beatsPerBarRef = useRef(beatsPerBar);
  beatsPerBarRef.current = beatsPerBar;

  useEffect(() => {
    const scheduler = new GuitarPlaybackScheduler(
      guitarAudio,
      () => snapshotRef.current,
      (evt) => {
        const side: 0 | 1 = evt.barIndex < barsPerChordRef.current ? 0 : 1;
        setActiveSide(side);
        const stepsPerBeat = Math.max(1, evt.pattern.steps.length / beatsPerBarRef.current);
        setActiveBeat(Math.floor(evt.stepIndex / stepsPerBeat) + 1);
      },
      () => {
        setIsPlaying(false);
        setActiveSide(null);
        setActiveBeat(0);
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

  const handlePreviewChord = (symbol: string) => {
    const voicing = getGuitarVoicing(symbol);
    guitarAudio.setTone(guitarTone);
    guitarAudio.setVolume(volume / 100);
    void guitarAudio.previewChord(voicingToMidiNotes(voicing, capo), voicing.bassString);
  };

  const toggleMastered = (symbol: string) => {
    setMasteredChords((prev) =>
      prev.includes(symbol) ? prev.filter((s) => s !== symbol) : [...prev, symbol],
    );
  };

  const inspectSummary = chords.find((c) => c.symbol === effectiveInspect);
  const masteredPct = chords.length > 0 ? Math.round((masteredChords.length / chords.length) * 100) : 0;

  return (
    <div className="space-y-5">
      {/* PHẦN 1A: Làm quen từng hợp âm xuất hiện trong bài */}
      <section className="rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
              1A. Làm quen từng hợp âm trong bài
            </h2>
            <p className="mt-0.5 text-xs text-ink-muted">
              Bấm vào từng hợp âm để xem thế tay 6 dây, nghe thử tiếng chuẩn và đánh dấu khi đã bấm sạch tiếng.
            </p>
          </div>
          <div className="flex items-center gap-2.5 text-xs font-bold text-teal-brand">
            <span>
              Đã thuộc {masteredChords.length}/{chords.length} hợp âm
            </span>
            <div className="h-2 w-24 overflow-hidden rounded-full bg-border-warm/70">
              <div
                className="h-full rounded-full bg-teal-brand transition-all"
                style={{ width: `${masteredPct}%` }}
              />
            </div>
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-5 lg:grid-cols-12">
          <div className="flex flex-wrap content-start gap-2 lg:col-span-6">
            {chords.map((item) => {
              const isSelected = item.symbol === effectiveInspect;
              const isMastered = masteredChords.includes(item.symbol);
              return (
                <div
                  key={item.symbol}
                  className={`inline-flex items-center overflow-hidden rounded-xl border transition ${
                    isSelected
                      ? 'border-teal-brand bg-teal-soft shadow-xs'
                      : isMastered
                        ? 'border-emerald-300 bg-emerald-50/70'
                        : 'border-border-warm bg-white'
                  }`}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setInspectChord(item.symbol);
                      handlePreviewChord(item.symbol);
                    }}
                    className="cursor-pointer flex items-baseline gap-1.5 px-3 py-2 text-sm hover:bg-white/60"
                  >
                    <span className={`font-extrabold ${isSelected ? 'text-teal-brand' : 'text-ink'}`}>
                      {item.symbol}
                    </span>
                    <span className="text-[11px] text-ink-muted">{item.percentage}%</span>
                  </button>
                  <button
                    type="button"
                    title={isMastered ? 'Bỏ đánh dấu đã thuộc' : 'Đánh dấu đã bấm quen hợp âm này'}
                    onClick={() => toggleMastered(item.symbol)}
                    className={`cursor-pointer border-l px-2 py-2 transition ${
                      isMastered
                        ? 'border-emerald-200 bg-emerald-500 text-white'
                        : 'border-border-warm text-ink-muted hover:bg-cell hover:text-ink'
                    }`}
                  >
                    <Check className="h-3.5 w-3.5" />
                  </button>
                </div>
              );
            })}
          </div>

          <div className="lg:col-span-6">
            <ChordDiagram
              voicing={getGuitarVoicing(effectiveInspect)}
              baseSymbol={inspectSummary?.baseSymbol}
              capo={capo}
              onPreviewChord={() => handlePreviewChord(effectiveInspect)}
            />
          </div>
        </div>
      </section>

      {/* PHẦN 1B: Luyện chuyển cặp hợp âm hay gặp nhất trong bài */}
      {activePair && (
        <section className="space-y-4 rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
                1B. Luyện chuyển cặp hợp âm hay gặp nhất trong bài
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                Chọn 1 cặp hợp âm chuyển nhiều trong bài, lặp qua lại chậm rãi để tay trái bấm gọn đúng phách 1.
              </p>
            </div>
            {isPlaying && (
              <span className="rounded-full bg-teal-soft px-3 py-1 text-xs font-bold text-teal-brand">
                Vòng {loopCount + 1} · Phách {activeBeat}/{beatsPerBar}
              </span>
            )}
          </div>

          {/* Danh sách Top cặp chuyển hợp âm */}
          <div className="flex flex-wrap gap-2">
            {transitions.map((pair) => {
              const isChosen = pair.id === activePair.id;
              return (
                <button
                  key={pair.id}
                  type="button"
                  onClick={() => setSelectedPairId(pair.id)}
                  className={`cursor-pointer inline-flex items-center gap-1.5 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                    isChosen
                      ? 'border-teal-brand bg-teal-brand text-white shadow-xs'
                      : 'border-border-warm bg-cell/70 text-ink hover:border-teal-brand/60 hover:bg-white'
                  }`}
                >
                  <span>{pair.from}</span>
                  <ArrowLeftRight className="h-3 w-3 opacity-75" />
                  <span>{pair.to}</span>
                  <span
                    className={`ml-0.5 rounded-full px-1.5 py-0.5 text-[10px] ${
                      isChosen ? 'bg-white/20 text-white' : 'bg-white text-ink-muted'
                    }`}
                  >
                    {pair.count}×
                  </span>
                </button>
              );
            })}
          </div>

          {/* 2 sơ đồ thế bấm tay 6 dây đặt song song, sáng luân phiên theo nhịp */}
          <div className="grid grid-cols-1 items-center gap-4 md:grid-cols-11">
            <div
              className={`rounded-2xl p-1 transition md:col-span-5 ${
                activeSide === 0 ? 'bg-teal-brand/15 ring-2 ring-teal-brand' : ''
              }`}
            >
              <ChordDiagram
                voicing={getGuitarVoicing(activePair.from)}
                capo={capo}
                onPreviewChord={() => handlePreviewChord(activePair.from)}
              />
            </div>

            <div className="flex flex-col items-center justify-center gap-1 text-teal-brand md:col-span-1">
              <ArrowLeftRight className="h-6 w-6" />
              <span className="text-[11px] font-bold">
                {barsPerChord} ô/thế
              </span>
            </div>

            <div
              className={`rounded-2xl p-1 transition md:col-span-5 ${
                activeSide === 1 ? 'bg-teal-brand/15 ring-2 ring-teal-brand' : ''
              }`}
            >
              <ChordDiagram
                voicing={getGuitarVoicing(activePair.to)}
                capo={capo}
                onPreviewChord={() => handlePreviewChord(activePair.to)}
              />
            </div>
          </div>

          {/* Thanh điều khiển bài tập chuyển cặp */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border-warm bg-cell/65 p-3.5 text-xs">
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                disabled={isLoadingAudio}
                onClick={() => void handleTogglePlay()}
                className={`cursor-pointer inline-flex items-center gap-2 rounded-xl px-4 py-2 text-xs font-bold text-white transition disabled:opacity-60 ${
                  isPlaying ? 'bg-rose-600 hover:bg-rose-700' : 'bg-nav-dark hover:bg-teal-brand'
                }`}
              >
                {isLoadingAudio ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : isPlaying ? (
                  <Square className="h-3.5 w-3.5 fill-current" />
                ) : (
                  <Play className="h-3.5 w-3.5 fill-current" />
                )}
                {isPlaying ? 'Dừng tập cặp' : `Tập chuyển ${activePair.from} ⇄ ${activePair.to}`}
              </button>

              <div className="inline-flex overflow-hidden rounded-lg border border-border-warm bg-white font-semibold">
                {([1, 2] as const).map((n, idx) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => setBarsPerChord(n)}
                    className={`cursor-pointer px-2.5 py-1.5 transition ${
                      idx > 0 ? 'border-l border-border-warm' : ''
                    } ${barsPerChord === n ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                  >
                    {n} ô / hợp âm
                  </button>
                ))}
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1.5 rounded-lg border border-border-warm bg-white px-2.5 py-1">
                <span className="font-bold text-ink-muted">BPM</span>
                <input
                  type="range"
                  min={40}
                  max={150}
                  value={bpm}
                  onChange={(e) => setBpm(Number(e.target.value))}
                  className="w-20 accent-teal-brand"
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
                      className={`cursor-pointer px-2 py-1.5 transition ${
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
                title="Tự động tăng +5 BPM sau mỗi 2 vòng lặp cho tới tốc độ gốc của bài"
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
                    className={`cursor-pointer px-2 py-1.5 transition ${
                      idx > 0 ? 'border-l border-border-warm' : ''
                    } ${guitarTone === opt.id ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </section>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => {
            schedulerRef.current?.stop();
            onNextStage();
          }}
          className="cursor-pointer inline-flex items-center gap-2 rounded-xl bg-teal-brand px-5 py-2.5 text-sm font-bold text-white shadow-xs transition hover:bg-teal-brand/90"
        >
          Chuyển tay ổn rồi → Sang Bước 2: Luyện tay phải
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
