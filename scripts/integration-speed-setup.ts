import { formatRunnerSpeed, measureRunnerSpeed, parseRunnerSpeed, RUNNER_SPEED_ENV } from './runner-speed.js';

export const setup = (): void => {
  const existing = parseRunnerSpeed(process.env[RUNNER_SPEED_ENV]);
  const speed = existing ?? measureRunnerSpeed();
  if (existing === null) process.env[RUNNER_SPEED_ENV] = JSON.stringify(speed);
  process.stdout.write(`[integration] runner CPU reference: ${formatRunnerSpeed(speed)}\n`);
};
