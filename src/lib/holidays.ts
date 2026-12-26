/**
 * holidays.ts — Generated static public holiday lookup (CN + US).
 *
 * Data sourced from Nager.Date API by scripts/generate-holidays.mjs.
 * No network requests or file I/O at runtime.
 */
import type { HolidayCountryCode } from './country';
import { GENERATED_HOLIDAYS } from './holidays.generated';

/**
 * Returns the public holiday name for a given date and country, or null if none.
 * Supported countries: CN, US (coverage generated at release time).
 * Falls back to null for unsupported years or countries.
 */
export function getHoliday(dateStr: string, countryCode: HolidayCountryCode = 'CN'): string | null {
  const dateMatch = dateStr.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!dateMatch) return null;

  const year = Number(dateMatch[1]);
  const date = dateMatch[0];
  const entries = GENERATED_HOLIDAYS[year + '-' + countryCode];
  if (!entries) return null;
  const match = entries.find(entry => entry.date === date);
  if (match) return match.name;

  // Observed New Year holidays can be recorded in the neighboring year's response.
  if (!date.endsWith('-12-31') && !date.endsWith('-01-01')) return null;
  const neighbor = date.endsWith('-12-31') ? year + 1 : year - 1;
  return GENERATED_HOLIDAYS[neighbor + '-' + countryCode]?.find(entry => entry.date === date)?.name ?? null;
}
