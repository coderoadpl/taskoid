import { useState } from 'react';
import { IconButton, Popover } from '@mui/material';
import { SlidersHorizontal } from 'lucide-react';

import { useI18n } from '../../i18n/locale.js';
import { ThemeSwitcher } from '../ui/ThemeSwitcher.js';

export const MobileDisplay = () => {
  const { t } = useI18n();
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  return (
    <>
      <IconButton aria-label={t('display')} aria-expanded={anchor !== null} onClick={(event) => setAnchor(event.currentTarget)}>
        <SlidersHorizontal size={18} strokeWidth={1.6} aria-hidden />
      </IconButton>
      <Popover
        anchorEl={anchor}
        open={anchor !== null}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        slotProps={{ paper: { sx: { p: 2 } } }}
      >
        <ThemeSwitcher />
      </Popover>
    </>
  );
};
