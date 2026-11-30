import { instantIso, zonedEpochMs, zonedMoment } from '@taskoid/domain';

type DateSpec = { kind: 'date'; date: string } | { kind: 'instant'; at: string; tz: string };

export const withDate = (current: DateSpec | null, date: string): DateSpec => {
  if (current === null || current.kind === 'date') return { kind: 'date', date };
  const { hour, minute } = zonedMoment(Date.parse(current.at), current.tz);
  const [year = 1970, month = 1, day = 1] = date.split('-').map(Number);
  return { kind: 'instant', at: instantIso(zonedEpochMs({ date: { year, month, day }, hour, minute }, current.tz)), tz: current.tz };
};
