import { IconButton } from '@mui/material';
import { SendHorizontal } from 'lucide-react';

import { useI18n } from '../../i18n/locale.js';
import { isComposing } from '../../lib/keys.js';
import type { ActorNames } from './InspectorActivity.js';
import { send } from './index.web.js';
import { Avatar, Composer, ComposerField, hueForActor, initialOf } from './parts.js';

export const InspectorComposer = ({ taskId, draft, names }: { taskId: string; draft: string; names: ActorNames }) => {
  const { t } = useI18n();
  const submit = () => send({ type: 'commentSendRequested', taskId, key: crypto.randomUUID(), body: draft });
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
        onChange={(event) => send({ type: 'draftChanged', taskId, body: event.target.value })}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !isComposing(event.nativeEvent)) {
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
