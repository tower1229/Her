import { getHoliday } from '../lib/holidays';
import { formatDate, formatTimestampInTimeZone, parseTimestampParts, dayOfWeek } from '../lib/time-utils';
import type { City } from '../geography';

function inferSeason(month: number, hemisphere: 'northern' | 'southern'): 'spring' | 'summer' | 'autumn' | 'winter' {
  const northern: 'spring' | 'summer' | 'autumn' | 'winter' = month === 12 || month <= 2
    ? 'winter'
    : month <= 5
      ? 'spring'
      : month <= 8
        ? 'summer'
        : 'autumn';
  if (hemisphere === 'southern') {
    const flip: Record<typeof northern, typeof northern> = {
      winter: 'summer',
      summer: 'winter',
      spring: 'autumn',
      autumn: 'spring',
    };
    return flip[northern];
  }
  return northern;
}

// Calendar hints have no effect on admission, duration, location or wardrobe.
export function calendar(now: Date, city?: City, timezone?: string) {
  const local = formatTimestampInTimeZone(now, city?.timezone ?? timezone);
  const parts = parseTimestampParts(local.now)!;
  if (!city) return { ...local, weekday: dayOfWeek(parts) };
  return {
    ...local, weekday: dayOfWeek(parts), ...(city.latitude !== undefined && { season: inferSeason(parts.month, city.latitude < 0 ? 'southern' : 'northern') }),
    holiday: city.country_code === 'CN' || city.country_code === 'US' ? getHoliday(formatDate(parts), city.country_code) : null,
  };
}
