import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { ArrowLeft } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  InputBase,
  List,
  ListItem,
  ListItemText,
  Paper,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { formEmailSchema } from '../../lib/form-email.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { actions } from '../../api.js';

interface StaffRow {
  id: string;
  userId: string;
  email: string;
  name: string;
  role: 'owner' | 'admin';
}

/**
 * Staff settings (US-018, errata: NO invitations). The roster is staff-readable
 * (owner+admin); granting admin by email and revoking are OWNER-ONLY. Revoke is
 * gated behind a confirmation dialog — the mutation fires only on explicit
 * confirm — and the last-owner lockout / not-found errors surface humanely.
 */
export const StaffSettingsPage = () => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const me = useQuery(actions.me);
  const staff = useQuery(actions.staff);
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState(false);
  const [pending, setPending] = useState<StaffRow | null>(null);

  const isOwner = me.data?.tenant?.staffRole === 'owner';
  const invalidate = () => queryClient.invalidateQueries(actions.staffInvalidates());

  const grant = useMutation({
    ...actions.grantStaff,
    onSuccess: () => setEmail(''),
    onSettled: invalidate,
  });
  const revoke = useMutation({
    ...actions.revokeStaff,
    onSettled: invalidate,
  });

  const confirmRevoke = () => {
    if (!pending) return;
    revoke.mutate({ userId: pending.userId });
    setPending(null);
  };

  return (
    <PageColumn
      title={t('staff')}
      subtitle={t('staffSubtitle')}
    >
      {staff.isPending ? (
        <Typography variant="h2" component="p" sx={{ py: 2 }}>
          {t('readingRoster')}
        </Typography>
      ) : null}
      {staff.isError ? <Alert>{t(errorMessage(staff.error))}</Alert> : null}
      {staff.data ? (
        <List disablePadding>
          {staff.data.staff.map((member) => (
            <ListItem key={member.id} disableGutters sx={{ px: '0.2rem', gap: '0.6rem', flexWrap: 'wrap', overflowWrap: 'anywhere' }}>
              <ListItemText
                primary={member.name || member.email}
                secondary={member.email}
                slotProps={{ secondary: { variant: 'caption' } }}
              />
              <Chip size="small" variant="outlined" label={t(member.role)} />
              {isOwner ? (
                <Button
                  variant="text"
                  size="small"
                  color="error"
                  disabled={member.role === 'owner' || revoke.isPending}
                  onClick={() => setPending(member)}
                >
                  {t('revoke')}
                </Button>
              ) : null}
            </ListItem>
          ))}
        </List>
      ) : null}

      {isOwner ? (
        <Paper
          component="form"
          noValidate
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            grant.reset();
            const parsed = formEmailSchema.safeParse(email);
            setEmailError(!parsed.success);
            if (parsed.success) grant.mutate({ email: parsed.data });
          }}
          sx={{ mt: '1.5rem', display: 'flex', flexWrap: 'wrap', gap: '0.5rem', p: '0.4rem' }}
        >
          <InputBase
            value={email}
            onChange={(event) => { setEmail(event.target.value); setEmailError(false); }}
            placeholder={t('grantPlaceholder')}
            inputProps={{ 'aria-label': t('grantEmail'), type: 'email', 'aria-invalid': emailError, 'aria-describedby': emailError ? 'staff-grant-email-error' : undefined }}
            sx={{ flex: '2 1 12rem', '& input': { p: '11px 0.9rem' } }}
          />
          <Button type="submit" variant="contained" disabled={grant.isPending}>
            {grant.isPending ? t('granting') : t('grant')}
          </Button>
        </Paper>
      ) : (
        <Alert severity="info" sx={{ mt: '1.5rem' }}>
          {t('ownerOnly')}
        </Alert>
      )}
      {emailError ? <Alert id="staff-grant-email-error" sx={{ mt: '0.6rem' }}>{t('validEmail')}</Alert> : null}
      {grant.isError ? <Alert sx={{ mt: '0.6rem' }}>{t(errorMessage(grant.error, { not_found: 'staffMustRegister' }))}</Alert> : null}
      {revoke.isError ? <Alert sx={{ mt: '0.6rem' }}>{t(errorMessage(revoke.error))}</Alert> : null}

      <Dialog open={pending !== null} onClose={() => setPending(null)}>
        <DialogTitle>{t('revokeAccess')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {pending
              ? f.removeStaff(pending.name || pending.email)
              : ''}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPending(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" onClick={confirmRevoke}>
            {t('revokeConfirm')}
          </Button>
        </DialogActions>
      </Dialog>

      <Box sx={{ mt: '2rem' }}>
        <Button variant="text" startIcon={<ArrowLeft size={14} aria-hidden />} onClick={() => window.history.back()}>
          {t('backSettings')}
        </Button>
      </Box>
    </PageColumn>
  );
};
