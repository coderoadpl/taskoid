import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  FormControl,
  FormLabel,
  List,
  ListItem,
  ListItemText,
  OutlinedInput,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { intlLocale } from '../../lib/copy.js';
import { actions } from '../../api.js';

/**
 * US-028a passkeys settings (web). Register a passkey under a display name (the
 * browser runs the WebAuthn ceremony), list the caller's passkeys with their
 * creation date, and remove one behind an inline confirmation. Every provider
 * call goes through `AuthClientPort`, so this component names no auth route or SDK.
 */
export const PasskeySection = () => {
  const { t, f, locale } = useI18n();
  const queryClient = useQueryClient();
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [confirmingId, setConfirmingId] = useState<string | null>(null);

  const passkeys = useQuery(actions.passkeys);

  const register = useMutation({
    ...actions.registerPasskey,
    onSuccess: async () => {
      setName('');
      setPassword('');
      await queryClient.invalidateQueries(actions.passkeysInvalidates());
    },
  });

  const remove = useMutation({
    ...actions.removePasskey,
    onSuccess: async () => {
      setConfirmingId(null);
      setPassword('');
      await queryClient.invalidateQueries(actions.passkeysInvalidates());
    },
  });

  const rows = passkeys.data ?? [];

  return (
    <Paper variant="outlined" sx={{ p: '1.25rem', mt: '1.5rem' }}>
      <Typography variant="overline">{t('passkeys')}</Typography>
      <Typography variant="body2" sx={{ mt: '0.3rem', mb: '0.8rem' }}>
        {t('passkeyExplanation')}
      </Typography>

      <Stack useFlexGap spacing="0.8rem">
        <FormControl>
          <FormLabel htmlFor="passkey-name">{t('passkeyName')}</FormLabel>
          <OutlinedInput
            id="passkey-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('passkeyExample')}
          />
        </FormControl>
        <FormControl>
          <FormLabel htmlFor="passkey-password">{t('accountPassword')}</FormLabel>
          <OutlinedInput
            id="passkey-password"
            type="password"
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete="current-password"
          />
        </FormControl>
        <Box>
          <Button
            variant="contained"
            disabled={register.isPending || name.trim().length === 0 || password.length === 0}
            onClick={() => register.mutate({ name: name.trim(), password })}
          >
            {register.isPending ? t('registering') : t('registerPasskey')}
          </Button>
        </Box>
        {register.isError ? <Alert>{t(errorMessage(register.error))}</Alert> : null}
      </Stack>

      {rows.length > 0 ? (
        <List sx={{ mt: '0.8rem' }}>
          {rows.map((passkey) => (
            <ListItem
              key={passkey.id}
              disableGutters
              secondaryAction={
                confirmingId === passkey.id ? (
                  <Stack direction="row" useFlexGap spacing="0.4rem">
                    <Button
                      size="small"
                      color="error"
                      variant="contained"
                      disabled={remove.isPending || password.length === 0}
                      onClick={() => remove.mutate({ id: passkey.id, password })}
                    >
                      {t('confirmRemove')}
                    </Button>
                    <Button size="small" variant="text" onClick={() => setConfirmingId(null)}>
                      {t('cancelLower')}
                    </Button>
                  </Stack>
                ) : (
                  <Button size="small" color="error" variant="text" onClick={() => setConfirmingId(passkey.id)}>
                    {t('remove')}
                  </Button>
                )
              }
            >
              <ListItemText
                primary={passkey.name.length > 0 ? passkey.name : t('unnamedPasskey')}
                secondary={f.addedOn(new Date(passkey.createdAt).toLocaleDateString(intlLocale(locale)))}
              />
            </ListItem>
          ))}
        </List>
      ) : (
        <Typography variant="body2" sx={{ mt: '0.8rem' }}>
          {t('noPasskeys')}
        </Typography>
      )}
      {remove.isError ? <Alert>{t(errorMessage(remove.error))}</Alert> : null}
    </Paper>
  );
};
