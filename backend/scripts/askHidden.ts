import { createInterface } from 'node:readline/promises';

export interface KeyboardInput {
  isTTY?: boolean;
  setRawMode?: (isRaw: boolean) => unknown;
  on: (event: 'data', listener: (chunk: Buffer | string) => void) => unknown;
  off: (event: 'data', listener: (chunk: Buffer | string) => void) => unknown;
  resume: () => unknown;
  pause: () => unknown;
}

/**
 * Asks for a secret in the terminal without showing what is typed or pasted. Refuses anything
 * but a real keyboard, so that a key does not end up in a command, a file or the history.
 */
export function askHidden(
  question: string,
  input: KeyboardInput = process.stdin,
  output: { write: (text: string) => unknown } = process.stdout
): Promise<string> {
  return new Promise((resolve, reject) => {
    if (!input.isTTY || !input.setRawMode) {
      reject(new Error('Please run this in a terminal window, where the key can be typed.'));
      return;
    }
    let typed = '';
    const finish = (settle: () => void) => {
      input.off('data', onData);
      input.setRawMode?.(false);
      input.pause();
      output.write('\n');
      settle();
    };
    const onData = (chunk: Buffer | string) => {
      for (const char of chunk.toString()) {
        if (char === '\r' || char === '\n') {
          finish(() => resolve(typed));
          return;
        }
        if (char === '\u0003') {
          finish(() => reject(new Error('Stopped. Nothing was started.')));
          return;
        }
        if (char === '\u007f' || char === '\b') typed = typed.slice(0, -1);
        else if (char >= ' ') typed += char;
      }
    };
    output.write(question);
    input.setRawMode(true);
    input.on('data', onData);
    input.resume();
  });
}

export async function askLine(question: string): Promise<string> {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try {
    return await terminal.question(question);
  } finally {
    terminal.close();
  }
}
