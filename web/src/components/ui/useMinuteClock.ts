import { useEffect, useState } from 'react';

const MINUTE_MS = 60_000;

const untilJustPastNextMinute = (): number => MINUTE_MS - (Date.now() % MINUTE_MS) + 1;

export const useMinuteClock = (refreshedAt: number): Date => {
  const [tickedAt, setTickedAt] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      timer = setTimeout(() => {
        setTickedAt(Date.now());
        schedule();
      }, untilJustPastNextMinute());
    };
    schedule();
    return () => clearTimeout(timer);
  }, []);

  return new Date(Math.max(tickedAt, refreshedAt));
};
