const SECRET_KEY =
  /token$|password|passwd|passphrase|secret|api[-_]?key|private[-_]?key|authorization|credential|cookie/i;
const SECRET_VALUES = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /(?<![\w-])(?=[\w-]+\.[\w-]{8,}\.[\w-])[\w-]*?eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(?<=:\/\/[^\s/:@]*:)[^\s/]+(?=@)/g,
];
export const REDACTED = '[redacted]';

/** A safety net for logs and events. It catches known formats only, so never log secrets on purpose. */
export function redact(value: unknown): unknown {
  if (typeof value === 'string') return SECRET_VALUES.reduce((text, pattern) => text.replace(pattern, REDACTED), value);
  if (typeof value === 'bigint') return String(value);
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? String(value) : value.toISOString();
  if (value instanceof Error) return redact({ name: value.name, message: value.message, stack: value.stack });
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, SECRET_KEY.test(key) && item !== null ? REDACTED : redact(item)]),
    );
  }
  return value;
}
