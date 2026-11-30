import { useState, type FormEvent } from 'react';
import {
  Alert,
  Button,
  Container,
  InputBase,
  List,
  ListItem,
  ListItemText,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { actions } from '../../api.js';
import { useI18n } from '../../i18n/locale.js';

export const CommentsPage = ({ taskId }: { taskId: string }) => {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [pageCursors, setPageCursors] = useState<readonly string[]>([]);
  const listQuery = useQuery(actions.comments(taskId, pageCursors.at(-1)));
  const [body, setBody] = useState('');
  const nextCursor = listQuery.data?.nextCursor;

  const addComment = useMutation({
    ...actions.addComment,
    onSuccess: () => setBody(''),
    onSettled: () => queryClient.invalidateQueries(actions.taskCommentsInvalidates(taskId)),
  });

  return (
    <Container sx={{ maxWidth: '44rem', py: '3rem' }}>
      <Typography variant="h1" sx={{ mb: '1.5rem' }}>
        {t('commentsTitle')}
      </Typography>
      {listQuery.isPending ? <Typography>{t('loading')}</Typography> : null}
      {listQuery.isError ? <Alert>{listQuery.error.message}</Alert> : null}
      {listQuery.data ? (
        <List disablePadding>
          {listQuery.data.items.map((row) => (
            <ListItem key={row.id} disableGutters>
              <ListItemText primary={row.body} />
            </ListItem>
          ))}
        </List>
      ) : null}
      {pageCursors.length > 0 || nextCursor ? (
        <Stack direction="row" spacing={1} sx={{ mt: '0.75rem' }}>
          <Button disabled={pageCursors.length === 0} onClick={() => setPageCursors(pageCursors.slice(0, -1))}>
            {t('previousPage')}
          </Button>
          <Button
            disabled={!nextCursor}
            onClick={() => {
              if (nextCursor) setPageCursors([...pageCursors, nextCursor]);
            }}
          >
            {t('nextPage')}
          </Button>
        </Stack>
      ) : null}
      <Paper
        component="form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (body.trim()) addComment.mutate({ taskId, input: { body } });
        }}
        sx={{ mt: '1.5rem', display: 'flex' }}
      >
        <InputBase
          value={body}
          multiline
          onChange={(event) => setBody(event.target.value)}
          placeholder={t('commentBody')}
          inputProps={{ 'aria-label': t('commentBody') }}
          sx={{ flex: 1, '& input': { p: '11px 0.9rem' } }}
        />
        <Button type="submit" variant="contained" disabled={addComment.isPending}>
          {t('commentAdd')}
        </Button>
      </Paper>
    </Container>
  );
};
