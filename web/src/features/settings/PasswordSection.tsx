import { errorMessage } from '../../i18n/errors.js';
import { useI18n } from '../../i18n/locale.js';
import { useState } from 'react';
import {
  Alert,
  Box,
  Button,
  Checkbox,
  FormControl,
  FormControlLabel,
  FormHelperText,
  FormLabel,
  OutlinedInput,
  Paper,
  Stack,
  Typography,
} from '@mui/material';
import { useMutation } from '@tanstack/react-query';

import { PASSWORD_MAX_LENGTH, PASSWORD_MIN_LENGTH, passwordSchema } from '@taskoid/domain';

import { actions } from '../../api.js';

export const PasswordSection = () => {
  const { t, f } = useI18n();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [revokeOtherSessions, setRevokeOtherSessions] = useState(false);
  const [newPasswordError, setNewPasswordError] = useState(false);

  const changePassword = useMutation({
    ...actions.changePassword,
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
      setRevokeOtherSessions(false);
      setNewPasswordError(false);
    },
  });

  const submit = () => {
    changePassword.reset();
    const parsed = passwordSchema.safeParse(newPassword);
    if (!parsed.success) {
      setNewPasswordError(true);
      return;
    }
    setNewPasswordError(false);
    changePassword.mutate({ currentPassword, newPassword: parsed.data, revokeOtherSessions });
  };

  return (
    <Paper variant="outlined" sx={{ p: '1.25rem', mt: '1.5rem' }}>
      <Typography variant="overline">{t('password')}</Typography>
      <Typography variant="body2" sx={{ mt: '0.3rem', mb: '0.8rem' }}>
        {t('passwordExplanation')}
      </Typography>

      <Stack useFlexGap spacing="0.8rem">
        <FormControl>
          <FormLabel htmlFor="current-password">{t('currentPassword')}</FormLabel>
          <OutlinedInput
            id="current-password"
            type="password"
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
            autoComplete="current-password"
          />
        </FormControl>
        <FormControl error={newPasswordError}>
          <FormLabel htmlFor="new-password">{t('newPassword')}</FormLabel>
          <OutlinedInput
            id="new-password"
            type="password"
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
            autoComplete="new-password"
          />
          {!newPasswordError ? null : <FormHelperText>{newPassword.length > PASSWORD_MAX_LENGTH ? f.passwordMaximum(PASSWORD_MAX_LENGTH) : f.passwordLength(PASSWORD_MIN_LENGTH)}</FormHelperText>}
        </FormControl>
        <FormControlLabel
          control={
            <Checkbox
              checked={revokeOtherSessions}
              onChange={(event) => setRevokeOtherSessions(event.target.checked)}
            />
          }
          label={t('signOutSessions')}
        />
        <Box>
          <Button
            variant="contained"
            disabled={changePassword.isPending || currentPassword.length === 0 || newPassword.length === 0}
            onClick={submit}
          >
            {changePassword.isPending ? t('changing') : t('changePassword')}
          </Button>
        </Box>
        {changePassword.isSuccess ? <Alert severity="success">{t('passwordChanged')}</Alert> : null}
        {changePassword.isError ? <Alert>{t(errorMessage(changePassword.error))}</Alert> : null}
      </Stack>
    </Paper>
  );
};
