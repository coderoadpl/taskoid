import { Alert } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, NotebookPen } from 'lucide-react';

import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { InlineAdd } from '../../components/ui/InlineAdd.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { MetaItem, TaskMeta } from '../../components/ui/TaskMeta.js';
import { TaskList, TaskRow } from '../../components/ui/TaskRow.js';

const createdLabel = (iso: string) =>
  new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));

/**
 * The tenant ledger (US-015): the todos of the active tenant plus the add-entry
 * form. The authenticated shell (`AppLayout`) owns auth, the tenant switcher and
 * logout, and only renders this route once a tenant is resolved — so the page is
 * pure ledger content and reads the tenant name off the cached `/api/me`.
 */
export const TodosPage = () => {
  const queryClient = useQueryClient();
  const me = useQuery(actions.me);
  const todos = useQuery(actions.todos);

  const addTodo = useMutation({
    ...actions.addTodo,
    onSettled: () => queryClient.invalidateQueries(actions.addTodoInvalidates()),
  });

  const tenantName = me.data?.tenant?.name ?? 'this tenant';
  const entries = todos.data?.todos ?? [];

  return (
    <PageColumn title="Ledger">
      {todos.isPending ? <LoadingLine>Loading entries…</LoadingLine> : null}
      {todos.isError ? <Alert>{todos.error.message}</Alert> : null}
      {todos.data && entries.length === 0 ? (
        <EmptyState icon={NotebookPen}>No entries yet for {tenantName}.</EmptyState>
      ) : null}
      {entries.length > 0 ? (
        <Section>
          <SectionHeader title={tenantName} count={entries.length} />
          <TaskList>
            {entries.map((todo) => (
              <TaskRow
                key={todo.id}
                title={todo.title}
                meta={
                  <TaskMeta>
                    <MetaItem icon={CalendarPlus} srPrefix="Added">
                      {createdLabel(todo.createdAt)}
                    </MetaItem>
                  </TaskMeta>
                }
              />
            ))}
          </TaskList>
        </Section>
      ) : null}
      <InlineAdd
        actionLabel="Add entry"
        inputLabel="New todo title"
        placeholder={`New entry for ${tenantName}`}
        pending={addTodo.isPending}
        onSubmit={(title, reset) => addTodo.mutate({ title }, { onSuccess: reset })}
      />
      {addTodo.isError ? <Alert>{addTodo.error.message}</Alert> : null}
    </PageColumn>
  );
};
