import type { WorkLogAgentKind, WorkLogDisplayState, WorkLogOpen } from '@taskoid/domain';

export interface WorkLogRecord {
  readonly id: string;
  readonly agentKind: WorkLogAgentKind;
  readonly state: WorkLogDisplayState;
  readonly host: string;
  readonly title: string | null;
  readonly summary: string | null;
  readonly startedAt: string;
  readonly lastActivityAt: string;
  readonly open: WorkLogOpen;
}

export type WorkLogAction =
  | { readonly kind: 'link'; readonly url: string }
  | { readonly kind: 'copyLink'; readonly text: string }
  | { readonly kind: 'copyCommand'; readonly text: string }
  | { readonly kind: 'copy'; readonly text: string; readonly label: string };

export interface WorkLogEntry {
  readonly id: string;
  readonly at: string;
  readonly agentKind: WorkLogAgentKind;
  readonly state: WorkLogDisplayState;
  readonly host: string;
  readonly title: string | null;
  readonly summary: string | null;
  readonly startedAt: string;
  readonly lastActivityAt: string;
  readonly action: WorkLogAction;
}

const WEB_PROTOCOLS: readonly string[] = ['http:', 'https:'];

export const isWebUrl = (value: string) => URL.canParse(value) && WEB_PROTOCOLS.includes(new URL(value).protocol);

const SHELL_SAFE = /^[\w@%+=:,./-]+$/u;

const shellWord = (word: string) => (SHELL_SAFE.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`);

export const shellCommand = (argv: readonly string[], cwd: string | null) => {
  const command = argv.map(shellWord).join(' ');
  return cwd === null ? command : `cd ${shellWord(cwd)} && ${command}`;
};

export const workLogAction = (open: WorkLogOpen): WorkLogAction => {
  switch (open.kind) {
    case 'url': return isWebUrl(open.url) ? { kind: 'link', url: open.url } : { kind: 'copyLink', text: open.url };
    case 'terminal': return { kind: 'copyCommand', text: shellCommand(open.argv, open.cwd) };
    case 'copy': return { kind: 'copy', text: open.text, label: open.label };
  }
};

export const toWorkLogEntries = (records: readonly WorkLogRecord[]): WorkLogEntry[] => records.map((record) => ({
  id: record.id,
  at: record.startedAt,
  agentKind: record.agentKind,
  state: record.state,
  host: record.host,
  title: record.title,
  summary: record.summary,
  startedAt: record.startedAt,
  lastActivityAt: record.lastActivityAt,
  action: workLogAction(record.open),
}));
