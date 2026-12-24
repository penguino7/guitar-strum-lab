import { useState } from 'react';
import { Dices, RotateCcw, Wand2 } from 'lucide-react';
import type { StrumAction, TimeSignature } from '@/types/song';
import {
  ACTION_META,
  STEP_EDIT_PALETTE,
  type GrooveModifiers,
} from '@/features/rhythm-variations';

interface PatternStepEditorProps {
  steps: StrumAction[];
  timeSignature: TimeSignature;
  beatsPerBar: number;
  modifiers: GrooveModifiers;
  mutationNote?: string;
  activeStepIndex?: number;
  onToggleModifier: (key: keyof GrooveModifiers) => void;
  onRandomize: () => void;
  onResetBase: () => void;
  onUpdateStep: (stepIndex: number, action: StrumAction) => void;
}

const MODIFIER_BUTTONS: Array<{ key: keyof GrooveModifiers; label: string; hint: string }> = [
  { key: 'bassOnOne', label: '+ Bass phách 1', hint: 'Gảy rõ dây bass ở phách 1 (rất hợp Bass dẫn)' },
  { key: 'addChuck', label: '+ Thêm Chát (×)', hint: 'Đổi phách 2 & 4 thành cú chát ngắt dây' },
  { key: 'syncopate', label: '+ Đảo phách', hint: 'Đẩy cú nhấn sang phách "&" tạo độ nảy' },
  { key: 'endBarFill', label: '+ Dồn cuối ô', hint: 'Lướt móc kép cuối ô dẫn sang hợp âm sau' },
];

export function PatternStepEditor({
  steps,
  beatsPerBar,
  modifiers,
  mutationNote,
  activeStepIndex,
  onToggleModifier,
  onRandomize,
  onResetBase,
  onUpdateStep,
}: PatternStepEditorProps) {
  const [selectedBrush, setSelectedBrush] = useState<StrumAction>('D');
  const stepsPerBeat = Math.max(1, Math.round(steps.length / beatsPerBar));

  const handleStepClick = (idx: number) => {
    // Nếu bước đang có đúng hành động của cọ -> bấm lần nữa để tắt về nghỉ ('-')
    const nextAction = steps[idx] === selectedBrush ? '-' : selectedBrush;
    onUpdateStep(idx, nextAction);
  };

  return (
    <div className="space-y-4">
      {/* Thanh công tắc biến tấu nhanh + Nút Biến tấu ngẫu nhiên */}
      <div className="flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1 text-xs font-bold text-ink-muted mr-1">
            <Wand2 className="h-3.5 w-3.5 text-teal-brand" />
            Biến tấu nhanh:
          </span>
          {MODIFIER_BUTTONS.map((btn) => {
            const isOn = modifiers[btn.key];
            return (
              <button
                key={btn.key}
                type="button"
                title={btn.hint}
                onClick={() => onToggleModifier(btn.key)}
                className={`cursor-pointer rounded-lg border px-2.5 py-1.5 text-xs font-semibold transition ${
                  isOn
                    ? 'border-teal-brand bg-teal-brand text-white shadow-xs'
                    : 'border-border-warm bg-white text-ink hover:border-teal-brand/60 hover:bg-teal-soft/40'
                }`}
              >
                {btn.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRandomize}
            className="cursor-pointer inline-flex items-center gap-1.5 rounded-lg bg-nav-dark px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-teal-brand"
          >
            <Dices className="h-3.5 w-3.5" />
            Biến tấu ngẫu nhiên
          </button>
          <button
            type="button"
            onClick={onResetBase}
            title="Khôi phục về mẫu gốc"
            className="cursor-pointer inline-flex items-center gap-1 rounded-lg border border-border-warm bg-white px-2.5 py-1.5 text-xs font-semibold text-ink-muted hover:text-ink"
          >
            <RotateCcw className="h-3.5 w-3.5" />
            Mẫu gốc
          </button>
        </div>
      </div>

      {mutationNote && (
        <div className="rounded-xl border border-teal-brand/25 bg-teal-soft/60 px-3.5 py-2 text-xs font-medium text-teal-brand">
          {mutationNote}
        </div>
      )}

      {/* Bảng chọn "cọ" tay phải để tự vẽ trực tiếp lên từng ô bước */}
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        <span className="font-bold text-ink-muted mr-1">Tự vẽ bước (chọn rồi bấm vào lưới):</span>
        {STEP_EDIT_PALETTE.map((action) => {
          const meta = ACTION_META[action];
          const isSelected = selectedBrush === action;
          return (
            <button
              key={action}
              type="button"
              onClick={() => setSelectedBrush(action)}
              title={meta.label}
              className={`cursor-pointer rounded-lg border px-2.5 py-1 text-xs font-bold transition ${
                isSelected
                  ? 'border-teal-brand bg-teal-soft text-teal-brand ring-2 ring-teal-brand/25'
                  : 'border-border-warm bg-white text-ink hover:bg-cell'
              }`}
            >
              {action === '-'
                ? 'Nghỉ'
                : action === 'd'
                  ? '↓ nhẹ'
                  : meta.symbol}
            </button>
          );
        })}
      </div>

      {/* Lưới bước tương tác trực tiếp */}
      <div className="overflow-x-auto rounded-xl border border-border-warm bg-cell p-3">
        <div
          className="grid min-w-[560px] divide-x divide-border-warm"
          style={{ gridTemplateColumns: `repeat(${beatsPerBar}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: beatsPerBar }, (_, beatIdx) => {
            const beatSteps = steps.slice(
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

                    const bubbleColor =
                      meta.kind === 'rest'
                        ? 'border border-dashed border-border-warm bg-white/70 text-ink-muted hover:border-teal-brand'
                        : meta.kind === 'chuck'
                          ? 'bg-rose-600 text-white'
                          : meta.kind === 'bass'
                            ? 'bg-nav-dark text-white'
                            : meta.kind === 'pluck'
                              ? 'bg-amber-600 text-white'
                              : action === 'd'
                                ? 'bg-teal-brand/70 text-white'
                                : 'bg-teal-brand text-white';

                    return (
                      <button
                        key={globalStepIdx}
                        type="button"
                        onClick={() => handleStepClick(globalStepIdx)}
                        title={`Bước ${globalStepIdx + 1} (Phách ${beatIdx + 1}): ${meta.label} — Bấm để đổi`}
                        className="cursor-pointer flex h-11 items-center justify-center"
                      >
                        <span
                          className={`flex h-8 min-w-8 items-center justify-center rounded-full px-1.5 text-xs font-extrabold transition ${bubbleColor} ${
                            isCurrentStep ? 'scale-115 ring-4 ring-teal-brand/40' : ''
                          }`}
                        >
                          {meta.kind === 'rest' ? '·' : meta.symbol}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="mt-1.5 flex items-center justify-between text-[10px] font-bold text-ink-muted">
                  <span>Phách {beatIdx + 1}</span>
                  {stepsPerBeat === 4 && <span className="opacity-60">&amp;</span>}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
