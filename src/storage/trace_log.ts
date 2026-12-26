import * as fs from 'fs';
import * as path from 'path';

export function appendTraceLog(record: Record<string, unknown>, traceLogPath?: string): boolean {
  if (!traceLogPath) return false;
  try {
    fs.mkdirSync(path.dirname(traceLogPath), { recursive: true });
    fs.appendFileSync(traceLogPath, `${JSON.stringify(record)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}
