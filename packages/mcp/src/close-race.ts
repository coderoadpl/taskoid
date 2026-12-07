export interface CloseRace {
  race: <T>(promise: Promise<T>) => Promise<T | 'closed'>;
  close: () => void;
  readonly listeners: number;
}

export const createCloseRace = (): CloseRace => {
  const closeListeners = new Set<() => void>();
  let closed = false;
  const race = <T>(promise: Promise<T>): Promise<T | 'closed'> => new Promise<T | 'closed'>((resolve, reject) => {
    let settled = false;
    const onClose = () => {
      if (settled) return;
      settled = true;
      resolve('closed');
    };
    promise.then((value) => {
      closeListeners.delete(onClose);
      if (settled) return;
      settled = true;
      resolve(value);
    }, (error: unknown) => {
      closeListeners.delete(onClose);
      if (settled) return;
      settled = true;
      reject(error instanceof Error ? error : new Error('Rejected with a non-Error value', { cause: error }));
    });
    if (closed) onClose();
    else closeListeners.add(onClose);
  });
  const close = () => {
    closed = true;
    const listeners = [...closeListeners];
    closeListeners.clear();
    for (const listener of listeners) listener();
  };
  return {
    race,
    close,
    get listeners() {
      return closeListeners.size;
    },
  };
};
