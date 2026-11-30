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
  List,
  ListItem,
  ListItemText,
  OutlinedInput,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { PageColumn } from '../../components/layout/PageColumn.js';
import { actions } from '../../api.js';

type DomainTarget = { cname: string | null; ip: string | null };
type RequiredDnsRecord = {
  type: string;
  name: string;
  value: string;
  purpose: 'ownership-verification' | 'pointing';
};

const DnsRecords = ({ records }: { records: RequiredDnsRecord[] }) => {
  const { t } = useI18n();
  if (records.length === 0) return null;
  return (
    <Alert severity="warning" sx={{ mt: '0.8rem' }}>
      <Typography variant="overline" sx={{ display: 'block' }}>
        {t('configureDNS')}
      </Typography>
      <Stack sx={{ gap: '0.6rem' }}>
        {records.map((record) => (
          <Box key={`${record.type}:${record.name}:${record.value}`}>
            <Typography>
              {record.type} {record.name} {record.value}
            </Typography>
            <Typography variant="caption">{t('dnsPurpose')} {t(record.purpose === 'pointing' ? 'pointDomain' : 'verifyOwnership')}</Typography>
          </Box>
        ))}
      </Stack>
    </Alert>
  );
};

/**
 * Domains settings (US-019): the tenant's custom domains with verified status,
 * an add form that shows the required DNS record, a per-domain re-check, and a
 * confirmed remove. Adding, checking and removing are owner-only server-side —
 * a non-owner sees the roster but its errors surface humanely.
 */
export const DomainsPage = () => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const domains = useQuery(actions.domains);
  const [domain, setDomain] = useState('');
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const [requiredDnsRecords, setRequiredDnsRecords] = useState<RequiredDnsRecord[]>([]);

  const invalidate = () => queryClient.invalidateQueries(actions.domainsInvalidates());

  const add = useMutation({
    ...actions.addDomain,
    onSuccess: (data) => {
      setDomain('');
      setRequiredDnsRecords(data.requiredDnsRecords ?? []);
    },
    onSettled: invalidate,
  });
  const check = useMutation({
    ...actions.checkDomain,
    onSuccess: (data) => setRequiredDnsRecords(data.requiredDnsRecords ?? []),
    onSettled: invalidate,
  });
  const remove = useMutation({ ...actions.removeDomain, onSettled: invalidate });

  const target: DomainTarget = domains.data?.target ?? { cname: null, ip: null };

  const confirmRemove = () => {
    if (!pendingRemove) return;
    remove.mutate({ domain: pendingRemove });
    setPendingRemove(null);
  };

  return (
    <PageColumn
      title={t('domains')}
      subtitle={t('domainsSubtitle')}
    >
      {domains.isPending ? (
        <Typography variant="h2" component="p" sx={{ py: 2 }}>
          {t('readingDomains')}
        </Typography>
      ) : null}
      {domains.isError ? <Alert>{t(errorMessage(domains.error))}</Alert> : null}
      {domains.data ? (
        domains.data.domains.length === 0 ? (
          <Typography variant="h2" component="p" sx={{ py: '24px' }}>
            {t('noDomains')}
          </Typography>
        ) : (
          <List disablePadding>
            {domains.data.domains.map((row) => (
              <ListItem key={row.id} disableGutters sx={{ px: '0.2rem', gap: '0.6rem', flexWrap: 'wrap' }}>
                <ListItemText primary={row.domain} slotProps={{ primary: { sx: { overflowWrap: 'anywhere' } } }} />
                <Chip
                  size="small"
                  variant="outlined"
                  color={row.verified ? 'success' : 'default'}
                  label={row.verified ? t('verified') : t('pending')}
                />
                <Button
                  variant="text"
                  size="small"
                  disabled={check.isPending}
                  onClick={() => check.mutate({ domain: row.domain })}
                >
                  {t('check')}
                </Button>
                <Button
                  variant="text"
                  size="small"
                  color="error"
                  disabled={remove.isPending}
                  onClick={() => setPendingRemove(row.domain)}
                >
                  {t('remove')}
                </Button>
              </ListItem>
            ))}
          </List>
        )
      ) : null}

      <Paper variant="outlined" sx={{ mt: '1.5rem', p: '1rem' }}>
        <Typography variant="overline" sx={{ display: 'block', mb: '0.4rem' }}>
          {t('addCustomDomain')}
        </Typography>
        <Alert severity="info" sx={{ mb: '0.8rem' }}>
          {target.cname ? f.dnsCname(target.cname) : target.ip ? f.dnsIp(target.ip) : t('pointDeployment')}
        </Alert>
        <Box
          component="form"
          onSubmit={(event: FormEvent) => {
            event.preventDefault();
            if (domain.trim()) add.mutate({ domain });
          }}
          sx={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}
        >
          <OutlinedInput
            value={domain}
            onChange={(event) => setDomain(event.target.value)}
            placeholder="shop.example.com"
            size="small"
            inputProps={{ 'aria-label': t('newDomain') }}
            sx={{ flex: '2 1 12rem' }}
          />
          <Button type="submit" variant="contained" disabled={add.isPending}>
            {add.isPending ? t('adding') : t('addDomain')}
          </Button>
        </Box>
        <DnsRecords records={requiredDnsRecords} />
      </Paper>
      {add.isError ? <Alert sx={{ mt: '0.6rem' }}>{t(errorMessage(add.error, { conflict: 'domainAttached' }))}</Alert> : null}
      {check.isError ? <Alert sx={{ mt: '0.6rem' }}>{t(errorMessage(check.error))}</Alert> : null}
      {remove.isError ? <Alert sx={{ mt: '0.6rem' }}>{t(errorMessage(remove.error))}</Alert> : null}

      <Dialog open={pendingRemove !== null} onClose={() => setPendingRemove(null)}>
        <DialogTitle>{t('removeDomain')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {pendingRemove
              ? f.removeDomain(pendingRemove)
              : ''}
          </DialogContentText>
        </DialogContent>
        <DialogActions>
          <Button onClick={() => setPendingRemove(null)}>{t('cancel')}</Button>
          <Button color="error" variant="contained" onClick={confirmRemove}>
            {t('removeConfirm')}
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
