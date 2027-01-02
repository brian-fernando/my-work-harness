const BLOCK = 512;
/** The user "node" in the image. */
const OWNER = 1000;

export interface Entry {
  path: string;
  content: Buffer;
  kind: 'file' | 'executable' | 'link';
}

/** Packs files for the sandbox. Content comes from memory, so nothing on this computer is opened or followed here. */
export function pack(entries: readonly Entry[]): Buffer {
  const parts = entries.flatMap(({ path, content, kind }) => {
    const link = kind === 'link';
    // The old format has no room for long names, so each entry is preceded by one that holds them in full.
    const names = Buffer.from(record('path', path) + (link ? record('linkpath', content.toString()) : ''));
    const body = link ? Buffer.alloc(0) : content;
    return [
      header('names', names.length, 'x', 0o644), padded(names),
      header('entry', body.length, link ? '2' : '0', kind === 'executable' ? 0o755 : 0o644), padded(body),
    ];
  });
  return Buffer.concat([...parts, Buffer.alloc(2 * BLOCK)]);
}

/** "<length> name=value\n", where the length counts itself. */
function record(name: string, value: string): string {
  const rest = ` ${name}=${value}\n`;
  const size = Buffer.byteLength(rest);
  let length = size + String(size).length;
  if (size + String(length).length !== length) length = size + String(length).length;
  return `${length}${rest}`;
}

function header(name: string, size: number, type: string, mode: number): Buffer {
  const block = Buffer.alloc(BLOCK);
  const number = (value: number, at: number, width: number) => block.write(`${value.toString(8).padStart(width - 1, '0')}\0`, at);
  block.write(name, 0);
  number(mode, 100, 8);
  number(OWNER, 108, 8);
  number(OWNER, 116, 8);
  number(size, 124, 12);
  number(Math.floor(Date.now() / 1000), 136, 12);
  block.write(type, 156);
  block.write('ustar\x0000', 257);
  block.write(' '.repeat(8), 148);
  const sum = block.reduce((total, byte) => total + byte, 0);
  block.write(`${sum.toString(8).padStart(6, '0')}\0 `, 148);
  return block;
}

const padded = (data: Buffer): Buffer => Buffer.concat([data, Buffer.alloc((BLOCK - (data.length % BLOCK)) % BLOCK)]);
