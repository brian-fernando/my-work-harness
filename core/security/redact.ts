const SECRET_KEY =
  /token$|password|passwd|passphrase|secret|api[-_]?key|private[-_]?key|authorization|credential|cookie/i;
/** Formats that are almost never anything but a real credential. */
const CREDENTIALS = [
  /\bsk-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
];
const SECRET_VALUES = [
  ...CREDENTIALS,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /(?<![\w-])(?=[\w-]+\.[\w-]{8,}\.[\w-])[\w-]*?eyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]+/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /(?<=:\/\/[^\s/:@]*:)[^\s/]+(?=@)/g,
];
export const REDACTED = '[redacted]';
/** The line break may be written as \n, as in JSON key files. A header without a key, as in this line, is fine. */
const PRIVATE_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----(?:\\[rn]|[+\s])*[A-Za-z0-9+/=]{40}/;

/** Stored secrets in use by this process. They are hidden whatever their format. */
let known: readonly string[] = [];
export function hideSecret(value: string): void {
  if (value.length < 8 || known.includes(value)) return;
  // Longest first, or a shorter secret would break up a longer one that contains it.
  known = [...known, value].sort((a, b) => b.length - a.length);
}

/** True if text that is about to be committed or published contains a credential. */
export function findCredentials(raw: string): boolean {
  // Windows tools often write UTF-16, where every other byte of plain text is zero.
  const text = raw.replaceAll('\0', '');
  return PRIVATE_KEY.test(text) || CREDENTIALS.some((pattern) => text.search(pattern) >= 0) || known.some((value) => text.includes(value));
}

/** A safety net for logs and events. It catches known formats only, so never log secrets on purpose. */
export function redact(value: unknown): unknown {
  if (typeof value === 'string') {
    let text = value;
    for (const secret of known) text = text.replaceAll(secret, REDACTED);
    return SECRET_VALUES.reduce((result, pattern) => result.replace(pattern, REDACTED), text);
  }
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
