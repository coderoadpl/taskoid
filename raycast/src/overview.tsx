import { Action, ActionPanel, List } from '@raycast/api';
import { usePromise } from '@raycast/utils';
import { useConnection } from './connection.js';
import { createCommandClient } from './core/client.js';
import { loadOverview } from './core/overview.js';

export default function Overview() {
  const { preferences, session } = useConnection();
  const { data, isLoading, error } = usePromise(async () => loadOverview(createCommandClient(preferences, { session })()));

  return (
    <List isLoading={isLoading} searchBarPlaceholder="Filter this quarter’s epics…">
      <List.EmptyView title={error ? 'Could Not Load Epics' : 'No Epics This Quarter'} {...(error ? { description: error.message } : {})} />
      {data && (
        <List.Section title={`${data.quarter.from} to ${data.quarter.to}`}>
          {data.epics.map((epic) => (
            <List.Item
              key={epic.id}
              title={epic.name}
              subtitle={`${epic.ref} · ${epic.projectName}`}
              keywords={[epic.ref, epic.projectName, epic.risk]}
              accessories={[
                { text: epic.risk },
                ...(epic.targetOn === null ? [] : [{ text: epic.targetOn }]),
                ...(epic.percent === null ? [] : [{ text: `${String(epic.percent)}%` }]),
              ]}
              actions={(
                <ActionPanel>
                  <Action.Open title="Open in Taskoid" target={epic.url} />
                  <Action.CopyToClipboard title="Copy Link" content={epic.url} />
                </ActionPanel>
              )}
            />
          ))}
        </List.Section>
      )}
    </List>
  );
}
