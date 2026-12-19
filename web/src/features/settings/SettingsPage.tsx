import { useI18n } from '../../i18n/locale.js';
import { ArrowRight } from 'lucide-react';
import { Alert, Box, Chip, Divider, Link, Paper, Stack, Typography } from '@mui/material';
import { useQuery } from '@tanstack/react-query';
import { Link as RouterLink } from '@tanstack/react-router';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { ThemeSwitcher } from '../../components/ui/ThemeSwitcher.js';
import { BuildInfoSection } from './BuildInfoSection.js';
import { ConnectedAppsSection } from './ConnectedAppsSection.js';
import { CreateTenantForm } from './CreateTenantForm.js';
import { PasskeySection } from './PasskeySection.js';
import { PasswordSection } from './PasswordSection.js';
import { TokensSection } from './TokensSection.js';
import { TwoFactorSection } from './TwoFactorSection.js';
import { tenantUrl } from '../../lib/tenant.js';

/**
 * Settings home (US-017): the current tenant and the caller's staff role (read
 * from `/api/me`), links into the staff and domain sub-settings, the
 * tenant-management surface (switch to another tenant, or create a new one) and
 * the appearance switcher.
 */
const ARROW_LINK = { display: 'inline-flex', alignItems: 'center', gap: '4px' } as const;

export const SettingsPage = () => {
  const { t } = useI18n();
  const me = useQuery(actions.me);
  const tenants = useQuery(actions.tenants);
  const tenant = me.data?.tenant ?? null;
  const isOwner = tenant?.staffRole === 'owner';
  const isStaff = tenant?.staffRole !== null && tenant?.staffRole !== undefined;

  return (
    <PageColumn title={t('settings')}>
      <Paper variant="outlined" sx={{ p: '1.25rem', mb: '1.5rem' }}>
        <Typography variant="overline">{t('currentTenant')}</Typography>
        {tenant ? (
          <Stack direction="row" useFlexGap sx={{ alignItems: 'baseline', columnGap: '0.8rem', flexWrap: 'wrap', overflowWrap: 'anywhere', mt: '0.3rem' }}>
            <Typography variant="h2" component="p">
              {tenant.name}
            </Typography>
            <Typography variant="caption">{tenant.slug}</Typography>
            <Box sx={{ flex: 1 }} />
            <Chip size="small" variant="outlined" label={t(tenant.staffRole ?? 'member')} />
          </Stack>
        ) : (
          <Typography variant="body2" sx={{ mt: '0.3rem' }}>
            {t('noTenantSelected')}
          </Typography>
        )}
        {isStaff ? (
          <Stack direction="row" useFlexGap sx={{ columnGap: '1.2rem', mt: '1rem' }}>
            <Link component={RouterLink} to="/app/settings/staff" variant="body2" sx={ARROW_LINK}>
              {t('staffLink')}<ArrowRight size={14} aria-hidden />
            </Link>
            <Link component={RouterLink} to="/app/settings/domains" variant="body2" sx={ARROW_LINK}>
              {t('domainsLink')}<ArrowRight size={14} aria-hidden />
            </Link>
          </Stack>
        ) : null}
        {isStaff && !isOwner ? (
          <Alert severity="info" sx={{ mt: '1rem' }}>
            {t('adminNotice')}
          </Alert>
        ) : null}
      </Paper>

      <Paper variant="outlined" sx={{ p: '1.25rem' }}>
        <Typography variant="overline">{t('yourTenants')}</Typography>
        <Stack useFlexGap spacing="0.4rem" sx={{ mt: '0.4rem' }}>
          {tenants.data?.tenants.map((m) => {
            const url = tenantUrl(m.tenant.slug);
            const active = m.tenant.slug === tenant?.slug;
            const label = `${m.tenant.name} (${t(m.staffRole)})${active ? t('currentSuffix') : ''}`;
            return url === null || active ? (
              <Typography key={m.tenant.id} variant="body2" aria-current={active}>
                {label}
              </Typography>
            ) : (
              <Link key={m.tenant.id} href={url} variant="body2" sx={ARROW_LINK}>
                {label}<ArrowRight size={14} aria-hidden />
              </Link>
            );
          })}
        </Stack>
        {tenants.data?.canCreateTenant ? (
          <>
            <Divider sx={{ my: '1.2rem' }} />
            <Typography variant="overline" sx={{ display: 'block', mb: '0.6rem' }}>
              {t('newTenant')}
            </Typography>
            <CreateTenantForm />
          </>
        ) : null}
      </Paper>

      <Paper variant="outlined" sx={{ p: '1.25rem', mt: '1.5rem' }}>
        <Typography variant="overline" component="h2" sx={{ display: 'block', mb: '0.6rem' }}>
          {t('appearanceSection')}
        </Typography>
        <ThemeSwitcher />
      </Paper>

      <PasswordSection />
      <TwoFactorSection />
      <PasskeySection />
      {tenant ? <TokensSection /> : null}
      <ConnectedAppsSection />
      <BuildInfoSection />
    </PageColumn>
  );
};
