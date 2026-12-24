import { SlidersHorizontal, Sparkles } from 'lucide-react';
import type { EnergyLevel, RhythmPattern, RhythmStyle, TimeSignature } from '@/types/song';
import { ACTION_META, RHYTHM_STYLE_META } from '../engine/patterns';
import {
  getCompatibleStyles,
  getPatternsForStyle,
  type VariationMode,
} from '../engine/variationEngine';

interface RhythmPatternPanelProps {
  timeSignature: TimeSignature;
  beatsPerBar: number;
  selectedStyle: RhythmStyle;
  variationMode: VariationMode;
  activePattern: RhythmPattern;
  /** Bước hiện tại đang chạy (0..15 hoặc 0..11) — dùng ở Bước 4 để chạy sáng đèn theo nhạc */
  activeStepIndex?: number;
  onChangeStyle: (style: RhythmStyle) => void;
  onChangeVariationMode: (mode: VariationMode) => void;
  onSelectPattern: (patternId: string) => void;
}

const ENERGY_BADGE: Record<EnergyLevel, { label: string; className: string }> = {
  low: { label: 'Nhẹ · Verse', className: 'bg-emerald-50 text-emerald-700 border-emerald-200' },
  medium: { label: 'Vừa · Pre', className: 'bg-amber-50 text-amber-700 border-amber-200' },
  high: { label: 'Mạnh · Chorus', className: 'bg-rose-50 text-rose-700 border-rose-200' },
};

export function RhythmPatternPanel({
  timeSignature,
  beatsPerBar,
  selectedStyle,
  variationMode,
  activePattern,
  activeStepIndex,
  onChangeStyle,
  onChangeVariationMode,
  onSelectPattern,
}: RhythmPatternPanelProps) {
  const compatibleStyles = getCompatibleStyles(timeSignature);
  const stylePatterns = getPatternsForStyle(selectedStyle);
  const stepsPerBeat = Math.max(1, Math.round(activePattern.steps.length / beatsPerBar));

  return (
    <section className="rounded-2xl border border-border-warm bg-card p-6 shadow-xs">
      {/* Tiêu đề & chuyển chế độ Tự động / Cố định */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="inline-flex items-center gap-2 text-sm font-extrabold tracking-wide uppercase text-ink">
            <SlidersHorizontal className="h-4 w-4 text-teal-brand" />
            Cách đánh 1 ô nhịp &amp; Biến thể điệu
          </h2>
          <p className="mt-1 text-xs text-ink-muted">
            {RHYTHM_STYLE_META[selectedStyle].shortDesc}
          </p>
        </div>

        <div className="inline-flex overflow-hidden rounded-xl border border-border-warm bg-white text-xs font-semibold">
          <button
            type="button"
            onClick={() => onChangeVariationMode('auto')}
            className={`cursor-pointer inline-flex items-center gap-1.5 px-3 py-2 transition ${
              variationMode === 'auto'
                ? 'bg-teal-brand text-white'
                : 'text-ink hover:bg-cell'
            }`}
          >
            <Sparkles className="h-3.5 w-3.5" />
            Tự đổi theo cao trào
          </button>
          <button
            type="button"
            onClick={() => onChangeVariationMode('fixed')}
            className={`cursor-pointer border-l border-border-warm px-3 py-2 transition ${
              variationMode === 'fixed'
                ? 'bg-teal-brand text-white'
                : 'text-ink hover:bg-cell'
            }`}
          >
            Cố định 1 biến thể
          </button>
        </div>
      </div>

      {/* Hàng chọn Điệu & Biến thể */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold text-ink-muted">Điệu ({timeSignature}):</span>
        {compatibleStyles.map((style) => {
          const isCurrent = style === selectedStyle;
          return (
            <button
              key={style}
              type="button"
              onClick={() => onChangeStyle(style)}
              className={`cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                isCurrent
                  ? 'border-nav-dark bg-nav-dark text-white'
                  : 'border-border-warm bg-white text-ink hover:border-teal-brand/60'
              }`}
            >
              {RHYTHM_STYLE_META[style].label}
            </button>
          );
        })}
      </div>

      {/* Chọn nhanh các biến thể của điệu hiện tại */}
      <div className="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
        {stylePatterns.map((pattern) => {
          const isSelected = pattern.id === activePattern.id;
          const badge = ENERGY_BADGE[pattern.energy];
          return (
            <button
              key={pattern.id}
              type="button"
              onClick={() => {
                onSelectPattern(pattern.id);
                onChangeVariationMode('fixed');
              }}
              className={`cursor-pointer flex flex-col items-start rounded-xl border p-3 text-left transition ${
                isSelected
                  ? 'border-teal-brand bg-teal-soft/60 shadow-xs'
                  : 'border-border-warm bg-white hover:border-teal-brand/50'
              }`}
            >
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-xs font-bold text-ink">{pattern.name}</span>
                <span
                  className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${badge.className}`}
                >
                  {badge.label}
                </span>
              </div>
              <p className="mt-1 line-clamp-2 text-[11px] leading-relaxed text-ink-muted">
                {pattern.description}
              </p>
            </button>
          );
        })}
      </div>

      {/* Thanh trực quan "Cách đánh 1 ô nhịp" (chia đúng phách như ảnh 5 + hỗ trợ rải & chát) */}
      <div className="mt-5">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
          <span className="font-bold text-ink">
            Mẫu đang hiển thị: <span className="text-teal-brand">{activePattern.name}</span>
          </span>
          {variationMode === 'auto' && (
            <span className="text-[11px] text-ink-muted">
              Khi phát bài, máy sẽ tự chuyển giữa Rải nhẹ (Verse) → Rải dày (Pre) → Quạt chả (Chorus)
            </span>
          )}
        </div>

        <div className="overflow-x-auto rounded-xl border border-border-warm bg-cell p-3">
          <div
            className="grid min-w-[540px] divide-x divide-border-warm"
            style={{ gridTemplateColumns: `repeat(${beatsPerBar}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: beatsPerBar }, (_, beatIdx) => {
              const beatSteps = activePattern.steps.slice(
                beatIdx * stepsPerBeat,
                (beatIdx + 1) * stepsPerBeat,
              );

              return (
                <div key={beatIdx} className="px-2 py-1">
                  <div
                    className="grid items-center gap-1"
                    style={{ gridTemplateColumns: `repeat(${stepsPerBeat}, minmax(0, 1fr))` }}
                  >
                    {beatSteps.map((action, subIdx) => {
                      const globalStepIdx = beatIdx * stepsPerBeat + subIdx;
                      const meta = ACTION_META[action];
                      const isCurrentStep = activeStepIndex === globalStepIdx;

                      if (meta.kind === 'rest') {
                        return (
                          <div
                            key={globalStepIdx}
                            className="flex h-10 items-center justify-center"
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full transition ${
                                isCurrentStep ? 'scale-150 bg-teal-brand' : 'bg-border-warm'
                              }`}
                            />
                          </div>
                        );
                      }

                      const bubbleColor =
                        meta.kind === 'chuck'
                          ? 'bg-rose-600 text-white'
                          : meta.kind === 'bass'
                            ? 'bg-nav-dark text-white'
                            : meta.kind === 'pluck'
                              ? 'bg-amber-600 text-white'
                              : action === 'd'
                                ? 'bg-teal-brand/70 text-white'
                                : 'bg-teal-brand text-white';

                      return (
                        <div
                          key={globalStepIdx}
                          title={`Phách ${beatIdx + 1}: ${meta.label}`}
                          className="flex h-10 items-center justify-center"
                        >
                          <span
                            className={`flex h-8 min-w-8 items-center justify-center rounded-full px-1.5 text-xs font-extrabold shadow-xs transition ${bubbleColor} ${
                              isCurrentStep ? 'scale-115 ring-4 ring-teal-brand/35' : ''
                            }`}
                          >
                            {meta.symbol}
                          </span>
                        </div>
                      );
                    })}
                  </div>

                  {/* Số phách bên dưới */}
                  <div className="mt-1.5 flex items-center justify-between text-[10px] font-bold text-ink-muted">
                    <span>Phách {beatIdx + 1}</span>
                    {stepsPerBeat === 4 && <span className="opacity-60">&amp;</span>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Chú thích ký hiệu */}
        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-[11px] text-ink-muted">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-teal-brand text-[10px] font-bold text-white">
              ↓
            </span>
            Quạt xuống / lên (↑)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-rose-600 text-[10px] font-bold text-white">
              ×
            </span>
            Chát (đập tắt dây)
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-nav-dark text-[10px] font-bold text-white">
              B
            </span>
            Dây bass chủ đạo
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-amber-600 text-[10px] font-bold text-white">
              3
            </span>
            Rải dây 3–2–1 / Chập 3 dây dưới
          </span>
        </div>
      </div>
    </section>
  );
}
