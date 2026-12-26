export const ACTIVITY_MODES = [
  'sleep',
  'bath',
  'meal',
  'work_or_study',
  'commute',
  'exercise',
  'social',
  'shopping',
  'leisure',
  'domestic',
  'errands',
  'transition',
  'rest',
  'unknown',
] as const;

export type ActivityMode = typeof ACTIVITY_MODES[number];

export type AppearanceTransition = 'inherit' | 'change_required' | 'change_allowed' | 'unknown';

export type OutfitMode =
  | 'casual_home'
  | 'casual_outing'
  | 'workwear'
  | 'sportswear'
  | 'sleepwear'
  | 'bathrobe'
  | 'dressed_up'
  | 'fresh_purchase'
  | 'unknown';

export interface AppearanceLogic {
  transition: AppearanceTransition;
  changeReason: string;
  outfitMode: OutfitMode;
}

export function isActivityMode(value: unknown): value is ActivityMode {
  return typeof value === 'string' && (ACTIVITY_MODES as readonly string[]).includes(value);
}
