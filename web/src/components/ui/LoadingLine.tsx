import { styled } from '@mui/material/styles';

import { tk } from '../../theme/taskoid-theme.js';

export const LoadingLine = styled('p')(({ theme }) => ({
  ...theme.typography.body2,
  margin: 0,
  padding: '12px 0',
  color: tk(theme).text.tertiary,
}));
