import { PassThrough } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { extractSgrMouseEvents, mouseEmitter } from './mouse.js';

export function createMouseFilteredStdin(input = process.stdin): {
  stdin: NodeJS.ReadStream;
  cleanup: () => void;
} {
  if (!input.isTTY) {
    return { stdin: input, cleanup: () => {} };
  }

  const proxy = new PassThrough() as unknown as NodeJS.ReadStream;
  Object.defineProperty(proxy, 'isTTY', { value: true, configurable: true });
  proxy.setRawMode = (mode: boolean) => {
    input.setRawMode?.(mode);
    return proxy;
  };
  proxy.ref = () => {
    input.ref();
    return proxy;
  };
  proxy.unref = () => {
    input.unref();
    return proxy;
  };

  let pendingMouse = '';
  const decoder = new StringDecoder('utf8');
  const onData = (chunk: Buffer | string) => {
    const raw = pendingMouse + (typeof chunk === 'string' ? chunk : decoder.write(chunk));
    pendingMouse = '';

    // Hold trailing incomplete SGR mouse sequence if split across reads
    const incompleteMatch = raw.match(/\x1b\[<[\d;]*$/);
    let toProcess = raw;
    if (incompleteMatch && incompleteMatch.index !== undefined) {
      pendingMouse = incompleteMatch[0];
      toProcess = raw.slice(0, incompleteMatch.index);
    }

    const { passthrough, events } = extractSgrMouseEvents(toProcess);
    for (const evt of events) {
      mouseEmitter.emit('mouse', evt);
    }
    if (passthrough.length > 0) {
      (proxy as unknown as PassThrough).write(passthrough);
    }
  };

  const onEnd = () => {
    (proxy as unknown as PassThrough).end(pendingMouse + decoder.end());
  };

  input.on('data', onData);
  input.on('end', onEnd);

  return {
    stdin: proxy,
    cleanup: () => {
      input.removeListener('data', onData);
      input.removeListener('end', onEnd);
      proxy.destroy();
    },
  };
}
