import { calendarOutcomeBadge } from './calendar.outcome';

const now = new Date('2026-06-15T12:00:00.000Z');
const past = '2026-06-14T09:00:00.000Z';
const future = '2026-06-16T09:00:00.000Z';

describe('calendarOutcomeBadge', () => {
  it('shows published for a past PUBLISHED post', () => {
    expect(calendarOutcomeBadge('PUBLISHED', past, now)).toBe('PUBLISHED');
  });

  it('shows error for a past ERROR post', () => {
    expect(calendarOutcomeBadge('ERROR', past, now)).toBe('ERROR');
  });

  it('shows no badge for a future PUBLISHED or ERROR post', () => {
    expect(calendarOutcomeBadge('PUBLISHED', future, now)).toBeNull();
    expect(calendarOutcomeBadge('ERROR', future, now)).toBeNull();
  });

  it('shows no badge for drafts and queued posts, past or future', () => {
    expect(calendarOutcomeBadge('DRAFT', past, now)).toBeNull();
    expect(calendarOutcomeBadge('DRAFT', future, now)).toBeNull();
    expect(calendarOutcomeBadge('QUEUE', past, now)).toBeNull();
    expect(calendarOutcomeBadge('QUEUE', future, now)).toBeNull();
  });
});
