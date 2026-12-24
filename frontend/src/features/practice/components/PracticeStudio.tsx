import { useEffect, useMemo, useRef, useState } from 'react';
import { Gauge, Minus, Plus, SlidersHorizontal, Sparkles } from 'lucide-react';
import type { ColorLevel, RhythmPattern, RhythmStyle, StrumAction } from '@/types/song';
import {
  buildColoredBars,
  ChordDiagram,
  ColorLevelPicker,
  getGuitarVoicing,
  voicingToMidiNotes,
} from '@/features/chord-harmony';
import {
  applyGrooveModifiers,
  DEFAULT_GROOVE_MODIFIERS,
  generateRandomVariation,
  getPatternsForStyle,
  RHYTHM_STYLE_META,
  type GrooveModifiers,
} from '@/features/rhythm-variations';
import {
  guitarAudio,
  GuitarPlaybackScheduler,
  PlayerBar,
  type GuitarTone,
  type PlayableBar,
  type PlaybackStateSnapshot,
} from '@/features/guitar-player';
import {
  parseProgressionText,
  PRACTICE_PRESETS,
  type PracticeLaunchPayload,
} from '../engine/practicePresets';
import { PatternStepEditor } from './PatternStepEditor';

interface PracticeStudioProps {
  initialPayload?: PracticeLaunchPayload | null;
}

const ALL_STYLES: RhythmStyle[] = [
  'ballad',
  'funk',
  'blue',
  'bossa-nova',
  'disco',
  'bolero',
  'slow-rock',
  'valse',
];

export function PracticeStudio({ initialPayload }: PracticeStudioProps) {
  const defaultPreset = PRACTICE_PRESETS[0];

  const [activePresetId, setActivePresetId] = useState<string>(
    initialPayload ? 'custom-from-song' : defaultPreset.id,
  );
  const [progressionText, setProgressionText] = useState<string>(
    initialPayload?.progressionText ?? defaultPreset.progressionText,
  );
  const [baseKey, setBaseKey] = useState<string>(initialPayload?.key ?? defaultPreset.key);
  const [transposeShift, setTransposeShift] = useState<number>(0); // bán cung dịch tông (-5..+7)
  const [colorLevel, setColorLevel] = useState<ColorLevel>(
    initialPayload?.colorLevel ?? defaultPreset.recommendedColor,
  );

  // Điệu & Biến thể tùy biến
  const [style, setStyle] = useState<RhythmStyle>(initialPayload?.style ?? defaultPreset.style);
  const stylePatterns = useMemo(() => getPatternsForStyle(style), [style]);
  const [basePatternId, setBasePatternId] = useState<string>(stylePatterns[0].id);
  const [modifiers, setModifiers] = useState<GrooveModifiers>(DEFAULT_GROOVE_MODIFIERS);
  const [customSteps, setCustomSteps] = useState<StrumAction[]>(stylePatterns[0].steps);
  const [mutationNote, setMutationNote] = useState<string | undefined>(undefined);

  // Audio & Speed Trainer
  const [bpm, setBpm] = useState<number>(initialPayload?.bpm ?? defaultPreset.bpm);
  const [baseBpm, setBaseBpm] = useState<number>(initialPayload?.bpm ?? defaultPreset.bpm);
  const [guitarTone, setGuitarTone] = useState<GuitarTone>('acoustic_guitar_steel');
  const [metronomeEnabled, setMetronomeEnabled] = useState<boolean>(false);
  const [volume, setVolume] = useState<number>(85);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoadingAudio, setIsLoadingAudio] = useState(false);

  // Speed Trainer state
  const [speedTrainerOn, setSpeedTrainerOn] = useState<boolean>(false);
  const [speedStepBpm, setSpeedStepBpm] = useState<number>(4);
  const [speedEveryLoops, setSpeedEveryLoops] = useState<number>(2);
  const [targetBpm, setTargetBpm] = useState<number>(
    Math.min(130, (initialPayload?.bpm ?? defaultPreset.bpm) + 16),
  );
  const [completedLoops, setCompletedLoops] = useState<number>(0);

  // Visual highlight state
  const [activeBarIndex, setActiveBarIndex] = useState<number | undefined>(undefined);
  const [activeStepIndex, setActiveStepIndex] = useState<number | undefined>(undefined);
  const [selectedChord, setSelectedChord] = useState<string>('');
  const [selectedColorNote, setSelectedColorNote] = useState<string | undefined>(undefined);

  const schedulerRef = useRef<GuitarPlaybackScheduler | null>(null);

  const styleMeta = RHYTHM_STYLE_META[style];
  const timeSignature = styleMeta.timeSignature;
  const beatsPerBar = timeSignature === '6/8' ? 6 : 4;

  const basePattern = useMemo(
    () => stylePatterns.find((p) => p.id === basePatternId) ?? stylePatterns[0],
    [stylePatterns, basePatternId],
  );

  // Đồng bộ nếu người dùng vừa bấm "Gửi vòng chính từ Bài hát sang luyện tập"
  useEffect(() => {
    if (!initialPayload) return;
    schedulerRef.current?.stop();
    setActivePresetId('custom-from-song');
    setProgressionText(initialPayload.progressionText);
    setBaseKey(initialPayload.key);
    setTransposeShift(0);
    setColorLevel(initialPayload.colorLevel);
    setStyle(initialPayload.style);
    const pats = getPatternsForStyle(initialPayload.style);
    setBasePatternId(pats[0].id);
    setModifiers(DEFAULT_GROOVE_MODIFIERS);
    setCustomSteps(pats[0].steps);
    setMutationNote(undefined);
    setBpm(initialPayload.bpm);
    setBaseBpm(initialPayload.bpm);
    setTargetBpm(Math.min(135, initialPayload.bpm + 16));
    setCompletedLoops(0);
  }, [initialPayload]);

  // Parse chuỗi hợp âm + áp dụng dịch tông & Hợp âm màu
  const rawBars = useMemo(
    () => parseProgressionText(progressionText, beatsPerBar, bpm),
    [progressionText, beatsPerBar, bpm],
  );

  const { playKey, coloredBars } = useMemo(
    () => buildColoredBars(rawBars, baseKey, -transposeShift, colorLevel),
    [rawBars, baseKey, transposeShift, colorLevel],
  );

  const activeCustomPattern: RhythmPattern = useMemo(
    () => ({
      ...basePattern,
      name: mutationNote ? `${basePattern.name} (Biến tấu)` : basePattern.name,
      steps: customSteps,
    }),
    [basePattern, customSteps, mutationNote],
  );

  const playableBars: PlayableBar[] = useMemo(
    () =>
      coloredBars.map((bar) => ({
        barIndex: bar.barIndex,
        pattern: activeCustomPattern,
        chords: bar.chords.map((evt) => {
          const voicing = getGuitarVoicing(evt.displayChord);
          return {
            beat: evt.beat,
            symbol: evt.displayChord,
            midiNotes: voicingToMidiNotes(voicing, 0),
            bassString: voicing.bassString,
          };
        }),
      })),
    [coloredBars, activeCustomPattern],
  );

  // Refs cho Scheduler & Speed Trainer đọc real-time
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

  const speedRef = useRef({ speedTrainerOn, speedStepBpm, speedEveryLoops, targetBpm });
  speedRef.current = { speedTrainerOn, speedStepBpm, speedEveryLoops, targetBpm };

  useEffect(() => {
    const scheduler = new GuitarPlaybackScheduler(
      guitarAudio,
      () => snapshotRef.current,
      (evt) => {
        setActiveBarIndex(evt.barIndex);
        setActiveStepIndex(evt.stepIndex);
        if (evt.chordSymbol) {
          setSelectedChord(evt.chordSymbol);
        }
      },
      () => {
        setIsPlaying(false);
        setActiveBarIndex(undefined);
        setActiveStepIndex(undefined);
      },
      () => {
        setCompletedLoops((prev) => {
          const next = prev + 1;
          const cfg = speedRef.current;
          if (cfg.speedTrainerOn && next % cfg.speedEveryLoops === 0) {
            setBpm((curr) => Math.min(cfg.targetBpm, curr + cfg.speedStepBpm));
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

  const handleSelectPreset = (presetId: string) => {
    const preset = PRACTICE_PRESETS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(preset.id);
    setProgressionText(preset.progressionText);
    setBaseKey(preset.key);
    setTransposeShift(0);
    setColorLevel(preset.recommendedColor);
    setStyle(preset.style);
    const pats = getPatternsForStyle(preset.style);
    setBasePatternId(pats[0].id);
    setModifiers(DEFAULT_GROOVE_MODIFIERS);
    setCustomSteps(pats[0].steps);
    setMutationNote(undefined);
    setBpm(preset.bpm);
    setBaseBpm(preset.bpm);
    setTargetBpm(Math.min(135, preset.bpm + 16));
    setCompletedLoops(0);
  };

  const handleChangeStyle = (nextStyle: RhythmStyle) => {
    setStyle(nextStyle);
    const pats = getPatternsForStyle(nextStyle);
    setBasePatternId(pats[0].id);
    setModifiers(DEFAULT_GROOVE_MODIFIERS);
    setCustomSteps(pats[0].steps);
    setMutationNote(undefined);
  };

  const handleSelectBasePattern = (patternId: string) => {
    const found = stylePatterns.find((p) => p.id === patternId);
    if (!found) return;
    setBasePatternId(found.id);
    setModifiers(DEFAULT_GROOVE_MODIFIERS);
    setCustomSteps(found.steps);
    setMutationNote(undefined);
  };

  const handleToggleModifier = (key: keyof GrooveModifiers) => {
    const nextMods: GrooveModifiers = { ...modifiers, [key]: !modifiers[key] };
    setModifiers(nextMods);
    setCustomSteps(applyGrooveModifiers(basePattern.steps, timeSignature, nextMods));
    setMutationNote(undefined);
  };

  const handleRandomize = () => {
    const result = generateRandomVariation(basePattern.steps, timeSignature);
    setModifiers(result.modifiers);
    setCustomSteps(result.steps);
    setMutationNote(result.summary);
  };

  const handleResetBase = () => {
    setModifiers(DEFAULT_GROOVE_MODIFIERS);
    setCustomSteps(basePattern.steps);
    setMutationNote(undefined);
  };

  const handleUpdateStep = (stepIndex: number, action: StrumAction) => {
    setCustomSteps((prev) => {
      const next = [...prev];
      next[stepIndex] = action;
      return next;
    });
    setMutationNote('Đã chỉnh tay thủ công trên lưới bước.');
  };

  const handleTogglePlay = async () => {
    const scheduler = schedulerRef.current;
    if (!scheduler) return;
    if (isPlaying) {
      scheduler.stop();
      return;
    }
    setIsLoadingAudio(true);
    try {
      setCompletedLoops(0);
      guitarAudio.setTone(guitarTone);
      guitarAudio.setVolume(volume / 100);
      await guitarAudio.ensureLoaded(guitarTone);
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
    void guitarAudio.previewChord(voicingToMidiNotes(voicing, 0), voicing.bassString);
  };

  // Hợp âm đang hiển thị sơ đồ 6 dây (tự chạy theo nhạc khi đang phát!)
  const firstChord = coloredBars[0]?.chords[0];
  const displayChordSymbol = selectedChord || firstChord?.displayChord || 'G';
  const matchedEvent = coloredBars
    .flatMap((b) => b.chords)
    .find((c) => c.displayChord === displayChordSymbol);
  const activeVoicing = getGuitarVoicing(displayChordSymbol);

  return (
    <div className="space-y-5">
      {/* Header giới thiệu phòng tập */}
      <section className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-soft px-3 py-1 text-xs font-bold text-teal-brand">
              <Sparkles className="h-3.5 w-3.5" />
              Phòng luyện tay phải &amp; Hợp âm màu
            </span>
            <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-ink sm:text-3xl">
              Luyện tập tự do &amp; Chế biến thể điệu
            </h1>
            <p className="mt-1 text-sm text-ink-muted">
              Chọn vòng hợp âm hoặc tự gõ bất kỳ, phối 4 mức hợp âm màu và biến tấu hàng chục kiểu
              rải / quạt chả / chát ngay trên lưới nhịp.
            </p>
          </div>
          {initialPayload && activePresetId === 'custom-from-song' && (
            <div className="rounded-xl border border-teal-brand/30 bg-teal-soft/70 px-3.5 py-2 text-xs font-semibold text-teal-brand">
              Đang tập vòng trích từ: <span className="font-extrabold">{initialPayload.title}</span>
            </div>
          )}
        </div>

        {/* Preset vòng hợp âm kinh điển */}
        <div className="mt-4 flex flex-wrap gap-2">
          {PRACTICE_PRESETS.map((preset) => {
            const isActive = activePresetId === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                onClick={() => handleSelectPreset(preset.id)}
                className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
                  isActive
                    ? 'border-nav-dark bg-nav-dark text-white'
                    : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                }`}
              >
                {preset.name}
              </button>
            );
          })}
        </div>
      </section>

      {/* Khu vực 2 cột: Trái = Vòng hợp âm & Màu | Phải = Sơ đồ 6 dây chạy theo nhịp */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <section className="space-y-4 rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
          <div>
            <label
              htmlFor="practice-progression"
              className="block text-xs font-extrabold tracking-wide uppercase text-ink"
            >
              1. Vòng hợp âm tập (ngăn cách ô bằng dấu phẩy `,` — 2 hợp âm chung ô cách bằng dấu cách)
            </label>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input
                id="practice-progression"
                type="text"
                value={progressionText}
                onChange={(e) => {
                  setProgressionText(e.target.value);
                  setActivePresetId('custom');
                }}
                placeholder="vd: G, D, Em, C hoặc G, C, Bm E, Am D"
                className="min-w-[220px] flex-1 rounded-xl border border-border-warm bg-white px-3.5 py-2.5 text-sm font-semibold text-ink focus:border-teal-brand focus:outline-none"
              />

              <div className="inline-flex items-center rounded-xl border border-border-warm bg-white text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setTransposeShift((t) => Math.max(-5, t - 1))}
                  className="cursor-pointer px-2.5 py-2.5 text-ink hover:bg-cell"
                  title="Hạ nửa cung"
                >
                  <Minus className="h-3.5 w-3.5" />
                </button>
                <span className="min-w-[82px] text-center text-ink">
                  Tông {playKey} {transposeShift !== 0 && `(${transposeShift > 0 ? '+' : ''}${transposeShift})`}
                </span>
                <button
                  type="button"
                  onClick={() => setTransposeShift((t) => Math.min(7, t + 1))}
                  className="cursor-pointer px-2.5 py-2.5 text-ink hover:bg-cell"
                  title="Tăng nửa cung"
                >
                  <Plus className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </div>

          <div className="border-t border-border-warm pt-4">
            <ColorLevelPicker
              value={colorLevel}
              onChange={(lvl) => {
                setColorLevel(lvl);
                setSelectedChord('');
                setSelectedColorNote(undefined);
              }}
            />
          </div>

          {/* Lưới ô vòng tập gọn đẹp */}
          <div className="border-t border-border-warm pt-4">
            <div className="mb-2 text-xs font-bold text-ink-muted">
              Vòng đang tập ({coloredBars.length} ô · bấm vào ô để nghe thử hợp âm):
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {coloredBars.map((bar) => {
                const isPlayingBar = activeBarIndex === bar.barIndex;
                return (
                  <div
                    key={bar.barIndex}
                    className={`rounded-xl border border-l-[3px] p-2.5 transition ${
                      isPlayingBar
                        ? 'border-teal-brand border-l-teal-brand bg-teal-soft shadow-xs ring-2 ring-teal-brand/30'
                        : 'border-border-warm border-l-teal-brand bg-cell'
                    }`}
                  >
                    <div className="flex flex-wrap items-center gap-1.5">
                      {bar.chords.map((evt, idx) => {
                        const isUpgraded = evt.displayChord !== evt.baseChord;
                        return (
                          <button
                            key={`${bar.barIndex}-${idx}`}
                            type="button"
                            onClick={() => {
                              setSelectedChord(evt.displayChord);
                              setSelectedColorNote(evt.colorNote);
                              handlePreviewChord(evt.displayChord);
                            }}
                            className="cursor-pointer rounded-md px-1.5 py-0.5 text-left transition hover:bg-white/70"
                          >
                            <span
                              className={`text-sm font-extrabold ${
                                isUpgraded ? 'text-teal-brand' : 'text-ink'
                              }`}
                            >
                              {evt.displayChord}
                            </span>
                            {isUpgraded && (
                              <span className="ml-1 text-[10px] text-ink-muted line-through">
                                {evt.baseChord}
                              </span>
                            )}
                          </button>
                        );
                      })}
                    </div>
                    <div className="mt-1 text-[10px] font-medium text-ink-muted">
                      Ô {bar.barIndex + 1}
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </section>

        {/* Cột phải: Sơ đồ thế bấm 6 dây sống động tự chạy theo hợp âm đang phát */}
        <section className="flex flex-col justify-between gap-4 rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
          <div>
            <div className="flex items-center justify-between">
              <h2 className="text-sm font-extrabold tracking-wide uppercase text-ink">
                Thế bấm 6 dây theo nhịp
              </h2>
              {isPlaying && (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-teal-soft px-2.5 py-0.5 text-[11px] font-bold text-teal-brand">
                  <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-teal-brand" />
                  Đang tự nhảy theo vòng
                </span>
              )}
            </div>
            <p className="mt-1 text-xs text-ink-muted">
              Khi bấm Phát, sơ đồ tay trái tự đổi theo đúng hợp âm màu đang đánh để bạn nhìn tập theo.
            </p>
          </div>

          <ChordDiagram
            voicing={activeVoicing}
            baseSymbol={matchedEvent?.baseChord}
            colorNote={selectedColorNote ?? matchedEvent?.colorNote}
            onPreviewChord={() => handlePreviewChord(displayChordSymbol)}
          />

          {/* Speed Trainer Strip */}
          <div className="rounded-xl border border-border-warm bg-cell/70 p-3.5 text-xs">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label className="cursor-pointer inline-flex items-center gap-2 font-bold text-ink">
                <input
                  type="checkbox"
                  checked={speedTrainerOn}
                  onChange={(e) => setSpeedTrainerOn(e.target.checked)}
                  className="h-4 w-4 accent-teal-brand"
                />
                <Gauge className="h-4 w-4 text-teal-brand" />
                Tự tăng tốc dần (Speed Trainer)
              </label>

              {isPlaying && (
                <span className="font-semibold text-teal-brand">
                  Đã tập {completedLoops} vòng
                </span>
              )}
            </div>

            {speedTrainerOn && (
              <div className="mt-2.5 flex flex-wrap items-center gap-2 text-ink-muted">
                <span>Tăng</span>
                <select
                  value={speedStepBpm}
                  onChange={(e) => setSpeedStepBpm(Number(e.target.value))}
                  className="rounded-lg border border-border-warm bg-white px-2 py-1 font-semibold text-ink"
                >
                  <option value={2}>+2 BPM</option>
                  <option value={4}>+4 BPM</option>
                  <option value={5}>+5 BPM</option>
                </select>
                <span>sau mỗi</span>
                <select
                  value={speedEveryLoops}
                  onChange={(e) => setSpeedEveryLoops(Number(e.target.value))}
                  className="rounded-lg border border-border-warm bg-white px-2 py-1 font-semibold text-ink"
                >
                  <option value={1}>1 vòng</option>
                  <option value={2}>2 vòng</option>
                  <option value={4}>4 vòng</option>
                </select>
                <span>tới đích</span>
                <input
                  type="number"
                  min={50}
                  max={150}
                  value={targetBpm}
                  onChange={(e) => setTargetBpm(Number(e.target.value))}
                  className="w-16 rounded-lg border border-border-warm bg-white px-2 py-1 font-bold text-ink"
                />
                <span>BPM</span>
              </div>
            )}
          </div>
        </section>
      </div>

      {/* Thanh phát tiếng Guitar */}
      <PlayerBar
        isPlaying={isPlaying}
        isLoadingAudio={isLoadingAudio}
        bpm={bpm}
        originalBpm={baseBpm}
        guitarTone={guitarTone}
        metronomeEnabled={metronomeEnabled}
        volume={volume}
        activeBarIndex={activeBarIndex}
        activeChordSymbol={displayChordSymbol}
        activePatternName={activeCustomPattern.name}
        onTogglePlay={() => void handleTogglePlay()}
        onChangeBpm={setBpm}
        onChangeTone={(nextTone) => {
          setGuitarTone(nextTone);
          guitarAudio.setTone(nextTone);
        }}
        onToggleMetronome={() => setMetronomeEnabled((m) => !m)}
        onChangeVolume={(v) => {
          setVolume(v);
          guitarAudio.setVolume(v / 100);
        }}
      />

      {/* Xưởng chế biến thể điệu tay phải */}
      <section className="space-y-4 rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
        <div>
          <h2 className="inline-flex items-center gap-2 text-sm font-extrabold tracking-wide uppercase text-ink">
            <SlidersHorizontal className="h-4 w-4 text-teal-brand" />
            2. Xưởng biến thể tay phải ({stylePatterns.length} mẫu có sẵn + tự biến tấu)
          </h2>
          <p className="mt-1 text-xs text-ink-muted">{styleMeta.shortDesc}</p>
        </div>

        {/* Chọn điệu */}
        <div className="flex flex-wrap gap-1.5">
          {ALL_STYLES.map((st) => {
            const isCurrent = st === style;
            return (
              <button
                key={st}
                type="button"
                onClick={() => handleChangeStyle(st)}
                className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                  isCurrent
                    ? 'border-nav-dark bg-nav-dark text-white'
                    : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
                }`}
              >
                {RHYTHM_STYLE_META[st].label} ({RHYTHM_STYLE_META[st].timeSignature})
              </button>
            );
          })}
        </div>

        {/* Danh sách toàn bộ biến thể có sẵn của điệu */}
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
          {stylePatterns.map((pat) => {
            const isSelected = pat.id === basePattern.id;
            return (
              <button
                key={pat.id}
                type="button"
                onClick={() => handleSelectBasePattern(pat.id)}
                className={`cursor-pointer flex flex-col items-start rounded-xl border p-3 text-left transition ${
                  isSelected
                    ? 'border-teal-brand bg-teal-soft/60 shadow-xs'
                    : 'border-border-warm bg-white hover:border-teal-brand/50'
                }`}
              >
                <span className="text-xs font-bold text-ink">{pat.name}</span>
                <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink-muted">
                  {pat.description}
                </p>
              </button>
            );
          })}
        </div>

        {/* Trình chỉnh sửa bước + Công tắc biến tấu nhanh + Biến tấu ngẫu nhiên */}
        <div className="border-t border-border-warm pt-4">
          <PatternStepEditor
            steps={customSteps}
            timeSignature={timeSignature}
            beatsPerBar={beatsPerBar}
            modifiers={modifiers}
            mutationNote={mutationNote}
            activeStepIndex={activeStepIndex}
            onToggleModifier={handleToggleModifier}
            onRandomize={handleRandomize}
            onResetBase={handleResetBase}
            onUpdateStep={handleUpdateStep}
          />
        </div>
      </section>
    </div>
  );
}
