import { Loader2, Play, Square, Volume2 } from 'lucide-react';
import type { GuitarTone } from '../engine/guitarAudio';

interface PlayerBarProps {
  isPlaying: boolean;
  isLoadingAudio: boolean;
  bpm: number;
  originalBpm: number;
  guitarTone: GuitarTone;
  metronomeEnabled: boolean;
  volume: number; // 0..100
  activeBarIndex?: number;
  activeChordSymbol?: string;
  activePatternName?: string;
  onTogglePlay: () => void;
  onChangeBpm: (bpm: number) => void;
  onChangeTone: (tone: GuitarTone) => void;
  onToggleMetronome: () => void;
  onChangeVolume: (vol: number) => void;
}

const SPEED_PRESETS = [
  { label: '75%', ratio: 0.75 },
  { label: '85%', ratio: 0.85 },
  { label: '100%', ratio: 1 },
];

export function PlayerBar({
  isPlaying,
  isLoadingAudio,
  bpm,
  originalBpm,
  guitarTone,
  metronomeEnabled,
  volume,
  activeBarIndex,
  activeChordSymbol,
  activePatternName,
  onTogglePlay,
  onChangeBpm,
  onChangeTone,
  onToggleMetronome,
  onChangeVolume,
}: PlayerBarProps) {
  return (
    <section className="rounded-2xl border border-border-warm bg-card p-4 shadow-xs">
      <div className="flex flex-wrap items-center justify-between gap-4">
        {/* Nút Play / Stop + Trạng thái đang phát */}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={isLoadingAudio}
            onClick={onTogglePlay}
            className={`cursor-pointer inline-flex items-center gap-2 rounded-xl px-5 py-2.5 text-sm font-bold text-white shadow-xs transition disabled:opacity-60 ${
              isPlaying
                ? 'bg-rose-600 hover:bg-rose-700'
                : 'bg-nav-dark hover:bg-teal-brand'
            }`}
          >
            {isLoadingAudio ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Đang tải tiếng đàn...
              </>
            ) : isPlaying ? (
              <>
                <Square className="h-4 w-4 fill-current" />
                Dừng đệm
              </>
            ) : (
              <>
                <Play className="h-4 w-4 fill-current" />
                Nghe guitar đệm mẫu
              </>
            )}
          </button>

          {isPlaying && activeBarIndex !== undefined && (
            <div className="inline-flex items-center gap-2 rounded-xl border border-teal-brand/30 bg-teal-soft px-3 py-1.5 text-xs font-semibold text-teal-brand">
              <span className="h-2 w-2 animate-pulse rounded-full bg-teal-brand" />
              <span>Ô {activeBarIndex + 1}</span>
              {activeChordSymbol && (
                <span className="rounded bg-white px-1.5 py-0.5 font-extrabold text-ink">
                  {activeChordSymbol}
                </span>
              )}
              {activePatternName && (
                <span className="hidden text-teal-brand/85 sm:inline">· {activePatternName}</span>
              )}
            </div>
          )}
        </div>

        {/* Chỉnh BPM + tốc độ nhanh */}
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-2 rounded-xl border border-border-warm bg-cell/70 px-3 py-1.5 text-xs">
            <span className="font-bold text-ink-muted">BPM</span>
            <input
              type="range"
              min={40}
              max={150}
              value={bpm}
              onChange={(e) => onChangeBpm(Number(e.target.value))}
              className="w-24 accent-teal-brand"
            />
            <span className="min-w-[34px] text-right font-extrabold text-ink">{bpm}</span>
          </div>

          <div className="inline-flex overflow-hidden rounded-xl border border-border-warm bg-white text-xs font-semibold">
            {SPEED_PRESETS.map((preset, i) => {
              const targetBpm = Math.max(40, Math.round(originalBpm * preset.ratio));
              const isMatch = Math.abs(bpm - targetBpm) <= 1;
              return (
                <button
                  key={preset.label}
                  type="button"
                  onClick={() => onChangeBpm(targetBpm)}
                  className={`cursor-pointer px-2.5 py-1.5 transition ${
                    i > 0 ? 'border-l border-border-warm' : ''
                  } ${isMatch ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'}`}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>

        {/* Loại đàn + Metronome + Âm lượng */}
        <div className="flex flex-wrap items-center gap-2.5">
          <div className="inline-flex overflow-hidden rounded-xl border border-border-warm bg-white text-xs font-semibold">
            <button
              type="button"
              onClick={() => onChangeTone('acoustic_guitar_steel')}
              className={`cursor-pointer px-2.5 py-1.5 transition ${
                guitarTone === 'acoustic_guitar_steel'
                  ? 'bg-teal-brand text-white'
                  : 'text-ink hover:bg-cell'
              }`}
            >
              Dây sắt
            </button>
            <button
              type="button"
              onClick={() => onChangeTone('acoustic_guitar_nylon')}
              className={`cursor-pointer border-l border-border-warm px-2.5 py-1.5 transition ${
                guitarTone === 'acoustic_guitar_nylon'
                  ? 'bg-teal-brand text-white'
                  : 'text-ink hover:bg-cell'
              }`}
            >
              Dây nilon
            </button>
          </div>

          <button
            type="button"
            onClick={onToggleMetronome}
            className={`cursor-pointer rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              metronomeEnabled
                ? 'border-teal-brand bg-teal-soft text-teal-brand'
                : 'border-border-warm bg-white text-ink-muted hover:bg-cell'
            }`}
          >
            {metronomeEnabled ? '✓ Kèm nhịp' : 'Kèm nhịp'}
          </button>

          <div className="flex items-center gap-1.5 rounded-xl border border-border-warm bg-white px-2.5 py-1.5">
            <Volume2 className="h-3.5 w-3.5 text-ink-muted" />
            <input
              type="range"
              min={10}
              max={100}
              value={volume}
              onChange={(e) => onChangeVolume(Number(e.target.value))}
              className="w-16 accent-teal-brand"
              aria-label="Âm lượng tiếng guitar"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
