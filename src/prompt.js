import { createInterface } from 'node:readline/promises';
import { emitKeypressEvents } from 'node:readline';

export async function requestInput(question) {
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try { return await terminal.question(question); }
  finally { terminal.close(); }
}

export function requestHiddenInput(question, input = process.stdin, output = process.stdout) {
  if (!input.isTTY) return Promise.reject(new Error('Private sign-in needs an interactive Terminal.'));
  return new Promise((resolve, reject) => {
    const previousRaw = input.isRaw;
    const previousFlowing = input.readableFlowing;
    let value = '';
    output.write(question);
    emitKeypressEvents(input);
    const cleanup = () => {
      input.removeListener('keypress', keypress);
      input.setRawMode(Boolean(previousRaw));
      if (!previousFlowing) input.pause();
      output.write('\n');
    };
    const keypress = (text, key = {}) => {
      if (key.ctrl && key.name === 'c') { cleanup(); reject(new Error('Sign-in cancelled.')); return; }
      if (key.name === 'return' || key.name === 'enter') { cleanup(); resolve(value); return; }
      if (key.name === 'backspace') { value = Array.from(value).slice(0, -1).join(''); return; }
      if (!key.ctrl && !key.meta && text && !/[\u0000-\u001f\u007f]/.test(text)) value += text;
    };
    input.on('keypress', keypress);
    input.setRawMode(true);
    input.resume();
  });
}
