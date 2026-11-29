import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Divider,
  FormControl,
  FormHelperText,
  FormLabel,
  Link,
  OutlinedInput,
  Paper,
  Stack,
} from '@mui/material';
import { useMutation } from '@tanstack/react-query';
import { z } from 'zod';

import { actions } from '../../api.js';
import { Eyebrow, FinePrint, Wordmark } from '../../theme.js';

const emailSchema = z.string().trim().pipe(z.email());

export const ForgotPasswordPage = () => {
  const { t, f } = useI18n();
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState(false);

  const requestReset = useMutation(actions.requestPasswordReset);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = emailSchema.safeParse(email);
    if (!parsed.success) {
      setEmailError(true);
      return;
    }
    setEmailError(false);
    requestReset.mutate({
      email: parsed.data,
      redirectTo: `${window.location.origin}/reset-password`,
    });
  };

  return (
    <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', p: '1.5rem' }}>
      <Paper
        variant="outlined"
        component="form"
        onSubmit={submit}
        noValidate
        sx={{
          width: '100%',
          maxWidth: '23rem',
          px: '1.8rem',
          pt: '2rem',
          pb: '1.6rem',
          animation: 'settle 0.45s ease-out both',
        }}
      >
        <Wordmark variant="h1" sx={{ mb: '0.2rem' }}>
          taskoid
        </Wordmark>
        <Eyebrow variant="overline" component="p" sx={{ mb: '1.6rem' }}>
          {f.resetForHost(window.location.hostname)}
        </Eyebrow>
        <Stack useFlexGap spacing="1rem">
          <FormControl fullWidth error={Boolean(emailError)}>
            <FormLabel htmlFor="forgot-email">{t('email')}</FormLabel>
            <OutlinedInput
              id="forgot-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
            />
            {emailError ? <FormHelperText>{t('validEmail')}</FormHelperText> : null}
          </FormControl>
          <Button
            type="submit"
            variant="contained"
            fullWidth
            disabled={requestReset.isPending}
            sx={{ mt: '0.4rem' }}
          >
            {requestReset.isPending ? t('sendingLink') : t('sendResetLink')}
          </Button>
        </Stack>
        {requestReset.isSuccess ? (
          <Alert severity="success" sx={{ mt: '0.6rem' }}>
            {t('resetLinkSent')}
          </Alert>
        ) : null}
        {requestReset.isError ? (
          <Alert sx={{ mt: '0.6rem' }}>
            {t(errorMessage(requestReset.error))}
          </Alert>
        ) : null}
        <Divider sx={{ mt: '1.4rem', mb: '0.9rem' }} />
        <FinePrint variant="caption" component="p">
          {t('resetExpiry')}
        </FinePrint>
        <Eyebrow variant="caption" component="p" sx={{ mt: '0.9rem' }}>
          {t('remembered')} <Link href="/login">{t('signIn')}</Link>
        </Eyebrow>
      </Paper>
    </Box>
  );
};
