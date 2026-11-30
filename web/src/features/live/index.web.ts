import { liveGateway } from '../../api.js';

import { createLiveCore, type LiveCore, type LiveCoreDeps } from './core/index.js';

export const createLive = (deps: Pick<LiveCoreDeps, 'invalidate' | 'isOwn'>): LiveCore => createLiveCore({
  gateway: liveGateway,
  now: () => Date.now(),
  setTimer: (ms, run) => {
    const timer = setTimeout(run, ms);
    return () => {
      clearTimeout(timer);
    };
  },
  ...deps,
});
