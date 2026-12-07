import { zonedMoment } from '@taskoid/domain';

const SECOND_MS = 1000;
const DAY_MS = 86_400_000;
// Real tz data never changes an offset and back again within a day, so a daily probe sees every transition.
const PROBE_MS = DAY_MS;

export interface WindowRange { startsAt: number; endsAt: number }

const dayStart = (date: string) => Date.parse(`${date}T00:00:00Z`);

const wallMs = (epochMs: number, timezone: string) => {
  const local = zonedMoment(epochMs, timezone);
  const at = new Date(0);
  at.setUTCFullYear(local.date.year, local.date.month - 1, local.date.day);
  return at.setUTCHours(local.hour, local.minute, local.second, 0);
};

const offsetAt = (epochMs: number, timezone: string) => wallMs(epochMs, timezone) - Math.floor(epochMs / SECOND_MS) * SECOND_MS;

const firstSecondWithNewOffset = (from: number, to: number, offset: number, timezone: string) => {
  let before = Math.floor(from / SECOND_MS);
  let after = Math.ceil(to / SECOND_MS);
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (offsetAt(middle * SECOND_MS, timezone) === offset) before = middle;
    else after = middle;
  }
  return after * SECOND_MS;
};

const offsetSegments = (from: number, until: number, timezone: string) => {
  const segments: { start: number; end: number; offset: number }[] = [];
  let start = from;
  let offset = offsetAt(start, timezone);
  let probe = start;
  while (probe < until) {
    const next = Math.min(probe + PROBE_MS, until);
    if (offsetAt(next, timezone) === offset) {
      probe = next;
      continue;
    }
    const change = firstSecondWithNewOffset(probe, next, offset, timezone);
    segments.push({ start, end: change, offset });
    start = change;
    offset = offsetAt(change, timezone);
    probe = change;
  }
  segments.push({ start, end: until, offset });
  return segments;
};

export const windowRanges = (from: string, to: string, timezone: string): WindowRange[] => {
  const firstDay = dayStart(from);
  const afterLastDay = dayStart(to) + DAY_MS;
  return offsetSegments(firstDay - DAY_MS, afterLastDay + DAY_MS, timezone).flatMap(({ start, end, offset }) => {
    const startsAt = Math.max(start, firstDay - offset);
    const endsAt = Math.min(end, afterLastDay - offset);
    return startsAt < endsAt ? [{ startsAt, endsAt }] : [];
  });
};
