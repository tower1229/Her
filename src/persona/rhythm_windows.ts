export interface RhythmWindowRange {
  start: string;
  end: string;
}

export type RhythmWindow = RhythmWindowRange | { ranges: RhythmWindowRange[] };
export type RhythmWindowPatchValue = RhythmWindow | RhythmWindowRange[];

export const ALLOWED_RHYTHM_ACTIVITY_KEYS = [
  'sleep',
  'breakfast',
  'lunch',
  'dinner',
  'work_or_study',
  'exercise',
  'errands',
  'nightlife',
] as const;

export const ALLOWED_RHYTHM_ACTIVITY_KEY_SET = new Set<string>(ALLOWED_RHYTHM_ACTIVITY_KEYS);
const LOCAL_TIME_RE = /^(?:[01]\d|2[0-3]):[0-5]\d$/;

function isValidRhythmRange(value: unknown): value is RhythmWindowRange {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const rec = value as Record<string, unknown>;
  const keys = Object.keys(rec);
  if (keys.length !== 2 || !Object.prototype.hasOwnProperty.call(rec, 'start') || !Object.prototype.hasOwnProperty.call(rec, 'end')) {
    return false;
  }
  return (
    typeof rec.start === 'string'
    && typeof rec.end === 'string'
    && LOCAL_TIME_RE.test(rec.start)
    && LOCAL_TIME_RE.test(rec.end)
    && rec.start !== rec.end
  );
}

export function isValidRhythmWindowValue(value: unknown): value is RhythmWindowPatchValue {
  if (isValidRhythmRange(value)) return true;
  if (Array.isArray(value)) {
    return value.length >= 1 && value.length <= 3 && value.every(isValidRhythmRange);
  }
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const rec = value as Record<string, unknown>;
    const keys = Object.keys(rec);
    if (keys.length === 1 && keys[0] === 'ranges' && Array.isArray(rec.ranges)) {
      return rec.ranges.length >= 1 && rec.ranges.length <= 3 && rec.ranges.every(isValidRhythmRange);
    }
  }
  return false;
}

export function isRhythmSchedule(value: unknown): value is Record<string, RhythmWindow> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  return Object.values(value).every(window => !Array.isArray(window) && isValidRhythmWindowValue(window));
}
