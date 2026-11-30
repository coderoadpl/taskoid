import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { ArrowLeft } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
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
import {
  ensureMember,
  ensureMemberInvalidates,
  membersSelectors,
} from './index.web.js';

/**
 * Members view — a minimal STAFF-facing island: the tenant's end-customer roster
 * (read) plus the `ensureMember` entry point (write). It talks only to the island
 * seam (index.web.ts): reads through `membersSelectors`, writes through the bound
 * ensure mutation. The rich exemplars are the boards; this stays rung 1.
 */
export const MembersPage = () => {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const members = useQuery(membersSelectors.list);
  const [email, setEmail] = useState('');
  const [emailError, setEmailError] = useState(false);
  const [name, setName] = useState('');

  const ensure = useMutation({
    ...ensureMember,
    onSuccess: () => {
      setEmail('');
      setName('');
    },
    onSettled: () => queryClient.invalidateQueries(ensureMemberInvalidates()),
  });

  return (
    <PageColumn
      title={t('members')}
      subtitle={t('memberSubtitle')}
    >
      {members.isPending ? (
        <Typography variant="h2" component="p" sx={{ py: 2 }}>
          {t('readingRoster')}
        </Typography>
      ) : null}
      {members.isError ? <Alert>{t(errorMessage(members.error))}</Alert> : null}
      {members.data ? (
        members.data.members.length === 0 ? (
          <Typography variant="h2" component="p" sx={{ py: '24px' }}>
            {t('noMembers')}
          </Typography>
        ) : (
          <List disablePadding>
            {members.data.members.map((member) => (
              <ListItem key={member.id} disableGutters sx={{ px: '0.2rem', gap: '0.6rem', flexWrap: 'wrap' }}>
                <ListItemText
                  primary={member.displayName ?? member.email}
                  secondary={member.email}
                  slotProps={{ secondary: { variant: 'caption' } }}
                />
                {member.tags.map((tag) => (
                  <Chip key={tag} size="small" variant="outlined" label={tag} />
                ))}
              </ListItem>
            ))}
          </List>
        )
      ) : null}

      <Paper
        component="form"
        noValidate
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          ensure.reset();
          const parsed = formEmailSchema.safeParse(email);
          setEmailError(!parsed.success);
          if (parsed.success) ensure.mutate({ email: parsed.data, ...(name.trim() ? { displayName: name } : {}) });
        }}
        sx={{ mt: '24px', display: 'flex', flexWrap: 'wrap', gap: '0.5rem', p: '0.4rem' }}
      >
        <InputBase
          value={email}
          onChange={(event) => { setEmail(event.target.value); setEmailError(false); }}
          placeholder={t('customerEmail')}
          inputProps={{ 'aria-label': t('memberEmail'), type: 'email', 'aria-invalid': emailError, 'aria-describedby': emailError ? 'ensure-member-email-error' : undefined }}
          sx={{ flex: '2 1 12rem', '& input': { p: '11px 0.9rem' } }}
        />
        <InputBase
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={t('displayNameOptional')}
          inputProps={{ 'aria-label': t('memberDisplayName') }}
          sx={{ flex: '1 1 8rem', '& input': { p: '11px 0.9rem' } }}
        />
        <Button type="submit" variant="contained" disabled={ensure.isPending}>
          {ensure.isPending ? t('saving') : t('ensureMember')}
        </Button>
      </Paper>
      {emailError ? <Alert id="ensure-member-email-error" sx={{ mt: '0.6rem' }}>{t('validEmail')}</Alert> : null}
      {ensure.isError ? <Alert sx={{ mt: '0.6rem' }}>{t(errorMessage(ensure.error))}</Alert> : null}

      <Box sx={{ mt: '2rem' }}>
        <Button component="a" href="/app" variant="text" startIcon={<ArrowLeft size={14} aria-hidden />}>
          {t('backLedger')}
        </Button>
      </Box>
    </PageColumn>
  );
};
