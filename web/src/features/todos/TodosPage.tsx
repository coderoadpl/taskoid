import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { Alert } from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CalendarPlus, NotebookPen } from 'lucide-react';

import { intlLocale, type Locale } from '../../lib/copy.js';
import { actions } from '../../api.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { EmptyState } from '../../components/ui/EmptyState.js';
import { InlineAdd } from '../../components/ui/InlineAdd.js';
import { LoadingLine } from '../../components/ui/LoadingLine.js';
import { Section, SectionHeader } from '../../components/ui/SectionHeader.js';
import { MetaItem, TaskMeta } from '../../components/ui/TaskMeta.js';
import { TaskList, TaskRow } from '../../components/ui/TaskRow.js';

const createdLabel = (iso: string, locale: Locale) =>
  new Intl.DateTimeFormat(intlLocale(locale), { day: 'numeric', month: 'short', year: 'numeric' }).format(new Date(iso));

/**
 * The tenant ledger (US-015): the todos of the active tenant plus the add-entry
 * form. The authenticated shell (`AppLayout`) owns auth, the tenant switcher and
 * logout, and only renders this route once a tenant is resolved — so the page is
 * pure ledger content and reads the tenant name off the cached `/api/me`.
 */
export const TodosPage = () => {
  const { t, f, locale } = useI18n();
  const queryClient = useQueryClient();
  const me = useQuery(actions.me);
  const todos = useQuery(actions.todos);

  const addTodo = useMutation({
    ...actions.addTodo,
    onSettled: () => queryClient.invalidateQueries(actions.addTodoInvalidates()),
  });

  const tenantName = me.data?.tenant?.name ?? t('noWorkspaceName');
  const entries = todos.data?.todos ?? [];

  return (
    <PageColumn title={t('ledger')}>
      {todos.isPending ? <LoadingLine>{t('loadingEntries')}</LoadingLine> : null}
      {todos.isError ? <Alert>{t(errorMessage(todos.error))}</Alert> : null}
      {todos.data && entries.length === 0 ? (
        <EmptyState icon={NotebookPen}>{f.noEntries(tenantName)}</EmptyState>
      ) : null}
      {entries.length > 0 ? (
        <Section>
          <SectionHeader title={tenantName} count={entries.length} />
          <TaskList>
            {entries.map((todo) => (
              <TaskRow
                key={todo.id}
                title={todo.title}
                liveId={todo.id}
                meta={
                  <TaskMeta>
                    <MetaItem icon={CalendarPlus} srPrefix={t('added')}>
                      {createdLabel(todo.createdAt, locale)}
                    </MetaItem>
                  </TaskMeta>
                }
              />
            ))}
          </TaskList>
        </Section>
      ) : null}
      <InlineAdd
        actionLabel={t('addEntry')}
        inputLabel={t('newTodoTitle')}
        placeholder={f.newEntry(tenantName)}
        pending={addTodo.isPending}
        onSubmit={(title, reset) => addTodo.mutate({ title }, { onSuccess: reset })}
      />
      {addTodo.isError ? <Alert>{t(errorMessage(addTodo.error))}</Alert> : null}
    </PageColumn>
  );
};
