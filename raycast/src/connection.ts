import { getPreferenceValues } from '@raycast/api';
import { useState } from 'react';
import { randomUUID } from 'node:crypto';

export const useConnection = () => useState(() => ({
  preferences: getPreferenceValues<{ origin: string; workspace: string; host?: string }>(),
  session: randomUUID(),
}))[0];
