import { Action, ActionPanel, Detail, Form, open, showToast, Toast } from '@raycast/api';
import { useEffect, useRef, useState } from 'react';
import { useConnection } from './connection.js';
import { createCommandClient } from './core/client.js';
import { createQuickAddActions } from './core/quick-add.js';

type Draft = NonNullable<Awaited<ReturnType<ReturnType<typeof createQuickAddActions>['preview']>>>;

export default function QuickAdd() {
  const { preferences, session } = useConnection();
  const [actions] = useState(() => createQuickAddActions(createCommandClient(preferences, { session })));
  const [text, setText] = useState('');
  const [acceptOneOff, setAcceptOneOff] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [previewError, setPreviewError] = useState('');
  const [saving, setSaving] = useState(false);
  const savingNow = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    void actions.preview(text, controller.signal).then(
      (next) => { if (!controller.signal.aborted) setDraft(next); },
      (error: unknown) => {
        if (!controller.signal.aborted) setPreviewError(error instanceof Error ? error.message : 'Preview failed.');
      },
    );
    return () => controller.abort();
  }, [actions, text]);

  function updateText(next: string) {
    if (savingNow.current || next === text) return;
    setText(next);
    setDraft(null);
    setPreviewError('');
    setAcceptOneOff(false);
  }

  const canCreate = draft?.request.text === text.trim() && draft.canCreate && (!draft.needsOneOff || acceptOneOff);

  async function submit() {
    if (!draft || !canCreate || savingNow.current) return;
    savingNow.current = true;
    setSaving(true);
    try {
      const created = await actions.create(draft, acceptOneOff);
      setText('');
      setDraft(null);
      setAcceptOneOff(false);
      await showToast({
        style: Toast.Style.Success,
        title: `Created ${created.ref}`,
        message: created.title,
        primaryAction: { title: 'Open in Taskoid', onAction: () => { void open(created.url).catch(showOpenError); } },
      });
    } catch (error) {
      await showToast({ style: Toast.Style.Failure, title: 'Could Not Create Task', message: error instanceof Error ? error.message : String(error) });
    } finally {
      savingNow.current = false;
      setSaving(false);
    }
  }

  return (
    <Form
      isLoading={saving || (text.trim() !== '' && !draft && !previewError)}
      actions={draft && !saving ? (
        <ActionPanel>
          {canCreate && <Action.SubmitForm title="Create Task" onSubmit={() => { void submit(); }} />}
          <Action.Push title="Show Preview Details" target={<PreviewDetails draft={draft} />} />
        </ActionPanel>
      ) : undefined}
    >
      <Form.TextField id="text" title="Task" placeholder="Kupić uszczelkę jutro o 10 #Kamper p2" value={text} onChange={updateText} {...(previewError ? { error: previewError } : {})} />
      {draft && (
        <>
          <Form.Separator />
          <Form.Description title="Preview" text={draft.title || 'No title yet'} />
          {draft.chips.length > 0 && <Form.Description title="Detected Tokens" text={draft.chips.join(' · ')} />}
          {draft.blockers.length > 0 && <Form.Description title="Blockers" text={draft.blockers.join(' · ')} />}
          {draft.warnings.length > 0 && <Form.Description title="Warnings" text={draft.warnings.join(' · ')} />}
          {draft.needsOneOff && <Form.Checkbox id="oneOff" label="Create as a one-off task" value={acceptOneOff} onChange={setAcceptOneOff} />}
        </>
      )}
    </Form>
  );
}

function PreviewDetails({ draft }: { draft: Draft }) {
  return (
    <Detail
      navigationTitle="Task Preview"
      metadata={(
        <Detail.Metadata>
          <Detail.Metadata.Label title="Title" text={draft.title || 'No title yet'} />
          {draft.chips.length > 0 && (
            <Detail.Metadata.TagList title="Detected Tokens">
              {draft.chips.map((chip, index) => <Detail.Metadata.TagList.Item key={`${index}:${chip}`} text={chip} />)}
            </Detail.Metadata.TagList>
          )}
          {draft.blockers.length > 0 && <Detail.Metadata.Label title="Blockers" text={draft.blockers.join(' · ')} />}
          {draft.warnings.length > 0 && <Detail.Metadata.Label title="Warnings" text={draft.warnings.join(' · ')} />}
        </Detail.Metadata>
      )}
    />
  );
}

const showOpenError = (error: unknown) => showToast({
  style: Toast.Style.Failure,
  title: 'Could Not Open Taskoid',
  message: error instanceof Error ? error.message : String(error),
});
