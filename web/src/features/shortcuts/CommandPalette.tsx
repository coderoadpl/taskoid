import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Dialog } from '@mui/material';
import { styled } from '@mui/material/styles';
import { Check, Search } from 'lucide-react';

import { Kbd } from '../../components/ui/Kbd.js';
import { useI18n } from '../../i18n/locale.js';
import { isComposing } from '../../lib/keys.js';
import { tk } from '../../theme/taskoid-theme.js';
import { rankGroups } from './index.web.js';

export interface PaletteItem {
  readonly key: string;
  readonly group: string;
  readonly label: string;
  readonly secondary?: string | undefined;
  readonly icon: ReactNode;
  readonly keys?: readonly string[] | undefined;
  readonly search?: readonly string[];
  readonly checked?: boolean;
  readonly run: () => void;
}

const GROUP_LIMIT = 30;

const Field = styled('label')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  padding: '0 16px',
  height: 52,
  borderBottom: `1px solid ${tk(theme).divider}`,
  color: tk(theme).text.secondary,
  '&:focus-within': { boxShadow: `inset 0 0 0 2px ${tk(theme).accent}` },
}));

const Scope = styled('span')(({ theme }) => ({ flex: 'none', fontSize: 12, color: tk(theme).text.tertiary }));

const Footer = styled('div')(({ theme }) => ({
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  alignContent: 'center',
  columnGap: 16,
  rowGap: 4,
  minHeight: 40,
  padding: '6px 16px',
  boxSizing: 'border-box',
  borderTop: `1px solid ${tk(theme).divider}`,
  backgroundColor: tk(theme).bg.sidebar,
  color: tk(theme).text.secondary,
  fontSize: 12,
  '& [data-kbd]': { marginLeft: 0, paddingLeft: 0 },
}));

const Legend = styled('span')({ display: 'inline-flex', alignItems: 'center', gap: 6 });

const Input = styled('input')(({ theme }) => ({
  flex: 1,
  minWidth: 0,
  border: 'none',
  background: 'none',
  font: 'inherit',
  fontSize: 15,
  color: tk(theme).text.primary,
  '&:focus-visible': { outline: 'none' },
}));

const List = styled('ul')({ listStyle: 'none', margin: 0, padding: '6px 0', maxHeight: 'min(420px, 60vh)', overflowY: 'auto' });

const Group = styled('ul')({ listStyle: 'none', margin: 0, padding: 0 });

const GroupLabel = styled('div')(({ theme }) => ({
  padding: '8px 16px 4px',
  fontSize: 11,
  fontWeight: 600,
  letterSpacing: '0.04em',
  textTransform: 'uppercase',
  color: tk(theme).text.tertiary,
}));

const Option = styled('li')(({ theme }) => ({
  display: 'flex',
  alignItems: 'center',
  gap: 10,
  minHeight: 36,
  margin: '0 6px',
  padding: '0 10px',
  borderRadius: 6,
  cursor: 'pointer',
  color: tk(theme).text.primary,
  fontSize: 13,
  '&[aria-selected="true"]': { backgroundColor: tk(theme).bg.selected, boxShadow: `inset 2px 0 0 ${tk(theme).accent}` },
}));

const Icon = styled('span')(({ theme }) => ({ display: 'inline-flex', flex: 'none', width: 16, color: tk(theme).text.secondary }));

const Text = styled('span')({ display: 'flex', flexDirection: 'column', minWidth: 0, padding: '6px 0' });

const Secondary = styled('span')(({ theme }) => ({ fontSize: 12, color: tk(theme).text.secondary, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }));

const Empty = styled('p')(({ theme }) => ({ margin: 0, padding: '18px 16px', fontSize: 13, color: tk(theme).text.secondary }));

const searchOf = (item: PaletteItem) => item.search ?? [item.label, item.secondary ?? ''];

interface CommandPaletteProps {
  readonly open: boolean;
  readonly label: string;
  readonly placeholder: string;
  readonly items: (query: string) => readonly PaletteItem[];
  readonly status?: string | null;
  readonly scope?: string | null;
  readonly onCycleScope?: (step: 1 | -1) => void;
  readonly onClose: () => void;
}

export const CommandPalette = ({ open, label, placeholder, items, status = null, scope = null, onCycleScope, onClose }: CommandPaletteProps) => {
  const { t } = useI18n();
  const id = useId();
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) {
      setQuery('');
      setActive(0);
    }
  }
  const input = useRef<HTMLInputElement>(null);
  const groups = rankGroups(items(query), query, searchOf, GROUP_LIMIT);
  const flat = groups.flatMap((group) => group.items);
  const current = flat[Math.min(active, flat.length - 1)];
  const optionId = (key: string) => `${id}-${key}`;

  useEffect(() => {
    if (current !== undefined) document.getElementById(optionId(current.key))?.scrollIntoView({ block: 'nearest' });
  });

  const run = (item: PaletteItem) => {
    onClose();
    item.run();
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      fullWidth
      maxWidth="sm"
      slotProps={{ transition: { onEnter: () => input.current?.focus() }, paper: { 'aria-label': label, sx: { alignSelf: 'flex-start', mt: '12vh', overflow: 'hidden' } } }}
    >
      <Field>
        <Search size={16} strokeWidth={1.8} aria-hidden />
        <Input
          ref={input}
          role="combobox"
          aria-expanded
          aria-autocomplete="list"
          aria-controls={`${id}-list`}
          aria-activedescendant={current === undefined ? undefined : optionId(current.key)}
          aria-label={placeholder}
          placeholder={placeholder}
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setActive(0);
          }}
          onKeyDown={(event) => {
            if (isComposing(event.nativeEvent)) {
              event.stopPropagation();
              return;
            }
            if (event.key === 'Tab' && onCycleScope !== undefined && !event.altKey && !event.ctrlKey && !event.metaKey) {
              event.preventDefault();
              onCycleScope(event.shiftKey ? -1 : 1);
              setActive(0);
              return;
            }
            const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
            if (step !== 0 && flat.length > 0) {
              event.preventDefault();
              setActive((Math.min(active, flat.length - 1) + step + flat.length) % flat.length);
            } else if (event.key === 'Enter' && current !== undefined) {
              event.preventDefault();
              run(current);
            }
          }}
        />
        {scope === null ? null : <Scope aria-label={t('paletteScope')} data-palette-scope="">{scope}</Scope>}
      </Field>
      <List id={`${id}-list`} role="listbox" aria-label={label}>
        {groups.map((group, index) => (
          <li key={group.group} role="presentation">
            <GroupLabel id={`${id}-group-${index}`}>{group.group}</GroupLabel>
            <Group role="group" aria-labelledby={`${id}-group-${index}`}>
              {group.items.map((item) => (
                <Option
                  key={item.key}
                  id={optionId(item.key)}
                  role="option"
                  aria-selected={item === current}
                  onMouseMove={() => setActive(flat.indexOf(item))}
                  onClick={() => run(item)}
                >
                  <Icon aria-hidden>{item.icon}</Icon>
                  <Text>
                    <span>{item.label}</span>
                    {item.secondary === undefined ? null : <Secondary>{item.secondary}</Secondary>}
                  </Text>
                  {item.checked === true ? <Check size={14} strokeWidth={2} aria-hidden /> : null}
                  {item.keys === undefined ? null : <Kbd keys={item.keys} />}
                </Option>
              ))}
            </Group>
          </li>
        ))}
      </List>
      {flat.length === 0 ? <Empty role="status">{status ?? t('paletteEmpty')}</Empty> : null}
      <Footer aria-label={t('paletteKeys')} role="note">
        <Legend><Kbd keys={['ArrowUp', 'ArrowDown']} />{t('paletteKeyNavigate')}</Legend>
        <Legend><Kbd keys={['Enter']} />{t('paletteKeyOpen')}</Legend>
        {onCycleScope === undefined ? null : <Legend><Kbd keys={['Tab']} />{t('paletteKeyScope')}</Legend>}
        <Legend><Kbd keys={['Escape']} />{t('paletteKeyClose')}</Legend>
      </Footer>
    </Dialog>
  );
};
