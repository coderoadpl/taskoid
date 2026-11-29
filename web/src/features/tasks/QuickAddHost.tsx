import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Dialog, Drawer, useMediaQuery } from '@mui/material';
import { styled, useTheme } from '@mui/material/styles';

import { useI18n } from '../../i18n/locale.js';
import { QuickAddContext, type QuickAddSurfaceKind } from './quick-add-context.js';
import { QuickAddEditor, type QuickAddDefaults } from './QuickAdd.js';

const Sheet = styled(Drawer)({
  '& .MuiDrawer-paper': { borderRadius: '14px 14px 0 0', paddingBottom: 'env(safe-area-inset-bottom)' },
});

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

const isPlainQ = (event: KeyboardEvent) =>
  event.key.toLowerCase() === 'q' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat;

interface QuickAddHostProps {
  defaults: QuickAddDefaults;
  children: ReactNode;
}

/** Owns the `q` shortcut and the shell-level surface: a dialog at 900 px and up, a bottom sheet below. */
export const QuickAddHost = ({ defaults, children }: QuickAddHostProps) => {
  const { t } = useI18n();
  const isDesktop = useMediaQuery(useTheme().breakpoints.up('md'), { noSsr: true });
  const [open, setOpen] = useState(false);
  const openers = useRef<(() => void)[]>([]);

  const request = (kind: QuickAddSurfaceKind = 'nearest') => {
    const inline = openers.current.at(-1);
    if (kind === 'nearest' && isDesktop && inline !== undefined) inline();
    else setOpen(true);
  };
  const register = (opener: () => void) => {
    openers.current.push(opener);
    return () => {
      openers.current = openers.current.filter((entry) => entry !== opener);
    };
  };

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPlainQ(event) || isTyping(event.target) || document.querySelector('[role="dialog"], [role="menu"]') !== null) return;
      event.preventDefault();
      const inline = openers.current.at(-1);
      if (isDesktop && inline !== undefined) inline();
      else setOpen(true);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDesktop]);

  const close = () => setOpen(false);
  const editor = <QuickAddEditor flat defaults={defaults} onClose={close} />;

  return (
    <QuickAddContext value={{ request, register }}>
      {children}
      {isDesktop ? (
        <Dialog open={open} onClose={close} fullWidth maxWidth="sm"
          slotProps={{ paper: { 'aria-label': t('quickAdd'), sx: { alignSelf: 'flex-start', mt: '12vh', overflow: 'hidden' } } }}>
          {open ? editor : null}
        </Dialog>
      ) : (
        <Sheet anchor="bottom" open={open} onClose={close} slotProps={{ paper: { role: 'dialog', 'aria-label': t('quickAdd') } }}>
          {open ? editor : null}
        </Sheet>
      )}
    </QuickAddContext>
  );
};
