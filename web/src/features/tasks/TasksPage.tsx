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

export const TasksPage = () => {
  const queryClient = useQueryClient();
  const [cursors, setCursors] = useState<readonly string[]>([]);
  const tasks = useQuery(actions.tasks(cursors.at(-1)));
  const [title, setTitle] = useState('');
  const nextCursor = tasks.data?.nextCursor;

  const addTask = useMutation({
    ...actions.addTask,
    onSuccess: () => setTitle(''),
    onSettled: () => queryClient.invalidateQueries(actions.addTaskInvalidates()),
  });

  return (
    <Container sx={{ maxWidth: '44rem', py: '3rem' }}>
      <Typography variant="h1" sx={{ mb: '1.5rem' }}>
        Tasks
      </Typography>
      {tasks.isPending ? <Typography>loading…</Typography> : null}
      {tasks.isError ? <Alert>{tasks.error.message}</Alert> : null}
      {tasks.data ? (
        <List disablePadding>
          {tasks.data.items.map((row) => (
            <ListItem key={row.id} disableGutters>
              <ListItemText primary={row.title} />
            </ListItem>
          ))}
        </List>
      ) : null}
      {cursors.length > 0 || nextCursor ? (
        <Stack direction="row" spacing={1} sx={{ mt: '0.75rem' }}>
          <Button disabled={cursors.length === 0} onClick={() => setCursors(cursors.slice(0, -1))}>
            previous page
          </Button>
          <Button
            disabled={!nextCursor}
            onClick={() => {
              if (nextCursor) setCursors([...cursors, nextCursor]);
            }}
          >
            next page
          </Button>
        </Stack>
      ) : null}
      <Paper
        component="form"
        onSubmit={(event: FormEvent) => {
          event.preventDefault();
          if (title.trim()) addTask.mutate({ title });
        }}
        sx={{ mt: '1.5rem', display: 'flex' }}
      >
        <InputBase
          value={title}
          onChange={(event) => setTitle(event.target.value)}
          placeholder="new task…"
          inputProps={{ 'aria-label': 'New task title' }}
          sx={{ flex: 1, '& input': { p: '11px 0.9rem' } }}
        />
        <Button type="submit" variant="contained" disabled={addTask.isPending}>
          add
        </Button>
      </Paper>
    </Container>
  );
};
