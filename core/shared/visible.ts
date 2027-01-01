/**
 * Makes invisible characters and characters that reverse the reading direction visible. Without this, text that
 * somebody approves could read differently from what it really is. Line breaks and tabs are kept.
 */
export const visible = (text: string): string =>
  text.replace(/[^\P{C}\n\t]|[\u2028\u2029\u115f\u1160\u3164\uffa0]/gu, (char) => `[U+${(char.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, '0')}]`);
