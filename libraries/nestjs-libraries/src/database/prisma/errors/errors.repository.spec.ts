import { ErrorsRepository } from './errors.repository';

const ORG = 'org-1';

const makeRepository = () => {
  const findMany = jest.fn().mockResolvedValue([]);
  const count = jest.fn().mockResolvedValue(0);
  const repository = new ErrorsRepository({
    model: { errors: { findMany, count } },
  } as any);
  return { repository, findMany, count };
};

describe('ErrorsRepository.listWorkspaceErrors', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-10T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('returns only the last 30 days of errors for the workspace by default', async () => {
    const { repository, findMany, count } = makeRepository();

    await repository.listWorkspaceErrors(ORG, {});

    const where = findMany.mock.calls[0][0].where;
    expect(where.organizationId).toBe(ORG);
    expect(where.createdAt).toEqual({
      gte: new Date('2026-11-10T12:00:00.000Z'),
    });
    expect(count).toHaveBeenCalledWith({ where });
  });

  it('does not apply the 30 day floor when only an end date is given', async () => {
    const { repository, findMany } = makeRepository();

    await repository.listWorkspaceErrors(ORG, {
      to: '2026-01-31T23:59:59.000Z',
    });

    expect(findMany.mock.calls[0][0].where.createdAt).toEqual({
      lte: new Date('2026-01-31T23:59:59.000Z'),
    });
  });

  it('lists the platforms present in the workspace errors only', async () => {
    const { repository, findMany } = makeRepository();
    findMany.mockResolvedValue([{ platform: 'x' }, { platform: 'linkedin' }]);

    const platforms = await repository.listWorkspacePlatforms(ORG);

    expect(findMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        where: { organizationId: ORG },
        distinct: ['platform'],
        select: { platform: true },
      })
    );
    expect(platforms).toEqual(['x', 'linkedin']);
  });

  it('pages 20 rows at a time, newest first', async () => {
    const { repository, findMany } = makeRepository();

    await repository.listWorkspaceErrors(ORG, { page: 2 });

    expect(findMany.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        skip: 40,
        take: 20,
        orderBy: { createdAt: 'desc' },
      })
    );
  });

  it('filters by channel through the post', async () => {
    const { repository, findMany } = makeRepository();

    await repository.listWorkspaceErrors(ORG, { integrationId: 'chan-1' });

    expect(findMany.mock.calls[0][0].where.post).toEqual({
      integrationId: 'chan-1',
    });
  });

  it('filters by platform', async () => {
    const { repository, findMany } = makeRepository();

    await repository.listWorkspaceErrors(ORG, { platform: 'x' });

    expect(findMany.mock.calls[0][0].where.platform).toBe('x');
  });

  it('uses an explicit date range instead of the 30 day default', async () => {
    const { repository, findMany } = makeRepository();

    await repository.listWorkspaceErrors(ORG, {
      from: '2026-01-01T00:00:00.000Z',
      to: '2026-01-31T23:59:59.000Z',
    });

    expect(findMany.mock.calls[0][0].where.createdAt).toEqual({
      gte: new Date('2026-01-01T00:00:00.000Z'),
      lte: new Date('2026-01-31T23:59:59.000Z'),
    });
  });

  it('returns the current post state and channel, but no channel credentials', async () => {
    const { repository, findMany } = makeRepository();

    await repository.listWorkspaceErrors(ORG, {});

    const select = findMany.mock.calls[0][0].select;
    expect(select.post.select.state).toBe(true);
    expect(select.post.select.integration.select).toEqual(
      expect.objectContaining({ id: true, providerIdentifier: true })
    );
    expect(select.post.select.integration.select.token).toBeUndefined();
    expect(select.post.select.integration.select.refreshToken).toBeUndefined();
  });

  it('reports whether another page exists', async () => {
    const { repository, findMany, count } = makeRepository();
    count.mockResolvedValue(45);
    findMany.mockResolvedValue(new Array(20).fill({ id: 'e' }));

    const result = await repository.listWorkspaceErrors(ORG, { page: 0 });

    expect(result).toEqual(
      expect.objectContaining({ total: 45, page: 0, limit: 20, hasMore: true })
    );
  });
});
