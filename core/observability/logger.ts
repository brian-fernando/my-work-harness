import { redact } from '../security/redact.ts';
import { currentSpan } from './context.ts';

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 } as const;
export type LogLevel = keyof typeof LEVELS;
export type LogFields = Record<string, unknown>;
export type Logger = Record<LogLevel, (message: string, fields?: LogFields) => void>;

/** Logging must never break the code that logs, for example on circular data. */
function serialize(entry: { at: string; level: string; message: string }): string {
  try {
    return JSON.stringify(redact(entry));
  } catch {
    const { at, level, message } = entry;
    return JSON.stringify(redact({ at, level, message, note: 'fields could not be serialized' }));
  }
}

/** One JSON object per line on stderr. No log files are created. */
export function createLogger(
  level: LogLevel,
  write: (line: string) => void = (line) => process.stderr.write(`${line}\n`),
): Logger {
  const at = (name: LogLevel) => (message: string, fields: LogFields = {}) => {
    if (LEVELS[name] < LEVELS[level]) return;
    const span = currentSpan();
    const entry = {
      ...fields,
      at: new Date().toISOString(),
      level: name,
      message,
      ...(span && { traceId: span.traceId, spanId: span.id }),
    };
    write(serialize(entry));
  };
  return { debug: at('debug'), info: at('info'), warn: at('warn'), error: at('error') };
}
