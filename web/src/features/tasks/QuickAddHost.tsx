import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Dialog, Drawer, useMediaQuery } from '@mui/material';
import { styled, useTheme } from '@mui/material/styles';

import { useI18n } from '../../i18n/locale.js';
import { QuickAddContext, type QuickAddPage, type QuickAddSurfaceKind } from './quick-add-context.js';
import { QuickAddEditor } from './QuickAdd.js';

const Sheet = styled(Drawer)({
  '& .MuiDrawer-paper': { borderRadius: '14px 14px 0 0', paddingBottom: 'env(safe-area-inset-bottom)' },
});

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

const isPlainQ = (event: KeyboardEvent) =>
  event.key.toLowerCase() === 'q' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.repeat;

interface QuickAddHostProps {
  projectId?: string | undefined;
  location?: string | undefined;
  children: ReactNode;
}

export const QuickAddHost = ({ projectId, location, children }: QuickAddHostProps) => {
  const { t } = useI18n();
  const isDesktop = useMediaQuery(useTheme().breakpoints.up('md'), { noSsr: true });
  const [openedAt, setOpenedAt] = useState<{ location: string | undefined } | null>(null);
  const [pages, setPages] = useState<readonly QuickAddPage[]>([]);
  const [kept, setKept] = useState<QuickAddPage | null>(null);
  const inlines = useRef<(() => void)[]>([]);
  const currentLocation = useRef(location);
  const openRef = useRef(openedAt);

  useEffect(() => {
    currentLocation.current = location;
  }, [location]);
  useEffect(() => {
    openRef.current = openedAt;
  }, [openedAt]);

  const request = useCallback((kind: QuickAddSurfaceKind = 'nearest') => {
    const inline = inlines.current.at(-1);
    if (kind === 'nearest' && isDesktop && inline !== undefined) inline();
    else setOpenedAt({ location: currentLocation.current });
  }, [isDesktop]);
  const registerPage = useCallback((page: QuickAddPage) => {
    setPages((current) => [...current, page]);
    return () => setPages((current) => current.filter((entry) => entry !== page));
  }, []);
  const registerInline = useCallback((openInline: () => void) => {
    inlines.current.push(openInline);
    return () => {
      inlines.current = inlines.current.filter((entry) => entry !== openInline);
    };
  }, []);
  const host = useMemo(() => ({ request, registerPage, registerInline }), [request, registerPage, registerInline]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!isPlainQ(event) || isTyping(event.target) || document.querySelector('[role="dialog"], [role="menu"]') !== null) return;
      event.preventDefault();
      request();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [request]);

  const routePage = useMemo<QuickAddPage>(() => ({ defaults: { projectId }, defaultDue: undefined, notice: undefined }), [projectId]);
  // The page's context wins over the route: it alone knows a Today default due or an epic filter. It may settle while the surface is open,
  // never swap after a navigation: the draft was written for the page it was opened on.
  const live = pages.at(-1) ?? routePage;
  const onOpenedPage = openedAt !== null && openedAt.location === location;
  useEffect(() => {
    if (onOpenedPage) setKept(live);
  }, [onOpenedPage, live]);
  const page = onOpenedPage ? live : kept ?? live;
  const open = openedAt !== null;
  const close = () => {
    openRef.current = null;
    setOpenedAt(null);
  };
  const reopenHere = (opening: typeof openedAt) => {
    if (opening === null || openRef.current !== opening) return;
    setKept(null);
    setOpenedAt({ location: currentLocation.current });
  };
  const editor = open ? <QuickAddEditor flat defaults={page.defaults} defaultDue={page.defaultDue} notice={page.notice} onClose={close} onCreated={() => reopenHere(openedAt)} /> : null;

  return (
    <QuickAddContext value={host}>
      {children}
      {isDesktop ? (
        <Dialog open={open} onClose={close} fullWidth maxWidth="sm"
          slotProps={{ paper: { 'aria-label': t('quickAdd'), sx: { alignSelf: 'flex-start', mt: '12vh', overflow: 'hidden' } } }}>
          {editor}
        </Dialog>
      ) : (
        <Sheet anchor="bottom" open={open} onClose={close} slotProps={{ paper: { role: 'dialog', 'aria-label': t('quickAdd') } }}>
          {editor}
        </Sheet>
      )}
    </QuickAddContext>
  );
};
