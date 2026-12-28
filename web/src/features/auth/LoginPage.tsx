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
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { z } from 'zod';

import { actions } from '../../api.js';
import { BuildStamp } from '../../components/ui/BuildStamp.js';
import { formEmailSchema } from '../../lib/form-email.js';
import { safeReturnTo } from '../../lib/safe-return-to.js';
import { DemoValue, Eyebrow, FinePrint, Wordmark } from '../../theme.js';
import { leaveForIssuer, readSignInNotice, TOGETHER_RETURN_PATH } from './together-sign-in.js';

const passwordRequiredSchema = z.string().min(1);

export const LoginPage = () => {
  const { t, f } = useI18n();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [emailError, setEmailError] = useState(false);
  const [passwordError, setPasswordError] = useState(false);
  const [twoFactorCode, setTwoFactorCode] = useState('');
  const [twoFactorRequired, setTwoFactorRequired] = useState(
    new URLSearchParams(window.location.search).get('twoFactor') === 'required',
  );
  const queryClient = useQueryClient();
  const navigate = useNavigate();

  const [notice] = useState(() => readSignInNotice(window.location.search, window.location.hash));

  const config = useQuery(actions.config);
  const togetherOnly = config.data?.signIn.policy === 'together-only';
  const emailOffered = config.data?.emailEnabled !== false;
  const demoOffered = config.data === undefined || config.data.signIn.policy === 'open';
  const togetherOffered = togetherOnly || config.data?.signIn.together === true;

  const finishSignIn = async () => {
    const returnTo = safeReturnTo(new URLSearchParams(window.location.search).get('returnTo'));
    if (returnTo !== null) {
      window.location.assign(returnTo);
      return;
    }
    await queryClient.invalidateQueries();
    await navigate({ to: '/app', replace: true });
  };

  const signIn = useMutation({
    ...actions.signIn,
    onSuccess: async (result) => {
      if (result.twoFactorRedirect) {
        setTwoFactorRequired(true);
        return;
      }
      await finishSignIn();
    },
  });

  const magicLink = useMutation(actions.requestMagicLink);

  const passkey = useMutation({
    ...actions.signInPasskey,
    onSuccess: async (result) => {
      if (result.twoFactorRedirect) {
        setTwoFactorRequired(true);
        return;
      }
      await finishSignIn();
    },
  });

  const verifyTotp = useMutation({
    ...actions.verifyTotp,
    onSuccess: finishSignIn,
  });

  const verifyBackupCode = useMutation({
    ...actions.verifyBackupCode,
    onSuccess: finishSignIn,
  });

  const google = useMutation({
    ...actions.signInSocial,
    onSuccess: (result) => {
      if (result.url) window.location.assign(result.url);
    },
  });

  const together = useMutation({
    ...actions.signInUpstream,
    onSuccess: (result) => leaveForIssuer(result.url),
  });

  const startTogether = () => {
    together.reset();
    together.mutate({ callbackURL: TOGETHER_RETURN_PATH });
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (twoFactorRequired) {
      verifyTotp.mutate({ code: twoFactorCode });
      return;
    }
    signIn.reset();
    const parsedEmail = formEmailSchema.safeParse(email);
    const parsedPassword = passwordRequiredSchema.safeParse(password);
    setEmailError(!parsedEmail.success);
    setPasswordError(!parsedPassword.success);
    if (parsedEmail.success && parsedPassword.success) {
      signIn.mutate({ email: parsedEmail.data, password: parsedPassword.data });
    }
  };

  const sendMagicLink = () => {
    magicLink.reset();
    const parsed = formEmailSchema.safeParse(email);
    setEmailError(!parsed.success);
    if (parsed.success) magicLink.mutate({ email: parsed.data, callbackURL: `${window.location.origin}/app` });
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
          {f.signInForHost(window.location.hostname)}
        </Eyebrow>
        {notice ? (
          <Alert sx={{ mb: '1rem' }}>
            {t(notice.message)}
            {notice.subject ? (
              <Box component="span" sx={{ display: 'block', mt: '0.4rem', overflowWrap: 'anywhere' }}>
                {t('togetherSubject')}: <DemoValue>{notice.subject}</DemoValue>
              </Box>
            ) : null}
          </Alert>
        ) : null}
        {twoFactorRequired ? (
          <Stack useFlexGap spacing="1rem">
            <Alert severity="info">{t('authCodePrompt')}</Alert>
            <FormControl fullWidth>
              <FormLabel htmlFor="two-factor-code">{t('twoFactorCode')}</FormLabel>
              <OutlinedInput
                id="two-factor-code"
                value={twoFactorCode}
                onChange={(event) => setTwoFactorCode(event.target.value)}
                autoComplete="one-time-code"
                required
              />
            </FormControl>
            <Button
              type="submit"
              variant="contained"
              fullWidth
              disabled={verifyTotp.isPending || verifyBackupCode.isPending || twoFactorCode.length === 0}
            >
              {verifyTotp.isPending ? t('verifying') : t('verifyAuthCode')}
            </Button>
            <Button
              type="button"
              variant="outlined"
              fullWidth
              disabled={verifyTotp.isPending || verifyBackupCode.isPending || twoFactorCode.length === 0}
              onClick={() => verifyBackupCode.mutate({ code: twoFactorCode })}
            >
              {verifyBackupCode.isPending ? t('verifying') : t('useBackupCode')}
            </Button>
          </Stack>
        ) : togetherOnly ? (
          <Button
            type="button"
            variant="contained"
            fullWidth
            disabled={together.isPending}
            onClick={startTogether}
          >
            {t('continueTogether')}
          </Button>
        ) : (
          <>
            <Stack useFlexGap spacing="1rem">
              <FormControl fullWidth error={emailError}>
                <FormLabel htmlFor="login-email">{t('email')}</FormLabel>
                <OutlinedInput
                  id="login-email"
                  type="email"
                  value={email}
                  onChange={(event) => { setEmail(event.target.value); setEmailError(false); }}
                  aria-describedby={emailError ? "login-email-error" : undefined}
                  autoComplete="email"
                  required
                />
                {emailError ? <FormHelperText id="login-email-error">{t('validEmail')}</FormHelperText> : null}
              </FormControl>
              <FormControl fullWidth error={passwordError}>
                <FormLabel htmlFor="login-password">{t('password')}</FormLabel>
                <OutlinedInput
                  id="login-password"
                  type="password"
                  value={password}
                  onChange={(event) => { setPassword(event.target.value); setPasswordError(false); }}
                  aria-describedby={passwordError ? "login-password-error" : undefined}
                  autoComplete="current-password"
                  required
                />
                {passwordError ? <FormHelperText id="login-password-error">{t('passwordRequired')}</FormHelperText> : null}
              </FormControl>
              <Button
                type="submit"
                variant="contained"
                fullWidth
                disabled={signIn.isPending}
                sx={{ mt: '0.4rem' }}
              >
                {signIn.isPending ? t('signingIn') : t('signIn')}
              </Button>
              {emailOffered ? (
                <Button
                  type="button"
                  variant="outlined"
                  fullWidth
                  disabled={magicLink.isPending || email.length === 0}
                  onClick={sendMagicLink}
                >
                  {magicLink.isPending ? t('sendingLink') : t('sendSignInLink')}
                </Button>
              ) : null}
              <Button
                type="button"
                variant="outlined"
                fullWidth
                disabled={passkey.isPending}
                onClick={() => passkey.mutate()}
              >
                {passkey.isPending ? t('waitingPasskey') : t('continuePasskey')}
              </Button>
              {config.data?.googleEnabled ? (
                <Button
                  type="button"
                  variant="outlined"
                  fullWidth
                  disabled={google.isPending}
                  onClick={() => google.mutate({ provider: 'google', callbackURL: `${window.location.origin}/app` })}
                >
                  {t('continueGoogle')}
                </Button>
              ) : null}
              {togetherOffered ? (
                <Button
                  type="button"
                  variant="outlined"
                  fullWidth
                  disabled={together.isPending}
                  onClick={startTogether}
                >
                  {t('continueTogether')}
                </Button>
              ) : null}
            </Stack>
            {emailOffered ? (
              <Eyebrow variant="caption" component="p" sx={{ mt: '0.9rem' }}>
                <Link href="/forgot-password">{t('forgotPassword')}</Link>
              </Eyebrow>
            ) : null}
            {magicLink.isSuccess ? (
              <Alert severity="success" sx={{ mt: '0.6rem' }}>
                {t('signInLinkSent')}
              </Alert>
            ) : null}
          </>
        )}
        {signIn.isError ? (
          <Alert sx={{ mt: '0.6rem' }}>
            {t(errorMessage(signIn.error, { unauthorized: 'invalidCredentials', validation: 'invalidCredentials' }))}
          </Alert>
        ) : null}
        {passkey.isError ? (
          <Alert sx={{ mt: '0.6rem' }}>
            {t(errorMessage(passkey.error, { unauthorized: 'failedPasskey', validation: 'failedPasskey' }))}
          </Alert>
        ) : null}
        {verifyTotp.isError ? (
          <Alert sx={{ mt: '0.6rem' }}>
            {t(errorMessage(verifyTotp.error, { unauthorized: 'invalidCode', validation: 'invalidCode' }))}
          </Alert>
        ) : null}
        {verifyBackupCode.isError ? (
          <Alert sx={{ mt: '0.6rem' }}>
            {t(errorMessage(verifyBackupCode.error, { unauthorized: 'invalidCode', validation: 'invalidCode' }))}
          </Alert>
        ) : null}
        {together.isError ? (
          <Alert sx={{ mt: '0.6rem' }}>
            {t(errorMessage(together.error, { sign_in_unavailable: 'togetherSignInUnavailable', internal: 'togetherSignInUnavailable' }))}
          </Alert>
        ) : null}
        <Divider sx={{ mt: '1.4rem', mb: '0.9rem' }} />
        {!demoOffered ? null : (
          <FinePrint variant="caption" component="p" sx={{ mb: '1em' }}>
            {t('demoAccount')} <DemoValue>demo@taskoid.test</DemoValue> /{' '}
            <DemoValue>demo-taskoid-1234</DemoValue>
          </FinePrint>
        )}
        <Box sx={{ display: 'flex', justifyContent: 'center', mt: '1.2rem' }}>
          <BuildStamp />
        </Box>
      </Paper>
    </Box>
  );
};
