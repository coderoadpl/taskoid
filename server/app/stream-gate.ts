export interface StreamGate {
  readonly open: number;
  tryAcquire(): (() => void) | null;
}

export const createStreamGate = (capacity: number): StreamGate => {
  let open = 0;
  return {
    get open() {
      return open;
    },
    tryAcquire: () => {
      if (open >= capacity) return null;
      open += 1;
      let held = true;
      return () => {
        if (!held) return;
        held = false;
        open -= 1;
      };
    },
  };
};
