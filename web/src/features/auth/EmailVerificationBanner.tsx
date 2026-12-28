import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { Alert, Button } from '@mui/material';
import { useMutation, useQuery } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { FinePrint } from '../../theme.js';

export interface Account {
  email: string;
  emailVerified: boolean;
}

/**
 * Soft email verification made visible: an unconfirmed account is fully usable,
 * so this is a quiet notice in the login card's language rather than a wall. It
 * renders nothing once the address is confirmed, which is why the shell can mount
 * it unconditionally.
 *
 * The account arrives as a prop rather than from a second `me` observer: a failed
 * `/api/me` carries no data, so a mounting observer would refetch, flip the shared
 * query back to `pending`, unmount the branch that renders this banner, and start
 * over — an endless boot splash on a forbidden tenant host.
 */
export const EmailVerificationBanner = ({ account }: { account: Account | null }) => {
  const { t, f } = useI18n();
  const resend = useMutation(actions.sendVerificationEmail);

  const emailOffered = useQuery(actions.config).data?.emailEnabled !== false;

  if (account === null || account.emailVerified || !emailOffered) return null;

  return (
    <Alert
      severity="info"
      variant="outlined"
      icon={false}
      sx={{ mt: '1.5rem' }}
      action={
        <Button
          size="small"
          variant="outlined"
          disabled={resend.isPending}
          onClick={() =>
            resend.mutate({
              email: account.email,
              callbackURL: `${window.location.origin}/app`,
            })
          }
        >
          {resend.isPending ? t('sending') : t('resendLink')}
        </Button>
      }
    >
      <FinePrint variant="caption" component="p">
        {f.unverifiedEmail(account.email)}
      </FinePrint>
      {resend.isSuccess ? (
        <FinePrint variant="caption" component="p" sx={{ mt: '0.4rem' }}>
          {t('verificationSent')}
        </FinePrint>
      ) : null}
      {resend.isError ? (
        <FinePrint variant="caption" component="p" sx={{ mt: '0.4rem' }}>
          {t(errorMessage(resend.error))}
        </FinePrint>
      ) : null}
    </Alert>
  );
};
