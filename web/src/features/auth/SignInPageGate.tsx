import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Navigate } from '@tanstack/react-router';

import type { AuthConfigOutput } from '@taskoid/contract';

import { actions } from '../../api.js';

type Need = 'registration' | 'email' | 'password';

const isOffered = (need: Need, { emailEnabled, signIn }: AuthConfigOutput): boolean => {
  switch (need) {
    case 'registration': return signIn.policy === 'open';
    case 'email': return signIn.policy !== 'together-only' && emailEnabled;
    case 'password': return signIn.policy !== 'together-only';
  }
};

export const SignInPageGate = ({ needs, children }: { needs: Need; children: ReactNode }) => {
  const config = useQuery(actions.config);
  if (config.data && !isOffered(needs, config.data)) return <Navigate to="/login" replace />;
  return children;
};
