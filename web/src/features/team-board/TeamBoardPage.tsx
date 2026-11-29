import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  InputBase,
  Paper,
  Stack,
  Tooltip,
  Typography,
} from '@mui/material';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';

import { ApiError } from '@taskoid/client';
import { TEAM_BOARD_ENTRY_COLUMN } from '@taskoid/domain';
import type { Card, MoveVerdict, RuleId, TeamColumn } from '@taskoid/domain';

import type { Message } from '../../lib/copy.js';
import { PageColumn } from '../../components/layout/PageColumn.js';
import { send, subscribe, teamBoardSelectors, type TeamCard } from './index.web.js';

/**
 * Team board view — talks ONLY to the island seam (the web composition
 * index.web.ts): it reads through `teamBoardSelectors` and emits intents through
 * `send`, never importing api.ts, the core factory, a descriptor or the machine.
 * This is the demo's whole point: the domain guards
 * are VISIBLE. Each column-move button asks the oracle (`teamBoardSelectors.verdict`)
 * whether the move is legal; an illegal one renders DISABLED with the rejecting
 * rule as its accessible label, tooltip and a visible caption. WIP counters show
 * each bounded column's occupancy against its limit (e.g. "2/3").
 */
const columnCopy = { todo: 'boardTodo', 'in-dev': 'boardInDev', review: 'boardReview', done: 'boardDone' } satisfies Record<TeamColumn, Message>;
const ruleCopy = { 'wip-limit': 'ruleWip', 'review-requires-in-dev': 'ruleReview', 'done-only-from-review': 'ruleDone', 'unknown-card': 'ruleUnknown' } satisfies Record<RuleId, Message>;

export const TeamBoardPage = () => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const cards = useQuery(teamBoardSelectors.list);
  const overlay = useSyncExternalStore(subscribe, teamBoardSelectors.snapshot);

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
    void queryClient.invalidateQueries(teamBoardSelectors.invalidates());
  }, [overlay.committedRev, queryClient]);

  const board = teamBoardSelectors.board(cards.data?.cards ?? []);
  const grouped = teamBoardSelectors.grouped(board);
  const columns = teamBoardSelectors.columns;
  const rejection = teamBoardSelectors.lastRejection();

  // Never render an operable-looking board without auth + tenant context —
  // the effect above is already redirecting.
  if (unauthorized || tenantless) return null;

  return (
    <PageColumn
      wide
      title={t('teamBoard')}
      actions={
        <>
          <Button
            variant="text"
            onClick={() => {
              send({ type: 'refreshRequested' });
              void queryClient.invalidateQueries(teamBoardSelectors.invalidates());
            }}
          >
            {t('refresh')}
          </Button>
        </>
      }
    >
      {cards.isPending ? <Typography>{t('loading')}</Typography> : null}
      {cards.isError ? <Alert severity="error">{t(errorMessage(cards.error))}</Alert> : null}
      {rejection ? (
        <Alert severity="warning" sx={{ mb: '1rem' }} role="status">
          {f.ruleBlocked(t(ruleCopy[rejection.rule]))}
        </Alert>
      ) : null}

      <Stack direction="row" useFlexGap sx={{ gap: '1rem', alignItems: 'flex-start', overflowX: 'auto', pb: 1 }}>
        {columns.map((column, columnIndex) => {
          const limit = teamBoardSelectors.wipLimit(column);
          const occupancy = teamBoardSelectors.occupancy(board, column);
          const over = limit !== undefined && occupancy >= limit;
          return (
            <Paper
              key={column}
              component="section"
              variant="outlined"
              aria-label={t(columnCopy[column])}
              sx={{ flex: '0 0 280px', p: '0.75rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}
            >
              <Stack direction="row" useFlexGap sx={{ alignItems: 'baseline', columnGap: '0.5rem' }}>
                <Typography variant="overline" component="h2">
                  {t(columnCopy[column])}
                </Typography>
                <Box sx={{ flex: 1 }} />
                <Typography
                  variant="caption"
                  color={over ? 'error' : 'text.secondary'}
                  aria-label={f.wip(t(columnCopy[column]), occupancy, limit)}
                  sx={{ fontVariantNumeric: 'tabular-nums' }}
                >
                  {limit === undefined ? occupancy : `${occupancy}/${limit}`}
                </Typography>
              </Stack>
              <Stack useFlexGap sx={{ gap: '0.5rem' }}>
                {grouped[column].map((card) => (
                  <CardRow
                    key={card.id}
                    card={card}
                    columnName={column}
                    leftColumn={columns[columnIndex - 1]}
                    rightColumn={columns[columnIndex + 1]}
                    board={board}
                  />
                ))}
              </Stack>
              {column === TEAM_BOARD_ENTRY_COLUMN ? <AddCardForm column={column} /> : null}
            </Paper>
          );
        })}
      </Stack>
    </PageColumn>
  );
};

const MoveButton = ({
  card,
  columnName,
  toColumn,
  direction,
  board,
}: {
  card: TeamCard;
  columnName: TeamColumn;
  toColumn: TeamColumn | undefined;
  direction: '◀' | '▶';
  board: readonly Card[];
}) => {
  const { t, f } = useI18n();
  if (toColumn === undefined) {
    return (
      <Button size="small" disabled aria-hidden>
        {direction}
      </Button>
    );
  }
  const verdict: MoveVerdict = teamBoardSelectors.verdict(board, card.id, toColumn);
  const blocked = !verdict.allowed;
  const reason = verdict.allowed ? undefined : t(ruleCopy[verdict.rule]);
  // A pending card's id/column are not yet server-confirmed: a move fired now
  // targets an id the server may not know (404) or a stale column (rule
  // rejection), then rolls back. The seam refuses moves until the op settles.
  const saving = !blocked && card.pending;
  const column = t(columnCopy[toColumn]);
  const label = f.moveCardTo(card.title, column, saving, reason);
  const button = (
    <Button
      size="small"
      aria-label={label}
      disabled={blocked || saving}
      onClick={() =>
        send({
          type: 'cardMoveRequested',
          cardId: card.id,
          fromColumn: columnName,
          toColumn,
          board,
        })
      }
    >
      {direction} {column}
    </Button>
  );
  return reason !== undefined ? (
    <Tooltip title={f.blocked(reason)}>
      <Box component="span">{button}</Box>
    </Tooltip>
  ) : (
    button
  );
};

const CardRow = ({
  card,
  columnName,
  leftColumn,
  rightColumn,
  board,
}: {
  card: TeamCard;
  columnName: TeamColumn;
  leftColumn: TeamColumn | undefined;
  rightColumn: TeamColumn | undefined;
  board: readonly Card[];
}) => {
  const { t, f } = useI18n();
  const leftVerdict = leftColumn === undefined ? undefined : teamBoardSelectors.verdict(board, card.id, leftColumn);
  const rightVerdict =
    rightColumn === undefined ? undefined : teamBoardSelectors.verdict(board, card.id, rightColumn);
  const blockedReasons = [leftVerdict, rightVerdict].flatMap((verdict) =>
    verdict === undefined || verdict.allowed ? [] : [verdict.rule],
  );
  return (
    <Paper
      variant="outlined"
      elevation={0}
      aria-busy={card.pending}
      sx={{ p: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}
    >
      <Typography>{card.title}</Typography>
      <Stack direction="row" useFlexGap sx={{ gap: '0.25rem' }}>
        <MoveButton card={card} columnName={columnName} toColumn={leftColumn} direction="◀" board={board} />
        <Box sx={{ flex: 1 }} />
        <MoveButton card={card} columnName={columnName} toColumn={rightColumn} direction="▶" board={board} />
      </Stack>
      {blockedReasons.length > 0 ? (
        <Typography variant="caption" color="text.secondary">
          {f.blocked([...new Set(blockedReasons)].map((rule) => t(ruleCopy[rule])).join(', '))}
        </Typography>
      ) : null}
    </Paper>
  );
};

const AddCardForm = ({ column }: { column: TeamColumn }) => {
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
