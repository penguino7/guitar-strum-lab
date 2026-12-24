const SHARP_NOTES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'] as const;
const FLAT_NOTES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'] as const;

const FLAT_KEYS = new Set(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Dm', 'Gm', 'Cm', 'Fm', 'Bbm', 'Ebm']);

const NOTE_TO_SEMITONE: Record<string, number> = {
  C: 0,
  'B#': 0,
  'C#': 1,
  Db: 1,
  D: 2,
  'D#': 3,
  Eb: 3,
  E: 4,
  Fb: 4,
  F: 5,
  'E#': 5,
  'F#': 6,
  Gb: 6,
  G: 7,
  'G#': 8,
  Ab: 8,
  A: 9,
  'A#': 10,
  Bb: 10,
  B: 11,
  Cb: 11,
};

export interface ParsedChord {
  root: string;
  quality: string;
  bass?: string;
}

export function noteToSemitone(note: string): number {
  const cleaned = note.trim();
  const value = NOTE_TO_SEMITONE[cleaned];
  return value === undefined ? 0 : value;
}

export function semitoneToNote(semitone: number, preferFlats = false): string {
  const normalized = ((semitone % 12) + 12) % 12;
  return preferFlats ? FLAT_NOTES[normalized] : SHARP_NOTES[normalized];
}

export function shouldPreferFlats(key: string): boolean {
  return FLAT_KEYS.has(key.trim());
}

export function parseChord(symbol: string): ParsedChord {
  const trimmed = symbol.trim();
  const [mainPart, bassPart] = trimmed.split('/');
  const match = /^([A-G][#b]?)(.*)$/.exec(mainPart);
  if (!match) {
    return { root: 'C', quality: '' };
  }
  return {
    root: match[1],
    quality: match[2] ?? '',
    bass: bassPart ? bassPart.trim() : undefined,
  };
}

export function formatChord(parsed: ParsedChord): string {
  return `${parsed.root}${parsed.quality}${parsed.bass ? `/${parsed.bass}` : ''}`;
}

export function transposeNote(note: string, semitones: number, preferFlats = false): string {
  const base = noteToSemitone(note);
  return semitoneToNote(base + semitones, preferFlats);
}

export function transposeChord(symbol: string, semitones: number, preferFlats = false): string {
  if (semitones === 0) return symbol;
  const parsed = parseChord(symbol);
  const nextRoot = transposeNote(parsed.root, semitones, preferFlats);
  const nextBass = parsed.bass ? transposeNote(parsed.bass, semitones, preferFlats) : undefined;
  return formatChord({
    root: nextRoot,
    quality: parsed.quality,
    bass: nextBass,
  });
}

export function isMinorQuality(quality: string): boolean {
  return quality.startsWith('m') && !quality.startsWith('maj');
}

export interface ScaleDegreeInfo {
  /** Bậc số nguyên 1..7 nếu gần đúng âm giai, hoặc 0 nếu ngoài âm giai */
  degree: number;
  numeral: string;
  isDiatonic: boolean;
}

const MAJOR_SCALE_OFFSETS = [0, 2, 4, 5, 7, 9, 11];
const MAJOR_NUMERALS = ['I', 'II', 'III', 'IV', 'V', 'VI', 'VII'];
const MAJOR_DIATONIC_MINOR = [false, true, true, false, false, true, true];

const MINOR_SCALE_OFFSETS = [0, 2, 3, 5, 7, 8, 10];
const MINOR_NUMERALS = ['i', 'ii', 'III', 'iv', 'v', 'VI', 'VII'];
const MINOR_DIATONIC_MINOR = [true, true, false, true, true, false, false];

/**
 * Xác định bậc hòa âm (I, ii, iii, IV, V, vi...) và kiểm tra hợp âm có nằm trong tông không.
 */
export function getScaleDegree(chordSymbol: string, keySymbol: string): ScaleDegreeInfo {
  const parsedKey = parseChord(keySymbol);
  const keyIsMinor = isMinorQuality(parsedKey.quality);
  const keySemi = noteToSemitone(parsedKey.root);

  const parsedChord = parseChord(chordSymbol);
  const chordSemi = noteToSemitone(parsedChord.root);
  const chordIsMinor = isMinorQuality(parsedChord.quality);
  const interval = ((chordSemi - keySemi) % 12 + 12) % 12;

  const offsets = keyIsMinor ? MINOR_SCALE_OFFSETS : MAJOR_SCALE_OFFSETS;
  const numerals = keyIsMinor ? MINOR_NUMERALS : MAJOR_NUMERALS;
  const diatonicMinor = keyIsMinor ? MINOR_DIATONIC_MINOR : MAJOR_DIATONIC_MINOR;

  const scaleIdx = offsets.indexOf(interval);
  if (scaleIdx !== -1) {
    const baseNum = numerals[scaleIdx];
    const numeral = chordIsMinor ? baseNum.toLowerCase() : baseNum.toUpperCase();
    const isDiatonic = chordIsMinor === diatonicMinor[scaleIdx];
    return {
      degree: scaleIdx + 1,
      numeral,
      isDiatonic,
    };
  }

  // Chromatic / borrowed chords (ví dụ bVII, bVI, bIII)
  const chromaticLabels: Record<number, string> = {
    1: 'bII',
    3: 'bIII',
    6: '#IV',
    8: 'bVI',
    10: 'bVII',
  };
  const raw = chromaticLabels[interval] ?? '?';
  const numeral = chordIsMinor ? raw.toLowerCase() : raw;
  return { degree: 0, numeral, isDiatonic: false };
}

/**
 * Tính tông thế bấm sau khi kẹp capo (capo tăng N ngăn -> thế bấm hạ N bán cung).
 */
export function getPlayKey(concertKey: string, capo: number): string {
  const parsed = parseChord(concertKey);
  const nextSemi = ((noteToSemitone(parsed.root) - capo) % 12 + 12) % 12;
  // Ưu tiên tên nốt thân thiện với thế bấm guitar (G, C, D, A, E, Am, Em, Dm)
  const preferFlats = [1, 3, 8, 10].includes(nextSemi) && nextSemi !== 1 && nextSemi !== 6;
  const nextRoot = semitoneToNote(nextSemi, preferFlats);
  return `${nextRoot}${parsed.quality}`;
}
