import { useI18n } from '../../i18n/locale.js';
import { Fragment, type ReactNode } from 'react';
import { ChevronRight, Folder } from 'lucide-react';
import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';

const Root = styled('header')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 12,
  height: 56,
  margin: '0 28px',
  borderBottom: `1px solid ${tk(theme).border}`,
  flex: 'none',
}));

const Crumbs = styled('nav')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  minWidth: 0,
  ...theme.typography.body2,
  fontWeight: 500,
  color: tk(theme).text.secondary,
  marginRight: 'auto',
  '& svg': { flex: 'none' },
  '& span': { overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
  '& span:last-child': { color: tk(theme).text.primary, fontWeight: 600 },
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
        <Folder size={15} aria-hidden />
        {crumbs.map((crumb, index) => (
          <Fragment key={`${index}-${crumb}`}>
            {index === 0 ? null : <ChevronRight size={13} aria-hidden />}
            <span>{crumb}</span>
          </Fragment>
        ))}
      </Crumbs>
      {actions}
    </Root>
  );
};
