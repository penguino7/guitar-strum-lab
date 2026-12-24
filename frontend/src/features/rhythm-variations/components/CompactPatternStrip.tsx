import type { RhythmPattern } from '@/types/song';
import { ACTION_META } from '../engine/patterns';

interface CompactPatternStripProps {
  pattern: RhythmPattern;
  beatsPerBar: number;
  activeStepIndex?: number;
}

/**
 * Thanh nhỏ gọn chỉ hiển thị đúng 1 ô nhịp cách đánh đang áp dụng (sáng đèn theo bước khi phát),
 * dùng trên trang Chi tiết bài hát để tránh lặp bảng chọn điệu/biến thể với trang Luyện tập.
 */
export function CompactPatternStrip({
  pattern,
  beatsPerBar,
  activeStepIndex,
}: CompactPatternStripProps) {
  const stepsPerBeat = Math.max(1, Math.round(pattern.steps.length / beatsPerBar));

  return (
    <section className="rounded-2xl border border-border-warm bg-card px-5 py-4 shadow-xs">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <span className="font-bold text-ink">
          Cách đánh 1 ô nhịp:{' '}
          <span className="text-teal-brand">{pattern.name}</span>
        </span>
        <span className="text-[11px] text-ink-muted">
          Tự động đổi theo cao trào bài hát (Verse → Pre-Chorus → Chorus)
        </span>
      </div>

      <div className="overflow-x-auto rounded-xl border border-border-warm bg-cell p-2">
        <div
          className="grid min-w-[410px] divide-x divide-border-warm"
          style={{ gridTemplateColumns: `repeat(${beatsPerBar}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: beatsPerBar }, (_, beatIdx) => {
            const beatSteps = pattern.steps.slice(
              beatIdx * stepsPerBeat,
              (beatIdx + 1) * stepsPerBeat,
            );

            return (
              <div key={beatIdx} className="px-1 py-0.5">
                <div
                  className="grid items-center gap-0.5"
                  style={{ gridTemplateColumns: `repeat(${stepsPerBeat}, minmax(0, 1fr))` }}
                >
                  {beatSteps.map((action, subIdx) => {
                    const globalStepIdx = beatIdx * stepsPerBeat + subIdx;
                    const meta = ACTION_META[action];
                    const isCurrentStep = activeStepIndex === globalStepIdx;

                    if (meta.kind === 'rest') {
                      return (
                        <div key={globalStepIdx} className="flex h-8 items-center justify-center">
                          <span
                            className={`flex h-6 w-6 items-center justify-center rounded-full border border-dashed border-border-warm bg-white/60 text-[10px] text-ink-muted transition ${
                              isCurrentStep ? 'scale-110 border-teal-brand bg-teal-soft' : ''
                            }`}
                          >
                            ·
                          </span>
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
                        className="flex h-8 items-center justify-center"
                      >
                        <span
                          className={`flex h-6.5 min-w-6.5 items-center justify-center rounded-full px-1 text-[11px] font-extrabold shadow-xs transition ${bubbleColor} ${
                            isCurrentStep ? 'scale-115 ring-3 ring-teal-brand/35' : ''
                          }`}
                        >
                          {meta.symbol}
                        </span>
                      </div>
                    );
                  })}
                </div>

                <div className="mt-1 flex items-center justify-between text-[10px] font-bold text-ink-muted">
                  <span>Phách {beatIdx + 1}</span>
                  {stepsPerBeat === 4 && <span className="opacity-60">&amp;</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
