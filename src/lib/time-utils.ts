export interface TimestampParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
  offset?: string;
}

const TIMESTAMP_RE = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(Z|[+-]\d{2}:\d{2})?$/;

export function parseTimestampParts(timestamp: string): TimestampParts | null {
  const match = timestamp.trim().match(TIMESTAMP_RE);
  if (!match) return null;

  return {
    year: Number(match[1]),
    month: Number(match[2]),
    day: Number(match[3]),
    hour: Number(match[4]),
    minute: Number(match[5]),
    second: Number(match[6]),
    offset: match[7],
  };
}

export function formatDate(parts: TimestampParts): string {
  return `${parts.year}-${String(parts.month).padStart(2, '0')}-${String(parts.day).padStart(2, '0')}`;
}

export function formatTime(parts: TimestampParts): string {
  return `${String(parts.hour).padStart(2, '0')}:${String(parts.minute).padStart(2, '0')}:${String(parts.second).padStart(2, '0')}`;
}

function formatTimestamp(parts: TimestampParts, includeOffset = true): string {
  const base = `${formatDate(parts)}T${formatTime(parts)}`;
  return includeOffset && parts.offset ? `${base}${parts.offset}` : base;
}

/** Convert an instant to civil time fields for a fixed numeric offset (e.g. +08:00) or UTC when offset omitted. */
function toPartsAtInstant(d: Date, offset?: string): TimestampParts {
  if (!offset || offset === 'Z') {
    const base = {
      year: d.getUTCFullYear(),
      month: d.getUTCMonth() + 1,
      day: d.getUTCDate(),
      hour: d.getUTCHours(),
      minute: d.getUTCMinutes(),
      second: d.getUTCSeconds(),
    };
    return offset === 'Z' ? { ...base, offset: 'Z' } : base;
  }
  const m = offset.match(/^([+-])(\d{2}):(\d{2})$/);
  if (!m) {
    return toPartsAtInstant(d, undefined);
  }
  const sign = m[1] === '+' ? 1 : -1;
  const offsetMin = sign * (parseInt(m[2], 10) * 60 + parseInt(m[3], 10));
  const shifted = new Date(d.getTime() + offsetMin * 60_000);
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
    hour: shifted.getUTCHours(),
    minute: shifted.getUTCMinutes(),
    second: shifted.getUTCSeconds(),
    offset,
  };
}

/**
 * Add minutes to a canonical timeline timestamp.
 * Uses the offset embedded in the string (e.g. +08:00 or Z) as a fixed numeric offset, not an IANA timezone
 * (no DST rules). Returns null if the input is not parseable.
 */
export function addMinutesToTimestampString(timestamp: string, deltaMinutes: number): string | null {
  const parts = parseTimestampParts(timestamp);
  if (!parts) return null;
  const normOffset = parts.offset && parts.offset !== 'Z' ? parts.offset : undefined;
  const iso =
    normOffset != null
      ? `${formatDate(parts)}T${formatTime(parts)}${normOffset}`
      : `${formatDate(parts)}T${formatTime(parts)}Z`;
  const d = new Date(iso);
  if (isNaN(d.getTime())) return null;
  d.setTime(d.getTime() + deltaMinutes * 60_000);
  const out = toPartsAtInstant(d, parts.offset === 'Z' ? 'Z' : normOffset);
  return formatTimestamp(out, true);
}

export function dayOfWeek(parts: TimestampParts): number {
  return new Date(Date.UTC(parts.year, parts.month - 1, parts.day)).getUTCDay();
}

export function formatTimestampInTimeZone(
  date: Date,
  preferredTimeZone?: string,
): { now: string; timezone: string } {
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const hostTz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const candidateTz = (preferredTimeZone || '').trim() || hostTz;

  const formatForTz = (tz: string): { now: string; timezone: string } | null => {
    try {
      const dtf = new Intl.DateTimeFormat('en-CA', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
      const parts = dtf.formatToParts(date);
      const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
      const year = Number(get('year'));
      const month = Number(get('month'));
      const day = Number(get('day'));
      let hour = Number(get('hour'));
      if (hour === 24) hour = 0;
      const minute = Number(get('minute'));
      const second = Number(get('second'));
      if (![year, month, day, hour, minute, second].every(Number.isFinite)) return null;

      // Compute exact UTC offset in minutes by comparing local wall-clock treated as UTC against date.getTime()
      const wallAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, second);
      const offsetMinutes = Math.round((wallAsUtcMs - date.getTime()) / 60_000);
      const sign = offsetMinutes >= 0 ? '+' : '-';
      const abs = Math.abs(offsetMinutes);
      const offsetStr = `${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`;
      return {
        now: `${year}-${pad2(month)}-${pad2(day)}T${pad2(hour)}:${pad2(minute)}:${pad2(second)}${offsetStr}`,
        timezone: tz,
      };
    } catch {
      return null;
    }
  };

  return formatForTz(candidateTz) ?? formatForTz(hostTz) ?? {
    now: date.toISOString().replace(/\.\d{3}Z$/, '+00:00'),
    timezone: 'UTC',
  };
}
