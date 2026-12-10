import { getQueuedPipelinePostDates } from './pipeline.schedule';

const everyDayAtMidnight = [0, 1, 2, 3, 4, 5, 6].map((dayOfWeek) => ({
  dayOfWeek,
  minuteOfDay: 0,
}));

const from = new Date('2026-06-01T12:00:00.000Z');

describe('getQueuedPipelinePostDates', () => {
  it('projects each queued item onto its upcoming slot, in queue order', () => {
    const dates = getQueuedPipelinePostDates(
      [
        {
          timezone: 'UTC',
          scheduleSlots: everyDayAtMidnight,
          queueItems: [
            { id: 'item-1', posts: [{ id: 'post-1' }] },
            { id: 'item-2', posts: [{ id: 'post-2' }, { id: 'post-3' }] },
          ],
        },
      ],
      from
    );

    expect(dates.get('post-1')?.toISOString()).toBe('2026-06-02T00:00:00.000Z');
    expect(dates.get('post-2')?.toISOString()).toBe('2026-06-03T00:00:00.000Z');
    expect(dates.get('post-3')?.toISOString()).toBe('2026-06-03T00:00:00.000Z');
  });

  it('projects nothing for a pipeline without schedule slots', () => {
    const dates = getQueuedPipelinePostDates(
      [
        {
          timezone: 'UTC',
          scheduleSlots: [],
          queueItems: [{ id: 'item-1', posts: [{ id: 'post-1' }] }],
        },
      ],
      from
    );

    expect(dates.size).toBe(0);
  });
});
