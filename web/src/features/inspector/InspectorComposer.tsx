import { useState } from 'react';
import { IconButton } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { SendHorizontal } from 'lucide-react';

import { actions } from '../../api.js';
import { useI18n } from '../../i18n/locale.js';
import type { ActorNames, PendingComment } from './InspectorActivity.js';
import { Avatar, Composer, ComposerField, hueForActor, initialOf } from './parts.js';

export const useCommentComposer = (taskId: string) => {
  const queryClient = useQueryClient();
  const [pending, setPending] = useState<readonly PendingComment[]>([]);
  const add = useMutation({ ...actions.addComment });
  const mark = (key: string, failed: boolean) =>
    setPending((current) => current.map((comment) => (comment.key === key ? { ...comment, failed } : comment)));
  const drop = (key: string) => setPending((current) => current.filter((comment) => comment.key !== key));
  const send = (comment: PendingComment) => {
    mark(comment.key, false);
    add.mutate(
      { taskId, input: { body: comment.body }, idempotencyKey: comment.key },
      {
        onSuccess: () => {
          void queryClient.invalidateQueries(actions.taskCommentsInvalidates(taskId)).finally(() => drop(comment.key));
        },
        onError: () => mark(comment.key, true),
      },
    );
  };
  return {
    pending,
    submit: (body: string) => {
      const comment = { key: crypto.randomUUID(), body, failed: false };
      setPending((current) => [...current, comment]);
      send(comment);
    },
    retry: (key: string) => {
      const comment = pending.find((candidate) => candidate.key === key);
      if (comment !== undefined) send(comment);
    },
    discard: drop,
  };
};

export const InspectorComposer = ({ names, onSubmit }: { names: ActorNames; onSubmit: (body: string) => void }) => {
  const { t } = useI18n();
  const [draft, setDraft] = useState('');
  const submit = () => {
    const body = draft.trim();
    if (body === '') return;
    onSubmit(body);
    setDraft('');
  };
  return (
    <Composer
      aria-label={t('commentAdd')}
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <Avatar hue={hueForActor(names.meActorId ?? '')} aria-hidden>{initialOf(names.meName)}</Avatar>
      <ComposerField
        aria-label={t('commentBody')}
        aria-description={t('composerHint')}
        placeholder={t('composerPlaceholder')}
        rows={1}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            submit();
          }
        }}
      />
      <IconButton type="submit" aria-label={t('commentAdd')} disabled={draft.trim() === ''} sx={{ mt: '1px' }}>
        <SendHorizontal size={18} strokeWidth={1.8} />
      </IconButton>
    </Composer>
  );
};
