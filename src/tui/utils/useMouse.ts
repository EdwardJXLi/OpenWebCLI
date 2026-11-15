import { useEffect, useRef } from 'react';
import { mouseEmitter, type MouseEvent } from './mouse.js';

export function useMouse(
  handler: (event: MouseEvent) => void,
  options: { isActive?: boolean } = {},
): void {
  const isActive = options.isActive ?? true;
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  useEffect(() => {
    if (!isActive) {
      return;
    }
    const listener = (evt: MouseEvent) => {
      handlerRef.current(evt);
    };
    mouseEmitter.on('mouse', listener);
    return () => {
      mouseEmitter.removeListener('mouse', listener);
    };
  }, [isActive]);
}
