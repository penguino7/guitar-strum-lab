import type { ReactNode } from 'react';
import type { RhythmPattern } from '@/types/song';
import { ACTION_META } from '../engine/patterns';

export type GrooveDisplayMode = 'groove' | 'preset';

interface CompactPatternStripProps {
  pattern: RhythmPattern;
  beatsPerBar: number;
  activeStepIndex?: number;
  hasSongGrooves?: boolean;
  grooveMode?: GrooveDisplayMode;
  onChangeGrooveMode?: (mode: GrooveDisplayMode) => void;
  /** Cho phép gắn gọn thanh PlayerBar ngay bên dưới trong cùng 1 thẻ */
  footer?: ReactNode;
}

/**
 * Thanh hiển thị mẫu điệu đệm 1 ô nhịp (sáng đèn theo bước khi phát),
 * hỗ trợ chuyển giữa Groove tay phải thật theo từng đoạn bản thu và Điệu gợi ý dễ đệm.
 */
export function CompactPatternStrip({
  pattern,
  beatsPerBar,
  activeStepIndex,
  hasSongGrooves = false,
  grooveMode = 'preset',
  onChangeGrooveMode,
  footer,
}: CompactPatternStripProps) {
  const stepsPerBeat = Math.max(1, Math.round(pattern.steps.length / beatsPerBar));
  const isSongGroove = hasSongGrooves && grooveMode === 'groove';

  return (
    <section className="rounded-2xl border border-border-warm bg-card px-5 py-4 shadow-xs">
      <div className="mb-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="font-bold text-ink">
              {isSongGroove ? 'Tay phải bản thu:' : 'Điệu đệm 1 ô nhịp:'}
            </span>
            <span className="font-extrabold text-teal-brand">{pattern.name}</span>
          </div>
          <p className="mt-0.5 text-[11px] text-ink-muted">
            {isSongGroove
              ? 'Trích xuất ổn định theo từng đoạn (Verse / Chorus) từ sóng guitar.mp3'
              : 'Tự động đổi theo cao trào (Verse → Pre-Chorus → Chorus)'}
          </p>
        </div>

        {hasSongGrooves && onChangeGrooveMode && (
          <div className="inline-flex shrink-0 overflow-hidden rounded-lg border border-border-warm bg-white text-[11px] font-semibold">
            <button
              type="button"
              onClick={() => onChangeGrooveMode('groove')}
              className={`cursor-pointer px-2.5 py-1 transition ${
                grooveMode === 'groove' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
              }`}
            >
              Groove bản thu
            </button>
            <button
              type="button"
              onClick={() => onChangeGrooveMode('preset')}
              className={`cursor-pointer border-l border-border-warm px-2.5 py-1 transition ${
                grooveMode === 'preset' ? 'bg-teal-brand text-white' : 'text-ink hover:bg-cell'
              }`}
            >
              Điệu dễ đệm
            </button>
          </div>
        )}
      </div>

      <div className="overflow-x-auto rounded-xl border border-border-warm bg-cell p-2">
        <div
          className="grid min-w-[390px] divide-x divide-border-warm"
          style={{ gridTemplateColumns: `repeat(${beatsPerBar}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: beatsPerBar }, (_, beatIdx) => {
            const beatSteps = pattern.steps.slice(
              beatIdx * stepsPerBeat,
              (beatIdx + 1) * stepsPerBeat,
            );

            return (
              <div key={beatIdx} className="px-1 py-0.5">
                {/* Hàng chấm động tác */}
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
                        <div key={globalStepIdx} className="flex h-7.5 items-center justify-center">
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

                    // Giữ ký hiệu ngắn 1–2 ký tự trong chấm tròn (dùng 'P' thay vì 'Chập' để không tràn viền)
                    const compactSymbol = action === 'P' ? 'P' : meta.symbol;

                    return (
                      <div
                        key={globalStepIdx}
                        title={`Phách ${beatIdx + 1}: ${meta.label}`}
                        className="flex h-7.5 items-center justify-center"
                      >
                        <span
                          className={`flex h-6.5 w-6.5 items-center justify-center rounded-full text-[11px] font-extrabold shadow-xs transition ${bubbleColor} ${
                            isCurrentStep ? 'scale-115 ring-3 ring-teal-brand/35' : ''
                          }`}
                        >
                          {compactSymbol}
                        </span>
                      </div>
                    );
                  })}
                </div>

                {/* Hàng nhãn phách căn thẳng tâm từng chấm (1 · e · & · a) */}
                <div
                  className="mt-1 grid items-center gap-0.5 text-center text-[10px] leading-none text-ink-muted"
                  style={{ gridTemplateColumns: `repeat(${stepsPerBeat}, minmax(0, 1fr))` }}
                >
                  {Array.from({ length: stepsPerBeat }, (_, subIdx) => {
                    if (subIdx === 0) {
                      return (
                        <span key={subIdx} className="font-extrabold text-ink">
                          {beatIdx + 1}
                        </span>
                      );
                    }
                    if (stepsPerBeat === 4) {
                      const subLabel = subIdx === 1 ? 'e' : subIdx === 2 ? '&' : 'a';
                      return (
                        <span
                          key={subIdx}
                          className={subIdx === 2 ? 'font-bold text-ink-muted' : 'opacity-45'}
                        >
                          {subLabel}
                        </span>
                      );
                    }
                    if (stepsPerBeat === 3) {
                      const subLabel = subIdx === 1 ? '2' : '3';
                      return (
                        <span key={subIdx} className="opacity-55">
                          {subLabel}
                        </span>
                      );
                    }
                    if (stepsPerBeat === 2 && subIdx === 1) {
                      return (
                        <span key={subIdx} className="font-bold text-ink-muted">
                          &amp;
                        </span>
                      );
                    }
                    return (
                      <span key={subIdx} className="opacity-45">
                        ·
                      </span>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {isSongGroove && (
        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] font-medium text-ink-muted">
          <span>
            <strong className="text-ink">B</strong> Bass
          </span>
          <span>
            <strong className="text-amber-700">P</strong> Chập dây dưới
          </span>
          <span>
            <strong className="text-rose-600">X</strong> Đập chát
          </span>
          <span>
            <strong className="text-amber-700">3/2/1</strong> Tỉa dây
          </span>
          <span>
            <strong className="text-teal-brand">↓/↑</strong> Quạt xuống/lên
          </span>
        </div>
      )}

      {footer && <div className="mt-3.5 border-t border-border-warm/80 pt-3.5">{footer}</div>}
    </section>
  );
}
