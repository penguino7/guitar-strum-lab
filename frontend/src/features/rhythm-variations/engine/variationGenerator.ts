import type { StrumAction, TimeSignature } from '@/types/song';

export interface GrooveModifiers {
  /** Đổi phách 1 thành gảy dây Bass (rất hợp khoe Bass dẫn D/F#, G/B) */
  bassOnOne: boolean;
  /** Thêm cú Chát (×) ở phách mạnh phụ (phách 2 & 4 ở 4/4, hoặc phách 4 ở 6/8) */
  addChuck: boolean;
  /** Thêm cú lướt móc kép cuối ô (Fill-in) dẫn sang hợp âm tiếp theo */
  endBarFill: boolean;
  /** Đảo phách nhẹ (Syncopation) tạo cảm giác nảy và bắt tai hơn */
  syncopate: boolean;
}

export const DEFAULT_GROOVE_MODIFIERS: GrooveModifiers = {
  bassOnOne: false,
  addChuck: false,
  endBarFill: false,
  syncopate: false,
};

export const STEP_EDIT_PALETTE: StrumAction[] = ['D', 'd', 'U', 'X', 'B', '3', '2', '1', 'P', '-'];

export function cycleStepAction(current: StrumAction): StrumAction {
  const idx = STEP_EDIT_PALETTE.indexOf(current);
  return STEP_EDIT_PALETTE[(idx + 1) % STEP_EDIT_PALETTE.length];
}

function isPickingPattern(steps: StrumAction[]): boolean {
  const pluckCount = steps.filter((s) => s === '3' || s === '2' || s === '1' || s === 'P').length;
  const strumCount = steps.filter((s) => s === 'D' || s === 'd' || s === 'U').length;
  return pluckCount > strumCount;
}

/**
 * Biến tấu mẫu nhịp theo 4 công tắc kỹ thuật chuẩn nhạc lý (không làm lệch số phách).
 */
export function applyGrooveModifiers(
  baseSteps: StrumAction[],
  timeSignature: TimeSignature,
  mods: GrooveModifiers,
): StrumAction[] {
  const steps = [...baseSteps];
  const isPicking = isPickingPattern(steps);
  const len = steps.length;

  // 1. Bass phách 1
  if (mods.bassOnOne && len > 0) {
    steps[0] = 'B';
  }

  // 2. Thêm Chát (×) ở phách 2 & 4 (4/4) hoặc phách 4 (6/8)
  if (mods.addChuck) {
    if (timeSignature === '4/4' && len === 16) {
      steps[4] = 'X';
      steps[12] = 'X';
    } else if (len === 12) {
      steps[6] = 'X';
    }
  }

  // 3. Đảo phách (Syncopation)
  if (mods.syncopate) {
    if (timeSignature === '4/4' && len === 16) {
      if (isPicking) {
        // Đẩy nốt phách 3 sang móc sớm ở phách 2& (step 6) hoặc 3& (step 10)
        steps[8] = '-';
        steps[6] = 'P';
        steps[10] = '1';
      } else {
        // Bỏ phách 3 thẳng, nhấn lướt lên ở phách 2& và 3&
        steps[8] = '-';
        steps[6] = 'U';
        steps[10] = 'U';
      }
    } else if (len === 12) {
      if (isPicking) {
        steps[4] = 'P';
        steps[6] = '-';
        steps[7] = '2';
      } else {
        steps[6] = '-';
        steps[5] = 'U';
        steps[8] = 'd';
      }
    }
  }

  // 4. Dồn cuối ô (End-bar Fill-in dẫn mượt sang hợp âm sau)
  if (mods.endBarFill) {
    if (timeSignature === '4/4' && len === 16) {
      if (isPicking) {
        steps[13] = '3';
        steps[14] = '2';
        steps[15] = '1';
      } else {
        steps[13] = 'U';
        steps[14] = 'd';
        steps[15] = 'U';
      }
    } else if (len === 12) {
      if (isPicking) {
        steps[9] = '3';
        steps[10] = '2';
        steps[11] = '1';
      } else {
        steps[9] = 'U';
        steps[10] = 'd';
        steps[11] = 'U';
      }
    }
  }

  return steps;
}

/**
 * Sinh ngẫu nhiên 1 biến thể bắt tai và chuẩn nhạc lý từ mẫu hiện tại,
 * kèm mô tả tiếng Việt những thay đổi đã áp dụng để người học hiểu rõ kỹ thuật.
 */
export function generateRandomVariation(
  baseSteps: StrumAction[],
  timeSignature: TimeSignature,
): { steps: StrumAction[]; summary: string; modifiers: GrooveModifiers } {
  const isPicking = isPickingPattern(baseSteps);
  const steps = [...baseSteps];
  const notes: string[] = [];

  const modifiers: GrooveModifiers = {
    bassOnOne: Math.random() < 0.45,
    addChuck: Math.random() < 0.55,
    endBarFill: Math.random() < 0.65,
    syncopate: Math.random() < 0.5,
  };

  // Đảm bảo luôn có ít nhất 1 biến đổi rõ rệt
  if (
    !modifiers.bassOnOne &&
    !modifiers.addChuck &&
    !modifiers.endBarFill &&
    !modifiers.syncopate
  ) {
    modifiers.endBarFill = true;
    modifiers.addChuck = true;
  }

  let mutated = applyGrooveModifiers(steps, timeSignature, modifiers);

  if (modifiers.bassOnOne) notes.push('tỉa Bass phách 1');
  if (modifiers.addChuck) notes.push('thêm Chát (×)');
  if (modifiers.syncopate) notes.push('đảo phách tạo độ nảy');
  if (modifiers.endBarFill) notes.push('dồn lướt cuối ô');

  // Biến tấu thêm thứ tự dây rải hoặc cú lướt nhẹ (ghost strum) cho phong phú
  if (isPicking && mutated.length === 16 && Math.random() < 0.55) {
    const arpTemplates: StrumAction[][] = [
      ['B', '-', '3', '2', '1', '-', '2', '-', 'P', '-', '3', '-', '2', '-', '1', '-'],
      ['B', '-', '3', '-', 'P', '-', '2', '3', 'B', '-', '1', '-', '2', '-', '3', '-'],
      ['B', '-', '2', '-', '3', '-', '1', '-', '3', '-', '2', '-', 'P', '-', '3', '-'],
    ];
    const picked = arpTemplates[Math.floor(Math.random() * arpTemplates.length)];
    mutated = applyGrooveModifiers(picked, timeSignature, modifiers);
    notes.unshift('đổi câu rải arpeggio');
  } else if (!isPicking && mutated.length === 16 && Math.random() < 0.5) {
    // Thêm 1 cú quạt lướt nhẹ ở bước 2 hoặc bước 11
    if (mutated[2] === '-') {
      mutated[2] = 'd';
      notes.push('thêm quạt lướt nhẹ phách 1&');
    } else if (mutated[11] === '-') {
      mutated[11] = 'd';
      notes.push('thêm móc kép dẫn vào phách 4');
    }
  }

  return {
    steps: mutated,
    modifiers,
    summary: `Biến tấu: ${notes.join(', ')}.`,
  };
}
