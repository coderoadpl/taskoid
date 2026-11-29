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
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { z } from 'zod';

import { ApiError } from '@taskoid/client';
import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordSchema } from '@taskoid/domain';

import { actions } from '../../api.js';
import { formEmailSchema } from '../../lib/form-email.js';
import { Eyebrow, Wordmark } from '../../theme.js';

const registerSchema = z.object({
  name: z.string().trim().min(1),
  email: formEmailSchema,
  password: passwordSchema,
});

type Field = 'name' | 'email' | 'password';
type FieldErrors = Record<Field, boolean>;
const NO_FIELD_ERRORS: FieldErrors = { name: false, email: false, password: false };

/**
 * Reads per-field messages off an `AppError.details` payload shaped like a zod
 * `flatten()` (`{ fieldErrors: Record<string, string[]> }`) — the same envelope
 * a server `validation` error carries — so a rejected registration highlights the
 * offending field, not just a form-level banner.
 */
const serverFieldErrors = (error: unknown): FieldErrors => {
  if (!(error instanceof ApiError)) return NO_FIELD_ERRORS;
  const parsed = z
    .object({ fieldErrors: z.record(z.string(), z.array(z.string())) })
    .safeParse(error.appError.details);
  if (!parsed.success) return NO_FIELD_ERRORS;
  const pick = (key: Field) => Boolean(parsed.data.fieldErrors[key]?.length);
  return { name: pick('name'), email: pick('email'), password: pick('password') };
};

export const RegisterPage = () => {
  const { t, f } = useI18n();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [clientErrors, setClientErrors] = useState<FieldErrors>(NO_FIELD_ERRORS);
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const signUp = useMutation({
    ...actions.signUp,
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      await navigate({ to: '/app' });
    },
  });

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const parsed = registerSchema.safeParse({ name, email, password });
    if (!parsed.success) {
      const flat = parsed.error.flatten().fieldErrors;
      setClientErrors({
        name: Boolean(flat.name?.length),
        email: Boolean(flat.email?.length),
        password: Boolean(flat.password?.length),
      });
      return;
    }
    setClientErrors(NO_FIELD_ERRORS);
    signUp.mutate(parsed.data);
  };

  const serverErrors = serverFieldErrors(signUp.error);
  const fieldErrors: FieldErrors = {
    name: clientErrors.name || serverErrors.name,
    email: clientErrors.email || serverErrors.email,
    password: clientErrors.password || serverErrors.password,
  };
  const formError = signUp.isError
    ? t(errorMessage(signUp.error))
    : null;

  return (
    <Box sx={{ minHeight: '100vh', display: 'grid', placeItems: 'center', p: '1.5rem' }}>
      <Paper
        variant="outlined"
        component="form"
        onSubmit={submit}
        noValidate
        sx={{ width: '100%', maxWidth: '23rem', px: '1.8rem', pt: '2rem', pb: '1.6rem', animation: 'settle 0.45s ease-out both' }}
      >
        <Wordmark variant="h1" sx={{ mb: '0.2rem' }}>
          taskoid
        </Wordmark>
        <Eyebrow variant="overline" component="p" sx={{ mb: '1.6rem' }}>
          {t('createYourAccount')}
        </Eyebrow>
        <Stack useFlexGap spacing="1rem">
          <FormControl fullWidth error={Boolean(fieldErrors.name)}>
            <FormLabel htmlFor="register-name">{t('name')}</FormLabel>
            <OutlinedInput
              id="register-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              autoComplete="name"
            />
            {fieldErrors.name ? <FormHelperText>{t('validName')}</FormHelperText> : null}
          </FormControl>
          <FormControl fullWidth error={Boolean(fieldErrors.email)}>
            <FormLabel htmlFor="register-email">{t('email')}</FormLabel>
            <OutlinedInput
              id="register-email"
              type="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              autoComplete="email"
            />
            {fieldErrors.email ? <FormHelperText>{t('validEmail')}</FormHelperText> : null}
          </FormControl>
          <FormControl fullWidth error={Boolean(fieldErrors.password)}>
            <FormLabel htmlFor="register-password">{t('password')}</FormLabel>
            <OutlinedInput
              id="register-password"
              type="password"
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              autoComplete="new-password"
            />
            {fieldErrors.password ? <FormHelperText>{password.length > PASSWORD_MAX_LENGTH ? f.passwordMaximum(PASSWORD_MAX_LENGTH) : f.passwordLength(PASSWORD_MIN_LENGTH)}</FormHelperText> : null}
          </FormControl>
          <Button type="submit" variant="contained" fullWidth disabled={signUp.isPending} sx={{ mt: '0.4rem' }}>
            {signUp.isPending ? t('creating') : t('createAccount')}
          </Button>
        </Stack>
        {formError ? <Alert sx={{ mt: '0.6rem' }}>{formError}</Alert> : null}
        <Divider sx={{ mt: '1.4rem', mb: '0.9rem' }} />
        <Eyebrow variant="caption" component="p">
          {t('haveAccount')} <Link href="/login">{t('signIn')}</Link>
        </Eyebrow>
      </Paper>
    </Box>
  );
};
