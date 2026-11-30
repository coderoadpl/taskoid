import type { ReactNode } from 'react';
import { styled } from '@mui/material/styles';

import { AgentMark } from '../../components/ui/LivePresence.js';
import { useLivePresence } from '../../components/ui/live-presence-context.js';

const CountWrap = styled('span')({ display: 'inline-flex', alignItems: 'center', gap: 6 });

export const LiveCount = ({ id, children }: { id: string; children?: ReactNode }) => {
  const { agent } = useLivePresence(id);
  return agent ? <CountWrap><AgentMark active />{children}</CountWrap> : children;
};
