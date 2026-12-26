import { parseTimestampParts } from './time-utils';

function normalize(s: string): string {
  return s.toLowerCase().replace(/[\s\p{P}]/gu, '');
}

export function halfHourTimelineBucket(timestamp: string): string {
  const parts = parseTimestampParts(timestamp);
  if (!parts) return 'unknown_time';
  const hours = String(parts.hour).padStart(2, '0');
  const minutes = parts.minute >= 30 ? '30' : '00';
  return `${hours}:${minutes}`;
}

export function computeFingerprint(input: {
  timestamp: string;
  location: string;
  action: string;
  date?: string;
}): string {
  const date = input.date || input.timestamp.slice(0, 10);
  const bucket = halfHourTimelineBucket(input.timestamp);
  return `${normalize(date)}|${normalize(input.location)}|${normalize(input.action)}|${bucket}`;
}
