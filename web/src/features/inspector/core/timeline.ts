export interface TimelineComment {
  readonly id: string;
  readonly createdAt: string;
  readonly deletedAt: string | null;
}

export interface TimelineAudit {
  readonly id: string;
  readonly seq: string;
  readonly at: string;
}

export interface WorkLogEntry {
  readonly id: string;
  readonly at: string;
  readonly minutes: number;
  readonly sample: boolean;
}

export type TimelineItem<C extends TimelineComment, A extends TimelineAudit> =
  | { readonly kind: 'audit'; readonly at: string; readonly key: string; readonly event: A }
  | { readonly kind: 'comment'; readonly at: string; readonly key: string; readonly comment: C }
  | { readonly kind: 'worklog'; readonly at: string; readonly key: string; readonly entry: WorkLogEntry };

export type ActivityTab = 'all' | 'comments' | 'history';

export interface CommentPage<C> {
  readonly items: readonly C[];
  readonly nextCursor: string | null;
}

const KIND_ORDER = { audit: 0, comment: 1, worklog: 2 } as const;

const compareSeq = (a: string, b: string) => a.length - b.length || (a < b ? -1 : a > b ? 1 : 0);
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

const tieBreak = <C extends TimelineComment, A extends TimelineAudit>(a: TimelineItem<C, A>, b: TimelineItem<C, A>) =>
  a.kind === 'audit' && b.kind === 'audit' ? compareSeq(a.event.seq, b.event.seq) : compareText(a.key, b.key);

export const compareTimeline = <C extends TimelineComment, A extends TimelineAudit>(a: TimelineItem<C, A>, b: TimelineItem<C, A>) =>
  Date.parse(a.at) - Date.parse(b.at) || KIND_ORDER[a.kind] - KIND_ORDER[b.kind] || tieBreak(a, b);

export const hasMoreComments = <C>(pages: readonly CommentPage<C>[]) => pages.at(-1)?.nextCursor != null;

export const nextCommentCursor = <C>(pages: readonly CommentPage<C>[]) => pages.at(-1)?.nextCursor ?? null;

const latestOf = (times: readonly string[]) =>
  times.reduce<string | null>((latest, at) => (latest === null || Date.parse(at) > Date.parse(latest) ? at : latest), null);

/** Comments are paged oldest first, so while newer pages remain unread no other item newer than the newest loaded comment is placed; History does not page comments, so it cuts nothing. */
export const buildTimeline = <C extends TimelineComment, A extends TimelineAudit>({ commentPages, audit, workLog, tab }: {
  readonly commentPages: readonly CommentPage<C>[];
  readonly audit: readonly A[];
  readonly workLog: readonly WorkLogEntry[];
  readonly tab: ActivityTab;
}): TimelineItem<C, A>[] => {
  const comments = new Map<string, C>();
  for (const page of commentPages) for (const comment of page.items) comments.set(comment.id, comment);
  const loaded = [...comments.values()];
  const cutoff = tab === 'history' || !hasMoreComments(commentPages) ? null : latestOf(loaded.map((comment) => comment.createdAt));
  const placed = (at: string) => cutoff === null || Date.parse(at) <= Date.parse(cutoff);
  const history = tab === 'comments' ? [] : [
    ...audit.filter((event) => placed(event.at)).map((event) => ({ kind: 'audit' as const, at: event.at, key: event.id, event })),
    ...workLog.filter((entry) => placed(entry.at)).map((entry) => ({ kind: 'worklog' as const, at: entry.at, key: entry.id, entry })),
  ];
  const live = tab === 'history' ? [] : loaded
    .filter((comment) => comment.deletedAt === null)
    .map((comment) => ({ kind: 'comment' as const, at: comment.createdAt, key: comment.id, comment }));
  return [...history, ...live].sort(compareTimeline);
};
