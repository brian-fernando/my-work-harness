/** Asks for a value without showing it. Values are never taken from arguments, which other programs can see. */
export async function askHidden(question: string): Promise<string> {
  const { stdin, stderr } = process;
  if (!stdin.isTTY) return (await readLine()) ?? '';
  stderr.write(question);
  stdin.setRawMode(true);
  stdin.setEncoding('utf8');
  let value = '';
  try {
    for await (const chunk of stdin.iterator({ destroyOnReturn: false })) {
      // Arrow keys and the like arrive as an escape sequence, whose letters must not become part of the value.
      for (const char of (chunk as string).replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|O.|.)?/g, '')) {
        if (char === '\r' || char === '\n') return value;
        if (char === '\u0003') throw new Error('cancelled');
        if (char === '\u007f' || char === '\b') value = [...value].slice(0, -1).join('');
        else if (char >= ' ') value += char;
      }
    }
    return value;
  } finally {
    stdin.setRawMode(false);
    stdin.pause();
    stderr.write('\n');
  }
}

let lines: string[] | undefined;
/** When input is piped, each question takes one line. */
async function readLine(): Promise<string | undefined> {
  if (!lines) {
    let text = '';
    for await (const chunk of process.stdin.setEncoding('utf8')) text += chunk as string;
    lines = text.replace(/^\uFEFF/, '').split(/\r?\n/);
  }
  return lines.shift();
}
