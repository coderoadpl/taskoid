export interface DeletedEpic {
  readonly id: string;
  readonly name: string;
}

let current: DeletedEpic | null = null;
const listeners = new Set<() => void>();

const emit = () => {
  for (const listener of listeners) listener();
};

/** Outlives the epic page that deleted the epic, so the index it navigates to can offer Undo. */
export const deletedEpicStore = {
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  snapshot(): DeletedEpic | null {
    return current;
  },
  show(epic: DeletedEpic): void {
    current = epic;
    emit();
  },
  dismiss(): void {
    if (current === null) return;
    current = null;
    emit();
  },
};
