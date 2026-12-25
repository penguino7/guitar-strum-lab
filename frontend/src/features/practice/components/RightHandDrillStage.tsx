import { useEffect, useMemo, useRef, useState } from 'react';
import { Activity, ArrowRight, Flame, Loader2, Music2, Play, Square } from 'lucide-react';
import { resolveMediaUrl } from '@/lib/apiClient';
import type { RhythmStyle, SongAnalysis, TimeSignature } from '@/types/song';
import {
  getGuitarVoicing,
  RightHandHighway,
  voicingToMidiNotes,
  type ChordSummaryItem,
  type ColoredBar,
  type LoopRange,
} from '@/features/chord-harmony';
import {
  CompactPatternStrip,
  discoveredPatternToRhythmPattern,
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
import { extractSongSections } from '../engine/songPracticeExtractor';

interface RightHandDrillStageProps {
  song: SongAnalysis;
  coloredBars: ColoredBar[];
  selectedStyle: RhythmStyle;
  timeSignature: TimeSignature;
  chords: ChordSummaryItem[];
  representativeLoop: ColoredBar[];
  capo: number;
  originalBpm: number;
  beatsPerBar: number;
  guitarTone: GuitarTone;
  volume: number;
  initialPatternId?: string;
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
  song,
  coloredBars,
  selectedStyle,
  timeSignature,
  chords,
  representativeLoop,
  capo,
  originalBpm,
  beatsPerBar,
  guitarTone,
  volume,
  initialPatternId,
  onChangeTone,
  onNextStage,
}: RightHandDrillStageProps) {
  const songId = song.videoId;
  const hasFollowData =
    (song.rightHandEvents?.length ?? 0) > 0 || (song.tabNotes?.length ?? 0) > 0;
  // Mặc định mở thẳng "Theo mẫu nhịp" với Mẫu A / B / C chuẩn nhạc lý (đủ nốt, mượt, dễ tập ngay!)
  const [drillMode, setDrillMode] = useState<'pattern' | 'follow'>('pattern');
  const songSections = useMemo(() => extractSongSections(coloredBars), [coloredBars]);
  const [followLoopRange, setFollowLoopRange] = useState<LoopRange | null>(() => {
    const first = songSections[0];
    return first ? { startBar: first.startBar, endBar: Math.min(first.endBar, first.startBar + 7) } : null;
  });

  const guitarAudioUrl = resolveMediaUrl(song.audioUrls?.guitar);
  const originalAudioUrl = resolveMediaUrl(song.audioUrls?.original);

  const discoveredPatternsList = useMemo(
    () =>
      (song.pickingDiscovery?.patterns ?? []).map((dp) => ({
        dp,
        corePattern: discoveredPatternToRhythmPattern(dp, false, selectedStyle, timeSignature),
        fullPattern: discoveredPatternToRhythmPattern(dp, true, selectedStyle, timeSignature),
      })),
    [song.pickingDiscovery, selectedStyle, timeSignature],
  );

  const stylePatterns = useMemo(() => getPatternsForStyle(selectedStyle), [selectedStyle]);
  const hasRealSongPatterns = discoveredPatternsList.length > 0;

  const allPatterns = useMemo(
    () =>
      hasRealSongPatterns
        ? discoveredPatternsList.flatMap((x) => [x.fullPattern, x.corePattern])
        : stylePatterns,
    [hasRealSongPatterns, discoveredPatternsList, stylePatterns],
  );

  const [selectedPatternId, setSelectedPatternId] = useState<string>(
    initialPatternId || allPatterns[0]?.id || '',
  );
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
    setSelectedPatternId(initialPatternId || allPatterns[0]?.id || '');
    setHoldChord(chords[0]?.symbol ?? 'Am');
    setBpm(Math.max(45, Math.min(140, Math.round(originalBpm * 0.75))));
    setLoopCount(0);
    setDrillMode('pattern');
  }, [songId, selectedStyle, originalBpm, hasRealSongPatterns, hasFollowData, initialPatternId]);

  const activePattern =
    allPatterns.find((p) => p.id === selectedPatternId) ?? allPatterns[0];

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
      {/* Thanh chuyển đổi 2 chế độ luyện tay phải: Rải theo bản thu (6 dây) vs Theo mẫu nhịp */}
      {hasFollowData && (
        <section className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-teal-brand/25 bg-teal-soft/45 px-5 py-3.5 text-xs">
          <div>
            <div className="font-extrabold text-ink">Chọn cách luyện tay phải</div>
            <p className="mt-0.5 text-[11px] text-ink-muted">
              <strong>Rải theo bản thu</strong> giúp đánh theo từng dây gảy &amp; đập chát y hệt nghệ sĩ;{' '}
              <strong>Theo mẫu nhịp</strong> giúp thuộc khung điệu cơ bản.
            </p>
          </div>
          <div className="inline-flex overflow-hidden rounded-xl border border-border-warm bg-white font-semibold shadow-2xs">
            <button
              type="button"
              onClick={() => {
                schedulerRef.current?.stop();
                setDrillMode('follow');
              }}
              className={`cursor-pointer inline-flex items-center gap-1.5 px-3.5 py-2 transition ${
                drillMode === 'follow' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
              }`}
            >
              <Activity className="h-3.5 w-3.5" />
              Rải theo bản thu (6 dây)
            </button>
            <button
              type="button"
              onClick={() => setDrillMode('pattern')}
              className={`cursor-pointer inline-flex items-center gap-1.5 border-l border-border-warm px-3.5 py-2 transition ${
                drillMode === 'pattern' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
              }`}
            >
              <Music2 className="h-3.5 w-3.5" />
              Theo mẫu nhịp
            </button>
          </div>
        </section>
      )}

      {drillMode === 'follow' && hasFollowData ? (
        <section className="space-y-4 rounded-2xl border border-border-warm bg-card p-5 shadow-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
                2. Rải theo bản thu (Follow Along 6 dây)
              </h2>
              <p className="mt-0.5 text-xs text-ink-muted">
                Chọn đoạn nhạc muốn tập lặp bên dưới, hạ tốc độ xuống 50%–75% rồi đánh theo các dây
                đang trượt vào vạch đánh.
              </p>
            </div>
          </div>

          {/* Chọn nhanh đoạn lặp (Intro / Verse / Chorus...) */}
          {songSections.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              <button
                type="button"
                onClick={() => setFollowLoopRange(null)}
                className={`cursor-pointer rounded-lg border px-2.5 py-1 font-semibold transition ${
                  followLoopRange === null
                    ? 'border-teal-brand bg-teal-brand text-white'
                    : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                }`}
              >
                Cả bài
              </button>
              {songSections.map((seg) => {
                const isSelected =
                  followLoopRange !== null &&
                  followLoopRange.startBar === seg.startBar &&
                  followLoopRange.endBar === seg.endBar;
                return (
                  <button
                    key={seg.id}
                    type="button"
                    onClick={() =>
                      setFollowLoopRange({ startBar: seg.startBar, endBar: seg.endBar })
                    }
                    className={`cursor-pointer rounded-lg border px-2.5 py-1 font-semibold transition ${
                      isSelected
                        ? 'border-teal-brand bg-teal-brand text-white'
                        : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                    }`}
                  >
                    {seg.label} (Ô {seg.startBar + 1}–{seg.endBar + 1})
                  </button>
                );
              })}
            </div>
          )}

          <RightHandHighway
            bars={coloredBars}
            rightHandEvents={song.rightHandEvents}
            tabNotes={song.tabNotes}
            tabSource={song.tabSource}
            capo={capo}
            loopRange={followLoopRange}
            guitarTone={guitarTone}
            volume={volume}
            practiceAudioUrl={guitarAudioUrl || originalAudioUrl}
            practiceAudioLabel={guitarAudioUrl ? 'Tiếng Guitar gốc' : 'Bản thu gốc'}
          />
        </section>
      ) : (
        <>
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

        {/* 0. Các kiểu đệm chuẩn khớp theo cao trào & nhịp của bài (Mẫu A / B / C) */}
        {discoveredPatternsList.length > 0 && (
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] font-bold uppercase tracking-wide text-emerald-700">
              <span>Cách đệm chuẩn theo bài (Mẫu A / B / C)</span>
              <span className="font-medium normal-case text-ink-muted">
                Khớp theo cao trào từng đoạn · đủ nốt, chắc phách 1
              </span>
            </div>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {discoveredPatternsList.map(({ dp, corePattern, fullPattern }) => {
                const isCoreChosen = corePattern.id === activePattern.id;
                const isFullChosen = fullPattern.id === activePattern.id;
                const isChosen = isCoreChosen || isFullChosen;
                return (
                  <div
                    key={dp.id}
                    className={`rounded-xl border p-3.5 text-left transition ${
                      isChosen
                        ? 'border-emerald-500 bg-emerald-50/60 shadow-xs ring-1 ring-emerald-400/30'
                        : 'border-emerald-300/60 bg-emerald-50/20 hover:border-emerald-400'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <span className="text-xs font-extrabold text-ink">
                        Mẫu {dp.id} · {dp.name}
                      </span>
                      <span className="shrink-0 rounded-full border border-emerald-300 bg-white px-2 py-0.5 text-[10px] font-bold text-emerald-700">
                        {dp.coveragePct}%
                      </span>
                    </div>
                    <p className="mt-1 text-[11px] text-ink-muted">{fullPattern.description}</p>
                    <div className="mt-2.5 flex items-center gap-1.5 text-[11px] font-semibold">
                      <button
                        type="button"
                        onClick={() => setSelectedPatternId(fullPattern.id)}
                        className={`cursor-pointer rounded-lg px-2.5 py-1 transition ${
                          isFullChosen
                            ? 'bg-emerald-600 text-white'
                            : 'border border-border-warm bg-white text-ink hover:bg-cell'
                        }`}
                      >
                        Bản đầy đủ
                      </button>
                      {dp.variationCount > 0 && (
                        <button
                          type="button"
                          onClick={() => setSelectedPatternId(corePattern.id)}
                          className={`cursor-pointer rounded-lg px-2.5 py-1 transition ${
                            isCoreChosen
                              ? 'bg-emerald-600 text-white'
                              : 'border border-border-warm bg-white text-ink hover:bg-cell'
                          }`}
                        >
                          Bản rút gọn (dễ)
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        )}

        {/* Chỉ hiển thị mẫu điệu cơ bản khi bài cũ/demo chưa có dữ liệu bóc từ bản thu */}
        {!hasRealSongPatterns && (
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
        )}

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
        </>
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
          Quen tay phải rồi → Sang Bước 3: Luyện ghép cả bài
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}
