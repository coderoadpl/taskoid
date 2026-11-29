import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useState } from 'react';
import { Alert, Box, Button, FormControl, FormLabel, OutlinedInput, Paper, Stack, Typography } from '@mui/material';
import { useMutation, useQueryClient } from '@tanstack/react-query';

import { actions } from '../../api.js';

/**
 * US-028a TOTP 2FA settings (web). Enable (re-auth with the password) → show the
 * otpauth URI + backup codes → verify a code from the authenticator to confirm
 * enrolment; disable with the password. Every provider call goes through
 * `AuthClientPort`, so this component names no auth route or SDK.
 */
export const TwoFactorSection = () => {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');

  const enable = useMutation(actions.enableTwoFactor);
  const verify = useMutation({
    ...actions.verifyTotp,
    onSuccess: async () => {
      await queryClient.invalidateQueries(actions.meInvalidates());
    },
  });
  const disable = useMutation({
    ...actions.disableTwoFactor,
    onSuccess: () => {
      enable.reset();
      verify.reset();
      setPassword('');
      setCode('');
    },
  });

  const enrolment = enable.data ?? null;

  return (
    <Paper variant="outlined" sx={{ p: '1.25rem', mt: '1.5rem' }}>
      <Typography variant="overline">{t('twoFactor')}</Typography>
      <Typography variant="body2" sx={{ mt: '0.3rem', mb: '0.8rem' }}>
        {t('twoFactorExplanation')}
      </Typography>

      {enrolment === null ? (
        <Stack useFlexGap spacing="0.8rem">
          <FormControl>
            <FormLabel htmlFor="tfa-password">{t('accountPassword')}</FormLabel>
            <OutlinedInput
              id="tfa-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="current-password"
            />
          </FormControl>
          <Box>
            <Button
              variant="contained"
              disabled={enable.isPending || password.length === 0}
              onClick={() => enable.mutate({ password })}
            >
              {enable.isPending ? t('enabling') : t('enable2fa')}
            </Button>
          </Box>
          {enable.isError ? <Alert>{t(errorMessage(enable.error))}</Alert> : null}
        </Stack>
      ) : (
        <Stack useFlexGap spacing="0.8rem">
          <Typography variant="body2">
            {t('scanUri')}
          </Typography>
          <OutlinedInput readOnly value={enrolment.totpURI} inputProps={{ 'aria-label': t('totpUri') }} />
          <FormControl>
            <FormLabel htmlFor="tfa-code">{t('authenticatorCode')}</FormLabel>
            <OutlinedInput
              id="tfa-code"
              value={code}
              onChange={(event) => setCode(event.target.value)}
              inputProps={{ inputMode: 'numeric' }}
            />
          </FormControl>
          <Box>
            <Button
              variant="contained"
              disabled={verify.isPending || code.length === 0}
              onClick={() => verify.mutate({ code })}
            >
              {verify.isPending ? t('verifying') : t('verifyCode')}
            </Button>
          </Box>
          {verify.isSuccess ? <Alert severity="success">{t('twoFactorEnabled')}</Alert> : null}
          {verify.isError ? <Alert>{t(errorMessage(verify.error))}</Alert> : null}
          <Box>
            <Button
              variant="text"
              color="error"
              disabled={disable.isPending || password.length === 0}
              onClick={() => disable.mutate({ password })}
            >
              {t('disable2fa')}
            </Button>
          </Box>
          {disable.isError ? <Alert>{t(errorMessage(disable.error))}</Alert> : null}
        </Stack>
      )}
    </Paper>
  );
};
