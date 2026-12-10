import { Action, ActionPanel, List } from '@raycast/api';
import { useCachedPromise } from '@raycast/utils';
import { useRef } from 'react';
import { useConnection } from './connection.js';
import { createCommandClient } from './core/client.js';
import { loadOpenTasks } from './core/open-task.js';

export default function OpenTask() {
  const { preferences, session } = useConnection();
  const abortable = useRef<AbortController>(null);
  const { data, isLoading, error } = useCachedPromise(
    async (connection: typeof preferences) => loadOpenTasks(createCommandClient(connection, { session })(), abortable.current?.signal),
    [preferences],
    { abortable },
  );

  return (
    <List filtering isLoading={isLoading} searchBarPlaceholder="Search open tasks by title or reference…">
      <List.EmptyView title={error ? 'Could Not Load Tasks' : 'No Open Tasks Found'} {...(error ? { description: error.message } : {})} />
      {!error && data?.map((task) => (
        <List.Item
          key={task.id}
          title={task.title}
          subtitle={task.ref}
          keywords={task.keywords}
          actions={<ActionPanel><Action.Open title="Open in Taskoid" target={task.url} /></ActionPanel>}
        />
      ))}
    </List>
  );
}
