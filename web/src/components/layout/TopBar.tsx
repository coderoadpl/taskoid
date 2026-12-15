import { useI18n } from '../../i18n/locale.js';
import { Fragment, type ReactNode } from 'react';
import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';

const Root = styled('header')({
  display: 'flex',
  alignItems: 'center',
  gap: 4,
  height: 52,
  padding: '0 16px 0 24px',
  flex: 'none',
});

const Crumbs = styled('nav')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  ...theme.typography.body2,
  fontWeight: 500,
  color: tk(theme).text.secondary,
  '& .taskoid-crumb-sep': { color: tk(theme).text.disabled },
}));

interface TopBarProps {
  crumbs: readonly string[];
  actions?: ReactNode;
}

export const TopBar = ({ crumbs, actions }: TopBarProps) => {
  const { t } = useI18n();
  return (
    <Root>
      <Crumbs aria-label={t('breadcrumb')}>
        {crumbs.map((crumb, index) => (
          <Fragment key={`${index}-${crumb}`}>
            <span>{crumb}</span>
            <span className="taskoid-crumb-sep" aria-hidden>
              /
            </span>
          </Fragment>
        ))}
      </Crumbs>
      {actions}
    </Root>
  );
};
