export const RECORD_HOST_STALL = `
const hostStall = (() => {
  const BEAT_MS = 20;
  const cpuMs = () => {
    const { user, system } = process.cpuUsage();
    return (user + system) / 1000;
  };
  let sampledAtMs = 0;
  let sampledCpuMs = 0;
  let stalledMs = 0;
  const sample = (idleMs) => {
    const nowMs = performance.now();
    const nowCpuMs = cpuMs();
    const notRunByTheHostMs = nowMs - sampledAtMs - Math.min(nowMs - sampledAtMs, idleMs) - (nowCpuMs - sampledCpuMs);
    if (notRunByTheHostMs > BEAT_MS / 2) stalledMs += notRunByTheHostMs;
    sampledAtMs = nowMs;
    sampledCpuMs = nowCpuMs;
    return stalledMs;
  };
  sample(0);
  setInterval(() => { sample(BEAT_MS); }, BEAT_MS).unref();
  return { stalledMs: () => sample(BEAT_MS) };
})();
`;
