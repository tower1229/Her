import * as fs from 'fs';
import * as path from 'path';

export function appendTraceLog(record: object, traceLogPath?: string): boolean {
  if (!traceLogPath) return false;
  try {
    fs.mkdirSync(path.dirname(traceLogPath), { recursive: true });
    fs.appendFileSync(traceLogPath, `${JSON.stringify(record)}\n`, 'utf8');
    return true;
  } catch {
    return false;
  }
}
