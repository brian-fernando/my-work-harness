import { createHash } from 'node:crypto';
import { lstatSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const MAX_DEFINITION_BYTES = 256 * 1024;

export interface DiscoveryProblem {
  path: string;
  reason: string;
}

/**
 * Reads a definition file. Links are refused so that a definition cannot pull in
 * content from elsewhere. Line endings are normalized so that Git settings do not
 * change checksums, and the byte order mark some Windows tools add is dropped.
 */
export function readDefinitionFile(path: string): string {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) throw new Error('file is missing');
  if (!stat.isFile()) throw new Error('not a regular file');
  if (stat.size > MAX_DEFINITION_BYTES) throw new Error(`larger than ${MAX_DEFINITION_BYTES} bytes`);
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');
  if (!text.trim()) throw new Error('file is empty');
  return text;
}

/** Real subfolders only, in a stable order. Links and Windows junctions are not followed. */
export function listFolders(root: string): string[] {
  if (!lstatSync(root, { throwIfNoEntry: false })?.isDirectory()) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => entry.name)
    .sort();
}

export function listJsonFiles(folder: string): string[] {
  return readdirSync(folder, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => join(folder, entry.name))
    .sort();
}

export function checksum(parts: readonly string[]): string {
  const hash = createHash('sha256');
  for (const part of parts) hash.update(`${Buffer.byteLength(part)}:`).update(part);
  return hash.digest('hex');
}
