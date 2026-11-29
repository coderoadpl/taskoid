import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  Alert,
  Button,
  InputBase,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { ApiError } from '@taskoid/client';
import type { PersonalColumn } from '@taskoid/domain';
import type { Message } from '../../lib/copy.js';

import { PageColumn } from '../../components/layout/PageColumn.js';
import { boardSelectors, send, subscribe, type BoardCard } from './index.web.js';

/**
 * Board view — talks ONLY to the island seam (the web composition index.web.ts):
 * it reads through `boardSelectors` and emits intents through `send`. It never
 * imports api.ts, the core factory, a descriptor or the store, so the core can
 * graduate rungs without touching this file. Card movement is driven by accessible
 * buttons (the primary, dependency-free mechanism).
 */
const columnCopy = { todo: 'boardTodo', doing: 'boardDoing', done: 'boardDone' } satisfies Record<PersonalColumn, Message>;

export const BoardPage = () => {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const cards = useQuery(boardSelectors.list);
  const overlay = useSyncExternalStore(subscribe, boardSelectors.snapshot);

  const errorCode = cards.error instanceof ApiError ? cards.error.appError.code : null;
  const unauthorized = errorCode === 'unauthorized';
  // No tenant resolved (apex host): the app shell at "/app" owns tenant selection.
  const tenantless = errorCode === 'workspace_not_found';

  useEffect(() => {
    if (unauthorized) void navigate({ to: '/login' });
    else if (tenantless) void navigate({ to: '/app' });
  }, [unauthorized, tenantless, navigate]);

  useEffect(() => {
    if (overlay.committedRev === 0) return;
    void queryClient.invalidateQueries(boardSelectors.invalidates());
  }, [overlay.committedRev, queryClient]);

  const board = boardSelectors.board(cards.data?.cards ?? []);
  const canUndo = boardSelectors.canUndo();
  const columns = boardSelectors.columns;

  // Never render an operable-looking board without auth + tenant context —
  // the effect above is already redirecting.
  if (unauthorized || tenantless) return null;

  return (
    <PageColumn
      wide
      title={t('board')}
      actions={
        <>
          {canUndo ? (
            <Button variant="outlined" onClick={() => send({ type: 'undoRequested' })}>
              {t('undo')}
            </Button>
          ) : null}
          <Button
            variant="text"
            onClick={() => {
              send({ type: 'refreshRequested' });
              void queryClient.invalidateQueries(boardSelectors.invalidates());
            }}
          >
            {t('refresh')}
          </Button>
        </>
      }
    >
      {cards.isPending ? <Typography>{t('loading')}</Typography> : null}
      {cards.isError ? <Alert>{t(errorMessage(cards.error))}</Alert> : null}

      <Stack direction="row" useFlexGap sx={{ gap: '1rem', alignItems: 'flex-start', overflowX: 'auto', pb: 1 }}>
        {columns.map((column, columnIndex) => {
          const leftColumn = columns[columnIndex - 1];
          const rightColumn = columns[columnIndex + 1];
          return (
            <Paper
              key={column}
              component="section"
              variant="outlined"
              aria-label={t(columnCopy[column])}
              sx={{ flex: '0 0 280px', p: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}
            >
              <Typography variant="overline" component="h2">
                {t(columnCopy[column])}
              </Typography>
              <Stack useFlexGap sx={{ gap: '0.5rem' }}>
                {board[column].map((card, cardIndex) => (
                  <CardRow
                    key={card.id}
                    card={card}
                    columnName={column}
                    cardIndex={cardIndex}
                    columnCount={board[column].length}
                    leftColumn={leftColumn}
                    rightColumn={rightColumn}
                    leftColumnSize={leftColumn === undefined ? 0 : board[leftColumn].length}
                    rightColumnSize={rightColumn === undefined ? 0 : board[rightColumn].length}
                  />
                ))}
              </Stack>
              <AddCardForm column={column} />
            </Paper>
          );
        })}
      </Stack>
    </PageColumn>
  );
};

const CardRow = ({
  card,
  columnName,
  cardIndex,
  columnCount,
  leftColumn,
  rightColumn,
  leftColumnSize,
  rightColumnSize,
}: {
  card: BoardCard;
  columnName: string;
  cardIndex: number;
  columnCount: number;
  leftColumn: string | undefined;
  rightColumn: string | undefined;
  leftColumnSize: number;
  rightColumnSize: number;
}) => {
  // A pending card's id is not yet server-confirmed: a move fired now targets
  // an id the server may not know and rolls back. The seam refuses moves until
  // the op settles (same rule as the team board).
  const saving = card.pending;
  const { f } = useI18n();
  return (
  <Paper
    variant="outlined"
    elevation={0}
    aria-busy={card.pending}
    sx={{ p: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}
  >
    <Typography>{card.title}</Typography>
    <Stack direction="row" useFlexGap sx={{ gap: '0.25rem' }}>
      <Button
        size="small"
        aria-label={f.moveCard(card.title, 'left', saving)}
        disabled={saving || leftColumn === undefined}
        onClick={() =>
          leftColumn === undefined
            ? undefined
            : send({
                type: 'cardMoved',
                cardId: card.id,
                fromColumn: columnName,
                fromIndex: cardIndex,
                toColumn: leftColumn,
                toIndex: leftColumnSize,
                toColumnSize: leftColumnSize,
              })
        }
      >
        ◀
      </Button>
      <Button
        size="small"
        aria-label={f.moveCard(card.title, 'up', saving)}
        disabled={saving || cardIndex === 0}
        onClick={() =>
          send({
            type: 'cardMoved',
            cardId: card.id,
            fromColumn: columnName,
            fromIndex: cardIndex,
            toColumn: columnName,
            toIndex: cardIndex - 1,
            toColumnSize: columnCount,
          })
        }
      >
        ▲
      </Button>
      <Button
        size="small"
        aria-label={f.moveCard(card.title, 'down', saving)}
        disabled={saving || cardIndex === columnCount - 1}
        onClick={() =>
          send({
            type: 'cardMoved',
            cardId: card.id,
            fromColumn: columnName,
            fromIndex: cardIndex,
            toColumn: columnName,
            toIndex: cardIndex + 1,
            toColumnSize: columnCount,
          })
        }
      >
        ▼
      </Button>
      <Button
        size="small"
        aria-label={f.moveCard(card.title, 'right', saving)}
        disabled={saving || rightColumn === undefined}
        onClick={() =>
          rightColumn === undefined
            ? undefined
            : send({
                type: 'cardMoved',
                cardId: card.id,
                fromColumn: columnName,
                fromIndex: cardIndex,
                toColumn: rightColumn,
                toIndex: rightColumnSize,
                toColumnSize: rightColumnSize,
              })
        }
      >
        ▶
      </Button>
    </Stack>
  </Paper>
  );
};

const AddCardForm = ({ column }: { column: PersonalColumn }) => {
  const { t, f } = useI18n();
  const [title, setTitle] = useState('');
  return (
    <Paper
      component="form"
      variant="outlined"
      onSubmit={(event: FormEvent) => {
        event.preventDefault();
        const trimmed = title.trim();
        if (trimmed === '') return;
        send({ type: 'cardAdded', title: trimmed, column });
        setTitle('');
      }}
      sx={{ mt: 'auto', display: 'flex', gap: '0.4rem', p: '0.25rem' }}
    >
      <InputBase
        value={title}
        onChange={(event) => setTitle(event.target.value)}
        placeholder={t('newCard')}
        inputProps={{ 'aria-label': f.newCardIn(t(columnCopy[column])) }}
        sx={{ flex: 1, minWidth: 0, '& input': { p: '0.4rem 0.6rem' } }}
      />
      <Button type="submit" size="small" variant="contained">
        {t('add')}
      </Button>
    </Paper>
  );
};
