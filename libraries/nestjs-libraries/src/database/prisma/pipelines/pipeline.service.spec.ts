import { PipelineService } from './pipeline.service';

// the pipeline repository imports Prisma enums Jest can't resolve without a client build
jest.mock('./pipeline.repository', () => ({
  PipelineRepository: class {},
  isActivePipelineIntegration: () => true,
}));
jest.mock('./pipeline.manager', () => ({ PipelineManager: class {} }));
jest.mock(
  '@gitroom/nestjs-libraries/integrations/integration.manager',
  () => ({ socialIntegrationList: [] })
);

const ORG = 'org-1';

// One card with one post, behind the same status rules as the repository
const setup = (status: string) => {
  const item = { id: 'item-1', status };
  const post = { deleted: false, pipelineQueueItemId: 'item-1' as string | null };
  const repository = {
    deleteItem: jest.fn(async () => {
      if (!['QUEUED', 'FAILED'].includes(item.status)) return null;
      item.status = 'REMOVED';
      post.deleted = true;
      return item;
    }),
    detachPublishedQueueItem: jest.fn(async () => {
      if (item.status !== 'PUBLISHED') return null;
      item.status = 'REMOVED';
      post.pipelineQueueItemId = null;
      return item;
    }),
  };
  return {
    item,
    post,
    service: new PipelineService(repository as any, {} as any),
  };
};

describe('PipelineService.deleteItem', () => {
  it('removes a published card and leaves its post on the calendar', async () => {
    const { service, item, post } = setup('PUBLISHED');
    await service.deleteItem(ORG, 'item-1');
    expect(item.status).toBe('REMOVED');
    expect(post).toEqual({ deleted: false, pipelineQueueItemId: null });
  });

  it.each(['QUEUED', 'FAILED'])(
    'deletes the post of a %s card with it',
    async (status) => {
      const { service, item, post } = setup(status);
      await service.deleteItem(ORG, 'item-1');
      expect(item.status).toBe('REMOVED');
      expect(post.deleted).toBe(true);
    }
  );

  it.each(['PUBLISHING', 'REMOVED'])('refuses a %s card', async (status) => {
    const { service, item, post } = setup(status);
    await expect(service.deleteItem(ORG, 'item-1')).rejects.toThrow(
      'Pipeline item not found'
    );
    expect(item.status).toBe(status);
    expect(post.deleted).toBe(false);
  });
});
