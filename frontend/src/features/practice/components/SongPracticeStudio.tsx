import { useMemo, useState } from 'react';
import { ArrowLeft, Hand, ListMusic, Music2, Sparkles } from 'lucide-react';
import type { ColorLevel, RhythmStyle, SongAnalysis } from '@/types/song';
import {
  buildColoredBars,
  summarizeChords,
} from '@/features/chord-harmony';
import { RHYTHM_STYLE_META } from '@/features/rhythm-variations';
import type { GuitarTone } from '@/features/guitar-player';
import {
  extractChordTransitions,
  extractRepresentativeLoop,
} from '../engine/songPracticeExtractor';
import { LeftHandDrillStage } from './LeftHandDrillStage';
import { RightHandDrillStage } from './RightHandDrillStage';
import { FullSongPracticeStage } from './FullSongPracticeStage';

type PracticeStep = 'left-hand' | 'right-hand' | 'full-song';

interface SongPracticeStudioProps {
  song: SongAnalysis;
  capo: number;
  colorLevel: ColorLevel;
  selectedStyle: RhythmStyle;
  guitarTone: GuitarTone;
  volume: number;
  initialStep?: PracticeStep;
  initialPatternId?: string;
  onChangeTone: (tone: GuitarTone) => void;
  onBackToSong: () => void;
  onGoToLibrary: () => void;
}

const STEP_ITEMS: Array<{
  id: PracticeStep;
  stepNum: string;
  title: string;
  subtitle: string;
  icon: typeof Hand;
}> = [
  {
    id: 'left-hand',
    stepNum: 'Bước 1',
    title: 'Tay trái · Hợp âm',
    subtitle: 'Thuộc thế bấm & luyện chuyển cặp hợp âm khó trong bài',
    icon: Hand,
  },
  {
    id: 'right-hand',
    stepNum: 'Bước 2',
    title: 'Tay phải · Rải & Quạt',
    subtitle: 'Luyện đúng điệu đệm của bài từ chậm đến nhanh',
    icon: Music2,
  },
  {
    id: 'full-song',
    stepNum: 'Bước 3',
    title: 'Ghép đoạn & Cả bài',
    subtitle: 'Đánh trọn từng đoạn cùng giọng hát gốc hoặc guitar mẫu',
    icon: Sparkles,
  },
];

export function SongPracticeStudio({
  song,
  capo,
  colorLevel,
  selectedStyle,
  guitarTone,
  volume,
  initialStep = 'left-hand',
  initialPatternId,
  onChangeTone,
  onBackToSong,
  onGoToLibrary,
}: SongPracticeStudioProps) {
  const [step, setStep] = useState<PracticeStep>(initialStep);

  const { playKey, coloredBars } = useMemo(
    () => buildColoredBars(song.bars, song.key, capo, colorLevel),
    [song.bars, song.key, capo, colorLevel],
  );

  const chordSummary = useMemo(
    () => summarizeChords(coloredBars, playKey),
    [coloredBars, playKey],
  );

  const transitions = useMemo(
    () => extractChordTransitions(coloredBars, 6),
    [coloredBars],
  );

  const representativeLoop = useMemo(
    () => extractRepresentativeLoop(coloredBars),
    [coloredBars],
  );

  return (
    <div className="space-y-5">
      {/* Đầu trang: Đang luyện bài nào + Nút chuyển nhanh */}
      <section className="rounded-2xl border border-border-warm bg-card px-5 py-4 shadow-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded-full bg-teal-soft px-2.5 py-0.5 text-[11px] font-bold uppercase text-teal-brand">
                Lộ trình luyện bài
              </span>
              <h1 className="truncate text-xl font-extrabold tracking-tight text-ink sm:text-2xl">
                {song.title}
              </h1>
            </div>
            <div className="mt-2 flex flex-wrap items-center gap-1.5 text-xs font-semibold text-ink-muted">
              <span className="rounded-full bg-cell px-2.5 py-0.5 text-ink">
                Tông {song.key}
              </span>
              <span className="rounded-full bg-cell px-2.5 py-0.5 text-ink">
                {capo === 0 ? `Không Capo (thế ${playKey})` : `Capo ${capo} · thế ${playKey}`}
              </span>
              <span className="rounded-full bg-cell px-2.5 py-0.5 text-ink">
                ~{Math.round(song.bpm)} BPM · {song.timeSignature}
              </span>
              <span className="rounded-full bg-teal-soft px-2.5 py-0.5 text-teal-brand">
                Điệu {RHYTHM_STYLE_META[selectedStyle].label}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs font-semibold">
            <button
              type="button"
              onClick={onBackToSong}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-xl border border-border-warm bg-white px-3 py-2 text-ink transition hover:border-teal-brand/60 hover:bg-cell"
            >
              <ArrowLeft className="h-3.5 w-3.5" />
              Chi tiết bài hát
            </button>
            <button
              type="button"
              onClick={onGoToLibrary}
              className="cursor-pointer inline-flex items-center gap-1.5 rounded-xl border border-border-warm bg-white px-3 py-2 text-ink transition hover:border-teal-brand/60 hover:bg-cell"
            >
              <ListMusic className="h-3.5 w-3.5 text-teal-brand" />
              Đổi bài khác
            </button>
          </div>
        </div>

        {/* Thanh 3 bước luyện tập */}
        <div className="mt-4 grid grid-cols-1 gap-2.5 md:grid-cols-3">
          {STEP_ITEMS.map((item) => {
            const Icon = item.icon;
            const isActive = step === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setStep(item.id)}
                className={`cursor-pointer flex items-start gap-3 rounded-xl border px-4 py-3 text-left transition ${
                  isActive
                    ? 'border-teal-brand bg-teal-soft/75 shadow-xs ring-1 ring-teal-brand/25'
                    : 'border-border-warm bg-cell/50 hover:border-teal-brand/50 hover:bg-white'
                }`}
              >
                <div
                  className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                    isActive ? 'bg-teal-brand text-white' : 'bg-white text-teal-brand border border-border-warm'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                </div>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-teal-brand">
                      {item.stepNum}
                    </span>
                    <span className="text-sm font-extrabold text-ink">{item.title}</span>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-ink-muted">{item.subtitle}</p>
                </div>
              </button>
            );
          })}
        </div>
      </section>

      {/* Nội dung từng bước (mount độc lập để đổi bước tự dừng sạch âm thanh của bước cũ) */}
      {step === 'left-hand' && (
        <LeftHandDrillStage
          songId={song.videoId}
          chords={chordSummary}
          transitions={transitions}
          capo={capo}
          originalBpm={song.bpm}
          timeSignature={song.timeSignature}
          beatsPerBar={song.beatsPerBar}
          guitarTone={guitarTone}
          volume={volume}
          onChangeTone={onChangeTone}
          onNextStage={() => setStep('right-hand')}
        />
      )}

      {step === 'right-hand' && (
        <RightHandDrillStage
          song={song}
          coloredBars={coloredBars}
          selectedStyle={selectedStyle}
          timeSignature={song.timeSignature}
          chords={chordSummary}
          representativeLoop={representativeLoop}
          capo={capo}
          originalBpm={song.bpm}
          beatsPerBar={song.beatsPerBar}
          guitarTone={guitarTone}
          volume={volume}
          initialPatternId={initialPatternId}
          onChangeTone={onChangeTone}
          onNextStage={() => setStep('full-song')}
        />
      )}

      {step === 'full-song' && (
        <FullSongPracticeStage
          song={song}
          coloredBars={coloredBars}
          playKey={playKey}
          capo={capo}
          selectedStyle={selectedStyle}
          guitarTone={guitarTone}
          volume={volume}
          onChangeTone={onChangeTone}
        />
      )}
    </div>
  );
}
