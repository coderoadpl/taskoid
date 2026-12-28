import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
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
import { useMutation, useQuery } from '@tanstack/react-query';
import { useLocation, useNavigate, useSearch } from '@tanstack/react-router';
import { z } from 'zod';

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordSchema } from '@taskoid/domain';

import { actions } from '../../api.js';
import { Eyebrow, FinePrint, Wordmark } from '../../theme.js';

/**
 * What the provider's reset callback redirects here with: the verified token, or
 * `error=INVALID_TOKEN` when the link was already used, expired or tampered with.
 */
export const resetPasswordSearchSchema = z.object({
  token: z.string().optional(),
  error: z.string().optional(),
});

/** `db:password-link` puts its token in the fragment, which no browser sends and no proxy logs. */
const tokenFromFragment = (hash: string): string | undefined => new URLSearchParams(hash).get('token') ?? undefined;

const newPasswordSchema = z
  .object({ newPassword: passwordSchema, confirmPassword: z.string() })
  .refine((value) => value.newPassword === value.confirmPassword, {
    path: ['confirmPassword'],
  });

type Field = 'newPassword' | 'confirmPassword';
type FieldErrors = Record<Field, boolean>;
const NO_FIELD_ERRORS: FieldErrors = { newPassword: false, confirmPassword: false };

const SIGN_IN_REDIRECT_MS = 2000;

const Card = ({ children }: { children: ReactNode }) => (
  <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', p: '1.5rem' }}>
    <Paper
      variant="outlined"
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
      {children}
    </Paper>
  </Box>
);

export const ResetPasswordPage = () => {
  const { t, f } = useI18n();
  const search = useSearch({ strict: false });
  const parsedSearch = resetPasswordSearchSchema.safeParse(search);
  const hash = useLocation({ select: (location) => location.hash });
  const [fragmentToken] = useState(() => tokenFromFragment(hash));
  const token = parsedSearch.success && !parsedSearch.data.error ? (parsedSearch.data.token ?? fragmentToken) : undefined;
  const emailOffered = useQuery(actions.config).data?.emailEnabled !== false;

  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [clientErrors, setClientErrors] = useState<FieldErrors>(NO_FIELD_ERRORS);
  const navigate = useNavigate();

  const resetPassword = useMutation(actions.resetPassword);
  const done = resetPassword.isSuccess;

  // The token must not stay in the address bar and the browser history.
  useEffect(() => {
    if (tokenFromFragment(hash) !== undefined) void navigate({ to: '/reset-password', hash: '', replace: true });
  }, [hash, navigate]);

  // The confirmation is worth reading before the login form replaces it, so the
  // redirect is deferred rather than fired inside `onSuccess`.
  useEffect(() => {
    if (!done) return undefined;
    const timer = setTimeout(() => {
      void navigate({ to: '/login' });
    }, SIGN_IN_REDIRECT_MS);
    return () => clearTimeout(timer);
  }, [done, navigate]);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (token === undefined) return;
    const parsed = newPasswordSchema.safeParse({ newPassword, confirmPassword });
    if (!parsed.success) {
      const flat = parsed.error.flatten().fieldErrors;
      setClientErrors({
        newPassword: Boolean(flat.newPassword?.length),
        confirmPassword: Boolean(flat.confirmPassword?.length),
      });
      return;
    }
    setClientErrors(NO_FIELD_ERRORS);
    resetPassword.mutate({ token, newPassword: parsed.data.newPassword });
  };

  if (token === undefined) {
    return (
      <Card>
        <Eyebrow variant="overline" component="p" sx={{ mb: '1.6rem' }}>
          {t('resetPassword')}
        </Eyebrow>
        <Alert>{t('invalidResetLink')}</Alert>
        {emailOffered ? (
          <>
            <Divider sx={{ mt: '1.4rem', mb: '0.9rem' }} />
            <Eyebrow variant="caption" component="p">
              <Link href="/forgot-password">{t('requestNewLink')}</Link>
            </Eyebrow>
          </>
        ) : null}
      </Card>
    );
  }

  if (done) {
    return (
      <Card>
        <Eyebrow variant="overline" component="p" sx={{ mb: '1.6rem' }}>
          {t('resetPassword')}
        </Eyebrow>
        <Alert severity="success">{t('passwordUpdated')}</Alert>
        <Divider sx={{ mt: '1.4rem', mb: '0.9rem' }} />
        <Eyebrow variant="caption" component="p">
          <Link href="/login">{t('signInNow')}</Link>
        </Eyebrow>
      </Card>
    );
  }

  const formError = resetPassword.isError
    ? t(errorMessage(resetPassword.error))
    : null;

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
          {f.newPasswordForHost(window.location.hostname)}
        </Eyebrow>
        <Stack useFlexGap spacing="1rem">
          <FormControl fullWidth error={Boolean(clientErrors.newPassword)}>
            <FormLabel htmlFor="reset-password">{t('newPassword')}</FormLabel>
            <OutlinedInput
              id="reset-password"
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
              autoComplete="new-password"
            />
            {clientErrors.newPassword ? (
              <FormHelperText>{newPassword.length > PASSWORD_MAX_LENGTH ? f.passwordMaximum(PASSWORD_MAX_LENGTH) : f.passwordLength(PASSWORD_MIN_LENGTH)}</FormHelperText>
            ) : null}
          </FormControl>
          <FormControl fullWidth error={Boolean(clientErrors.confirmPassword)}>
            <FormLabel htmlFor="reset-password-confirm">{t('repeatPassword')}</FormLabel>
            <OutlinedInput
              id="reset-password-confirm"
              type="password"
              value={confirmPassword}
              onChange={(event) => setConfirmPassword(event.target.value)}
              autoComplete="new-password"
            />
            {clientErrors.confirmPassword ? (
              <FormHelperText>{t('matchingPassword')}</FormHelperText>
            ) : null}
          </FormControl>
          <Button
            type="submit"
            variant="contained"
            fullWidth
            disabled={resetPassword.isPending}
            sx={{ mt: '0.4rem' }}
          >
            {resetPassword.isPending ? t('saving') : t('setPassword')}
          </Button>
        </Stack>
        {formError ? <Alert sx={{ mt: '0.6rem' }}>{formError}</Alert> : null}
        <Divider sx={{ mt: '1.4rem', mb: '0.9rem' }} />
        <FinePrint variant="caption" component="p">
          {f.passwordRequirement(PASSWORD_MIN_LENGTH)}
        </FinePrint>
      </Paper>
    </Box>
  );
};
