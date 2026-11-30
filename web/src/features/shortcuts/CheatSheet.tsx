import { Dialog, DialogContent, DialogTitle } from '@mui/material';
import { styled } from '@mui/material/styles';

import { availableShortcuts, type ShortcutBinding } from '@taskoid/domain';

import { Kbd } from '../../components/ui/Kbd.js';
import { useI18n } from '../../i18n/locale.js';
import { tk } from '../../theme/taskoid-theme.js';

const Columns = styled('div')(({ theme }) => ({
  display: 'grid',
  gridTemplateColumns: '1fr 1fr',
  gap: '8px 32px',
  [theme.breakpoints.down('sm')]: { gridTemplateColumns: '1fr' },
}));

const Heading = styled('h3')(({ theme }) => ({
  margin: '0 0 6px',
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: tk(theme).text.tertiary,
}));

const Rows = styled('dl')({ margin: 0 });

const Row = styled('div')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  minHeight: 30,
  fontSize: 13,
  color: tk(theme).text.primary,
  '& dt, & dd': { margin: 0 },
  '& dd': { display: 'flex', marginLeft: 'auto', gap: 6 },
}));

const Column = ({ title, bindings }: { title: string; bindings: readonly ShortcutBinding[] }) => {
  const { t } = useI18n();
  return (
    <section>
      <Heading>{title}</Heading>
      <Rows>
        {bindings.map((binding) => (
          <Row key={binding.id} data-shortcut={binding.id}>
            <dt>{t(binding.labelKey)}</dt>
            <dd>{binding.keys.map((keys) => <Kbd key={keys.join(' ')} keys={keys} />)}</dd>
          </Row>
        ))}
      </Rows>
    </section>
  );
};

export const CheatSheet = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const { t } = useI18n();
  const bindings = availableShortcuts();
  return (
    <Dialog open={open} onClose={onClose} fullWidth slotProps={{ paper: { sx: { maxWidth: 640 } } }} aria-labelledby="taskoid-cheat-sheet">
      <DialogTitle id="taskoid-cheat-sheet">{t('shortcutCheatSheet')}</DialogTitle>
      <DialogContent>
        <Columns>
          <Column title={t('cheatSheetGlobal')} bindings={bindings.filter((binding) => binding.scopes.includes('global'))} />
          <Column title={t('cheatSheetTasks')} bindings={bindings.filter((binding) => !binding.scopes.includes('global'))} />
        </Columns>
      </DialogContent>
    </Dialog>
  );
};
