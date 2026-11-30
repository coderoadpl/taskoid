import type { WorkLogEntry } from './timeline.js';

export interface WorkLogTask {
  readonly id: string;
  readonly createdAt: string;
}

export interface WorkLogSource {
  entries(task: WorkLogTask): readonly WorkLogEntry[];
}

const STEP_MINUTES = 15;
const STEPS = 8;

const hashOf = (text: string) => [...text].reduce((hash, char) => (hash * 31 + char.charCodeAt(0)) % 1_000_003, 7);

/** Stands in for the WorkLog API (US-032): every entry is flagged sample, so no view can show it as recorded time. */
export const fixtureWorkLog: WorkLogSource = {
  entries: (task) => [{
    id: `wlg_sample_${task.id}`,
    at: task.createdAt,
    minutes: STEP_MINUTES * (1 + (hashOf(task.id) % STEPS)),
    sample: true,
  }],
};
