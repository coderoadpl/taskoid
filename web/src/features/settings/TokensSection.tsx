import { useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  FormControl,
  FormControlLabel,
  FormLabel,
  List,
  ListItem,
  ListItemText,
  MenuItem,
  OutlinedInput,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  TextField,
  Typography,
} from '@mui/material';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ApiError } from '@taskoid/client';
import { apiTokenCreateInputSchema, apiTokenStatus, type ApiTokenStatus, type ApiTokenWire } from '@taskoid/contract';
import { ACTOR_AGENT_KINDS } from '@taskoid/domain';

import { actions } from '../../api.js';
import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { copyText } from '../../lib/clipboard.js';
import { intlLocale, type Message } from '../../lib/copy.js';
import { agentKindOf, presetOf, TOKEN_EXPIRY_DAYS, TOKEN_PRESET_SCOPES, TOKEN_PRESETS, type TokenPreset } from './token-presets.js';

const HIDDEN_CODES: ReadonlySet<string> = new Set(['not_found', 'unavailable']);

const PRESET_LABEL: Record<TokenPreset, Message> = {
  read: 'tokenPresetRead',
  write: 'tokenPresetWrite',
  full: 'tokenPresetFull',
};

const STATUS_LABEL: Record<ApiTokenStatus, Message> = {
  active: 'tokenActive',
  expired: 'tokenExpired',
  revoked: 'tokenRevoked',
};

const STATUS_COLOR = { active: 'success', expired: 'default', revoked: 'error' } as const;
const RECENT_AUTH = { recent_auth_required: 'tokenRecentAuth' } as const;

const isPreset = (value: string): value is TokenPreset => TOKEN_PRESETS.some((preset) => preset === value);

const SecretReveal = ({ secret, onDone }: { secret: string | null; onDone: () => void }) => {
  const { t } = useI18n();
  const [copied, setCopied] = useState<boolean | null>(null);
  const close = () => {
    setCopied(null);
    onDone();
  };
  return (
    <Dialog open={secret !== null} onClose={close} fullWidth maxWidth="sm">
      <DialogTitle>{t('tokenRevealTitle')}</DialogTitle>
      <DialogContent>
        <Alert severity="warning" sx={{ mb: '1rem' }}>
          {t('tokenRevealWarning')}
        </Alert>
        <OutlinedInput
          fullWidth
          readOnly
          value={secret ?? ''}
          onFocus={(event) => event.target.select()}
          inputProps={{ 'aria-label': t('tokenValue'), spellCheck: false }}
        />
        {copied === true ? <Alert severity="success" sx={{ mt: '0.6rem' }}>{t('tokenCopied')}</Alert> : null}
        {copied === false ? <Alert severity="error" sx={{ mt: '0.6rem' }}>{t('tokenCopyFailed')}</Alert> : null}
      </DialogContent>
      <DialogActions>
        <Button onClick={() => { if (secret !== null) void copyText(secret).then(setCopied); }}>{t('copyToken')}</Button>
        <Button variant="contained" onClick={close}>{t('tokenRevealDone')}</Button>
      </DialogActions>
    </Dialog>
  );
};

type Issued = { secret: string; clear: () => void };

const CreateTokenForm = ({ onIssued }: { onIssued: (issued: Issued) => void }) => {
  const { t, f } = useI18n();
  const queryClient = useQueryClient();
  const projects = useQuery(actions.projects);
  const [name, setName] = useState('');
  const [preset, setPreset] = useState<TokenPreset>('read');
  const [allProjects, setAllProjects] = useState(true);
  const [projectIds, setProjectIds] = useState<readonly string[]>([]);
  const [expiresInDays, setExpiresInDays] = useState<number>(90);
  const [agentKind, setAgentKind] = useState<ReturnType<typeof agentKindOf>>(null);
  const [agentHost, setAgentHost] = useState('');

  const create = useMutation({
    ...actions.createToken,
    gcTime: 0,
    onSuccess: async (issued) => {
      setName('');
      setProjectIds([]);
      onIssued({ secret: issued.secret, clear: () => create.reset() });
      await queryClient.invalidateQueries(actions.tokensInvalidates());
    },
  });

  const listed = (projects.data?.items ?? []).filter((project) => project.archivedAt === null);
  const agent = agentKind === null ? null : { kind: agentKind, host: agentHost.trim() };
  const agentReady = agent === null || apiTokenCreateInputSchema.shape.agent.safeParse(agent).success;
  const ready = name.trim().length > 0 && (allProjects || projectIds.length > 0) && agentReady;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!ready) return;
    create.mutate({
      name: name.trim(),
      scopes: [...TOKEN_PRESET_SCOPES[preset]],
      projectAccess: allProjects ? { mode: 'all_including_future' } : { mode: 'listed', projectIds: [...projectIds] },
      expiresInDays,
      ...(agent === null ? {} : { agent }),
    });
  };

  const toggleProject = (id: string, checked: boolean) =>
    setProjectIds((current) => (checked ? [...current, id] : current.filter((value) => value !== id)));

  return (
    <Box component="form" onSubmit={submit} sx={{ mt: '1rem' }}>
      <Typography variant="overline" component="h3" sx={{ display: 'block', mb: '0.4rem' }}>
        {t('newApiToken')}
      </Typography>
      <Stack useFlexGap spacing="0.8rem">
        <FormControl>
          <FormLabel htmlFor="token-name">{t('tokenName')}</FormLabel>
          <OutlinedInput
            id="token-name"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={t('tokenNameExample')}
          />
        </FormControl>
        <TextField
          select
          size="small"
          label={t('tokenUsedBy')}
          value={agentKind ?? 'me'}
          onChange={(event) => setAgentKind(agentKindOf(event.target.value))}
          helperText={agentKind === null ? undefined : t('tokenAgentExplanation')}
        >
          <MenuItem value="me">{t('tokenUsedByMe')}</MenuItem>
          {ACTOR_AGENT_KINDS.map((kind) => <MenuItem key={kind} value={kind}>{kind}</MenuItem>)}
        </TextField>
        {agentKind === null ? null : (
          <FormControl>
            <FormLabel htmlFor="token-agent-host">{t('tokenAgentHost')}</FormLabel>
            <OutlinedInput
              id="token-agent-host"
              value={agentHost}
              onChange={(event) => setAgentHost(event.target.value)}
              placeholder={t('tokenAgentHostExample')}
              error={agentHost !== '' && !agentReady}
            />
          </FormControl>
        )}
        <TextField
          select
          size="small"
          label={t('tokenAccess')}
          value={preset}
          onChange={(event) => { if (isPreset(event.target.value)) setPreset(event.target.value); }}
        >
          {TOKEN_PRESETS.map((option) => <MenuItem key={option} value={option}>{t(PRESET_LABEL[option])}</MenuItem>)}
        </TextField>
        <FormControl>
          <FormLabel id="token-projects">{t('tokenProjectAccess')}</FormLabel>
          <RadioGroup
            aria-labelledby="token-projects"
            value={allProjects ? 'all' : 'listed'}
            onChange={(event) => setAllProjects(event.target.value === 'all')}
          >
            <FormControlLabel value="all" control={<Radio size="small" />} label={t('tokenAllProjects')} />
            <FormControlLabel value="listed" control={<Radio size="small" />} label={t('tokenSelectedProjects')} />
          </RadioGroup>
        </FormControl>
        {allProjects ? null : (
          <Box role="group" aria-label={t('tokenPickProjects')} sx={{ display: 'flex', flexDirection: 'column', pl: '1.5rem' }}>
            {listed.map((project) => (
              <FormControlLabel
                key={project.id}
                control={<Checkbox size="small" checked={projectIds.includes(project.id)} onChange={(event) => toggleProject(project.id, event.target.checked)} />}
                label={`${project.key} · ${project.name}`}
              />
            ))}
          </Box>
        )}
        <TextField
          select
          size="small"
          label={t('tokenExpiry')}
          value={String(expiresInDays)}
          onChange={(event) => setExpiresInDays(Number(event.target.value))}
        >
          {TOKEN_EXPIRY_DAYS.map((days) => <MenuItem key={days} value={String(days)}>{f.tokenExpiryDays(days)}</MenuItem>)}
        </TextField>
        <Box>
          <Button type="submit" variant="contained" disabled={create.isPending || !ready}>
            {create.isPending ? t('creatingToken') : t('createToken')}
          </Button>
        </Box>
        {create.isError ? <Alert>{t(errorMessage(create.error, RECENT_AUTH))}</Alert> : null}
      </Stack>
    </Box>
  );
};

type PendingAction = { kind: 'rotate' | 'revoke'; token: ApiTokenWire };

export const TokensSection = () => {
  const { t, f, locale } = useI18n();
  const queryClient = useQueryClient();
  const tokens = useQuery(actions.tokens);
  const [issued, setIssued] = useState<Issued | null>(null);
  const [pending, setPending] = useState<PendingAction | null>(null);
  const [compromised, setCompromised] = useState(false);

  const refresh = () => queryClient.invalidateQueries(actions.tokensInvalidates());

  const rotate = useMutation({
    ...actions.rotateToken,
    gcTime: 0,
    onSuccess: async (result) => {
      setPending(null);
      setCompromised(false);
      setIssued({ secret: result.secret, clear: () => rotate.reset() });
      await refresh();
    },
  });

  const revoke = useMutation({
    ...actions.revokeToken,
    onSuccess: async () => {
      setPending(null);
      await refresh();
    },
  });

  if (tokens.isPending) return null;
  if (tokens.isError && tokens.error instanceof ApiError && HIDDEN_CODES.has(tokens.error.code)) return null;

  const date = (iso: string) => new Date(iso).toLocaleDateString(intlLocale(locale));
  const now = new Date();
  const rows = tokens.data?.items ?? [];

  const closeDialog = () => {
    setPending(null);
    setCompromised(false);
    rotate.reset();
    revoke.reset();
  };

  const confirm = () => {
    if (pending === null) return;
    if (pending.kind === 'rotate') rotate.mutate({ id: pending.token.id, input: compromised ? { compromised: true } : {} });
    else revoke.mutate({ id: pending.token.id });
  };

  const scopeLabel = (token: ApiTokenWire) => {
    const preset = presetOf(token.scopes);
    return preset === null ? f.tokenScopeCount(token.scopes.length) : t(PRESET_LABEL[preset]);
  };

  const projectLabel = (token: ApiTokenWire) =>
    token.projectAccess.mode === 'all_including_future' ? t('tokenAllProjects') : f.tokenProjectCount(token.projectAccess.projectIds.length);

  const busy = rotate.isPending || revoke.isPending;
  const dialogError = rotate.isError ? rotate.error : revoke.isError ? revoke.error : null;

  return (
    <Paper variant="outlined" sx={{ p: '1.25rem', mt: '1.5rem' }}>
      <Typography variant="overline" component="h2" sx={{ display: 'block' }}>{t('apiTokens')}</Typography>
      <Typography variant="body2" sx={{ mt: '0.3rem', mb: '0.8rem' }}>
        {t('apiTokensExplanation')}
      </Typography>
      {tokens.isError ? <Alert>{t(errorMessage(tokens.error))}</Alert> : null}

      {rows.length === 0 ? (
        <Typography variant="body2">{t('noApiTokens')}</Typography>
      ) : (
        <List disablePadding aria-label={t('apiTokens')}>
          {rows.map((token) => {
            const status = apiTokenStatus(token, now);
            return (
              <ListItem key={token.id} disableGutters sx={{ gap: '0.6rem', flexWrap: 'wrap', alignItems: 'flex-start' }}>
                <ListItemText
                  primary={token.name}
                  secondary={[
                    token.displayPrefix,
                    ...(token.agent === null ? [] : [`${token.agent.kind} @ ${token.agent.host}`]),
                    scopeLabel(token),
                    projectLabel(token),
                    f.tokenExpiresOn(date(token.expiresAt)),
                    f.tokenLastUsed(token.lastUsedAt === null ? null : date(token.lastUsedAt)),
                  ].join(' · ')}
                  slotProps={{ secondary: { sx: { overflowWrap: 'anywhere' } } }}
                  sx={{ flex: '1 1 16rem' }}
                />
                <Chip size="small" variant="outlined" color={STATUS_COLOR[status]} label={t(STATUS_LABEL[status])} />
                {status === 'active' ? (
                  <Stack direction="row" useFlexGap spacing="0.2rem">
                    <Button size="small" variant="text" onClick={() => setPending({ kind: 'rotate', token })}>
                      {t('rotateToken')}
                    </Button>
                    <Button size="small" variant="text" color="error" onClick={() => setPending({ kind: 'revoke', token })}>
                      {t('revokeToken')}
                    </Button>
                  </Stack>
                ) : null}
              </ListItem>
            );
          })}
        </List>
      )}

      <CreateTokenForm onIssued={setIssued} />

      <Dialog open={pending !== null} onClose={closeDialog}>
        <DialogTitle>{pending?.kind === 'rotate' ? t('rotateTokenTitle') : t('revokeTokenTitle')}</DialogTitle>
        <DialogContent>
          <DialogContentText>
            {pending === null ? '' : pending.kind === 'rotate' ? f.rotateTokenNamed(pending.token.name) : f.revokeTokenNamed(pending.token.name)}
          </DialogContentText>
          {pending?.kind === 'rotate' ? (
            <RadioGroup
              aria-label={t('rotateTokenTitle')}
              value={compromised ? 'compromised' : 'planned'}
              onChange={(event) => setCompromised(event.target.value === 'compromised')}
              sx={{ mt: '0.8rem' }}
            >
              <FormControlLabel value="planned" control={<Radio size="small" />} label={t('rotatePlanned')} />
              <FormControlLabel value="compromised" control={<Radio size="small" />} label={t('rotateCompromised')} />
            </RadioGroup>
          ) : null}
          {dialogError === null ? null : <Alert sx={{ mt: '0.8rem' }}>{t(errorMessage(dialogError, RECENT_AUTH))}</Alert>}
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDialog}>{t('cancel')}</Button>
          <Button color={pending?.kind === 'rotate' ? 'primary' : 'error'} variant="contained" disabled={busy} onClick={confirm}>
            {pending?.kind === 'rotate' ? (rotate.isPending ? t('rotating') : t('rotateConfirm')) : t('revokeTokenConfirm')}
          </Button>
        </DialogActions>
      </Dialog>

      <SecretReveal
        secret={issued?.secret ?? null}
        onDone={() => {
          issued?.clear();
          setIssued(null);
        }}
      />
    </Paper>
  );
};
