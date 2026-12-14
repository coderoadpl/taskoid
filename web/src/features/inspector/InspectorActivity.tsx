import { useState } from 'react';
import { Alert, Button, ButtonBase } from '@mui/material';
import { useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError } from '@taskoid/client';
import { commentWireSchema } from '@taskoid/contract';
import { z } from 'zod';

import { Markdown } from '../../components/ui/Markdown.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { intlLocale, type Message } from '../../lib/copy.js';
import { copyText } from '../../lib/clipboard.js';
import { isComposing } from '../../lib/keys.js';
import { actions } from '../../api.js';
import { buildTimeline, commentPageQueries, hasMoreComments, inspectorSelectors, nextCommentCursor, send, type ActivityTab, type PendingComment, type TaskActivity, type TimelineItem, type WorkLogEntry, toWorkLogEntries } from './index.web.js';
import { Avatar, CommentBody, ComposerField, focusAtEnd, Ghost, HollowDot, hueForActor, initialOf, InlineToggle, Meta, Spine, StateChip, Tabs, WorkCard, WorkLink, WorkSummary, WorkTitle, type StateTone } from './parts.js';
import type { AuditWire, CommentWire, TaskWire } from './types.js';

export interface ActorNames {
  readonly meActorId: string | null;
  readonly meName: string;
}

const TABS: readonly { tab: ActivityTab; copyKey: 'activityAll' | 'commentsTitle' | 'activityHistory' }[] = [
  { tab: 'all', copyKey: 'activityAll' },
  { tab: 'comments', copyKey: 'commentsTitle' },
  { tab: 'history', copyKey: 'activityHistory' },
];

const useWhen = () => {
  const { locale } = useI18n();
  const format = new Intl.DateTimeFormat(intlLocale(locale), { dateStyle: 'medium', timeStyle: 'short' });
  return (at: string) => format.format(new Date(at));
};

const useActorName = ({ meActorId, meName }: ActorNames) => {
  const { t } = useI18n();
  return (actorId: string | null) => (actorId !== null && actorId === meActorId ? meName : t('actorMember'));
};

const shownValue = (value: unknown) => (value === null || value === undefined || value === '' ? '—' : typeof value === 'string' ? value : JSON.stringify(value));

const AuditLine = ({ event, names }: { event: AuditWire; names: ActorNames }) => {
  const { t, f } = useI18n();
  const when = useWhen();
  const nameOf = useActorName(names);
  const [open, setOpen] = useState(false);
  const fields = event.changes.map((change) => change.field);
  return (
    <li data-kind="audit">
      <HollowDot aria-hidden />
      <div style={{ flex: 1, minWidth: 0 }}>
        <Meta>
          <span>{f.auditSummary(event.action, fields)}</span>
          <span>· {nameOf(event.actorId)}</span>
          <time dateTime={event.at}>· {when(event.at)}</time>
          {event.changes.length === 0 ? null : (
            <InlineToggle aria-expanded={open} onClick={() => setOpen(!open)}>
              {open ? t('hideChange') : t('showChange')}
            </InlineToggle>
          )}
        </Meta>
        {open ? (
          <Meta as="ul" sx={{ display: 'block', m: '4px 0 0', pl: '16px' }}>
            {event.changes.map((change) => (
              <li key={change.field}>{f.auditChange(change.field)}: {shownValue(change.before)} → {shownValue(change.after)}</li>
            ))}
          </Meta>
        ) : null}
      </div>
    </li>
  );
};

const conflictOf = (error: unknown): CommentWire | null => {
  if (!(error instanceof ApiError) || error.code !== 'precondition_failed') return null;
  const parsed = z.object({ current: commentWireSchema }).safeParse(error.details);
  return parsed.success ? parsed.data.current : null;
};

const CommentItem = ({ comment, names, canManage }: { comment: CommentWire; names: ActorNames; canManage: boolean }) => {
  const { t } = useI18n();
  const when = useWhen();
  const nameOf = useActorName(names);
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState<{ body: string; version: number } | null>(null);
  const [deleting, setDeleting] = useState<number | null>(null);
  const refresh = () => queryClient.invalidateQueries(actions.taskCommentsInvalidates(comment.taskId));
  const edit = useMutation({
    ...actions.editComment,
    onSuccess: () => setDraft(null),
    onError: (error) => {
      const current = conflictOf(error);
      if (current !== null) setDraft((open) => (open === null ? null : { ...open, version: current.version }));
    },
    onSettled: refresh,
  });
  const remove = useMutation({
    ...actions.deleteComment,
    onError: (error) => {
      const current = conflictOf(error);
      if (current !== null) setDeleting((open) => (open === null ? null : current.version));
    },
    onSettled: refresh,
  });
  const name = nameOf(comment.authorActorId);
  const failed = edit.error ?? remove.error;
  const conflict = conflictOf(failed);
  const closeEditor = () => {
    setDraft(null);
    edit.reset();
  };
  const closeDelete = () => {
    setDeleting(null);
    remove.reset();
  };
  return (
    <li data-kind="comment" aria-label={name}>
      <Avatar hue={hueForActor(comment.authorActorId)} aria-hidden>{initialOf(name)}</Avatar>
      <div style={{ flex: 1, minWidth: 0 }}>
        <Meta>
          <strong>{name}</strong>
          <time dateTime={comment.createdAt}>{when(comment.createdAt)}</time>
          {comment.editedAt === null ? null : <span>· {t('commentEdited')}</span>}
          {canManage && draft === null && deleting === null ? (
            <span style={{ marginLeft: 'auto', display: 'inline-flex', gap: 2 }}>
              <Ghost onClick={() => setDraft({ body: comment.body, version: comment.version })}>{t('editCommentAction')}</Ghost>
              <Ghost onClick={() => setDeleting(comment.version)}>{t('deleteCommentAction')}</Ghost>
            </span>
          ) : null}
        </Meta>
        {draft === null ? (
          <CommentBody><Markdown source={comment.body} /></CommentBody>
        ) : (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              if (draft.body.trim() !== '') edit.mutate({ id: comment.id, version: draft.version, input: { body: draft.body } });
            }}
          >
            <ComposerField
              aria-label={t('editCommentAction')}
              value={draft.body}
              ref={focusAtEnd}
              onChange={(event) => setDraft({ ...draft, body: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Escape' && !isComposing(event.nativeEvent)) {
                  event.stopPropagation();
                  closeEditor();
                }
              }}
              style={{ width: '100%' }}
            />
            <span style={{ display: 'inline-flex', gap: 6, marginTop: 6 }}>
              <Button type="submit" size="small" variant="contained" disabled={edit.isPending}>{t('saveAction')}</Button>
              <Button size="small" variant="text" onClick={closeEditor}>{t('cancel')}</Button>
            </span>
          </form>
        )}
        {deleting === null ? null : (
          <Meta role="group" aria-label={t('deleteCommentQuestion')} sx={{ mt: '4px' }}>
            <span>{t('deleteCommentQuestion')}</span>
            <Button size="small" color="error" variant="outlined" disabled={remove.isPending} onClick={() => remove.mutate({ id: comment.id, version: deleting })}>
              {t('deleteCommentAction')}
            </Button>
            <Button size="small" variant="text" onClick={closeDelete}>{t('cancel')}</Button>
          </Meta>
        )}
        {conflict !== null ? (
          <Alert severity="warning" sx={{ mt: '6px' }}>
            {t(remove.error === null ? 'commentChangedBeforeEdit' : 'commentChangedBeforeDelete')}
            <CommentBody><Markdown source={conflict.body} /></CommentBody>
          </Alert>
        ) : failed === null ? null : <Alert severity="error" sx={{ mt: '6px' }}>{t(errorMessage(failed))}</Alert>}
      </div>
    </li>
  );
};

const AGENT_LABELS: Record<WorkLogEntry['agentKind'], string> = {
  'claude-code': 'Claude Code',
  codex: 'Codex',
  't3-code': 'T3 Code',
  antigravity: 'Antigravity',
  other: 'Agent',
};

const STATE_CHIPS: Record<WorkLogEntry['state'], { copyKey: Message; tone: StateTone }> = {
  active: { copyKey: 'workLogStateActive', tone: 'live' },
  idle: { copyKey: 'workLogStateIdle', tone: 'live' },
  waiting: { copyKey: 'workLogStateWaiting', tone: 'attention' },
  interrupted: { copyKey: 'workLogStateInterrupted', tone: 'attention' },
  failed: { copyKey: 'workLogStateFailed', tone: 'attention' },
  stalled: { copyKey: 'workLogStateStalled', tone: 'attention' },
  ended: { copyKey: 'workLogStateEnded', tone: 'done' },
};

const WorkLogAction = ({ action }: { action: WorkLogEntry['action'] }) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  if (action.kind === 'link') return <WorkLink href={action.url} target="_blank" rel="noopener noreferrer">{t('workLogOpenThread')}</WorkLink>;
  const label = action.kind === 'copy' ? action.label : t(action.kind === 'copyLink' ? 'workLogCopyLink' : 'workLogCopyCommand');
  return (
    <Ghost onClick={() => void copyText(action.text).then(setCopied)} title={action.text} aria-label={label}>
      {copied ? t('workLogCopied') : label}
    </Ghost>
  );
};

const WorkLogItem = ({ entry }: { entry: WorkLogEntry }) => {
  const { t } = useI18n();
  const when = useWhen();
  const chip = STATE_CHIPS[entry.state];
  return (
    <li data-kind="worklog" aria-label={t('workLogLabel')}>
      <HollowDot aria-hidden />
      <WorkCard>
        <Meta>
          <strong>{AGENT_LABELS[entry.agentKind]}</strong>
          <StateChip tone={chip.tone}>{t(chip.copyKey)}</StateChip>
          <span>{entry.host}</span>
        </Meta>
        {entry.title === null ? null : <WorkTitle>{entry.title}</WorkTitle>}
        {entry.summary === null ? null : <WorkSummary>{entry.summary}</WorkSummary>}
        <Meta>
          <span>{t('workLogStarted')} {when(entry.startedAt)}</span>
          <span aria-hidden>·</span>
          <span>{t('workLogLastActivity')} {when(entry.lastActivityAt)}</span>
        </Meta>
        <WorkLogAction action={entry.action} />
      </WorkCard>
    </li>
  );
};

const PendingItem = ({ comment, names, onRetry, onDiscard }: { comment: PendingComment; names: ActorNames; onRetry: () => void; onDiscard: () => void }) => {
  const { t } = useI18n();
  const failed = comment.status === 'failed';
  return (
    <li data-kind="comment" data-pending={failed ? 'failed' : 'sending'} aria-label={names.meName}>
      <Avatar hue={hueForActor(names.meActorId ?? '')} aria-hidden>{initialOf(names.meName)}</Avatar>
      <div style={{ flex: 1, minWidth: 0, opacity: failed ? 1 : 0.6 }}>
        <Meta>
          <strong>{names.meName}</strong>
          <span role="status">{failed ? t('commentNotSent') : t('commentSending')}</span>
          {failed ? (
            <>
              <Ghost onClick={onRetry}>{t('retryAction')}</Ghost>
              <Ghost onClick={onDiscard}>{t('discardAction')}</Ghost>
            </>
          ) : null}
        </Meta>
        <CommentBody><Markdown source={comment.body} /></CommentBody>
      </div>
    </li>
  );
};

interface ActivityProps {
  task: TaskWire;
  names: ActorNames;
  isOwner: boolean;
  canReadAudit: boolean;
  activity: TaskActivity;
}

export const InspectorActivity = ({ task, names, isOwner, canReadAudit, activity }: ActivityProps) => {
  const { t } = useI18n();
  const { tab, cursors, pending } = activity;
  const pages = useQueries(commentPageQueries(task.id, cursors));
  const audit = useQuery({ ...inspectorSelectors.audit(task.id), enabled: canReadAudit });
  const workLogs = useQuery(inspectorSelectors.workLogs(task.id));
  const queryClient = useQueryClient();
  const commentPages = pages.flatMap((page) => (page.data === undefined ? [] : [page.data]));
  const shown: TimelineItem<CommentWire, AuditWire>[] = buildTimeline({
    commentPages,
    audit: canReadAudit ? audit.data?.items ?? [] : [],
    workLog: toWorkLogEntries(workLogs.data?.items ?? []),
    tab,
  });
  const more = hasMoreComments(commentPages);
  const commentError = pages.find((page) => page.isError)?.error;
  const pendingShown = tab === 'history' ? [] : pending;
  const showsHistory = tab !== 'comments';
  const historyPending = showsHistory && ((canReadAudit && audit.isPending) || workLogs.isPending);
  const historyFailed = showsHistory && ((canReadAudit && audit.isError) || workLogs.isError);
  const loading = pages.some((page) => page.isPending) || historyPending;

  return (
    <section aria-label={t('activityLabel')}>
      <Tabs role="tablist" aria-label={t('activityLabel')}>
        {TABS.map(({ tab: value, copyKey }) => (
          <ButtonBase key={value} role="tab" aria-selected={tab === value} onClick={() => send({ type: 'tabSelected', taskId: task.id, tab: value })}>{t(copyKey)}</ButtonBase>
        ))}
      </Tabs>
      {commentError === undefined ? null : <Alert severity="error">{t(errorMessage(commentError))}</Alert>}
      {showsHistory && canReadAudit && audit.isError ? <Alert severity="error">{t(errorMessage(audit.error))}</Alert> : null}
      {showsHistory && workLogs.isError ? <Alert severity="error">{t(errorMessage(workLogs.error))}</Alert> : null}
      {showsHistory && !canReadAudit ? <Meta>{t('historyAdminsOnly')}</Meta> : null}
      {historyPending ? <Meta role="status">{t('loadingHistory')}</Meta> : null}
      {showsHistory && canReadAudit && audit.data?.olderDropped === true ? <Meta>{t('historyTrimmed')}</Meta> : null}
      {showsHistory && canReadAudit && audit.data?.hasMore === true ? (
        <Meta>
          {t('historyPartial')}
          <Ghost disabled={audit.isFetching} onClick={() => void queryClient.invalidateQueries(actions.auditInvalidates())}>{t('readMoreHistory')}</Ghost>
        </Meta>
      ) : null}
      {shown.length === 0 && pendingShown.length === 0 && !loading && !historyFailed ? <Meta>{t('noActivity')}</Meta> : null}
      <div role="tabpanel" aria-label={t(TABS.find((entry) => entry.tab === tab)?.copyKey ?? 'activityAll')}>
        <Spine>
          {shown.map((item) =>
            item.kind === 'audit' ? <AuditLine key={item.key} event={item.event} names={names} />
              : item.kind === 'comment' ? <CommentItem key={item.key} comment={item.comment} names={names} canManage={isOwner || item.comment.authorActorId === names.meActorId} />
                : <WorkLogItem key={item.key} entry={item.entry} />)}
        </Spine>
        {more ? (
          <Button
            variant="text"
            size="small"
            onClick={() => {
              const next = nextCommentCursor(commentPages);
              if (next !== null) send({ type: 'commentsPageRequested', taskId: task.id, cursor: next });
            }}
          >
            {t('loadMoreComments')}
          </Button>
        ) : null}
        {pendingShown.length === 0 ? null : (
          <Spine data-pending-comments="">
            {pendingShown.map((comment) => (
              <PendingItem
                key={comment.key}
                comment={comment}
                names={names}
                onRetry={() => send({ type: 'commentRetryRequested', taskId: task.id, key: comment.key })}
                onDiscard={() => send({ type: 'commentDiscardRequested', taskId: task.id, key: comment.key })}
              />
            ))}
          </Spine>
        )}
      </div>
    </section>
  );
};
