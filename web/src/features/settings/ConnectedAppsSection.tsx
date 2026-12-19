import { useState } from 'react';
import { Alert, Button, Chip, List, ListItem, ListItemText, Paper, Stack, Typography } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OAuthGrantWire } from '@taskoid/contract';

import { actions } from '../../api.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { intlLocale, type Message } from '../../lib/copy.js';

const STATUS_LABEL: Record<OAuthGrantWire['status'], Message> = {
  active: 'grantActive',
  expired: 'grantExpired',
  revoked: 'grantRevoked',
};

export const ConnectedAppsSection = () => {
  const { t, f, locale } = useI18n();
  const queryClient = useQueryClient();
  const [confirmingId, setConfirmingId] = useState<string | null>(null);
  const grants = useQuery(actions.oauthGrants);

  const revoke = useMutation({
    ...actions.revokeOAuthGrant,
    onSuccess: async () => {
      setConfirmingId(null);
      await queryClient.invalidateQueries(actions.oauthGrantsInvalidates());
    },
  });

  if (!grants.data) return null;
  const day = (iso: string) => new Date(iso).toLocaleDateString(intlLocale(locale));

  return (
    <Paper variant="outlined" sx={{ p: '1.25rem', mt: '1.5rem' }} aria-labelledby="connected-apps-title">
      <Typography id="connected-apps-title" variant="overline" component="h2">{t('connectedApps')}</Typography>
      <Typography variant="body2" sx={{ mt: '0.3rem' }}>
        {t('connectedAppsExplanation')}
      </Typography>

      {grants.data.items.length > 0 ? (
        <List sx={{ mt: '0.8rem' }}>
          {grants.data.items.map((grant) => (
            <ListItem
              key={grant.id}
              disableGutters
              secondaryAction={grant.status !== 'active' ? null : confirmingId === grant.id ? (
                <Stack direction="row" useFlexGap spacing="0.4rem">
                  <Button size="small" color="error" variant="contained" disabled={revoke.isPending} onClick={() => revoke.mutate(grant.id)}>
                    {t('confirmRevoke')}
                  </Button>
                  <Button size="small" variant="text" onClick={() => setConfirmingId(null)}>
                    {t('cancelLower')}
                  </Button>
                </Stack>
              ) : (
                <Button size="small" color="error" variant="text" onClick={() => setConfirmingId(grant.id)}>
                  {t('revokeAppAccess')}
                </Button>
              )}
            >
              <ListItemText
                primary={(
                  <Stack direction="row" useFlexGap spacing="0.5rem" sx={{ alignItems: 'center', flexWrap: 'wrap' }}>
                    <span>{grant.clientName}</span>
                    <Typography variant="caption">{grant.clientId}</Typography>
                    <Chip size="small" variant="outlined" label={t(STATUS_LABEL[grant.status])} />
                  </Stack>
                )}
                secondary={`${grant.scopes.join(' ')} · ${f.grantDates(day(grant.createdAt), day(grant.expiresAt))}`}
              />
            </ListItem>
          ))}
        </List>
      ) : (
        <Typography variant="body2" sx={{ mt: '0.8rem' }}>
          {t('noConnectedApps')}
        </Typography>
      )}
      {revoke.isError ? <Alert>{t(errorMessage(revoke.error))}</Alert> : null}
    </Paper>
  );
};
