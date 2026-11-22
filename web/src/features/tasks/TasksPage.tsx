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
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { actions } from '../../api.js';

/**
 * Tasks page — a plain-CRUD view that reads server state DIRECTLY
 * through `actions` (the rung-0 starting point, like the pre-existing todos page).
 *
 * RUNG-1 CORE (ADR-0005 — the events-in / selectors-out seam is uniform, no
 * opt-outs): when this feature gains its own client state, give it the seam with
 * `pnpm run new:island -- task`, point that island's
 * `taskSelectors.list` at this resource's `actions.tasks`,
 * and read through the core here instead of importing api.ts — the generated
 * island page shows the shape. See docs/foundation/decisions/0005-client-application-state.md.
 */
export const TasksPage = () => {
  const queryClient = useQueryClient();
  const tasks = useQuery(actions.tasks);
  const [title, setTitle] = useState('');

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
      {tasks.data?.nextCursor ? (
        <Typography variant="body2" sx={{ mt: '0.75rem' }}>
          Showing the first {tasks.data.items.length} tasks.
        </Typography>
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
