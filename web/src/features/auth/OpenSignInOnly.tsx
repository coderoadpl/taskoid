import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';

import { actions } from '../../api.js';

export const OpenSignInOnly = ({ children }: { children: ReactNode }) => {
  const config = useQuery(actions.config);
  if (config.data?.signIn.policy === 'together-only') return <Navigate to="/login" replace />;
  return children;
};
