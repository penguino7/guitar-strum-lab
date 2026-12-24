import { Sparkles } from 'lucide-react';
import type { ColorLevel } from '@/types/song';
import { COLOR_LEVEL_OPTIONS } from '../engine/harmonyEngine';

interface ColorLevelPickerProps {
  value: ColorLevel;
  onChange: (level: ColorLevel) => void;
}

export function ColorLevelPicker({ value, onChange }: ColorLevelPickerProps) {
  const activeOption = COLOR_LEVEL_OPTIONS.find((opt) => opt.id === value) ?? COLOR_LEVEL_OPTIONS[0];

  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between">
        <span className="inline-flex items-center gap-1.5 text-xs font-bold tracking-wide uppercase text-ink">
          <Sparkles className="h-3.5 w-3.5 text-teal-brand" />
          Biến tấu hợp âm màu
        </span>
        <span className="text-[11px] font-medium text-ink-muted">{activeOption.example}</span>
      </div>

      <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
        {COLOR_LEVEL_OPTIONS.map((opt) => {
          const isActive = opt.id === value;
          return (
            <button
              key={opt.id}
              type="button"
              onClick={() => onChange(opt.id)}
              className={`cursor-pointer rounded-xl border px-2.5 py-2 text-xs font-semibold transition ${
                isActive
                  ? 'border-teal-brand bg-teal-brand text-white shadow-xs'
                  : 'border-border-warm bg-white text-ink hover:border-teal-brand/50 hover:bg-teal-soft/40'
              }`}
            >
              {opt.label}
            </button>
          );
        })}
      </div>

      <p className="text-xs text-ink-muted">{activeOption.shortDesc}</p>
    </div>
  );
}
