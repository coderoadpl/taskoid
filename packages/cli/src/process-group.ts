import { osCode } from './safe-file.js';

export const isGroupAlive = (pid: number): boolean => {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (error) {
    return osCode(error) === 'EPERM';
  }
};
