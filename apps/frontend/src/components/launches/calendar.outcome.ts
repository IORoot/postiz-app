import dayjs from 'dayjs';
import type { State } from '@prisma/client';

// Outcome shown on a calendar post once its publish time has passed.
// Derived from the existing Post.state only; future and draft posts get none.
export type CalendarOutcome = 'PUBLISHED' | 'ERROR';

export const calendarOutcomeBadge = (
  state: State,
  publishDate: string | Date,
  now: Date = new Date()
): CalendarOutcome | null => {
  if (!dayjs(publishDate).isBefore(now)) {
    return null;
  }

  if (state === 'PUBLISHED' || state === 'ERROR') {
    return state;
  }

  return null;
};
