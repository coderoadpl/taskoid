import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Alert, Button, Divider, ListItemText, Menu, MenuItem } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Calendar, CalendarClock, Flag, Hash, PanelTop, Repeat, Tag, Target, Timer, TriangleAlert, User, type LucideIcon } from 'lucide-react';

import { ApiError } from '@taskoid/client';

import { actions } from '../../api.js';
import {
  AddTaskRow, AddTaskRowContent, ChipRow, DestinationButton, MenuDot, PickerChip, PreviewChip, QuickAddBody, QuickAddFooter, QuickAddFrame,
  QuickAddNotice, Spacer, TokenEditor, type ChipTone,
} from '../../components/ui/QuickAddParts.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import type { Message } from '../../lib/copy.js';
import { describeDue } from '../../lib/due.js';
import { useQuickAddInline, useQuickAddPage } from './quick-add-context.js';
import {
  appendToken, browserTimezone, createRefusal, isAddedChip, parseLocally, previewOf, quickAddRequest, quickAddView, removeSpan, typedDestination, withDefaultDue,
  type Chip, type CreateRefusal, type Destination, type QuickAddDefaults,
} from './quick-add-model.js';

const PREVIEW_DELAY_MS = 180;

const nameIcon: Record<Extract<Chip, { kind: 'name' }>['name'], LucideIcon> = { project: Hash, section: PanelTop, label: Tag, assignee: User };

interface ChipViewProps {
  chip: Chip;
  now: Date;
  onRemove?: () => void;
}

const ChipView = ({ chip, now, onRemove }: ChipViewProps) => {
  const { t, f, locale } = useI18n();
  const chipProps = (tone: ChipTone, icon: LucideIcon, label: string, priority = 4) =>
    ({ tone, icon, label, priority, ...(onRemove === undefined ? {} : { removeLabel: f.removeToken(label), onRemove }) });
  const noteProps = (icon: LucideIcon, label: string) => ({ tone: 'warn' as const, icon, label });
  switch (chip.kind) {
    case 'date': {
      const icon = chip.field === 'deadline' ? Target : chip.field === 'due' ? Calendar : CalendarClock;
      return <PreviewChip {...chipProps('time', icon, describeDue(chip.value, now, locale, { alwaysTime: true }).label)} />;
    }
    case 'priority': return <PreviewChip {...chipProps('priority', Flag, f.priorityChip(chip.priority), chip.priority)} />;
    case 'duration': return <PreviewChip {...chipProps('time', Timer, f.durationChip(chip.minutes))} />;
    case 'recurrence': return chip.recognized
      ? <PreviewChip {...chipProps('time', Repeat, f.repeats(chip.text))} />
      : <PreviewChip {...noteProps(Repeat, t('repeatNotRecognized'))} />;
    case 'name': {
      const icon = nameIcon[chip.name];
      if (chip.status === 'unknown') return <PreviewChip {...chipProps('warn', icon, f.unknownName(chip.text))} />;
      if (chip.status === 'ambiguous') return <PreviewChip {...chipProps('warn', icon, f.ambiguousName(chip.text, chip.candidates))} />;
      const label = chip.name === 'assignee' && chip.label === 'me' ? t('assignedToMe') : chip.label;
      return <PreviewChip {...chipProps('name', icon, label)} />;
    }
    case 'warning': {
      if (chip.code === 'duplicate') return <PreviewChip {...chipProps('warn', TriangleAlert, f.duplicateToken(chip.text))} />;
      const label = chip.code === 'date_not_recognized' ? f.dateNotRecognized(chip.text) : f.assigneeNotRecognized(chip.text);
      return <PreviewChip {...noteProps(TriangleAlert, label)} />;
    }
  }
};

interface QuickAddEditorProps {
  defaults?: QuickAddDefaults;
  defaultDue?: string | undefined;
  notice?: Message | undefined;
  flat?: boolean;
  onClose: () => void;
  onCreated?: () => void;
}

const ENTER_SUBMITS = (event: KeyboardEvent) => event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing;

export const QuickAddEditor = ({ defaults = {}, defaultDue, notice, flat = false, onClose, onCreated }: QuickAddEditorProps) => {
  const { t, locale } = useI18n();
  const queryClient = useQueryClient();
  const fieldRef = useRef<HTMLTextAreaElement>(null);
  const caretRef = useRef<number | null>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const refocusField = useRef(false);
  const [text, setText] = useState('');
  const liveText = useRef('');
  const submitted = useRef<string | null>(null);
  const inFlight = useRef(false);
  const [chosen, setChosen] = useState<Destination | null>(null);
  const [refusal, setRefusal] = useState<CreateRefusal>(null);
  const [dueCleared, setDueCleared] = useState(false);
  const [pickerAnchor, setPickerAnchor] = useState<HTMLElement | null>(null);
  const workspace = useQuery(actions.workspace);
  const projects = useQuery(actions.projects);
  const preview = useMutation(actions.quickAddPreview);
  const create = useMutation({
    ...actions.quickAddCreate,
    onSuccess: () => {
      for (const filter of actions.taskWriteInvalidates()) void queryClient.invalidateQueries(filter);
      onCreated?.();
      if (liveText.current !== submitted.current) return;
      liveText.current = '';
      setText('');
      setChosen(null);
      setRefusal(null);
      setDueCleared(false);
    },
    onError: (error) => {
      if (liveText.current === submitted.current) setRefusal(error instanceof ApiError ? createRefusal(error.details) : null);
    },
    onSettled: () => {
      inFlight.current = false;
    },
  });

  const now = new Date();
  const timezone = browserTimezone();
  const weekStart = workspace.data?.weekStart ?? 1;
  const context = { now, timezone, locale, weekStart };
  const local = parseLocally(text, context);
  const { sent, parse } = withDefaultDue(text, local, dueCleared ? undefined : defaultDue, context);
  const view = quickAddView(sent, parse, previewOf(preview.data), text);
  const blank = local === null || local.title === '';
  const projectList = projects.data?.items ?? [];
  const inbox = projectList.find((project) => project.isInbox);
  const base: Destination | null = chosen ?? (defaults.projectId === undefined ? inbox === undefined ? null : { projectId: inbox.id, sectionId: undefined }
    : { projectId: defaults.projectId, sectionId: defaults.sectionId });
  const { destination, section: typedSection } = typedDestination(view, previewOf(preview.data), base,
    (name) => projectList.find((project) => project.name === name)?.id);
  const sections = useQuery({
    ...actions.sections(destination?.projectId ?? ''),
    enabled: destination !== null && (pickerAnchor !== null || (typedSection === undefined && destination.sectionId !== undefined)),
  });
  const projectId = base === null || (base.projectId === inbox?.id && base.sectionId === undefined) ? undefined : base.projectId;
  const sectionId = base?.sectionId;
  const previewMutate = preview.mutate;

  useEffect(() => {
    fieldRef.current?.focus();
  }, []);

  useEffect(() => {
    const field = fieldRef.current;
    if (caretRef.current === null || field === null) return;
    field.setSelectionRange(caretRef.current, caretRef.current);
    caretRef.current = null;
  }, [text]);

  useEffect(() => {
    if (refusal === 'one_off') confirmRef.current?.focus();
  }, [refusal]);

  useEffect(() => {
    if (pickerAnchor !== null || !refocusField.current) return;
    refocusField.current = false;
    fieldRef.current?.focus();
  }, [pickerAnchor]);

  useEffect(() => {
    if (sent.trim() === '') return;
    const timer = setTimeout(() => previewMutate(quickAddRequest({ text: sent, now: new Date(), timezone, locale, projectId, sectionId })), PREVIEW_DELAY_MS);
    return () => clearTimeout(timer);
  }, [sent, timezone, locale, projectId, sectionId, previewMutate]);

  const submit = (acceptOneOff: boolean) => {
    if (blank || inFlight.current) return;
    inFlight.current = true;
    submitted.current = text;
    create.mutate({
      ...quickAddRequest({ text: sent, now: new Date(), timezone, locale, projectId, sectionId }),
      acceptOneOff,
      ...(defaults.epicId === undefined ? {} : { epicId: defaults.epicId }),
    });
  };

  const edit = (next: string, caret: number | null = null) => {
    caretRef.current = caret;
    setRefusal(null);
    if (!inFlight.current) create.reset();
    liveText.current = next;
    if (next.trim() === '') setDueCleared(false);
    setText(next);
  };

  const insertToken = (token: string, caretFromEnd: number) => {
    const next = appendToken(text, token);
    edit(next, next.length - caretFromEnd);
    fieldRef.current?.focus();
  };

  const closePicker = () => {
    refocusField.current = true;
    setPickerAnchor(null);
  };

  const pick = (projectId: string, sectionId: string | undefined) => {
    let next = text;
    for (const chip of [...view.chips].reverse()) {
      if (chip.kind === 'name' && (chip.name === 'project' || chip.name === 'section')) next = removeSpan(next, chip.start, chip.end);
    }
    setChosen({ projectId, sectionId });
    closePicker();
    edit(next);
  };

  const shownProject = projectList.find((project) => project.id === destination?.projectId);
  const projectLabel = (project: { name: string; isInbox: boolean }) => project.isInbox ? t('inbox') : project.name;
  const shownSection = typedSection !== undefined ? (typedSection.status === 'resolved' ? typedSection.label : null)
    : (sections.data?.items.find((section) => section.id === destination?.sectionId)?.name ?? null);
  const hasLabel = view.chips.some((chip) => chip.kind === 'name' && chip.name === 'label');
  const hasDeadline = view.chips.some((chip) => chip.kind === 'date' && chip.field === 'deadline');
  const createError = create.error instanceof ApiError && createRefusal(create.error.details) !== null ? null : create.error;

  return (
    <QuickAddFrame
      flat={flat}
      aria-label={t('quickAdd')}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.nativeEvent.isComposing || pickerAnchor !== null) return;
        event.preventDefault();
        if (refusal === null) {
          onClose();
          return;
        }
        event.stopPropagation();
        setRefusal(null);
        fieldRef.current?.focus();
      }}
      onSubmit={(event) => {
        event.preventDefault();
        submit(false);
      }}
    >
      <QuickAddBody>
        <TokenEditor
          fieldRef={fieldRef}
          value={text}
          segments={view.segments}
          aria-label={t('newTaskTitle')}
          placeholder={t('taskName')}
          onChange={(event) => edit(event.target.value)}
          onKeyDown={(event) => {
            if (!ENTER_SUBMITS(event)) return;
            event.preventDefault();
            submit(false);
          }}
        />
        {text.trim() === '' ? null : (
          <ChipRow aria-label={t('quickAddDetails')} role="group">
            {view.chips.map((chip) => (
              <ChipView key={`${chip.kind}:${chip.start}`} chip={chip} now={now}
                onRemove={isAddedChip(text, chip) ? () => setDueCleared(true) : () => edit(removeSpan(text, chip.start, chip.end))} />
            ))}
            {view.problems.map((problem) => (
              <PreviewChip key={problem} tone="warn" icon={TriangleAlert}
                label={t(problem === 'empty_title' ? 'emptyTitleWarning' : problem === 'title_too_long' ? 'titleTooLong' : 'projectRequired')} />
            ))}
            {hasLabel ? null : <PickerChip icon={Tag} label={t('labels')} onClick={() => insertToken('@', 0)} />}
            {hasDeadline ? null : <PickerChip icon={Target} label={t('deadline')} onClick={() => insertToken('{}', 1)} />}
          </ChipRow>
        )}
        {notice === undefined ? null : <QuickAddNotice>{t(notice)}</QuickAddNotice>}
        {refusal === 'one_off' ? (
          <QuickAddNotice role="alert">
            {t('oneOffPrompt')}
            <Spacer />
            <Button variant="contained" color="neutral" onClick={() => setRefusal(null)}>{t('keepEditing')}</Button>
            <Button ref={confirmRef} variant="contained" onClick={() => submit(true)}>{t('addOnce')}</Button>
          </QuickAddNotice>
        ) : null}
        {refusal === 'unresolved' ? <QuickAddNotice role="alert">{t('quickAddUnresolved')}</QuickAddNotice> : null}
        {createError === null ? null : <Alert sx={{ mt: 1.25 }}>{t(errorMessage(createError))}</Alert>}
      </QuickAddBody>
      <QuickAddFooter>
        {shownProject === undefined ? null : (
          <DestinationButton
            project={projectLabel(shownProject)}
            section={shownSection}
            color={shownProject.color}
            aria-label={t('chooseDestination')}
            aria-haspopup="menu"
            onClick={(event) => setPickerAnchor(event.currentTarget)}
          />
        )}
        <Menu anchorEl={pickerAnchor} open={pickerAnchor !== null} onClose={closePicker} disableRestoreFocus>
          {projectList.map((project) => (
            <MenuItem key={project.id} selected={project.id === destination?.projectId && destination.sectionId === undefined} onClick={() => pick(project.id, undefined)}>
              <MenuDot colorToken={project.color} aria-hidden />
              <ListItemText sx={{ ml: 1 }}>{projectLabel(project)}</ListItemText>
            </MenuItem>
          ))}
          {destination !== null && (sections.data?.items.length ?? 0) > 0 ? <Divider /> : null}
          {destination === null ? null : sections.data?.items.map((section) => (
            <MenuItem key={section.id} selected={section.id === destination.sectionId} onClick={() => pick(destination.projectId, section.id)}>
              <PanelTop size={14} strokeWidth={1.8} aria-hidden />
              <ListItemText sx={{ ml: 1 }}>{section.name}</ListItemText>
            </MenuItem>
          ))}
        </Menu>
        <Spacer />
        <Button variant="contained" color="neutral" onClick={onClose}>{t('cancel')}</Button>
        <Button type="submit" variant="contained" disabled={create.isPending || blank}>{t('addTask')}</Button>
      </QuickAddFooter>
    </QuickAddFrame>
  );
};

interface QuickAddProps {
  defaults?: QuickAddDefaults;
  defaultDue?: string;
  label?: string;
}

export const QuickAdd = ({ defaults = {}, defaultDue, label }: QuickAddProps) => {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const rowRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useQuickAddPage(defaults, defaultDue);
  useQuickAddInline(useCallback(() => setOpen(true), []));

  useEffect(() => {
    if (!open && restoreFocus.current) rowRef.current?.focus();
    restoreFocus.current = false;
  }, [open]);

  if (!open) {
    return (
      <AddTaskRow ref={rowRef} type="button" onClick={() => setOpen(true)}>
        <AddTaskRowContent label={label ?? t('addTask')} />
      </AddTaskRow>
    );
  }
  return (
    <QuickAddEditor
      defaults={defaults}
      defaultDue={defaultDue}
      onClose={() => {
        restoreFocus.current = true;
        setOpen(false);
      }}
    />
  );
};
